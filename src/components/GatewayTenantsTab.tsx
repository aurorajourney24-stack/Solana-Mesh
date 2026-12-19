import React, { useCallback, useEffect, useState } from 'react';
import {
  Copy,
  KeyRound,
  Plus,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  ALL_API_MODULES,
  COMMERCIAL_TIERS,
  CREDIT_TOPUP_PACKS,
} from '../../shared/providerCatalog';
import type {
  ApiKeySummary,
  ApiTenant,
  CreditLedgerEntry,
  EconomicsSummary,
  StripeBillingSummary,
  TenantTier,
} from '../../shared/types';
import { fmtCompact, fmtUsd } from '../utils/format';
import { CustomerOnboardingWizard } from './CustomerOnboardingWizard';
import { StripeBillingPanel } from './StripeBillingPanel';
import { adminFetch } from '../utils/adminAuth';

interface Props {
  mintedKey: string;
  onMintedKey: (rawKey: string) => void;
  onUseKeyInPlayground: (rawKey: string) => void;
}

export const GatewayTenantsTab: React.FC<Props> = ({
  mintedKey,
  onMintedKey,
  onUseKeyInPlayground,
}) => {
  const [tenants, setTenants] = useState<ApiTenant[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeySummary[]>([]);
  const [ledger, setLedger] = useState<CreditLedgerEntry[]>([]);
  const [econ, setEcon] = useState<EconomicsSummary | null>(null);
  const [stripeSummary, setStripeSummary] = useState<StripeBillingSummary | null>(null);
  const [refreshingStripe, setRefreshingStripe] = useState(false);

  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantTier, setNewTenantTier] = useState<TenantTier>('PRO');
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const [selectedModules, setSelectedModules] = useState<string[]>([
    'sol:core',
    'sol:launchpad',
    'sol:deployer',
    'stream:sse',
  ]);
  const [byokLabel, setByokLabel] = useState('Customer Helius');
  const [byokUrl, setByokUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [wizardShownKey, setWizardShownKey] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [tRes, eRes, sRes] = await Promise.all([
        adminFetch('/api/admin/tenants'),
        adminFetch('/api/admin/economics'),
        adminFetch('/api/admin/billing/stripe-summary'),
      ]);
      const tJson = await tRes.json();
      const eJson = (await eRes.json()) as EconomicsSummary;
      if (sRes.ok) {
        const sJson = (await sRes.json()) as StripeBillingSummary;
        setStripeSummary(sJson);
      }
      const tList: ApiTenant[] = tJson.tenants || [];
      setTenants(tList);
      setApiKeys(tJson.apiKeys || []);
      setLedger(tJson.creditLedger || []);
      setEcon(eJson);
      if (!selectedTenantId && tList.length > 0) setSelectedTenantId(tList[0].id);
    } catch {
      // Ignore transient error
    }
  }, [selectedTenantId]);

  const handleRefreshStripe = useCallback(async () => {
    setRefreshingStripe(true);
    try {
      await loadAll();
    } finally {
      setRefreshingStripe(false);
    }
  }, [loadAll]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTenantName.trim()) return;
    setFeedback(null);
    const res = await adminFetch('/api/admin/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newTenantName.trim(), tier: newTenantTier }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(`Error: ${data.message}`);
      return;
    }
    setNewTenantName('');
    setSelectedTenantId(data.data.id);
    setFeedback(`Created tenant '${data.data.name}' on ${data.data.tier}.`);
    await loadAll();
  };

  const handleMintKey = async () => {
    if (!selectedTenantId) {
      setFeedback('Create or select a tenant first.');
      return;
    }
    const res = await adminFetch('/api/admin/api-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: selectedTenantId,
        allowedModules: selectedModules,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(`Mint failed: ${data.message}`);
      return;
    }
    onMintedKey(data.api_key_once);
    setFeedback(`Minted API key ${data.data.key_prefix}… (stored strictly as SHA-256 hash).`);
    await loadAll();
  };

  const handleRevokeKey = async (keyId: string) => {
    await adminFetch(`/api/admin/api-keys/${encodeURIComponent(keyId)}/revoke`, { method: 'POST' });
    await loadAll();
  };

  const handleTopUp = async (tenantId: string, packId: string) => {
    const res = await adminFetch(`/api/admin/tenants/${encodeURIComponent(tenantId)}/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packId }),
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback(`Added ${data.added.toLocaleString()} credits (ref ${data.payment_ref}).`);
      await loadAll();
    }
  };

  const handleAddByok = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId || !byokUrl.trim()) return;
    const res = await adminFetch(
      `/api/admin/tenants/${encodeURIComponent(selectedTenantId)}/byok-slots`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: byokLabel, url: byokUrl.trim() }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      setFeedback(`BYOK save error: ${data.message}`);
      return;
    }
    setByokUrl('');
    setFeedback(`Added encrypted BYOK slot (${data.data.maskedUrl}).`);
    await loadAll();
  };

  const handleDeleteTenant = async (tenant: ApiTenant) => {
    setDeletingId(tenant.id);
    setFeedback(null);
    try {
      const res = await adminFetch(`/api/admin/tenants/${encodeURIComponent(tenant.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Unable to remove tenant');
      setConfirmDeleteId(null);
      if (selectedTenantId === tenant.id) {
        setSelectedTenantId('');
      }
      // Clear displayed one-time key if this tenant owned the matching prefix
      const deletedKeyOwned = apiKeys.some(
        (k) => k.tenant_id === tenant.id && mintedKey.startsWith(k.key_prefix)
      );
      if (deletedKeyOwned) {
        setWizardShownKey('');
        onMintedKey('');
      }
      setFeedback(
        `Removed tenant '${tenant.name}' along with its API keys, BYOK slots, and webhooks.`
      );
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteByok = async (tenantId: string, slotId: string) => {
    await adminFetch(
      `/api/admin/tenants/${encodeURIComponent(tenantId)}/byok-slots/${encodeURIComponent(slotId)}`,
      { method: 'DELETE' }
    );
    await loadAll();
  };

  const toggleModule = (mod: string) => {
    setSelectedModules((prev) =>
      prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod]
    );
  };

  const copyKey = () => {
    if (!mintedKey) return;
    void navigator.clipboard.writeText(mintedKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const selectedTenant = tenants.find((t) => t.id === selectedTenantId);

  return (
    <div className="space-y-6">
      {/* Live Unit-Economics & P&L */}
      {econ && (
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
            <div className="text-xs text-[#6B527A]">Monthly MRR + Packs</div>
            <div className="mt-1.5 text-xl font-mono font-semibold text-emerald-600 tabular-nums">
              {fmtUsd(econ.totalRevenueUsd)}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#7C5D8C] tabular-nums">
              MRR {fmtUsd(econ.monthlyMrrUsd)} · Packs {fmtUsd(econ.creditPackSalesUsd)}
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
            <div className="text-xs text-[#6B527A]">Upstream RPC + Infra</div>
            <div className="mt-1.5 text-xl font-mono font-semibold text-[#3A2449] tabular-nums">
              {fmtUsd(econ.upstreamRpcBurnUsd + econ.infraBaselineUsd)}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#7C5D8C] tabular-nums">
              RPC {fmtUsd(econ.upstreamRpcBurnUsd)} · Base {fmtUsd(econ.infraBaselineUsd)}
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
            <div className="text-xs text-[#6B527A]">Gross Margin (Stripe ~4.5%)</div>
            <div
              className={`mt-1.5 text-xl font-mono font-semibold tabular-nums ${
                econ.grossMarginPct >= 60
                  ? 'text-emerald-600'
                  : econ.grossMarginPct >= 20
                    ? 'text-amber-600'
                    : 'text-rose-600'
              }`}
            >
              {econ.grossMarginPct.toFixed(1)}%
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#7C5D8C] tabular-nums">
              USDC 0% fee: {econ.usdcGrossMarginPct.toFixed(1)}%
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm">
            <div className="text-xs text-[#6B527A]">Cold Archive Est. (R2)</div>
            <div className="mt-1.5 text-xl font-mono font-semibold text-[#0284C7] tabular-nums">
              {fmtUsd(econ.coldStorageEstimate.r2MonthlyCostUsd, 4)}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#7C5D8C] tabular-nums">
              {econ.coldStorageEstimate.estimatedMb} MB · {econ.coldStorageEstimate.eventsCount} ev
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm col-span-2 lg:col-span-1">
            <div className="flex items-center gap-1.5 text-xs text-[#6B527A]">
              <TrendingUp className="w-3.5 h-3.5 text-[#0284C7]" />
              Stage {econ.stageRecommendation.stage} Trigger
            </div>
            <div className="mt-1.5 text-xs font-semibold text-[#3A2449] leading-snug">
              {econ.stageRecommendation.title}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#7C5D8C]">
              {econ.stageRecommendation.triggerMetric}
            </div>
          </div>
        </section>
      )}

      {stripeSummary && (
        <StripeBillingPanel
          summary={stripeSummary}
          onRefresh={() => void handleRefreshStripe()}
          refreshing={refreshingStripe}
        />
      )}

      <CustomerOnboardingWizard
        onProvisioned={async (rawKey) => {
          setWizardShownKey(rawKey);
          onMintedKey(rawKey);
          await loadAll();
        }}
        onTestInPlayground={(rawKey) => onUseKeyInPlayground(rawKey)}
      />

      {mintedKey && mintedKey !== wizardShownKey && (
        <div className="p-4 rounded-lg bg-white border border-[#4ADE80] space-y-2">
          <div className="text-xs font-semibold text-emerald-700">
            New API Key Created (shown once — stored server-side strictly as SHA-256 hash)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-emerald-800 break-all">
              {mintedKey}
            </code>
            <button
              type="button"
              onClick={copyKey}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded bg-[#FFF6FA] border border-[#F9C6DC] hover:bg-[#FFEBF4] text-[#4B315E] cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => onUseKeyInPlayground(mintedKey)}
              className="px-3 py-2 text-xs font-medium rounded bg-[#EC4899] hover:bg-[#DB2777] text-white cursor-pointer"
            >
              Open in Playground
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="px-4 py-2 rounded-md bg-white border-2 border-[#F9C6DC] shadow-sm text-xs font-mono text-[#DB2777]">
          {feedback}
        </div>
      )}

      {/* Create Tenant & Mint API Key */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
          <h2 className="text-sm font-semibold text-[#3A2449]">Create Commercial Tenant</h2>
          <form onSubmit={handleCreateTenant} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs text-[#6B527A]">Organization / Customer Name</span>
                <input
                  type="text"
                  required
                  value={newTenantName}
                  onChange={(e) => setNewTenantName(e.target.value)}
                  placeholder="Acme Quant Desk"
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                />
              </label>
              <label className="block">
                <span className="text-xs text-[#6B527A]">Commercial Tier</span>
                <select
                  value={newTenantTier}
                  onChange={(e) => setNewTenantTier(e.target.value as TenantTier)}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                >
                  {COMMERCIAL_TIERS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (${t.monthlyPriceUsd}/mo · {fmtCompact(t.monthlyCredits)} cr · {t.rpsLimit} RPS)
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Create Tenant
            </button>
          </form>

          <div className="pt-3 border-t border-[#F9C6DC] space-y-2">
            <div className="text-xs font-medium text-[#5A3F6E]">Tenants ({tenants.length})</div>
            {tenants.length === 0 ? (
              <div className="text-xs text-[#7C5D8C]">No tenants created yet.</div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {tenants.map((t) => (
                  <div
                    key={t.id}
                    onClick={() => setSelectedTenantId(t.id)}
                    className={`p-3 rounded-md border cursor-pointer transition-colors ${
                      selectedTenantId === t.id
                        ? 'bg-[#F0F9FF] border-[#7DD3FC]'
                        : 'bg-[#FFF6FA] border-[#F9C6DC] hover:border-[#7DD3FC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#3A2449] truncate">{t.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-emerald-600 tabular-nums">
                          {fmtUsd(t.monthly_price_usd)}/mo
                        </span>
                        {confirmDeleteId === t.id ? (
                          <div
                            className="inline-flex items-center gap-1"
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={deletingId === t.id}
                              onClick={() => void handleDeleteTenant(t)}
                              className="px-2 py-0.5 text-[11px] font-medium rounded border border-[#F472B6] bg-[#FFE4EF] hover:bg-[#FBCFE8] text-rose-800 disabled:opacity-50 cursor-pointer"
                            >
                              {deletingId === t.id ? 'Removing…' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-0.5 text-[11px] rounded border border-[#F9C6DC] bg-white hover:bg-[#FFEBF4] text-[#5A3F6E] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Remove tenant ${t.name}`}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setConfirmDeleteId(t.id);
                            }}
                            className="p-1 rounded border border-transparent hover:border-[#F472B6] text-[#7C5D8C] hover:text-rose-700 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#6B527A] tabular-nums">
                      <span>
                        {t.tier} · {t.credits_remaining.toLocaleString()} cr left
                      </span>
                      <div className="flex gap-1.5">
                        {CREDIT_TOPUP_PACKS.map((pk) => (
                          <button
                            key={pk.id}
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void handleTopUp(t.id, pk.id);
                            }}
                            className="px-2 py-0.5 rounded bg-white border-2 border-[#F9C6DC] shadow-sm hover:border-[#EC4899] text-[#DB2777] cursor-pointer"
                          >
                            +{fmtCompact(pk.credits)} (${pk.priceUsd})
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#0284C7]" />
            <h2 className="text-sm font-semibold text-[#3A2449]">Mint Scoped API Key &amp; Tenant BYOK</h2>
          </div>

          <div className="space-y-3">
            <label className="block">
              <span className="text-xs text-[#6B527A]">Target Tenant</span>
              <select
                value={selectedTenantId}
                onChange={(e) => setSelectedTenantId(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
              >
                <option value="">Select tenant…</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.tier})
                  </option>
                ))}
              </select>
            </label>

            <div>
              <span className="text-xs text-[#6B527A] block mb-1.5">Allowed Module Scopes</span>
              <div className="flex flex-wrap gap-2">
                {ALL_API_MODULES.map((mod) => (
                  <label
                    key={mod}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] text-xs font-mono text-[#5A3F6E] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedModules.includes(mod)}
                      onChange={() => toggleModule(mod)}
                      className="accent-[#EC4899]"
                    />
                    {mod}
                  </label>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleMintKey()}
              className="px-4 py-2 text-xs font-medium rounded-md bg-emerald-500 hover:bg-emerald-600 text-white cursor-pointer"
            >
              Mint sm_live_ API Key
            </button>
          </div>

          {/* Option-B BYOK Slot Configuration */}
          <form onSubmit={handleAddByok} className="pt-4 border-t border-[#F9C6DC] space-y-2.5">
            <div className="text-xs font-semibold text-[#4B315E]">
              Option-B Tenant BYOK RPC Slot (Isolated from Operator Pool)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={byokLabel}
                onChange={(e) => setByokLabel(e.target.value)}
                placeholder="Label"
                className="px-3 py-1.5 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449]"
              />
              <input
                type="password"
                value={byokUrl}
                onChange={(e) => setByokUrl(e.target.value)}
                placeholder="https://customer-rpc..."
                className="sm:col-span-2 px-3 py-1.5 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
              />
            </div>
            <button
              type="submit"
              disabled={!selectedTenantId}
              className="px-3 py-1.5 text-xs font-medium rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] disabled:opacity-50 cursor-pointer"
            >
              Save Encrypted BYOK Endpoint
            </button>
            {selectedTenant && selectedTenant.byok_slots.length > 0 && (
              <div className="space-y-1 pt-1">
                {selectedTenant.byok_slots.map((s) => (
                  <div key={s.id} className="flex items-center justify-between text-[11px] font-mono text-[#6B527A]">
                    <span>
                      {s.label}: {s.maskedUrl}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete BYOK slot ${s.label}`}
                      onClick={() => void handleDeleteByok(selectedTenant.id, s.id)}
                      className="text-[#7C5D8C] hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>
        </section>
      </div>

      {/* API Keys Table */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F9C6DC]">
          <h3 className="text-sm font-semibold text-[#3A2449]">Issued API Keys (SHA-256 Hashed)</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-[#F4FAFF] border-b border-[#F9C6DC] text-xs font-medium text-[#6B527A]">
              <tr>
                <th className="py-2.5 px-4">Key Prefix</th>
                <th className="py-2.5 px-3">Tenant</th>
                <th className="py-2.5 px-3">Modules</th>
                <th className="py-2.5 px-3 text-right">RPS</th>
                <th className="py-2.5 px-3">State</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs font-mono">
              {apiKeys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[#7C5D8C] font-sans">
                    No API keys issued yet.
                  </td>
                </tr>
              ) : (
                apiKeys.map((k) => (
                  <tr key={k.key_id}>
                    <td className="py-2.5 px-4 text-[#3A2449]">{k.key_prefix}••••</td>
                    <td className="py-2.5 px-3 font-sans text-[#5A3F6E]">{k.tenant_name}</td>
                    <td className="py-2.5 px-3 text-[#6B527A]">{k.allowed_modules.join(', ')}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#4B315E]">{k.rps_limit}</td>
                    <td className={`py-2.5 px-3 ${k.is_active ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {k.is_active ? 'ACTIVE' : 'REVOKED'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {k.is_active && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeKey(k.key_id)}
                          className="px-2.5 py-1 text-[11px] font-sans rounded border border-[#FDA4C4] bg-[#FFF0F6] hover:bg-[#FFE4EF] text-rose-800 cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Credit Ledger */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F9C6DC]">
          <h3 className="text-sm font-semibold text-[#3A2449]">Credit Metering Ledger</h3>
        </div>
        <div className="overflow-x-auto max-h-56">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#F4FAFF] border-b border-[#F9C6DC] text-xs font-medium text-[#6B527A]">
              <tr>
                <th className="py-2 px-4">Tenant</th>
                <th className="py-2 px-3">Reason</th>
                <th className="py-2 px-3">Reference</th>
                <th className="py-2 px-4 text-right">Delta Credits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs font-mono">
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-[#7C5D8C] font-sans">
                    Ledger entries appear when tenants are granted credits or call /api/v1/*.
                  </td>
                </tr>
              ) : (
                ledger.slice(0, 25).map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 px-4 text-[#5A3F6E]">{l.tenant_id}</td>
                    <td className="py-2 px-3 font-sans text-[#5A3F6E]">{l.reason}</td>
                    <td className="py-2 px-3 text-[#7C5D8C]">{l.payment_ref}</td>
                    <td
                      className={`py-2 px-4 text-right tabular-nums ${
                        l.delta_credits > 0
                          ? 'text-emerald-600'
                          : l.delta_credits < 0
                            ? 'text-amber-600'
                            : 'text-[#6B527A]'
                      }`}
                    >
                      {l.delta_credits > 0 ? `+${l.delta_credits.toLocaleString()}` : l.delta_credits.toLocaleString()}
                    </td>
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
