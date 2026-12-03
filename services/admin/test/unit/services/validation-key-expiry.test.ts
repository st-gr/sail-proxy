/**
 * An API key's validation answer says when the key expires, in the same place and form as an AWS
 * credential's: `metadata.expiresAt`, the stored expiry, null for a key that never expires. The gateway
 * caches answers and nothing is published when a key reaches its date, so this is what lets it end a
 * cached answer at the expiry. Every path: the unified token path (fresh and cached), the legacy
 * validateApiKey function (fresh, cached and over OData) and the batch function.
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
const { GET } = cds.test(path.resolve(__dirname, '../../..'));

const svc: any = require('../../../src/srv/validation-service').instance;

const KEYS = 'sap.llm.gateway.admin.ApiKeys';
const EXPIRING = 'sk-test-0000-key-expiry-0001';
const FOREVER = 'sk-test-0000-key-expiry-0002';
const EXPIRES_AT = '2031-06-30T12:00:00.000Z';

beforeEach(async () => {
  const { DELETE, INSERT } = cds.ql;
  await cds.db.run(DELETE.from(KEYS));
  svc.cache.apiKeys.clear();
  await cds.db.run(INSERT.into(KEYS).entries([
    { ID: 'a5f0c1de-0000-4000-8000-000000000001', key: EXPIRING, name: 'expiring', email: 'jane.roe@example.org', isActive: true, neverExpires: false, expiresAt: EXPIRES_AT },
    { ID: 'a5f0c1de-0000-4000-8000-000000000002', key: FOREVER, name: 'forever', email: 'jane.roe@example.org', isActive: true, neverExpires: true, expiresAt: null }
  ]));
});

async function unified(key: string): Promise<any> {
  const { token } = await svc.createUnifiedValidationToken({ data: { authType: 'api_key', identifier: key, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/messages' } });
  return svc.validateUnifiedAuthByToken({ data: { token } });
}
const legacy = (key: string): Promise<any> => svc.validateApiKey({ data: { key, clientIp: '127.0.0.1', userAgent: 'jest' } });
const at = (value: unknown): string => new Date(value as string).toISOString();

describe("an API key's validation answer says when the key expires", () => {
  it('unified token path: metadata.expiresAt is the stored expiry, fresh and from the cache', async () => {
    const fresh = await unified(EXPIRING);
    expect(fresh.auditInfo.cacheHit).toBe(false);
    expect(at(fresh.data.metadata.expiresAt)).toBe(EXPIRES_AT);
    const cached = await unified(EXPIRING);
    expect(cached.auditInfo.cacheHit).toBe(true);
    expect(at(cached.data.metadata.expiresAt)).toBe(EXPIRES_AT);
  });

  it('unified token path: a key that never expires carries metadata.expiresAt null', async () => {
    const fresh = await unified(FOREVER);
    expect(fresh.data.metadata).toHaveProperty('expiresAt', null);
    expect((await unified(FOREVER)).data.metadata).toHaveProperty('expiresAt', null);
  });

  it('a key flagged never-expiring carries null even with a stored date', async () => {
    await cds.db.run(cds.ql.UPDATE(KEYS).set({ expiresAt: EXPIRES_AT }).where({ key: FOREVER }));
    expect((await unified(FOREVER)).data.metadata).toHaveProperty('expiresAt', null);
  });

  it('legacy validateApiKey: metadata.expiresAt, fresh and from the cache', async () => {
    const fresh = await legacy(EXPIRING);
    expect(fresh.cacheHit).toBe(false);
    expect(at(fresh.metadata.expiresAt)).toBe(EXPIRES_AT);
    const cached = await legacy(EXPIRING);
    expect(cached.cacheHit).toBe(true);
    expect(at(cached.metadata.expiresAt)).toBe(EXPIRES_AT);
    expect((await legacy(FOREVER)).metadata).toHaveProperty('expiresAt', null);
  });

  it('legacy validateApiKey over OData: the expiry is an ISO timestamp', async () => {
    const { data } = await GET(`/odata/v4/validation/validateApiKey(key='${EXPIRING}',clientIp='127.0.0.1',userAgent='jest')`);
    expect(data.metadata.expiresAt).toBe('2031-06-30T12:00:00.000Z');
  });

  it('the AWS answer keeps its metadata.expiresAt, and a credential flagged never-expiring carries null', async () => {
    const AWS = 'sap.llm.gateway.admin.AwsCredentials';
    await cds.db.run(cds.ql.DELETE.from(AWS));
    svc.cache.awsCredentials.clear();
    await cds.db.run(cds.ql.INSERT.into(AWS).entries([
      { ID: 'a5f0c1de-0000-4000-8000-000000000003', accessKeyId: 'AKIATEST-KEYEXPIRY01', secretHash: 'h', salt: 's', name: 'expiring', email: 'jane.roe@example.org', userId: 'jane.roe@example.org', region: 'us-east-1', isActive: true, neverExpires: false, expiresAt: EXPIRES_AT },
      { ID: 'a5f0c1de-0000-4000-8000-000000000004', accessKeyId: 'AKIATEST-KEYEXPIRY02', secretHash: 'h', salt: 's', name: 'forever', email: 'jane.roe@example.org', userId: 'jane.roe@example.org', region: 'us-east-1', isActive: true, neverExpires: true, expiresAt: EXPIRES_AT }
    ]));
    const aws = async (id: string) => {
      const { token } = await svc.createUnifiedValidationToken({ data: { authType: 'aws_credential', identifier: id, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/messages' } });
      return svc.validateUnifiedAuthByToken({ data: { token } });
    };
    expect(at((await aws('AKIATEST-KEYEXPIRY01')).data.metadata.expiresAt)).toBe(EXPIRES_AT);
    expect((await aws('AKIATEST-KEYEXPIRY02')).data.metadata).toHaveProperty('expiresAt', null);
  });

  it('batch validateApiKeysBatch: each answer carries metadata.expiresAt', async () => {
    const answers = await svc.validateApiKeysBatch({ data: { keys: [{ key: EXPIRING, requestId: 'r1' }, { key: FOREVER, requestId: 'r2' }] } });
    expect(at(answers[0].metadata.expiresAt)).toBe(EXPIRES_AT);
    expect(answers[1].metadata).toHaveProperty('expiresAt', null);
  });
});
