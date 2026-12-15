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
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { Plugin, ResolvedConfig } from 'vite';

/** Files copied next to the bundle when they exist, like `npm pack` does. */
const EXTRA_FILES = ['README.md', 'LICENSE'];

/** package.json fields only useful in the source repository. */
const SOURCE_ONLY_FIELDS = ['scripts', 'devDependencies', '$schema'];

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
  const main = relative(outDir, resolve(root, packageJson['main']));
  if (main === '' || main.startsWith('..') || isAbsolute(main)) {
    throw new Error(`"main" (${packageJson['main']}) must point inside the build output folder ${outDir}`);
  }

  const packaged: Record<string, unknown> = { ...packageJson, main: `./${main.split(sep).join('/')}` };
  for (const field of SOURCE_ONLY_FIELDS) {
    delete packaged[field];
  }
  return packaged;
}

/**
 * Vite plugin making the build output folder (`build.outDir`, usually `dist`) of a built-in extension a
 * self-contained extension folder that Podman Desktop loads, in development and in production.
 *
 * It emits in the bundle:
 * - `package.json`, with `main` relative to the output folder
 * - `README.md` and `LICENSE`, when present
 *
 * Static assets (icons, logos, fonts) go in the `public/` folder of the extension, which Vite copies as-is.
 */
export function extensionPackager(): Plugin {
  let config: ResolvedConfig | undefined;
  return {
    name: 'podman-desktop:extension-packager',
    apply: 'build',
    configResolved(resolvedConfig): void {
      config = resolvedConfig;
    },
    buildStart(): void {
      if (!config) return;
      // rebuild in watch mode when the manifest changes
      this.addWatchFile(join(config.root, 'package.json'));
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

      for (const file of EXTRA_FILES) {
        const path = join(root, file);
        if (existsSync(path)) {
          this.emitFile({ type: 'asset', fileName: file, source: await readFile(path) });
        }
      }
    },
  };
}
