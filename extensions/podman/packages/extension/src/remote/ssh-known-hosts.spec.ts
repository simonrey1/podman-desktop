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

import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import * as extensionApi from '@podman-desktop/api';
import { generatePrivateKey, type Key, parseKey } from 'sshpk';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { KnownHostKeys, SshKnownHosts } from './ssh-known-hosts';

vi.mock(import('node:fs/promises'));
vi.mock(import('node:os'));

class TestSshKnownHosts extends SshKnownHosts {
  toKnownHostsAddress(host: string, port: number): string {
    return super.toKnownHostsAddress(host, port);
  }
}

interface HostKey {
  // OpenSSH public key line: `<type> <base64>`
  line: string;
  // the key blob an SSH server presents
  blob: Buffer;
}

function toHostKey(publicKey: Key): HostKey {
  const line = publicKey.toString('ssh');
  return { line, blob: Buffer.from(line.split(' ')[1] ?? '', 'base64') };
}

const ed25519 = toHostKey(generatePrivateKey('ed25519').toPublic());
const otherEd25519 = toHostKey(generatePrivateKey('ed25519').toPublic());
const ecdsa = toHostKey(generatePrivateKey('ecdsa').toPublic());
// sshpk cannot generate RSA keys
const rsa = toHostKey(
  parseKey(
    'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQC7SwbTUfPNNS9T+VBERmaC97KAoB9GVuLMUaSG3ILaPZGW9FHhFsR/63AyW4ChdKcvIp5RccbQaNx6LtZkCuMCxtEA01LvOOJmyNtd3qD8enYt2DpogiJr52LZIb115MDVOnwleoW9zXkHeWJXtK0Z6dCXi0J94/gH37dk+V4C8w==',
    'ssh',
  ),
);

function sshKeygenError(exitCode: number, stderr = ''): extensionApi.RunError {
  return {
    name: 'RunError',
    message: `ssh-keygen exited with code ${exitCode}`,
    command: 'ssh-keygen',
    exitCode,
    stdout: '',
    stderr,
    cancelled: false,
    killed: false,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('KnownHostKeys', () => {
  test('trusts a key recorded for the host', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `# Host server.example found: line 1 \nserver.example ${ed25519.line}\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('trusted');
  });

  test('trusts a key recorded under a hashed host name', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `# Host server.example found: line 1 \r\n|1|c2FsdA==|aGFzaA== ${ed25519.line}\r\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('trusted');
  });

  test('reports a key that differs from the recorded ones as changed', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(`server.example ${ed25519.line}`);

    expect(keys.check(otherEd25519.blob)).toBe('changed');
  });

  test('trusts any of several recorded keys', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `server.example ${otherEd25519.line}\nserver.example ${ed25519.line} comment\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('trusted');
  });

  test('reports a revoked key as revoked, even when it is also recorded as trusted', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `server.example ${ed25519.line}\n# Host server.example found: line 2 REVOKED\n@revoked server.example ${ed25519.line}\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('revoked');
  });

  test('reports a host with no recorded key as unknown', () => {
    expect(new KnownHostKeys([]).check(ed25519.blob)).toBe('unknown');
  });

  test('reports a host with only revoked keys as unknown for other keys', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(`@revoked server.example ${otherEd25519.line}`);

    expect(keys.check(ed25519.blob)).toBe('unknown');
  });

  test('skips @cert-authority lines', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `# Host server.example found: line 1 CA\n@cert-authority *.example ${otherEd25519.line}\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('unknown');
    expect(keys.getHostKeyAlgorithms()).toBeUndefined();
  });

  test('skips lines that cannot be parsed', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      `server.example ssh-ed25519 not-base64\nserver.example\nserver.example ${ed25519.line}\n`,
    );

    expect(keys.check(ed25519.blob)).toBe('trusted');
    expect(keys.check(otherEd25519.blob)).toBe('changed');
  });

  test('negotiates only the algorithms of the recorded keys', () => {
    const keys = KnownHostKeys.fromSshKeygenOutput(
      [
        `server.example ${ecdsa.line}`,
        `server.example ${rsa.line}`,
        `server.example ${otherEd25519.line}`,
        `@revoked server.example ${ed25519.line}`,
      ].join('\n'),
    );

    expect(keys.getHostKeyAlgorithms()).toEqual([
      'ecdsa-sha2-nistp256',
      'rsa-sha2-512',
      'rsa-sha2-256',
      'ssh-rsa',
      'ssh-ed25519',
    ]);
  });

  test('keeps the default algorithms for an unknown host', () => {
    expect(new KnownHostKeys([]).getHostKeyAlgorithms()).toBeUndefined();
  });
});

describe('SshKnownHosts', () => {
  const knownHostsPath = join('home', '.ssh', 'known_hosts');
  let sshKnownHosts: TestSshKnownHosts;

  beforeEach(() => {
    vi.mocked(homedir).mockReturnValue('home');
    vi.mocked(access).mockResolvedValue(undefined);
    sshKnownHosts = new TestSshKnownHosts();
  });

  test.each([
    { host: 'server.example', port: 22, expected: 'server.example' },
    { host: 'server.example', port: Number.NaN, expected: 'server.example' },
    { host: 'server.example', port: 2222, expected: '[server.example]:2222' },
    { host: '2001:db8::1', port: 22, expected: '2001:db8::1' },
    { host: '2001:db8::1', port: 2222, expected: '[2001:db8::1]:2222' },
  ])('records $host on port $port as $expected', ({ host, port, expected }) => {
    expect(sshKnownHosts.toKnownHostsAddress(host, port)).toBe(expected);
  });

  test('looks up the host with ssh-keygen', async () => {
    vi.mocked(extensionApi.process.exec).mockResolvedValue({
      command: 'ssh-keygen',
      stdout: `# Host [server.example]:2222 found: line 1 \n[server.example]:2222 ${ed25519.line}\n`,
      stderr: '',
    });

    const keys = await sshKnownHosts.lookup('server.example', 2222);

    expect(extensionApi.process.exec).toHaveBeenCalledWith('ssh-keygen', [
      '-F',
      '[server.example]:2222',
      '-f',
      knownHostsPath,
    ]);
    expect(keys.check(ed25519.blob)).toBe('trusted');
  });

  test('returns no keys when ssh-keygen does not find the host', async () => {
    vi.mocked(extensionApi.process.exec).mockRejectedValue(sshKeygenError(1));

    const keys = await sshKnownHosts.lookup('server.example', 22);

    expect(keys.check(ed25519.blob)).toBe('unknown');
  });

  test('returns no keys when known_hosts does not exist', async () => {
    vi.mocked(access).mockRejectedValue(new Error('ENOENT'));
    vi.mocked(extensionApi.process.exec).mockRejectedValue(sshKeygenError(255, 'Cannot stat known_hosts'));

    const keys = await sshKnownHosts.lookup('server.example', 22);

    expect(access).toHaveBeenCalledWith(knownHostsPath);
    expect(keys.check(ed25519.blob)).toBe('unknown');
  });

  test('fails when an existing known_hosts cannot be searched', async () => {
    const error = sshKeygenError(255, 'Permission denied');
    vi.mocked(extensionApi.process.exec).mockRejectedValue(error);

    await expect(sshKnownHosts.lookup('server.example', 22)).rejects.toBe(error);
  });
});
