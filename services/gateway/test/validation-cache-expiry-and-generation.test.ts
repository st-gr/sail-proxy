/**
 * Two ways a cached validation answer could outlive the credential it describes:
 * - the credential reaches its expiry date (`data.metadata.expiresAt`, ISO UTC or null) while the answer
 *   is cached: an answer is kept at most until that moment, and an answer already past it is not kept;
 * - an invalidation (a disabled key, a deactivated user) is processed while a validation for that
 *   credential is in flight: the old answer returns afterwards and must not be cached (a generation
 *   counter, as in the admin's validation-service.ts).
 * Both for the unified cache (API keys and AWS credentials, memory and Valkey) and for the AWS SigV4
 * middleware's own cache of answers, which an invalidation from the admin now reaches too.
 * The Valkey tier is an in-memory fake; the clock is faked through Date.now.
 */
process.env.METADATA_ENCRYPTION_KEY = 'test-encryption-key-32-chars-minimum-length-required-for-validation';
process.env.UNIFIED_TOKEN_SYSTEM_ENABLED = 'true';

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { CacheService } from '../../../libs/cache-invalidation/cacheInvalidationService';
import { UnifiedValidationCache, UnifiedCacheEntry, unifiedValidationCache } from '../src/services/unifiedValidationCache';
import { UnifiedValidationResponse } from '../src/clients/adminServiceClient';
import { clearConfigurationCache } from '../src/config/unifiedAuthConfig';
import * as authConfig from '../src/config/unifiedAuthConfig';
import { unifiedApiKeyValidationService } from '../src/services/unifiedApiKeyValidationService';
import { unifiedAwsCredentialValidationService } from '../src/services/unifiedAwsCredentialValidationService';
import { AwsValidationAnswers } from '../src/middlewares/awsValidationAnswers';
import { awsValidationAnswers } from '../src/middlewares/tokenBasedAwsAuth';
import { registerValidationCaches } from '../src/services/validationCacheRegistration';

const API_KEY = 'sk-test-0000-expiry-generation-0001';
const ACCESS_KEY_ID = 'TESTACCESSKEYEXP0001';
const START = Date.parse('2026-11-25T10:00:00Z');
const at = (ms: number) => new Date(START + ms).toISOString();

const apiKeyAnswer = (expiresAt?: string | null): UnifiedValidationResponse => ({
  valid: true,
  authType: 'api_key',
  data: {
    keyId: 'k-exp', name: 'k', email: 'jane.roe@example.org', permissions: [],
    rateLimits: { requestsPerMinute: null, requestsPerHour: null, requestsPerDay: null },
    metadata: { isActive: true, lastUsed: '', ...(expiresAt !== undefined ? { expiresAt } : {}) },
  },
  auditInfo: { requestId: 'req-exp', validationTime: 0, cacheHit: false },
});

const awsData = (expiresAt?: string | null): any => ({
  credentialId: 'c-exp', region: 'eu-central-1', sapAiRegion: 'eu10', userId: 'jane.roe@example.org', permissions: [],
  rateLimits: { requestsPerMinute: null, requestsPerHour: null, requestsPerDay: null },
  metadata: { isActive: true, lastUsed: '', ...(expiresAt !== undefined ? { expiresAt } : {}) },
});

const awsAnswer = (expiresAt?: string | null): UnifiedValidationResponse => ({
  valid: true, authType: 'aws_credential', data: awsData(expiresAt),
  auditInfo: { requestId: 'req-exp-aws', validationTime: 0, cacheHit: false },
});

const fakeValkey = () => {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (key: string, entry: UnifiedCacheEntry, _seconds?: number) => { store.set(key, JSON.stringify(entry)); }),
    get: jest.fn(async (key: string) => (store.has(key) ? JSON.parse(store.get(key)!) : null)),
    delete: jest.fn(async (key: string) => store.delete(key)),
    clear: jest.fn(async () => { store.clear(); }),
    clearPattern: jest.fn(async () => 0),
    disconnect: jest.fn(async () => undefined),
  };
};

let now = START;
beforeEach(() => {
  now = START;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});

describe('the unified cache keeps an answer at most until its credential expires', () => {
  let cache: UnifiedValidationCache;
  let valkey: ReturnType<typeof fakeValkey>;
  beforeEach(() => {
    clearConfigurationCache();
    cache = new UnifiedValidationCache({ enableDistributed: false, tokenTTL: 60_000 });
    valkey = fakeValkey();
    (cache as any).valkeyAdapter = valkey;
  });
  afterEach(async () => {
    (cache as any).valkeyAdapter = null;
    await cache.destroy();
  });

  it.each([
    ['API key', API_KEY, 'api_key', apiKeyAnswer],
    ['AWS credential', ACCESS_KEY_ID, 'aws_credential', awsAnswer],
  ] as Array<[string, string, 'api_key' | 'aws_credential', (e?: string | null) => UnifiedValidationResponse]>)(
    '%s: an expiry 20 s ahead with a 60 s lifetime ends the entry at 20 s, in memory and in Valkey', async (_kind, key, authType, answer) => {
      await cache.setUnifiedToken(key, answer(at(20_000)), { source: 'admin_service' });
      expect(valkey.set.mock.calls[0][2]).toBe(20);
      now = START + 19_999;
      expect(await cache.getUnifiedToken(key, authType)).not.toBeNull();
      now = START + 20_001;
      expect(await cache.getUnifiedToken(key, authType)).toBeNull();
    },
  );

  it('an expiry of null (never expires) keeps the normal lifetime', async () => {
    await cache.setUnifiedToken(API_KEY, apiKeyAnswer(null), { source: 'admin_service' });
    expect(valkey.set.mock.calls[0][2]).toBe(60);
    now = START + 59_999;
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).not.toBeNull();
  });

  it('an answer whose expiry is already past is not cached at all', async () => {
    await cache.setUnifiedToken(API_KEY, apiKeyAnswer(at(-1)), { source: 'admin_service' });
    await cache.setUnifiedToken(ACCESS_KEY_ID, awsAnswer(at(0)), { source: 'admin_service' });
    expect((cache as any).unifiedCache.size).toBe(0);
    expect(valkey.set).not.toHaveBeenCalled();
  });

  it('an entry read from Valkey after its credential expired is a miss', async () => {
    await cache.setUnifiedToken(API_KEY, apiKeyAnswer(at(20_000)), { source: 'admin_service' });
    (cache as any).unifiedCache.clear();
    now = START + 20_001;
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).toBeNull();
  });
});

describe('an invalidation processed while a validation is in flight keeps its answer out of the unified cache', () => {
  let cache: UnifiedValidationCache;
  beforeEach(() => {
    clearConfigurationCache();
    cache = new UnifiedValidationCache({ enableDistributed: false, tokenTTL: 60_000 });
  });
  afterEach(async () => { await cache.destroy(); });

  it.each([
    ['clearByCredentialId', (c: UnifiedValidationCache) => c.clearByCredentialId('sk-test-0000-someone-else', 'api_key')],
    ['clearByPattern', (c: UnifiedValidationCache) => c.clearByPattern('unified-cache:*')],
  ] as Array<[string, (c: UnifiedValidationCache) => Promise<unknown>]>)('after %s an answer of an older generation is not cached; a current one is', async (_name, invalidate) => {
    const started = cache.validationGeneration();
    await invalidate(cache);
    await cache.setUnifiedToken(API_KEY, apiKeyAnswer(null), { source: 'admin_service', generation: started });
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).toBeNull();
    await cache.setUnifiedToken(API_KEY, apiKeyAnswer(null), { source: 'admin_service', generation: cache.validationGeneration() });
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).not.toBeNull();
  });
});

describe('the validation services start the generation before they ask the admin', () => {
  const local = () => (unifiedValidationCache as any).unifiedCache as Map<string, unknown>;
  beforeEach(() => {
    local().clear();
    (unifiedValidationCache as any).valkeyAdapter = null;
    jest.spyOn(authConfig, 'isStandaloneMode').mockReturnValue(false);
  });
  afterEach(() => { local().clear(); });

  it('API key: an invalidation that arrives while the admin answers keeps the answer out of the cache', async () => {
    const admin = jest.spyOn(unifiedApiKeyValidationService as any, 'validateWithAdminService').mockImplementation(async () => {
      await unifiedValidationCache.clearByCredentialId(API_KEY, 'api_key');   // processed while in flight
      return apiKeyAnswer(null);
    });
    const request = { apiKey: API_KEY, clientIp: '127.0.0.1', method: 'POST', endpoint: '/v1/chat/completions' };
    expect((await unifiedApiKeyValidationService.validateApiKey(request)).valid).toBe(true);
    expect(local().size).toBe(0);
    admin.mockResolvedValue(apiKeyAnswer(null) as never);
    expect((await unifiedApiKeyValidationService.validateApiKey(request)).auditInfo.source).toBe('admin_service');
    expect(admin).toHaveBeenCalledTimes(2);
  });

  it('AWS credential: an invalidation that arrives while the admin answers keeps the answer out of the cache', async () => {
    const admin = jest.spyOn(unifiedAwsCredentialValidationService as any, 'validateWithAdminService').mockImplementation(async () => {
      await unifiedValidationCache.clearByCredentialId(ACCESS_KEY_ID, 'aws_credential');
      return { data: awsData(null) };
    });
    const request = { accessKeyId: ACCESS_KEY_ID, signature: 'sig', clientIp: '127.0.0.1', method: 'POST', endpoint: '/aws-bedrock' } as any;
    expect((await unifiedAwsCredentialValidationService.validateAwsCredential(request)).valid).toBe(true);
    expect(local().size).toBe(0);
    admin.mockResolvedValue({ data: awsData(null) } as never);
    await unifiedAwsCredentialValidationService.validateAwsCredential(request);
    expect(admin).toHaveBeenCalledTimes(2);
  });
});

describe("the AWS SigV4 middleware's own cache of answers", () => {
  const answer: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };
  let answers: AwsValidationAnswers;
  beforeEach(() => { answers = new AwsValidationAnswers(300_000); });
  afterEach(() => { answers.destroy(); });

  it('forget(accessKeyId) drops every answer of that credential (any signature) and no other', () => {
    answers.set(ACCESS_KEY_ID, 'k1', answer, answers.currentGeneration(), null);
    answers.set(ACCESS_KEY_ID, 'k2', answer, answers.currentGeneration(), null);
    answers.set('OTHERACCESSKEY000001', 'k3', answer, answers.currentGeneration(), null);
    expect(answers.forget(ACCESS_KEY_ID)).toBe(true);
    expect([answers.get('k1'), answers.get('k2')]).toEqual([null, null]);
    expect(answers.get('k3')).not.toBeNull();
  });

  it('an answer of a validation that started before an invalidation is not kept', () => {
    const started = answers.currentGeneration();
    answers.forget('OTHERACCESSKEY000001');
    answers.set(ACCESS_KEY_ID, 'k1', answer, started, null);
    expect(answers.get('k1')).toBeNull();
  });

  it('an answer is kept at most until its credential expires; a past expiry is not kept; null keeps the 5 minutes', () => {
    answers.set(ACCESS_KEY_ID, 'soon', answer, answers.currentGeneration(), at(20_000));
    answers.set(ACCESS_KEY_ID, 'past', answer, answers.currentGeneration(), at(-1));
    answers.set(ACCESS_KEY_ID, 'never', answer, answers.currentGeneration(), null);
    expect(answers.get('past')).toBeNull();
    now = START + 19_999;
    expect(answers.get('soon')).not.toBeNull();
    now = START + 20_001;
    expect(answers.get('soon')).toBeNull();
    now = START + 299_999;
    expect(answers.get('never')).not.toBeNull();
  });
});

describe('an invalidation from the admin reaches both caches', () => {
  const answer: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };
  let services: CacheService[];
  beforeEach(() => {
    services = [];
    registerValidationCaches({ registerCacheService: (s) => { services.push(s); } });
    (unifiedValidationCache as any).unifiedCache.clear();
    (unifiedValidationCache as any).valkeyAdapter = null;
    awsValidationAnswers.forgetAll();
  });

  it('a credential invalidation of an AWS credential clears the middleware cache too', async () => {
    awsValidationAnswers.set(ACCESS_KEY_ID, 'aws-k1', answer, awsValidationAnswers.currentGeneration(), null);
    await unifiedValidationCache.setUnifiedToken(ACCESS_KEY_ID, awsAnswer(null), { source: 'admin_service' });
    for (const s of services) await s.clearByCredentialId(ACCESS_KEY_ID, 'aws_credential');
    expect(awsValidationAnswers.get('aws-k1')).toBeNull();
    expect(await unifiedValidationCache.getUnifiedToken(ACCESS_KEY_ID, 'aws_credential')).toBeNull();
  });

  it('a pattern invalidation (everyone) clears the middleware cache too', async () => {
    awsValidationAnswers.set(ACCESS_KEY_ID, 'aws-k1', answer, awsValidationAnswers.currentGeneration(), null);
    for (const s of services) await s.clearByPattern?.('unified-cache:*');
    expect(awsValidationAnswers.get('aws-k1')).toBeNull();
  });
});
