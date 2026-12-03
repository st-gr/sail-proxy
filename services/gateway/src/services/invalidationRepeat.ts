/**
 * Each invalidation a validation cache processes is repeated once, after the longest a validation that
 * was already in flight can take: another replica may write its pre-change answer back into Valkey
 * after the clear (its own generation rule only guards its own memory), and a third replica may copy it
 * from there. The repeat clears the same scope (a credential, a pattern, or everything) again.
 * Timers are unref'd, so they never keep the process alive; events for the same scope coalesce into one
 * repeat (re-armed by the latest); past MAX_PENDING_REPEATS distinct scopes the pending repeats become one
 * repeat of everything, which keeps its first deadline (a steady stream of events cannot postpone it) and
 * runs once more for the events that came after it was armed; cancelAll() drops them at shutdown.
 */
import { adminCallDeadlineMs } from '../clients/adminCallDeadline';
import { getCachedUnifiedAuthConfig } from '../config/unifiedAuthConfig';

/** The margin past the longest an in-flight validation can take. */
const REPEAT_MARGIN_MS = 2_000;
/** At most this many scopes wait for their repeat; beyond, one repeat of everything takes their place. */
export const MAX_PENDING_REPEATS = 1000;

/**
 * The delay of a repeat: a validation makes up to two admin calls in a row (a validation token, then the
 * validation), each within one call's upper bound (every attempt of UNIFIED_AUTH_MAX_RETRY_ATTEMPTS + 1
 * for the whole UNIFIED_AUTH_REQUEST_TIMEOUT_MS, and the back-offs between them), plus a margin.
 * 62 seconds by default.
 */
export function invalidationRepeatDelayMs(
  adminCalls: { requestTimeoutMs: number; maxRetryAttempts: number } = getCachedUnifiedAuthConfig(),
): number {
  return 2 * adminCallDeadlineMs(adminCalls.requestTimeoutMs, adminCalls.maxRetryAttempts) + REPEAT_MARGIN_MS;
}

type Repeat = () => Promise<unknown>;

export class RepeatScheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private all: { timer: NodeJS.Timeout; eventsSinceArmed: boolean } | null = null;

  /** The delay, or a function that gives it (read when a repeat is armed). */
  constructor(private readonly delayMs: number | (() => number)) {}

  /** Runs `repeat` once, delayMs from now; `repeatAll` stands in for every pending repeat once too many are pending. */
  schedule(scope: string, repeat: Repeat, repeatAll: Repeat): void {
    if (this.all) {
      this.all.eventsSinceArmed = true;
      return;
    }
    const pending = this.timers.get(scope);
    if (pending) clearTimeout(pending);
    else if (this.timers.size >= MAX_PENDING_REPEATS) {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
      this.armAll(repeatAll);
      return;
    }
    this.timers.set(scope, this.arm(() => { this.timers.delete(scope); return repeat(); }));
  }

  pending(): number {
    return this.timers.size + (this.all ? 1 : 0);
  }

  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (this.all) clearTimeout(this.all.timer);
    this.all = null;
  }

  private armAll(repeatAll: Repeat): void {
    this.all = {
      eventsSinceArmed: false,
      timer: this.arm(() => {
        const again = this.all?.eventsSinceArmed;
        this.all = null;
        if (again) this.armAll(repeatAll);
        return repeatAll();
      }),
    };
  }

  private arm(run: Repeat): NodeJS.Timeout {
    const delay = typeof this.delayMs === 'function' ? this.delayMs() : this.delayMs;
    const timer = setTimeout(() => { run().catch(() => undefined); }, delay);
    timer.unref();
    return timer;
  }
}
