import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Eye,
  History,
  Info,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  Wrench,
} from 'lucide-react';
import { downloadAdminFile, adminFetch } from '../utils/adminAuth';
import type {
  AssetOverrideFlag,
  AssetOverrideRecord,
  AuditCategory,
  AuditFixAction,
  AuditLogEntry,
  ConfigPatchRecord,
  IntegrityAuditReport,
  PatchPreviewResult,
  ProviderTuningSnapshot,
  ScoringWeightsConfig,
  SystemConfigSnapshot,
} from '../../shared/auditTypes';
import type { MeshSnapshot, RoutingPolicy } from '../../shared/types';
import { fmtTime, shortAddr } from '../utils/format';

interface Props {
  snapshot: MeshSnapshot | null;
  onRefresh: () => Promise<void>;
}

const POLICIES: RoutingPolicy[] = [
  'SMART_BALANCED',
  'LOWEST_LATENCY',
  'CHEAPEST_PER_METHOD',
  'HEDGED_PARALLEL',
  'STRICT_PRIORITY',
];

const OVERRIDE_FLAGS: AssetOverrideFlag[] = ['VERIFIED', 'WATCH', 'SUSPICIOUS', 'RUG_CONFIRMED'];

const AUDIT_CATEGORIES: Array<'ALL' | AuditCategory> = [
  'ALL',
  'RPC_POOL',
  'ROUTER_CONFIG',
  'PATCH',
  'OVERRIDE',
  'INDEXER',
  'TENANT',
  'API_KEY',
  'WEBHOOK',
  'VAULT',
  'SOURCE_KEY',
];

function severityBadge(sev: string) {
  switch (sev) {
    case 'CRITICAL':
      return 'bg-[#FFE4EF] text-[#BE123C] border-[#FDA4C4]';
    case 'WARNING':
      return 'bg-[#FEF3C7] text-[#B45309] border-[#FCD34D]';
    case 'PASS':
      return 'bg-[#DCFCE7] text-[#15803D] border-[#86EFAC]';
    default:
      return 'bg-[#E0F2FE] text-[#0369A1] border-[#7DD3FC]';
  }
}

function flagBadge(flag: AssetOverrideFlag) {
  switch (flag) {
    case 'VERIFIED':
      return 'bg-[#DCFCE7] text-[#15803D] border-[#86EFAC]';
    case 'WATCH':
      return 'bg-[#E0F2FE] text-[#0369A1] border-[#7DD3FC]';
    case 'SUSPICIOUS':
      return 'bg-[#FEF3C7] text-[#B45309] border-[#FCD34D]';
    case 'RUG_CONFIRMED':
      return 'bg-[#FFE4EF] text-[#BE123C] border-[#FDA4C4]';
  }
}

export function AuditPatchesTab({ snapshot, onRefresh }: Props) {
  const [report, setReport] = useState<IntegrityAuditReport | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [patches, setPatches] = useState<ConfigPatchRecord[]>([]);
  const [currentSnap, setCurrentSnap] = useState<SystemConfigSnapshot | null>(null);
  const [draftPolicy, setDraftPolicy] = useState<RoutingPolicy>('SMART_BALANCED');
  const [draftDrift, setDraftDrift] = useState(4);
  const [draftHedge, setDraftHedge] = useState(180);
  const [draftWeights, setDraftWeights] = useState<ScoringWeightsConfig>({
    authorityMax: 30,
    holderMax: 25,
    deployerMax: 20,
    momentumMax: 15,
    freshnessMax: 10,
  });
  const [draftProviders, setDraftProviders] = useState<ProviderTuningSnapshot[]>([]);
  const [patchTitle, setPatchTitle] = useState('');
  const [patchReason, setPatchReason] = useState('');
  const [preview, setPreview] = useState<PatchPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applyLoading, setApplyLoading] = useState(false);
  const [rollbackId, setRollbackId] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);

  const [overrides, setOverrides] = useState<AssetOverrideRecord[]>([]);
  const [ovMint, setOvMint] = useState('');
  const [ovSymbol, setOvSymbol] = useState('');
  const [ovFlag, setOvFlag] = useState<AssetOverrideFlag>('VERIFIED');
  const [ovNote, setOvNote] = useState('');

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [catFilter, setCatFilter] = useState<'ALL' | AuditCategory>('ALL');
  const [actorFilter, setActorFilter] = useState('ALL');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const syncDraftFromSnapshot = useCallback((snap: SystemConfigSnapshot) => {
    setCurrentSnap(snap);
    setDraftPolicy(snap.routerConfig.policy);
    setDraftDrift(snap.routerConfig.maxSlotDrift);
    setDraftHedge(snap.routerConfig.hedgeDelayMs);
    setDraftWeights({ ...snap.scoringWeights });
    setDraftProviders(snap.providerTunings.map((p) => ({ ...p })));
  }, []);

  const loadAll = useCallback(async () => {
    const params = new URLSearchParams({ limit: '100' });
    if (catFilter !== 'ALL') params.set('category', catFilter);
    if (actorFilter !== 'ALL') params.set('actor', actorFilter);

    const [patchRes, ovRes, logRes] = await Promise.all([
      adminFetch('/api/admin/patches'),
      adminFetch('/api/admin/audit/overrides'),
      adminFetch(`/api/admin/audit/logs?${params.toString()}`),
    ]);
    if (patchRes.ok) {
      const pJson = await patchRes.json();
      setPatches(pJson.patches || []);
      if (pJson.currentSnapshot) {
        syncDraftFromSnapshot(pJson.currentSnapshot);
      }
    }
    if (ovRes.ok) {
      const oJson = await ovRes.json();
      setOverrides(oJson.data || []);
    }
    if (logRes.ok) {
      const lJson = await logRes.json();
      setLogs(lJson.data || []);
    }
  }, [actorFilter, catFilter, syncDraftFromSnapshot]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const showNotice = (msg: string) => {
    setErrorMsg(null);
    setFeedback(msg);
  };

  const runAudit = async () => {
    setAuditing(true);
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/admin/audit/run', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Audit failed');
      setReport(json.data);
      showNotice(`Integrity audit complete: ${json.data.healthScore}/100 health score.`);
      await loadAll();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setAuditing(false);
    }
  };

  const runQuickFix = async (findingId: string, action: AuditFixAction) => {
    setFixingId(findingId);
    setErrorMsg(null);
    try {
      if (action === 'AUTO_TUNE_POOL') {
        const res = await adminFetch('/api/admin/providers/auto-tune', { method: 'POST' });
        const json = await res.json();
        showNotice(`Auto-tuned ${json.tunedCount ?? 0} live RPC node(s).`);
      } else if (action === 'RESET_BREAKERS') {
        const openNodes = (snapshot?.providers || []).filter((p) => p.circuitState !== 'CLOSED');
        await Promise.all(
          openNodes.map((n) =>
            adminFetch(`/api/admin/providers/${encodeURIComponent(n.id)}/reset-breaker`, { method: 'POST' })
          )
        );
        showNotice(`Reset ${openNodes.length} open circuit breaker(s).`);
      } else if (action === 'RECONCILE_ASSETS') {
        await adminFetch('/api/admin/assets/reconcile', { method: 'POST' });
        showNotice('Reconciled stale indexed assets against finalized chain state.');
      } else if (action === 'SNAPSHOT_BASELINE') {
        await adminFetch('/api/admin/patches/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Baseline Snapshot',
            reason: 'Initial clean rollback checkpoint from Integrity Audit',
          }),
        });
        showNotice('Saved clean baseline patch snapshot.');
      }
      await onRefresh();
      await runAudit();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setFixingId(null);
    }
  };

  const buildPatchBody = () => ({
    routerConfig: {
      policy: draftPolicy,
      maxSlotDrift: Number(draftDrift),
      hedgeDelayMs: Number(draftHedge),
    },
    scoringWeights: draftWeights,
    providerTunings: draftProviders.map((p) => ({
      id: p.id,
      priorityWeight: Number(p.priorityWeight),
      rpsLimit: Number(p.rpsLimit),
      hardBudgetCutoffPct: Number(p.hardBudgetCutoffPct),
      enabled: p.enabled,
    })),
  });

  const handlePreviewPatch = async () => {
    setPreviewLoading(true);
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/admin/patches/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPatchBody()),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Preview failed');
      setPreview(json.data);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyPatch = async () => {
    setApplyLoading(true);
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/admin/patches/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...buildPatchBody(),
          title: patchTitle.trim() || 'Operator Tuning Patch',
          reason: patchReason.trim() || 'Applied from Audit & Patches console',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Failed to apply patch');
      setPreview(null);
      setPatchTitle('');
      setPatchReason('');
      showNotice(`Applied patch v${json.data.version}: ${json.data.title}`);
      await onRefresh();
      await loadAll();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setApplyLoading(false);
    }
  };

  const handleRollback = async (patch: ConfigPatchRecord) => {
    setRollbackId(patch.id);
    setErrorMsg(null);
    try {
      const res = await adminFetch(`/api/admin/patches/${encodeURIComponent(patch.id)}/rollback`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Rollback failed');
      setConfirmRollbackId(null);
      showNotice(`Rolled back patch v${patch.version} to previous configuration.`);
      await onRefresh();
      await loadAll();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setRollbackId(null);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/admin/audit/overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: ovMint.trim(),
          symbolOverride: ovSymbol.trim() || undefined,
          flag: ovFlag,
          note: ovNote.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Override rejected');
      setOvMint('');
      setOvSymbol('');
      setOvNote('');
      showNotice(`Saved ${json.data.flag} override for ${shortAddr(json.data.assetId)}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleDeleteOverride = async (assetId: string) => {
    await adminFetch(`/api/admin/audit/overrides/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
    showNotice(`Removed override for ${shortAddr(assetId)}.`);
    await loadAll();
  };

  const weightTotal =
    Number(draftWeights.authorityMax) +
    Number(draftWeights.holderMax) +
    Number(draftWeights.deployerMax) +
    Number(draftWeights.momentumMax) +
    Number(draftWeights.freshnessMax);

  return (
    <div className="space-y-6">
      {/* Top Cute Banner */}
      <section className="rounded-2xl bg-gradient-to-r from-[#FFE3F1] via-[#FFFFFF] to-[#DFF3FF] border-2 border-[#F9C6DC] p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-4">
          <img
            src="/src/assets/images/solmesh_kawaii_mascot_1797696118802.jpg"
            alt="SOL-MESH cloud kitty mascot"
            className="w-16 h-16 rounded-2xl object-cover border-2 border-[#F9C6DC] shadow-sm shrink-0"
          />
          <div>
            <h1 className="font-display text-xl font-bold text-[#3A2449] flex items-center gap-2">
              Audit &amp; Patches Control Room
              <Sparkles className="w-4 h-4 text-[#EC4899]" />
            </h1>
            <p className="text-xs text-[#6B527A] mt-0.5 max-w-2xl">
              Check live pool health, preview configuration patches with score projections, roll back in one click, pin asset flags, and export secret-redacted audit logs.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void runAudit()}
            disabled={auditing}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-60"
          >
            <ClipboardCheck className="w-4 h-4" />
            {auditing ? 'Scanning…' : 'Run System Audit'}
          </button>
          <button
            type="button"
            onClick={() => void downloadAdminFile('/api/admin/audit/logs/export', 'solmesh-audit-logs.ndjson')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-[#FFF0F7] border-2 border-[#BCE3FA] text-[#0284C7] text-xs font-bold transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export .NDJSON
          </button>
        </div>
      </section>

      {feedback && (
        <div className="rounded-xl bg-[#DCFCE7] border-2 border-[#86EFAC] px-4 py-2.5 text-xs font-semibold text-[#15803D] flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-[#15803D] underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl bg-[#FFE4EF] border-2 border-[#FDA4C4] px-4 py-2.5 text-xs font-semibold text-[#BE123C]">
          {errorMsg}
        </div>
      )}

      {/* 1. System Integrity Audit */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#3A2449] flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#EC4899]" />
              System Integrity Audit
            </h2>
            <p className="text-xs text-[#6B527A]">
              Scans RPC pool quorum, circuit breakers, oracle safety conflicts, stale slots, vault persistence, and tenant credit health.
            </p>
          </div>
          {report && (
            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-[10px] uppercase tracking-wider font-bold text-[#7C5D8C]">Health Score</div>
                <div className="font-display text-2xl font-bold text-[#DB2777] tabular-nums">
                  {report.healthScore}<span className="text-xs text-[#7C5D8C]">/100</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-bold">
                <span className="px-2 py-1 rounded-lg bg-[#FFE4EF] text-[#BE123C]">{report.criticalCount} Crit</span>
                <span className="px-2 py-1 rounded-lg bg-[#FEF3C7] text-[#B45309]">{report.warningCount} Warn</span>
                <span className="px-2 py-1 rounded-lg bg-[#DCFCE7] text-[#15803D]">{report.passCount} Pass</span>
              </div>
            </div>
          )}
        </div>

        {!report ? (
          <div className="rounded-xl bg-[#FFF6FA] border-2 border-dashed border-[#F9C6DC] py-8 px-4 text-center space-y-2">
            <p className="text-sm font-semibold text-[#3A2449]">Ready for a live health check</p>
            <p className="text-xs text-[#6B527A]">
              Click <span className="font-bold text-[#DB2777]">Run System Audit</span> to inspect your live RPC pool, oracle agreement, and security posture.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {report.findings.map((f) => (
              <div
                key={f.id}
                className="rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] p-3.5 flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${severityBadge(f.severity)}`}>
                      {f.severity}
                    </span>
                    <span className="text-[10px] font-mono text-[#7C5D8C]">{f.area}</span>
                  </div>
                  <div className="text-xs font-bold text-[#3A2449] flex items-center gap-1.5">
                    {f.severity === 'CRITICAL' && <AlertTriangle className="w-3.5 h-3.5 text-[#BE123C] shrink-0" />}
                    {f.severity === 'PASS' && <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0" />}
                    {f.severity === 'INFO' && <Info className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />}
                    <span className="truncate">{f.title}</span>
                  </div>
                  <p className="text-[11px] text-[#6B527A] leading-relaxed">{f.detail}</p>
                </div>
                {f.fixAction && (
                  <button
                    type="button"
                    disabled={fixingId === f.id}
                    onClick={() => void runQuickFix(f.id, f.fixAction!)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#E0F2FE] hover:bg-[#BAE6FD] border border-[#7DD3FC] text-[#0369A1] text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <Wrench className="w-3 h-3" />
                    {fixingId === f.id ? 'Fixing…' : f.fixLabel || 'Fix'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Versioned Config Patches (Dry-Run -> Apply -> Rollback) */}
      <section className="rounded-2xl bg-white border-2 border-[#BCE3FA] p-5 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#3A2449] flex items-center gap-2">
              <History className="w-4 h-4 text-[#0EA5E9]" />
              Versioned Config Patches
            </h2>
            <p className="text-xs text-[#6B527A]">
              Preview routing, node limit, and scoring weight changes before applying — every version keeps a 1-click rollback snapshot.
            </p>
          </div>
          {currentSnap && (
            <button
              type="button"
              onClick={() => {
                syncDraftFromSnapshot(currentSnap);
                setPreview(null);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0284C7] hover:underline cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Reset Draft to Live
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Router + Scoring Draft */}
          <div className="rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#0369A1]">Router Policy &amp; Guardrails</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6B527A]">Policy</span>
                <select
                  value={draftPolicy}
                  onChange={(e) => setDraftPolicy(e.target.value as RoutingPolicy)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
                >
                  {POLICIES.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6B527A]">Max Slot Drift</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={draftDrift}
                  onChange={(e) => setDraftDrift(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6B527A]">Hedge Delay (ms)</span>
                <input
                  type="number"
                  min={40}
                  max={2000}
                  value={draftHedge}
                  onChange={(e) => setDraftHedge(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
                />
              </label>
            </div>

            <div className="pt-2 border-t border-[#BCE3FA]/70 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">Scoring Weights</h3>
                <span className={`text-[11px] font-mono font-bold ${weightTotal === 100 ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                  Total: {weightTotal} / 100
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {(
                  [
                    ['authorityMax', 'Auth'],
                    ['holderMax', 'Holders'],
                    ['deployerMax', 'Deploy'],
                    ['momentumMax', 'Moment.'],
                    ['freshnessMax', 'Fresh'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="space-y-1">
                    <span className="text-[10px] font-bold text-[#6B527A]">{label}</span>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={draftWeights[key]}
                      onChange={(e) =>
                        setDraftWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                      }
                      className="w-full px-2 py-1 rounded-lg bg-white border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* Per-node tuning */}
          <div className="rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-4 space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">RPC Node Tunings</h3>
            {draftProviders.length === 0 ? (
              <p className="text-xs text-[#6B527A]">No active RPC nodes yet.</p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {draftProviders.map((p, idx) => (
                  <div
                    key={p.id}
                    className="rounded-lg bg-white border border-[#F9C6DC] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <label className="flex items-center gap-2 font-semibold text-[#3A2449] min-w-[130px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={(e) => {
                          const next = [...draftProviders];
                          next[idx] = { ...p, enabled: e.target.checked };
                          setDraftProviders(next);
                        }}
                        className="accent-[#EC4899]"
                      />
                      <span className="truncate">{p.label}</span>
                    </label>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <label className="flex items-center gap-1">
                        <span className="text-[#7C5D8C]">Wt</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={p.priorityWeight}
                          onChange={(e) => {
                            const next = [...draftProviders];
                            next[idx] = { ...p, priorityWeight: Number(e.target.value) };
                            setDraftProviders(next);
                          }}
                          className="w-12 px-1.5 py-0.5 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[#3A2449]"
                        />
                      </label>
                      <label className="flex items-center gap-1">
                        <span className="text-[#7C5D8C]">RPS</span>
                        <input
                          type="number"
                          min={1}
                          value={p.rpsLimit}
                          onChange={(e) => {
                            const next = [...draftProviders];
                            next[idx] = { ...p, rpsLimit: Number(e.target.value) };
                            setDraftProviders(next);
                          }}
                          className="w-12 px-1.5 py-0.5 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[#3A2449]"
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Patch Commit Bar */}
        <div className="flex flex-col md:flex-row items-stretch md:items-end gap-3 pt-1">
          <label className="flex-1 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Patch Title</span>
            <input
              type="text"
              placeholder="e.g. Tighten slot drift & favor authority safety"
              value={patchTitle}
              onChange={(e) => setPatchTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs text-[#3A2449] placeholder:text-[#A388B5] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <label className="flex-1 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Reason / Note</span>
            <input
              type="text"
              placeholder="Why are we making this change?"
              value={patchReason}
              onChange={(e) => setPatchReason(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs text-[#3A2449] placeholder:text-[#A388B5] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <button
            type="button"
            onClick={() => void handlePreviewPatch()}
            disabled={previewLoading}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#E0F2FE] hover:bg-[#BAE6FD] border-2 border-[#7DD3FC] text-[#0369A1] text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            <Eye className="w-3.5 h-3.5" />
            {previewLoading ? 'Diffing…' : 'Preview Patch'}
          </button>
          <button
            type="button"
            onClick={() => void handleApplyPatch()}
            disabled={applyLoading}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {applyLoading ? 'Applying…' : 'Apply Patch'}
          </button>
        </div>

        {/* Dry-Run Preview Drawer */}
        {preview && (
          <div className="rounded-xl bg-[#F4FAFF] border-2 border-[#7DD3FC] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-[#0369A1]">
                Dry-Run Preview · {preview.diffLines.length} change(s) · Avg Score Δ{' '}
                <span className="font-mono">{preview.avgScoreDelta >= 0 ? `+${preview.avgScoreDelta}` : preview.avgScoreDelta}</span>
              </div>
              <button type="button" onClick={() => setPreview(null)} className="text-[11px] font-bold text-[#0369A1] underline cursor-pointer">
                Close
              </button>
            </div>
            {preview.warnings.length > 0 && (
              <div className="rounded-lg bg-[#FEF3C7] border border-[#FCD34D] px-3 py-2 text-[11px] font-semibold text-[#B45309] space-y-1">
                {preview.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
              </div>
            )}
            {preview.diffLines.length === 0 ? (
              <p className="text-xs text-[#6B527A]">No differences from the live configuration.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[#BCE3FA] bg-white">
                <table className="w-full text-xs font-mono">
                  <thead className="bg-[#EAF6FF] text-[#0369A1] text-[10px] uppercase">
                    <tr>
                      <th className="text-left px-3 py-2">Setting</th>
                      <th className="text-left px-3 py-2">Before</th>
                      <th className="text-left px-3 py-2">After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.diffLines.map((d) => (
                      <tr key={d.path} className="border-t border-[#E0F2FE]">
                        <td className="px-3 py-1.5 font-semibold text-[#3A2449]">{d.path}</td>
                        <td className="px-3 py-1.5 text-[#BE123C]">{d.before}</td>
                        <td className="px-3 py-1.5 text-[#15803D]">{d.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {preview.scoringImpact.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {preview.scoringImpact.slice(0, 6).map((s) => (
                  <div key={s.assetId} className="px-2.5 py-1 rounded-lg bg-white border border-[#BCE3FA] text-[11px] font-mono">
                    <span className="font-bold text-[#3A2449]">{s.symbol}</span>{' '}
                    <span className="text-[#6B527A]">{s.currentScore} → {s.projectedScore}</span>{' '}
                    <span className={s.delta >= 0 ? 'text-[#15803D]' : 'text-[#BE123C]'}>
                      ({s.delta >= 0 ? `+${s.delta}` : s.delta})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Patch History */}
        <div className="space-y-2 pt-2 border-t border-[#E0F2FE]">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#6B527A]">Patch History ({patches.length})</h3>
          {patches.length === 0 ? (
            <p className="text-xs text-[#6B527A]">No versioned patches saved yet. Apply your first patch or save a baseline from the audit panel.</p>
          ) : (
            <div className="space-y-2">
              {patches.map((pch) => (
                <div
                  key={pch.id}
                  className="rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md bg-[#FFE3F1] text-[#DB2777] font-mono font-bold text-[10px]">
                        v{pch.version}
                      </span>
                      <span className="font-bold text-[#3A2449]">{pch.title}</span>
                      {pch.rolledBackAtMs && (
                        <span className="px-2 py-0.5 rounded-md bg-[#FEF3C7] text-[#B45309] font-bold text-[10px]">
                          ROLLED BACK
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#6B527A]">
                      {pch.reason} · {pch.diffLines.length} diff(s) · {fmtTime(pch.createdAtMs)}
                    </div>
                  </div>
                  {!pch.rolledBackAtMs && (
                    confirmRollbackId === pch.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={rollbackId === pch.id}
                          onClick={() => void handleRollback(pch)}
                          className="px-2.5 py-1 rounded-lg bg-[#BE123C] text-white text-[11px] font-bold cursor-pointer"
                        >
                          {rollbackId === pch.id ? 'Reverting…' : 'Confirm Rollback'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRollbackId(null)}
                          className="px-2 py-1 rounded-lg bg-white border border-[#F9C6DC] text-[#6B527A] text-[11px] font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRollbackId(pch.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-[#FFE3F1] border border-[#F9C6DC] text-[#DB2777] text-[11px] font-bold cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Rollback
                      </button>
                    )
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 3. Layered Asset Overrides */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] p-5 shadow-sm space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#3A2449] flex items-center gap-2">
            <Tag className="w-4 h-4 text-[#EC4899]" />
            Layered Asset Overrides
          </h2>
          <p className="text-xs text-[#6B527A]">
            Pin verified labels or risk flags on any Solana mint without overwriting raw on-chain records.
          </p>
        </div>

        <form onSubmit={(e) => void handleSaveOverride(e)} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
          <label className="md:col-span-4 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Solana Mint Address</span>
            <input
              type="text"
              required
              placeholder="Base58 mint address…"
              value={ovMint}
              onChange={(e) => setOvMint(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] placeholder:text-[#A388B5] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <label className="md:col-span-2 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Symbol (optional)</span>
            <input
              type="text"
              placeholder="e.g. JUP"
              value={ovSymbol}
              onChange={(e) => setOvSymbol(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs text-[#3A2449] placeholder:text-[#A388B5] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <label className="md:col-span-2 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Flag</span>
            <select
              value={ovFlag}
              onChange={(e) => setOvFlag(e.target.value as AssetOverrideFlag)}
              className="w-full px-2.5 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs font-bold text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
            >
              {OVERRIDE_FLAGS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <label className="md:col-span-3 space-y-1">
            <span className="text-[11px] font-bold text-[#6B527A]">Reason Note</span>
            <input
              type="text"
              placeholder="Manual review note"
              value={ovNote}
              onChange={(e) => setOvNote(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] text-xs text-[#3A2449] placeholder:text-[#A388B5] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <button
            type="submit"
            className="md:col-span-1 px-3 py-2 rounded-xl bg-[#0EA5E9] hover:bg-[#0284C7] text-white text-xs font-bold cursor-pointer"
          >
            Pin
          </button>
        </form>

        {overrides.length > 0 && (
          <div className="space-y-2">
            {overrides.map((ov) => (
              <div
                key={ov.assetId}
                className="rounded-xl bg-[#FFF9FC] border border-[#F9C6DC] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${flagBadge(ov.flag)}`}>
                    {ov.flag}
                  </span>
                  {ov.symbolOverride && <span className="font-bold text-[#3A2449]">{ov.symbolOverride}</span>}
                  <span className="font-mono text-[11px] text-[#6B527A]">{shortAddr(ov.assetId, 8, 6)}</span>
                  {ov.note && <span className="text-[#6B527A]">— {ov.note}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteOverride(ov.assetId)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#BE123C] hover:underline cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. Append-Only Secret-Redacted Audit Log */}
      <section className="rounded-2xl bg-white border-2 border-[#BCE3FA] p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#3A2449]">Append-Only Audit Log</h2>
            <p className="text-xs text-[#6B527A]">
              Every mutation is persisted locally with URLs, keys, and tokens automatically redacted.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by category"
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value as 'ALL' | AuditCategory)}
              className="px-2.5 py-1.5 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] text-xs font-semibold text-[#3A2449]"
            >
              {AUDIT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select
              aria-label="Filter by actor"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] text-xs font-semibold text-[#3A2449]"
            >
              <option value="ALL">All Actors</option>
              <option value="OPERATOR">OPERATOR</option>
              <option value="AUTO_TUNER">AUTO_TUNER</option>
              <option value="RECONCILER">RECONCILER</option>
              <option value="SYSTEM">SYSTEM</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#BCE3FA]">
          <table className="w-full text-xs">
            <thead className="bg-[#EAF6FF] text-[#0369A1] text-[10px] uppercase tracking-wider">
              <tr>
                <th className="text-left px-3 py-2">Time</th>
                <th className="text-left px-3 py-2">Actor</th>
                <th className="text-left px-3 py-2">Category</th>
                <th className="text-left px-3 py-2">Action</th>
                <th className="text-left px-3 py-2">Target</th>
                <th className="text-left px-3 py-2">Detail</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-[#6B527A]">
                    No audit entries match these filters yet. Run a system audit or apply a patch to start logging.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <React.Fragment key={l.id}>
                    <tr
                      onClick={() => setExpandedLogId(expandedLogId === l.id ? null : l.id)}
                      className="border-t border-[#E0F2FE] hover:bg-[#FFF6FA] cursor-pointer transition-colors"
                    >
                      <td className="px-3 py-2 font-mono text-[11px] text-[#6B527A] whitespace-nowrap">{fmtTime(l.timestampMs)}</td>
                      <td className="px-3 py-2 font-mono text-[10px] font-bold text-[#0284C7]">{l.actor}</td>
                      <td className="px-3 py-2">
                        <span className="px-1.5 py-0.5 rounded bg-[#FFE3F1] text-[#DB2777] text-[10px] font-bold">{l.category}</span>
                      </td>
                      <td className="px-3 py-2 font-mono font-semibold text-[#3A2449]">{l.action}</td>
                      <td className="px-3 py-2 text-[#3A2449] truncate max-w-[180px]">{l.target}</td>
                      <td className="px-3 py-2 text-[#6B527A] truncate max-w-[260px]">{l.reason || '—'}</td>
                    </tr>
                    {expandedLogId === l.id && (l.before || l.after) && (
                      <tr className="bg-[#FFF9FC] border-t border-[#F9C6DC]">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
                            <div>
                              <div className="text-[10px] font-bold text-[#BE123C] mb-1">BEFORE (REDACTED)</div>
                              <pre className="rounded-lg bg-white border border-[#F9C6DC] p-2 overflow-x-auto text-[#3A2449]">
                                {JSON.stringify(l.before, null, 2)}
                              </pre>
                            </div>
                            <div>
                              <div className="text-[10px] font-bold text-[#15803D] mb-1">AFTER (REDACTED)</div>
                              <pre className="rounded-lg bg-white border border-[#BCE3FA] p-2 overflow-x-auto text-[#3A2449]">
                                {JSON.stringify(l.after, null, 2)}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
