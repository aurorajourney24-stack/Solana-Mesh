import crypto from 'node:crypto';
import { LRUCache } from 'lru-cache';
import type { CacheStats } from '../../shared/types';

const NEVER_CACHE_METHODS = new Set([
  'sendTransaction',
  'simulateTransaction',
  'getLatestBlockhash',
  'getFeeForMessage',
]);

const METHOD_TTL_MS: Record<string, number> = {
  getSlot: 400,
  getBlockHeight: 400,
  getHealth: 1000,
  getAccountInfo: 2000,
  getMultipleAccounts: 2000,
  getTokenSupply: 15_000,
  getTokenLargestAccounts: 15_000,
  getSignaturesForAddress: 5000,
  getTransaction: 3_600_000,
  getVersion: 86_400_000,
  getGenesisHash: 86_400_000,
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

export function buildRpcCacheKey(method: string, params: unknown[] = [], commitment = 'confirmed'): string {
  const payload = JSON.stringify({ method, params: canonicalize(params), commitment });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function getMethodTtlMs(method: string, commitment = 'confirmed'): number | null {
  if (NEVER_CACHE_METHODS.has(method)) return null;
  if (method === 'getTransaction' && commitment !== 'finalized') return 60_000;
  return METHOD_TTL_MS[method] ?? 1500;
}

interface CachedEntry {
  value: unknown;
  slotServed: number | null;
  primaryUnits: number;
  cachedAtMs: number;
}

export class MethodAwareRpcCache {
  private cache: LRUCache<string, CachedEntry>;
  private hits = 0;
  private misses = 0;
  private bypasses = 0;
  private estimatedUsdSaved = 0;
  private upstreamUnitsSaved = 0;

  constructor(maxEntries = 4000) {
    this.cache = new LRUCache<string, CachedEntry>({
      max: maxEntries,
      ttl: 15_000,
    });
  }

  get(
    method: string,
    params: unknown[],
    commitment: string,
    bypassCache: boolean,
    unitCostForPrimary: number,
    usdPerMillionUnits: number
  ): { hit: true; value: unknown; slotServed: number | null; usdSaved: number } | { hit: false; bypassed: boolean } {
    const ttl = getMethodTtlMs(method, commitment);
    if (ttl === null || bypassCache) {
      this.bypasses += 1;
      return { hit: false, bypassed: true };
    }
    const key = buildRpcCacheKey(method, params, commitment);
    const entry = this.cache.get(key);
    if (entry) {
      this.hits += 1;
      const usdSaved = (unitCostForPrimary / 1_000_000) * usdPerMillionUnits;
      this.upstreamUnitsSaved += unitCostForPrimary;
      this.estimatedUsdSaved += usdSaved;
      return {
        hit: true,
        value: entry.value,
        slotServed: entry.slotServed,
        usdSaved,
      };
    }
    this.misses += 1;
    return { hit: false, bypassed: false };
  }

  set(
    method: string,
    params: unknown[],
    commitment: string,
    value: unknown,
    slotServed: number | null,
    primaryUnits: number
  ): void {
    const ttl = getMethodTtlMs(method, commitment);
    if (ttl === null) return;
    const key = buildRpcCacheKey(method, params, commitment);
    this.cache.set(
      key,
      { value, slotServed, primaryUnits, cachedAtMs: Date.now() },
      { ttl }
    );
  }

  getStats(): CacheStats {
    const totalLookups = this.hits + this.misses;
    return {
      entries: this.cache.size,
      hits: this.hits,
      misses: this.misses,
      bypasses: this.bypasses,
      hitRatePct: totalLookups > 0 ? Number(((this.hits / totalLookups) * 100).toFixed(1)) : 0,
      estimatedUsdSaved: Number(this.estimatedUsdSaved.toFixed(6)),
      upstreamUnitsSaved: Math.round(this.upstreamUnitsSaved),
    };
  }

  clear(): void {
    this.cache.clear();
  }
}
