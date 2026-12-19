import crypto from 'node:crypto';
import { findCatalogEntry } from '../../shared/providerCatalog';
import type {
  LatencyHistoryPoint,
  RouterConfig,
  RoutingPolicy,
  RpcProviderConfig,
  RpcProviderTelemetry,
  WaterfallEvent,
} from '../../shared/types';
import { sanitizeErrorMessage } from '../security/crypto';
import { MethodAwareRpcCache } from './cache';
import { CircuitBreaker } from './circuitBreaker';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { percentile, SlotMonitorStore } from './slotMonitor';
import type {
  JsonRpcResponse,
  RouteCallOptions,
  RouteCallResult,
  RuntimeProviderEntry,
} from './types';

const METHODS_SUPPORTING_MIN_CONTEXT_SLOT = new Set([
  'getAccountInfo',
  'getMultipleAccounts',
  'getTokenSupply',
  'getTokenLargestAccounts',
  'getTokenAccountsByOwner',
  'getProgramAccounts',
  'getSignaturesForAddress',
]);

export function computeMethodWeight(provider: RpcProviderConfig, method: string): number {
  if (provider.methodWeightOverrides && provider.methodWeightOverrides[method] !== undefined) {
    return provider.methodWeightOverrides[method];
  }
  const cat = findCatalogEntry(provider.catalogId);
  return cat.methodWeights[method] ?? 1;
}

export function isMethodAllowedByProvider(provider: RpcProviderConfig, method: string): boolean {
  if (provider.blockedMethods?.includes(method)) return false;
  if (provider.allowedMethods?.length > 0 && !provider.allowedMethods.includes(method)) {
    return false;
  }
  if (method === 'getProgramAccounts' && !provider.supportsGetProgramAccounts) return false;
  return true;
}

export function injectMinContextSlot(
  method: string,
  params: unknown[],
  minContextSlot?: number
): unknown[] {
  if (!minContextSlot || !METHODS_SUPPORTING_MIN_CONTEXT_SLOT.has(method)) {
    return params;
  }
  const cloned = [...params];
  if (cloned.length === 0) return cloned;
  const last = cloned[cloned.length - 1];
  if (last && typeof last === 'object' && !Array.isArray(last)) {
    cloned[cloned.length - 1] = { ...(last as Record<string, unknown>), minContextSlot };
  } else if (
    method === 'getAccountInfo' ||
    method === 'getMultipleAccounts' ||
    method === 'getTokenSupply' ||
    method === 'getTokenLargestAccounts' ||
    method === 'getSignaturesForAddress'
  ) {
    cloned.push({ commitment: 'confirmed', minContextSlot });
  }
  return cloned;
}

export class MultiRpcRouter {
  private providers = new Map<string, RuntimeProviderEntry>();
  private breakers = new Map<string, CircuitBreaker>();
  private rateLimiter = new SlidingWindowRateLimiter();
  private monitor = new SlotMonitorStore();
  private cache = new MethodAwareRpcCache(5000);
  private waterfall: WaterfallEvent[] = [];
  private latencyHistory: LatencyHistoryPoint[] = [];
  private callTimestamps: number[] = [];
  private recentErrors: Array<{ ts: number; isError: boolean }> = [];
  private pollTimer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private config: RouterConfig;
  private onWaterfall?: (ev: WaterfallEvent) => void;
  private onUsagePersisted?: (providerId: string, unitsDelta: number, bytesDelta: number) => void;
  private intervalCacheHits = 0;
  private intervalUpstreamCalls = 0;

  constructor(
    initialConfig: RouterConfig,
    callbacks?: {
      onWaterfall?: (ev: WaterfallEvent) => void;
      onUsagePersisted?: (providerId: string, unitsDelta: number, bytesDelta: number) => void;
    }
  ) {
    this.config = { ...initialConfig };
    this.onWaterfall = callbacks?.onWaterfall;
    this.onUsagePersisted = callbacks?.onUsagePersisted;
  }

  getConfig(): RouterConfig {
    return { ...this.config };
  }

  updateConfig(next: Partial<RouterConfig>): RouterConfig {
    const prevInterval = this.config.slotPollIntervalMs;
    this.config = { ...this.config, ...next };
    if (this.pollTimer && next.slotPollIntervalMs && next.slotPollIntervalMs !== prevInterval) {
      this.stopPolling();
      this.startPolling();
    }
    return { ...this.config };
  }

  setProvider(entry: RuntimeProviderEntry): void {
    this.providers.set(entry.config.id, entry);
    if (!this.breakers.has(entry.config.id)) {
      this.breakers.set(entry.config.id, new CircuitBreaker());
    }
  }

  removeProvider(id: string): void {
    this.providers.delete(id);
    this.breakers.delete(id);
    this.monitor.delete(id);
  }

  getProviderEntry(id: string): RuntimeProviderEntry | undefined {
    return this.providers.get(id);
  }

  listProviderEntries(): RuntimeProviderEntry[] {
    return Array.from(this.providers.values());
  }

  resetBreaker(id: string): boolean {
    const br = this.breakers.get(id);
    if (!br) return false;
    br.reset();
    return true;
  }

  getCacheStats() {
    return this.cache.getStats();
  }

  getConsensus(): { tipSlot: number; medianSlot: number } {
    const enabledIds = Array.from(this.providers.values())
      .filter((p) => p.config.enabled)
      .map((p) => p.config.id);
    return this.monitor.getConsensus(enabledIds);
  }

  getTelemetry(): RpcProviderTelemetry[] {
    const { tipSlot } = this.getConsensus();
    return Array.from(this.providers.values()).map((entry) => {
      const cfg = entry.config;
      const st = this.monitor.getState(cfg.id);
      const br = this.breakers.get(cfg.id)?.getSnapshot() || {
        state: 'CLOSED' as const,
        consecutiveFailures: 0,
        openCount: 0,
        nextProbeAtMs: null,
        lastError: null,
      };
      const quotaUtilPct =
        cfg.monthlyBudgetUnits > 0
          ? Number(((cfg.usedUnitsMonth / cfg.monthlyBudgetUnits) * 100).toFixed(2))
          : 0;
      const { status, drift } = this.monitor.deriveHealthStatus(
        cfg.id,
        cfg.enabled,
        br.state,
        quotaUtilPct,
        cfg.hardBudgetCutoffPct,
        tipSlot,
        this.config.maxSlotDrift
      );
      const spendUnitsUsd =
        (cfg.usedUnitsMonth / 1_000_000) * cfg.estimatedCostPerMillionUnitsUsd;
      const spendBwUsd =
        (cfg.usedBytesMonth / (1024 * 1024 * 1024)) * (cfg.bandwidthUsdPerGb || 0);
      const estimatedSpendUsdMonth = cfg.isPublicDiagnosticOnly
        ? 0
        : Number((spendUnitsUsd + spendBwUsd).toFixed(4));

      return {
        id: cfg.id,
        label: cfg.label,
        catalogId: cfg.catalogId,
        region: cfg.region,
        role: cfg.role,
        healthStatus: status,
        circuitState: br.state,
        currentSlot: st.currentSlot,
        slotDrift: drift,
        p50Ms: percentile(st.latenciesMs, 50),
        p95Ms: percentile(st.latenciesMs, 95),
        p99Ms: percentile(st.latenciesMs, 99),
        lastLatencyMs: st.lastLatencyMs,
        successRatePct:
          st.totalCalls > 0
            ? Number((((st.totalCalls - st.errorCount) / st.totalCalls) * 100).toFixed(1))
            : 100,
        totalCalls: st.totalCalls,
        errorCount: st.errorCount,
        http429Count: st.http429Count,
        consecutiveFailures: br.consecutiveFailures,
        nextProbeAtMs: br.nextProbeAtMs,
        lastProbedAtMs: st.lastProbedAtMs,
        lastError: br.lastError || st.lastError,
        version: st.version,
        healthRpcResult: st.healthRpcResult,
        usedUnitsMonth: Math.round(cfg.usedUnitsMonth),
        monthlyBudgetUnits: cfg.monthlyBudgetUnits,
        quotaUtilizationPct: quotaUtilPct,
        estimatedSpendUsdMonth,
        isPublicDiagnosticOnly: cfg.isPublicDiagnosticOnly,
        maskedUrl: cfg.maskedUrl,
        enabled: cfg.enabled,
        billingModel: cfg.billingModel,
        priorityWeight: cfg.priorityWeight,
        hardBudgetCutoffPct: cfg.hardBudgetCutoffPct,
      };
    });
  }

  getWaterfall(limit = 60): WaterfallEvent[] {
    return this.waterfall.slice(0, limit);
  }

  getLatencyHistory(limit = 40): LatencyHistoryPoint[] {
    return this.latencyHistory.slice(-limit);
  }

  getTrafficStats(): { requestsPerMinute: number; activeErrorRatePct: number } {
    const now = Date.now();
    const cutoff = now - 60_000;
    this.callTimestamps = this.callTimestamps.filter((t) => t > cutoff);
    this.recentErrors = this.recentErrors.filter((e) => e.ts > cutoff);
    const errCount = this.recentErrors.filter((e) => e.isError).length;
    return {
      requestsPerMinute: this.callTimestamps.length,
      activeErrorRatePct:
        this.recentErrors.length > 0
          ? Number(((errCount / this.recentErrors.length) * 100).toFixed(1))
          : 0,
    };
  }

  private pushWaterfall(ev: WaterfallEvent): void {
    this.waterfall.unshift(ev);
    if (this.waterfall.length > 120) this.waterfall.length = 120;
    this.callTimestamps.push(ev.timestampMs);
    this.recentErrors.push({ ts: ev.timestampMs, isError: ev.statusCode >= 400 });
    this.onWaterfall?.(ev);
  }

  startPolling(): void {
    if (this.pollTimer) return;
    // Kick off an immediate probe on boot (non-blocking)
    void this.pollAllSlots();
    this.pollTimer = setInterval(() => {
      void this.pollAllSlots();
    }, Math.max(2000, this.config.slotPollIntervalMs));
  }

  stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async pollAllSlots(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const enabled = Array.from(this.providers.values()).filter((p) => p.config.enabled);
      await Promise.allSettled(
        enabled.map(async (p) => {
          const br = this.breakers.get(p.config.id);
          if (br && !br.canExecute()) return;
          const start = Date.now();
          try {
            const resp = await this.rawFetchJsonRpc<number>(
              p.rawUrl,
              p.headers,
              'getSlot',
              [{ commitment: 'confirmed' }],
              Math.min(this.config.requestTimeoutMs, 5000)
            );
            const latencyMs = Date.now() - start;
            if (resp.error) {
              throw new Error(`RPC ${resp.error.code}: ${resp.error.message}`);
            }
            const slot = typeof resp.result === 'number' ? resp.result : null;
            this.monitor.recordProbeInfo(p.config.id, { slot, latencyMs, error: null });
            br?.recordSuccess();
            const units = computeMethodWeight(p.config, 'getSlot');
            if (!p.config.isPublicDiagnosticOnly) {
              p.config.usedUnitsMonth += units;
              p.config.usedBytesMonth += 320;
              this.onUsagePersisted?.(p.config.id, units, 320);
            }
          } catch (err) {
            const latencyMs = Date.now() - start;
            const msg = sanitizeErrorMessage(err);
            const is429 = msg.includes('429');
            this.monitor.recordCall(p.config.id, latencyMs, false, {
              statusCode: is429 ? 429 : 502,
              error: msg,
            });
            br?.recordFailure(msg);
          }
        })
      );

      // Record latency history point using real measured latencies
      const { tipSlot } = this.getConsensus();
      const byProvider: Record<string, number> = {};
      for (const p of enabled) {
        const st = this.monitor.getState(p.config.id);
        if (st.lastLatencyMs !== null) {
          byProvider[p.config.id] = st.lastLatencyMs;
        }
      }
      const d = new Date();
      this.latencyHistory.push({
        ts: Date.now(),
        label: d.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', second: '2-digit' }),
        byProvider,
        cacheHits: this.intervalCacheHits,
        upstreamCalls: this.intervalUpstreamCalls,
        tipSlot,
      });
      if (this.latencyHistory.length > 48) {
        this.latencyHistory.shift();
      }
      this.intervalCacheHits = 0;
      this.intervalUpstreamCalls = 0;
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Executes a real live probe (getVersion, getSlot, getHealth) against a single provider.
   */
  async probeProvider(providerId: string): Promise<{
    ok: boolean;
    slot: number | null;
    version: string | null;
    health: string | null;
    latencyMs: number;
    error: string | null;
  }> {
    const entry = this.providers.get(providerId);
    if (!entry) {
      return { ok: false, slot: null, version: null, health: null, latencyMs: 0, error: 'Provider not found' };
    }
    const start = Date.now();
    try {
      const [slotRes, verRes, healthRes] = await Promise.allSettled([
        this.rawFetchJsonRpc<number>(entry.rawUrl, entry.headers, 'getSlot', [{ commitment: 'confirmed' }], 6000),
        this.rawFetchJsonRpc<{ 'solana-core'?: string }>(entry.rawUrl, entry.headers, 'getVersion', [], 6000),
        this.rawFetchJsonRpc<string>(entry.rawUrl, entry.headers, 'getHealth', [], 6000),
      ]);
      const latencyMs = Date.now() - start;
      const slot =
        slotRes.status === 'fulfilled' && typeof slotRes.value.result === 'number'
          ? slotRes.value.result
          : null;
      const version =
        verRes.status === 'fulfilled' && verRes.value.result?.['solana-core']
          ? verRes.value.result['solana-core']
          : null;
      const health =
        healthRes.status === 'fulfilled'
          ? healthRes.value.error
            ? healthRes.value.error.message
            : String(healthRes.value.result || 'ok')
          : 'error';

      const ok = slot !== null || version !== null;
      const errMsg = ok
        ? null
        : slotRes.status === 'rejected'
          ? sanitizeErrorMessage(slotRes.reason)
          : 'No valid JSON-RPC response';

      this.monitor.recordProbeInfo(providerId, {
        slot,
        version,
        health,
        latencyMs,
        error: errMsg,
      });
      if (ok) {
        this.breakers.get(providerId)?.recordSuccess();
      } else if (errMsg) {
        this.breakers.get(providerId)?.recordFailure(errMsg);
      }

      this.pushWaterfall({
        id: `wf_${crypto.randomUUID().slice(0, 8)}`,
        timestampMs: Date.now(),
        source: 'PROBE',
        method: 'probe(slot+ver+health)',
        providerId: entry.config.id,
        providerLabel: entry.config.label,
        slot,
        latencyMs,
        cacheStatus: 'BYPASS',
        unitsCost: computeMethodWeight(entry.config, 'getSlot') * 3,
        estimatedUsdSaved: 0,
        statusCode: ok ? 200 : 502,
        error: errMsg || undefined,
      });

      return { ok, slot, version, health, latencyMs, error: errMsg };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = sanitizeErrorMessage(err);
      this.monitor.recordProbeInfo(providerId, { latencyMs, error: msg });
      this.breakers.get(providerId)?.recordFailure(msg);
      return { ok: false, slot: null, version: null, health: null, latencyMs, error: msg };
    }
  }

  /**
   * Direct connectivity probe for an unsaved URL entered in the UI.
   */
  async probeRawUrl(rawUrl: string, headers: Record<string, string> = {}): Promise<{
    ok: boolean;
    slot: number | null;
    version: string | null;
    health: string | null;
    latencyMs: number;
    error: string | null;
  }> {
    const start = Date.now();
    try {
      const [slotRes, verRes, healthRes] = await Promise.allSettled([
        this.rawFetchJsonRpc<number>(rawUrl, headers, 'getSlot', [{ commitment: 'confirmed' }], 6000),
        this.rawFetchJsonRpc<{ 'solana-core'?: string }>(rawUrl, headers, 'getVersion', [], 6000),
        this.rawFetchJsonRpc<string>(rawUrl, headers, 'getHealth', [], 6000),
      ]);
      const latencyMs = Date.now() - start;
      const slot =
        slotRes.status === 'fulfilled' && typeof slotRes.value.result === 'number'
          ? slotRes.value.result
          : null;
      const version =
        verRes.status === 'fulfilled' && verRes.value.result?.['solana-core']
          ? verRes.value.result['solana-core']
          : null;
      const health =
        healthRes.status === 'fulfilled'
          ? healthRes.value.error
            ? healthRes.value.error.message
            : String(healthRes.value.result || 'ok')
          : 'error';
      const ok = slot !== null || version !== null;
      const error = ok
        ? null
        : slotRes.status === 'rejected'
          ? sanitizeErrorMessage(slotRes.reason)
          : 'Endpoint did not return valid Solana JSON-RPC response.';
      return { ok, slot, version, health, latencyMs, error };
    } catch (err) {
      return {
        ok: false,
        slot: null,
        version: null,
        health: null,
        latencyMs: Date.now() - start,
        error: sanitizeErrorMessage(err),
      };
    }
  }

  private rankCandidates(
    pool: RuntimeProviderEntry[],
    method: string,
    policy: RoutingPolicy,
    allowLaggingForFinalized: boolean
  ): RuntimeProviderEntry[] {
    const { tipSlot } = this.getConsensus();
    const eligible = pool.filter((entry) => {
      const c = entry.config;
      if (!c.enabled) return false;
      if (!isMethodAllowedByProvider(c, method)) return false;
      const br = this.breakers.get(c.id);
      if (br && !br.canExecute()) return false;
      const utilPct =
        c.monthlyBudgetUnits > 0 ? (c.usedUnitsMonth / c.monthlyBudgetUnits) * 100 : 0;
      if (!c.isPublicDiagnosticOnly && utilPct >= c.hardBudgetCutoffPct) return false;
      const st = this.monitor.getState(c.id);
      if (
        !allowLaggingForFinalized &&
        st.currentSlot !== null &&
        tipSlot > 0 &&
        tipSlot - st.currentSlot > this.config.maxSlotDrift &&
        pool.length > 1
      ) {
        return false;
      }
      return true;
    });

    // Fallback to all enabled providers if strict filtering eliminated everything
    const candidates = eligible.length > 0 ? eligible : pool.filter((e) => e.config.enabled);

    const maxP95 = Math.max(
      1,
      ...candidates.map((c) => percentile(this.monitor.getState(c.config.id).latenciesMs, 95) || 350)
    );
    const maxCost = Math.max(
      0.0001,
      ...candidates.map(
        (c) =>
          (computeMethodWeight(c.config, method) / 1_000_000) *
          (c.config.estimatedCostPerMillionUnitsUsd || 0.5)
      )
    );

    return [...candidates].sort((a, b) => {
      const aSt = this.monitor.getState(a.config.id);
      const bSt = this.monitor.getState(b.config.id);
      const aP95 = percentile(aSt.latenciesMs, 95) || 350;
      const bP95 = percentile(bSt.latenciesMs, 95) || 350;
      const aCost =
        (computeMethodWeight(a.config, method) / 1_000_000) *
        (a.config.estimatedCostPerMillionUnitsUsd || 0.5);
      const bCost =
        (computeMethodWeight(b.config, method) / 1_000_000) *
        (b.config.estimatedCostPerMillionUnitsUsd || 0.5);
      const aUtil =
        a.config.monthlyBudgetUnits > 0
          ? a.config.usedUnitsMonth / a.config.monthlyBudgetUnits
          : 0;
      const bUtil =
        b.config.monthlyBudgetUnits > 0
          ? b.config.usedUnitsMonth / b.config.monthlyBudgetUnits
          : 0;

      // Prefer commercial providers over PUBLIC_DIAGNOSTIC_ONLY when available
      if (a.config.isPublicDiagnosticOnly !== b.config.isPublicDiagnosticOnly) {
        return a.config.isPublicDiagnosticOnly ? 1 : -1;
      }

      if (policy === 'LOWEST_LATENCY') {
        return aP95 - bP95;
      }
      if (policy === 'CHEAPEST_PER_METHOD') {
        return aCost - bCost || aP95 - bP95;
      }
      if (policy === 'STRICT_PRIORITY' || policy === 'HEDGED_PARALLEL') {
        return b.config.priorityWeight - a.config.priorityWeight || aP95 - bP95;
      }
      // SMART_BALANCED: weighted score (lower is better)
      const scoreA = (aP95 / maxP95) * 0.45 + (aCost / maxCost) * 0.35 + aUtil * 0.2;
      const scoreB = (bP95 / maxP95) * 0.45 + (bCost / maxCost) * 0.35 + bUtil * 0.2;
      return scoreA - scoreB;
    });
  }

  async call<T = unknown>(
    method: string,
    params: unknown[] = [],
    options: RouteCallOptions = {}
  ): Promise<RouteCallResult<T>> {
    const pool = Array.from(this.providers.values());
    return this.executeAgainstPool<T>(pool, method, params, options, false);
  }

  /**
   * Executes a JSON-RPC call strictly against the supplied provider pool.
   * Used both for internal Option-A pool and isolated Option-B tenant BYOK pools.
   */
  async executeAgainstPool<T = unknown>(
    pool: RuntimeProviderEntry[],
    method: string,
    params: unknown[] = [],
    options: RouteCallOptions = {},
    isByokIsolated = false
  ): Promise<RouteCallResult<T>> {
    const policy = options.policy || this.config.policy;
    const commitment = options.commitment || 'confirmed';
    const effectiveParams = injectMinContextSlot(method, params, options.minContextSlot);
    const candidates = options.providerOverrideId
      ? pool.filter((p) => p.config.id === options.providerOverrideId)
      : this.rankCandidates(
          pool,
          method,
          policy,
          Boolean(options.allowLaggingForFinalized)
        );

    if (!candidates.length) {
      throw new Error('No healthy RPC provider is available for this request.');
    }

    const primary = candidates[0];
    const primaryWeight = computeMethodWeight(primary.config, method);
    const primaryCostPerM = primary.config.isPublicDiagnosticOnly
      ? 0
      : primary.config.estimatedCostPerMillionUnitsUsd;

    // Cache lookup (prefix key when BYOK-isolated to avoid cross-tenant sharing of private calls)
    const cacheMethodKey = isByokIsolated ? `byok:${primary.config.id}:${method}` : method;
    if (!isByokIsolated) {
      const hit = this.cache.get(
        cacheMethodKey,
        effectiveParams,
        commitment,
        Boolean(options.bypassCache),
        primaryWeight,
        primaryCostPerM
      );
      if (hit.hit) {
        this.intervalCacheHits += 1;
        this.pushWaterfall({
          id: `wf_${crypto.randomUUID().slice(0, 8)}`,
          timestampMs: Date.now(),
          source: options.source || 'INTERNAL',
          method,
          providerId: 'mesh-cache',
          providerLabel: 'LRU Cache',
          slot: hit.slotServed,
          latencyMs: 0,
          cacheStatus: 'HIT',
          unitsCost: 0,
          estimatedUsdSaved: hit.usdSaved,
          statusCode: 200,
        });
        return {
          result: hit.value as T,
          providerId: 'mesh-cache',
          providerLabel: 'LRU Cache',
          slotServed: hit.slotServed,
          latencyMs: 0,
          cacheStatus: 'HIT',
          unitsCost: 0,
          estimatedUsdSaved: hit.usdSaved,
        };
      }
    }

    // Hedged parallel execution when selected and >=2 candidates exist
    if (policy === 'HEDGED_PARALLEL' && candidates.length >= 2) {
      try {
        const res = await this.executeHedged<T>(
          candidates[0],
          candidates[1],
          method,
          effectiveParams,
          options
        );
        if (!isByokIsolated) {
          this.cache.set(
            cacheMethodKey,
            effectiveParams,
            commitment,
            res.result,
            res.slotServed,
            primaryWeight
          );
        }
        return res;
      } catch {
        // Fall through to sequential retry across remaining candidates
      }
    }

    const maxAttempts = Math.min(candidates.length, Math.max(1, this.config.maxRetries + 1));
    let lastError: Error | null = null;

    for (let i = 0; i < maxAttempts; i++) {
      const candidate = candidates[i];
      const rl = this.rateLimiter.tryAcquire(
        `rpc:${candidate.config.id}`,
        candidate.config.rpsLimit
      );
      if (!rl.allowed) {
        lastError = new Error(`Local RPS limit reached for ${candidate.config.label}`);
        continue;
      }

      const start = Date.now();
      try {
        const resp = await this.rawFetchJsonRpc<T>(
          candidate.rawUrl,
          candidate.headers,
          method,
          effectiveParams,
          options.timeoutMs || this.config.requestTimeoutMs
        );
        const latencyMs = Date.now() - start;

        // Handle Solana MinimumContextSlotNotReached (-32016) by failing over to synced node
        if (resp.error) {
          if (resp.error.code === -32016 && i < maxAttempts - 1) {
            this.monitor.recordCall(candidate.config.id, latencyMs, false, {
              statusCode: 503,
              error: 'MinimumContextSlotNotReached (-32016)',
            });
            lastError = new Error('MinimumContextSlotNotReached (-32016)');
            continue;
          }
          throw new Error(`RPC error ${resp.error.code}: ${resp.error.message}`);
        }

        const slotServed = this.extractContextSlot(resp.result) || this.monitor.getState(candidate.config.id).currentSlot;
        this.monitor.recordCall(candidate.config.id, latencyMs, true, { slot: slotServed });
        this.breakers.get(candidate.config.id)?.recordSuccess();
        this.intervalUpstreamCalls += 1;

        const unitsCost = computeMethodWeight(candidate.config, method);
        const approxBytes = JSON.stringify(resp.result ?? {}).length + 250;
        if (!isByokIsolated && !candidate.config.isPublicDiagnosticOnly) {
          candidate.config.usedUnitsMonth += unitsCost;
          candidate.config.usedBytesMonth += approxBytes;
          this.onUsagePersisted?.(candidate.config.id, unitsCost, approxBytes);
        }

        if (!isByokIsolated && !options.bypassCache) {
          this.cache.set(
            cacheMethodKey,
            effectiveParams,
            commitment,
            resp.result,
            slotServed,
            primaryWeight
          );
        }

        this.pushWaterfall({
          id: `wf_${crypto.randomUUID().slice(0, 8)}`,
          timestampMs: Date.now(),
          source: options.source || (isByokIsolated ? 'BYOK' : 'INTERNAL'),
          method,
          providerId: candidate.config.id,
          providerLabel: candidate.config.label,
          slot: slotServed,
          latencyMs,
          cacheStatus: options.bypassCache ? 'BYPASS' : 'MISS',
          unitsCost,
          estimatedUsdSaved: 0,
          statusCode: 200,
        });

        return {
          result: resp.result as T,
          providerId: candidate.config.id,
          providerLabel: candidate.config.label,
          slotServed,
          latencyMs,
          cacheStatus: options.bypassCache ? 'BYPASS' : 'MISS',
          unitsCost,
          estimatedUsdSaved: 0,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const msg = sanitizeErrorMessage(err);
        const is429 = msg.includes('429');
        const statusCode = is429 ? 429 : 502;
        this.monitor.recordCall(candidate.config.id, latencyMs, false, { statusCode, error: msg });
        if (!isByokIsolated) {
          this.breakers.get(candidate.config.id)?.recordFailure(msg);
        }
        this.pushWaterfall({
          id: `wf_${crypto.randomUUID().slice(0, 8)}`,
          timestampMs: Date.now(),
          source: options.source || (isByokIsolated ? 'BYOK' : 'INTERNAL'),
          method,
          providerId: candidate.config.id,
          providerLabel: candidate.config.label,
          slot: null,
          latencyMs,
          cacheStatus: 'MISS',
          unitsCost: 0,
          estimatedUsdSaved: 0,
          statusCode,
          error: msg,
        });
        lastError = new Error(msg);
      }
    }

    throw lastError || new Error('All RPC providers failed.');
  }

  private async executeHedged<T>(
    primary: RuntimeProviderEntry,
    secondary: RuntimeProviderEntry,
    method: string,
    params: unknown[],
    options: RouteCallOptions
  ): Promise<RouteCallResult<T>> {
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const start = Date.now();
    const timeoutMs = options.timeoutMs || this.config.requestTimeoutMs;
    let hedgeTimer: NodeJS.Timeout | null = null;

    const runOne = async (entry: RuntimeProviderEntry, ac: AbortController) => {
      const resp = await this.rawFetchJsonRpc<T>(
        entry.rawUrl,
        entry.headers,
        method,
        params,
        timeoutMs,
        ac.signal
      );
      if (resp.error) throw new Error(`RPC error ${resp.error.code}: ${resp.error.message}`);
      return { entry, resp };
    };

    try {
      const first = await new Promise<{ entry: RuntimeProviderEntry; resp: JsonRpcResponse<T> }>(
        (resolve, reject) => {
          let settled = false;
          let failedCount = 0;

          const onResolve = (v: { entry: RuntimeProviderEntry; resp: JsonRpcResponse<T> }) => {
            if (settled) return;
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            ac1.abort();
            ac2.abort();
            resolve(v);
          };

          const onReject = (e: unknown) => {
            failedCount += 1;
            if (!settled && failedCount >= 2) {
              if (hedgeTimer) clearTimeout(hedgeTimer);
              reject(e);
            }
          };

          runOne(primary, ac1).then(onResolve).catch(onReject);
          hedgeTimer = setTimeout(() => {
            if (!settled) {
              runOne(secondary, ac2).then(onResolve).catch(onReject);
            }
          }, Math.max(40, this.config.hedgeDelayMs));
        }
      );

      const latencyMs = Date.now() - start;
      const slotServed = this.extractContextSlot(first.resp.result);
      this.monitor.recordCall(first.entry.config.id, latencyMs, true, { slot: slotServed });
      this.breakers.get(first.entry.config.id)?.recordSuccess();
      const unitsCost = computeMethodWeight(first.entry.config, method);
      if (!first.entry.config.isPublicDiagnosticOnly) {
        first.entry.config.usedUnitsMonth += unitsCost;
        this.onUsagePersisted?.(first.entry.config.id, unitsCost, 512);
      }

      this.pushWaterfall({
        id: `wf_${crypto.randomUUID().slice(0, 8)}`,
        timestampMs: Date.now(),
        source: options.source || 'INTERNAL',
        method: `${method} (hedged)`,
        providerId: first.entry.config.id,
        providerLabel: first.entry.config.label,
        slot: slotServed,
        latencyMs,
        cacheStatus: 'MISS',
        unitsCost,
        estimatedUsdSaved: 0,
        statusCode: 200,
      });

      return {
        result: first.resp.result as T,
        providerId: first.entry.config.id,
        providerLabel: first.entry.config.label,
        slotServed,
        latencyMs,
        cacheStatus: 'MISS',
        unitsCost,
        estimatedUsdSaved: 0,
      };
    } finally {
      if (hedgeTimer) clearTimeout(hedgeTimer);
    }
  }

  private extractContextSlot(result: unknown): number | null {
    if (result && typeof result === 'object') {
      const r = result as Record<string, unknown>;
      if (r.context && typeof r.context === 'object') {
        const s = (r.context as Record<string, unknown>).slot;
        if (typeof s === 'number') return s;
      }
      if (typeof r.slot === 'number') return r.slot;
    }
    if (typeof result === 'number' && result > 100_000_000) return result;
    return null;
  }

  private async rawFetchJsonRpc<T>(
    url: string,
    headers: Record<string, string>,
    method: string,
    params: unknown[],
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<JsonRpcResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExtAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExtAbort, { once: true });

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: crypto.randomUUID(),
          method,
          params,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const bodySnippet = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${bodySnippet.slice(0, 120)}`);
      }
      const data = (await res.json()) as JsonRpcResponse<T>;
      return data;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExtAbort);
    }
  }
}
