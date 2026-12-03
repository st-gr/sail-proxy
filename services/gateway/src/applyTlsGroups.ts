/**
 * Applies the outbound TLS key-exchange groups when it is loaded (see utils/tlsGroups.ts). The gateway's entry
 * point imports it right after the environment, so that no module loaded later can open a connection first.
 */
import { applyTlsGroups } from './utils/tlsGroups';

export const tlsGroups = applyTlsGroups();
