import React, { useEffect, useState } from 'react';
import {
  Copy,
  Download,
  Lock,
  Plus,
  Server,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import type {
  MeshSnapshot,
  ProviderCatalogEntry,
  ProviderRole,
  VaultBackupPayload,
} from '../../shared/types';
import { fmtCompact, fmtSlot, healthColorClass } from '../utils/format';
import {
  computeRecommendedRpcProfile,
  detectCatalogIdFromUrl,
  type EditableRpcField,
  type LiveProbeMetrics,
} from '../../shared/rpcAutoConfig';
import { DataSourceMatrixPanel } from './DataSourceMatrixPanel';
import { adminFetch } from '../utils/adminAuth';

interface Props {
  snapshot: MeshSnapshot | null;
  onRefresh: () => Promise<void>;
}

const ROLES: ProviderRole[] = [
  'PRIMARY_READ',
  'HEAVY_INDEX',
  'ARCHIVE',
  'FAILOVER_BURST',
  'YELLOWSTONE_GRPC',
];

export const RpcPoolVaultTab: React.FC<Props> = ({ snapshot, onRefresh }) => {
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [selectedCatId, setSelectedCatId] = useState<string>('helius');
  const [label, setLabel] = useState('');
  const [region, setRegion] = useState('us-east');
  const [role, setRole] = useState<ProviderRole>('PRIMARY_READ');
  const [tierPresetId, setTierPresetId] = useState('');
  const [rawUrl, setRawUrl] = useState('');
  const [rpsLimit, setRpsLimit] = useState(50);
  const [monthlyBudgetUnits, setMonthlyBudgetUnits] = useState(10_000_000);
  const [hardBudgetCutoffPct, setHardBudgetCutoffPct] = useState(85);
  const [priorityWeight, setPriorityWeight] = useState(50);
  const [blockedMethodsText, setBlockedMethodsText] = useState('');
  const [manualFields, setManualFields] = useState<Set<EditableRpcField>>(new Set());
  const [autoReason, setAutoReason] = useState<string>('');
  const [lastProbeMetrics, setLastProbeMetrics] = useState<LiveProbeMetrics | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Vault state
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [vaultJsonText, setVaultJsonText] = useState('');
  const [vaultMessage, setVaultMessage] = useState<string | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<{
    commercialNodeCount: number;
    publicFallbackCount: number;
    channelSecretCount: number;
    sealedCount: number;
  } | null>(null);
  const [lastExportManifest, setLastExportManifest] = useState<{
    commercialNodeCount: number;
    publicFallbackCount: number;
    channelSecretCount: number;
    includesRouterConfig: boolean;
    includesPaymentLinks: boolean;
    exportedProviderLabels: string[];
    exportedChannelIds: string[];
  } | null>(null);
  const [sourcesRefreshVersion, setSourcesRefreshVersion] = useState(0);
  const [autoTuningPool, setAutoTuningPool] = useState(false);
  const [poolTuneMsg, setPoolTuneMsg] = useState<string | null>(null);

  const loadVaultStatus = () => {
    adminFetch('/api/admin/vault/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setVaultStatus({
            commercialNodeCount: Number(d.commercialNodeCount ?? 0),
            publicFallbackCount: Number(d.publicFallbackCount ?? 0),
            channelSecretCount: Number(d.channelSecretCount ?? 0),
            sealedCount: Number(d.sealedCount ?? 0),
          });
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadVaultStatus();
  }, [snapshot?.providers?.length, snapshot?.vaultSealedCount, sourcesRefreshVersion]);

  const selectedCatalog = catalog.find((c) => c.id === selectedCatId) || catalog[0];

  const applyAutoProfile = (
    cat: ProviderCatalogEntry,
    opts?: {
      tierPresetId?: string;
      url?: string;
      probe?: LiveProbeMetrics | null;
      resetManual?: boolean;
      overrideManual?: Set<EditableRpcField>;
      roleOverride?: ProviderRole;
      regionOverride?: string;
    }
  ) => {
    const activeManual = opts?.resetManual ? new Set<EditableRpcField>() : opts?.overrideManual || manualFields;
    const profile = computeRecommendedRpcProfile({
      catalog: cat,
      tierPresetId: opts?.tierPresetId,
      url: opts?.url ?? rawUrl,
      existingProviders: snapshot?.providers || [],
      probe: opts?.probe !== undefined ? opts.probe : lastProbeMetrics,
      roleOverride: opts?.roleOverride ?? (activeManual.has('role') ? role : undefined),
      regionOverride: opts?.regionOverride ?? (activeManual.has('region') ? region : undefined),
    });

    setSelectedCatId(cat.id);
    setTierPresetId(profile.tierPresetId);
    if (opts?.resetManual || !activeManual.has('region')) setRegion(profile.region);
    if (opts?.resetManual || !activeManual.has('role')) setRole(profile.role);
    if (opts?.resetManual || !activeManual.has('rpsLimit')) setRpsLimit(profile.rpsLimit);
    if (opts?.resetManual || !activeManual.has('monthlyBudgetUnits')) {
      setMonthlyBudgetUnits(profile.monthlyBudgetUnits);
    }
    if (opts?.resetManual || !activeManual.has('hardBudgetCutoffPct')) {
      setHardBudgetCutoffPct(profile.hardBudgetCutoffPct);
    }
    if (opts?.resetManual || !activeManual.has('priorityWeight')) {
      setPriorityWeight(profile.priorityWeight);
    }
    if (opts?.resetManual || !activeManual.has('blockedMethods')) {
      setBlockedMethodsText(profile.blockedMethods.join(', '));
    }
    if (opts?.resetManual || !activeManual.has('label')) {
      setLabel(profile.label);
    }
    if (opts?.resetManual) {
      setManualFields(new Set());
    }
    setAutoReason(profile.reason);
  };

  const markManual = (field: EditableRpcField) => {
    setManualFields((prev) => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  };

  const applyCatalogDefaults = (cat: ProviderCatalogEntry) => {
    setLastProbeMetrics(null);
    setProbeResult(null);
    applyAutoProfile(cat, { resetManual: true, probe: null });
  };

  useEffect(() => {
    adminFetch('/api/admin/catalog')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.providers)) {
          setCatalog(d.providers);
          const first = d.providers[0];
          if (first) {
            applyAutoProfile(first, { resetManual: true, probe: null });
          }
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dynamically re-tune non-manual values if the active pool changes
  useEffect(() => {
    if (!selectedCatalog || manualFields.size > 0) return;
    applyAutoProfile(selectedCatalog, { tierPresetId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.providers?.length]);

  const handleUrlChange = (nextUrl: string) => {
    setRawUrl(nextUrl);
    if (!catalog.length) return;
    const detectedId = detectCatalogIdFromUrl(nextUrl, catalog);
    const targetCat = (detectedId && catalog.find((c) => c.id === detectedId)) || selectedCatalog;
    if (!targetCat) return;
    if (detectedId && detectedId !== selectedCatId) {
      setLastProbeMetrics(null);
      applyAutoProfile(targetCat, { url: nextUrl, probe: null, resetManual: false });
    } else if (nextUrl.trim().length > 10 && !manualFields.has('region')) {
      applyAutoProfile(targetCat, { url: nextUrl, tierPresetId });
    }
  };

  const handleTestUrl = async () => {
    if (!rawUrl.trim()) {
      setErrorMsg('Enter an HTTPS Solana RPC endpoint URL first.');
      return;
    }
    setTesting(true);
    setErrorMsg(null);
    setProbeResult(null);
    try {
      const res = await adminFetch('/api/admin/providers/probe-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: rawUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Probe failed');
      const metrics: LiveProbeMetrics = {
        ok: Boolean(data.ok),
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : null,
        slot: typeof data.slot === 'number' ? data.slot : null,
      };
      setLastProbeMetrics(metrics);
      if (data.ok && selectedCatalog) {
        applyAutoProfile(selectedCatalog, {
          url: rawUrl.trim(),
          tierPresetId,
          probe: metrics,
        });
      }
      setProbeResult(
        data.ok
          ? `Connected: slot ${fmtSlot(data.slot)} · core ${data.version || '?'} · health=${data.health} · ${data.latencyMs} ms — auto-tuned routing values from live latency`
          : `Failed: ${data.error}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Probe error');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawUrl.trim()) {
      setErrorMsg('RPC endpoint URL is required.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await adminFetch('/api/admin/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          catalogId: selectedCatId,
          tierPresetId,
          label: label.trim() || `${selectedCatalog?.shortName || 'RPC'} ${region}`,
          region,
          role,
          url: rawUrl.trim(),
          rpsLimit: Number(rpsLimit),
          monthlyBudgetUnits: Number(monthlyBudgetUnits),
          hardBudgetCutoffPct: Number(hardBudgetCutoffPct),
          priorityWeight: Number(priorityWeight),
          blockedMethods: blockedMethodsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Unable to save provider');
      setRawUrl('');
      setProbeResult(
        `Saved ${data.data.label} (${data.data.maskedUrl})${
          data.probe?.ok ? ` · live slot ${fmtSlot(data.probe.slot)} (${data.probe.latencyMs} ms)` : ''
        }`
      );
      setSourcesRefreshVersion((v) => v + 1);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProvider = async (id: string) => {
    await adminFetch(`/api/admin/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setSourcesRefreshVersion((v) => v + 1);
    await onRefresh();
  };

  const handleAutoTunePool = async () => {
    setAutoTuningPool(true);
    setPoolTuneMsg(null);
    try {
      const res = await adminFetch('/api/admin/providers/auto-tune', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Auto-tune failed');
      const summary = Array.isArray(data.updated)
        ? data.updated
            .map((u: any) => `${u.label}: ${u.rpsLimit} RPS · w${u.priorityWeight} (${u.latencyMs ?? '?'}ms)`)
            .join(' · ')
        : '';
      setPoolTuneMsg(`Re-tuned ${data.tunedCount} pool node(s) from live probes${summary ? ` — ${summary}` : ''}`);
      await onRefresh();
    } catch (err) {
      setPoolTuneMsg(err instanceof Error ? err.message : 'Unable to auto-tune pool');
    } finally {
      setAutoTuningPool(false);
    }
  };

  const triggerVaultDownload = (jsonText: string) => {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solmesh-vault-backup-${Date.now()}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  };

  const handleExportVault = async () => {
    if (vaultPassphrase.length < 6) {
      setVaultMessage('Enter a passphrase of at least 6 characters to seal backup.');
      return;
    }
    setVaultBusy(true);
    setVaultMessage(null);
    setLastExportManifest(null);
    try {
      const res = await adminFetch('/api/admin/vault/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: vaultPassphrase }),
      });
      const data = (await res.json()) as VaultBackupPayload & { message?: string };
      if (!res.ok) throw new Error(data.message || 'Export failed');
      const prettyJson = JSON.stringify(data, null, 2);
      setVaultJsonText(prettyJson);

      try {
        triggerVaultDownload(prettyJson);
      } catch {
        // Fallback: sealed JSON is already populated in the box below for copying or manual download
      }

      const commercialCount = data.commercialNodeCount ?? 0;
      const publicCount = data.publicFallbackCount ?? 0;
      const chCount = data.channelSecretCount ?? 0;
      setLastExportManifest({
        commercialNodeCount: commercialCount,
        publicFallbackCount: publicCount,
        channelSecretCount: chCount,
        includesRouterConfig: Boolean(data.includesRouterConfig),
        includesPaymentLinks: Boolean(data.includesPaymentLinks),
        exportedProviderLabels: data.exportedProviderLabels || [],
        exportedChannelIds: data.exportedChannelIds || [],
      });

      const parts = [
        `${commercialCount} commercial RPC(s)`,
        publicCount > 0 ? `${publicCount} public fallback(s)` : null,
        `${chCount} 42-source channel key(s)`,
        data.includesRouterConfig ? 'router config' : null,
        data.includesPaymentLinks ? 'Stripe payment links' : null,
      ].filter(Boolean);
      setVaultMessage(
        `Verified & sealed AES-256-GCM backup (${parts.join(' · ')}). File downloaded and loaded in the JSON box below.`
      );
      loadVaultStatus();
    } catch (err) {
      setVaultMessage(err instanceof Error ? err.message : 'Export error');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleCopyVaultJson = async () => {
    if (!vaultJsonText.trim()) return;
    try {
      await navigator.clipboard.writeText(vaultJsonText);
      setVaultMessage('Copied sealed backup JSON to clipboard.');
    } catch {
      setVaultMessage('Select the JSON box text manually and copy it.');
    }
  };

  const handleImportVault = async () => {
    if (!vaultJsonText.trim() || !vaultPassphrase) {
      setVaultMessage('Paste or upload a trench-os-vault-backup JSON file and enter passphrase.');
      return;
    }
    setVaultBusy(true);
    setVaultMessage(null);
    try {
      const backup = JSON.parse(vaultJsonText);
      const res = await adminFetch('/api/admin/vault/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup, passphrase: vaultPassphrase, autoMap: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Unlock failed');
      const restoredLabels: string[] = Array.isArray(data.mappedLabels)
        ? data.mappedLabels
        : data.mappedProviders || [];
      setVaultMessage(
        `Restored ${data.importedCount} RPC node(s) (${data.commercialRestoredCount ?? 0} commercial)${
          data.restoredChannelCount ? ` · ${data.restoredChannelCount} channel key(s)` : ''
        }${data.routerRestored ? ' · router config' : ''}${
          data.paymentLinksRestored ? ' · Stripe payment links' : ''
        }. Active: ${restoredLabels.join(', ') || 'none'}`
      );
      setSourcesRefreshVersion((v) => v + 1);
      await onRefresh();
    } catch (err) {
      setVaultMessage(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleLockVault = async () => {
    setVaultBusy(true);
    try {
      await adminFetch('/api/admin/vault/lock', { method: 'POST' });
      setVaultPassphrase('');
      setLastExportManifest(null);
      setVaultMessage('Vault locked and secret buffers wiped from server RAM.');
      setSourcesRefreshVersion((v) => v + 1);
      await onRefresh();
    } finally {
      setVaultBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setVaultJsonText(text);
      try {
        const parsed = JSON.parse(text) as Partial<VaultBackupPayload>;
        if (parsed?.format === 'trench-os-vault-backup') {
          const nodes = parsed.sealedCount ?? parsed.connectorIds?.length ?? 0;
          const channels = parsed.channelSecretCount ?? 0;
          setVaultMessage(
            `Loaded ${file.name} (${nodes} RPC node(s) · ${channels} channel key(s)). Enter passphrase and click Unlock & Map to Pool.`
          );
        }
      } catch {
        setVaultMessage(`Loaded ${file.name}. Verify valid JSON before unlocking.`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      {/* 12 Commercial Provider Templates */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#3A2449]">Commercial Solana RPC Registry</h2>
          <p className="text-xs text-[#6B527A] mt-0.5">
            Select any of the {catalog.length || 16} commercial infrastructure profiles (including Digital Energy, Helius, Chainstack, Vibe Station, Alchemy, QuickNode, Carbium, and FluxRPC) to configure routing weights, RPS ceilings, and budget cutoffs.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2.5">
          {catalog.map((cat) => {
            const active = cat.id === selectedCatId;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => applyCatalogDefaults(cat)}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F0F9FF] border-[#7DD3FC] text-[#3A2449]'
                    : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#5A3F6E] hover:border-[#7DD3FC]'
                }`}
              >
                <div className="text-xs font-semibold truncate">{cat.shortName}</div>
                <div className="text-[11px] font-mono text-[#6B527A] mt-1">
                  {cat.billingModel.replace(/_/g, ' ')}
                </div>
                <div className="text-[10px] text-[#7C5D8C] mt-1">
                  ${cat.estimatedCostPerMillionUnitsUsd}/M · {cat.defaultRpsLimit} RPS
                </div>
              </button>
            );
          })}
        </div>

        {selectedCatalog && (
          <form onSubmit={handleSaveProvider} className="mt-5 pt-5 border-t border-[#F9C6DC] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-[#3A2449]">{selectedCatalog.name}</span>
                <span className="text-[#7C5D8C] mx-2">·</span>
                <span className="text-[#6B527A]">{selectedCatalog.docsNote}</span>
              </div>
              <div className="text-[11px] font-mono text-[#6B527A]">
                {selectedCatalog.supportsYellowstoneGrpc ? 'gRPC ✓' : 'gRPC —'} ·{' '}
                {selectedCatalog.supportsArchive ? 'Archive ✓' : 'Archive —'} ·{' '}
                {selectedCatalog.supportsGetProgramAccounts ? 'GPA ✓' : 'GPA —'} ·{' '}
                {selectedCatalog.supportsStakedSend ? 'StakedSend ✓' : 'StakedSend —'}
              </div>
            </div>

            {autoReason && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#FFF5FA] border border-[#F9C6DC] text-[11px]">
                <div className="flex items-center gap-2 text-[#DB2777] font-mono min-w-0">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    Auto-selected: {autoReason}
                    {manualFields.size > 0 ? ` · ${manualFields.size} manual override${manualFields.size === 1 ? '' : 's'}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => applyAutoProfile(selectedCatalog, { resetManual: true })}
                  className="shrink-0 text-[11px] font-medium text-[#DB2777] hover:text-[#BE185D] underline underline-offset-2 cursor-pointer"
                >
                  Re-auto-tune
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Instance Label</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('label') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('label') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => {
                    markManual('label');
                    setLabel(e.target.value);
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  placeholder="helius-us-east"
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Region</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('region') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('region') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="text"
                  value={region}
                  onChange={(e) => {
                    const nextRegion = e.target.value;
                    const nextManual = new Set(manualFields);
                    nextManual.add('region');
                    setManualFields(nextManual);
                    setRegion(nextRegion);
                    applyAutoProfile(selectedCatalog, {
                      tierPresetId,
                      overrideManual: nextManual,
                      regionOverride: nextRegion,
                    });
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  placeholder="us-east"
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Role</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('role') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('role') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <select
                  value={role}
                  onChange={(e) => {
                    const nextRole = e.target.value as ProviderRole;
                    const nextManual = new Set(manualFields);
                    nextManual.add('role');
                    setManualFields(nextManual);
                    setRole(nextRole);
                    applyAutoProfile(selectedCatalog, {
                      tierPresetId,
                      overrideManual: nextManual,
                      roleOverride: nextRole,
                    });
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Tier Preset</span>
                  <span className="text-[10px] font-mono text-[#0284C7]">Auto</span>
                </div>
                <select
                  value={tierPresetId}
                  onChange={(e) => {
                    const nextTier = e.target.value;
                    setTierPresetId(nextTier);
                    applyAutoProfile(selectedCatalog, { tierPresetId: nextTier });
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                >
                  {selectedCatalog.tierPresets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
              <label className="block lg:col-span-2">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Endpoint URL (auto-detects provider &amp; region · sealed server-side)</span>
                  <span className="text-[10px] font-mono text-[#7C5D8C]">Secret</span>
                </div>
                <input
                  type="password"
                  value={rawUrl}
                  onChange={(e) => handleUrlChange(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  placeholder={selectedCatalog.endpointTemplate}
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>RPS Limit</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('rpsLimit') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('rpsLimit') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="number"
                  min={1}
                  value={rpsLimit}
                  onChange={(e) => {
                    markManual('rpsLimit');
                    setRpsLimit(Number(e.target.value));
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums focus:outline-none focus:border-[#EC4899]"
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Budget Cutoff (%)</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('hardBudgetCutoffPct') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('hardBudgetCutoffPct') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="number"
                  min={10}
                  max={100}
                  value={hardBudgetCutoffPct}
                  onChange={(e) => {
                    markManual('hardBudgetCutoffPct');
                    setHardBudgetCutoffPct(Number(e.target.value));
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums focus:outline-none focus:border-[#EC4899]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Monthly Unit Budget</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('monthlyBudgetUnits') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('monthlyBudgetUnits') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="number"
                  min={1000}
                  value={monthlyBudgetUnits}
                  onChange={(e) => {
                    markManual('monthlyBudgetUnits');
                    setMonthlyBudgetUnits(Number(e.target.value));
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums focus:outline-none focus:border-[#EC4899]"
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Priority Weight (1–100)</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('priorityWeight') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('priorityWeight') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={priorityWeight}
                  onChange={(e) => {
                    markManual('priorityWeight');
                    setPriorityWeight(Number(e.target.value));
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums focus:outline-none focus:border-[#EC4899]"
                />
              </label>

              <label className="block">
                <div className="flex items-center justify-between text-xs text-[#6B527A]">
                  <span>Blocked Methods (comma-separated)</span>
                  <span className={`text-[10px] font-mono ${manualFields.has('blockedMethods') ? 'text-amber-600' : 'text-[#0284C7]'}`}>
                    {manualFields.has('blockedMethods') ? 'Manual' : 'Auto'}
                  </span>
                </div>
                <input
                  type="text"
                  value={blockedMethodsText}
                  onChange={(e) => {
                    markManual('blockedMethods');
                    setBlockedMethodsText(e.target.value);
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  placeholder="Auto-filled from capabilities"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {saving ? 'Saving & Probing…' : 'Add to Commercial Pool'}
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestUrl()}
                className="px-4 py-2 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] disabled:opacity-50 cursor-pointer"
              >
                {testing ? 'Testing & Tuning…' : 'Run Live Connectivity Probe'}
              </button>
            </div>

            {errorMsg && <div className="text-xs text-rose-600 font-mono">{errorMsg}</div>}
            {probeResult && <div className="text-xs text-emerald-600 font-mono">{probeResult}</div>}
          </form>
        )}
      </section>

      {/* Active Pool Inventory */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F9C6DC] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-[#6B527A]" />
            <h3 className="text-sm font-semibold text-[#3A2449]">Configured RPC Pool Instances</h3>
          </div>
          <button
            type="button"
            disabled={autoTuningPool}
            onClick={() => void handleAutoTunePool()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium rounded-md border border-[#93D5FA] bg-[#F0F9FF] hover:bg-[#BAE6FD] text-[#DB2777] disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            {autoTuningPool ? 'Auto-Tuning Pool…' : 'Auto-Tune Pool from Live Probes'}
          </button>
        </div>
        {poolTuneMsg && (
          <div className="px-4 py-2 border-b border-[#F9C6DC] bg-[#FFF6FA] text-[11px] font-mono text-[#DB2777]">
            {poolTuneMsg}
          </div>
        )}
        <div className="divide-y divide-[#FCE0EC]">
          {(snapshot?.providers || []).map((p) => (
            <div key={p.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-medium text-[#3A2449]">
                  {p.label}{' '}
                  <span className="text-[#7C5D8C] font-mono ml-1">
                    {p.region} · {p.billingModel} · Priority {p.priorityWeight}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-[#6B527A] mt-0.5">
                  {p.maskedUrl} · {fmtCompact(p.monthlyBudgetUnits)} budget · cutoff {p.hardBudgetCutoffPct}%
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className={`font-mono ${healthColorClass(p.healthStatus)}`}>{p.healthStatus}</span>
                <button
                  type="button"
                  aria-label={`Remove ${p.label}`}
                  onClick={() => void handleDeleteProvider(p.id)}
                  className="p-1.5 rounded border border-[#F9C6DC] hover:border-[#EC4899] text-[#6B527A] hover:text-rose-700 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Full 42-Source Formulation Matrix */}
      <DataSourceMatrixPanel
        refreshVersion={sourcesRefreshVersion}
        onChanged={() => {
          loadVaultStatus();
          void onRefresh();
        }}
      />

      {/* AES-256-GCM Encrypted Vault */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#3A2449]">
              AES-256-GCM Encrypted Vault (scrypt KDF)
            </h3>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Seals your full RPC pool, Commercial Registry settings, 42-source channel keys, router config, and Stripe payment links into a self-verified{' '}
              <span className="font-mono text-[#5A3F6E]">trench-os-vault-backup</span> v1 file. All keys also persist encrypted across server restarts.
            </p>
          </div>
          <div className="text-xs font-mono text-[#5A3F6E]">
            Status:{' '}
            <span className={snapshot?.vaultLocked ? 'text-amber-600' : 'text-emerald-600'}>
              {snapshot?.vaultLocked ? 'LOCKED' : `UNLOCKED (${vaultStatus?.sealedCount ?? snapshot?.vaultSealedCount ?? 0} keys)`}
            </span>
          </div>
        </div>

        {vaultStatus && (
          <div className="flex flex-wrap items-center gap-3 px-3 py-2 rounded-lg bg-[#F4FAFF] border border-[#BCE3FA] text-[11px] font-mono text-[#4B315E]">
            <span className="font-sans font-semibold text-[#0369A1]">Ready to seal:</span>
            <span>{vaultStatus.commercialNodeCount} commercial RPC(s)</span>
            <span>·</span>
            <span>{vaultStatus.publicFallbackCount} public fallback(s)</span>
            <span>·</span>
            <span>{vaultStatus.channelSecretCount} channel key(s)</span>
            <span>·</span>
            <span>router config + payment links</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-3">
            <label className="block">
              <span className="text-xs text-[#6B527A]">Vault Passphrase</span>
              <input
                type="password"
                value={vaultPassphrase}
                onChange={(e) => setVaultPassphrase(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                placeholder="Min 6 characters"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={vaultBusy}
                onClick={() => void handleExportVault()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#3A2449] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export Sealed Backup
              </button>
              <button
                type="button"
                disabled={vaultBusy}
                onClick={() => void handleLockVault()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#FDA4C4] bg-[#FFF0F6] hover:bg-[#FFE4EF] text-rose-800 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock &amp; Wipe RAM
              </button>
            </div>

            {lastExportManifest && (
              <div className="p-3 rounded-lg bg-[#DCFCE7] border border-[#86EFAC] text-[11px] space-y-1">
                <div className="font-semibold text-[#15803D]">
                  Verified Export Manifest (Decrypt-Checked)
                </div>
                <div className="font-mono text-[#3A2449]">
                  RPC Nodes ({lastExportManifest.exportedProviderLabels.length}):{' '}
                  {lastExportManifest.exportedProviderLabels.join(', ') || 'none'}
                </div>
                <div className="font-mono text-[#3A2449]">
                  Channel Keys ({lastExportManifest.exportedChannelIds.length}):{' '}
                  {lastExportManifest.exportedChannelIds.join(', ') || 'none'}
                </div>
              </div>
            )}

            {(snapshot?.vaultRecognizedConnectors?.length || 0) > 0 && (
              <div className="text-xs text-[#6B527A] font-mono">
                Recognized connector IDs: {snapshot!.vaultRecognizedConnectors.join(', ')}
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-[#6B527A]">Sealed Vault JSON (Export Preview / Import)</span>
              <div className="flex items-center gap-3">
                {vaultJsonText.trim() && (
                  <>
                    <button
                      type="button"
                      onClick={() => triggerVaultDownload(vaultJsonText)}
                      className="inline-flex items-center gap-1 text-xs text-[#0284C7] hover:text-[#DB2777] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download .json</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyVaultJson()}
                      className="inline-flex items-center gap-1 text-xs text-[#DB2777] hover:text-[#BE185D] cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy JSON</span>
                    </button>
                  </>
                )}
                <label className="inline-flex items-center gap-1 text-xs text-[#0284C7] hover:text-[#DB2777] cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Load File</span>
                  <input type="file" accept=".json" onChange={handleFileUpload} className="sr-only" />
                </label>
              </div>
            </div>
            <textarea
              rows={4}
              value={vaultJsonText}
              onChange={(e) => setVaultJsonText(e.target.value)}
              placeholder='{"format":"trench-os-vault-backup","version":1,...}'
              className="w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#4B315E] focus:outline-none focus:border-[#EC4899]"
            />
            <button
              type="button"
              disabled={vaultBusy}
              onClick={() => void handleImportVault()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              Unlock &amp; Map to Pool
            </button>
          </div>
        </div>

        {vaultMessage && (
          <div className="text-xs font-mono text-[#DB2777] pt-2 border-t border-[#F9C6DC]">
            {vaultMessage}
          </div>
        )}
      </section>
    </div>
  );
};
