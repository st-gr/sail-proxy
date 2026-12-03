/**
 * Admin routes that only the CLI and the admin service call, never a web page: the npm install's API
 * keys, AWS credentials and configuration routes, and the Connections admin routes. In standalone mode
 * they have no authentication, so a page open in the developer's browser must not reach them (it could
 * create a key and read it from the answer, or rewrite the configuration):
 * - a request carrying an Origin header is a browser's cross-origin (or same-origin POST) request;
 * - a Sec-Fetch-Site header other than `none` is a browser's request a page started (an `<img>` or
 *   `<script>` tag, a same-origin fetch after DNS rebinding); `none` is the user's own navigation;
 * - standalone only: a Host header that does not name a loopback host is a page reached through DNS
 *   rebinding. The CLI always calls http://localhost:<PORT>, whatever address the gateway listens on.
 * The user's own navigation to an address the start banner prints (Sec-Fetch-Site: none, no Origin,
 * a localhost Host) still passes.
 * Outside standalone the admin calls with the service key and its own name for the gateway, so the
 * Host is not checked there. No CORS headers are sent on these routes (app.ts skips its global answer).
 */
import express from 'express';
import { isStandaloneMode } from '../config/unifiedAuthConfig';

const REFUSAL = { error: 'origin_not_allowed', message: 'This route does not answer browser requests' };
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The host of a Host header without its port, lower-cased; '' when there is none. */
function hostName(header: string | undefined): string {
  const value = (header ?? '').trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(0, end + 1);
  }
  const colon = value.indexOf(':');
  return colon === -1 ? value : value.slice(0, colon);
}

/** Whether the request comes from a web page (see above). */
export function isBrowserRequest(req: express.Request, standalone: boolean): boolean {
  if (req.headers.origin !== undefined) return true;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'none') return true;
  return standalone && !LOOPBACK_HOSTS.has(hostName(req.headers.host));
}

/** Refuses a browser request with 403 before anything else. */
export function noBrowserRequests(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (isBrowserRequest(req, isStandaloneMode())) {
    res.status(403).json(REFUSAL);
    return;
  }
  next();
}
