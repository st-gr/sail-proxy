/**
 * Deactivation locks every active credential of the user (flagging them), invalidates the
 * gateway's cached validations including the rows just flipped, rewrites the state document and
 * leaves an audit row plus a notification with the admin's client IP; reactivation restores
 * exactly the flagged rows. A deactivated user cannot get new credentials, not even from an admin.
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: {
  'lc-admin@test.com': { id: 'lc-admin@test.com', roles: ['admin', 'user'] },
  'lc-user@test.com': { id: 'lc-user@test.com', roles: ['user'] } } };

const invalidations: any[] = [];
jest.mock('../../../src/services/cacheInvalidationService', () => ({
  cacheInvalidationService: {
    bulkInvalidate: jest.fn(async (list: any[]) => { invalidations.push(...list); }),
    invalidatePattern: jest.fn(async () => 0), invalidateApiKey: jest.fn(), invalidateAwsCredential: jest.fn()
  },
  default: {}
}));
const published: string[] = [];
jest.mock('../../../src/services/userQuotaService', () => ({
  ...jest.requireActual('../../../src/services/userQuotaService'),
  publish: jest.fn(async (_db: any, email: string) => { published.push(email); return true; })
}));

const { POST, PATCH } = cds.test(path.resolve(__dirname, '../../..'));
import * as lifecycle from '../../../src/services/userLifecycleService';
import * as users from '../../../src/services/usersService';
import { cacheInvalidationService } from '../../../src/services/cacheInvalidationService';

const ADMIN = { auth: { username: 'lc-admin@test.com', password: 'x' } };
const USERS = 'sap.llm.gateway.admin.Users';
const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const AWS = 'sap.llm.gateway.admin.AwsCredentials';
const NOTES = 'sap.llm.gateway.admin.SecurityNotifications';
const AUDIT = 'sap.llm.gateway.admin.AuditEvents';
const CTX = { actor: 'lc-admin@test.com', reason: 'left the company', clientIP: '203.0.113.7', userAgent: 'jest' };

let db: any;
beforeAll(async () => { db = await cds.connect.to('db'); });
beforeEach(async () => {
  const { DELETE, INSERT } = cds.ql;
  for (const t of [NOTES, AUDIT, USERS, KEYS, AWS]) await db.run(DELETE.from(t));
  invalidations.length = 0; published.length = 0;
  await db.run(INSERT.into(KEYS).entries([
    { ID: 'k-active', key: 'sk-active', name: 'a', email: 'lc-user@test.com', isActive: true },
    { ID: 'k-off', key: 'sk-off', name: 'b', email: 'lc-user@test.com', isActive: false },           // disabled by an admin earlier
    { ID: 'k-other', key: 'sk-other', name: 'c', email: 'other@test.com', isActive: true }
  ]));
  await db.run(INSERT.into(AWS).entries({ ID: 'c-active', accessKeyId: 'AKIALC1', secretHash: 'h', salt: 's', name: 'c', email: 'lc-user@test.com', userId: 'lc-user@test.com', region: 'us-east-1', isActive: true }));
});

describe('deactivate and reactivate', () => {
  it('locks active credentials, invalidates them, publishes, audits and notifies with the client IP', async () => {
    const { SELECT } = cds.ql;
    const r = await lifecycle.deactivate(db, 'lc-user@test.com', CTX);
    expect(r).toEqual({ email: 'lc-user@test.com', status: 'deactivated', lockedApiKeys: 1, lockedAwsCredentials: 1, cacheInvalidated: true });
    expect(await users.getUser(db, 'lc-user@test.com')).toMatchObject({ status: 'deactivated', statusChangedBy: 'lc-admin@test.com', statusReason: 'left the company' });
    const keys = await db.run(SELECT.from(KEYS).columns('ID', 'isActive', 'lockedByUserDeactivation').orderBy('ID'));
    expect(keys).toEqual([
      { ID: 'k-active', isActive: false, lockedByUserDeactivation: true },
      { ID: 'k-off', isActive: false, lockedByUserDeactivation: false },
      { ID: 'k-other', isActive: true, lockedByUserDeactivation: false }
    ]);
    expect(invalidations).toEqual(expect.arrayContaining([
      { credentialId: 'sk-active', authType: 'api_key', reason: 'user_deactivated' },
      { credentialId: 'AKIALC1', authType: 'aws_credential', reason: 'user_deactivated' }
    ]));
    expect(published).toEqual(['lc-user@test.com']);
    const [audit] = await db.run(SELECT.from(AUDIT).where({ action: 'user.deactivate' }));
    expect(audit).toMatchObject({ resourceType: 'User', resourceId: 'lc-user@test.com', severity: 'high', clientIP: '203.0.113.7', outcome: 'success' });
    const [note] = await db.run(SELECT.from(NOTES).where({ eventType: 'user_deactivated' }));
    expect(note).toMatchObject({ sourceEntity: 'AuditEvents', sourceID: audit.ID, ownerEmail: 'lc-user@test.com', severity: 'high', clientIP: '203.0.113.7', userAgent: 'jest' });
    expect(note.message).toContain('left the company');
  });

  it('is idempotent and reactivation restores only the flagged rows', async () => {
    const { SELECT } = cds.ql;
    await lifecycle.deactivate(db, 'lc-user@test.com', CTX);
    expect(await lifecycle.deactivate(db, 'lc-user@test.com', CTX)).toMatchObject({ lockedApiKeys: 0, lockedAwsCredentials: 0 });
    const r = await lifecycle.reactivate(db, 'lc-user@test.com', { actor: 'lc-admin@test.com', clientIP: '203.0.113.7' });
    expect(r).toEqual({ email: 'lc-user@test.com', status: 'active', restoredApiKeys: 1, restoredAwsCredentials: 1, cacheInvalidated: true });
    const keys = await db.run(SELECT.from(KEYS).columns('ID', 'isActive', 'lockedByUserDeactivation').orderBy('ID'));
    expect(keys).toEqual([
      { ID: 'k-active', isActive: true, lockedByUserDeactivation: false },
      { ID: 'k-off', isActive: false, lockedByUserDeactivation: false },
      { ID: 'k-other', isActive: true, lockedByUserDeactivation: false }
    ]);
    expect((await db.run(SELECT.from(NOTES).where({ eventType: 'user_reactivated' }))).length).toBe(1);
  });

  it('reports a failed cache invalidation without failing the deactivation itself', async () => {
    const { SELECT } = cds.ql;
    // The affected credentials are read in the deactivation's own transaction; the publish runs after
    // the commit and is logged there, so what the answer can report is a failed read.
    const run = db.run.bind(db);
    const spy = jest.spyOn(db, 'run').mockImplementation((q: any, ...rest: any[]) => {
      const s = q?.SELECT;
      const keyRead = s?.from?.ref?.[0] === KEYS && s.columns?.length === 1 && s.columns[0]?.ref?.[0] === 'key';
      return keyRead ? Promise.reject(new Error('database unreachable')) : run(q, ...rest);
    });
    let r: any;
    try { r = await lifecycle.deactivate(db, 'lc-user@test.com', CTX); } finally { spy.mockRestore(); }
    expect(r).toMatchObject({ status: 'deactivated', lockedApiKeys: 1, lockedAwsCredentials: 1, cacheInvalidated: false });
    const keys = await db.run(SELECT.from(KEYS).columns('ID', 'isActive').where({ ID: 'k-active' }));
    expect(keys[0].isActive).toBe(false);
    const [audit] = await db.run(SELECT.from(AUDIT).where({ action: 'user.deactivate' }));
    expect(audit.details).toContain('cache invalidation FAILED');
    const [note] = await db.run(SELECT.from(NOTES).where({ eventType: 'user_deactivated' }));
    expect(note.message).toContain('cache invalidation FAILED');
  });

  it('the normal case reports cacheInvalidated: true', async () => {
    const r = await lifecycle.deactivate(db, 'lc-user@test.com', CTX);
    expect(r.cacheInvalidated).toBe(true);
  });

  it('a deactivated user gets no new credentials, even from an administrator', async () => {
    await lifecycle.deactivate(db, 'lc-user@test.com', CTX);
    const key = await POST('/odata/v4/admin/createApiKey', { name: 'new', email: 'lc-user@test.com' }, ADMIN).catch((e: any) => e.response);
    expect(key.status).toBe(403);
    expect(JSON.stringify(key.data)).toContain('user_deactivated');
    const aws = await POST('/odata/v4/admin/createAwsCredentials', { userId: 'lc-user@test.com', email: 'lc-user@test.com', name: 'new', permissions: [] }, ADMIN).catch((e: any) => e.response);
    expect(aws.status).toBe(403);
    const enable = await POST('/odata/v4/admin/enableApiKey', { keyId: 'k-active' }, ADMIN).catch((e: any) => e.response);
    expect(enable.status === 403 || enable.data?.success === false).toBe(true);
    expect(await lifecycle.isDeactivated(db, 'nobody@test.com')).toBe(false);
  });
});

// An AWS credential's owner is its e-mail, else its userId (awsOwnedBy, the validation's identity): a row
// without e-mail belongs to the user its userId names, also for the refusal to enable it.
describe('an AWS credential known by its userId only', () => {
  const NO_EMAIL = 'c0000000-0000-4000-8000-00000000e0a1';
  const ADMIN_OFF = 'c0000000-0000-4000-8000-00000000e0a2';
  const WITH_EMAIL = 'c0000000-0000-4000-8000-00000000e0a3';
  const row = async (ID: string) => db.run(cds.ql.SELECT.one.from(AWS).columns('isActive', 'lockedByUserDeactivation').where({ ID }));
  const refused = (r: any) => r.status === 403 || r.data?.success === false;
  beforeEach(async () => {
    await db.run(cds.ql.INSERT.into(AWS).entries([
      { ID: NO_EMAIL, accessKeyId: 'AKIALCNOEMAIL1', secretHash: 'h', salt: 's', name: 'n', email: null, userId: 'lc-user@test.com', region: 'us-east-1', isActive: true },
      // disabled by an administrator before the deactivation
      { ID: ADMIN_OFF, accessKeyId: 'AKIALCNOEMAIL2', secretHash: 'h', salt: 's', name: 'o', email: null, userId: 'lc-user@test.com', region: 'us-east-1', isActive: false },
      { ID: WITH_EMAIL, accessKeyId: 'AKIALCEMAIL3', secretHash: 'h', salt: 's', name: 'e', email: 'lc-user@test.com', userId: 'lc-user@test.com', region: 'us-east-1', isActive: true },
    ]));
    await lifecycle.deactivate(db, 'lc-user@test.com', CTX);
    expect(await row(NO_EMAIL)).toEqual({ isActive: false, lockedByUserDeactivation: true });
  });

  it('enableAwsCredentials is refused while its owner is deactivated', async () => {
    const r = await POST(`/odata/v4/admin/AwsCredentials(ID=${NO_EMAIL},IsActiveEntity=true)/AdminService.enableAwsCredentials`, {}, ADMIN).catch((e: any) => e.response);
    expect(refused(r)).toBe(true);
    expect(JSON.stringify(r.data)).toContain('deactivated');
    expect((await row(NO_EMAIL)).isActive).toBe(false);
  });

  // The toggle is a draft edit whose Save (draftActivate) runs the active entity's UPDATE rules.
  async function toggle(ID: string, isActive: unknown): Promise<any> {
    const entity = (active: boolean) => `/odata/v4/admin/AwsCredentials(ID=${ID},IsActiveEntity=${active})`;
    await POST(`${entity(true)}/AdminService.draftEdit`, { PreserveChanges: true }, ADMIN);
    expect((await PATCH(entity(false), { isActive }, ADMIN)).status).toBe(200);
    const r = await POST(`${entity(false)}/AdminService.draftActivate`, {}, ADMIN).catch((e: any) => e.response);
    await db.run(cds.ql.DELETE.from('AdminService.AwsCredentials.drafts').where({ ID }));
    return r;
  }

  it('the Active toggle cannot enable it: its Save is refused (the cockpit requires an e-mail on a credential it saves)', async () => {
    for (const isActive of [true, 1]) {
      expect((await toggle(NO_EMAIL, isActive)).status).toBeGreaterThanOrEqual(400);
      expect((await row(NO_EMAIL)).isActive).toBe(false);
    }
  });

  // The toggle's handler answers the refusal as 500 (pre-existing: it re-raises inside its own try); what counts is that nothing is enabled.
  // A 1 reaches the Save as true: the draft column stores a real Boolean.
  it('the Active toggle is refused while the owner is deactivated, also when it says 1 for true', async () => {
    for (const isActive of [true, 1]) {
      const r = await toggle(WITH_EMAIL, isActive);
      expect({ isActive, refused: r.status >= 400 }).toEqual({ isActive, refused: true });
      expect((await row(WITH_EMAIL)).isActive).toBe(false);
    }
  });

  it('after the reactivation, the one the deactivation locked is back and the one an administrator had disabled stays disabled', async () => {
    await lifecycle.reactivate(db, 'lc-user@test.com', { actor: 'lc-admin@test.com', clientIP: '203.0.113.7' });
    expect(await row(NO_EMAIL)).toEqual({ isActive: true, lockedByUserDeactivation: false });
    expect(await row(ADMIN_OFF)).toEqual({ isActive: false, lockedByUserDeactivation: false });
  });
});
