/**
 * Connections closes two gaps: a write of a Connections entity that names no single row by its key is
 * refused (it would skip every rule), and an over-long or
 * wrongly typed credential is refused with a fixed text that repeats neither the value in the answer nor
 * in the log. The same for the new key value of updateApiKeyValue. On cds.test() against in-memory SQLite.
 */
import path from 'path';
import { inspect } from 'util';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: { 'ch-admin@test.com': { id: 'ch-admin@test.com', roles: ['admin', 'user'] } } };
jest.mock('../../../src/services/cacheInvalidationService', () => ({
  cacheInvalidationService: { bulkInvalidate: jest.fn(), invalidatePattern: jest.fn(), invalidateApiKey: jest.fn(), invalidateAwsCredential: jest.fn() }, default: {} }));
jest.mock('../../../src/services/quotaStateStore', () => ({
  ...jest.requireActual('../../../src/services/quotaStateStore'),
  quotaStateStore: { initialize: jest.fn(), available: () => false, setJson: jest.fn(async () => false), getJson: jest.fn(async () => null), getNumber: jest.fn(async () => 0), publish: jest.fn(async () => false), shutdown: jest.fn() } }));
jest.mock('../../../src/services/connectionsNotifier', () => ({
  CONNECTIONS_CHANGE_CHANNEL: 'test:connections-changed', publishConnectionsChanged: jest.fn(async () => true) }));

const { POST, axios } = cds.test(path.resolve(__dirname, '../../..'));
import { getDefaultLogger } from '@libs/logger';
import { getConnectionCredential } from '../../../src/services/connectionCredentialStore';

const ADMIN = { auth: { username: 'ch-admin@test.com', password: 'x' } };
const ok = (p: Promise<any>) => p.catch((e: any) => e.response);
const S = '/odata/v4/admin';
const CONNS = 'sap.llm.gateway.admin.ProviderConnections';
const MODELS = 'sap.llm.gateway.admin.ConnectionModels';
const CREDS = 'sap.llm.gateway.admin.ConnectionCredentials';
const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const conn = (id: string) => `${S}/ProviderConnections(ID=${id},IsActiveEntity=true)`;
const CANARY = 'sk-test-0000000000000000conn';

/** Everything written through console.* while `run` is awaited (cds.log and the service logger both write there). */
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; log: string }> {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) => jest.spyOn(console, m).mockImplementation((...args: any[]) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10, maxStringLength: null, breakLength: Infinity }))).join(' '));
  }));
  try {
    return { result: await run(), log: lines.join('\n') };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

let bedrock: any;
beforeEach(async () => {
  process.env.CONNECTION_CREDENTIAL_KEY = 'k'.repeat(64);
  const { DELETE: DEL } = cds.ql;
  await cds.run([DEL.from(CREDS), DEL.from(MODELS), DEL.from(CONNS)]);
  bedrock = (await POST(`${S}/ProviderConnections`, { name: 'br', providerType: 'bedrock', IsActiveEntity: true, region: 'us-east-1', accessKeyId: 'AKIAEXAMPLE' }, ADMIN)).data;
});

describe('setCredential never repeats a refused secret or session token', () => {
  const VALUES: [string, unknown][] = [
    ['an over-long value', `${CANARY}${'x'.repeat(8000)}`],
    ['a number', 123456789012345],
    ['an object', { token: CANARY }],
    ['an array', [CANARY]],
    ['a boolean', true],
  ];
  const shown = (v: unknown): string => (typeof v === 'number' ? String(v) : CANARY);
  const TOO_LONG_CODE = 'secret_too_long';

  it.each(VALUES)('the secret as %s: 400 with a fixed text, the value neither answered nor logged', async (_what, value) => {
    const { result: r, log } = await logged(() => ok(POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret: value }, ADMIN)));
    expect(log).toContain('AdminService.setCredential');
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe(typeof value === 'string' ? 'The secret is longer than 8000 characters.' : 'The secret must be text.');
    if (typeof value === 'string') expect(r.data.error.code).toBe(TOO_LONG_CODE);
    expect(JSON.stringify(r.data)).not.toContain(shown(value));
    expect(log).not.toContain(shown(value));
    expect(await cds.run(cds.ql.SELECT.from(CREDS))).toEqual([]);
  });

  it.each(VALUES)('the session token as %s: 400 with a fixed text, the value neither answered nor logged', async (_what, value) => {
    const { result: r, log } = await logged(() => ok(POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret: 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY', sessionToken: value }, ADMIN)));
    expect(log).toContain('AdminService.setCredential');
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe(typeof value === 'string' ? 'The session token is longer than 8000 characters.' : 'The session token must be text.');
    if (typeof value === 'string') expect(r.data.error.code).toBe(TOO_LONG_CODE);
    expect(JSON.stringify(r.data)).not.toContain(shown(value));
    expect(log).not.toContain(shown(value));
    expect(await cds.run(cds.ql.SELECT.from(CREDS))).toEqual([]);
  });

  it('a null secret is refused as missing; a null session token is no session token', async () => {
    const none = await ok(POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret: null }, ADMIN));
    expect(none.status).toBe(400);
    expect(none.data.error.code).toBe('secret_required');
    const secret = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY';
    expect((await POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret, sessionToken: null }, ADMIN)).status).toBe(200);
    expect(await getConnectionCredential(bedrock.ID)).toEqual({ secret });
  });

  it('both parameters bad at once: each refused with its fixed text, neither value answered nor logged', async () => {
    const { result: r, log } = await logged(() => ok(POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret: { token: CANARY }, sessionToken: [CANARY] }, ADMIN)));
    expect(r.status).toBe(400);
    expect(r.data.error.details.map((d: any) => d.message).sort()).toEqual(['The secret must be text.', 'The session token must be text.']);
    expect(JSON.stringify(r.data)).not.toContain(CANARY);
    expect(log).not.toContain(CANARY);
    expect(await cds.run(cds.ql.SELECT.from(CREDS))).toEqual([]);
  });

  it('inside a $batch change set: refused with the fixed text, the value neither answered nor logged', async () => {
    for (const secret of [{ token: CANARY }, `${CANARY}${'x'.repeat(8000)}`]) {
      const payload = [
        '--batch_1', 'Content-Type: multipart/mixed; boundary=changeset_1', '',
        '--changeset_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 0.0', '',
        `POST ProviderConnections(ID=${bedrock.ID},IsActiveEntity=true)/AdminService.setCredential HTTP/1.1`, 'Content-Type: application/json', 'Accept: application/json', '',
        JSON.stringify({ secret }), '--changeset_1--', '--batch_1--', ''
      ].join('\r\n');
      const { result: r, log } = await logged(() => axios.post(`${S}/$batch`, payload, {
        ...ADMIN, headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1', Accept: 'multipart/mixed' },
        transformResponse: (d: unknown) => d, validateStatus: () => true }));
      const answer = String((r as any).data);
      expect(answer).toMatch(/HTTP\/1\.1 400/);
      expect(answer).toContain(typeof secret === 'string' ? 'The secret is longer than 8000 characters.' : 'The secret must be text.');
      expect(answer).not.toContain(CANARY);
      expect(log).not.toContain(CANARY);
    }
    expect(await cds.run(cds.ql.SELECT.from(CREDS))).toEqual([]);
  });

  it('a secret and a session token of 8000 characters are stored', async () => {
    const secret = 's'.repeat(8000);
    const sessionToken = 't'.repeat(8000);
    expect((await POST(`${conn(bedrock.ID)}/AdminService.setCredential`, { secret, sessionToken }, ADMIN)).status).toBe(200);
    expect(await getConnectionCredential(bedrock.ID)).toEqual({ secret, sessionToken });
  });
});

describe('updateApiKeyValue never repeats a refused key value', () => {
  beforeEach(async () => {
    await cds.run(cds.ql.DELETE.from(KEYS));
    await cds.run(cds.ql.INSERT.into(KEYS).entries({ ID: 'a1b2c3d4-0000-4000-8000-000000000001', key: 'sk-test-old-0000000000000000', name: 'k', email: 'jane.roe@example.org', isActive: true }));
  });

  it.each([
    ['a number', 123456789012345],
    ['an object', { key: CANARY }],
    ['an array', [CANARY]],
  ])('the new key as %s: 400 with a fixed text, the value neither answered nor logged', async (_what, value) => {
    const shown = typeof value === 'number' ? String(value) : CANARY;
    const { result: r, log } = await logged(() => ok(POST(`${S}/updateApiKeyValue`, { keyId: 'a1b2c3d4-0000-4000-8000-000000000001', newKey: value }, ADMIN)));
    expect(log).toContain('updateApiKeyValue');
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe('The new key must be text.');
    expect(JSON.stringify(r.data)).not.toContain(shown);
    expect(log).not.toContain(shown);
  });

  it.each([
    ['a number', 123456789012345],
    ['an object', { key: CANARY }],
    ['an array', [CANARY]],
  ])('validateApiKey with the key as %s: 400 with a fixed text, the value neither answered nor logged', async (_what, value) => {
    const shown = typeof value === 'number' ? String(value) : CANARY;
    const { result: r, log } = await logged(() => ok(POST(`${S}/validateApiKey`, { key: value }, ADMIN)));
    expect(log).toContain('validateApiKey');
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe('The key must be text.');
    expect(JSON.stringify(r.data)).not.toContain(shown);
    expect(log).not.toContain(shown);
  });
});

describe('a write of the Connections entities without a key is refused', () => {
  const user = new cds.User({ id: 'ch-admin@test.com', roles: ['admin', 'user'] });
  const asService = async (query: any) => (await cds.connect.to('AdminService')).tx({ user }, (tx: any) => tx.run(query));
  async function refused(query: any): Promise<{ error: any; logged: string }> {
    const spy = jest.spyOn(getDefaultLogger(), 'error').mockImplementation(() => undefined as any);
    try {
      const error = await asService(query).catch((e: any) => e);
      return { error, logged: JSON.stringify(spy.mock.calls) };
    } finally {
      spy.mockRestore();
    }
  }
  let model: any;
  beforeEach(async () => {
    model = (await POST(`${conn(bedrock.ID)}/models`, { upstreamModel: 'anthropic.claude-test', displayName: 'Claude test', family: 'claude' }, ADMIN)).data;
  });
  const unchanged = async () => {
    expect(await cds.run(cds.ql.SELECT.one.from(CONNS).where({ ID: bedrock.ID }))).toMatchObject({ name: 'br', region: 'us-east-1' });
    expect(await cds.run(cds.ql.SELECT.one.from(MODELS).where({ ID: model.ID }))).toMatchObject({ displayName: 'Claude test' });
  };

  it.each([
    ['UPDATE ProviderConnections by name', () => cds.ql.UPDATE('AdminService.ProviderConnections').set({ region: 'eu-west-1' }).where({ name: 'br' })],
    ['DELETE ProviderConnections by name', () => cds.ql.DELETE.from('AdminService.ProviderConnections').where({ name: 'br' })],
    ['UPDATE ConnectionModels by connection', () => cds.ql.UPDATE('AdminService.ConnectionModels').set({ displayName: 'Other' }).where({ connection_ID: bedrock.ID })],
    ['DELETE ConnectionModels by connection', () => cds.ql.DELETE.from('AdminService.ConnectionModels').where({ connection_ID: bedrock.ID })],
  ])('%s: refused with key_required', async (_what, query) => {
    const { error, logged: log } = await refused(query());
    expect(error).toMatchObject({ code: 'key_required', message: 'Connections and their models are changed and deleted by their key only.' });
    expect(Number(error.status ?? error.statusCode)).toBeGreaterThanOrEqual(500);
    expect(log).toMatch(/Refused a (UPDATE|DELETE) of AdminService\.(ProviderConnections|ConnectionModels) without a key/);
    await unchanged();
  });

  it.each([
    ['ProviderConnections', () => cds.ql.UPSERT.into('AdminService.ProviderConnections').entries({ ID: bedrock.ID, name: 'br', providerType: 'bedrock', region: 'eu-west-1' })],
    ['ConnectionModels', () => cds.ql.UPSERT.into('AdminService.ConnectionModels').entries({ ID: model.ID, displayName: 'Other' })],
    ['SapTenants', () => cds.ql.UPSERT.into('AdminService.SapTenants').entries({ zone: 'acme.eu10', displayName: 'Acme' })],
  ])('UPSERT into %s: refused with upsert_not_supported', async (_what, query) => {
    const { error, logged: log } = await refused(query());
    expect(error).toMatchObject({ code: 'upsert_not_supported', message: 'Connections, their models and SAP AI Core tenants are not written with UPSERT.' });
    expect(log).toContain('Refused an UPSERT of AdminService.');
    await unchanged();
  });

  it('the same writes by key still work', async () => {
    await asService(cds.ql.UPDATE('AdminService.ConnectionModels', model.ID).set({ displayName: 'Other' }));
    await asService(cds.ql.UPDATE('AdminService.ProviderConnections', { ID: bedrock.ID, IsActiveEntity: true }).set({ region: 'eu-west-1' }));
    expect(await cds.run(cds.ql.SELECT.one.from(MODELS).where({ ID: model.ID }))).toMatchObject({ displayName: 'Other' });
    await asService(cds.ql.DELETE.from('AdminService.ProviderConnections', { ID: bedrock.ID, IsActiveEntity: true }));
    expect(await cds.run(cds.ql.SELECT.from(CONNS).where({ ID: bedrock.ID }))).toEqual([]);
  });
});
