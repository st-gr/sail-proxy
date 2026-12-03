/**
 * The AWS SigV4 middleware's own cache of validation answers (tokenBasedAwsAuth.ts), keyed by the access
 * key id and the request's signature hash. It follows the rules of the unified validation cache:
 * - an invalidation from the admin reaches it (validationCacheRegistration.ts): `forget` drops every
 *   answer of an access key id, `forgetAll` every answer; each is repeated once after an in-flight
 *   validation can have ended (invalidationRepeat.ts);
 * - an answer of a validation that started before an invalidation was processed is not kept (the
 *   generation a validation takes with `currentGeneration` before it asks the admin);
 * - an answer is kept at most until its credential expires (`metadata.expiresAt`, read by
 *   utils/credentialExpiry.ts), and not at all once that has passed; only this process writes here, so the
 *   lifetime set on writing also ends every read at the expiry.
 * The index of each access key id's entries drops an entry's key when the entry runs out (on a read, and
 * every minute).
 */
import { ValidationCache, ValidationResponse } from '../../../../libs/aws-token-validation/validation-token';
import { invalidationRepeatDelayMs, RepeatScheduler } from '../services/invalidationRepeat';
import { readCredentialExpiry } from '../utils/credentialExpiry';

/** How often the index is pruned of keys whose entries ran out. */
const PRUNE_INTERVAL_MS = 60_000;

export class AwsValidationAnswers {
  private readonly cache = new ValidationCache();
  /** The cache keys of each access key id, so an invalidation by credential finds every signature's entry. */
  private readonly keysByAccessKey = new Map<string, Set<string>>();
  /** The access key id of each cache key, so a key that ran out leaves the index. */
  private readonly accessKeyOf = new Map<string, string>();
  private generation = 0;
  private readonly repeats: RepeatScheduler;
  private readonly pruneTimer: NodeJS.Timeout;

  constructor(private readonly ttlMs = 300_000, repeatDelayMs?: number) {
    // Read when the first repeat is scheduled, not when the module loads.
    this.repeats = new RepeatScheduler(repeatDelayMs ?? (() => invalidationRepeatDelayMs()));
    this.pruneTimer = setInterval(() => this.prune(), PRUNE_INTERVAL_MS);
    this.pruneTimer.unref();
  }

  /** The invalidation count a validation takes before it asks the admin. */
  currentGeneration(): number {
    return this.generation;
  }

  get(cacheKey: string): ValidationResponse | null {
    const answer = this.cache.get(cacheKey);
    if (answer === null) this.unindex(cacheKey);
    return answer;
  }

  /** Keeps a valid answer, unless an invalidation was processed since `generation` or its credential has expired. */
  set(accessKeyId: string, cacheKey: string, result: ValidationResponse, generation: number, expiresAt?: string | null): void {
    if (generation !== this.generation) return;
    const now = Date.now();
    let ttl = this.ttlMs;
    const expiry = readCredentialExpiry(expiresAt);
    if (expiry !== null) {
      if (expiry <= now) return;
      ttl = Math.min(ttl, expiry - now);
    }
    this.cache.set(cacheKey, result, ttl);
    const keys = this.keysByAccessKey.get(accessKeyId) ?? new Set<string>();
    keys.add(cacheKey);
    this.keysByAccessKey.set(accessKeyId, keys);
    this.accessKeyOf.set(cacheKey, accessKeyId);
  }

  /** Drops every answer of this access key id, now and once more after the repeat delay; true when there was one. */
  forget(accessKeyId: string): boolean {
    const dropped = this.forgetNow(accessKeyId);
    this.repeats.schedule(`credential:${accessKeyId}`, async () => this.forgetNow(accessKeyId), async () => this.forgetAllNow());
    return dropped;
  }

  /** Drops every answer, now and once more after the repeat delay; the number dropped now. */
  forgetAll(): number {
    const dropped = this.forgetAllNow();
    this.repeats.schedule('all', async () => this.forgetAllNow(), async () => this.forgetAllNow());
    return dropped;
  }

  /** Drops the index keys of answers that ran out. */
  prune(): void {
    for (const [accessKeyId, keys] of this.keysByAccessKey) {
      for (const key of keys) {
        if (this.cache.get(key) === null) {
          keys.delete(key);
          this.accessKeyOf.delete(key);
        }
      }
      if (keys.size === 0) this.keysByAccessKey.delete(accessKeyId);
    }
  }

  stats(): ReturnType<ValidationCache['getStats']> {
    return this.cache.getStats();
  }

  destroy(): void {
    clearInterval(this.pruneTimer);
    this.repeats.cancelAll();
    this.cache.destroy();
  }

  private forgetNow(accessKeyId: string): boolean {
    this.generation++;
    const keys = this.keysByAccessKey.get(accessKeyId);
    this.keysByAccessKey.delete(accessKeyId);
    let dropped = false;
    for (const key of keys ?? []) {
      this.accessKeyOf.delete(key);
      dropped = this.cache.delete(key) || dropped;
    }
    return dropped;
  }

  private forgetAllNow(): number {
    this.generation++;
    const size = this.cache.size();
    this.cache.clear();
    this.keysByAccessKey.clear();
    this.accessKeyOf.clear();
    return size;
  }

  private unindex(cacheKey: string): void {
    const accessKeyId = this.accessKeyOf.get(cacheKey);
    if (accessKeyId === undefined) return;
    this.accessKeyOf.delete(cacheKey);
    const keys = this.keysByAccessKey.get(accessKeyId);
    keys?.delete(cacheKey);
    if (keys && keys.size === 0) this.keysByAccessKey.delete(accessKeyId);
  }
}
