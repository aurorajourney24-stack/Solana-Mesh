import type { CircuitState } from '../../shared/types';

const COOLDOWN_LADDER_MS = [5_000, 15_000, 45_000, 120_000];
const FAILURE_THRESHOLD = 5;

export interface BreakerSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openCount: number;
  nextProbeAtMs: number | null;
  lastError: string | null;
}

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openCount = 0;
  private nextProbeAtMs: number | null = null;
  private lastError: string | null = null;

  canExecute(nowMs = Date.now()): boolean {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (this.nextProbeAtMs !== null && nowMs >= this.nextProbeAtMs) {
        this.state = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    // HALF_OPEN allows a probe
    return true;
  }

  recordSuccess(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openCount = 0;
    this.nextProbeAtMs = null;
    this.lastError = null;
  }

  recordFailure(errorMessage: string, nowMs = Date.now()): void {
    this.lastError = errorMessage;
    this.consecutiveFailures += 1;

    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= FAILURE_THRESHOLD) {
      this.state = 'OPEN';
      const idx = Math.min(this.openCount, COOLDOWN_LADDER_MS.length - 1);
      const cooldown = COOLDOWN_LADDER_MS[idx];
      this.openCount += 1;
      this.nextProbeAtMs = nowMs + cooldown;
    }
  }

  reset(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openCount = 0;
    this.nextProbeAtMs = null;
    this.lastError = null;
  }

  getSnapshot(): BreakerSnapshot {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openCount: this.openCount,
      nextProbeAtMs: this.nextProbeAtMs,
      lastError: this.lastError,
    };
  }
}
