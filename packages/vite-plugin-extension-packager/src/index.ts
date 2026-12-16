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
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { Plugin, ResolvedConfig } from 'vite';

/**
 * A file or folder copied in the build output folder:
 * - a path relative to the vite root (e.g. `'icon.png'`, `'media'`): copied keeping its relative path
 * - `{ src, dest }`: `src` (relative to the vite root, may be outside of it) copied to `dest` (relative to the build
 *   output folder), e.g. `{ src: '../../LICENSE', dest: 'LICENSE' }` in a multi-package repository
 */
export type ExtensionAsset = string | { src: string; dest: string };

export interface ExtensionPackagerOptions {
  /**
   * Files or folders copied as-is in the build output folder, e.g. `['icon.png', 'logo.png', 'media']`.
   *
   * Files in the `public/` folder are also copied by Vite itself.
   */
  assets?: ExtensionAsset[];
}

/** A file to emit: absolute source path and destination relative to the build output folder. */
export interface ResolvedAsset {
  source: string;
  fileName: string;
}

/** Files copied next to the bundle when they exist, like `npm pack` does. */
const EXTRA_FILES = ['README.md', 'LICENSE'];

/** package.json fields only useful in the source repository. */
const SOURCE_ONLY_FIELDS = ['scripts', 'devDependencies', '$schema'];

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Compute the package.json of the packaged extension: `main` is rewritten to be relative to the build output folder.
 *
 * @param packageJson the package.json of the extension source folder
 * @param root the extension source folder
 * @param outDir the absolute build output folder
 */
export function toPackagedPackageJson(
  packageJson: Record<string, unknown>,
  root: string,
  outDir: string,
): Record<string, unknown> {
  if (typeof packageJson['main'] !== 'string') {
    throw new Error(`missing "main" in ${join(root, 'package.json')}`);
  }
  const mainPath = resolve(root, packageJson['main']);
  if (!isInside(outDir, mainPath)) {
    throw new Error(`"main" (${packageJson['main']}) must point inside the build output folder ${outDir}`);
  }

  const packaged: Record<string, unknown> = { ...packageJson, main: `./${toPosix(relative(outDir, mainPath))}` };
  for (const field of SOURCE_ONLY_FIELDS) {
    delete packaged[field];
  }
  return packaged;
}

/**
 * List the files designated by the assets option.
 *
 * @returns every file to emit, folders being expanded recursively
 */
export async function resolveAssets(root: string, assets: ExtensionAsset[]): Promise<ResolvedAsset[]> {
  const resolved: ResolvedAsset[] = [];
  for (const asset of assets) {
    const { src, dest } = typeof asset === 'string' ? { src: asset, dest: asset } : asset;
    const source = resolve(root, src);
    if (typeof asset === 'string' && !isInside(root, source)) {
      throw new Error(`asset "${src}" must be inside ${root}, use { src, dest } to copy a file from outside`);
    }
    // dest is relative to the output folder: resolve it against a virtual root to validate it
    const virtualOutDir = resolve('/', 'out');
    const destination = resolve(virtualOutDir, dest);
    if (!isInside(virtualOutDir, destination)) {
      throw new Error(`asset destination "${dest}" must be inside the build output folder`);
    }
    if (!existsSync(source)) {
      throw new Error(`asset "${src}" does not exist in ${root}`);
    }
    if ((await stat(source)).isDirectory()) {
      const entries = await readdir(source, { recursive: true, withFileTypes: true });
      for (const entry of entries.filter(entry => entry.isFile())) {
        const file = join(entry.parentPath, entry.name);
        resolved.push({
          source: file,
          fileName: toPosix(relative(virtualOutDir, join(destination, relative(source, file)))),
        });
      }
    } else {
      resolved.push({ source, fileName: toPosix(relative(virtualOutDir, destination)) });
    }
  }
  return resolved;
}

/**
 * Vite plugin making the build output folder (`build.outDir`, usually `dist`) of an extension a self-contained
 * extension folder: Podman Desktop loads it as-is, and an extension image only needs `COPY dist/ /extension/`.
 *
 * It emits in the bundle:
 * - `package.json`, with `main` relative to the output folder
 * - `README.md` and `LICENSE`, when present
 * - the files and folders listed in the `assets` option
 */
export function extensionPackager(options: ExtensionPackagerOptions = {}): Plugin {
  let config: ResolvedConfig | undefined;
  return {
    name: 'podman-desktop:extension-packager',
    apply: 'build',
    configResolved(resolvedConfig): void {
      config = resolvedConfig;
    },
    async buildStart(): Promise<void> {
      if (!config) return;
      // rebuild in watch mode when the manifest or an asset changes
      this.addWatchFile(join(config.root, 'package.json'));
      for (const asset of await resolveAssets(config.root, options.assets ?? [])) {
        this.addWatchFile(asset.source);
      }
    },
    async generateBundle(): Promise<void> {
      if (!config) return;
      const root = config.root;
      const outDir = resolve(root, config.build.outDir);

      const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'));
      this.emitFile({
        type: 'asset',
        fileName: 'package.json',
        source: `${JSON.stringify(toPackagedPackageJson(packageJson, root, outDir), undefined, 2)}\n`,
      });

      // explicit assets win over the README.md / LICENSE found in the vite root
      const files = new Map<string, string>();
      for (const file of EXTRA_FILES.filter(file => existsSync(join(root, file)))) {
        files.set(file, join(root, file));
      }
      for (const asset of await resolveAssets(root, options.assets ?? [])) {
        files.set(asset.fileName, asset.source);
      }
      for (const [fileName, source] of files) {
        this.emitFile({ type: 'asset', fileName, source: await readFile(source) });
      }
    },
  };
}
