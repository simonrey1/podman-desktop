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
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { extensionPackager, packageExtension } from './index.ts';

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

test('copies package.json, README and the files entries only', async () => {
  await writeTree({
    'package.json': JSON.stringify({ name: 'my-ext', files: ['dist', 'icon.png'] }),
    'README.md': '# readme',
    'dist/extension.js': 'code',
    'icon.png': 'png',
    'src/extension.ts': 'source',
    'tsconfig.json': '{}',
  });

  const destination = await packageExtension(root);

  expect(destination).toBe(join(root, 'builtin', 'my-ext'));
  expect(new Set(await readdir(destination))).toEqual(new Set(['README.md', 'dist', 'icon.png', 'package.json']));
  expect(await readdir(join(destination, 'dist'))).toEqual(['extension.js']);
});

test('cleans the output folder, including legacy .cdix folders', async () => {
  await writeTree({
    'package.json': JSON.stringify({ name: 'my-ext', files: ['dist'] }),
    'dist/extension.js': 'code',
    'builtin/my-ext.cdix/package.json': '{}',
    'builtin/my-ext/stale.txt': 'stale',
  });

  await packageExtension(root);

  expect(await readdir(join(root, 'builtin'))).toEqual(['my-ext']);
  expect(existsSync(join(root, 'builtin', 'my-ext', 'stale.txt'))).toBeFalsy();
});

test('supports a custom outDir', async () => {
  await writeTree({
    'package.json': JSON.stringify({ name: 'my-ext', files: ['dist'] }),
    'dist/extension.js': 'code',
  });

  const destination = await packageExtension(root, { outDir: 'out' });

  expect(destination).toBe(join(root, 'out', 'my-ext'));
});

test('fails when files is missing', async () => {
  await writeTree({ 'package.json': JSON.stringify({ name: 'my-ext' }) });

  await expect(packageExtension(root)).rejects.toThrow('missing "files"');
});

test('fails when a files entry does not exist', async () => {
  await writeTree({ 'package.json': JSON.stringify({ name: 'my-ext', files: ['dist', 'missing.png'] }), 'dist/a': '' });

  await expect(packageExtension(root)).rejects.toThrow('"missing.png" does not exist');
});

test('fails when a files entry escapes the extension folder', async () => {
  await writeTree({ 'package.json': JSON.stringify({ name: 'my-ext', files: ['../outside'] }) });

  await expect(packageExtension(root)).rejects.toThrow('must be inside');
});

test('plugin only applies to build', () => {
  expect(extensionPackager().apply).toBe('build');
});
