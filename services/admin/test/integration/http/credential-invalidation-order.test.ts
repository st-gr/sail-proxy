/**
 * Invalidations run after the commit of the change they announce, and a validation that read the
 * database before the commit cannot put the old state back into the admin's cache.
 *
 * On SQLite the admin has one connection, so a second request cannot read between a write and its
 * commit; the interleaving that PostgreSQL allows is therefore driven at the service level: a
 * validation is held after its database reads while the invalidation runs. The commit ordering is
 * checked against the database itself: a spy on the database service's commit records the request
 * whose transaction it committed, and the clear and the publish must find their own request's commit
 * done (cds runs the database commit as a 'succeeded' listener, so a listener placed before it would
 * run before the commit and be caught here).
 * Also covers the AWS credential actions that left the admin's cached answer in place.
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
import { clearLocalValidationCache, invalidateCredentials } from '../../../src/services/credentialInvalidation';
import * as users from '../../../src/services/usersService';

const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const AWS = 'sap.llm.gateway.admin.AwsCredentials';
const USERS = 'sap.llm.gateway.admin.Users';
const POLICIES = 'sap.llm.gateway.admin.ToolPolicies';
const ADMIN = { auth: { username: 'jane.roe@example.org', password: 'x' } };
const OWNER = 'owner@example.org';
const KEY_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c11';
const KEY = 'sk-test-0000-invalidation-order-0001';
const CRED_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c12';
const ACCESS_KEY_ID = 'AKIATEST-INVORDER001';

/** The requests (root contexts) whose database transaction has committed. */
const committed = new Set<unknown>();
/** 'committed' once the database has committed the current request's transaction, 'open' before. */
const txState = (): string => (committed.has((cds.context as any)?.context) ? 'committed' : 'open');

beforeEach(async () => {
  const { DELETE: DEL, INSERT } = cds.ql;
  for (const t of [KEYS, AWS, USERS]) await cds.db.run(DEL.from(t));
  await cds.db.run(DEL.from(POLICIES).where({ isDefault: false }));
  svc.cache.apiKeys.clear(); svc.cache.awsCredentials.clear();
  await users.touch(cds.db, OWNER, { roles: ['user'] });
  await cds.db.run(INSERT.into(KEYS).entries({ ID: KEY_ID, key: KEY, name: 'owner key', email: OWNER, isActive: true, neverExpires: true }));
  await cds.db.run(INSERT.into(AWS).entries({ ID: CRED_ID, accessKeyId: ACCESS_KEY_ID, secretHash: 'h', salt: 's', name: 'owner credential', email: OWNER, userId: OWNER, region: 'us-east-1', isActive: true, neverExpires: true }));
  jest.spyOn(cis, 'invalidateApiKey').mockResolvedValue(undefined);
  jest.spyOn(cis, 'invalidateAwsCredential').mockResolvedValue(undefined);
  jest.spyOn(cis, 'bulkInvalidate').mockResolvedValue(undefined);
  committed.clear();
  const commit = cds.db.commit;
  jest.spyOn(cds.db, 'commit').mockImplementation(async function (this: any, ...args: any[]) {
    const result = await commit.apply(this, args);
    committed.add(this.context?.context);
    return result;
  });
});
afterEach(() => jest.restoreAllMocks());

async function validate(authType: 'api_key' | 'aws_credential', identifier: string): Promise<any> {
  const { token } = await svc.createUnifiedValidationToken({ data: { authType, identifier, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/messages' } });
  return svc.validateUnifiedAuthByToken({ data: { token } });
}

describe('the caches are cleared after the change is committed', () => {
  it('disableApiKey clears the admin cache and publishes only once its transaction has committed', async () => {
    const seen: Array<[string, string]> = [];
    jest.spyOn(svc.cache.apiKeys, 'delete').mockImplementation(function (this: Map<string, unknown>, k: unknown) {
      seen.push(['clear', txState()]);
      return Map.prototype.delete.call(this, k);
    });
    cis.invalidateApiKey.mockImplementation(async () => { seen.push(['publish', txState()]); });
    await POST('/odata/v4/admin/disableApiKey', { keyId: KEY_ID }, ADMIN);
    expect(committed.size).toBeGreaterThan(0);
    expect(seen).toContainEqual(['clear', 'committed']);
    expect(seen).toContainEqual(['publish', 'committed']);
    expect(seen.filter(([, state]) => state !== 'committed')).toEqual([]);
  });

  it('assigning a tool policy to the user publishes only once the assignment has committed', async () => {
    const policyId = cds.utils.uuid();
    await cds.db.run(cds.ql.INSERT.into(POLICIES).entries({ ID: policyId, name: 'Strip GitHub', mode: 'strip', isDefault: false }));
    const states: string[] = [];
    cis.bulkInvalidate.mockImplementation(async () => { states.push(txState()); });
    await POST('/odata/v4/admin/assignToolPolicy', { email: OWNER, policyId }, ADMIN);
    expect(states).toEqual(['committed']);
    expect(cis.bulkInvalidate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ credentialId: KEY, reason: 'tool-policy' })]));
  });

  it('a failed change publishes nothing: a rolled-back transaction keeps the caches', async () => {
    await expect(cds.tx(async () => {
      await invalidateCredentials({ apiKeys: [KEY] }, 'disabled', 'rolled-back');
      throw new Error('the change failed');
    })).rejects.toThrow('the change failed');
    expect(cis.invalidateApiKey).not.toHaveBeenCalled();
  });
});

describe('a validation that read the database before the invalidation does not cache its answer', () => {
  it('the answer is returned but not cached, and the next validation asks the database again', async () => {
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const readDone = new Promise<void>((resolve) => { reached = resolve; });
    const original = svc.entitlementBlock.bind(svc);
    jest.spyOn(svc, 'entitlementBlock').mockImplementationOnce(async (...args: any[]) => {
      const block = await original(...args);   // the key row is read by now: the state before the change
      reached();
      await held;
      return block;
    });

    const inFlight = validate('api_key', KEY);
    await readDone;
    clearLocalValidationCache([KEY], []);      // what the committed change's invalidation does
    release();
    expect((await inFlight).valid).toBe(true);

    expect(svc.cache.apiKeys.has(`unified_apikey:${KEY}`)).toBe(false);
    expect((await validate('api_key', KEY)).auditInfo.cacheHit).toBe(false);
  });
});

describe('AWS credential actions end the cached validation at once', () => {
  async function cachedValid(): Promise<void> {
    expect((await validate('aws_credential', ACCESS_KEY_ID)).valid).toBe(true);
    expect((await validate('aws_credential', ACCESS_KEY_ID)).auditInfo.cacheHit).toBe(true);
  }

  it('deleteAwsCredentials: the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await POST(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=true)/AdminService.deleteAwsCredentials`, {}, ADMIN);
    const next = await validate('aws_credential', ACCESS_KEY_ID);
    expect(next.valid).toBe(false);
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'deleted', expect.any(String));
  });

  it('an OData DELETE of the credential: the next validation is refused and the gateways are told', async () => {
    await cachedValid();
    await DELETE(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=true)`, ADMIN);
    const next = await validate('aws_credential', ACCESS_KEY_ID);
    expect(next.valid).toBe(false);
    expect(next.auditInfo.cacheHit).toBe(false);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'deleted', expect.any(String));
  });

  it('an expiry set through draft activation: the next validation asks the database and the gateways are told', async () => {
    await cachedValid();
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    await POST(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=true)/AdminService.draftEdit`, { PreserveChanges: true }, ADMIN);
    await PATCH(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=false)`, { neverExpires: false, expiresAt: soon }, ADMIN);
    await POST(`/odata/v4/admin/AwsCredentials(ID=${CRED_ID},IsActiveEntity=false)/AdminService.draftActivate`, {}, ADMIN);
    expect((await validate('aws_credential', ACCESS_KEY_ID)).auditInfo.cacheHit).toBe(false);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'manual', expect.any(String));
  });

  it('the manual invalidateCache action: the next validation asks the database', async () => {
    await cachedValid();
    await POST('/odata/v4/admin/invalidateCache', { credentialId: CRED_ID, authType: 'aws_credential', reason: 'test' }, ADMIN);
    expect((await validate('aws_credential', ACCESS_KEY_ID)).auditInfo.cacheHit).toBe(false);
    expect(cis.invalidateAwsCredential).toHaveBeenCalledWith(ACCESS_KEY_ID, 'manual', expect.any(String));
  });
});
