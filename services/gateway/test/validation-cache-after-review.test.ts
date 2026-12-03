/**
 * The validation caches after the review of the first round:
 * - a Valkey read is answered only if no invalidation was processed while it ran (B1);
 * - each invalidation is repeated once after the longest an in-flight validation can take, for an
 *   answer another replica wrote back meanwhile (B2), on coalesced, unref'd timers cancelled at shutdown;
 * - the caches are registered before the invalidation service connects (B3), and a reconnect of its
 *   subscriber forgets the in-process answers (B4);
 * - a read applies the credential's expiry too (B5); the SigV4 middleware's cache prunes its index
 *   (B6); an expiry that is not an unambiguous instant is read like none unless it is past under every
 *   reading (B7); and the tests the review found missing (B8).
 */
process.env.METADATA_ENCRYPTION_KEY = 'test-encryption-key-32-chars-minimum-length-required-for-validation';
process.env.UNIFIED_TOKEN_SYSTEM_ENABLED = 'true';
process.env.VALIDATION_TOKEN_SECRET = process.env.VALIDATION_TOKEN_SECRET || 'x'.repeat(32);

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

// The invalidation service's Valkey clients: fakes whose events the tests fire.
const mockClients: Array<EventEmitter & { subscribe: jest.Mock; ping: jest.Mock; quit: jest.Mock }> = [];
jest.mock('iovalkey', () => jest.fn().mockImplementation(() => {
  const client = Object.assign(new EventEmitter(), {
    subscribe: jest.fn(async () => 1), ping: jest.fn(async () => 'PONG'), quit: jest.fn(async () => 'OK'), publish: jest.fn(async () => 0),
  });
  mockClients.push(client as any);
  return client;
}));

import { CacheInvalidationService } from '../../../libs/cache-invalidation/cacheInvalidationService';
import type { CacheService } from '../../../libs/cache-invalidation/cacheInvalidationService';
import { UnifiedValidationCache, UnifiedCacheEntry, unifiedValidationCache } from '../src/services/unifiedValidationCache';
import type { UnifiedValidationResponse } from '../src/clients/adminServiceClient';
import { clearConfigurationCache } from '../src/config/unifiedAuthConfig';
import { AwsValidationAnswers } from '../src/middlewares/awsValidationAnswers';
import { TokenBasedAwsAuth, awsValidationAnswers } from '../src/middlewares/tokenBasedAwsAuth';
import { registerValidationCaches, startCacheInvalidation } from '../src/services/validationCacheRegistration';
import { invalidationRepeatDelayMs, RepeatScheduler, MAX_PENDING_REPEATS } from '../src/services/invalidationRepeat';
import { readCredentialExpiry } from '../src/utils/credentialExpiry';
import { unifiedAwsCredentialValidationService } from '../src/services/unifiedAwsCredentialValidationService';
import { gatewayCacheInvalidationService } from '../src/services/gatewayCacheInvalidationService';

const API_KEY = 'sk-test-0000-after-review-0001';
const OTHER_KEY = 'sk-test-0000-after-review-0002';
const ACCESS_KEY_ID = 'TESTACCESSKEYREV0001';
const START = Date.parse('2026-11-25T10:00:00Z');
const at = (ms: number) => new Date(START + ms).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const answer = (data: Record<string, unknown> = {}, expiresAt?: unknown): UnifiedValidationResponse => ({
  valid: true, authType: 'api_key',
  data: {
    keyId: 'k-rev', name: 'k', email: 'jane.roe@example.org', permissions: [],
    rateLimits: { requestsPerMinute: null, requestsPerHour: null, requestsPerDay: null },
    metadata: { isActive: true, lastUsed: '', ...(expiresAt !== undefined ? { expiresAt } : {}) }, ...data,
  } as any,
  auditInfo: { requestId: 'req-rev', validationTime: 0, cacheHit: false },
});

const fakeValkey = () => {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (key: string, entry: UnifiedCacheEntry, _seconds?: number) => { store.set(key, JSON.stringify(entry)); }),
    get: jest.fn(async (key: string): Promise<any> => (store.has(key) ? JSON.parse(store.get(key)!) : null)),
    delete: jest.fn(async (key: string) => store.delete(key)),
    clear: jest.fn(async () => { store.clear(); }),
    clearPattern: jest.fn(async (_pattern: string) => { const n = store.size; store.clear(); return n; }),
    disconnect: jest.fn(async () => undefined),
  };
};

const local = (cache: UnifiedValidationCache) => (cache as any).unifiedCache as Map<string, UnifiedCacheEntry>;
let caches: UnifiedValidationCache[] = [];
function newCache(repeatDelayMs = 60_000) {
  clearConfigurationCache();
  const cache = new UnifiedValidationCache({ enableDistributed: false, tokenTTL: 60_000, invalidationRepeatDelayMs: repeatDelayMs });
  const valkey = fakeValkey();
  (cache as any).valkeyAdapter = valkey;
  caches.push(cache);
  return { cache, valkey };
}
afterEach(async () => {
  for (const c of caches.splice(0)) { (c as any).valkeyAdapter = null; await c.destroy(); }
  jest.restoreAllMocks();
});

describe('B1: a Valkey read overtaken by an invalidation is a miss', () => {
  it('an invalidation processed while the Valkey GET runs: the entry is neither returned nor copied into memory', async () => {
    const { cache, valkey } = newCache();
    await cache.setUnifiedToken(API_KEY, answer(), { source: 'admin_service' });
    local(cache).clear();
    const read = valkey.get.getMockImplementation()!;
    valkey.get.mockImplementationOnce(async (key: string) => {
      const entry = await read(key);
      await cache.clearByCredentialId(OTHER_KEY, 'api_key');   // processed before the reply arrives
      return entry;
    });
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).toBeNull();
    expect(local(cache).size).toBe(0);
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).not.toBeNull();   // a later read with no invalidation in between
  });
});

describe('B2: each invalidation is repeated once after an in-flight validation can have ended', () => {
  it('the delay is twice the longest one admin call can take (a validation may make two calls) plus 2 s: 62 s by default', () => {
    // 4 attempts of 5 s, and back-offs of at most 2 s, 3 s and 5 s (1 s, 2 s, 4 s, each with up to 1 s of jitter)
    expect(invalidationRepeatDelayMs({ requestTimeoutMs: 5000, maxRetryAttempts: 3 })).toBe(62_000);
    expect(invalidationRepeatDelayMs({ requestTimeoutMs: 5000, maxRetryAttempts: 0 })).toBe(12_000);
    // the back-off stops doubling at 10 s: 7 attempts of 1 s, and 2 + 3 + 5 + 9 + 11 + 11 s between them
    expect(invalidationRepeatDelayMs({ requestTimeoutMs: 1000, maxRetryAttempts: 6 })).toBe(98_000);
  });

  it('a credential: an answer another replica writes back after the clear is removed by the repeat, memory and Valkey, and the generation moves', async () => {
    const { cache, valkey } = newCache(40);
    await cache.setUnifiedToken(API_KEY, answer(), { source: 'admin_service' });
    const [key] = [...valkey.store.keys()];
    const stale = valkey.store.get(key)!;
    await cache.clearByCredentialId(API_KEY, 'api_key');
    expect(valkey.store.size).toBe(0);
    valkey.store.set(key, stale);                                 // replica A's pre-change answer, written after the clear
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).not.toBeNull();   // and copied into this replica's memory
    const generation = cache.validationGeneration();
    await sleep(80);
    expect(valkey.store.size).toBe(0);
    expect(local(cache).size).toBe(0);
    expect(cache.validationGeneration()).toBeGreaterThan(generation);
  });

  it('a pattern is repeated with the same pattern', async () => {
    const { cache, valkey } = newCache(40);
    await cache.clearByPattern('unified-cache:*');
    expect(valkey.clearPattern).toHaveBeenCalledTimes(1);
    await sleep(80);
    expect(valkey.clearPattern.mock.calls.map((c) => c[0])).toEqual(['unified-cache:*', 'unified-cache:*']);
  });

  it('events for the same scope coalesce into one repeat', async () => {
    const { cache, valkey } = newCache(40);
    for (let i = 0; i < 5; i++) await cache.clearByCredentialId(API_KEY, 'api_key');
    expect(valkey.delete).toHaveBeenCalledTimes(5);
    await sleep(80);
    expect(valkey.delete).toHaveBeenCalledTimes(6);
  });

  it('past MAX_PENDING_REPEATS distinct scopes the repeats become one repeat of everything (and one more for the events after it was armed)', async () => {
    jest.useFakeTimers();
    try {
      const scheduler = new RepeatScheduler(40);
      const runs: string[] = [];
      for (let i = 0; i < MAX_PENDING_REPEATS + 5; i++) scheduler.schedule(`credential:${i}`, async () => { runs.push(String(i)); }, async () => { runs.push('all'); });
      expect(scheduler.pending()).toBe(1);
      await jest.advanceTimersByTimeAsync(40);
      expect(runs).toEqual(['all']);
      await jest.advanceTimersByTimeAsync(200);
      expect(runs).toEqual(['all', 'all']);
      expect(scheduler.pending()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the repeat of everything keeps its first deadline however many events follow; one more run covers those events, none when there were none', async () => {
    jest.useFakeTimers();
    try {
      const scheduler = new RepeatScheduler(100);
      const runs: number[] = [];
      const all = async () => { runs.push(Date.now() - start); };
      const start = Date.now();
      for (let i = 0; i <= MAX_PENDING_REPEATS; i++) scheduler.schedule(`credential:${i}`, async () => undefined, all);
      for (let t = 0; t < 250; t += 10) {                       // an event every 10 ms until 250 ms
        await jest.advanceTimersByTimeAsync(10);
        scheduler.schedule(`credential:late-${t}`, async () => undefined, all);
      }
      await jest.advanceTimersByTimeAsync(1000);
      // A run at T covers the events up to its arming (T - 100). Never postponed (one run, at 350, before):
      // the events to 250 need a run at 350 or later, the one armed at 300; after it none came, so none more.
      expect(runs).toEqual([100, 200, 300, 400]);
      expect(scheduler.pending()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the timers do not keep the process alive, and destroy() cancels them', async () => {
    const { cache, valkey } = newCache(40);
    await cache.clearByCredentialId(API_KEY, 'api_key');
    const timers = [...((cache as any).repeats as RepeatScheduler)['timers'].values()] as NodeJS.Timeout[];
    expect(timers).toHaveLength(1);
    expect(timers[0].hasRef()).toBe(false);
    await cache.destroy();
    await sleep(80);
    expect(valkey.delete).toHaveBeenCalledTimes(1);
  });

  it('the SigV4 middleware cache repeats its forget too', async () => {
    const answers = new AwsValidationAnswers(300_000, 40);
    const result: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };
    answers.forget(ACCESS_KEY_ID);
    answers.set(ACCESS_KEY_ID, 'k1', result, answers.currentGeneration(), null);
    expect(answers.get('k1')).not.toBeNull();
    await sleep(80);
    expect(answers.get('k1')).toBeNull();
    answers.destroy();
  });
});

describe('B3 and B8: the caches are registered before the invalidation service connects', () => {
  it('initialize rejects (no Valkey): both caches are registered all the same, and a later event clears them', async () => {
    const registered: CacheService[] = [];
    const service = { registerCacheService: (s: CacheService) => { registered.push(s); }, initialize: jest.fn(async () => { throw new Error('ECONNREFUSED'); }) };
    await expect(startCacheInvalidation(service)).rejects.toThrow('ECONNREFUSED');
    expect(registered.map((s) => s.name)).toEqual(['UnifiedValidationCache', 'AwsSigV4ValidationAnswers']);
    const result: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };
    awsValidationAnswers.set(ACCESS_KEY_ID, 'aws-k', result, awsValidationAnswers.currentGeneration(), null);
    for (const s of registered) await s.clearByCredentialId(ACCESS_KEY_ID, 'aws_credential');
    expect(awsValidationAnswers.get('aws-k')).toBeNull();
  });

  it('index.ts starts the invalidation service through startCacheInvalidation, which registers both caches on the process service', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
    const body = source.slice(source.indexOf('async function initializeCacheInvalidation'), source.indexOf('async function initializeGatewayService'));
    expect(body).toMatch(/await startCacheInvalidation\(gatewayCacheInvalidationService\)/);
    expect(source).toMatch(/import \{[^}]*\bstartCacheInvalidation\b[^}]*\} from '\.\/services\/validationCacheRegistration'/);
    // The process's own service object (the no-op one in this environment) is what index.ts hands over.
    const register = jest.spyOn(gatewayCacheInvalidationService as any, 'registerCacheService');
    const initialize = jest.spyOn(gatewayCacheInvalidationService as any, 'initialize');
    await startCacheInvalidation(gatewayCacheInvalidationService as any).catch(() => undefined);
    expect(register.mock.calls.map(([s]) => (s as CacheService).name)).toEqual(['UnifiedValidationCache', 'AwsSigV4ValidationAnswers']);
    expect(register.mock.invocationCallOrder[0]).toBeLessThan(initialize.mock.invocationCallOrder[0]);
  });
});

describe('B4: a reconnect of the invalidation subscriber forgets the in-process answers', () => {
  it('the second ready of the subscriber clears both in-process caches and moves the generation; Valkey is left alone', async () => {
    mockClients.length = 0;
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    const service = new CacheInvalidationService({ valkeyUrl: 'redis://127.0.0.1:1', channelName: 'test:cache-invalidation', enableLogging: false, serviceName: 'gateway' }, logger);
    await startCacheInvalidation(service);
    const subscriber = mockClients[1];
    const valkey = fakeValkey();
    (unifiedValidationCache as any).valkeyAdapter = valkey;
    local(unifiedValidationCache).clear();
    await unifiedValidationCache.setUnifiedToken(API_KEY, answer(), { source: 'admin_service' });
    const result: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };
    awsValidationAnswers.set(ACCESS_KEY_ID, 'aws-k2', result, awsValidationAnswers.currentGeneration(), null);
    subscriber.emit('ready');                                    // the first connection
    expect(local(unifiedValidationCache).size).toBe(1);
    const generation = unifiedValidationCache.validationGeneration();
    subscriber.emit('ready');                                    // after an outage
    expect(local(unifiedValidationCache).size).toBe(0);
    expect(awsValidationAnswers.get('aws-k2')).toBeNull();
    expect(unifiedValidationCache.validationGeneration()).toBeGreaterThan(generation);
    expect(valkey.delete).not.toHaveBeenCalled();
    expect(valkey.clearPattern).not.toHaveBeenCalled();
    (unifiedValidationCache as any).valkeyAdapter = null;
  });
});

describe('B5: a read applies the credential expiry too', () => {
  it('an entry an older replica wrote with its full lifetime is a miss once the credential has expired (Valkey and memory)', async () => {
    let now = START;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { cache, valkey } = newCache();
    const entry = { data: answer({}, at(20_000)), timestamp: START, expiresAt: START + 3_600_000, encrypted: false, accessCount: 0, lastAccessed: START, authType: 'api_key' };
    (cache as any).unifiedConfig.encryptTokenData = false;
    const key = (cache as any).generateUnifiedCacheKey(API_KEY, 'api_key');
    valkey.store.set(key, JSON.stringify(entry));
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).not.toBeNull();
    now = START + 20_001;
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).toBeNull();   // the memory copy
    local(cache).clear();
    expect(await cache.getUnifiedToken(API_KEY, 'api_key')).toBeNull();   // the Valkey entry
  });
});

describe('B6: the SigV4 middleware cache prunes its index', () => {
  const result: any = { valid: true, validationToken: '', auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, ipAllowed: true, signatureValid: false } };

  it('an index entry goes when its answer runs out', () => {
    let now = START;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const answers = new AwsValidationAnswers(300_000);
    answers.set(ACCESS_KEY_ID, 'k1', result, answers.currentGeneration(), at(1000));
    expect((answers as any).keysByAccessKey.size).toBe(1);
    now = START + 2000;
    answers.prune();
    expect((answers as any).keysByAccessKey.size).toBe(0);
    answers.destroy();
  });
});

describe('B7: what each shape of expiresAt means', () => {
  const H = 3_600_000;
  it.each([
    ['absent', undefined, null],
    ['null (never expires)', null, null],
    ['a UTC instant', '2026-11-25T10:00:20.000Z', START + 20_000],
    ['an instant with an offset', '2026-11-25T11:00:20+01:00', START + 20_000],
    ['a database form with a space and +00', '2026-11-25 10:00:20+00', START + 20_000],
    ['an empty string', '', null],
    ['garbage', 'soon', null],
    ['a number', 1_800_000_000_000, null],
    ['an object', { at: 1 }, null],
    // Ambiguous values: the earliest instant they can mean (the zone furthest east, UTC+14).
    ['a date without a time: its UTC midnight - 14 h', '2026-12-31', Date.parse('2026-12-31T00:00:00Z') - 14 * H],
    ['tomorrow: its first instant anywhere is now', '2026-11-26', Date.parse('2026-11-26T00:00:00Z') - 14 * H],
    ['a date long past', '2026-11-20', Date.parse('2026-11-20T00:00:00Z') - 14 * H],
    ['a time without a zone: as UTC - 14 h', '2026-12-31T23:00:00', Date.parse('2026-12-31T23:00:00Z') - 14 * H],
    ['a time without a zone later today: already past in UTC+14', '2026-11-25T23:00:00', Date.parse('2026-11-25T23:00:00Z') - 14 * H],
    ['a time without a zone, with a space', '2026-12-31 23:00:00', Date.parse('2026-12-31T23:00:00Z') - 14 * H],
  ] as Array<[string, unknown, number | null]>)('%s', (_shape, value, expected) => {
    expect(readCredentialExpiry(value)).toBe(expected);
  });

  it('a date-only expiry caps the cached lifetime at its earliest instant', async () => {
    jest.spyOn(Date, 'now').mockImplementation(() => START);
    const { cache, valkey } = newCache();
    // 2026-11-25T23:59:00 read as UTC+14: 09:59:00Z, before START: not cached.
    await cache.setUnifiedToken(OTHER_KEY, answer({}, '2026-11-25T23:59:00'), { source: 'admin_service' });
    expect(valkey.set).not.toHaveBeenCalled();
    // 2026-11-26T00:00:30 as UTC+14: 10:00:30Z, 30 s after START.
    await cache.setUnifiedToken(API_KEY, answer({}, '2026-11-26T00:00:30'), { source: 'admin_service' });
    expect(valkey.set.mock.calls[0][2]).toBe(30);
  });

  it('an unreadable expiry keeps the answer cached with the normal lifetime; a past one is not cached', async () => {
    jest.spyOn(Date, 'now').mockImplementation(() => START);
    const { cache, valkey } = newCache();
    await cache.setUnifiedToken(API_KEY, answer({}, 'soon'), { source: 'admin_service' });
    expect(valkey.set.mock.calls[0][2]).toBe(60);
    await cache.setUnifiedToken(OTHER_KEY, answer({}, '2026-11-20'), { source: 'admin_service' });
    expect(valkey.set).toHaveBeenCalledTimes(1);
  });
});

describe('B8: the tests the review found missing', () => {
  it('a lifetime under one second is one second in Valkey, never 0 (which would mean no expiry)', async () => {
    jest.spyOn(Date, 'now').mockImplementation(() => START);
    const { cache, valkey } = newCache();
    await cache.setUnifiedToken(API_KEY, answer({}, at(400)), { source: 'admin_service' });
    expect(valkey.set.mock.calls[0][2]).toBe(1);
  });

  it('the SigV4 middleware takes the generation before it asks the admin and passes the expiry on', async () => {
    const answers = new AwsValidationAnswers(300_000);
    const set = jest.spyOn(answers, 'set');
    const noKey = { getSigningKey: async () => null };
    const auth = new TokenBasedAwsAuth({ admin: noKey, local: noKey }, answers);
    jest.spyOn(unifiedAwsCredentialValidationService, 'validateAwsCredential').mockImplementation(async () => {
      answers.forget('TESTSOMEONEELSE00001');                 // an invalidation processed while the admin answers
      return {
        valid: true, authType: 'aws_credential', keySource: 'admin',
        data: { credentialId: 'c-1', region: 'eu-central-1', sapAiRegion: 'eu10', userId: 'jane.roe@example.org', permissions: [], rateLimits: {}, metadata: { isActive: true, lastUsed: '', expiresAt: '2026-12-01T00:00:00Z' } },
        auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false, source: 'admin_service', responseTime: 0 },
      } as any;
    });
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const req: any = {
      headers: { host: 'localhost:3000', 'x-amz-date': amzDate, authorization: `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY_ID}/${amzDate.slice(0, 8)}/us-east-1/bedrock/aws4_request, SignedHeaders=host;x-amz-date, Signature=${'0'.repeat(64)}` },
      method: 'POST', path: '/model/x/invoke', originalUrl: '/aws-bedrock/model/x/invoke', query: {}, rawBody: '{}', ip: '127.0.0.1', connection: { remoteAddress: '127.0.0.1' }, get: () => undefined,
    };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await auth.authenticate(req, res, jest.fn() as any);
    expect(set).toHaveBeenCalledTimes(1);
    const [accessKeyId, , , generation, expiresAt] = set.mock.calls[0];
    expect([accessKeyId, generation, expiresAt]).toEqual([ACCESS_KEY_ID, 0, '2026-12-01T00:00:00Z']);
    expect(answers.currentGeneration()).toBe(1);
    expect(answers.get(String(set.mock.calls[0][1]))).toBeNull();   // the overtaken answer was not kept
    auth.destroy();
  });
});
