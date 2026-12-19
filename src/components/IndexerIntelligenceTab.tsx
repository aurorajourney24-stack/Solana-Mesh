import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { QUICK_TEST_MINTS } from '../../shared/providerCatalog';
import { downloadAdminFile, adminFetch } from '../utils/adminAuth';
import type {
  AssetIntelligence,
  DeployerReputation,
  ExternalEnrichmentSignals,
  MeshSnapshot,
} from '../../shared/types';
import { fmtCompact, fmtSlot, scoreColorClass, shortAddr } from '../utils/format';
import { PublicDiscoveryFeedsPanel } from './PublicDiscoveryFeedsPanel';

interface Props {
  snapshot: MeshSnapshot | null;
  latestAsset: AssetIntelligence | null;
  onRefresh: () => Promise<void>;
}

export const IndexerIntelligenceTab: React.FC<Props> = ({
  snapshot,
  latestAsset,
  onRefresh,
}) => {
  const [mintInput, setMintInput] = useState<string>(QUICK_TEST_MINTS[3].mint);
  const [assets, setAssets] = useState<AssetIntelligence[]>([]);
  const [deployers, setDeployers] = useState<DeployerReputation[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<AssetIntelligence | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [minScoreFilter, setMinScoreFilter] = useState(0);
  const [mintRevokedFilter, setMintRevokedFilter] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [aRes, dRes] = await Promise.all([
        adminFetch(`/api/admin/assets?minScore=${minScoreFilter}&mintRevoked=${mintRevokedFilter}`),
        adminFetch('/api/admin/deployers'),
      ]);
      const aJson = await aRes.json();
      const dJson = await dRes.json();
      const list: AssetIntelligence[] = aJson.data || [];
      setAssets(list);
      setDeployers(dJson.data || []);
      if (!selectedAsset && list.length > 0) setSelectedAsset(list[0]);
    } catch {
      // Ignore transient load error
    }
  }, [minScoreFilter, mintRevokedFilter, selectedAsset]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!latestAsset) return;
    setAssets((prev) => {
      const idx = prev.findIndex((a) => a.asset_id === latestAsset.asset_id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = latestAsset;
        return next;
      }
      return [latestAsset, ...prev];
    });
  }, [latestAsset]);

  const handleAudit = async (targetMint = mintInput) => {
    const m = targetMint.trim();
    if (!m) return;
    setMintInput(m);
    setAuditing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await adminFetch('/api/admin/assets/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mint: m }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Audit failed');
      setSelectedAsset(json.data);
      setStatusMsg(
        `Audited ${json.data.symbol} via ${json.data.source_provider} at slot ${fmtSlot(json.data.slot_indexed)} · Score ${json.data.composite_score}/100`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to audit mint');
    } finally {
      setAuditing(false);
    }
  };

  const handleTogglePump = async (enabled: boolean) => {
    await adminFetch('/api/admin/router-config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pumpDiscoveryEnabled: enabled }),
    });
    await onRefresh();
  };

  const handleConcurrencyChange = async (value: number) => {
    await adminFetch('/api/admin/router-config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discoveryConcurrency: value }),
    });
    await onRefresh();
  };

  const handleReconcile = async () => {
    setReconciling(true);
    setStatusMsg(null);
    try {
      const res = await adminFetch('/api/admin/assets/reconcile', { method: 'POST' });
      const data = await res.json();
      setStatusMsg(
        `Reconciled finalized state: checked ${data.checked}, updated ${data.updated}, failed ${data.failed}.`
      );
      await loadData();
    } finally {
      setReconciling(false);
    }
  };

  const holderChartData = (selectedAsset?.top_holders || []).slice(0, 10).map((h, i) => ({
    rank: `#${i + 1}`,
    pct: Number(h.pctOfSupply.toFixed(2)),
    address: shortAddr(h.address, 4, 4),
  }));

  const selectedDeployer = selectedAsset?.deployer_wallet
    ? deployers.find((d) => d.wallet_address === selectedAsset.deployer_wallet)
    : null;

  return (
    <div className="space-y-6">
      {/* PumpPortal Discovery + Manual Auditor */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 flex flex-col justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-[#3A2449]">
              PumpPortal Free Discovery Stream
            </h2>
            <p className="text-xs text-[#6B527A] mt-1">
              Subscribes exclusively to free <span className="font-mono text-[#5A3F6E]">subscribeNewToken</span> and{' '}
              <span className="font-mono text-[#5A3F6E]">subscribeMigration</span> events.
            </p>
          </div>
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-[#5A3F6E]">
                Stream:{' '}
                <span
                  className={
                    snapshot?.pumpStreamStatus === 'CONNECTED'
                      ? 'text-emerald-600'
                      : snapshot?.pumpStreamStatus === 'ERROR'
                        ? 'text-rose-600'
                        : 'text-[#6B527A]'
                  }
                >
                  {snapshot?.pumpStreamStatus || 'DISCONNECTED'}
                </span>
              </span>
              <span className="font-mono text-[#6B527A] tabular-nums">
                {snapshot?.pumpEventsReceived || 0} events
              </span>
            </div>
            <label className="block">
              <div className="flex justify-between text-[11px] text-[#6B527A] mb-1">
                <span>Audit Worker Concurrency</span>
                <span className="font-mono tabular-nums">
                  {snapshot?.routingConfig.discoveryConcurrency || 3} workers
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={10}
                value={snapshot?.routingConfig.discoveryConcurrency || 3}
                onChange={(e) => void handleConcurrencyChange(Number(e.target.value))}
                className="w-full accent-[#EC4899]"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleTogglePump(!snapshot?.routingConfig.pumpDiscoveryEnabled)}
              className={`w-full py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                snapshot?.routingConfig.pumpDiscoveryEnabled
                  ? 'border-[#FDA4C4] bg-[#FFF0F6] text-rose-800 hover:bg-[#FFE4EF]'
                  : 'border-[#86EFAC] bg-[#DCFCE7] text-emerald-800 hover:bg-[#BBF7D0]'
              }`}
            >
              {snapshot?.routingConfig.pumpDiscoveryEnabled
                ? 'Stop Discovery Stream'
                : 'Start Free Discovery Stream'}
            </button>
          </div>
        </section>

        <section className="lg:col-span-2 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#3A2449]">Instant On-Chain Mint Auditor</h2>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Executes parallel <span className="font-mono">getAccountInfo</span>,{' '}
              <span className="font-mono">getTokenLargestAccounts</span>, and{' '}
              <span className="font-mono">getTokenSupply</span> calls via the multi-RPC router.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={mintInput}
              onChange={(e) => setMintInput(e.target.value)}
              placeholder="Paste Solana SPL mint address…"
              className="flex-1 px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
            />
            <button
              type="button"
              disabled={auditing}
              onClick={() => void handleAudit()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              {auditing ? 'Auditing…' : 'Audit Mint On-Chain'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#7C5D8C]">Quick-test mainnet mints:</span>
            {QUICK_TEST_MINTS.map((m) => (
              <button
                key={m.mint}
                type="button"
                disabled={auditing}
                onClick={() => void handleAudit(m.mint)}
                className="px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] font-mono text-[11px] cursor-pointer"
              >
                {m.symbol}
              </button>
            ))}
          </div>

          {statusMsg && <div className="text-xs font-mono text-emerald-600">{statusMsg}</div>}
          {errorMsg && <div className="text-xs font-mono text-rose-600">{errorMsg}</div>}
        </section>
      </div>

      {/* Selected Asset Detail Breakdown */}
      {selectedAsset && (
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#F9C6DC] pb-4">
            <div>
              <div className="flex items-center gap-3">
                <h3 className="text-lg font-semibold text-[#3A2449]">
                  {selectedAsset.name} ({selectedAsset.symbol})
                </h3>
                <span className="text-xs font-mono text-[#6B527A]">
                  Slot {fmtSlot(selectedAsset.slot_indexed)} · {selectedAsset.commitment}
                </span>
              </div>
              <div className="text-xs font-mono text-[#7C5D8C] mt-1 break-all">
                {selectedAsset.asset_id}
              </div>
              <div className="flex flex-wrap items-center gap-4 mt-2.5 text-xs">
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    selectedAsset.mint_authority_revoked ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {selectedAsset.mint_authority_revoked ? (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  )}
                  Mint Authority {selectedAsset.mint_authority_revoked ? 'Revoked' : 'Active'}
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    selectedAsset.freeze_authority_revoked ? 'text-emerald-600' : 'text-amber-600'
                  }`}
                >
                  {selectedAsset.freeze_authority_revoked ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  )}
                  Freeze Authority {selectedAsset.freeze_authority_revoked ? 'Revoked' : 'Active'}
                </span>
                <span className="text-[#6B527A] font-mono tabular-nums">
                  Supply: {fmtCompact(selectedAsset.ui_supply)} (dec {selectedAsset.decimals})
                </span>
              </div>
            </div>

            <div className="text-right">
              <div className="text-xs text-[#6B527A]">Composite Score</div>
              <div
                className={`text-3xl font-mono font-bold tabular-nums ${scoreColorClass(
                  selectedAsset.composite_score
                )}`}
              >
                {selectedAsset.composite_score}
                <span className="text-sm text-[#7C5D8C] font-normal"> / 100</span>
              </div>
              <div className="text-[11px] font-mono text-[#6B527A] mt-0.5">
                Deployer Risk: {selectedAsset.deployer_risk_tier}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Factor Weights */}
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-[#5A3F6E]">Score Factor Breakdown</h4>
              {[
                {
                  label: 'Authority Safety',
                  val: selectedAsset.score_breakdown.authoritySafety,
                  max: selectedAsset.score_breakdown.authorityMax,
                },
                {
                  label: 'Holder Distribution',
                  val: selectedAsset.score_breakdown.holderDistribution,
                  max: selectedAsset.score_breakdown.holderMax,
                },
                {
                  label: 'Deployer Reputation',
                  val: selectedAsset.score_breakdown.deployerReputation,
                  max: selectedAsset.score_breakdown.deployerMax,
                },
                {
                  label: 'Curve / Liquidity',
                  val: selectedAsset.score_breakdown.curveMomentum,
                  max: selectedAsset.score_breakdown.curveMax,
                },
                {
                  label: 'Freshness & Finality',
                  val: selectedAsset.score_breakdown.dataFreshness,
                  max: selectedAsset.score_breakdown.freshnessMax,
                },
              ].map((f) => (
                <div key={f.label} className="text-xs">
                  <div className="flex justify-between font-mono mb-1 tabular-nums">
                    <span className="text-[#6B527A] font-sans">{f.label}</span>
                    <span className="text-[#4B315E]">
                      {f.val} / {f.max}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#FFF6FA] overflow-hidden border border-[#F9C6DC]">
                    <div
                      className="h-full bg-[#38BDF8]"
                      style={{ width: `${Math.min(100, (f.val / f.max) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
              {selectedAsset.score_breakdown.riskFlags.length > 0 && (
                <div className="pt-2 text-xs text-rose-600 font-mono">
                  Flags: {selectedAsset.score_breakdown.riskFlags.join(' · ')}
                </div>
              )}
            </div>

            {/* Holder Concentration Chart */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-semibold text-[#5A3F6E]">Top-10 Holder Concentration</h4>
                <span className="text-[11px] font-mono text-[#6B527A] tabular-nums">
                  Top 10: {selectedAsset.top10_holder_pct}% · HHI {selectedAsset.hhi_index}
                </span>
              </div>
              <div className="h-44">
                {holderChartData.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-[#7C5D8C] font-mono">
                    Largest accounts unavailable from upstream RPC.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={holderChartData}>
                      <CartesianGrid stroke="#F9C6DC" strokeDasharray="3 3" />
                      <XAxis dataKey="rank" tick={{ fill: '#7C5D8C', fontSize: 10 }} />
                      <YAxis tick={{ fill: '#7C5D8C', fontSize: 10 }} unit="%" width={38} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          border: '2px solid #F9C6DC', borderRadius: '12px', color: '#3A2449',
                          fontSize: '11px',
                          fontFamily: 'IBM Plex Mono, monospace',
                        }}
                      />
                      <Bar dataKey="pct" name="% Supply" fill="#EC4899" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Curve & Deployer Card */}
            <div className="space-y-3 text-xs">
              <div>
                <h4 className="font-semibold text-[#5A3F6E] mb-1.5">Bonding Curve &amp; Reserves</h4>
                <div className="space-y-1 font-mono text-[#6B527A] tabular-nums">
                  <div className="flex justify-between">
                    <span>Progress</span>
                    <span className="text-[#4B315E]">
                      {selectedAsset.bonding_curve_pct !== null
                        ? `${selectedAsset.bonding_curve_pct}%`
                        : 'Graduated / Mature SPL'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Virtual SOL</span>
                    <span className="text-[#4B315E]">
                      {selectedAsset.virtual_sol_reserves !== null
                        ? `${selectedAsset.virtual_sol_reserves.toFixed(2)} SOL`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Top 20 / Largest</span>
                    <span className="text-[#4B315E]">
                      {selectedAsset.top20_holder_pct}% / {selectedAsset.largest_holder_pct}%
                    </span>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-[#F9C6DC]">
                <h4 className="font-semibold text-[#5A3F6E] mb-1.5">Deployer Reputation</h4>
                <div className="space-y-1 font-mono text-[#6B527A] tabular-nums">
                  <div className="flex justify-between">
                    <span>Wallet</span>
                    <span className="text-[#4B315E]">{shortAddr(selectedAsset.deployer_wallet)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Prior Mints</span>
                    <span className="text-[#4B315E]">{selectedAsset.deployer_prior_mints}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Rep Score</span>
                    <span className="text-[#4B315E]">
                      {selectedDeployer ? `${selectedDeployer.reputation_score} / 100` : 'Unindexed'}
                    </span>
                  </div>
                  {selectedDeployer && selectedDeployer.tags.length > 0 && (
                    <div className="text-[11px] text-amber-700 pt-1">
                      {selectedDeployer.tags.join(' · ')}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {(() => {
            const ext = selectedAsset.protocol_meta?.external_enrichment as
              | ExternalEnrichmentSignals
              | null
              | undefined;
            const sourcesUsed =
              selectedAsset.score_breakdown.sourcesUsed ||
              (selectedAsset.protocol_meta?.sources_consulted as string[] | undefined) || [
                'Solana On-Chain RPC',
              ];
            if (!ext && sourcesUsed.length <= 1) return null;
            return (
              <div className="pt-4 border-t border-[#F9C6DC] space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold text-[#5A3F6E]">
                    Formulation Sources &amp; Live External Signals
                  </h4>
                  <span className="text-[11px] font-mono text-[#0284C7]">
                    Consulted: {sourcesUsed.join(' · ')}
                  </span>
                </div>
                {ext && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 font-mono tabular-nums">
                    <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
                      <div className="text-[10px] font-sans text-[#6B527A]">DEXScreener AMM</div>
                      <div className="text-[#3A2449] mt-0.5">
                        {ext.dexScreener?.ok
                          ? `$${fmtCompact(ext.dexScreener.liquidityUsd)} liq`
                          : 'Unavailable'}
                      </div>
                      {ext.dexScreener?.ok && (
                        <div className="text-[10px] text-[#7C5D8C]">
                          24h vol ${fmtCompact(ext.dexScreener.volume24hUsd)} · {ext.dexScreener.pairCount} pairs
                        </div>
                      )}
                    </div>
                    <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
                      <div className="text-[10px] font-sans text-[#6B527A]">GeckoTerminal</div>
                      <div className="text-[#3A2449] mt-0.5">
                        {ext.geckoTerminal?.ok
                          ? `$${fmtCompact(ext.geckoTerminal.volume24hUsd)} 24h`
                          : 'Unavailable'}
                      </div>
                      {ext.geckoTerminal?.ok && (
                        <div className="text-[10px] text-[#7C5D8C]">
                          {ext.geckoTerminal.poolCount} pools · {ext.geckoTerminal.buys24h}B/{ext.geckoTerminal.sells24h}S
                        </div>
                      )}
                    </div>
                    <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
                      <div className="text-[10px] font-sans text-[#6B527A]">Raydium v3</div>
                      <div className="text-[#3A2449] mt-0.5">
                        {ext.raydiumV3?.ok
                          ? `${ext.raydiumV3.poolCount} pools`
                          : 'Unavailable'}
                      </div>
                      {ext.raydiumV3?.ok && (
                        <div className="text-[10px] text-[#7C5D8C]">
                          Top TVL ${fmtCompact(ext.raydiumV3.topPoolTvlUsd)}
                        </div>
                      )}
                    </div>
                    <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
                      <div className="text-[10px] font-sans text-[#6B527A]">RugCheck v1</div>
                      <div
                        className={`mt-0.5 ${
                          ext.rugCheck?.ok
                            ? ext.rugCheck.rugged
                              ? 'text-rose-600'
                              : 'text-emerald-600'
                            : 'text-[#7C5D8C]'
                        }`}
                      >
                        {ext.rugCheck?.ok
                          ? ext.rugCheck.rugged
                            ? 'RUGGED'
                            : `Score ${ext.rugCheck.scoreNormalized ?? ext.rugCheck.score ?? 'OK'}`
                          : 'Unavailable'}
                      </div>
                      {ext.rugCheck?.ok && (
                        <div className="text-[10px] text-[#7C5D8C]">
                          {ext.rugCheck.riskCount} risk flag(s)
                        </div>
                      )}
                    </div>
                    <div className="rounded-md bg-[#FFF6FA] border border-[#F9C6DC] px-3 py-2">
                      <div className="text-[10px] font-sans text-[#6B527A]">GoPlus / Jupiter</div>
                      <div className="text-[#3A2449] mt-0.5">
                        {ext.goPlus?.ok
                          ? ext.goPlus.riskFlags.length === 0
                            ? 'GoPlus Clean'
                            : `${ext.goPlus.riskFlags.length} GP flags`
                          : ext.jupiterPrice?.ok && ext.jupiterPrice.priceUsd
                            ? `$${ext.jupiterPrice.priceUsd.toPrecision(4)}`
                            : 'Optional / Wait'}
                      </div>
                      {selectedAsset.score_breakdown.forensicsPenalty ? (
                        <div className="text-[10px] text-rose-600">
                          Forensics penalty -{selectedAsset.score_breakdown.forensicsPenalty}
                        </div>
                      ) : selectedAsset.score_breakdown.liquiditySource ? (
                        <div className="text-[10px] text-[#7C5D8C]">
                          Liq via {selectedAsset.score_breakdown.liquiditySource}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {/* Live Public Discovery Scrape Feeds */}
      <PublicDiscoveryFeedsPanel onAuditMint={handleAudit} auditing={auditing} />

      {/* Indexed Asset Feed Table */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#F9C6DC]">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <h3 className="text-sm font-semibold text-[#3A2449]">Indexed Asset Intelligence</h3>
            <label className="flex items-center gap-1.5 text-[#6B527A]">
              <span>Min Score</span>
              <input
                type="number"
                min={0}
                max={100}
                value={minScoreFilter}
                onChange={(e) => setMinScoreFilter(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded bg-[#FFF6FA] border border-[#F9C6DC] font-mono text-[#3A2449] tabular-nums"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[#6B527A] cursor-pointer">
              <input
                type="checkbox"
                checked={mintRevokedFilter}
                onChange={(e) => setMintRevokedFilter(e.target.checked)}
                className="accent-[#EC4899]"
              />
              <span>Mint Revoked Only</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={reconciling}
              onClick={() => void handleReconcile()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {reconciling ? 'Reconciling…' : 'Reconcile Finalized State'}
            </button>
            <button
              type="button"
              onClick={() => void downloadAdminFile('/api/admin/export/cold?format=ndjson', 'solmesh-canonical-archive.ndjson')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              .NDJSON
            </button>
            <button
              type="button"
              onClick={() => void downloadAdminFile('/api/admin/export/cold?format=csv', 'solmesh-assets-archive.csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              .CSV
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-[#F4FAFF] border-b border-[#F9C6DC] text-xs font-medium text-[#6B527A]">
              <tr>
                <th className="py-2.5 px-4">Asset</th>
                <th className="py-2.5 px-3 text-right">Score</th>
                <th className="py-2.5 px-3">Authorities</th>
                <th className="py-2.5 px-3 text-right">Top 10 %</th>
                <th className="py-2.5 px-3">Risk Flags</th>
                <th className="py-2.5 px-3 text-right">Slot</th>
                <th className="py-2.5 px-4 text-right">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs">
              {assets.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#6B527A]">
                    No assets indexed yet. Click WSOL, USDC, BONK, or JUP above to run a live on-chain audit.
                  </td>
                </tr>
              ) : (
                assets.map((a) => (
                  <tr
                    key={a.asset_id}
                    onClick={() => setSelectedAsset(a)}
                    className={`cursor-pointer hover:bg-[#FFF0F7] transition-colors ${
                      selectedAsset?.asset_id === a.asset_id ? 'bg-[#FFEBF4]/80' : ''
                    }`}
                  >
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-[#3A2449]">{a.symbol}</div>
                      <div className="font-mono text-[11px] text-[#7C5D8C]">{shortAddr(a.asset_id)}</div>
                    </td>
                    <td className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums ${scoreColorClass(a.composite_score)}`}>
                      {a.composite_score}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#5A3F6E]">
                      M:{a.mint_authority_revoked ? '✓' : '✗'} · F:{a.freeze_authority_revoked ? '✓' : '✗'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#4B315E]">
                      {a.top10_holder_pct}%
                    </td>
                    <td className="py-2.5 px-3 text-[#6B527A] font-mono text-[11px]">
                      {a.score_breakdown.riskFlags.length
                        ? a.score_breakdown.riskFlags.join(', ')
                        : 'CLEAN'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#5A3F6E]">
                      {fmtSlot(a.slot_indexed)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-[#6B527A]">{a.source_provider}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
