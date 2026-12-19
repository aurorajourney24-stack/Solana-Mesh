import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  KeyRound,
  Lock,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  SOURCE_CATEGORY_LABELS,
  type SourceCategory,
} from '../../shared/sourceRegistry';
import type { DataSourceStatusRecord } from '../../shared/types';
import { adminFetch } from '../utils/adminAuth';

const CATEGORY_ORDER: SourceCategory[] = [
  'RPC_POOL',
  'ON_CHAIN',
  'DEX_FORENSICS',
  'SOCIAL_NARRATIVE',
  'EXECUTION_MEV',
  'AI_ALERTS',
  'PUBLIC_DISCOVERY',
];

function statusLabel(status: DataSourceStatusRecord['status']) {
  switch (status) {
    case 'ACTIVE_PUBLIC':
      return { text: 'ACTIVE PUBLIC', cls: 'text-emerald-600' };
    case 'ENV_CONFIGURED':
      return { text: 'ENV KEY SET', cls: 'text-[#0284C7]' };
    case 'VAULT_SEALED':
      return { text: 'RAM VAULT', cls: 'text-[#DB2777]' };
    case 'LOCKED_ENV_MISSING':
      return { text: 'ENV LOCKED', cls: 'text-amber-600' };
    default:
      return { text: 'UNCONFIGURED', cls: 'text-[#7C5D8C]' };
  }
}

interface Props {
  refreshVersion?: number;
  onChanged?: () => void;
}

export const DataSourceMatrixPanel: React.FC<Props> = ({
  refreshVersion = 0,
  onChanged,
}) => {
  const [sources, setSources] = useState<DataSourceStatusRecord[]>([]);
  const [activeCategory, setActiveCategory] = useState<'ALL' | SourceCategory>('ALL');
  const [loading, setLoading] = useState(true);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [secretInput, setSecretInput] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const loadSources = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/sources');
      const json = await res.json();
      if (Array.isArray(json.data)) setSources(json.data);
    } catch {
      // Ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources, refreshVersion]);

  const handleProbe = async (source: DataSourceStatusRecord) => {
    setProbingId(source.id);
    setFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/sources/${encodeURIComponent(source.id)}/probe`, {
        method: 'POST',
      });
      const json = await res.json();
      const rec = json.data;
      setFeedback({
        ok: Boolean(rec?.ok),
        text: rec?.ok
          ? `${source.name}: ${rec.summary || 'Reachable'} (${rec.latencyMs} ms)`
          : `${source.name}: ${rec?.error || 'Unreachable'}`,
      });
      await loadSources();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Probe request failed.',
      });
    } finally {
      setProbingId(null);
    }
  };

  const handleSaveSecret = async (source: DataSourceStatusRecord) => {
    if (!secretInput.trim()) return;
    setFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/sources/${encodeURIComponent(source.id)}/secret`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: secretInput.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Unable to seal secret');
      if (Array.isArray(json.sources)) setSources(json.sources);
      setSecretInput('');
      setEditingId(null);
      setFeedback({
        ok: true,
        text: json.syncedToPool
          ? `Sealed encrypted key for ${source.name}, saved to disk, and synced to live RPC pool.`
          : `Sealed encrypted key for ${source.name} and saved to server vault (persists across restarts).`,
      });
      onChanged?.();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to seal secret.',
      });
    }
  };

  const handleDeleteSecret = async (source: DataSourceStatusRecord) => {
    const res = await adminFetch(`/api/admin/sources/${encodeURIComponent(source.id)}/secret`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (Array.isArray(json.sources)) setSources(json.sources);
    setFeedback({ ok: true, text: `Cleared encrypted key for ${source.name}.` });
    onChanged?.();
  };

  const filtered =
    activeCategory === 'ALL'
      ? sources
      : sources.filter((s) => s.category === activeCategory);

  const activePublicCount = sources.filter((s) => s.status === 'ACTIVE_PUBLIC').length;
  const configuredKeyCount = sources.filter(
    (s) => s.status === 'ENV_CONFIGURED' || s.status === 'VAULT_SEALED'
  ).length;
  const scoringCount = sources.filter((s) => s.usedInScoring).length;
  const lockedCount = sources.filter((s) => s.lockedEnvOnly).length;

  return (
    <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
      <div className="p-4 border-b border-[#F9C6DC] space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#3A2449]">
              Full Source &amp; Signal Formulation Matrix ({sources.length} Channels)
            </h3>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Tracks all 10 RPC slots, 9 on-chain feeds, 7 DEX/forensics oracles, 5 social channels, 4 execution/MEV relays, 2 AI governance slots, and 5 public discovery scrape feeds.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSources()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono tabular-nums">
          <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
            <div className="text-[11px] font-sans text-[#6B527A]">Total Channels</div>
            <div className="text-sm font-semibold text-[#3A2449] mt-0.5">{sources.length}</div>
          </div>
          <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
            <div className="text-[11px] font-sans text-[#6B527A]">Live Public Ready</div>
            <div className="text-sm font-semibold text-emerald-600 mt-0.5">{activePublicCount}</div>
          </div>
          <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
            <div className="text-[11px] font-sans text-[#6B527A]">Keyed Active</div>
            <div className="text-sm font-semibold text-[#0284C7] mt-0.5">{configuredKeyCount}</div>
          </div>
          <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
            <div className="text-[11px] font-sans text-[#6B527A]">In Score Formula</div>
            <div className="text-sm font-semibold text-[#3A2449] mt-0.5">{scoringCount}</div>
          </div>
          <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
            <div className="text-[11px] font-sans text-[#6B527A]">Server-Env Locked</div>
            <div className="text-sm font-semibold text-amber-600 mt-0.5">{lockedCount}</div>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setActiveCategory('ALL')}
            className={`px-2.5 py-1 text-[11px] font-medium rounded border cursor-pointer ${
              activeCategory === 'ALL'
                ? 'bg-[#E0F2FE] border-[#7DD3FC] text-[#DB2777]'
                : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#6B527A] hover:text-[#DB2777]'
            }`}
          >
            All ({sources.length})
          </button>
          {CATEGORY_ORDER.map((cat) => {
            const count = sources.filter((s) => s.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded border cursor-pointer ${
                  activeCategory === cat
                    ? 'bg-[#E0F2FE] border-[#7DD3FC] text-[#DB2777]'
                    : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#6B527A] hover:text-[#DB2777]'
                }`}
              >
                {SOURCE_CATEGORY_LABELS[cat]} ({count})
              </button>
            );
          })}
        </div>

        {feedback && (
          <div
            className={`text-xs font-mono px-3 py-2 rounded-md border ${
              feedback.ok
                ? 'border-[#86EFAC] bg-[#DCFCE7] text-emerald-700'
                : 'border-[#FDA4C4] bg-[#FFF0F6] text-rose-700'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead className="bg-[#F4FAFF] border-b border-[#F9C6DC] text-[11px] font-medium text-[#6B527A]">
            <tr>
              <th className="py-2.5 px-4">Channel &amp; Endpoint</th>
              <th className="py-2.5 px-3">Mode / Env</th>
              <th className="py-2.5 px-3">Formulation Role</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#FCE0EC] text-xs">
            {loading && sources.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-[#7C5D8C] font-mono">
                  Loading channel matrix…
                </td>
              </tr>
            ) : (
              filtered.map((s) => {
                const st = statusLabel(s.status);
                const canVault = Boolean(s.envVar && !s.lockedEnvOnly && s.authMode !== 'LOCAL_SIGNER');
                const isEditing = editingId === s.id;
                return (
                  <tr key={s.id} className="hover:bg-[#FFF6FA] align-top">
                    <td className="py-2.5 px-4 max-w-xs">
                      <div className="font-medium text-[#3A2449]">{s.name}</div>
                      <div className="text-[11px] font-mono text-[#7C5D8C] truncate mt-0.5">
                        {s.endpoint}
                      </div>
                      {s.lastProbeSummary && (
                        <div
                          className={`text-[10px] font-mono mt-0.5 ${
                            s.lastProbeOk ? 'text-emerald-600' : 'text-rose-600'
                          }`}
                        >
                          {s.lastProbeOk ? 'Last probe OK: ' : 'Last probe failed: '}
                          {s.lastProbeSummary}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      <div className="text-[#5A3F6E]">{s.authMode.replace(/_/g, ' ')}</div>
                      {s.envVar && (
                        <div className="text-[#7C5D8C] mt-0.5">{s.envVar}</div>
                      )}
                      {s.maskedHint && (
                        <div className="text-[#0284C7] mt-0.5">{s.maskedHint}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 max-w-xs">
                      <div className="text-[11px] font-mono text-[#5A3F6E]">
                        {s.formulationRole.replace(/_/g, ' ')}
                        {s.usedInScoring ? (
                          <span className="text-[#0284C7] ml-1.5">· In Score</span>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-[#6B527A] mt-0.5">
                        {s.formulationNote}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                      <span className={st.cls}>{st.text}</span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        {s.lockedEnvOnly ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-600 px-2 py-1 rounded border border-[#FDE68A] bg-[#FFFBEB]">
                            <Lock className="w-3 h-3" />
                            Env only
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={probingId === s.id}
                              onClick={() => void handleProbe(s)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] disabled:opacity-50 cursor-pointer"
                            >
                              <Activity className="w-3 h-3" />
                              {probingId === s.id ? '…' : 'Probe'}
                            </button>
                            {canVault && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(isEditing ? null : s.id);
                                  setSecretInput('');
                                }}
                                aria-label={`Configure key for ${s.name}`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#DB2777] cursor-pointer"
                              >
                                <KeyRound className="w-3 h-3" />
                                Key
                              </button>
                            )}
                            {s.status === 'VAULT_SEALED' && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteSecret(s)}
                                aria-label={`Clear runtime key for ${s.name}`}
                                className="p-1 rounded border border-[#F9C6DC] hover:border-[#EC4899] text-[#6B527A] hover:text-rose-700 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      {isEditing && (
                        <div className="mt-2 flex items-center justify-end gap-1.5">
                          <input
                            type="password"
                            value={secretInput}
                            onChange={(e) => setSecretInput(e.target.value)}
                            placeholder={`Paste ${s.envVar}`}
                            className="w-44 px-2 py-1 text-[11px] font-mono rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveSecret(s)}
                            className="px-2 py-1 text-[11px] font-medium rounded bg-[#EC4899] hover:bg-[#DB2777] text-white cursor-pointer"
                          >
                            Seal
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
