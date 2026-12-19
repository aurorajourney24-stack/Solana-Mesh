import React, { useState } from 'react';
import {
  Activity,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { MeshSnapshot, WaterfallEvent } from '../../shared/types';
import {
  fmtCompact,
  fmtMs,
  fmtSlot,
  fmtTime,
  fmtUsd,
  healthColorClass,
} from '../utils/format';
import { adminFetch } from '../utils/adminAuth';
import { FirestoreSyncPanel } from './FirestoreSyncPanel';

interface Props {
  snapshot: MeshSnapshot | null;
  waterfall: WaterfallEvent[];
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: string) => void;
}

const CHART_COLORS = ['#EC4899', '#0EA5E9', '#A855F7', '#F59E0B', '#10B981', '#38BDF8'];

export const MeshOverviewTab: React.FC<Props> = ({
  snapshot,
  waterfall,
  onRefresh,
  onNavigateTab,
}) => {
  const [probingId, setProbingId] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!snapshot) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm animate-pulse" />
      </div>
    );
  }

  const providers = snapshot.providers;
  const maxP95 = providers.length
    ? Math.max(...providers.filter((p) => p.enabled).map((p) => p.p95Ms || 0), 0)
    : 0;

  const latencySeries = snapshot.latencyHistory.map((pt) => ({
    label: pt.label,
    ...pt.byProvider,
  }));

  const cacheSeries = snapshot.latencyHistory.map((pt) => ({
    label: pt.label,
    cacheHits: pt.cacheHits,
    upstreamCalls: pt.upstreamCalls,
  }));

  const handleProbe = async (id: string) => {
    setProbingId(id);
    setFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/providers/${encodeURIComponent(id)}/probe`, {
        method: 'POST',
      });
      const data = await res.json();
      setFeedback(
        data.ok
          ? `Probed ${id}: slot ${fmtSlot(data.slot)} · ${data.latencyMs} ms · health=${data.health}`
          : `Probe failed for ${id}: ${data.error}`
      );
      await onRefresh();
    } finally {
      setProbingId(null);
    }
  };

  const handleResetBreaker = async (id: string) => {
    setResettingId(id);
    try {
      await adminFetch(`/api/admin/providers/${encodeURIComponent(id)}/reset-breaker`, {
        method: 'POST',
      });
      setFeedback(`Circuit breaker reset for ${id}.`);
      await onRefresh();
    } finally {
      setResettingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {!snapshot.hasCommercialProvider && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg bg-white border border-[#FCD34D]">
          <div className="flex items-start gap-2.5 text-sm text-amber-800">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Running on <span className="font-mono font-medium">PUBLIC_DIAGNOSTIC_ONLY</span> fallback
              (<span className="font-mono text-amber-700">api.mainnet-beta.solana.com</span>) to verify live mainnet connectivity. Add commercial endpoints in RPC Pool &amp; Vault for production throughput.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('pool')}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-[#FEF3C7] hover:bg-[#FDE68A] text-amber-800 border border-[#FCD34D] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Add Commercial RPC
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="text-xs text-[#6B527A]">Consensus Tip Slot</div>
          <div className="mt-1.5 text-xl font-mono font-semibold text-[#3A2449] tabular-nums">
            {fmtSlot(snapshot.tipSlot)}
          </div>
          <div className="mt-1 text-xs text-[#7C5D8C] font-mono tabular-nums">
            Median {fmtSlot(snapshot.medianSlot)}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="text-xs text-[#6B527A]">Mesh p95 Latency</div>
          <div className="mt-1.5 text-xl font-mono font-semibold text-[#0284C7] tabular-nums">
            {maxP95 > 0 ? fmtMs(maxP95) : '—'}
          </div>
          <div className="mt-1 text-xs text-[#7C5D8C]">
            Policy: {snapshot.routingConfig.policy.replace(/_/g, ' ')}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="text-xs text-[#6B527A]">Cache Hit Ratio</div>
          <div className="mt-1.5 text-xl font-mono font-semibold text-emerald-600 tabular-nums">
            {snapshot.cacheStats.hitRatePct.toFixed(1)}%
          </div>
          <div className="mt-1 text-xs text-[#7C5D8C] font-mono tabular-nums">
            {snapshot.cacheStats.hits} hits · Saved {fmtUsd(snapshot.cacheStats.estimatedUsdSaved, 4)}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="text-xs text-[#6B527A]">Requests / Min</div>
          <div className="mt-1.5 text-xl font-mono font-semibold text-[#3A2449] tabular-nums">
            {snapshot.requestsPerMinute.toLocaleString('en-US')}
          </div>
          <div className="mt-1 text-xs text-[#7C5D8C]">
            {snapshot.cacheStats.entries} LRU entries cached
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm col-span-2 lg:col-span-1">
          <div className="text-xs text-[#6B527A]">Active Error / 429 Rate</div>
          <div
            className={`mt-1.5 text-xl font-mono font-semibold tabular-nums ${
              snapshot.activeErrorRatePct > 5
                ? 'text-rose-600'
                : snapshot.activeErrorRatePct > 0
                  ? 'text-amber-600'
                  : 'text-emerald-600'
            }`}
          >
            {snapshot.activeErrorRatePct.toFixed(1)}%
          </div>
          <div className="mt-1 text-xs text-[#7C5D8C] tabular-nums">
            {snapshot.syncedProviderCount} / {snapshot.enabledProviderCount} synced nodes
          </div>
        </div>
      </div>

      {feedback && (
        <div className="px-4 py-2.5 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm text-xs font-mono text-[#DB2777]">
          {feedback}
        </div>
      )}

      {/* Provider Matrix Table */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#F9C6DC]">
          <div>
            <h2 className="text-sm font-semibold text-[#3A2449]">Live Provider Matrix</h2>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Slot drift threshold: {snapshot.routingConfig.maxSlotDrift} slots · Poll interval:{' '}
              {snapshot.routingConfig.slotPollIntervalMs / 1000}s
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#F9C6DC] text-xs font-medium text-[#6B527A] bg-[#F4FAFF]">
                <th className="py-2.5 px-4">Provider</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Region / Role</th>
                <th className="py-2.5 px-3 text-right">Current Slot</th>
                <th className="py-2.5 px-3 text-right">Drift</th>
                <th className="py-2.5 px-3 text-right">p50 / p95</th>
                <th className="py-2.5 px-3 min-w-[160px]">Monthly Quota</th>
                <th className="py-2.5 px-3">Breaker</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs">
              {providers.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-[#6B527A]">
                    No RPC providers configured yet. Open RPC Pool &amp; Vault to add one.
                  </td>
                </tr>
              ) : (
                providers.map((p) => {
                  const pct = Math.min(100, Math.max(0, p.quotaUtilizationPct));
                  const barColor =
                    pct >= p.hardBudgetCutoffPct
                      ? 'bg-rose-500'
                      : pct >= 70
                        ? 'bg-amber-500'
                        : 'bg-emerald-500';
                  return (
                    <tr key={p.id} className="hover:bg-[#FFF0F7] transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-medium text-[#3A2449]">{p.label}</div>
                        <div className="text-[11px] font-mono text-[#7C5D8C] truncate max-w-[240px]">
                          {p.maskedUrl}
                          {p.isPublicDiagnosticOnly && ' · Diagnostic Only'}
                        </div>
                      </td>
                      <td className={`py-3 px-3 font-mono font-medium ${healthColorClass(p.healthStatus)}`}>
                        {p.healthStatus}
                      </td>
                      <td className="py-3 px-3 text-[#5A3F6E]">
                        {p.region} <span className="text-[#9678A8]">·</span>{' '}
                        <span className="text-[#6B527A]">{p.role.replace(/_/g, ' ')}</span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-[#4B315E]">
                        {fmtSlot(p.currentSlot)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums ${
                          p.slotDrift !== null && p.slotDrift > snapshot.routingConfig.maxSlotDrift
                            ? 'text-amber-600'
                            : 'text-[#5A3F6E]'
                        }`}
                      >
                        {p.slotDrift !== null ? `${p.slotDrift} slots` : '—'}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-[#4B315E]">
                        {p.p50Ms ? `${p.p50Ms}` : '—'} / {p.p95Ms ? `${p.p95Ms} ms` : '—'}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center justify-between text-[11px] font-mono text-[#6B527A] mb-1 tabular-nums">
                          <span>{fmtCompact(p.usedUnitsMonth)} / {fmtCompact(p.monthlyBudgetUnits)}</span>
                          <span>{pct.toFixed(1)}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[#FFF6FA] overflow-hidden border border-[#F9C6DC]">
                          <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td
                        className={`py-3 px-3 font-mono ${
                          p.circuitState === 'OPEN'
                            ? 'text-rose-600'
                            : p.circuitState === 'HALF_OPEN'
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                        }`}
                      >
                        {p.circuitState}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={probingId === p.id}
                            onClick={() => void handleProbe(p.id)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#DB2777] disabled:opacity-50 cursor-pointer"
                          >
                            {probingId === p.id ? 'Probing…' : 'Probe Now'}
                          </button>
                          {p.circuitState !== 'CLOSED' && (
                            <button
                              type="button"
                              disabled={resettingId === p.id}
                              onClick={() => void handleResetBreaker(p.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-[#FCD34D] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-amber-800 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reset
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recharts Visualizations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#3A2449]">Rolling Provider Latency</h3>
              <p className="text-xs text-[#6B527A]">Live measured getSlot round-trip (ms)</p>
            </div>
            <Activity className="w-4 h-4 text-[#0284C7]" />
          </div>
          <div className="h-56">
            {latencySeries.length < 2 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#7C5D8C] font-mono">
                Collecting live slot poll samples…
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={latencySeries}>
                  <CartesianGrid stroke="#F9C6DC" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: '#7C5D8C', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#7C5D8C', fontSize: 11 }} unit="ms" width={48} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '2px solid #F9C6DC', borderRadius: '12px', color: '#3A2449',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono, monospace',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  {providers.map((p, idx) => (
                    <Line
                      key={p.id}
                      type="monotone"
                      dataKey={p.id}
                      name={p.label}
                      stroke={CHART_COLORS[idx % CHART_COLORS.length]}
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#3A2449]">Cache Hits vs. Upstream Calls</h3>
              <p className="text-xs text-[#6B527A]">
                LRU ROI: {fmtCompact(snapshot.cacheStats.upstreamUnitsSaved)} units avoided
              </p>
            </div>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="h-56">
            {cacheSeries.length < 2 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#7C5D8C] font-mono">
                Audit a mint or run an API query to see cache vs. upstream traffic…
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={cacheSeries}>
                  <CartesianGrid stroke="#F9C6DC" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: '#7C5D8C', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#7C5D8C', fontSize: 11 }} width={36} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '2px solid #F9C6DC', borderRadius: '12px', color: '#3A2449',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono, monospace',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Area
                    type="monotone"
                    dataKey="cacheHits"
                    name="Cache Hits"
                    stackId="1"
                    stroke="#38BDF8"
                    fill="#38BDF8"
                    fillOpacity={0.25}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="upstreamCalls"
                    name="Upstream Calls"
                    stackId="1"
                    stroke="#EC4899"
                    fill="#EC4899"
                    fillOpacity={0.25}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Live Request Waterfall */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#F9C6DC]">
          <div>
            <h3 className="text-sm font-semibold text-[#3A2449]">Live Request Waterfall</h3>
            <p className="text-xs text-[#6B527A]">Real-time WebSocket stream of JSON-RPC and probe calls</p>
          </div>
          <span className="text-xs font-mono text-[#6B527A] tabular-nums">
            {waterfall.length} recent events
          </span>
        </div>
        <div className="overflow-x-auto max-h-72">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#F4FAFF] border-b border-[#F9C6DC] text-[11px] font-medium text-[#6B527A]">
              <tr>
                <th className="py-2 px-4">Time</th>
                <th className="py-2 px-3">Source</th>
                <th className="py-2 px-3">Method</th>
                <th className="py-2 px-3">Provider</th>
                <th className="py-2 px-3 text-right">Slot</th>
                <th className="py-2 px-3 text-right">Latency</th>
                <th className="py-2 px-3">Cache</th>
                <th className="py-2 px-3 text-right">Units</th>
                <th className="py-2 px-4 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs font-mono">
              {waterfall.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-[#7C5D8C]">
                    Waiting for live RPC probes, audits, or API requests…
                  </td>
                </tr>
              ) : (
                waterfall.slice(0, 35).map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#FFF6FA]">
                    <td className="py-2 px-4 text-[#6B527A] tabular-nums">{fmtTime(ev.timestampMs)}</td>
                    <td className="py-2 px-3 text-[#5A3F6E]">{ev.source}</td>
                    <td className="py-2 px-3 text-[#3A2449]">{ev.method}</td>
                    <td className="py-2 px-3 text-[#5A3F6E] truncate max-w-[160px]">{ev.providerLabel}</td>
                    <td className="py-2 px-3 text-right text-[#5A3F6E] tabular-nums">{fmtSlot(ev.slot)}</td>
                    <td className="py-2 px-3 text-right text-[#DB2777] tabular-nums">{ev.latencyMs} ms</td>
                    <td
                      className={`py-2 px-3 ${
                        ev.cacheStatus === 'HIT' ? 'text-emerald-600' : 'text-[#6B527A]'
                      }`}
                    >
                      {ev.cacheStatus}
                    </td>
                    <td className="py-2 px-3 text-right text-[#5A3F6E] tabular-nums">{ev.unitsCost}</td>
                    <td
                      className={`py-2 px-4 text-right tabular-nums ${
                        ev.statusCode >= 400 ? 'text-rose-600' : 'text-emerald-600'
                      }`}
                    >
                      {ev.statusCode}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <FirestoreSyncPanel snapshot={snapshot} />
    </div>
  );
};
