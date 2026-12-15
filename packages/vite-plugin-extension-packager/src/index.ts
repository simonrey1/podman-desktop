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

import { existsSync } from 'node:fs';
import { cp, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import type { Plugin, ResolvedConfig } from 'vite';

export interface ExtensionPackagerOptions {
  /**
   * Folder (relative to the vite root) receiving the packaged extension.
   * The extension is written to `<outDir>/<package name>`.
   * @default 'builtin'
   */
  outDir?: string;
}

/** Files always shipped when they exist, like `npm pack` does. */
const ALWAYS_INCLUDED = ['package.json', 'README.md', 'LICENSE'];

interface PackageJson {
  name?: string;
  files?: string[];
}

/**
 * Copy the files composing an extension from `root` into `<root>/<outDir>/<name>`.
 *
 * @returns the destination folder
 */
export async function packageExtension(root: string, options: ExtensionPackagerOptions = {}): Promise<string> {
  const packageJson: PackageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'));
  if (!packageJson.name) {
    throw new Error(`missing "name" in ${join(root, 'package.json')}`);
  }
  if (!Array.isArray(packageJson.files) || packageJson.files.length === 0) {
    throw new Error(
      `missing "files" in ${join(root, 'package.json')}: list the files to ship (e.g. ["dist", "icon.png"])`,
    );
  }

  const outDir = resolve(root, options.outDir ?? 'builtin');
  const destination = join(outDir, packageJson.name);

  const entries = new Set<string>();
  for (const entry of ALWAYS_INCLUDED) {
    if (existsSync(join(root, entry))) entries.add(entry);
  }
  for (const entry of packageJson.files) {
    const source = resolve(root, entry);
    const rel = relative(root, source);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`"files" entry "${entry}" must be inside ${root}`);
    }
    if (!existsSync(source)) {
      throw new Error(`"files" entry "${entry}" does not exist in ${root}`);
    }
    entries.add(rel);
  }

  // start from a clean folder so removed files do not linger (also removes legacy `<name>.cdix` folders)
  await rm(outDir, { recursive: true, force: true });
  await Promise.all(
    [...entries].map(entry => cp(join(root, entry), join(destination, entry), { recursive: true, dereference: true })),
  );
  return destination;
}

/**
 * Vite plugin packaging a built-in extension once the bundle has been written (works with `--watch`).
 */
export function extensionPackager(options: ExtensionPackagerOptions = {}): Plugin {
  let config: ResolvedConfig | undefined;
  return {
    name: 'podman-desktop:extension-packager',
    apply: 'build',
    configResolved(resolvedConfig): void {
      config = resolvedConfig;
    },
    async closeBundle(): Promise<void> {
      if (!config) return;
      const destination = await packageExtension(config.root, options);
      config.logger.info(`packaged extension in ${relative(config.root, destination)}`);
    },
  };
}
