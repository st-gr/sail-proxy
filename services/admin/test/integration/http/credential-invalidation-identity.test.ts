/**
 * Three properties of the invalidation path itself:
 * - the publishes for several credentials run in parallel (still after the commit), so an action on
 *   many keys does not wait for one publish after the other;
 * - when the affected credentials cannot be read, the whole admin validation cache is cleared after
 *   the commit instead (a safety net), the log line names no credential, and the caller still learns
 *   that the targeted invalidation failed;
 * - an AWS credential is owned by its e-mail, else by its userId (older rows carry only userId): the
 *   identity the validation uses. Such a row is locked on deactivation, restored on reactivation and
 *   invalidated on a user-level change.
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: {
  'jane.roe@example.org': { id: 'jane.roe@example.org', roles: ['admin', 'user'] } } };

const { POST } = cds.test(path.resolve(__dirname, '../../..'));
const svc: any = require('../../../src/srv/validation-service').instance;
const cis: any = require('../../../src/services/cacheInvalidationService').cacheInvalidationService;
import { invalidateForEmails } from '../../../src/services/credentialInvalidation';
import * as users from '../../../src/services/usersService';

const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const AWS = 'sap.llm.gateway.admin.AwsCredentials';
const USERS = 'sap.llm.gateway.admin.Users';
const ADMIN = { auth: { username: 'jane.roe@example.org', password: 'x' } };
const OWNER = 'owner@example.org';
const KEY_1 = 'sk-test-0000-invalidation-identity-01';
const KEY_2 = 'sk-test-0000-invalidation-identity-02';
const LEGACY_CRED_ID = '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c31';
const LEGACY_ACCESS_KEY_ID = 'AKIATEST-INVIDENT001';

beforeEach(async () => {
  const { DELETE: DEL, INSERT } = cds.ql;
  for (const t of [KEYS, AWS, USERS]) await cds.db.run(DEL.from(t));
  svc.cache.apiKeys.clear(); svc.cache.awsCredentials.clear();
  await users.touch(cds.db, OWNER, { roles: ['user'] });
  await cds.db.run(INSERT.into(KEYS).entries([
    { ID: '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c32', key: KEY_1, name: 'one', email: OWNER, isActive: true, neverExpires: true },
    { ID: '7d1c4a52-0b1e-4c55-9a5e-1f0f6a2b3c33', key: KEY_2, name: 'two', email: OWNER, isActive: true, neverExpires: true }
  ]));
  // An older row: owner known only by userId, no e-mail.
  await cds.db.run(INSERT.into(AWS).entries({ ID: LEGACY_CRED_ID, accessKeyId: LEGACY_ACCESS_KEY_ID, secretHash: 'h', salt: 's', name: 'legacy', email: null, userId: OWNER, region: 'us-east-1', isActive: true, neverExpires: true }));
  jest.spyOn(cis, 'invalidateApiKey').mockResolvedValue(undefined);
  jest.spyOn(cis, 'invalidateAwsCredential').mockResolvedValue(undefined);
  jest.spyOn(cis, 'bulkInvalidate').mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

async function validateAws(): Promise<any> {
  const { token } = await svc.createUnifiedValidationToken({ data: { authType: 'aws_credential', identifier: LEGACY_ACCESS_KEY_ID, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/messages' } });
  return svc.validateUnifiedAuthByToken({ data: { token } });
}

describe('the publishes run in parallel', () => {
  it('disableApiKeysByEmail tells the gateways about both keys at once, with their reason', async () => {
    let inFlight = 0;
    let most = 0;
    cis.invalidateApiKey.mockImplementation(async () => {
      inFlight++; most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight--;
    });
    await POST('/odata/v4/admin/disableApiKeysByEmail', { email: OWNER }, ADMIN);
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY_1, 'disabled', expect.any(String));
    expect(cis.invalidateApiKey).toHaveBeenCalledWith(KEY_2, 'disabled', expect.any(String));
    expect(most).toBe(2);
  });
});

describe('a failed read of the affected credentials', () => {
  it('clears the whole admin validation cache after the commit, names no credential, and reports the failure', async () => {
    svc.cache.apiKeys.set(`unified_apikey:${KEY_1}`, { result: { valid: true }, timestamp: Date.now() });
    svc.cache.apiKeys.set('unified_apikey:sk-test-0000-someone-else', { result: { valid: true }, timestamp: Date.now() });
    svc.cache.awsCredentials.set(`unified_aws:${LEGACY_ACCESS_KEY_ID}`, { result: { valid: true }, timestamp: Date.now() });
    const warn = jest.spyOn(console, 'warn');
    let reported: boolean | undefined;
    await cds.tx(async (tx: any) => {
      const failingDb = { run: () => Promise.reject(new Error('database unreachable')) };
      reported = await invalidateForEmails(failingDb, [OWNER], 'constraints');
      expect(svc.cache.apiKeys.size).toBe(2);          // nothing before the commit
      await tx.run(cds.ql.SELECT.one.from(USERS));
    });
    expect(reported).toBe(false);
    expect(svc.cache.apiKeys.size).toBe(0);
    expect(svc.cache.awsCredentials.size).toBe(0);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('CredentialInvalidation'));
    expect(lines.some((l) => l.includes('whole admin validation cache'))).toBe(true);
    for (const l of lines) { expect(l).not.toContain(KEY_1); expect(l).not.toContain(OWNER); }
  });
});

describe('an AWS credential owned only by userId', () => {
  it('a user-level change invalidates it', async () => {
    await cds.tx(() => invalidateForEmails(cds, [OWNER], 'constraints'));
    expect(cis.bulkInvalidate).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ credentialId: LEGACY_ACCESS_KEY_ID, authType: 'aws_credential' })
    ]));
  });

  it('deactivation locks it (the next validation is refused) and reactivation restores it', async () => {
    expect((await validateAws()).valid).toBe(true);
    await POST('/odata/v4/admin/deactivateUser', { email: OWNER, reason: 'left' }, ADMIN);
    const locked = await cds.db.run(cds.ql.SELECT.one.from(AWS).columns('isActive', 'lockedByUserDeactivation').where({ ID: LEGACY_CRED_ID }));
    expect(locked).toMatchObject({ isActive: false, lockedByUserDeactivation: true });
    const refused = await validateAws();
    expect(refused.valid).toBe(false);
    expect(refused.auditInfo.cacheHit).toBe(false);

    await POST('/odata/v4/admin/reactivateUser', { email: OWNER }, ADMIN);
    const restored = await cds.db.run(cds.ql.SELECT.one.from(AWS).columns('isActive', 'lockedByUserDeactivation').where({ ID: LEGACY_CRED_ID }));
    expect(restored).toMatchObject({ isActive: true, lockedByUserDeactivation: false });
  });

  it('a row with an e-mail is matched by its e-mail, not by a userId that names someone else', async () => {
    await cds.db.run(cds.ql.UPDATE(AWS).set({ email: 'jane.roe@example.org' }).where({ ID: LEGACY_CRED_ID }));
    await cds.tx(() => invalidateForEmails(cds, [OWNER], 'constraints'));
    expect(cis.bulkInvalidate).toHaveBeenCalledWith(expect.not.arrayContaining([
      expect.objectContaining({ credentialId: LEGACY_ACCESS_KEY_ID })
    ]));
  });
});
