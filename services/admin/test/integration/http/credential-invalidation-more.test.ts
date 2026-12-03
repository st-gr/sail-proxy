/**
 * The remaining credential actions, each shown to end the admin's cached validation: the next
 * validation asks the database (and the gateways are told). Rotation, the object page's Active toggle
 * (draft activation), per-credential rate limits and an AWS owner change, for both credential types
 * where they exist, and enableApiKey, whose stale answer is a cached refusal (the legacy
 * validateApiKey caches refusals). Same set-up as credential-invalidation-keys.test.ts.
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: {
  'jane.roe@example.org': { id: 'jane.roe@example.org', roles: ['admin', 'user'] } } };

const { POST, PATCH } = cds.test(path.resolve(__dirname, '../../..'));
const svc: any = require('../../../src/srv/validation-service').instance;
const cis: any = require('../../../src/services/cacheInvalidationService').cacheInvalidationService;
import * as users from '../../../src/services/usersService';

const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const AWS = 'sap.llm.gateway.admin.AwsCredentials';
const USERS = 'sap.llm.gateway.admin.Users';
const RL = 'sap.llm.gateway.admin.RateLimits';
const ADMIN = { auth: { username: 'jane.roe@example.org', password: 'x' } };
const OWNER = 'owner@example.org';
const KEY_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c21';
const KEY = 'sk-test-0000-invalidation-more-0001';
const CRED_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c22';
const ACCESS_KEY_ID = 'AKIATEST-INVMORE0001';

beforeEach(async () => {
  const { DELETE: DEL, INSERT } = cds.ql;
  for (const t of [RL, KEYS, AWS, USERS]) await cds.db.run(DEL.from(t));
  svc.cache.apiKeys.clear(); svc.cache.awsCredentials.clear();
  await users.touch(cds.db, OWNER, { roles: ['user'] });
  await cds.db.run(INSERT.into(KEYS).entries({ ID: KEY_ID, key: KEY, name: 'owner key', email: OWNER, isActive: true, neverExpires: true }));
  await cds.db.run(INSERT.into(AWS).entries({ ID: CRED_ID, accessKeyId: ACCESS_KEY_ID, secretHash: 'h', salt: 's', name: 'owner credential', email: OWNER, userId: OWNER, region: 'us-east-1', isActive: true, neverExpires: true }));
  jest.spyOn(cis, 'invalidateApiKey').mockResolvedValue(undefined);
  jest.spyOn(cis, 'invalidateAwsCredential').mockResolvedValue(undefined);
  jest.spyOn(cis, 'bulkInvalidate').mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

async function validate(authType: 'api_key' | 'aws_credential', identifier: string): Promise<any> {
  const { token } = await svc.createUnifiedValidationToken({ data: { authType, identifier, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/messages' } });
  return svc.validateUnifiedAuthByToken({ data: { token } });
}
async function cachedValid(authType: 'api_key' | 'aws_credential', identifier: string): Promise<void> {
  expect((await validate(authType, identifier)).valid).toBe(true);
  const hit = await validate(authType, identifier);
  expect(hit.valid).toBe(true);
  expect(hit.auditInfo.cacheHit).toBe(true);
}
async function expectRefusedFromDatabase(authType: 'api_key' | 'aws_credential', identifier: string): Promise<void> {
  const next = await validate(authType, identifier);
  expect(next.valid).toBe(false);
  expect(next.auditInfo.cacheHit).toBe(false);
}
async function activateDraft(entity: 'ApiKeys' | 'AwsCredentials', id: string, patch: Record<string, unknown>): Promise<void> {
  await POST(`/odata/v4/admin/${entity}(ID=${id},IsActiveEntity=true)/AdminService.draftEdit`, { PreserveChanges: true }, ADMIN);
  await PATCH(`/odata/v4/admin/${entity}(ID=${id},IsActiveEntity=false)`, patch, ADMIN);
  await POST(`/odata/v4/admin/${entity}(ID=${id},IsActiveEntity=false)/AdminService.draftActivate`, {}, ADMIN);
}

describe('API key actions', () => {
  it('rotateApiKey: the old value is refused at once and the gateways are told', async () => {
    await cachedValid('api_key', KEY);
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=true)/AdminService.rotateApiKey`, {}, ADMIN);
    await expectRefusedFromDatabase('api_key', KEY);
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('the Active toggle on the object page (draft activation): the key is refused at once', async () => {
    await cachedValid('api_key', KEY);
    await activateDraft('ApiKeys', KEY_ID, { isActive: false });
    await expectRefusedFromDatabase('api_key', KEY);
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY, 'disabled', expect.any(String));
  });

  it('setRateLimits: the next validation asks the database and carries the new limit', async () => {
    await cachedValid('api_key', KEY);
    await POST(`/odata/v4/admin/ApiKeys(ID=${KEY_ID},IsActiveEntity=true)/AdminService.setRateLimits`, { requestsPerMinute: 7 }, ADMIN);
    const next = await validate('api_key', KEY);
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(next.data.rateLimits.requestsPerMinute).toBe(7);
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });

  it('enableApiKey: a cached refusal ends at once', async () => {
    await cds.db.run(cds.ql.UPDATE(KEYS).set({ isActive: false }).where({ ID: KEY_ID }));
    const legacy = (): Promise<any> => svc.validateApiKey({ data: { key: KEY, clientIp: '127.0.0.1', userAgent: 'jest' } });
    expect((await legacy()).valid).toBe(false);
    expect((await legacy()).cacheHit).toBe(true);
    await POST('/odata/v4/admin/enableApiKey', { keyId: KEY_ID }, ADMIN);
    const next = await legacy();
    expect(next.valid).toBe(true);
    expect(next.cacheHit).toBe(false);
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY, 'manual', expect.any(String));
  });
});

describe('AWS credential actions', () => {
  it('rotateAwsCredentials: the old access key id is refused at once and the gateways are told', async () => {
    await cachedValid('aws_credential', ACCESS_KEY_ID);
    await POST(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=true)/AdminService.rotateAwsCredentials`, {}, ADMIN);
    await expectRefusedFromDatabase('aws_credential', ACCESS_KEY_ID);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'manual', expect.any(String));
  });

  it('the Active toggle on the object page (draft activation): the credential is refused at once', async () => {
    await cachedValid('aws_credential', ACCESS_KEY_ID);
    await activateDraft('AwsCredentials', CRED_ID, { isActive: false });
    await expectRefusedFromDatabase('aws_credential', ACCESS_KEY_ID);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'disabled', expect.any(String));
  });

  it('setRateLimits: the next validation asks the database and carries the new limit', async () => {
    await cachedValid('aws_credential', ACCESS_KEY_ID);
    await POST(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=true)/AdminService.setRateLimits`, { requestsPerMinute: 9 }, ADMIN);
    const next = await validate('aws_credential', ACCESS_KEY_ID);
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(next.data.rateLimits.requestsPerMinute).toBe(9);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'manual', expect.any(String));
  });

  it('a new owner (draft activation): the next validation asks the database and carries the new owner', async () => {
    await users.touch(cds.db, 'new.owner@example.org', { roles: ['user'] });
    await cachedValid('aws_credential', ACCESS_KEY_ID);
    await activateDraft('AwsCredentials', CRED_ID, { email: 'new.owner@example.org', userId: 'new.owner@example.org' });
    const next = await validate('aws_credential', ACCESS_KEY_ID);
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(next.data.userId).toBe('new.owner@example.org');
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'manual', expect.any(String));
  });
});
