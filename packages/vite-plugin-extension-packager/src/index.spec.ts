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

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'vite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { extensionPackager, resolveAssets, toPackagedPackageJson } from './index.ts';

describe('toPackagedPackageJson', () => {
  const root = join('/', 'ext');
  const outDir = join(root, 'dist');

  test('rewrites main relative to the output folder', () => {
    const packaged = toPackagedPackageJson({ name: 'my-ext', main: './dist/extension.js' }, root, outDir);

    expect(packaged['main']).toBe('./extension.js');
  });

  test('removes source only fields and keeps the others', () => {
    const packaged = toPackagedPackageJson(
      {
        $schema: '../schemas/extension-schema.json',
        name: 'my-ext',
        main: './dist/extension.js',
        icon: 'icon.png',
        scripts: { build: 'vite build' },
        devDependencies: { vite: '1' },
        contributes: { commands: [] },
      },
      root,
      outDir,
    );

    expect(packaged).toEqual({
      name: 'my-ext',
      main: './extension.js',
      icon: 'icon.png',
      contributes: { commands: [] },
    });
  });

  test('fails when main is missing', () => {
    expect(() => toPackagedPackageJson({ name: 'my-ext' }, root, outDir)).toThrow('missing "main"');
  });

  test('fails when main is outside the output folder', () => {
    expect(() => toPackagedPackageJson({ name: 'my-ext', main: './src/extension.js' }, root, outDir)).toThrow(
      'must point inside the build output folder',
    );
  });
});

describe('vite build', () => {
  let root: string;

  async function writeTree(files: Record<string, string>): Promise<void> {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), content);
    }
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'extension-packager-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('makes the output folder a self-contained extension', async () => {
    await writeTree({
      'package.json': JSON.stringify({ name: 'my-ext', main: './dist/extension.js', scripts: { build: 'vite' } }),
      'README.md': '# readme',
      'src/extension.ts': 'export function activate(): void {}',
      'public/icon.png': 'png',
      'tests/ignored.ts': '',
    });

    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [extensionPackager()],
      build: {
        outDir: 'dist',
        lib: { entry: 'src/extension.ts', formats: ['cjs'], fileName: () => 'extension.js' },
      },
    });

    const files = await readdir(join(root, 'dist'));
    expect(new Set(files)).toEqual(new Set(['README.md', 'extension.js', 'icon.png', 'package.json']));
    const packageJson = JSON.parse(await readFile(join(root, 'dist', 'package.json'), 'utf-8'));
    expect(packageJson).toEqual({ name: 'my-ext', main: './extension.js' });
  });

  test('copies the assets keeping their relative path', async () => {
    await writeTree({
      'package.json': JSON.stringify({ name: 'my-ext', main: './dist/extension.js' }),
      LICENSE: 'license',
      'src/extension.ts': 'export function activate(): void {}',
      'icon.png': 'png',
      'media/logo.svg': 'svg',
      'media/fonts/icons.woff2': 'woff2',
      'other.png': 'not listed',
    });

    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [extensionPackager({ assets: ['icon.png', 'media'] })],
      build: {
        outDir: 'dist',
        lib: { entry: 'src/extension.ts', formats: ['cjs'], fileName: () => 'extension.js' },
      },
    });

    const files = await readdir(join(root, 'dist'), { recursive: true });
    expect(new Set(files)).toEqual(
      new Set([
        'LICENSE',
        'extension.js',
        'icon.png',
        'package.json',
        'media',
        join('media', 'logo.svg'),
        join('media', 'fonts'),
        join('media', 'fonts', 'icons.woff2'),
      ]),
    );
  });

  test('copies { src, dest } assets, including from outside the root', async () => {
    await writeTree({
      LICENSE: 'root license',
      'packages/backend/package.json': JSON.stringify({ name: 'my-ext', main: './dist/extension.js' }),
      'packages/backend/LICENSE': 'backend license',
      'packages/backend/src/extension.ts': 'export function activate(): void {}',
      'packages/backend/media/index.html': 'html',
    });
    const backend = join(root, 'packages', 'backend');

    await build({
      root: backend,
      configFile: false,
      logLevel: 'silent',
      plugins: [
        extensionPackager({
          assets: [
            { src: '../../LICENSE', dest: 'LICENSE' },
            { src: 'media', dest: 'web' },
          ],
        }),
      ],
      build: {
        outDir: 'dist',
        lib: { entry: 'src/extension.ts', formats: ['cjs'], fileName: () => 'extension.js' },
      },
    });

    expect(await readFile(join(backend, 'dist', 'LICENSE'), 'utf-8')).toBe('root license');
    expect(await readFile(join(backend, 'dist', 'web', 'index.html'), 'utf-8')).toBe('html');
  });

  test('resolveAssets fails when a { src, dest } destination escapes the output folder', async () => {
    await writeTree({ 'icon.png': 'png' });

    await expect(resolveAssets(root, [{ src: 'icon.png', dest: '../icon.png' }])).rejects.toThrow(
      'must be inside the build output folder',
    );
  });

  test('resolveAssets fails when an asset does not exist', async () => {
    await expect(resolveAssets(root, ['missing.png'])).rejects.toThrow('"missing.png" does not exist');
  });

  test('resolveAssets fails when an asset is outside the root', async () => {
    await expect(resolveAssets(root, ['../outside.png'])).rejects.toThrow('must be inside');
  });

  test('plugin only applies to build', () => {
    expect(extensionPackager().apply).toBe('build');
  });
});
