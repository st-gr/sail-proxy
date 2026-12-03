/**
 * The key-exchange groups the gateway offers on outbound TLS.
 *
 * Node 24 runs on OpenSSL 3.5, which offers the post-quantum group X25519MLKEM768 next to the classic ones.
 * SAP AI Core's API endpoint drops a share of such handshakes: it holds the connection for 15 s and resets it
 * (measured on 2026-12-03 from Node 24: 8 of 250 new connections; none of 200 with classic groups only; none
 * of 150 from Node 20). The gateway therefore offers the groups OpenSSL offered before 3.5. It does so for the
 * whole process, because the calls to SAP share no HTTP client: they are spread over the default axios
 * instance and a WebSocket client.
 *
 * TLS_GROUPS overrules the list; `auto` leaves the runtime's own default, post-quantum group included.
 */
import tls from 'tls';

/** OpenSSL's default groups before 3.5, in its order. */
export const CLASSIC_TLS_GROUPS = 'X25519:prime256v1:X448:secp521r1:secp384r1';

export interface TlsGroups {
  /** The list in force, or null when the runtime's own default is left alone. */
  groups: string | null;
  source: 'default' | 'env' | 'runtime';
  /** A TLS_GROUPS value the runtime refused; the classic groups are used instead. */
  rejected?: string;
}

function knownToRuntime(groups: string): boolean {
  try {
    tls.createSecureContext({ ecdhCurve: groups });
    return true;
  } catch {
    return false;
  }
}

export function resolveTlsGroups(env: NodeJS.ProcessEnv): TlsGroups {
  const wanted = (env.TLS_GROUPS || '').trim();
  if (!wanted) return { groups: CLASSIC_TLS_GROUPS, source: 'default' };
  if (wanted.toLowerCase() === 'auto') return { groups: null, source: 'runtime' };
  if (!knownToRuntime(wanted)) return { groups: CLASSIC_TLS_GROUPS, source: 'default', rejected: wanted };
  return { groups: wanted, source: 'env' };
}

/** Makes the resolved groups the default of every TLS connection this process opens from now on. */
export function applyTlsGroups(env: NodeJS.ProcessEnv = process.env): TlsGroups {
  const resolved = resolveTlsGroups(env);
  if (resolved.groups) tls.DEFAULT_ECDH_CURVE = resolved.groups;
  return resolved;
}
