/**
 * The shared invalidation lib (libs/cache-invalidation/cacheInvalidationService.ts), with the Valkey
 * client mocked:
 * - N1: a gateway that starts while Valkey is down subscribes once Valkey is ready (the awaited subscribe
 *   was refused and iovalkey does not resubscribe a channel it never entered), exactly once, and the late
 *   subscription counts as a reconnect (events were missed);
 * - N2: a publisher deletes the credential's own cache key before it publishes, so a gateway whose
 *   subscriber was away cannot read the old answer back from Valkey; the key is exactly the one the
 *   gateway's cache writes for the same credential (both built by the real functions); a failed delete
 *   neither stops the publish nor throws, and is logged without the credential.
 */
delete process.env.VALKEY_URL;
process.env.UNIFIED_TOKEN_SYSTEM_ENABLED = 'true';
process.env.METADATA_ENCRYPTION_KEY = process.env.METADATA_ENCRYPTION_KEY || 'test-encryption-key-32-chars-minimum-length-required-for-validation';

import { EventEmitter } from 'events';
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

type FakeClient = EventEmitter & { subscribe: jest.Mock<any>; ping: jest.Mock<any>; publish: jest.Mock<any>; del: jest.Mock<any> };
const mockClients: FakeClient[] = [];
const mockSubscribeAnswers: Array<'reject' | 'resolve' | 'held'> = [];
let mockReleaseHeld: (() => void) | null = null;
jest.mock('iovalkey', () => jest.fn().mockImplementation(() => {
  const client = Object.assign(new EventEmitter(), {
    subscribe: jest.fn(async () => {
      const answer = mockSubscribeAnswers.shift();
      if (answer === 'reject') throw new Error('Reached the max retries per request limit');
      if (answer === 'held') await new Promise<void>((r) => { mockReleaseHeld = r; });
      return 1;
    }),
    ping: jest.fn(async () => 'PONG'),
    publish: jest.fn(async () => 1),
    del: jest.fn(async () => 1),
  });
  mockClients.push(client as unknown as FakeClient);
  return client;
}));

import { CacheInvalidationService, type CacheService } from '../../../libs/cache-invalidation/cacheInvalidationService';
import { ValkeyDistributedCacheAdapter } from '../src/services/valkeyDistributedCacheAdapter';
import { UnifiedValidationCache, VALKEY_CACHE_KEY_PREFIX } from '../src/services/unifiedValidationCache';
import type { UnifiedValidationResponse } from '../src/clients/adminServiceClient';
import { clearConfigurationCache } from '../src/config/unifiedAuthConfig';

const API_KEY = 'sk-test-0000-subscribe-and-publish-0001';
const ACCESS_KEY_ID = 'TESTACCESSKEYSUB0001';
const flush = () => new Promise((r) => setImmediate(r));

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
const logged = (l: ReturnType<typeof logger>) => [l.info, l.warn, l.error, l.debug].flatMap((m) => m.mock.calls.flat()).map(String).join('\n');

beforeEach(() => {
  mockClients.length = 0;
  mockSubscribeAnswers.length = 0;
});

describe('N1: a gateway that starts while Valkey is down subscribes when Valkey comes', () => {
  function gateway() {
    const l = logger();
    const service = new CacheInvalidationService({ valkeyUrl: 'redis://127.0.0.1:1', channelName: 'test:cache-invalidation', enableLogging: false, serviceName: 'gateway' }, l);
    const clearByCredentialId = jest.fn(async () => true);
    service.registerCacheService({ name: 'test-cache', clearByCredentialId } as CacheService);
    const reconnected = jest.fn();
    service.onSubscriberReconnected(reconnected);
    return { service, clearByCredentialId, reconnected };
  }
  const event = JSON.stringify({ type: 'api_key_disabled', credentialId: API_KEY, authType: 'api_key', timestamp: 1 });

  it('the awaited subscribe is refused; the next ready subscribes once, counts as a reconnect, and a message then reaches the caches', async () => {
    mockSubscribeAnswers.push('reject', 'resolve');
    const { service, clearByCredentialId, reconnected } = gateway();
    await expect(service.initialize()).rejects.toThrow();
    const subscriber = mockClients[1];
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    subscriber.emit('ready');
    await flush();
    expect(subscriber.subscribe).toHaveBeenCalledTimes(2);
    expect(reconnected).toHaveBeenCalledTimes(1);
    subscriber.emit('ready');                                   // a later drop: iovalkey resubscribes by itself
    await flush();
    expect(subscriber.subscribe).toHaveBeenCalledTimes(2);
    subscriber.emit('message', 'test:cache-invalidation', event);
    await flush();
    expect(clearByCredentialId).toHaveBeenCalledTimes(1);
    expect(clearByCredentialId).toHaveBeenCalledWith(API_KEY, 'api_key');
  });

  it('when the awaited subscribe succeeds, a ready does not subscribe again, and one message reaches the caches once', async () => {
    mockSubscribeAnswers.push('resolve');
    const { service, clearByCredentialId, reconnected } = gateway();
    await service.initialize();
    const subscriber = mockClients[1];
    subscriber.emit('ready');
    await flush();
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    expect(reconnected).not.toHaveBeenCalled();                 // the first connection
    subscriber.emit('message', 'test:cache-invalidation', event);
    await flush();
    expect(clearByCredentialId).toHaveBeenCalledTimes(1);
  });

  it('a ready while the awaited subscribe is under way does not send a second one, nor count as a reconnect', async () => {
    mockSubscribeAnswers.push('held');
    const { service, reconnected } = gateway();
    const init = service.initialize();
    await flush();
    const subscriber = mockClients[1];
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    subscriber.emit('ready');                                   // iovalkey: ready comes before the queued subscribe answers
    await flush();
    mockReleaseHeld!();
    await init;
    await flush();
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    expect(reconnected).not.toHaveBeenCalled();
  });

  it('a late subscribe that fails is tried again at the next ready', async () => {
    mockSubscribeAnswers.push('reject', 'reject', 'resolve');
    const { service, reconnected } = gateway();
    await expect(service.initialize()).rejects.toThrow();
    const subscriber = mockClients[1];
    subscriber.emit('ready');
    await flush();
    expect(reconnected).not.toHaveBeenCalled();
    subscriber.emit('ready');
    await flush();
    expect(subscriber.subscribe).toHaveBeenCalledTimes(3);
    expect(reconnected).toHaveBeenCalledTimes(1);
  });
});

describe('N2: a publisher deletes the credential\'s own cache key before it publishes', () => {
  function admin() {
    const l = logger();
    const service = new CacheInvalidationService({ valkeyUrl: 'redis://127.0.0.1:1', channelName: 'test:cache-invalidation', enableLogging: false, serviceName: 'admin' }, l);
    const order: string[] = [];
    const del = jest.fn(async (key: string) => { order.push(`del ${key}`); return 1; });
    const publish = jest.fn(async (_channel: string, _message: string) => { order.push('publish'); return 1; });
    (service as any).commandClient = { del, publish };
    (service as any).isCommandConnected = true;
    return { service, del, publish, order, l };
  }

  /** The Valkey key the gateway's cache writes for this credential, through the real cache and adapter. */
  async function keyTheCacheWrites(credential: string, authType: 'api_key' | 'aws_credential'): Promise<string> {
    clearConfigurationCache();
    const cache = new UnifiedValidationCache({ enableDistributed: false, tokenTTL: 60_000 });
    const adapter = new ValkeyDistributedCacheAdapter({ valkeyUrl: 'redis://127.0.0.1:1', keyPrefix: VALKEY_CACHE_KEY_PREFIX });
    const setex = jest.fn(async () => 'OK');
    (adapter as any).client = { setex };
    (adapter as any).isConnected = true;
    (cache as any).valkeyAdapter = adapter;
    const response: UnifiedValidationResponse = {
      valid: true, authType,
      data: (authType === 'api_key'
        ? { keyId: 'k', name: 'k', email: 'jane.roe@example.org', permissions: [], rateLimits: { requestsPerMinute: null, requestsPerHour: null, requestsPerDay: null }, metadata: { isActive: true, lastUsed: '' } }
        : { credentialId: 'c', region: 'eu-central-1', sapAiRegion: 'eu10', userId: 'jane.roe@example.org', permissions: [], rateLimits: { requestsPerMinute: null, requestsPerHour: null, requestsPerDay: null }, metadata: { isActive: true, lastUsed: '' } }) as any,
      auditInfo: { requestId: 'r', validationTime: 0, cacheHit: false },
    };
    await cache.setUnifiedToken(credential, response, { source: 'admin_service' });
    (cache as any).valkeyAdapter = null;
    await cache.destroy();
    expect(setex).toHaveBeenCalledTimes(1);
    return (setex.mock.calls[0] as unknown[])[0] as string;
  }

  it.each([
    ['an API key', API_KEY, 'api_key', (s: CacheInvalidationService) => s.invalidateApiKey(API_KEY, 'disabled', 'req-1')],
    ['an AWS credential', ACCESS_KEY_ID, 'aws_credential', (s: CacheInvalidationService) => s.invalidateAwsCredential(ACCESS_KEY_ID, 'disabled', 'req-1')],
  ] as Array<[string, string, 'api_key' | 'aws_credential', (s: CacheInvalidationService) => Promise<void>]>)(
    '%s: DEL of exactly the key the gateway cache writes, then the publish',
    async (_kind, credential, authType, invalidate) => {
      const written = await keyTheCacheWrites(credential, authType);
      const { service, del, order } = admin();
      await invalidate(service);
      expect(del).toHaveBeenCalledWith(written);
      expect(order).toEqual([`del ${written}`, 'publish']);
    },
  );

  it('bulkInvalidate deletes each credential\'s key too', async () => {
    const { service, del } = admin();
    await service.bulkInvalidate([{ credentialId: API_KEY, authType: 'api_key' }, { credentialId: ACCESS_KEY_ID, authType: 'aws_credential' }]);
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('a failed DEL neither stops the publish nor throws, and the log names no credential', async () => {
    const { service, del, publish, l } = admin();
    del.mockRejectedValue(new Error('READONLY You can\'t write against a read only replica'));
    await expect(service.invalidateApiKey(API_KEY, 'disabled', 'req-1')).resolves.toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(l.warn).toHaveBeenCalled();
    expect(logged(l)).not.toContain(API_KEY);
    expect(logged(l)).not.toMatch(/[0-9a-f]{64}/);
  });
});
