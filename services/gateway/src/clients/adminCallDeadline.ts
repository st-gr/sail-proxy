/**
 * The longest one admin call can take (all its attempts and the back-offs between them together). A
 * module of its own, without side effects, so the validation caches can derive their invalidation repeat
 * from it (services/invalidationRepeat.ts) without loading the admin client, which takes its back-off
 * numbers from here (adminServiceClient.ts, makeRequest and calculateRetryDelay).
 */

/** The back-off before the first retry; it doubles with every further retry. */
export const RETRY_BACKOFF_FIRST_MS = 1_000;
/** No back-off is longer than this, before its jitter. */
export const RETRY_BACKOFF_CAP_MS = 10_000;
/** Each back-off is longer by a random part below this. */
export const RETRY_JITTER_MS = 1_000;

/**
 * One call's upper bound: every attempt may take the whole request timeout, and each retry waits its
 * back-off with the largest jitter first. 30 seconds with the defaults (5 seconds, 3 retries).
 */
export function adminCallDeadlineMs(requestTimeoutMs: number, maxRetryAttempts: number): number {
  let total = (maxRetryAttempts + 1) * requestTimeoutMs;
  for (let retry = 1; retry <= maxRetryAttempts; retry++) {
    total += Math.min(RETRY_BACKOFF_FIRST_MS * Math.pow(2, retry - 1), RETRY_BACKOFF_CAP_MS) + RETRY_JITTER_MS;
  }
  return total;
}
