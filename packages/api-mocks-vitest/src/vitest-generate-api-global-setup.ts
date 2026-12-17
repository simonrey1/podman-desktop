/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Mustache from 'mustache';
import {
  isClassDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isModuleBlock,
  isModuleDeclaration,
  isVariableStatement,
  type Node,
  type SourceFile,
  SyntaxKind,
} from 'typescript/ast';
import { API } from 'typescript/sync';

type Namespaces = { [key: string]: string[] };
type Classes = { [key: string]: string[] };

// The API may be split across several files: follow `/// <reference path="..." />` from the entry file.
// Files are keyed by their path on disk, because TypeScript normalizes SourceFile.fileName with forward slashes.
// The references are collected without parsing the files, which is only needed when the mocks are regenerated.
// Triple-slash directives must start a line, so a line-anchored match is enough.
const REFERENCE_PATH_REGEX = /^\/\/\/\s*<reference\s+path\s*=\s*(['"])(.+?)\1/gm;

async function readAPIFiles(entryPath: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const visited = new Set<string>();

  const read = async (filePath: string): Promise<void> => {
    if (visited.has(filePath)) {
      return;
    }
    visited.add(filePath);
    const fileContent = await fs.readFile(filePath, 'utf-8');
    for (const [, , referencePath] of fileContent.matchAll(REFERENCE_PATH_REGEX)) {
      if (referencePath) {
        await read(path.resolve(path.dirname(filePath), referencePath));
      }
    }
    files.set(filePath, fileContent);
  };

  await read(entryPath);
  return files;
}

function extractNamespacesAndClassesFromAPI(sourceFiles: SourceFile[]): {
  namespaces: Namespaces;
  classes: Classes;
} {
  // without prototype, so that a namespace named like an Object member (toString, constructor...) starts empty
  const namespaces: Namespaces = Object.create(null);
  const classes: Classes = {};

  const visit = (node: Node): void => {
    if (isModuleDeclaration(node) && node.name.text) {
      if (node.name.text === '@podman-desktop/api') {
        node.forEachChild(visit);
        return;
      }

      const namespaceName = node.name.text;
      const functions: string[] = [];

      if (node.body && isModuleBlock(node.body)) {
        for (const statement of node.body.statements) {
          if (isFunctionDeclaration(statement) && statement.name) {
            functions.push(statement.name.text);
          } else if (isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
              if (isIdentifier(declaration.name)) {
                functions.push(declaration.name.text);
              }
            }
          }
        }
      }

      if (functions.length > 0) {
        // Deduplicate to handle function overloads and namespaces declared in several files
        namespaces[namespaceName] = Array.from(new Set([...(namespaces[namespaceName] ?? []), ...functions]));
      }
    }

    if (isClassDeclaration(node) && node.name) {
      const isExported = node.modifiers?.some(m => m.kind === SyntaxKind.ExportKeyword);
      if (isExported) {
        const className = node.name.text;
        const methods: string[] = [];
        for (const member of node.members) {
          if (isMethodDeclaration(member) && member.name && isIdentifier(member.name)) {
            methods.push(member.name.text);
          }
        }
        // Deduplicate to handle method overloads
        classes[className] = Array.from(new Set(methods));
      }
    }

    node.forEachChild(visit);
  };

  for (const sourceFile of sourceFiles) {
    visit(sourceFile);
  }
  return { namespaces, classes };
}

function toTemplateData(data: { namespaces: Namespaces; classes: Classes }): {
  namespaces: { name: string; functions: string[] }[];
  classes: { name: string; methods: string[] }[];
} {
  const namespaces = Object.entries(data.namespaces).map(([name, functions]) => ({ name, functions }));
  const classes = Object.entries(data.classes).map(([name, methods]) => ({ name, methods }));
  return { namespaces, classes };
}

export default async function setup(): Promise<void> {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const packageRoot = path.resolve(__dirname, '..');
  const repoRoot = path.resolve(packageRoot, '..', '..');
  const extensionApiTypePath = path.join(repoRoot, 'packages', 'extension-api', 'src', 'extension-api.d.ts');
  const podmanDesktopApiMocksDir = path.join(packageRoot, 'src', '@podman-desktop');
  const apiGeneratedFile = path.join(podmanDesktopApiMocksDir, 'api.ts');
  const templatePath = path.join(packageRoot, 'src', 'api.mustache');
  const productJsonPath = path.join(repoRoot, 'product.json');
  const packageProductJsonPath = path.join(packageRoot, 'src', 'product.json');

  const apiFiles = await readAPIFiles(extensionApiTypePath);

  // skip if api.ts is already newer (from template or any extension API .d.ts file)
  const apiFilesStats = await Promise.all(Array.from(apiFiles.keys(), filePath => fs.stat(filePath)));
  const templatePathStats = await fs.stat(templatePath);
  const productJsonPathStats = await fs.stat(productJsonPath);
  try {
    const outputStats = await fs.stat(apiGeneratedFile);
    await fs.stat(packageProductJsonPath);
    const newestInputMtime = Math.max(
      ...apiFilesStats.map(stats => stats.mtimeMs),
      templatePathStats.mtimeMs,
      productJsonPathStats.mtimeMs,
    );
    if (outputStats.mtimeMs >= newestInputMtime) {
      console.debug(' 🚀 packages/api-mocks-vitest/src/@podman-desktop/api.ts up-to-date; skipping regeneration');
      return;
    }
  } catch {
    console.debug(' ⚙️ packages/api-mocks-vitest/src/@podman-desktop/api.ts does not exist yet; generating it now…');
  }
  // TypeScript 7 has no in-process parser: the sync API parses through a `tsc --api` child process
  const api = new API();
  const retainedFiles = Array.from(apiFiles, ([filePath, fileContent]) => api.createSourceFile(filePath, fileContent));
  let data: { namespaces: Namespaces; classes: Classes };
  try {
    data = extractNamespacesAndClassesFromAPI(retainedFiles.map(retained => retained.sourceFile));
  } finally {
    for (const retained of retainedFiles) {
      retained.dispose();
    }
    api.close();
  }
  const template = await fs.readFile(templatePath, 'utf-8');
  const content = Mustache.render(template, toTemplateData(data));

  await fs.mkdir(podmanDesktopApiMocksDir, { recursive: true });
  await fs.copyFile(productJsonPath, packageProductJsonPath);
  await fs.writeFile(apiGeneratedFile, content, 'utf-8');
  console.debug(' ✅ packages/api-mocks-vitest/src/@podman-desktop/api.ts has been generated.');
}
