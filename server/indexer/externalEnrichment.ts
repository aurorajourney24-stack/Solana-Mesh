import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_SOURCE_REGISTRY,
  type DataSourceSpec,
} from '../../shared/sourceRegistry';
import type {
  DataSourceStatusRecord,
  DiscoveredMintItem,
  DiscoveryFeedResult,
  ExternalEnrichmentSignals,
} from '../../shared/types';
import { config } from '../config';
import {
  isValidSolanaAddress,
  maskSecret,
  sanitizeErrorMessage,
  validateExternalHttpUrl,
} from '../security/crypto';
import {
  decryptRecordWithMasterKey,
  encryptRecordWithMasterKey,
} from '../security/vault';

const FETCH_TIMEOUT_MS = 4500;
const ENRICH_CACHE_TTL_MS = 30_000;
const DISCOVERY_CACHE_TTL_MS = 20_000;

interface ProbeRecord {
  ok: boolean;
  latencyMs: number;
  error: string | null;
  summary: string | null;
  probedAtMs: number;
}

const runtimeChannelSecrets = new Map<string, string>();
const probeHistory = new Map<string, ProbeRecord>();
const enrichCache = new Map<string, { value: ExternalEnrichmentSignals; expiresAtMs: number }>();
let discoveryCache: { value: DiscoveryFeedResult[]; expiresAtMs: number } | null = null;

function getSpec(id: string): DataSourceSpec | undefined {
  return DATA_SOURCE_REGISTRY.find((s) => s.id === id);
}

function channelSecretsFilePath(customPath?: string): string {
  return path.resolve(process.cwd(), customPath || config.channelSecretsPath);
}

function persistRuntimeChannelSecrets(customPath?: string): void {
  try {
    const filePath = channelSecretsFilePath(customPath);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const encryptedEntries: Record<string, string> = {};
    for (const [id, val] of runtimeChannelSecrets.entries()) {
      const spec = getSpec(id);
      if (!spec || spec.lockedEnvOnly || !val.trim()) continue;
      encryptedEntries[id] = encryptRecordWithMasterKey(val.trim());
    }
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, updatedAtMs: Date.now(), secrets: encryptedEntries }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    );
    fs.renameSync(tmp, filePath);
  } catch {
    // Ignore disk write failures in read-only environments
  }
}

/**
 * Loads previously saved encrypted runtime channel secrets on server boot.
 */
export function hydrateRuntimeChannelSecrets(customPath?: string): number {
  let loaded = 0;
  try {
    const filePath = channelSecretsFilePath(customPath);
    if (!fs.existsSync(filePath)) return 0;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      secrets?: Record<string, string>;
    };
    if (!raw?.secrets || typeof raw.secrets !== 'object') return 0;
    for (const [id, enc] of Object.entries(raw.secrets)) {
      const spec = getSpec(id);
      if (!spec || spec.lockedEnvOnly || typeof enc !== 'string') continue;
      try {
        const plain = decryptRecordWithMasterKey(enc).trim();
        if (plain) {
          runtimeChannelSecrets.set(id, plain);
          loaded++;
        }
      } catch {
        // Ignore entries encrypted under a rotated key
      }
    }
  } catch {
    // Ignore corrupt file
  }
  return loaded;
}

export function clearRuntimeChannelSecretsInMemory(): void {
  runtimeChannelSecrets.clear();
}

export function getRuntimeChannelSecretCount(): number {
  let count = 0;
  for (const [id, val] of runtimeChannelSecrets.entries()) {
    const spec = getSpec(id);
    if (spec && !spec.lockedEnvOnly && val.trim()) count++;
  }
  return count;
}

/**
 * Returns the configured secret for a channel (strictly server-side only).
 * Locked env-only secrets NEVER read from runtimeChannelSecrets.
 */
export function resolveChannelSecret(spec: DataSourceSpec): {
  value: string | null;
  origin: 'ENV' | 'VAULT' | null;
} {
  if (spec.envVar) {
    const envVal = (process.env[spec.envVar] || '').trim();
    if (envVal) return { value: envVal, origin: 'ENV' };
  }
  if (!spec.lockedEnvOnly) {
    const vaultVal = runtimeChannelSecrets.get(spec.id);
    if (vaultVal && vaultVal.trim()) {
      return { value: vaultVal.trim(), origin: 'VAULT' };
    }
  }
  return { value: null, origin: null };
}

export function setRuntimeChannelSecret(
  id: string,
  secretValue: string,
  opts?: { persist?: boolean; storePath?: string }
): {
  ok: boolean;
  error?: string;
} {
  const spec = getSpec(id);
  if (!spec) return { ok: false, error: 'Unknown data source channel ID.' };
  if (spec.lockedEnvOnly) {
    return {
      ok: false,
      error: `${spec.name} is locked strictly to server environment variable ${spec.envVar}.`,
    };
  }
  const clean = secretValue.trim();
  if (!clean) return { ok: false, error: 'Secret value cannot be empty.' };
  runtimeChannelSecrets.set(id, clean);
  if (opts?.persist !== false) {
    persistRuntimeChannelSecrets(opts?.storePath);
  }
  return { ok: true };
}

export function deleteRuntimeChannelSecret(
  id: string,
  opts?: { persist?: boolean; storePath?: string }
): boolean {
  const removed = runtimeChannelSecrets.delete(id);
  if (removed && opts?.persist !== false) {
    persistRuntimeChannelSecrets(opts?.storePath);
  }
  return removed;
}

/**
 * Returns only non-locked runtime-entered channel API keys for encrypted vault export.
 * Locked server-env-only secrets (hot wallet, GMGN signer, Gemini) are strictly excluded.
 */
export function exportRuntimeChannelSecrets(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, val] of runtimeChannelSecrets.entries()) {
    const spec = getSpec(id);
    if (!spec || spec.lockedEnvOnly || !val.trim()) continue;
    out[id] = val.trim();
  }
  return out;
}

export function getAllSourceStatuses(
  activeRpcEndpoints?: Set<string>,
  activePoolMeta?: Array<{ id: string; catalogId: string; maskedUrl: string; isPublicDiagnosticOnly: boolean }>
): DataSourceStatusRecord[] {
  return DATA_SOURCE_REGISTRY.map((spec) => {
    const resolved = resolveChannelSecret(spec);
    const probe = probeHistory.get(spec.id);

    let status: DataSourceStatusRecord['status'];
    let maskedHint: string | null = null;

    const matchedPoolNode =
      spec.category === 'RPC_POOL' && !spec.preWiredPublic && activePoolMeta
        ? activePoolMeta.find(
            (p) =>
              !p.isPublicDiagnosticOnly &&
              (p.id === spec.id || (spec.catalogId && p.catalogId === spec.catalogId))
          )
        : undefined;

    const isRpcPreWiredActive =
      spec.category === 'RPC_POOL' &&
      spec.preWiredPublic &&
      (!activeRpcEndpoints || activeRpcEndpoints.has(spec.endpoint.replace(/\/$/, '')));

    if (resolved.origin === 'ENV' && resolved.value) {
      status = 'ENV_CONFIGURED';
      maskedHint = maskSecret(resolved.value);
    } else if (resolved.origin === 'VAULT' && resolved.value) {
      status = 'VAULT_SEALED';
      maskedHint = maskSecret(resolved.value);
    } else if (matchedPoolNode) {
      status = 'VAULT_SEALED';
      maskedHint = matchedPoolNode.maskedUrl;
    } else if (spec.lockedEnvOnly) {
      status = 'LOCKED_ENV_MISSING';
    } else if (spec.preWiredPublic || isRpcPreWiredActive) {
      status = 'ACTIVE_PUBLIC';
    } else {
      status = 'UNCONFIGURED';
    }

    return {
      id: spec.id,
      category: spec.category,
      name: spec.name,
      envVar: spec.envVar,
      endpoint: spec.endpoint,
      authMode: spec.authMode,
      preWiredPublic: Boolean(spec.preWiredPublic),
      lockedEnvOnly: Boolean(spec.lockedEnvOnly),
      usedInScoring: spec.usedInScoring,
      formulationRole: spec.formulationRole,
      formulationNote: spec.formulationNote,
      slotIndex: spec.slotIndex,
      catalogId: spec.catalogId,
      status,
      maskedHint,
      lastProbeOk: probe ? probe.ok : null,
      lastProbeMs: probe ? probe.latencyMs : null,
      lastProbeError: probe ? probe.error : null,
      lastProbedAtMs: probe ? probe.probedAtMs : null,
      lastProbeSummary: probe ? probe.summary : null,
    };
  });
}

async function safeFetchJson(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; latencyMs: number; json: any; error: string | null }> {
  const check = validateExternalHttpUrl(url);
  if (!check.ok) {
    return { ok: false, status: 0, latencyMs: 0, json: null, error: check.error };
  }
  const started = Date.now();
  try {
    const res = await fetch(check.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SOL-MESH/1.0 (+derivative-indexer)',
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        json: null,
        error: `HTTP ${res.status}`,
      };
    }
    const json = await res.json();
    return { ok: true, status: res.status, latencyMs, json, error: null };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      json: null,
      error: sanitizeErrorMessage(err),
    };
  }
}

async function safePostRpcSlot(
  url: string,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; latencyMs: number; slot: number | null; error: string | null }> {
  const check = validateExternalHttpUrl(url);
  if (!check.ok) return { ok: false, latencyMs: 0, slot: null, error: check.error };
  const started = Date.now();
  try {
    const res = await fetch(check.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ok: false, latencyMs, slot: null, error: `HTTP ${res.status}` };
    const json = (await res.json()) as { result?: number; error?: { message?: string } };
    if (typeof json.result === 'number') {
      return { ok: true, latencyMs, slot: json.result, error: null };
    }
    return {
      ok: false,
      latencyMs,
      slot: null,
      error: json.error?.message || 'Unexpected RPC response',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      slot: null,
      error: sanitizeErrorMessage(err),
    };
  }
}

/**
 * Queries real live external enrichment sources in parallel (no fake values).
 * Public feeds execute always; keyed feeds execute when env var or runtime vault key exists.
 */
export async function enrichMintFromExternalSources(
  mint: string,
  opts?: { bypassCache?: boolean }
): Promise<ExternalEnrichmentSignals> {
  const cleanMint = mint.trim();
  const cached = enrichCache.get(cleanMint);
  if (!opts?.bypassCache && cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const rugSpec = getSpec('dex-rugcheck');
  const goPlusSpec = getSpec('dex-goplus');
  const jupSpec = getSpec('dex-jupiter');
  const rugKey = rugSpec ? resolveChannelSecret(rugSpec).value : null;
  const goPlusKey = goPlusSpec ? resolveChannelSecret(goPlusSpec).value : null;
  const jupKey = jupSpec ? resolveChannelSecret(jupSpec).value : null;

  const sourcesConsulted = [
    'DEXScreener AMM',
    'GeckoTerminal Pools',
    'Raydium v3',
    'RugCheck v1',
    'GoPlus Security',
    'Jupiter Price v2',
  ];

  const [dexRes, geckoRes, rayRes, rugRes, goPlusRes, jupRes] = await Promise.all([
    safeFetchJson(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(cleanMint)}`),
    safeFetchJson(
      `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${encodeURIComponent(cleanMint)}/pools?page=1`
    ),
    safeFetchJson(
      `https://api-v3.raydium.io/pools/info/mint?mint1=${encodeURIComponent(cleanMint)}&poolType=all&poolSortField=default&sortType=desc&pageSize=5&page=1`
    ),
    safeFetchJson(
      `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(cleanMint)}/report/summary`,
      rugKey ? { 'X-API-KEY': rugKey } : {}
    ),
    safeFetchJson(
      `https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=${encodeURIComponent(cleanMint)}`,
      goPlusKey ? { Authorization: goPlusKey } : {}
    ),
    safeFetchJson(
      `https://api.jup.ag/price/v2?ids=${encodeURIComponent(cleanMint)}`,
      jupKey ? { 'x-api-key': jupKey } : {}
    ),
  ]);

  const sourcesSucceeded: string[] = [];
  let symbol: string | null = null;
  let name: string | null = null;

  // DEXScreener
  let dexScreener: ExternalEnrichmentSignals['dexScreener'] = null;
  if (dexRes.ok && Array.isArray(dexRes.json?.pairs)) {
    const solPairs = dexRes.json.pairs.filter(
      (p: any) => !p.chainId || String(p.chainId).toLowerCase() === 'solana'
    );
    const totalLiq = solPairs.reduce((s: number, p: any) => s + Number(p?.liquidity?.usd || 0), 0);
    const totalVol = solPairs.reduce((s: number, p: any) => s + Number(p?.volume?.h24 || 0), 0);
    const topPair = [...solPairs].sort(
      (a: any, b: any) => Number(b?.liquidity?.usd || 0) - Number(a?.liquidity?.usd || 0)
    )[0];
    if (topPair?.baseToken?.address === cleanMint) {
      symbol = topPair.baseToken.symbol || null;
      name = topPair.baseToken.name || null;
    }
    const boostTotal = solPairs.reduce((s: number, p: any) => s + Number(p?.boosts?.active || 0), 0);
    dexScreener = {
      ok: true,
      pairCount: solPairs.length,
      liquidityUsd: Math.round(totalLiq),
      volume24hUsd: Math.round(totalVol),
      priceUsd: topPair?.priceUsd ? Number(topPair.priceUsd) : null,
      priceChange24hPct:
        topPair?.priceChange?.h24 !== undefined ? Number(topPair.priceChange.h24) : null,
      topDex: topPair?.dexId ? String(topPair.dexId) : null,
      boostTotal,
    };
    sourcesSucceeded.push('DEXScreener AMM');
    probeHistory.set('dex-dexscreener', {
      ok: true,
      latencyMs: dexRes.latencyMs,
      error: null,
      summary: `${solPairs.length} pairs · $${Math.round(totalLiq).toLocaleString()} liq`,
      probedAtMs: Date.now(),
    });
  }

  // GeckoTerminal
  let geckoTerminal: ExternalEnrichmentSignals['geckoTerminal'] = null;
  if (geckoRes.ok && Array.isArray(geckoRes.json?.data)) {
    const pools = geckoRes.json.data;
    const reserveUsd = pools.reduce(
      (s: number, p: any) => s + Number(p?.attributes?.reserve_in_usd || 0),
      0
    );
    const volume24hUsd = pools.reduce(
      (s: number, p: any) => s + Number(p?.attributes?.volume_usd?.h24 || 0),
      0
    );
    const buys24h = pools.reduce(
      (s: number, p: any) => s + Number(p?.attributes?.transactions?.h24?.buys || 0),
      0
    );
    const sells24h = pools.reduce(
      (s: number, p: any) => s + Number(p?.attributes?.transactions?.h24?.sells || 0),
      0
    );
    geckoTerminal = {
      ok: true,
      poolCount: pools.length,
      reserveUsd: Math.round(reserveUsd),
      volume24hUsd: Math.round(volume24hUsd),
      buys24h,
      sells24h,
    };
    sourcesSucceeded.push('GeckoTerminal Pools');
    probeHistory.set('dex-geckoterminal', {
      ok: true,
      latencyMs: geckoRes.latencyMs,
      error: null,
      summary: `${pools.length} pools · $${Math.round(volume24hUsd).toLocaleString()} 24h vol`,
      probedAtMs: Date.now(),
    });
  }

  // Raydium v3
  let raydiumV3: ExternalEnrichmentSignals['raydiumV3'] = null;
  if (rayRes.ok && rayRes.json?.success !== false && Array.isArray(rayRes.json?.data?.data)) {
    const pools = rayRes.json.data.data;
    const topPool = pools[0];
    raydiumV3 = {
      ok: true,
      poolCount: pools.length,
      topPoolTvlUsd: Math.round(Number(topPool?.tvl || 0)),
      topPoolType: topPool?.type ? String(topPool.type) : null,
    };
    sourcesSucceeded.push('Raydium v3');
    probeHistory.set('dex-raydium-v3', {
      ok: true,
      latencyMs: rayRes.latencyMs,
      error: null,
      summary: `${pools.length} pools · top TVL $${Math.round(Number(topPool?.tvl || 0)).toLocaleString()}`,
      probedAtMs: Date.now(),
    });
  }

  // RugCheck v1 summary
  let rugCheck: ExternalEnrichmentSignals['rugCheck'] = null;
  if (rugRes.ok && rugRes.json && typeof rugRes.json === 'object' && !rugRes.json.error) {
    const risks = Array.isArray(rugRes.json.risks) ? rugRes.json.risks : [];
    const score = typeof rugRes.json.score === 'number' ? rugRes.json.score : null;
    const scoreNorm =
      typeof rugRes.json.score_normalised === 'number'
        ? rugRes.json.score_normalised
        : typeof rugRes.json.scoreNormalized === 'number'
          ? rugRes.json.scoreNormalized
          : null;
    rugCheck = {
      ok: true,
      score,
      scoreNormalized: scoreNorm,
      rugged: Boolean(rugRes.json.rugged),
      riskCount: risks.length,
      riskNames: risks.slice(0, 6).map((rk: any) => String(rk?.name || rk?.description || 'RISK')),
    };
    sourcesSucceeded.push('RugCheck v1');
    probeHistory.set('dex-rugcheck', {
      ok: true,
      latencyMs: rugRes.latencyMs,
      error: null,
      summary: `score ${scoreNorm ?? score ?? 'n/a'} · ${risks.length} risks`,
      probedAtMs: Date.now(),
    });
  }

  // GoPlus Solana token security
  let goPlus: ExternalEnrichmentSignals['goPlus'] = null;
  const gpToken =
    goPlusRes.ok && goPlusRes.json?.result
      ? goPlusRes.json.result[cleanMint] || goPlusRes.json.result[cleanMint.toLowerCase()]
      : null;
  if (gpToken && typeof gpToken === 'object') {
    const mintable = gpToken.mintable?.status !== undefined ? String(gpToken.mintable.status) === '1' : null;
    const freezable = gpToken.freezable?.status !== undefined ? String(gpToken.freezable.status) === '1' : null;
    const closable = gpToken.closable?.status !== undefined ? String(gpToken.closable.status) === '1' : null;
    const metadataMutable =
      gpToken.metadata_mutable?.status !== undefined
        ? String(gpToken.metadata_mutable.status) === '1'
        : null;
    const flags: string[] = [];
    if (mintable) flags.push('GOPLUS_MINTABLE');
    if (freezable) flags.push('GOPLUS_FREEZABLE');
    if (closable) flags.push('GOPLUS_CLOSABLE');
    if (metadataMutable) flags.push('GOPLUS_MUTABLE_META');
    goPlus = {
      ok: true,
      mintable,
      freezable,
      closable,
      metadataMutable,
      riskFlags: flags,
    };
    sourcesSucceeded.push('GoPlus Security');
    probeHistory.set('dex-goplus', {
      ok: true,
      latencyMs: goPlusRes.latencyMs,
      error: null,
      summary: flags.length ? flags.join(', ') : 'No GoPlus risk flags',
      probedAtMs: Date.now(),
    });
  }

  // Jupiter Price v2
  let jupiterPrice: ExternalEnrichmentSignals['jupiterPrice'] = null;
  const jupEntry = jupRes.ok ? jupRes.json?.data?.[cleanMint] : null;
  if (jupEntry && jupEntry.price !== undefined) {
    jupiterPrice = {
      ok: true,
      priceUsd: Number(jupEntry.price),
    };
    sourcesSucceeded.push('Jupiter Price v2');
    probeHistory.set('dex-jupiter', {
      ok: true,
      latencyMs: jupRes.latencyMs,
      error: null,
      summary: `$${Number(jupEntry.price).toPrecision(4)}`,
      probedAtMs: Date.now(),
    });
  }

  const result: ExternalEnrichmentSignals = {
    symbol,
    name,
    dexScreener,
    geckoTerminal,
    raydiumV3,
    rugCheck,
    goPlus,
    jupiterPrice,
    sourcesConsulted,
    sourcesSucceeded,
    fetchedAtMs: Date.now(),
  };

  enrichCache.set(cleanMint, { value: result, expiresAtMs: Date.now() + ENRICH_CACHE_TTL_MS });
  return result;
}

/**
 * Fetches all 5 Extra Public Discovery Scrape Feeds in parallel (no key required).
 */
export async function fetchPublicDiscoveryFeeds(
  forceRefresh = false
): Promise<DiscoveryFeedResult[]> {
  if (!forceRefresh && discoveryCache && discoveryCache.expiresAtMs > Date.now()) {
    return discoveryCache.value;
  }

  const now = Date.now();
  const [pumpRes, boostsLatestRes, profilesLatestRes, boostsTopRes, rugRecentRes] =
    await Promise.all([
      safeFetchJson(
        'https://frontend-api-v3.pump.fun/coins/currently-live?limit=20&offset=0&includeNsfw=false'
      ),
      safeFetchJson('https://api.dexscreener.com/token-boosts/latest/v1'),
      safeFetchJson('https://api.dexscreener.com/token-profiles/latest/v1'),
      safeFetchJson('https://api.dexscreener.com/token-boosts/top/v1'),
      safeFetchJson('https://api.rugcheck.xyz/v1/stats/recent'),
    ]);

  const mapDexItems = (
    raw: any,
    sourceId: string,
    sourceName: string,
    metricFn: (item: any) => string
  ): DiscoveredMintItem[] => {
    const arr = Array.isArray(raw) ? raw : [];
    return arr
      .filter((x) => String(x?.chainId || '').toLowerCase() === 'solana' && isValidSolanaAddress(String(x?.tokenAddress || '')))
      .slice(0, 12)
      .map((x) => ({
        mint: String(x.tokenAddress),
        symbol: x.symbol || undefined,
        name: x.description ? String(x.description).slice(0, 48) : undefined,
        sourceId,
        sourceName,
        metricLabel: metricFn(x),
        url: typeof x.url === 'string' ? x.url : undefined,
        timestampMs: now,
      }));
  };

  const pumpItems: DiscoveredMintItem[] = Array.isArray(pumpRes.json)
    ? pumpRes.json
        .filter((x: any) => isValidSolanaAddress(String(x?.mint || '')))
        .slice(0, 12)
        .map((x: any) => ({
          mint: String(x.mint),
          symbol: x.symbol ? String(x.symbol) : undefined,
          name: x.name ? String(x.name).slice(0, 48) : undefined,
          sourceId: 'disc-pumpfun-live',
          sourceName: 'Pump.fun Live Launches',
          metricLabel:
            typeof x.usd_market_cap === 'number'
              ? `MC $${Math.round(x.usd_market_cap).toLocaleString()}`
              : 'Live launch',
          timestampMs: Number(x.created_timestamp || now),
        }))
    : [];

  const rugItems: DiscoveredMintItem[] = Array.isArray(rugRecentRes.json)
    ? rugRecentRes.json
        .filter((x: any) => isValidSolanaAddress(String(x?.mint || '')))
        .slice(0, 12)
        .map((x: any) => ({
          mint: String(x.mint),
          symbol: x.metadata?.symbol ? String(x.metadata.symbol) : undefined,
          name: x.metadata?.name ? String(x.metadata.name).slice(0, 48) : undefined,
          sourceId: 'disc-rugcheck-recent',
          sourceName: 'RugCheck Recent Tokens',
          metricLabel:
            typeof x.score === 'number' ? `RugCheck ${x.score}` : 'Recently scanned',
          score: typeof x.score === 'number' ? x.score : null,
          timestampMs: now,
        }))
    : [];

  const feeds: DiscoveryFeedResult[] = [
    {
      id: 'disc-pumpfun-live',
      name: 'Pump.fun Live Launches',
      endpoint: 'https://frontend-api-v3.pump.fun/coins/currently-live?limit=20&offset=0&includeNsfw=false',
      ok: pumpRes.ok,
      latencyMs: pumpRes.latencyMs,
      itemCount: pumpItems.length,
      error: pumpRes.error,
      fetchedAtMs: now,
      items: pumpItems,
    },
    {
      id: 'disc-dexscreener-boosts-latest',
      name: 'DEXScreener Latest Boosts',
      endpoint: 'https://api.dexscreener.com/token-boosts/latest/v1',
      ok: boostsLatestRes.ok,
      latencyMs: boostsLatestRes.latencyMs,
      itemCount: 0,
      error: boostsLatestRes.error,
      fetchedAtMs: now,
      items: mapDexItems(
        boostsLatestRes.json,
        'disc-dexscreener-boosts-latest',
        'DEXScreener Latest Boosts',
        (x) => (x.totalAmount ? `${x.totalAmount} boost` : 'Boosted')
      ),
    },
    {
      id: 'disc-dexscreener-profiles-latest',
      name: 'DEXScreener Latest Profiles',
      endpoint: 'https://api.dexscreener.com/token-profiles/latest/v1',
      ok: profilesLatestRes.ok,
      latencyMs: profilesLatestRes.latencyMs,
      itemCount: 0,
      error: profilesLatestRes.error,
      fetchedAtMs: now,
      items: mapDexItems(
        profilesLatestRes.json,
        'disc-dexscreener-profiles-latest',
        'DEXScreener Latest Profiles',
        () => 'New profile'
      ),
    },
    {
      id: 'disc-dexscreener-boosts-top',
      name: 'DEXScreener Top Boosts',
      endpoint: 'https://api.dexscreener.com/token-boosts/top/v1',
      ok: boostsTopRes.ok,
      latencyMs: boostsTopRes.latencyMs,
      itemCount: 0,
      error: boostsTopRes.error,
      fetchedAtMs: now,
      items: mapDexItems(
        boostsTopRes.json,
        'disc-dexscreener-boosts-top',
        'DEXScreener Top Boosts',
        (x) => (x.totalAmount ? `${x.totalAmount} top boost` : 'Top boost')
      ),
    },
    {
      id: 'disc-rugcheck-recent',
      name: 'RugCheck Recent Tokens',
      endpoint: 'https://api.rugcheck.xyz/v1/stats/recent',
      ok: rugRecentRes.ok,
      latencyMs: rugRecentRes.latencyMs,
      itemCount: rugItems.length,
      error: rugRecentRes.error,
      fetchedAtMs: now,
      items: rugItems,
    },
  ];

  for (const f of feeds) {
    f.itemCount = f.items.length;
    probeHistory.set(f.id, {
      ok: f.ok,
      latencyMs: f.latencyMs,
      error: f.error,
      summary: f.ok ? `${f.itemCount} Solana mints` : f.error,
      probedAtMs: now,
    });
  }

  discoveryCache = { value: feeds, expiresAtMs: now + DISCOVERY_CACHE_TTL_MS };
  return feeds;
}

/**
 * Runs a real live connectivity probe against a single registered channel.
 */
export async function probeDataSource(id: string): Promise<ProbeRecord> {
  const spec = getSpec(id);
  if (!spec) {
    return {
      ok: false,
      latencyMs: 0,
      error: 'Unknown source ID',
      summary: null,
      probedAtMs: Date.now(),
    };
  }

  if (spec.authMode === 'LOCAL_SIGNER') {
    const resolved = resolveChannelSecret(spec);
    const rec: ProbeRecord = {
      ok: Boolean(resolved.value),
      latencyMs: 0,
      error: resolved.value ? null : `Missing server env ${spec.envVar}`,
      summary: resolved.value ? 'Server env signer present (redacted)' : 'Locked env var not set',
      probedAtMs: Date.now(),
    };
    probeHistory.set(id, rec);
    return rec;
  }

  if (spec.category === 'RPC_POOL') {
    const resolved = resolveChannelSecret(spec);
    const targetUrl = resolved.value || (spec.preWiredPublic ? spec.endpoint : '');
    if (!targetUrl) {
      const rec: ProbeRecord = {
        ok: false,
        latencyMs: 0,
        error: `Unconfigured (${spec.envVar || 'set RPC URL'})`,
        summary: null,
        probedAtMs: Date.now(),
      };
      probeHistory.set(id, rec);
      return rec;
    }
    const r = await safePostRpcSlot(targetUrl);
    const rec: ProbeRecord = {
      ok: r.ok,
      latencyMs: r.latencyMs,
      error: r.error,
      summary: r.ok && r.slot !== null ? `slot ${r.slot.toLocaleString()}` : null,
      probedAtMs: Date.now(),
    };
    probeHistory.set(id, rec);
    return rec;
  }

  if (spec.authMode === 'WSS') {
    const rec: ProbeRecord = {
      ok: true,
      latencyMs: 0,
      error: null,
      summary: 'WebSocket endpoint ready (use Start Discovery Stream in Indexer tab)',
      probedAtMs: Date.now(),
    };
    probeHistory.set(id, rec);
    return rec;
  }

  const probeUrlMap: Record<string, string> = {
    'dex-dexscreener': 'https://api.dexscreener.com/latest/dex/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    'dex-geckoterminal': 'https://api.geckoterminal.com/api/v2/networks/solana/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/pools?page=1',
    'dex-raydium-v3': 'https://api-v3.raydium.io/pools/info/mint?mint1=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&poolType=all&poolSortField=default&sortType=desc&pageSize=1&page=1',
    'dex-rugcheck': 'https://api.rugcheck.xyz/v1/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/report/summary',
    'dex-jupiter': 'https://api.jup.ag/price/v2?ids=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    'dex-goplus': 'https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  };

  const resolved = resolveChannelSecret(spec);
  const url = probeUrlMap[id] || spec.endpoint;
  if (!spec.preWiredPublic && !resolved.value) {
    const rec: ProbeRecord = {
      ok: false,
      latencyMs: 0,
      error: `Key not configured (${spec.envVar || 'secret'})`,
      summary: null,
      probedAtMs: Date.now(),
    };
    probeHistory.set(id, rec);
    return rec;
  }

  const headers: Record<string, string> = {};
  if (resolved.value) {
    if (id === 'dex-rugcheck') headers['X-API-KEY'] = resolved.value;
    else if (id === 'social-x-v2') headers['Authorization'] = `Bearer ${resolved.value}`;
    else if (id === 'onchain-birdeye') headers['X-API-KEY'] = resolved.value;
    else if (id === 'onchain-solscan') headers['token'] = resolved.value;
    else if (id === 'onchain-moralis') headers['X-API-Key'] = resolved.value;
    else if (id === 'dex-jupiter') headers['x-api-key'] = resolved.value;
    else if (id === 'exec-bloxroute') headers['Authorization'] = resolved.value;
  }

  const r = await safeFetchJson(url, headers);
  const rec: ProbeRecord = {
    ok: r.ok,
    latencyMs: r.latencyMs,
    error: r.error,
    summary: r.ok ? `HTTP ${r.status} · ${r.latencyMs} ms` : r.error,
    probedAtMs: Date.now(),
  };
  probeHistory.set(id, rec);
  return rec;
}
