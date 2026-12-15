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
  public override async readExtensionFolders(folderPath: string): Promise<string[]> {
    return super.readExtensionFolders(folderPath);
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
  vi.unstubAllEnvs();
  Object.defineProperty(process, 'resourcesPath', {
    value: '/resources',
  });

  extensionBundle = new ExtensionBundleTest(EXTENSION_ANALYZER);
});

test('should load extensions & extensions-extra in production', async () => {
  vi.stubEnv('PROD', true);
  const readExtensionFoldersMock = vi.spyOn(extensionBundle, 'readExtensionFolders');
  readExtensionFoldersMock.mockResolvedValue([]);

  await extensionBundle.init();

  expect(readExtensionFoldersMock).toHaveBeenCalledTimes(2);
  expect(readExtensionFoldersMock.mock.calls[0]?.[0]?.endsWith('extensions')).toBeTruthy();
  expect(readExtensionFoldersMock.mock.calls[1]?.[0]).toEqual(path.join(process.resourcesPath, 'extensions-extra'));
});

test('should only load extensions in development', async () => {
  vi.stubEnv('PROD', false);
  const readExtensionFoldersMock = vi.spyOn(extensionBundle, 'readExtensionFolders');
  readExtensionFoldersMock.mockResolvedValue([]);

  await extensionBundle.init();

  expect(readExtensionFoldersMock).toHaveBeenCalledOnce();
  expect(readExtensionFoldersMock.mock.calls[0]?.[0]?.endsWith('extensions')).toBeTruthy();
});

test('should call ExtensionAnalyzer#analyzeExtension with bundled true', async () => {
  vi.stubEnv('PROD', true);
  const readExtensionFoldersMock = vi.spyOn(extensionBundle, 'readExtensionFolders');
  readExtensionFoldersMock.mockResolvedValueOnce(['foo-bar']).mockResolvedValueOnce([]);

  await extensionBundle.init();

  expect(EXTENSION_ANALYZER.analyzeExtension).toHaveBeenCalledExactlyOnceWith({
    bundled: true,
    devMode: false,
    extensionPath: 'foo-bar',
    removable: false,
  });
});

describe('readExtensionFolders', () => {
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

  const ext1 = join('path', 'extension1');
  const ext1Api = join(ext1, 'packages', 'extension');

  test('ignores files', async () => {
    existing('path');
    readdirMock.mockResolvedValue([fileEntry]);

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([]);
  });

  test('if folder does not exists do not readdir', async () => {
    existing();

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([]);
    expect(readdirMock).not.toHaveBeenCalled();
  });

  test('ignores node_modules folders', async () => {
    existing('path', join('path', 'node_modules', 'package.json'));
    readdirMock.mockResolvedValue([nodeModulesEntry]);

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([]);
  });

  test('ignores folders without package.json', async () => {
    existing('path');
    readdirMock.mockResolvedValue([dirEntry]);

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([]);
  });

  test.each([
    // packaged by vite-plugin-extension-packager, in development (source folder) and production (only dist)
    [
      'packaged api extension',
      [join(ext1Api, 'package.json'), join(ext1Api, 'dist', 'package.json')],
      join(ext1Api, 'dist'),
    ],
    ['packaged api extension (production)', [join(ext1Api, 'dist', 'package.json')], join(ext1Api, 'dist')],
    ['packaged plain extension', [join(ext1, 'package.json'), join(ext1, 'dist', 'package.json')], join(ext1, 'dist')],
    ['packaged plain extension (production)', [join(ext1, 'dist', 'package.json')], join(ext1, 'dist')],
    // not packaged (e.g. extensions-extra)
    ['api extension', [join(ext1Api, 'package.json')], ext1Api],
    ['plain extension', [join(ext1, 'package.json')], ext1],
    ['api extension over plain extension', [join(ext1, 'package.json'), join(ext1Api, 'package.json')], ext1Api],
    [
      'packaged api extension over packaged plain extension',
      [join(ext1, 'dist', 'package.json'), join(ext1Api, 'dist', 'package.json')],
      join(ext1Api, 'dist'),
    ],
  ])('recognizes a %s', async (_, files, expected) => {
    existing('path', ...files);
    readdirMock.mockResolvedValue([dirEntry]);

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([expected]);
  });

  test('works correctly for multiple different extensions, files and empty folders', async () => {
    readdirMock.mockResolvedValue([fileEntry, dirEntry, dirEntry2, dirEntry3, dirEntry4]);
    existing(
      'path',
      join(ext1Api, 'dist', 'package.json'),
      join('path', 'extension2', 'package.json'),
      join('path', 'extension3', 'dist', 'package.json'),
    );

    expect(await extensionBundle.readExtensionFolders('path')).toEqual([
      join(ext1Api, 'dist'),
      join('path', 'extension2'),
      join('path', 'extension3', 'dist'),
    ]);
  });
});
