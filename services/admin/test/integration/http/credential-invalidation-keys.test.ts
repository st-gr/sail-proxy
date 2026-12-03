/**
 * Every admin action that changes whether or how an API key validates makes the very next
 * validation ask the database: the admin's own cached answer goes, and the gateways are told to
 * drop theirs. Before, disableApiKey, deleteApiKey, disableApiKeysByEmail, updateApiKeyValue, an
 * expiry or owner change, an OData DELETE and the manual invalidateCache action left the admin's
 * cached answer in place, so a disabled or revoked key kept validating for up to five minutes.
 *
 * Real AdminService and ValidationService via cds.test() on in-memory SQLite; the validations go
 * through the unified token path the gateway uses. The publish to Valkey is a spy (no Valkey here).
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: {
  'jane.roe@example.org': { id: 'jane.roe@example.org', roles: ['admin', 'user'] } } };

const { POST, PATCH, DELETE } = cds.test(path.resolve(__dirname, '../../..'));
const svc: any = require('../../../src/srv/validation-service').instance;
const cis: any = require('../../../src/services/cacheInvalidationService').cacheInvalidationService;
import * as users from '../../../src/services/usersService';

const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const USERS = 'sap.llm.gateway.admin.Users';
const ADMIN = { auth: { username: 'jane.roe@example.org', password: 'x' } };
const OWNER = 'owner@example.org';
const KEY_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c01';
const KEY = 'sk-test-0000-invalidation-keys-0001';

let publish: jest.SpyInstance;

beforeEach(async () => {
  const { DELETE: DEL, INSERT } = cds.ql;
  for (const t of [KEYS, USERS]) await cds.db.run(DEL.from(t));
  svc.cache.apiKeys.clear();
  await users.touch(cds.db, OWNER, { roles: ['user'] });
  await cds.db.run(INSERT.into(KEYS).entries({ ID: KEY_ID, key: KEY, name: 'owner key', email: OWNER, isActive: true, neverExpires: true }));
  publish = jest.spyOn(cis, 'invalidateApiKey').mockResolvedValue(undefined);
  jest.spyOn(cis, 'bulkInvalidate').mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

async function validate(key = KEY): Promise<any> {
  const { token } = await svc.createUnifiedValidationToken({ data: { authType: 'api_key', identifier: key, clientIp: '127.0.0.1', method: 'POST', endpoint: '/mcp/github' } });
  return svc.validateUnifiedAuthByToken({ data: { token } });
}

/** A valid answer that the next validation takes from the admin's cache. */
async function cachedValid(key = KEY): Promise<void> {
  expect((await validate(key)).valid).toBe(true);
  const hit = await validate(key);
  expect(hit.valid).toBe(true);
  expect(hit.auditInfo.cacheHit).toBe(true);
}

async function expectRefusedFromDatabase(key = KEY): Promise<void> {
  const next = await validate(key);
  expect(next.valid).toBe(false);
  expect(next.auditInfo.cacheHit).toBe(false);
}

describe('API key actions end the cached validation at once', () => {
  it('disableApiKey: the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/disableApiKey', { keyId: KEY_ID }, ADMIN);
    await expectRefusedFromDatabase();
    expect(publish).toHaveBeenCalledWith(KEY, 'disabled', expect.any(String));
  });

  it('deleteApiKey (revoke): the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/deleteApiKey', { keyId: KEY_ID }, ADMIN);
    await expectRefusedFromDatabase();
    expect(publish).toHaveBeenCalledWith(KEY, 'deleted', expect.any(String));
  });

  it('disableApiKeysByEmail: the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/disableApiKeysByEmail', { email: OWNER }, ADMIN);
    await expectRefusedFromDatabase();
    expect(publish).toHaveBeenCalledWith(KEY, 'disabled', expect.any(String));
  });

  it('updateApiKeyValue: the replaced value is refused at once and the gateways are told', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/updateApiKeyValue', { keyId: KEY_ID, newKey: 'sk-test-0000-invalidation-keys-0002' }, ADMIN);
    await expectRefusedFromDatabase();
    expect(publish).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('an OData DELETE of the key: the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await DELETE(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=true)`, ADMIN);
    await expectRefusedFromDatabase();
    expect(publish).toHaveBeenCalledWith(KEY, 'deleted', expect.any(String));
  });

  it('a new owner through draft activation: the next validation asks the database and carries the new owner', async () => {
    await users.touch(cds.db, 'new.owner@example.org', { roles: ['user'] });
    await cachedValid();
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=true)/AdminService.draftEdit`, { PreserveChanges: true }, ADMIN);
    await PATCH(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=false)`, { email: 'new.owner@example.org' }, ADMIN);
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=false)/AdminService.draftActivate`, {}, ADMIN);
    const next = await validate();
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(next.data.email).toBe('new.owner@example.org');
    expect(publish).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('an expiry set through draft activation: the next validation asks the database', async () => {
    await cachedValid();
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=true)/AdminService.draftEdit`, { PreserveChanges: true }, ADMIN);
    await PATCH(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=false)`, { neverExpires: false, expiresAt: soon }, ADMIN);
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=false)/AdminService.draftActivate`, {}, ADMIN);
    expect((await validate()).auditInfo.cacheHit).toBe(false);
    expect(publish).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('the manual invalidateCache action: the next validation asks the database', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/invalidateCache', { credentialId: KEY, authType: 'api_key', reason: 'test' }, ADMIN);
    expect((await validate()).auditInfo.cacheHit).toBe(false);
    expect(publish).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('the manual invalidateCache action answers and logs a masked key, never the key', async () => {
    const lines: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation((...a: any[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }));
    let r: any;
    try {
      r = await POST('/odata/v4/admin/invalidateCache', { credentialId: KEY, authType: 'api_key', reason: 'test' }, ADMIN);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(r.data).toMatchObject({ success: true, message: 'Cache invalidated for api_key: sk-t****01' });
    expect(JSON.stringify(r.data)).not.toContain(KEY);
    expect(lines.join('\n')).toContain('Manual cache invalidation: api_key');
    expect(lines.join('\n')).not.toContain(KEY);
  });

  it('a user deactivation: the next validation of the owner key is refused', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/deactivateUser', { email: OWNER, reason: 'left' }, ADMIN);
    await expectRefusedFromDatabase();
    expect(cis.bulkInvalidate).toHaveBeenCalledWith([expect.objectContaining({ credentialId: KEY, authType: 'api_key' })]);
  });

  it('a key that reaches its expiry while its answer is cached is refused at once', async () => {
    await cds.db.run(cds.ql.UPDATE(KEYS).set({ neverExpires: false, expiresAt: new Date(Date.now() + 1500).toISOString() }).where({ ID: KEY_ID }));
    await cachedValid();
    await new Promise((resolve) => setTimeout(resolve, 1600));
    await expectRefusedFromDatabase();
  });
});
