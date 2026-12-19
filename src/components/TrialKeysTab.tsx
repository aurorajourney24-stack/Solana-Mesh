import React, { useEffect, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Gift,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { adminFetch } from '../utils/adminAuth';

interface TrialKeyRow {
  key_id: string;
  tenant_id: string;
  tenant_name: string;
  key_prefix: string;
  allowed_chains: string[];
  allowed_modules: string[];
  rps_limit: number;
  is_active: boolean;
  created_at_ms: number;
  last_used_ms: number | null;
  tier: string;
  credits_remaining: number;
  credits_used_month: number;
  source: 'OPERATOR_TRIAL' | 'SELF_SERVE_SANDBOX' | 'FREE_TIER';
  note: string;
  expires_days?: number;
}

interface TrialKeysTabProps {
  onUseKeyInPlayground: (rawKey: string) => void;
}

const TRIAL_PRESETS = [
  {
    id: 'quick',
    label: 'Quick Test',
    credits: 500,
    rpsLimit: 3,
    expiresDays: 3,
    modules: ['sol:core'],
    hint: '500 cr · 3 RPS · 3d',
  },
  {
    id: 'dev',
    label: 'Developer Trial',
    credits: 2500,
    rpsLimit: 5,
    expiresDays: 7,
    modules: ['sol:core', 'sol:deployer', 'sol:launchpad'],
    hint: '2,500 cr · 5 RPS · 7d',
  },
  {
    id: 'partner',
    label: 'Partner Eval',
    credits: 15000,
    rpsLimit: 15,
    expiresDays: 14,
    modules: ['sol:core', 'sol:deployer', 'sol:launchpad', 'stream:sse'],
    hint: '15,000 cr · 15 RPS · 14d',
  },
];

const MODULE_DESCRIPTIONS: Record<string, string> = {
  'sol:core': 'Token intelligence & pulse (1-3 cr)',
  'sol:launchpad': 'Bonding curve & launch signals',
  'sol:deployer': 'Deployer wallet forensics (5 cr)',
  'stream:sse': 'Real-time SSE event stream',
};

export const TrialKeysTab: React.FC<TrialKeysTabProps> = ({ onUseKeyInPlayground }) => {
  const [rows, setRows] = useState<TrialKeyRow[]>([]);
  const [availableModules, setAvailableModules] = useState<string[]>([
    'sol:core',
    'sol:launchpad',
    'sol:deployer',
    'stream:sse',
  ]);
  const [baseUrl, setBaseUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);

  // Form state
  const [developerName, setDeveloperName] = useState('');
  const [contact, setContact] = useState('');
  const [credits, setCredits] = useState(2500);
  const [rpsLimit, setRpsLimit] = useState(5);
  const [expiresDays, setExpiresDays] = useState(7);
  const [note, setNote] = useState('');
  const [selectedModules, setSelectedModules] = useState<string[]>([
    'sol:core',
    'sol:deployer',
    'sol:launchpad',
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // One-time freshly issued trial key
  const [issued, setIssued] = useState<{
    rawKey: string;
    record: TrialKeyRow;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);

  const origin =
    baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'https://solmesh.app');

  const loadTrialKeys = async () => {
    setLoading(true);
    try {
      const res = await adminFetch('/api/admin/trial-keys');
      if (res.ok) {
        const data = await res.json();
        setRows(data.trialKeys || []);
        if (Array.isArray(data.allowedModules) && data.allowedModules.length > 0) {
          setAvailableModules(data.allowedModules);
        }
        if (data.baseUrl) setBaseUrl(data.baseUrl);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTrialKeys();
  }, []);

  const applyPreset = (preset: (typeof TRIAL_PRESETS)[number]) => {
    setCredits(preset.credits);
    setRpsLimit(preset.rpsLimit);
    setExpiresDays(preset.expiresDays);
    setSelectedModules(preset.modules);
  };

  const toggleModule = (mod: string) => {
    setSelectedModules((prev) =>
      prev.includes(mod)
        ? prev.length > 1
          ? prev.filter((m) => m !== mod)
          : prev
        : [...prev, mod]
    );
  };

  const copyText = (id: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000);
  };

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!developerName.trim()) {
      setErrorMsg('Please enter a developer or project name.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await adminFetch('/api/admin/trial-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          developerName: developerName.trim(),
          contact: contact.trim() || undefined,
          credits,
          rpsLimit,
          expiresDays,
          allowedModules: selectedModules,
          note: note.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.message || data.error || 'Could not issue trial key.');
      } else {
        setIssued({ rawKey: data.api_key_once, record: data.trialKey });
        setDeveloperName('');
        setContact('');
        setNote('');
        await loadTrialKeys();
      }
    } catch {
      setErrorMsg('Network error while issuing trial key.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (keyId: string) => {
    setBusyKeyId(keyId);
    try {
      await adminFetch(`/api/admin/api-keys/${encodeURIComponent(keyId)}/revoke`, {
        method: 'POST',
      });
      await loadTrialKeys();
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleQuickTopup = async (tenantId: string, keyId: string) => {
    setBusyKeyId(keyId);
    try {
      await adminFetch(`/api/admin/tenants/${encodeURIComponent(tenantId)}/topup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          credits: 1000,
          paymentRef: `trial_bonus_${Date.now()}`,
        }),
      });
      await loadTrialKeys();
    } finally {
      setBusyKeyId(null);
    }
  };

  const handoffMessage = issued
    ? [
        `Hey ${issued.record.tenant_name}! Here is your SOL-MESH developer trial key:`,
        ``,
        `API Key: ${issued.rawKey}`,
        `Quota: ${issued.record.credits_remaining.toLocaleString()} credits · ${issued.record.rps_limit} RPS cap`,
        `Modules: ${issued.record.allowed_modules.join(', ')}`,
        ``,
        `Quick 1-line test (JUP token safety score):`,
        `curl -s "${origin}/api/v1/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/intelligence" -H "x-api-key: ${issued.rawKey}"`,
        ``,
        `Live Proof Exhibit & Docs: ${origin}/exhibit`,
        `OpenAPI Spec: ${origin}/openapi.json`,
      ].join('\n')
    : '';

  const activeCount = rows.filter((r) => r.is_active).length;
  const totalTrialCreditsLeft = rows
    .filter((r) => r.is_active)
    .reduce((sum, r) => sum + (r.credits_remaining || 0), 0);

  return (
    <div className="space-y-6">
      {/* Header Summary */}
      <div className="rounded-3xl bg-white border-2 border-[#F9C6DC] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#DB2777]">
            <Gift className="w-3.5 h-3.5" />
            Developer Outreach &amp; Evaluation Keys
          </div>
          <h1 className="font-display text-2xl font-bold text-[#3A2449]">
            Issue Scoped Trial &amp; Test API Tokens
          </h1>
          <p className="text-xs sm:text-sm text-[#6B527A]">
            Mint custom trial keys with exact credit caps, RPS ceilings, and module scopes for bot builders or token hunters — persisted in SQL with instant revocation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] px-4 py-2.5 text-right">
            <div className="text-[10px] font-bold uppercase text-[#7C5D8C]">Active Trials</div>
            <div className="font-mono text-lg font-bold text-[#3A2449]">{activeCount}</div>
          </div>
          <div className="rounded-2xl bg-[#F4FAFF] border border-[#BCE3FA] px-4 py-2.5 text-right">
            <div className="text-[10px] font-bold uppercase text-[#7C5D8C]">Trial Credits Out</div>
            <div className="font-mono text-lg font-bold text-[#0284C7]">
              {totalTrialCreditsLeft.toLocaleString()}
            </div>
          </div>
        </div>
      </div>

      {/* Main Split: Left Issuer Form | Right One-Time Handoff Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleIssue}
          className="lg:col-span-6 rounded-3xl bg-white border-2 border-[#BCE3FA] p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#3A2449] flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#0EA5E9]" />
              Mint New Trial Key
            </h2>
            <span className="text-[11px] font-mono text-[#7C5D8C]">SHA-256 stored</span>
          </div>

          {/* One-click presets */}
          <div className="grid grid-cols-3 gap-2">
            {TRIAL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="text-left p-2.5 rounded-xl bg-[#F4FAFF] hover:bg-[#DFF3FF] border border-[#BCE3FA] transition-colors cursor-pointer"
              >
                <div className="text-xs font-bold text-[#3A2449]">{p.label}</div>
                <div className="text-[10px] font-mono text-[#0284C7] mt-0.5">{p.hint}</div>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-bold text-[#3A2449]">Developer / Project Name *</span>
              <input
                type="text"
                required
                value={developerName}
                onChange={(e) => setDeveloperName(e.target.value)}
                placeholder="e.g. Raydium Sniper Bot"
                className="w-full px-3 py-2 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-bold text-[#3A2449]">Handle / Email (optional)</span>
              <input
                type="text"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="@devhandle or dev@team.io"
                className="w-full px-3 py-2 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
              />
            </label>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-bold text-[#3A2449]">Credits</span>
              <input
                type="number"
                min={50}
                max={500000}
                step={50}
                value={credits}
                onChange={(e) => setCredits(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-bold text-[#3A2449]">RPS Cap</span>
              <input
                type="number"
                min={1}
                max={100}
                value={rpsLimit}
                onChange={(e) => setRpsLimit(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-bold text-[#3A2449]">Eval Days</span>
              <input
                type="number"
                min={1}
                max={90}
                value={expiresDays}
                onChange={(e) => setExpiresDays(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
              />
            </label>
          </div>

          {/* Allowed API Modules */}
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-[#3A2449]">Allowed API Scopes</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {availableModules.map((mod) => {
                const checked = selectedModules.includes(mod);
                return (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => toggleModule(mod)}
                    aria-pressed={checked}
                    className={`text-left px-3 py-2 rounded-xl border text-xs transition-colors cursor-pointer ${
                      checked
                        ? 'bg-[#FFF6FA] border-[#EC4899] text-[#3A2449]'
                        : 'bg-white border-[#BCE3FA] text-[#7C5D8C]'
                    }`}
                  >
                    <div className="font-mono font-bold flex items-center justify-between">
                      <span>{mod}</span>
                      <span className={checked ? 'text-[#DB2777]' : 'text-[#7C5D8C]'}>
                        {checked ? 'Enabled' : 'Off'}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#6B527A] mt-0.5">
                      {MODULE_DESCRIPTIONS[mod] || 'API access module'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-bold text-[#3A2449]">Internal Note (optional)</span>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Met in Solana Discord #dev-chat — testing deployer flags"
              className="w-full px-3 py-2 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
            />
          </label>

          {errorMsg && <div className="text-xs font-semibold text-rose-600">{errorMsg}</div>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] hover:opacity-95 text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-4 h-4" />
            {submitting ? 'Minting Trial Token…' : 'Issue Trial API Key'}
          </button>
        </form>

        {/* Right: One-Time Key Reveal & Ready-to-Send DM Message */}
        <div className="lg:col-span-6 rounded-3xl bg-white border-2 border-[#F9C6DC] p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#3A2449] flex items-center gap-2">
              <Send className="w-4 h-4 text-[#EC4899]" />
              Developer Handoff Kit
            </h2>
            {issued && (
              <span className="text-[11px] font-mono font-bold text-emerald-600">
                Shown once · Copy now
              </span>
            )}
          </div>

          {!issued ? (
            <div className="rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] p-6 text-center space-y-2">
              <ShieldCheck className="w-8 h-8 text-[#EC4899] mx-auto" />
              <div className="font-display text-base font-bold text-[#3A2449]">
                No Trial Key Issued Yet This Session
              </div>
              <p className="text-xs text-[#6B527A] max-w-sm mx-auto leading-relaxed">
                Pick a preset on the left and click <strong>Issue Trial API Key</strong>. We will generate a SHA-256-hashed key and build a ready-to-paste Discord/X onboarding snippet with a working cURL command.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl bg-[#ECFDF5] border-2 border-emerald-400 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-700">
                    Issued for {issued.record.tenant_name}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText('raw-trial-key', issued.rawKey)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      {copiedId === 'raw-trial-key' ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedId === 'raw-trial-key' ? 'Copied Key' : 'Copy Key'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onUseKeyInPlayground(issued.rawKey)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-700 text-[11px] font-bold cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      Test in Playground
                    </button>
                  </div>
                </div>
                <code
                  data-testid="issued-trial-key-raw"
                  className="block p-2.5 rounded-xl bg-white border border-emerald-300 font-mono text-xs text-[#3A2449] break-all"
                >
                  {issued.rawKey}
                </code>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#3A2449]">
                    Ready-to-Send DM / Onboarding Snippet
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('dm-handoff', handoffMessage)}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#FFF6FA] border border-[#F9C6DC] hover:bg-[#FFE3F1] text-[11px] font-bold text-[#DB2777] cursor-pointer"
                  >
                    {copiedId === 'dm-handoff' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedId === 'dm-handoff' ? 'Copied Message' : 'Copy DM Snippet'}
                  </button>
                </div>
                <pre className="p-3.5 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] text-[11px] font-mono text-[#4B315E] overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
                  {handoffMessage}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Issued Trial & Sandbox Keys Table */}
      <div className="rounded-3xl bg-white border-2 border-[#BCE3FA] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-[#3A2449]">
              Issued Trial &amp; Sandbox Keys
            </h2>
            <p className="text-xs text-[#6B527A]">
              Track live credit usage, grant +1,000 bonus credits, or revoke any evaluation key instantly.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadTrialKeys()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] text-xs font-bold text-[#0369A1] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] p-5 text-xs text-[#6B527A]">
            No trial or sandbox keys issued yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#BCE3FA] text-[11px] font-mono text-[#7C5D8C]">
                  <th className="py-2 pr-3">Developer / Tenant</th>
                  <th className="py-2 pr-3">Prefix</th>
                  <th className="py-2 pr-3">Credits</th>
                  <th className="py-2 pr-3">RPS / Scopes</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F9C6DC]/50">
                {rows.map((row) => (
                  <tr key={row.key_id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-bold text-[#3A2449]">{row.tenant_name}</div>
                      <div className="text-[10px] font-mono text-[#7C5D8C]">
                        {row.source} {row.note ? `· ${row.note.slice(0, 56)}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[#0284C7]">{row.key_prefix}…</td>
                    <td className="py-2.5 pr-3 font-mono">
                      <span className="font-bold text-[#3A2449]">
                        {row.credits_remaining.toLocaleString()}
                      </span>
                      <span className="text-[10px] text-[#7C5D8C]">
                        {' '}/ used {row.credits_used_month.toLocaleString()}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-[#5B426B]">
                      {row.rps_limit} RPS · {row.allowed_modules.join(', ')}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] font-bold">
                      <span className={row.is_active ? 'text-emerald-600' : 'text-rose-600'}>
                        {row.is_active ? 'ACTIVE' : 'REVOKED'}
                      </span>
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      {row.is_active && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyKeyId === row.key_id}
                            onClick={() => void handleQuickTopup(row.tenant_id, row.key_id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4FAFF] border border-[#BCE3FA] hover:bg-[#DFF3FF] text-[11px] font-bold text-[#0369A1] cursor-pointer disabled:opacity-50"
                          >
                            <Plus className="w-3 h-3" />
                            +1k cr
                          </button>
                          <button
                            type="button"
                            disabled={busyKeyId === row.key_id}
                            onClick={() => void handleRevoke(row.key_id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FFF1F5] border border-rose-200 hover:bg-rose-100 text-[11px] font-bold text-rose-600 cursor-pointer disabled:opacity-50"
                          >
                            <Ban className="w-3 h-3" />
                            Revoke
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
