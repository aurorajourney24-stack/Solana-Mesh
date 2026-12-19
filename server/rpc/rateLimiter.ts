/**
 * Sliding-window per-key / per-provider RPS limiter.
 */
export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();

  tryAcquire(key: string, limitPerSec: number, nowMs = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterSec: number;
  } {
    const limit = Math.max(1, Math.floor(limitPerSec));
    const windowStart = nowMs - 1000;
    const list = (this.buckets.get(key) || []).filter((ts) => ts > windowStart);

    if (list.length >= limit) {
      this.buckets.set(key, list);
      const oldest = list[0] ?? nowMs;
      const retryAfterMs = Math.max(50, oldest + 1000 - nowMs);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Number((retryAfterMs / 1000).toFixed(2)),
      };
    }

    list.push(nowMs);
    this.buckets.set(key, list);
    return {
      allowed: true,
      remaining: Math.max(0, limit - list.length),
      retryAfterSec: 0,
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
