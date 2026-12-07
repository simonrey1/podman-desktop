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
import { homedir } from 'node:os';
import { join } from 'node:path';

import * as extensionApi from '@podman-desktop/api';
import type { ServerHostKeyAlgorithm } from 'ssh2';
import { utils } from 'ssh2';

export type HostKeyStatus = 'trusted' | 'unknown' | 'changed' | 'revoked';

interface KnownHostKey {
  revoked: boolean;
  type: string;
  key: Buffer;
}

// Signature algorithms a server can use for each known_hosts key type
const HOST_KEY_ALGORITHMS: Record<string, ServerHostKeyAlgorithm[]> = {
  'ssh-ed25519': ['ssh-ed25519'],
  'ecdsa-sha2-nistp256': ['ecdsa-sha2-nistp256'],
  'ecdsa-sha2-nistp384': ['ecdsa-sha2-nistp384'],
  'ecdsa-sha2-nistp521': ['ecdsa-sha2-nistp521'],
  'ssh-rsa': ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
};

/**
 * The host keys recorded for one host in `~/.ssh/known_hosts`.
 */
export class KnownHostKeys {
  readonly #keys: KnownHostKey[];

  constructor(
    readonly hostAddress: string,
    keys: KnownHostKey[],
  ) {
    this.#keys = keys;
  }

  /**
   * Builds the keys from `ssh-keygen -F` output, which lists the matching known_hosts lines:
   * `[@marker] <host patterns> <key type> <base64 key> [comment]`.
   * Lines that cannot be used are skipped, as OpenSSH does. `@cert-authority` lines are skipped
   * because they sign host certificates and are not host keys themselves.
   */
  static fromSshKeygenOutput(hostAddress: string, output: string): KnownHostKeys {
    const keys: KnownHostKey[] = [];
    for (const line of output.split(/\r?\n/)) {
      const fields = line.trim().split(/\s+/);
      if (!fields[0] || fields[0].startsWith('#')) {
        continue;
      }
      const marker = fields[0].startsWith('@') ? fields.shift() : undefined;
      if (marker && marker !== '@revoked') {
        continue;
      }
      const parsed = utils.parseKey(`${fields[1]} ${fields[2]}`);
      if (parsed instanceof Error) {
        continue;
      }
      keys.push({ revoked: marker === '@revoked', type: parsed.type, key: parsed.getPublicSSH() });
    }
    return new KnownHostKeys(hostAddress, keys);
  }

  check(key: Buffer): HostKeyStatus {
    if (this.#keys.some(known => known.revoked && known.key.equals(key))) {
      return 'revoked';
    }
    const trusted = this.#keys.filter(known => !known.revoked);
    if (trusted.length === 0) {
      return 'unknown';
    }
    return trusted.some(known => known.key.equals(key)) ? 'trusted' : 'changed';
  }

  /**
   * The host key algorithms to negotiate so that the server presents a key that can be checked
   * against the recorded ones, as the podman CLI does. A server holding several keys would
   * otherwise present one of a type that is not recorded and be reported as changed.
   * Undefined when no key is recorded, so the SSH client keeps its defaults.
   */
  get hostKeyAlgorithms(): ServerHostKeyAlgorithm[] | undefined {
    const algorithms = new Set(
      this.#keys.filter(known => !known.revoked).flatMap(known => HOST_KEY_ALGORITHMS[known.type] ?? []),
    );
    return algorithms.size > 0 ? Array.from(algorithms) : undefined;
  }
}

/**
 * The name under which known_hosts records a host: `host` on the default port, `[host]:port` otherwise.
 * Same format as OpenSSH's `put_host_port()` and Go's `knownhosts.Normalize()`.
 */
export function knownHostsAddress(host: string, port: number): string {
  return port && port !== 22 ? `[${host}]:${port}` : host;
}

/**
 * Looks up the keys recorded for a host in `~/.ssh/known_hosts`.
 * The lookup is delegated to `ssh-keygen -F` so that hashed host names and host patterns are matched by OpenSSH itself.
 */
export async function lookupKnownHostKeys(host: string, port: number): Promise<KnownHostKeys> {
  const hostAddress = knownHostsAddress(host, port);
  const knownHostsPath = join(homedir(), '.ssh', 'known_hosts');

  try {
    const { stdout } = await extensionApi.process.exec('ssh-keygen', ['-F', hostAddress, '-f', knownHostsPath]);
    return KnownHostKeys.fromSshKeygenOutput(hostAddress, stdout);
  } catch (error: unknown) {
    // ssh-keygen exits with 1 when the host is not found
    const hostNotFound = (error as Partial<extensionApi.RunError>)?.exitCode === 1;
    if (hostNotFound || !existsSync(knownHostsPath)) {
      return new KnownHostKeys(hostAddress, []);
    }
    throw error;
  }
}
