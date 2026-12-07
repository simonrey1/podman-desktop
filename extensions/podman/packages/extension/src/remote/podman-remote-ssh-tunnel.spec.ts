/**********************************************************************
 * Copyright (C) 2024 Red Hat, Inc.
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

import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import { type AddressInfo, createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client, type ConnectConfig, Server } from 'ssh2';
import { generatePrivateKey } from 'sshpk';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { PodmanRemoteSshTunnel } from './podman-remote-ssh-tunnel';
import { KnownHostKeys, lookupKnownHostKeys } from './ssh-known-hosts';

vi.mock(import('./ssh-known-hosts'), async importOriginal => ({
  ...(await importOriginal()),
  lookupKnownHostKeys: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.mocked(lookupKnownHostKeys).mockResolvedValue(new KnownHostKeys('server.example', []));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

class TestPodmanRemoteSshTunnel extends PodmanRemoteSshTunnel {
  isListening(): boolean {
    return super.isListening();
  }

  getSshConfig(): ConnectConfig {
    return super.getSshConfig();
  }

  registerSocketErrorHandler(socket: EventEmitter, peerSocket: { end(): unknown }, side: 'local' | 'remote'): void {
    super.registerSocketErrorHandler(socket, peerSocket, side);
  }
}

let dummyKey: string;
beforeAll(async () => {
  // generate on the fly a dummy key
  dummyKey = generatePrivateKey('ed25519').toString('ssh');
});

test('should be able to connect', async () => {
  let sshPort = 0;
  let connected = false;
  let authenticated = false;

  // create ssh server
  const sshServer = new Server(
    {
      hostKeys: [dummyKey],
      // explicitly identify as something non-OpenSSH
      // the server doesn't need to be OpenSSH, just needs to support some @openssh.com vendor extensions
      ident: 'some-custom-name',
    },
    client => {
      connected = true;

      client
        .on('authentication', ctx => {
          ctx.accept();
        })
        .on('ready', () => {
          authenticated = true;
        })
        .on('openssh.streamlocal', (accept, _reject, info) => {
          const stream = accept();
          stream.pipe(createConnection(info.socketPath)).pipe(stream);
        });
    },
  ).listen(0, '127.0.0.1', () => {
    const address: AddressInfo = sshServer.address() as AddressInfo;
    sshPort = address?.port;
  });

  // wait that the server is listening
  await vi.waitFor(() => expect(sshPort).toBeGreaterThan(0));

  // create a npipe/socket server
  // on windows it's an npipe, on macOS a socket file
  let socketOrNpipePathLocal: string;
  let socketOrNpipePathRemote: string;
  if (process.platform === 'win32') {
    socketOrNpipePathLocal = '\\\\.\\pipe\\test-local';
    socketOrNpipePathRemote = '\\\\.\\pipe\\test-remote';
  } else {
    socketOrNpipePathLocal = join(tmpdir(), 'test-local.sock');
    socketOrNpipePathRemote = join(tmpdir(), 'test-remote.sock');
  }

  // delete file if exists
  await rm(socketOrNpipePathLocal, { force: true });
  await rm(socketOrNpipePathRemote, { force: true });

  let listenReady = false;

  // start a remote server
  const npipeServer = createServer(socket => socket.end('pong')).listen(socketOrNpipePathRemote, () => {
    listenReady = true;
  });

  await vi.waitFor(() => expect(listenReady).toBeTruthy());

  const podmanRemoteSshTunnel = new TestPodmanRemoteSshTunnel(
    'localhost',
    sshPort,
    'foo',
    dummyKey,
    socketOrNpipePathRemote,
    socketOrNpipePathLocal,
  );

  podmanRemoteSshTunnel.connect();

  // wait authenticated and connected
  await vi.waitFor(() => expect(connected && authenticated && podmanRemoteSshTunnel.isListening()).toBeTruthy());

  // send a request to the tunnel using the socket path and expect the remote server's reply
  let received = '';
  const client = createConnection({ path: socketOrNpipePathLocal });
  client.on('data', data => {
    received += data.toString();
  });

  await vi.waitFor(() => expect(received).toBe('pong'));

  client.end();
  npipeServer.close();
});

test('disconnect should clear pending reconnect timeout', () => {
  vi.useFakeTimers();
  vi.spyOn(Client.prototype, 'connect').mockReturnThis();

  const podmanRemoteSshTunnel = new PodmanRemoteSshTunnel(
    'localhost',
    22,
    'foo',
    '',
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );
  const connectSpy = vi.spyOn(podmanRemoteSshTunnel, 'connect');

  podmanRemoteSshTunnel.connect();
  podmanRemoteSshTunnel.handleReconnect();
  podmanRemoteSshTunnel.disconnect();

  vi.advanceTimersByTime(30000);
  expect(connectSpy).toHaveBeenCalledTimes(1);
});

function hostKey(): { line: string; blob: Buffer } {
  const line = generatePrivateKey('ed25519').toPublic().toString('ssh');
  return { line, blob: Buffer.from(line.split(' ')[1] ?? '', 'base64') };
}

// connects a tunnel to server.example and returns the configuration given to the SSH client
async function connectWithKnownHosts(sshKeygenOutput: string): Promise<ConnectConfig> {
  vi.mocked(lookupKnownHostKeys).mockResolvedValue(
    KnownHostKeys.fromSshKeygenOutput('[server.example]:2222', sshKeygenOutput),
  );
  const connectSpy = vi.spyOn(Client.prototype, 'connect').mockReturnThis();
  const tunnel = new PodmanRemoteSshTunnel(
    'server.example',
    2222,
    'foo',
    dummyKey,
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );

  tunnel.connect();

  await vi.waitFor(() => expect(connectSpy).toHaveBeenCalledOnce());
  expect(lookupKnownHostKeys).toHaveBeenCalledWith('server.example', 2222);
  const config = connectSpy.mock.calls[0]?.[0];
  expect(config?.privateKey).toBe(dummyKey);
  return config ?? {};
}

function verifyHostKey(config: ConnectConfig, key: Buffer): boolean {
  const hostVerifier = config.hostVerifier as (key: Buffer) => boolean;
  return hostVerifier(key);
}

test('accepts the host key recorded in known_hosts and negotiates its algorithm', async () => {
  const key = hostKey();

  const config = await connectWithKnownHosts(`[server.example]:2222 ${key.line}`);

  expect(config.algorithms?.serverHostKey).toEqual(['ssh-ed25519']);
  expect(verifyHostKey(config, key.blob)).toBe(true);
});

test('rejects a host key that differs from the one recorded in known_hosts', async () => {
  const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  const config = await connectWithKnownHosts(`[server.example]:2222 ${hostKey().line}`);

  expect(verifyHostKey(config, hostKey().blob)).toBe(false);
  expect(logSpy).toHaveBeenCalledWith(
    'SSH host key for [server.example]:2222 does not match ~/.ssh/known_hosts, refusing to connect',
  );
});

test('rejects a host key revoked in known_hosts', async () => {
  const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const key = hostKey();

  const config = await connectWithKnownHosts(`@revoked [server.example]:2222 ${key.line}`);

  expect(verifyHostKey(config, key.blob)).toBe(false);
  expect(logSpy).toHaveBeenCalledWith(
    'SSH host key for [server.example]:2222 is revoked in ~/.ssh/known_hosts, refusing to connect',
  );
});

test('accepts the host key of a host missing from known_hosts', async () => {
  const config = await connectWithKnownHosts('');

  expect(config.algorithms?.serverHostKey).toBeUndefined();
  expect(verifyHostKey(config, hostKey().blob)).toBe(true);
});

test('does not connect and retries later when known_hosts cannot be read', async () => {
  vi.useFakeTimers();
  const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('ssh-keygen failed');
  vi.mocked(lookupKnownHostKeys).mockRejectedValueOnce(error);
  const connectSpy = vi.spyOn(Client.prototype, 'connect').mockReturnThis();
  const tunnel = new PodmanRemoteSshTunnel(
    'server.example',
    22,
    'foo',
    dummyKey,
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );

  tunnel.connect();

  await vi.waitFor(() => expect(logSpy).toHaveBeenCalledWith('SSH connection error:', error));
  expect(connectSpy).not.toHaveBeenCalled();
  expect(tunnel.status()).toBe('unknown');

  await vi.advanceTimersByTimeAsync(30000);
  expect(connectSpy).toHaveBeenCalledOnce();
  tunnel.disconnect();
});

test('does not connect when disconnected while known_hosts is being read', async () => {
  const connectSpy = vi.spyOn(Client.prototype, 'connect').mockReturnThis();
  const tunnel = new PodmanRemoteSshTunnel(
    'server.example',
    22,
    'foo',
    dummyKey,
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );

  tunnel.connect();
  tunnel.disconnect();

  await expect(vi.mocked(lookupKnownHostKeys).mock.results[0]?.value).resolves.toBeDefined();
  expect(connectSpy).not.toHaveBeenCalled();
});

test('logs safe configuration when either tunnel socket emits an error', () => {
  const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const tunnel = new TestPodmanRemoteSshTunnel('localhost', 22, 'foo', dummyKey, '/tmp/remote.sock', '/tmp/local.sock');
  tunnel.getSshConfig().password = 'test-password';
  tunnel.getSshConfig().passphrase = 'test-passphrase';
  const localSocket = new EventEmitter();
  const remoteSocket = new EventEmitter();
  const localEnd = vi.fn();
  const remoteEnd = vi.fn();
  tunnel.registerSocketErrorHandler(localSocket, { end: remoteEnd }, 'local');
  tunnel.registerSocketErrorHandler(remoteSocket, { end: localEnd }, 'remote');

  const localError = new Error('local socket failure');
  const remoteError = new Error('remote socket failure');
  localSocket.emit('error', localError);
  remoteSocket.emit('error', remoteError);

  expect(logSpy).toHaveBeenNthCalledWith(
    1,
    'Podman ssh tunnel local socket error using configuration',
    { host: 'localhost', port: 22, username: 'foo' },
    localError,
  );
  expect(logSpy).toHaveBeenNthCalledWith(
    2,
    'Podman ssh tunnel remote socket error using configuration',
    { host: 'localhost', port: 22, username: 'foo' },
    remoteError,
  );
  expect(logSpy).toHaveBeenCalledTimes(2);
  expect(localEnd).toHaveBeenCalledOnce();
  expect(remoteEnd).toHaveBeenCalledOnce();
  expect(logSpy.mock.calls.flat().join(' ')).not.toContain(dummyKey);
});

test('should use the provided private key over the ssh-agent', () => {
  const tunnel = new TestPodmanRemoteSshTunnel(
    'localhost',
    22,
    'foo',
    'my-private-key',
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );
  const config = tunnel.getSshConfig();
  expect(config.privateKey).toBe('my-private-key');
  expect(config.agent).toBeUndefined();
});

test('should fall back to the ssh-agent when no private key is provided', () => {
  vi.stubEnv('SSH_AUTH_SOCK', '/tmp/agent.sock');
  const tunnel = new TestPodmanRemoteSshTunnel(
    'localhost',
    22,
    'foo',
    undefined,
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );
  const config = tunnel.getSshConfig();
  expect(config.privateKey).toBeUndefined();
  expect(config.agent).toBe('/tmp/agent.sock');
});

test('should not set an agent when no private key and no ssh-agent are available', () => {
  vi.stubEnv('SSH_AUTH_SOCK', undefined);
  const tunnel = new TestPodmanRemoteSshTunnel(
    'localhost',
    22,
    'foo',
    undefined,
    '/tmp/remote.sock',
    '/tmp/local.sock',
  );
  const config = tunnel.getSshConfig();
  expect(config.privateKey).toBeUndefined();
  expect(config.agent).toBeUndefined();
});
