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

import { type Dirent, existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path, { join } from 'node:path';

import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { ExtensionAnalyzer } from '/@/plugin/extension/extension-analyzer.js';
import { ExtensionsBundle } from '/@/plugin/extension/local/extensions-bundle.js';

vi.mock(import('node:fs'));
vi.mock(import('node:fs/promises'));

// mock fs.promises.readdir and use Dirent<string> as return type
const readdirMock = vi.mocked(
  readdir as (path: string, options?: { withFileTypes: true }) => Promise<Dirent<string>[]>,
);

const EXTENSION_ANALYZER = {
  analyzeExtension: vi.fn(),
} as unknown as ExtensionAnalyzer;

class ExtensionBundleTest extends ExtensionsBundle {
  public override async readDevelopmentFolders(folderPath: string): Promise<string[]> {
    return super.readDevelopmentFolders(folderPath);
  }

  public override async readProductionFolders(folderPath: string): Promise<string[]> {
    return super.readProductionFolders(folderPath);
  }
}

let extensionBundle: ExtensionBundleTest;

/** make existsSync return true only for the given paths */
function existing(...paths: string[]): void {
  const set = new Set(paths);
  vi.mocked(existsSync).mockImplementation(path => set.has(String(path)));
}

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, 'resourcesPath', {
    value: '/resources',
  });

  extensionBundle = new ExtensionBundleTest(EXTENSION_ANALYZER);
});

test('should load extensions & extensions-extra', async () => {
  vi.stubEnv('PROD', true);

  const readProductionFoldersMock = vi.spyOn(extensionBundle, 'readProductionFolders');
  readProductionFoldersMock.mockResolvedValue([]);
  const readDevelopmentFoldersMock = vi.spyOn(extensionBundle, 'readDevelopmentFolders');
  readDevelopmentFoldersMock.mockResolvedValue([]);

  await extensionBundle.init();

  expect(readProductionFoldersMock).toHaveBeenCalledOnce();
  const prodFolder = readProductionFoldersMock.mock.calls[0]?.[0];
  expect(prodFolder?.endsWith('extensions')).toBeTruthy();

  expect(readDevelopmentFoldersMock).toHaveBeenCalledOnce();
  const devFolder = readDevelopmentFoldersMock.mock.calls[0]?.[0];
  expect(devFolder).toEqual(path.join(process.resourcesPath, 'extensions-extra'));
});

test('should call ExtensionAnalyzer#analyzeExtension with bundled true', async () => {
  vi.stubEnv('PROD', true);

  const readProductionFoldersMock = vi.spyOn(extensionBundle, 'readProductionFolders');
  readProductionFoldersMock.mockResolvedValue(['foo-bar']);
  const readDevelopmentFoldersMock = vi.spyOn(extensionBundle, 'readDevelopmentFolders');
  readDevelopmentFoldersMock.mockResolvedValue([]);

  await extensionBundle.init();

  expect(EXTENSION_ANALYZER.analyzeExtension).toHaveBeenCalledExactlyOnceWith({
    bundled: true,
    devMode: false,
    extensionPath: 'foo-bar',
    removable: false,
  });
});

describe('loading extension folders', () => {
  const fileEntry = {
    isDirectory: () => false,
  } as unknown as Dirent<string>;
  const nodeModulesEntry = {
    isDirectory: () => true,
    name: 'node_modules',
  } as unknown as Dirent<string>;
  const dirEntry = {
    isDirectory: () => true,
    name: 'extension1',
  } as unknown as Dirent<string>;
  const dirEntry2 = {
    isDirectory: () => true,
    name: 'extension2',
  } as unknown as Dirent<string>;
  const dirEntry3 = {
    isDirectory: () => true,
    name: 'extension3',
  } as unknown as Dirent<string>;
  const dirEntry4 = {
    isDirectory: () => true,
    name: 'extension4',
  } as unknown as Dirent<string>;

  describe('in dev mode', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
      vi.resetAllMocks();
    });

    test('ignores files', async () => {
      readdirMock.mockResolvedValue([fileEntry]);

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).length(0);
    });
    test('if folder does not exists do not readdir', async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).length(0);
      expect(readdirMock).not.toHaveBeenCalled();
    });
    test('ignores node_modules folders', async () => {
      readdirMock.mockResolvedValue([nodeModulesEntry]);

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).length(0);
    });
    test('ignores folders without package.json', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path');

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).length(0);
    });

    test('recognizes a plain extension when only ext/package.json is present', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path', join('path', 'extension1', 'package.json'));

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).toEqual([join('path', 'extension1')]);
    });

    test('recognizes as an api extension when only ext/packages/extension/package.json is present', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path', join('path', 'extension1', 'packages', 'extension', 'package.json'));

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).toEqual([join('path', 'extension1', 'packages', 'extension')]);
    });

    test('recognizes as an api extension when ext/package.json and ext/packages/extension/package.json are present', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing(
        'path',
        join('path', 'extension1', 'package.json'),
        join('path', 'extension1', 'packages', 'extension', 'package.json'),
      );

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).toEqual([join('path', 'extension1', 'packages', 'extension')]);
    });

    test('prefers the dist folder when it contains a package.json', async () => {
      readdirMock.mockResolvedValue([dirEntry, dirEntry2]);
      existing(
        'path',
        join('path', 'extension1', 'package.json'),
        join('path', 'extension1', 'dist', 'package.json'),
        join('path', 'extension2', 'packages', 'extension', 'package.json'),
        join('path', 'extension2', 'packages', 'extension', 'dist', 'package.json'),
      );

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).toEqual([
        join('path', 'extension1', 'dist'),
        join('path', 'extension2', 'packages', 'extension', 'dist'),
      ]);
    });

    test('works correctly for multiple different extensions, files and empty folders', async () => {
      readdirMock.mockResolvedValue([fileEntry, dirEntry, dirEntry2, dirEntry3, dirEntry4]);
      existing(
        'path',
        // an api extension
        join('path', 'extension1', 'packages', 'extension', 'package.json'),
        // a plain extension
        join('path', 'extension2', 'package.json'),
        // priority to an api extension
        join('path', 'extension3', 'package.json'),
        join('path', 'extension3', 'packages', 'extension', 'package.json'),
        // extension4: no package.json, ignored
      );

      const folders = await extensionBundle.readDevelopmentFolders('path');

      expect(folders).toEqual([
        join('path', 'extension1', 'packages', 'extension'),
        join('path', 'extension2'),
        join('path', 'extension3', 'packages', 'extension'),
      ]);
    });
  });

  describe('in prod mode', () => {
    test('ignores files', async () => {
      readdirMock.mockResolvedValue([fileEntry]);

      const folders = await extensionBundle.readProductionFolders('path');

      expect(folders).length(0);
    });
    test('ignores node_modules folders', async () => {
      readdirMock.mockResolvedValue([nodeModulesEntry]);

      const folders = await extensionBundle.readProductionFolders('path');

      expect(folders).length(0);
    });
    test.each([
      ['plain extension', join('path', 'extension1', 'dist')],
      ['api extension', join('path', 'extension1', 'packages', 'extension', 'dist')],
    ])('recognizes a packaged %s', async (_, expected) => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path', join(expected, 'package.json'), join('path', 'extension1', 'builtin', 'extension1.cdix'));

      const folders = await extensionBundle.readProductionFolders('path');

      expect(folders).toEqual([expected]);
    });
    test('recognizes a legacy plain extension', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path', join('path', 'extension1', 'builtin', 'extension1.cdix'));

      const folders = await extensionBundle.readProductionFolders('path');

      expect(folders).toEqual([join('path', 'extension1', 'builtin', 'extension1.cdix')]);
    });
    test('recognizes a legacy api extension when nothing else is present', async () => {
      readdirMock.mockResolvedValue([dirEntry]);
      existing('path');

      const folders = await extensionBundle.readProductionFolders('path');

      expect(folders).toEqual([join('path', 'extension1', 'packages', 'extension', 'builtin', 'extension1.cdix')]);
    });
  });
});
