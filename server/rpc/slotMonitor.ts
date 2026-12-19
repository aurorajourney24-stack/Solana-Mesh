import type { ProviderHealthStatus } from '../../shared/types';

export interface ProviderMetricState {
  currentSlot: number | null;
  lastLatencyMs: number | null;
  lastProbedAtMs: number | null;
  latenciesMs: number[];
  totalCalls: number;
  errorCount: number;
  http429Count: number;
  version: string | null;
  healthRpcResult: string | null;
  lastError: string | null;
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

export function computeConsensusSlots(slots: number[]): {
  tipSlot: number;
  medianSlot: number;
} {
  const valid = slots.filter((s) => Number.isFinite(s) && s > 0).sort((a, b) => a - b);
  if (!valid.length) return { tipSlot: 0, medianSlot: 0 };
  const mid = Math.floor(valid.length / 2);
  const medianSlot =
    valid.length % 2 === 1 ? valid[mid] : Math.round((valid[mid - 1] + valid[mid]) / 2);
  // Exclude outliers > 50 slots ahead of median
  const nonOutliers = valid.filter((s) => s <= medianSlot + 50);
  const tipSlot = nonOutliers.length ? nonOutliers[nonOutliers.length - 1] : medianSlot;
  return { tipSlot, medianSlot };
}

export class SlotMonitorStore {
  private states = new Map<string, ProviderMetricState>();

  private ensure(id: string): ProviderMetricState {
    let s = this.states.get(id);
    if (!s) {
      s = {
        currentSlot: null,
        lastLatencyMs: null,
        lastProbedAtMs: null,
        latenciesMs: [],
        totalCalls: 0,
        errorCount: 0,
        http429Count: 0,
        version: null,
        healthRpcResult: null,
        lastError: null,
      };
      this.states.set(id, s);
    }
    return s;
  }

  recordCall(
    providerId: string,
    latencyMs: number,
    ok: boolean,
    opts?: { statusCode?: number; error?: string; slot?: number | null }
  ): void {
    const s = this.ensure(providerId);
    s.totalCalls += 1;
    s.lastLatencyMs = Math.round(latencyMs);
    if (ok) {
      s.latenciesMs.push(Math.round(latencyMs));
      if (s.latenciesMs.length > 200) s.latenciesMs.shift();
      s.lastError = null;
    } else {
      s.errorCount += 1;
      if (opts?.statusCode === 429) s.http429Count += 1;
      if (opts?.error) s.lastError = opts.error;
    }
    if (typeof opts?.slot === 'number' && opts.slot > 0) {
      s.currentSlot = Math.max(s.currentSlot || 0, opts.slot);
      s.lastProbedAtMs = Date.now();
    }
  }

  recordProbeInfo(
    providerId: string,
    info: { slot?: number | null; version?: string | null; health?: string | null; latencyMs?: number; error?: string | null }
  ): void {
    const s = this.ensure(providerId);
    s.lastProbedAtMs = Date.now();
    if (typeof info.slot === 'number' && info.slot > 0) s.currentSlot = info.slot;
    if (info.version !== undefined) s.version = info.version;
    if (info.health !== undefined) s.healthRpcResult = info.health;
    if (typeof info.latencyMs === 'number') {
      s.lastLatencyMs = Math.round(info.latencyMs);
      s.latenciesMs.push(Math.round(info.latencyMs));
      if (s.latenciesMs.length > 200) s.latenciesMs.shift();
    }
    if (info.error !== undefined) s.lastError = info.error;
  }

  getState(providerId: string): ProviderMetricState {
    return this.ensure(providerId);
  }

  delete(providerId: string): void {
    this.states.delete(providerId);
  }

  getConsensus(enabledIds: string[]): { tipSlot: number; medianSlot: number } {
    const slots: number[] = [];
    for (const id of enabledIds) {
      const s = this.states.get(id);
      if (s?.currentSlot && s.currentSlot > 0) slots.push(s.currentSlot);
    }
    return computeConsensusSlots(slots);
  }

  deriveHealthStatus(
    providerId: string,
    enabled: boolean,
    circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN',
    quotaUtilPct: number,
    hardBudgetCutoffPct: number,
    tipSlot: number,
    maxSlotDrift: number
  ): { status: ProviderHealthStatus; drift: number | null } {
    const s = this.ensure(providerId);
    const drift =
      s.currentSlot !== null && tipSlot > 0 ? Math.max(0, tipSlot - s.currentSlot) : null;

    if (!enabled) return { status: 'UNCONFIGURED', drift };
    if (circuitState === 'OPEN') return { status: 'CIRCUIT_OPEN', drift };
    if (quotaUtilPct >= hardBudgetCutoffPct) return { status: 'BUDGET_EXHAUSTED', drift };
    if (s.currentSlot === null && s.lastError) return { status: 'DEGRADED', drift };
    if (drift !== null && drift > maxSlotDrift) return { status: 'LAGGING', drift };
    if (s.totalCalls >= 5 && s.errorCount / s.totalCalls > 0.35) {
      return { status: 'DEGRADED', drift };
    }
    return { status: 'HEALTHY', drift };
  }
}
