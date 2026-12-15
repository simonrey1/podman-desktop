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
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { inject, injectable, postConstruct } from 'inversify';

import { type AnalyzedExtension, ExtensionAnalyzer } from '/@/plugin/extension/extension-analyzer.js';

@injectable()
export class ExtensionsBundle {
  #extensions: Array<AnalyzedExtension> = [];

  constructor(
    @inject(ExtensionAnalyzer)
    private extensionAnalyzer: ExtensionAnalyzer,
  ) {}

  all(): ReadonlyArray<AnalyzedExtension> {
    return this.#extensions;
  }

  @postConstruct()
  async init(): Promise<void> {
    // built-in extensions are loaded from the same folders in development and production
    const roots = [join(__dirname, '../../../extensions')];
    if (import.meta.env.PROD) {
      // in production mode, also load the remote extensions downloaded at packaging time
      roots.push(join(process.resourcesPath, 'extensions-extra'));
    }
    const folders = (await Promise.all(roots.map(root => this.readExtensionFolders(root)))).flat();

    this.#extensions = await Promise.all(
      folders.map(folder =>
        this.extensionAnalyzer.analyzeExtension({
          extensionPath: folder,
          removable: false,
          devMode: false,
          bundled: true,
        }),
      ),
    );
  }

  /**
   * Find the extensions in the sub folders of folderPath. For each sub folder, the first folder containing a
   * package.json is used, in this order:
   * - packages/extension/dist and dist: self-contained build output emitted by vite-plugin-extension-packager
   * - packages/extension and the sub folder itself: extensions without packaging (e.g. extensions-extra)
   */
  protected async readExtensionFolders(folderPath: string): Promise<string[]> {
    // only readdir on existing folder
    if (!existsSync(folderPath)) return [];

    const entries = await readdir(folderPath, { withFileTypes: true });
    // filter only directories ignoring node_modules directory
    return entries
      .filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
      .flatMap(directory => {
        const plainExtFolder = join(folderPath, directory.name);
        const apiExtFolder = join(plainExtFolder, 'packages', 'extension');
        const extensionFolder = [
          join(apiExtFolder, 'dist'),
          apiExtFolder,
          join(plainExtFolder, 'dist'),
          plainExtFolder,
        ].find(folder => existsSync(join(folder, 'package.json')));
        return extensionFolder ? [extensionFolder] : [];
      });
  }
}
