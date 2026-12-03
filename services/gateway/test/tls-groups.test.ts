/**
 * The key-exchange groups the gateway offers on outbound TLS (src/utils/tlsGroups.ts).
 *
 * The handshake tests need no certificate: an ECDHE-PSK cipher on TLS 1.2 still negotiates a key-exchange
 * group, and the client below passes no group of its own, so the group that comes out shows the process
 * default at work.
 */
import fs from 'fs';
import path from 'path';
import tls from 'tls';
import type { AddressInfo } from 'net';
import { CLASSIC_TLS_GROUPS, applyTlsGroups, resolveTlsGroups } from '../src/utils/tlsGroups';

const PSK = Buffer.alloc(32, 7);
const PSK_CIPHER = 'ECDHE-PSK-CHACHA20-POLY1305';

/** One handshake against a local server that accepts only `serverGroup`; resolves with the negotiated group. */
function handshake(serverGroup: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = tls.createServer(
      { ciphers: PSK_CIPHER, maxVersion: 'TLSv1.2', ecdhCurve: serverGroup, pskCallback: () => PSK },
      (socket) => socket.end()
    );
    server.on('tlsClientError', () => undefined);
    server.listen(0, '127.0.0.1', () => {
      const client = tls.connect(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          ciphers: PSK_CIPHER,
          maxVersion: 'TLSv1.2',
          checkServerIdentity: () => undefined,
          pskCallback: () => ({ psk: PSK, identity: 'tls-groups-test' })
        },
        () => {
          const info = client.getEphemeralKeyInfo() as { name?: string };
          client.destroy();
          server.close(() => resolve(String(info.name)));
        }
      );
      client.on('error', (error) => server.close(() => reject(error)));
    });
  });
}

describe('outbound TLS key-exchange groups', () => {
  const runtimeDefault = tls.DEFAULT_ECDH_CURVE;

  afterEach(() => {
    tls.DEFAULT_ECDH_CURVE = runtimeDefault;
  });

  describe('resolveTlsGroups', () => {
    it('offers the classic groups when nothing is set, and none of them is post-quantum', () => {
      expect(resolveTlsGroups({})).toEqual({ groups: CLASSIC_TLS_GROUPS, source: 'default' });
      expect(CLASSIC_TLS_GROUPS).toBe('X25519:prime256v1:X448:secp521r1:secp384r1');
      expect(CLASSIC_TLS_GROUPS).not.toMatch(/mlkem|kyber/i);
    });

    it('treats an empty TLS_GROUPS like an unset one', () => {
      expect(resolveTlsGroups({ TLS_GROUPS: '  ' })).toEqual({ groups: CLASSIC_TLS_GROUPS, source: 'default' });
    });

    it('takes the list from TLS_GROUPS', () => {
      expect(resolveTlsGroups({ TLS_GROUPS: ' prime256v1:secp384r1 ' })).toEqual({ groups: 'prime256v1:secp384r1', source: 'env' });
    });

    it('leaves the runtime default alone with TLS_GROUPS=auto', () => {
      expect(resolveTlsGroups({ TLS_GROUPS: 'auto' })).toEqual({ groups: null, source: 'runtime' });
      expect(resolveTlsGroups({ TLS_GROUPS: 'AUTO' })).toEqual({ groups: null, source: 'runtime' });
    });

    it('falls back to the classic groups when TLS_GROUPS names a group the runtime does not know', () => {
      expect(resolveTlsGroups({ TLS_GROUPS: 'X25519:no-such-group' })).toEqual({
        groups: CLASSIC_TLS_GROUPS,
        source: 'default',
        rejected: 'X25519:no-such-group'
      });
    });
  });

  describe('applyTlsGroups', () => {
    it('makes the classic groups the process default', () => {
      const result = applyTlsGroups({});
      expect(result.groups).toBe(CLASSIC_TLS_GROUPS);
      expect(tls.DEFAULT_ECDH_CURVE).toBe(CLASSIC_TLS_GROUPS);
    });

    it('does not touch the process default with TLS_GROUPS=auto', () => {
      tls.DEFAULT_ECDH_CURVE = 'prime256v1';
      applyTlsGroups({ TLS_GROUPS: 'auto' });
      expect(tls.DEFAULT_ECDH_CURVE).toBe('prime256v1');
    });

    it('a client with no TLS options of its own negotiates a group from the applied list', async () => {
      applyTlsGroups({});
      await expect(handshake('secp384r1')).resolves.toBe('secp384r1');
      await expect(handshake('X25519')).resolves.toBe('X25519');
    });

    it('a client with no TLS options of its own cannot use a group outside the applied list', async () => {
      applyTlsGroups({ TLS_GROUPS: 'prime256v1' });
      await expect(handshake('secp384r1')).rejects.toThrow(/handshake/i);
      await expect(handshake('prime256v1')).resolves.toBe('prime256v1');
    });
  });

  describe('the gateway entry point', () => {
    it('applies the groups right after the environment is loaded, before any other module', () => {
      const source = fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
      const imports = source.split('\n').filter((line) => /^import\s/.test(line));
      expect(imports[0]).toBe("import 'dotenv/config';");
      expect(imports[1]).toBe("import { tlsGroups } from './applyTlsGroups';");
    });

    it('the module it imports applies the groups when it is loaded', () => {
      jest.isolateModules(() => {
        tls.DEFAULT_ECDH_CURVE = 'prime256v1';
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const loaded = require('../src/applyTlsGroups') as { tlsGroups: { groups: string | null } };
        expect(loaded.tlsGroups.groups).toBe(tls.DEFAULT_ECDH_CURVE);
        expect(tls.DEFAULT_ECDH_CURVE).not.toBe('prime256v1');
      });
    });
  });
});
