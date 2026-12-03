/**
 * /api/admin/connections on a standalone gateway (spec 2026-10-27 E): the same test and model-list
 * handlers, behind the standalone-only auth, plus POST /reload so the CLI's change is seen at once.
 * Distributed gateways keep the service-key auth and have no reload route.
 */
import { describe, it, expect, jest, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('@libs/logger', () => ({ getDefaultLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() }) }));
const deny = (_req: any, res: any) => res.status(401).json({ error: 'unauthorized' });
jest.mock('../src/middlewares/gatewayServiceAuth', () => ({
  gatewayStandaloneOrServiceKeyAuth: (req: any, res: any, next: any) => (req.headers['x-mode'] === 'service' ? next() : deny(req, res)),
  gatewayStandaloneOnlyAuth: (req: any, res: any, next: any) => (req.headers['x-mode'] === 'standalone' ? next() : deny(req, res)),
}));
let standalone = true;
jest.mock('../src/config/unifiedAuthConfig', () => ({ isStandaloneMode: () => standalone }));
jest.mock('../src/services/configService', () => ({ __esModule: true, default: {} }));

import { startFakeProviderServer, FakeProviderServer } from './fakeProviderServer';
import { connectionRegistry } from '../src/connections/connectionRegistry';
import { fileConnectionBackend } from '../src/connections/fileBackend';
import { mountConnectionAdminRoutes } from '../src/routes/connectionAdminRoutes';

let fake: FakeProviderServer;
let dir: string;
let file: string;
beforeAll(async () => { fake = await startFakeProviderServer(); });
afterAll(async () => { await fake.close(); });

const write = (names: string[]) => fs.writeFileSync(file, JSON.stringify({
  version: 1,
  connections: names.map((name) => ({
    name, type: 'openai', secret: 'sk-file-test', settings: { baseUrl: `${fake.url}/v1` },
    models: [{ upstreamModel: 'gpt-4o' }, { upstreamModel: 'gpt-4o-mini' }],
  })),
}));
const app = () => { const a = express(); a.use(express.json()); mountConnectionAdminRoutes(a); return a; };
const asStandalone = (r: request.Test) => r.set('x-mode', 'standalone');

beforeEach(() => {
  standalone = true;
  fake.requests.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-routes-'));
  file = path.join(dir, 'connections.json');
  write(['oa']);
  connectionRegistry.setBackend(fileConnectionBackend(file, {}));
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('a browser request to /api/admin/connections', () => {
  const BODY = { error: 'origin_not_allowed', message: 'This route does not answer browser requests' };
  const routes = (mode: string) => [
    request(app()).post('/api/admin/connections/oa/test').set('x-mode', mode),
    request(app()).get('/api/admin/connections/oa/models').set('x-mode', mode),
    ...(mode === 'standalone' ? [request(app()).post('/api/admin/connections/reload').set('x-mode', mode)] : []),
    request(app()).options('/api/admin/connections/oa/test').set('x-mode', mode),
  ];

  it.each([['standalone', true], ['service', false]] as Array<[string, boolean]>)('with Origin is refused with 403 and no CORS headers (%s)', async (mode, isStandalone) => {
    standalone = isStandalone;
    for (const r of routes(mode)) {
      const res = await r.set('Origin', 'https://app.example.org');
      expect(res.status).toBe(403);
      expect(res.body).toEqual(BODY);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
    expect(fake.requests).toHaveLength(0);
  });

  it.each([['standalone', true], ['service', false]] as Array<[string, boolean]>)('with Sec-Fetch-Site other than none is refused with 403 (%s); none passes', async (mode, isStandalone) => {
    standalone = isStandalone;
    for (const site of ['cross-site', 'same-site', 'same-origin']) {
      for (const r of routes(mode)) {
        const res = await r.set('Sec-Fetch-Site', site);
        expect([site, res.status, res.body]).toEqual([site, 403, BODY]);
      }
    }
    expect(fake.requests).toHaveLength(0);
    if (isStandalone) {
      fake.script([{ kind: 'json', body: { data: [] } }]);
      expect((await request(app()).post('/api/admin/connections/oa/test').set('x-mode', mode).set('Sec-Fetch-Site', 'none')).body).toEqual({ ok: true });
    }
  });

  it('standalone: a Host that is not a loopback name (DNS rebinding) is refused with 403; the CLI\'s localhost, 127.0.0.1 and [::1] pass', async () => {
    for (const host of ['rebind.example.org', 'rebind.example.org:3000', '192.0.2.10:3000', '127.0.0.2:3000']) {
      const res = await asStandalone(request(app()).post('/api/admin/connections/reload')).set('Host', host);
      expect([host, res.status, res.body]).toEqual([host, 403, BODY]);
    }
    for (const host of ['localhost:3000', 'localhost', '127.0.0.1:3000', '[::1]:3000']) {
      const res = await asStandalone(request(app()).post('/api/admin/connections/reload')).set('Host', host);
      expect([host, res.status]).toEqual([host, 200]);
    }
  });

  it('outside standalone the Host is not checked: the admin calls with the service key and its own name for the gateway', async () => {
    standalone = false;
    fake.script([{ kind: 'json', body: { data: [] } }]);
    const res = await request(app()).post('/api/admin/connections/oa/test').set('x-mode', 'service').set('Host', 'gateway:3000');
    expect(res.status).not.toBe(403);
  });
});

describe('standalone /api/admin/connections', () => {
  it('requires the standalone-only auth', async () => {
    expect((await request(app()).post('/api/admin/connections/oa/test')).status).toBe(401);
    expect((await request(app()).post('/api/admin/connections/oa/test').set('x-mode', 'service')).status).toBe(401);
    expect((await request(app()).post('/api/admin/connections/reload')).status).toBe(401);
  });

  it('test of a file connection: ok, unauthorized on 401, 404 for an unknown name', async () => {
    fake.script([{ kind: 'json', body: { data: [] } }]);
    expect((await asStandalone(request(app()).post('/api/admin/connections/oa/test'))).body).toEqual({ ok: true });
    fake.script([{ kind: 'status', status: 401, body: { error: { message: 'bad key' } } }]);
    expect((await asStandalone(request(app()).post('/api/admin/connections/oa/test'))).body).toEqual({ ok: false, error: { reason: 'unauthorized', status: 401 } });
    const unknown = await asStandalone(request(app()).post('/api/admin/connections/nope/test'));
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('connection_not_found');
  });

  it('models lists the upstream ids', async () => {
    fake.script([{ kind: 'json', body: { data: [{ id: 'gpt-4o' }, { id: 'gpt-4.1' }] } }]);
    const r = await asStandalone(request(app()).get('/api/admin/connections/oa/models'));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ models: ['gpt-4o', 'gpt-4.1'] });
  });

  it('reload picks up a file change at once and answers the counts', async () => {
    const first = await asStandalone(request(app()).post('/api/admin/connections/reload'));
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ connections: 1, models: 2 });
    write(['oa', 'second']);
    const second = await asStandalone(request(app()).post('/api/admin/connections/reload'));
    expect(second.body).toEqual({ connections: 2, models: 4 });
  });
});

describe('distributed /api/admin/connections', () => {
  it('has no reload route, and keeps the service-key auth', async () => {
    standalone = false;
    connectionRegistry.setBackend({ fetch: async () => [] });
    expect((await request(app()).post('/api/admin/connections/reload').set('x-mode', 'service')).status).toBe(404);
    expect((await request(app()).post('/api/admin/connections/x/test').set('x-mode', 'standalone')).status).toBe(401);
    expect((await request(app()).post('/api/admin/connections/x/test').set('x-mode', 'service')).status).toBe(404);
  });
});
