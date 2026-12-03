/**
 * The gateway's caches of validation answers, registered with the cache invalidation service so an
 * invalidation from the admin (a disabled key or credential, a deactivated user, a changed policy)
 * reaches each of them: the unified validation cache (API keys and AWS credentials, memory and Valkey)
 * and the AWS SigV4 middleware's own cache of answers (by access key id; any pattern clears it whole).
 * When the invalidation subscriber reconnects after an outage, the events published meanwhile are lost:
 * both caches then forget their in-process answers (Valkey's entries cannot be judged from one replica).
 */
import type { CacheService } from '../../../../libs/cache-invalidation/cacheInvalidationService';
import { awsValidationAnswers } from '../middlewares/tokenBasedAwsAuth';
import { unifiedValidationCache } from './unifiedValidationCache';

interface InvalidationTarget {
  registerCacheService(service: CacheService): void;
  /** Absent on the standalone no-op service. */
  onSubscriberReconnected?(listener: () => void): void;
}

export function registerValidationCaches(target: InvalidationTarget): void {
  target.registerCacheService({
    name: 'UnifiedValidationCache',
    clearByCredentialId: (credentialId, authType) => unifiedValidationCache.clearByCredentialId(credentialId, authType),
    clearByPattern: (pattern) => unifiedValidationCache.clearByPattern(pattern),
  });
  target.registerCacheService({
    name: 'AwsSigV4ValidationAnswers',
    clearByCredentialId: async (credentialId, authType) => authType === 'aws_credential' && awsValidationAnswers.forget(credentialId),
    clearByPattern: async () => awsValidationAnswers.forgetAll(),
  });
  target.onSubscriberReconnected?.(() => {
    unifiedValidationCache.forgetLocal();
    awsValidationAnswers.forgetAll();
  });
}

/**
 * Registers the caches, then connects. Registering needs no connection, so a Valkey that cannot be
 * reached at start (initialize rejects) still leaves every later event reaching both caches.
 */
export async function startCacheInvalidation(service: InvalidationTarget & { initialize(): Promise<void> }): Promise<void> {
  registerValidationCaches(service);
  await service.initialize();
}
