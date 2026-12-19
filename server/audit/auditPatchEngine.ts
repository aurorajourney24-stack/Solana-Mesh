import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AssetOverrideFlag,
  AssetOverrideRecord,
  AuditActor,
  AuditCategory,
  AuditLogEntry,
  ConfigPatchRecord,
  IntegrityAuditReport,
  IntegrityFinding,
  PatchPreviewResult,
  ProviderTuningSnapshot,
  ScoringWeightsConfig,
  SystemConfigSnapshot,
} from '../../shared/auditTypes';
import type { AssetIntelligence, RouterConfig } from '../../shared/types';
import { config } from '../config';
import { getAllSourceStatuses } from '../indexer/externalEnrichment';
import type { MultiRpcRouter } from '../rpc/router';
import { isValidSolanaAddress, maskRpcUrl, maskSecret } from '../security/crypto';
import type { StorageRepository } from '../storage/repository';

const AUDIT_STATE_PATH = './data/solmesh-audit.json';
const MAX_AUDIT_ENTRIES = 1000;
const MAX_PATCH_HISTORY = 100;

export const DEFAULT_SCORING_WEIGHTS: ScoringWeightsConfig = {
  authorityMax: 30,
  holderMax: 25,
  deployerMax: 20,
  momentumMax: 15,
  freshnessMax: 10,
};

interface PersistedAuditState {
  logs: AuditLogEntry[];
  patches: ConfigPatchRecord[];
  overrides: AssetOverrideRecord[];
  scoringWeights: ScoringWeightsConfig;
  nextVersion: number;
}

const SENSITIVE_KEY_RE = /url|secret|key|token|passphrase|auth|header|private|password/i;

export function redactForAudit(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return maskRpcUrl(value);
    if (/^sm_live_|^whsec_/i.test(value)) return maskSecret(value);
    return value.length > 260 ? `${value.slice(0, 260)}…` : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => redactForAudit(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      if (typeof v === 'string') {
        out[k] = /^https?:\/\//i.test(v) ? maskRpcUrl(v) : maskSecret(v);
      } else if (v === null || typeof v === 'boolean' || typeof v === 'number') {
        out[k] = v;
      } else {
        out[k] = '[REDACTED]';
      }
    } else {
      out[k] = redactForAudit(v, depth + 1);
    }
  }
  return out;
}

export function buildConfigDiffLines(
  before: SystemConfigSnapshot,
  after: SystemConfigSnapshot
): Array<{ path: string; before: string; after: string }> {
  const lines: Array<{ path: string; before: string; after: string }> = [];

  for (const key of Object.keys(after.routerConfig) as Array<keyof RouterConfig>) {
    const bVal = JSON.stringify(before.routerConfig[key]);
    const aVal = JSON.stringify(after.routerConfig[key]);
    if (bVal !== aVal) {
      lines.push({ path: `router.${key}`, before: bVal, after: aVal });
    }
  }

  for (const key of Object.keys(after.scoringWeights) as Array<keyof ScoringWeightsConfig>) {
    if (before.scoringWeights[key] !== after.scoringWeights[key]) {
      lines.push({
        path: `scoring.${key}`,
        before: String(before.scoringWeights[key]),
        after: String(after.scoringWeights[key]),
      });
    }
  }

  const beforeMap = new Map(before.providerTunings.map((p) => [p.id, p]));
  for (const nextP of after.providerTunings) {
    const prevP = beforeMap.get(nextP.id);
    if (!prevP) continue;
    for (const field of ['role', 'priorityWeight', 'rpsLimit', 'hardBudgetCutoffPct', 'enabled'] as const) {
      if (prevP[field] !== nextP[field]) {
        lines.push({
          path: `provider.${nextP.id}.${field}`,
          before: String(prevP[field]),
          after: String(nextP[field]),
        });
      }
    }
    const prevBlk = (prevP.blockedMethods || []).join(',');
    const nextBlk = (nextP.blockedMethods || []).join(',');
    if (prevBlk !== nextBlk) {
      lines.push({
        path: `provider.${nextP.id}.blockedMethods`,
        before: prevBlk || '(none)',
        after: nextBlk || '(none)',
      });
    }
  }

  return lines;
}

export function projectAssetScoreWithWeights(
  asset: AssetIntelligence,
  weights: ScoringWeightsConfig
): number {
  const b = asset.score_breakdown;
  const ratio = (v: number, max: number) => (max > 0 ? Math.min(1, Math.max(0, v / max)) : 0);
  const raw =
    ratio(b.authoritySafety, b.authorityMax) * weights.authorityMax +
    ratio(b.holderDistribution, b.holderMax) * weights.holderMax +
    ratio(b.deployerReputation, b.deployerMax) * weights.deployerMax +
    ratio(b.curveMomentum, b.curveMax) * weights.momentumMax +
    ratio(b.dataFreshness, b.freshnessMax) * weights.freshnessMax -
    (b.forensicsPenalty || 0);
  return Math.min(100, Math.max(0, Math.round(raw)));
}

export class AuditPatchEngine {
  private state: PersistedAuditState = {
    logs: [],
    patches: [],
    overrides: [],
    scoringWeights: { ...DEFAULT_SCORING_WEIGHTS },
    nextVersion: 1,
  };
  private saveTimer: NodeJS.Timeout | null = null;
  private filePath: string;

  constructor(filePath = AUDIT_STATE_PATH) {
    this.filePath = path.resolve(process.cwd(), filePath);
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedAuditState>;
      this.state = {
        logs: Array.isArray(raw.logs) ? raw.logs : [],
        patches: Array.isArray(raw.patches) ? raw.patches : [],
        overrides: Array.isArray(raw.overrides) ? raw.overrides : [],
        scoringWeights: raw.scoringWeights
          ? { ...DEFAULT_SCORING_WEIGHTS, ...raw.scoringWeights }
          : { ...DEFAULT_SCORING_WEIGHTS },
        nextVersion: typeof raw.nextVersion === 'number' && raw.nextVersion >= 1 ? raw.nextVersion : 1,
      };
    } catch {
      // Keep clean default state if file unreadable
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
        fs.renameSync(tmp, this.filePath);
      } catch {
        // Ignore transient write error
      }
    }, 300);
  }

  record(input: {
    actor: AuditActor;
    category: AuditCategory;
    action: string;
    target: string;
    reason?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  }): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `aud_${crypto.randomUUID().slice(0, 10)}`,
      timestampMs: Date.now(),
      actor: input.actor,
      category: input.category,
      action: input.action,
      target: input.target,
      reason: (input.reason || '').slice(0, 240),
      before: input.before ? (redactForAudit(input.before) as Record<string, unknown>) : null,
      after: input.after ? (redactForAudit(input.after) as Record<string, unknown>) : null,
    };
    this.state.logs.unshift(entry);
    if (this.state.logs.length > MAX_AUDIT_ENTRIES) {
      this.state.logs.length = MAX_AUDIT_ENTRIES;
    }
    this.scheduleSave();
    return entry;
  }

  listLogs(filters?: { category?: string; actor?: string; limit?: number }): AuditLogEntry[] {
    let out = this.state.logs;
    if (filters?.category && filters.category !== 'ALL') {
      out = out.filter((l) => l.category === filters.category);
    }
    if (filters?.actor && filters.actor !== 'ALL') {
      out = out.filter((l) => l.actor === filters.actor);
    }
    const limit = Math.min(500, Math.max(1, filters?.limit || 120));
    return out.slice(0, limit);
  }

  exportLogsNdjson(): string {
    return this.state.logs.map((l) => JSON.stringify(l)).join('\n');
  }

  getScoringWeights(): ScoringWeightsConfig {
    return { ...this.state.scoringWeights };
  }

  listPatches(): ConfigPatchRecord[] {
    return [...this.state.patches];
  }

  getPatch(id: string): ConfigPatchRecord | undefined {
    return this.state.patches.find((p) => p.id === id);
  }

  captureSnapshot(router: MultiRpcRouter): SystemConfigSnapshot {
    const providerTunings: ProviderTuningSnapshot[] = router
      .listProviderEntries()
      .map((e) => ({
        id: e.config.id,
        label: e.config.label,
        role: e.config.role,
        priorityWeight: e.config.priorityWeight,
        rpsLimit: e.config.rpsLimit,
        hardBudgetCutoffPct: e.config.hardBudgetCutoffPct,
        enabled: e.config.enabled,
        blockedMethods: [...(e.config.blockedMethods || [])],
      }));
    return {
      routerConfig: router.getConfig(),
      providerTunings,
      scoringWeights: { ...this.state.scoringWeights },
    };
  }

  buildCandidateSnapshot(
    before: SystemConfigSnapshot,
    patch: {
      routerConfig?: Partial<RouterConfig>;
      providerTunings?: Array<Partial<ProviderTuningSnapshot> & { id: string }>;
      scoringWeights?: Partial<ScoringWeightsConfig>;
    }
  ): SystemConfigSnapshot {
    const nextRouter: RouterConfig = { ...before.routerConfig };
    if (patch.routerConfig) {
      const r = patch.routerConfig;
      if (r.policy) nextRouter.policy = r.policy;
      if (typeof r.maxSlotDrift === 'number') nextRouter.maxSlotDrift = Math.max(1, Math.min(100, r.maxSlotDrift));
      if (typeof r.hedgeDelayMs === 'number') nextRouter.hedgeDelayMs = Math.max(40, Math.min(2000, r.hedgeDelayMs));
      if (typeof r.requestTimeoutMs === 'number') {
        nextRouter.requestTimeoutMs = Math.max(500, Math.min(15000, r.requestTimeoutMs));
      }
      if (typeof r.maxRetries === 'number') nextRouter.maxRetries = Math.max(0, Math.min(5, r.maxRetries));
      if (typeof r.slotPollIntervalMs === 'number') {
        nextRouter.slotPollIntervalMs = Math.max(2000, Math.min(30000, r.slotPollIntervalMs));
      }
      if (typeof r.discoveryConcurrency === 'number') {
        nextRouter.discoveryConcurrency = Math.max(2, Math.min(10, r.discoveryConcurrency));
      }
      if (typeof r.pumpDiscoveryEnabled === 'boolean') {
        nextRouter.pumpDiscoveryEnabled = r.pumpDiscoveryEnabled;
      }
    }

    const nextWeights: ScoringWeightsConfig = { ...before.scoringWeights };
    if (patch.scoringWeights) {
      const w = patch.scoringWeights;
      for (const k of ['authorityMax', 'holderMax', 'deployerMax', 'momentumMax', 'freshnessMax'] as const) {
        if (typeof w[k] === 'number' && Number.isFinite(w[k])) {
          nextWeights[k] = Math.max(0, Math.min(60, Math.round(w[k]!)));
        }
      }
    }

    const patchMap = new Map((patch.providerTunings || []).map((p) => [p.id, p]));
    const nextProviders = before.providerTunings.map((p) => {
      const u = patchMap.get(p.id);
      if (!u) return { ...p, blockedMethods: [...p.blockedMethods] };
      return {
        ...p,
        ...(u.role ? { role: u.role } : {}),
        ...(typeof u.priorityWeight === 'number'
          ? { priorityWeight: Math.max(1, Math.min(100, Math.round(u.priorityWeight))) }
          : {}),
        ...(typeof u.rpsLimit === 'number' ? { rpsLimit: Math.max(1, Math.round(u.rpsLimit)) } : {}),
        ...(typeof u.hardBudgetCutoffPct === 'number'
          ? { hardBudgetCutoffPct: Math.max(10, Math.min(100, Math.round(u.hardBudgetCutoffPct))) }
          : {}),
        ...(typeof u.enabled === 'boolean' ? { enabled: u.enabled } : {}),
        blockedMethods: Array.isArray(u.blockedMethods)
          ? u.blockedMethods.map(String).filter(Boolean)
          : [...p.blockedMethods],
      };
    });

    return {
      routerConfig: nextRouter,
      providerTunings: nextProviders,
      scoringWeights: nextWeights,
    };
  }

  previewPatch(
    before: SystemConfigSnapshot,
    after: SystemConfigSnapshot,
    assets: AssetIntelligence[]
  ): PatchPreviewResult {
    const diffLines = buildConfigDiffLines(before, after);
    const warnings: string[] = [];

    const enabledCount = after.providerTunings.filter((p) => p.enabled).length;
    if (after.providerTunings.length > 0 && enabledCount === 0) {
      warnings.push('All RPC pool nodes would be disabled — live reads and audits will fail.');
    }
    const weightSum =
      after.scoringWeights.authorityMax +
      after.scoringWeights.holderMax +
      after.scoringWeights.deployerMax +
      after.scoringWeights.momentumMax +
      after.scoringWeights.freshnessMax;
    if (weightSum !== 100) {
      warnings.push(`Scoring weights total ${weightSum} (recommended: 100).`);
    }

    const scoringImpact = assets.slice(0, 12).map((a) => {
      const projected = projectAssetScoreWithWeights(a, after.scoringWeights);
      return {
        assetId: a.asset_id,
        symbol: a.symbol,
        currentScore: a.composite_score,
        projectedScore: projected,
        delta: projected - a.composite_score,
      };
    });
    const avgScoreDelta =
      scoringImpact.length > 0
        ? Number(
            (scoringImpact.reduce((s, x) => s + x.delta, 0) / scoringImpact.length).toFixed(1)
          )
        : 0;

    return {
      diffLines,
      affectedProviders: diffLines.filter((d) => d.path.startsWith('provider.')).length,
      routerChanged: diffLines.some((d) => d.path.startsWith('router.')),
      scoringImpact,
      avgScoreDelta,
      warnings,
    };
  }

  saveAppliedPatch(params: {
    title: string;
    reason: string;
    actor: AuditActor;
    beforeSnapshot: SystemConfigSnapshot;
    afterSnapshot: SystemConfigSnapshot;
  }): ConfigPatchRecord {
    const diffLines = buildConfigDiffLines(params.beforeSnapshot, params.afterSnapshot);
    this.state.scoringWeights = { ...params.afterSnapshot.scoringWeights };
    const record: ConfigPatchRecord = {
      id: `pch_${crypto.randomUUID().slice(0, 8)}`,
      version: this.state.nextVersion++,
      title: params.title.slice(0, 80) || 'Configuration Patch',
      reason: params.reason.slice(0, 240) || 'Operator update',
      actor: params.actor,
      createdAtMs: Date.now(),
      rolledBackAtMs: null,
      beforeSnapshot: params.beforeSnapshot,
      afterSnapshot: params.afterSnapshot,
      diffLines,
    };
    this.state.patches.unshift(record);
    if (this.state.patches.length > MAX_PATCH_HISTORY) {
      this.state.patches.length = MAX_PATCH_HISTORY;
    }
    this.record({
      actor: params.actor,
      category: 'PATCH',
      action: `APPLY_PATCH_V${record.version}`,
      target: record.title,
      reason: record.reason,
      before: { diffCount: diffLines.length, routerPolicy: params.beforeSnapshot.routerConfig.policy },
      after: { patchId: record.id, routerPolicy: params.afterSnapshot.routerConfig.policy, changes: diffLines.slice(0, 8) },
    });
    this.scheduleSave();
    return record;
  }

  markPatchRolledBack(patchId: string, actor: AuditActor = 'OPERATOR'): ConfigPatchRecord | null {
    const found = this.state.patches.find((p) => p.id === patchId);
    if (!found) return null;
    found.rolledBackAtMs = Date.now();
    this.state.scoringWeights = { ...found.beforeSnapshot.scoringWeights };
    this.record({
      actor,
      category: 'PATCH',
      action: `ROLLBACK_PATCH_V${found.version}`,
      target: found.title,
      reason: `Reverted patch ${found.id} to previous snapshot`,
      before: { policy: found.afterSnapshot.routerConfig.policy },
      after: { policy: found.beforeSnapshot.routerConfig.policy },
    });
    this.scheduleSave();
    return found;
  }

  // --- Layered Asset Overrides ---
  listOverrides(): AssetOverrideRecord[] {
    return [...this.state.overrides].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  upsertOverride(input: {
    assetId: string;
    symbolOverride?: string | null;
    nameOverride?: string | null;
    flag: AssetOverrideFlag;
    note: string;
    actor?: AuditActor;
  }): { ok: true; record: AssetOverrideRecord } | { ok: false; error: string } {
    const cleanMint = input.assetId.trim();
    if (!isValidSolanaAddress(cleanMint)) {
      return { ok: false, error: 'Enter a valid Solana base58 mint address.' };
    }
    const existing = this.state.overrides.find((o) => o.assetId === cleanMint);
    const record: AssetOverrideRecord = {
      assetId: cleanMint,
      symbolOverride: input.symbolOverride?.trim() || null,
      nameOverride: input.nameOverride?.trim() || null,
      flag: input.flag,
      note: input.note.trim().slice(0, 240),
      updatedAtMs: Date.now(),
      updatedBy: input.actor || 'OPERATOR',
    };
    this.state.overrides = [
      record,
      ...this.state.overrides.filter((o) => o.assetId !== cleanMint),
    ];
    this.record({
      actor: input.actor || 'OPERATOR',
      category: 'OVERRIDE',
      action: existing ? 'UPDATE_ASSET_OVERRIDE' : 'CREATE_ASSET_OVERRIDE',
      target: cleanMint,
      reason: record.note || `Flagged as ${record.flag}`,
      before: existing ? { flag: existing.flag, symbol: existing.symbolOverride } : null,
      after: { flag: record.flag, symbol: record.symbolOverride },
    });
    this.scheduleSave();
    return { ok: true, record };
  }

  deleteOverride(assetId: string, actor: AuditActor = 'OPERATOR'): boolean {
    const prev = this.state.overrides.find((o) => o.assetId === assetId);
    if (!prev) return false;
    this.state.overrides = this.state.overrides.filter((o) => o.assetId !== assetId);
    this.record({
      actor,
      category: 'OVERRIDE',
      action: 'DELETE_ASSET_OVERRIDE',
      target: assetId,
      reason: `Removed ${prev.flag} override`,
      before: { flag: prev.flag, note: prev.note },
      after: null,
    });
    this.scheduleSave();
    return true;
  }

  // --- Live System Integrity Audit ---
  async runIntegrityAudit(params: {
    router: MultiRpcRouter;
    repo: StorageRepository;
    vaultLocked: boolean;
  }): Promise<IntegrityAuditReport> {
    const { router, repo, vaultLocked } = params;
    const findings: IntegrityFinding[] = [];
    const telemetry = router.getTelemetry();
    const { tipSlot } = router.getConsensus();
    const [assets, tenants, webhookSubs, deliveries] = await Promise.all([
      repo.listAssetIntelligence({ limit: 150 }),
      repo.listTenants(),
      repo.listWebhookSubscriptions(),
      repo.listWebhookDeliveries(100),
    ]);

    // 1. RPC Pool checks
    const enabledNodes = telemetry.filter((t) => t.enabled);
    const commercialNodes = enabledNodes.filter((t) => !t.isPublicDiagnosticOnly);
    const openBreakers = enabledNodes.filter((t) => t.circuitState !== 'CLOSED');
    const slowNodes = enabledNodes.filter(
      (t) => t.lastLatencyMs !== null && t.lastLatencyMs > 500
    );

    if (enabledNodes.length === 0) {
      findings.push({
        id: 'rpc-none-enabled',
        severity: 'CRITICAL',
        area: 'RPC_POOL',
        title: 'No RPC pool nodes enabled',
        detail: 'Enable at least one RPC endpoint in RPC Pool & Vault to resume live reads.',
      });
    } else if (commercialNodes.length === 0) {
      findings.push({
        id: 'rpc-public-only',
        severity: 'WARNING',
        area: 'RPC_POOL',
        title: 'Running on public diagnostic backups only',
        detail: `${enabledNodes.length} public backup node(s) active (RPC #9/#10). Add dedicated commercial keys before heavy production traffic.`,
        fixAction: 'AUTO_TUNE_POOL',
        fixLabel: 'Auto-Tune Pool',
      });
    } else {
      findings.push({
        id: 'rpc-commercial-ok',
        severity: 'PASS',
        area: 'RPC_POOL',
        title: `${commercialNodes.length} commercial RPC node(s) active`,
        detail: `Quorum tip slot ${tipSlot.toLocaleString()} across ${enabledNodes.length} enabled endpoint(s).`,
      });
    }

    if (openBreakers.length > 0) {
      findings.push({
        id: 'rpc-open-breakers',
        severity: 'CRITICAL',
        area: 'RPC_POOL',
        title: `${openBreakers.length} circuit breaker(s) open`,
        detail: `Affected: ${openBreakers.map((b) => b.label).join(', ')}`,
        fixAction: 'RESET_BREAKERS',
        fixLabel: 'Reset Breakers',
      });
    }

    if (slowNodes.length > 0) {
      findings.push({
        id: 'rpc-slow-latency',
        severity: 'WARNING',
        area: 'RPC_POOL',
        title: `${slowNodes.length} slow RPC node(s) > 500 ms`,
        detail: slowNodes.map((s) => `${s.label} (${s.lastLatencyMs} ms)`).join(', '),
        fixAction: 'AUTO_TUNE_POOL',
        fixLabel: 'Auto-Tune Pool',
      });
    }

    // 2. Data Integrity & Oracle Conflict checks
    const staleAssets = assets.filter(
      (a) => tipSlot > 0 && a.slot_indexed > 0 && tipSlot - a.slot_indexed > 150
    );
    const conflictAssets = assets.filter((a) => {
      const ext = a.protocol_meta?.external_enrichment as any;
      if (!ext) return false;
      const onChainClean = a.mint_authority_revoked && a.freeze_authority_revoked;
      return (
        (onChainClean && ext.rugCheck?.rugged) ||
        (a.mint_authority_revoked && ext.goPlus?.mintable) ||
        (a.freeze_authority_revoked && ext.goPlus?.freezable)
      );
    });
    const missingHolders = assets.filter((a) => a.holder_sample_count === 0);

    if (conflictAssets.length > 0) {
      findings.push({
        id: 'data-oracle-conflict',
        severity: 'CRITICAL',
        area: 'DATA_INTEGRITY',
        title: `${conflictAssets.length} oracle safety conflict(s) detected`,
        detail: `On-chain flags disagree with RugCheck/GoPlus on: ${conflictAssets.map((c) => c.symbol).join(', ')}. Review and attach a manual override if needed.`,
        fixAction: 'RECONCILE_ASSETS',
        fixLabel: 'Reconcile Now',
      });
    } else if (assets.length > 0) {
      findings.push({
        id: 'data-no-conflicts',
        severity: 'PASS',
        area: 'DATA_INTEGRITY',
        title: 'No oracle safety conflicts detected',
        detail: `Checked ${assets.length} indexed asset(s) against live external forensics.`,
      });
    }

    if (staleAssets.length > 0) {
      findings.push({
        id: 'data-stale-assets',
        severity: 'INFO',
        area: 'DATA_INTEGRITY',
        title: `${staleAssets.length} asset(s) lag > 150 slots behind tip`,
        detail: `Reconcile finalized state to refresh: ${staleAssets.slice(0, 5).map((a) => a.symbol).join(', ')}.`,
        fixAction: 'RECONCILE_ASSETS',
        fixLabel: 'Reconcile Now',
      });
    }

    if (missingHolders.length > 0) {
      findings.push({
        id: 'data-missing-holders',
        severity: 'INFO',
        area: 'DATA_INTEGRITY',
        title: `${missingHolders.length} high-supply mint(s) missing largest-account samples`,
        detail: 'Public RPCs throttle getTokenLargestAccounts on very popular mints; add a commercial RPC for full holder curves.',
      });
    }

    // 3. Security & Secrets posture
    if (config.vaultMasterKeyIsEphemeral) {
      findings.push({
        id: 'sec-ephemeral-key',
        severity: 'WARNING',
        area: 'SECURITY',
        title: 'Ephemeral VAULT_MASTER_KEY in use',
        detail: 'Set a persistent VAULT_MASTER_KEY environment secret before storing long-lived commercial keys across restarts.',
      });
    } else {
      findings.push({
        id: 'sec-persistent-key',
        severity: 'PASS',
        area: 'SECURITY',
        title: 'Persistent VAULT_MASTER_KEY configured',
        detail: 'Encrypted vault payloads stay decryptable across restarts.',
      });
    }

    if (vaultLocked) {
      findings.push({
        id: 'sec-vault-locked',
        severity: 'INFO',
        area: 'SECURITY',
        title: 'Runtime vault is locked',
        detail: 'Commercial secrets are wiped from RAM until unlocked.',
      });
    }

    if (this.state.patches.length === 0) {
      findings.push({
        id: 'sec-no-baseline',
        severity: 'INFO',
        area: 'SECURITY',
        title: 'No config baseline snapshot saved yet',
        detail: 'Capture a clean baseline patch snapshot so future changes can always roll back in 1 click.',
        fixAction: 'SNAPSHOT_BASELINE',
        fixLabel: 'Save Baseline',
      });
    }

    // 4. Gateway & Webhooks checks
    const lowCreditTenants = tenants.filter((t) => t.credits_remaining < 2500);
    if (lowCreditTenants.length > 0) {
      findings.push({
        id: 'gw-low-credits',
        severity: 'WARNING',
        area: 'GATEWAY',
        title: `${lowCreditTenants.length} tenant(s) running low on credits`,
        detail: lowCreditTenants.map((t) => `${t.name} (${t.credits_remaining.toLocaleString()} cr)`).join(', '),
      });
    } else if (tenants.length > 0) {
      findings.push({
        id: 'gw-credits-ok',
        severity: 'PASS',
        area: 'GATEWAY',
        title: `${tenants.length} active tenant(s) have healthy credit balances`,
        detail: 'No imminent quota exhaustion detected.',
      });
    }

    const failedDeliveries = deliveries.filter((d) => !d.success);
    if (failedDeliveries.length > 0) {
      findings.push({
        id: 'gw-failed-webhooks',
        severity: 'WARNING',
        area: 'GATEWAY',
        title: `${failedDeliveries.length} failed webhook delivery attempt(s)`,
        detail: `Check subscriber endpoints (${webhookSubs.length} active subscription(s)).`,
      });
    }

    // 5. 42-Source Channel Readiness
    const activeUrls = new Set(router.listProviderEntries().map((e) => e.rawUrl.replace(/\/$/, '')));
    const sources = getAllSourceStatuses(activeUrls);
    const liveSources = sources.filter(
      (s) => s.status === 'ACTIVE_PUBLIC' || s.status === 'ENV_CONFIGURED' || s.status === 'VAULT_SEALED'
    );
    const lockedMissing = sources.filter((s) => s.status === 'LOCKED_ENV_MISSING');
    findings.push({
      id: 'ch-coverage',
      severity: 'INFO',
      area: 'CHANNELS',
      title: `${liveSources.length} / ${sources.length} signal sources currently live`,
      detail: `${lockedMissing.length} server-env-locked signer slot(s) unset; all no-key discovery & forensics feeds are active.`,
    });

    const criticalCount = findings.filter((f) => f.severity === 'CRITICAL').length;
    const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
    const infoCount = findings.filter((f) => f.severity === 'INFO').length;
    const passCount = findings.filter((f) => f.severity === 'PASS').length;

    const healthScore = Math.max(
      0,
      Math.min(100, 100 - criticalCount * 22 - warningCount * 8)
    );

    this.record({
      actor: 'OPERATOR',
      category: 'INDEXER',
      action: 'RUN_SYSTEM_AUDIT',
      target: 'SOL-MESH',
      reason: `Health ${healthScore}/100 (${criticalCount} critical, ${warningCount} warning, ${passCount} pass)`,
    });

    return {
      runAtMs: Date.now(),
      healthScore,
      criticalCount,
      warningCount,
      infoCount,
      passCount,
      findings,
    };
  }
}
