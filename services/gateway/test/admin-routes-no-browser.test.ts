/**
 * The npm install's own admin routes (/api/admin/api-keys, /aws/api-keys, /api/admin/api-config) have no
 * authentication in standalone mode: a page in the developer's browser must not reach them, also not
 * through DNS rebinding, and they send no CORS headers (middlewares/noBrowserRequests.ts). The CLI
 * (axios on http://localhost:<PORT>) and the user's own navigation to the addresses the start banner
 * prints (Sec-Fetch-Site: none) still pass. Outside standalone a browser request is refused as well.
 * Only refused requests and reads are sent here, so nothing is written.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { describe, it, expect, afterEach, afterAll } from '@jest/globals';
import request from 'supertest';

// The config service reads these when it is loaded: a copy, so a write that got through (a red run)
// changes nothing of the checkout.
const workDir = mkdtempSync(path.join(tmpdir(), 'admin-routes-no-browser-'));
copyFileSync(path.join(__dirname, '..', 'api_config.json'), path.join(workDir, 'api_config.json'));
process.env.CONFIG_FILE_PATH = path.join(workDir, 'api_config.json');
process.env.CONFIG_BACKUP_DIR = path.join(workDir, 'config-backups');
afterAll(() => { rmSync(workDir, { recursive: true, force: true }); });
// Modules read these when they are loaded (configService builds its Valkey publisher and subscriber
// from them, the validation cache its adapter). Set, not deleted: modelService and sapAIService call
// dotenv.config() while the imports load, and dotenv fills every variable that is unset from a
// developer's .env. Standalone, with addresses nothing listens on.
process.env.GATEWAY_STANDALONE = 'true';
process.env.UNIFIED_TOKEN_SYSTEM_ENABLED = 'false';
process.env.VALKEY_URL = 'redis://127.0.0.1:1';
process.env.ADMIN_SERVICE_URL = 'http://127.0.0.1:1';
import { ConfigLoader } from '../../../libs/config';
import { createApp } from '../src/app';

const MODE_VARS = ['GATEWAY_STANDALONE', 'UNIFIED_TOKEN_SYSTEM_ENABLED', 'VALKEY_URL', 'ADMIN_SERVICE_URL'];
const savedEnv = Object.fromEntries(MODE_VARS.map((name) => [name, process.env[name]]));
afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const BODY = { error: 'origin_not_allowed', message: 'This route does not answer browser requests' };

it('the modules were loaded in standalone mode with addresses nothing listens on: none from the shell or a .env', () => {
  expect(savedEnv).toEqual({ GATEWAY_STANDALONE: 'true', UNIFIED_TOKEN_SYSTEM_ENABLED: 'false', VALKEY_URL: 'redis://127.0.0.1:1', ADMIN_SERVICE_URL: 'http://127.0.0.1:1' });
});

function standaloneApp() {
  process.env.GATEWAY_STANDALONE = 'true';
  return createApp(new ConfigLoader('gateway').loadConfig()).app;
}

function fullApp() {
  delete process.env.GATEWAY_STANDALONE;
  process.env.UNIFIED_TOKEN_SYSTEM_ENABLED = 'true';
  process.env.VALKEY_URL = 'redis://127.0.0.1:1';
  process.env.ADMIN_SERVICE_URL = 'http://127.0.0.1:1';
  return createApp(new ConfigLoader('gateway').loadConfig()).app;
}

type Call = [string, string];
const WRITES: Call[] = [
  ['post', '/api/admin/api-keys'], ['patch', '/api/admin/api-keys/k-1'], ['patch', '/api/admin/api-keys/k-1/revoke'],
  ['post', '/aws/api-keys'], ['delete', '/aws/api-keys/AKIDEXAMPLE'], ['patch', '/aws/api-keys/set-keys'],
  ['put', '/api/admin/api-config'], ['patch', '/api/admin/api-config'], ['post', '/api/admin/api-config/reset'],
  ['delete', '/api/admin/api-config/rate-limits'],
];
const READS: Call[] = [['get', '/api/admin/api-keys'], ['get', '/aws/api-keys'], ['get', '/api/admin/api-config']];

const send = (app: ReturnType<typeof standaloneApp>, [method, path]: Call) => (request(app) as any)[method](path);

describe('standalone: the admin routes refuse a web page', () => {
  it.each([...WRITES, ...READS])('%s %s with Origin: 403, no CORS headers', async (method, path) => {
    const res = await send(standaloneApp(), [method, path]).set('Origin', 'https://evil.example.org');
    expect([method, path, res.status, res.body]).toEqual([method, path, 403, BODY]);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-methods']).toBeUndefined();
  });

  it.each(['/api/admin/api-keys', '/aws/api-keys', '/api/admin/api-config'])('OPTIONS %s with Origin: 403, never the global 200 with *', async (path) => {
    const res = await request(standaloneApp()).options(path).set('Origin', 'https://evil.example.org');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(READS)('%s %s from a page (Sec-Fetch-Site cross-site, same-site, same-origin): 403', async (method, path) => {
    for (const site of ['cross-site', 'same-site', 'same-origin']) {
      const res = await send(standaloneApp(), [method, path]).set('Sec-Fetch-Site', site);
      expect([site, res.status, res.body]).toEqual([site, 403, BODY]);
    }
  });

  it.each(READS)('%s %s through DNS rebinding (a Host that is not a loopback name): 403', async (method, path) => {
    const res = await send(standaloneApp(), [method, path]).set('Host', 'rebind.example.org:3000');
    expect([res.status, res.body]).toEqual([403, BODY]);
  });

  it.each(READS)('%s %s from the CLI (Host localhost:<PORT>, no Origin, no Sec-Fetch-Site) is answered', async (method, path) => {
    const res = await send(standaloneApp(), [method, path]).set('Host', 'localhost:3000');
    expect(res.status).toBe(200);
  });

  it.each(READS)('%s %s opened by the user from the start banner (Sec-Fetch-Site none) is answered', async (method, path) => {
    const res = await send(standaloneApp(), [method, path]).set('Host', 'localhost:3000').set('Sec-Fetch-Site', 'none').set('Sec-Fetch-Mode', 'navigate');
    expect(res.status).toBe(200);
  });
});

describe('with an admin service: a browser request is refused as well', () => {
  it.each([['put', '/api/admin/api-config'], ['get', '/api/admin/api-config'], ['post', '/api/admin/api-keys'], ['get', '/aws/api-keys']] as Call[])(
    '%s %s with Origin: 403 with the browser refusal, no CORS headers', async (method, path) => {
      const res = await send(fullApp(), [method, path]).set('Origin', 'https://evil.example.org');
      expect([res.status, res.body]).toEqual([403, BODY]);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    },
  );
});
