import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  KeyRound,
  Radio,
  Rocket,
  Server,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { COMMERCIAL_TIERS } from '../../shared/providerCatalog';
import type { TenantTier } from '../../shared/types';
import { fmtCompact } from '../utils/format';
import { adminFetch } from '../utils/adminAuth';

interface ProvisionedKit {
  tenantName: string;
  tier: TenantTier;
  monthlyCredits: number;
  rpsLimit: number;
  apiKey: string;
  baseUrl: string;
  enabledApi: boolean;
  enabledSse: boolean;
  enabledByok: boolean;
  enabledWebhook: boolean;
  byokMaskedUrl?: string;
  webhookTargetUrl?: string;
  webhookSecret?: string;
  webhookMinScore?: number;
}

interface Props {
  onProvisioned: (rawApiKey: string) => Promise<void> | void;
  onTestInPlayground: (rawApiKey: string) => void;
}

export const CustomerOnboardingWizard: React.FC<Props> = ({
  onProvisioned,
  onTestInPlayground,
}) => {
  const [customerName, setCustomerName] = useState('');
  const [tier, setTier] = useState<TenantTier>('PRO');
  const [includeApi, setIncludeApi] = useState(true);
  const [includeSse, setIncludeSse] = useState(true);
  const [includeByok, setIncludeByok] = useState(false);
  const [includeWebhook, setIncludeWebhook] = useState(false);
  const [byokUrl, setByokUrl] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookMinScore, setWebhookMinScore] = useState(70);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [kit, setKit] = useState<ProvisionedKit | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showRawMessage, setShowRawMessage] = useState(false);

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName.trim()) {
      setErrorMsg('Enter a customer or team name.');
      return;
    }
    if (!includeApi && !includeSse && !includeByok && !includeWebhook) {
      setErrorMsg('Select at least one service to provision.');
      return;
    }
    if (includeByok && !byokUrl.trim()) {
      setErrorMsg('Enter the customer’s own RPC URL for Option-B BYOK routing (or uncheck BYOK RPC).');
      return;
    }
    if (includeWebhook && !webhookUrl.trim()) {
      setErrorMsg('Enter the customer’s webhook HTTPS URL (or uncheck Webhook Alerts).');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setKit(null);

    try {
      // 1. Create Tenant
      const tenRes = await adminFetch('/api/admin/tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: customerName.trim(), tier }),
      });
      const tenJson = await tenRes.json();
      if (!tenRes.ok) throw new Error(tenJson.message || 'Failed to create tenant');
      const tenantId = tenJson.data.id as string;

      // 2. Build module scopes based on chosen services
      const modules = new Set<string>();
      if (includeApi || includeWebhook) {
        modules.add('sol:core');
        modules.add('sol:launchpad');
        modules.add('sol:deployer');
      }
      if (includeSse) modules.add('stream:sse');
      if (includeByok) modules.add('byok:router');

      // 3. Mint Scoped API Key
      const keyRes = await adminFetch('/api/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId, allowedModules: Array.from(modules) }),
      });
      const keyJson = await keyRes.json();
      if (!keyRes.ok) throw new Error(keyJson.message || 'Failed to mint API key');
      const rawKey = keyJson.api_key_once as string;

      // 4. Optional BYOK RPC Slot
      let byokMaskedUrl: string | undefined;
      if (includeByok && byokUrl.trim()) {
        const bRes = await adminFetch(
          `/api/admin/tenants/${encodeURIComponent(tenantId)}/byok-slots`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label: `${customerName.trim()} RPC`, url: byokUrl.trim() }),
          }
        );
        const bJson = await bRes.json();
        if (!bRes.ok) throw new Error(bJson.message || 'Failed to save BYOK RPC URL');
        byokMaskedUrl = bJson.data?.maskedUrl;
      }

      // 5. Optional Filtered Webhook
      let webhookSecret: string | undefined;
      if (includeWebhook && webhookUrl.trim()) {
        const wRes = await adminFetch('/api/admin/webhooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_id: tenantId,
            target_url: webhookUrl.trim(),
            min_composite_score: Number(webhookMinScore),
            require_mint_revoked: true,
          }),
        });
        const wJson = await wRes.json();
        if (!wRes.ok) throw new Error(wJson.message || 'Failed to register webhook');
        webhookSecret = wJson.signing_secret_once;
      }

      const baseUrl =
        typeof window !== 'undefined' ? window.location.origin : 'https://your-solmesh-host';
      const tierInfo = COMMERCIAL_TIERS.find((t) => t.id === tier);
      setKit({
        tenantName: customerName.trim(),
        tier,
        monthlyCredits: tierInfo?.monthlyCredits ?? 0,
        rpsLimit: tierInfo?.rpsLimit ?? 0,
        apiKey: rawKey,
        baseUrl,
        enabledApi: includeApi,
        enabledSse: includeSse,
        enabledByok: includeByok,
        enabledWebhook: includeWebhook,
        byokMaskedUrl,
        webhookTargetUrl: includeWebhook ? webhookUrl.trim() : undefined,
        webhookSecret,
        webhookMinScore: includeWebhook ? Number(webhookMinScore) : undefined,
      });
      setShowRawMessage(false);

      setCustomerName('');
      setByokUrl('');
      setWebhookUrl('');
      await onProvisioned(rawKey);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Provisioning failed');
    } finally {
      setBusy(false);
    }
  };

  const serviceCards = useMemo(() => {
    if (!kit) return [];
    const cards: Array<{
      id: string;
      step: number;
      title: string;
      summary: string;
      endpoint: string;
      icon: React.ComponentType<{ className?: string }>;
      snippet: string;
      extraNote?: string;
    }> = [];

    if (kit.enabledApi) {
      cards.push({
        id: 'api',
        step: cards.length + 1,
        title: 'Derivative Data API (Option-A)',
        summary: 'Fetch safety scores, authority flags, and holder concentration over REST.',
        endpoint: 'GET /api/v1/assets/pulse',
        icon: ShieldCheck,
        snippet: [
          `curl -sS -G "${kit.baseUrl}/api/v1/assets/pulse" \\`,
          `  -d "assets=sol:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" \\`,
          `  -d "metrics=score,authority_safe,top10_pct" \\`,
          `  -H "Authorization: Bearer ${kit.apiKey}"`,
        ].join('\n'),
      });
    }

    if (kit.enabledByok) {
      cards.push({
        id: 'byok',
        step: cards.length + 1,
        title: 'BYOK Solana RPC Proxy',
        summary: `Routes raw JSON-RPC through their own encrypted endpoint (${kit.byokMaskedUrl || 'configured'}).`,
        endpoint: 'POST /api/v1/byok/rpc',
        icon: Server,
        snippet: [
          `curl -sS -X POST "${kit.baseUrl}/api/v1/byok/rpc" \\`,
          `  -H "Authorization: Bearer ${kit.apiKey}" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -d '{"jsonrpc":"2.0","id":1,"method":"getSlot","params":[{"commitment":"confirmed"}]}'`,
        ].join('\n'),
      });
    }

    if (kit.enabledSse) {
      cards.push({
        id: 'sse',
        step: cards.length + 1,
        title: 'Live Filtered SSE Stream',
        summary: 'Real-time Server-Sent Events feed of newly scored Solana tokens.',
        endpoint: 'GET /api/v1/stream',
        icon: Radio,
        snippet: [
          `curl -N "${kit.baseUrl}/api/v1/stream?minScore=70&mintRevoked=true" \\`,
          `  -H "Authorization: Bearer ${kit.apiKey}"`,
        ].join('\n'),
      });
    }

    if (kit.enabledWebhook && kit.webhookTargetUrl) {
      cards.push({
        id: 'webhook',
        step: cards.length + 1,
        title: 'Filtered Webhook Alerts',
        summary: `Signed JSON events pushed to ${kit.webhookTargetUrl} (min score ${kit.webhookMinScore ?? 70}).`,
        endpoint: 'POST → Customer URL',
        icon: Webhook,
        snippet: `Header: X-SolMesh-Signature: sha256=<hmac-sha256(rawBody, signingSecret)>`,
        extraNote: 'Verify the HMAC-SHA256 signature on every webhook using the signing secret above.',
      });
    }

    return cards;
  }, [kit]);

  const handoffText = useMemo(() => {
    if (!kit) return '';
    const lines: string[] = [
      `SOL-MESH — Customer Onboarding Kit`,
      `==================================`,
      `Customer: ${kit.tenantName}`,
      `Plan:     ${kit.tier} (${fmtCompact(kit.monthlyCredits)} credits/mo · ${kit.rpsLimit} RPS)`,
      `Base URL: ${kit.baseUrl}`,
      `API Key:  ${kit.apiKey}  (save now — shown once)`,
    ];
    if (kit.enabledWebhook && kit.webhookSecret) {
      lines.push(`Webhook Signing Secret: ${kit.webhookSecret}  (save now — shown once)`);
    }
    lines.push('', `Health Check: ${kit.baseUrl}/api/health`, '');
    for (const card of serviceCards) {
      lines.push(`${card.step}. ${card.title}`, `   ${card.summary}`, '', card.snippet, '');
    }
    return lines.join('\n').trim();
  }, [kit, serviceCards]);

  const copyValue = (id: string, value: string) => {
    if (!value) return;
    void navigator.clipboard.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey((prev) => (prev === id ? null : prev)), 1800);
  };

  const handleDownloadKit = () => {
    if (!kit || !handoffText) return;
    const slug = kit.tenantName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'customer';
    const blob = new Blob([handoffText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solmesh-handoff-${slug}.txt`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  };

  const isDevPreviewUrl = Boolean(kit?.baseUrl.includes('ais-dev-'));

  return (
    <section className="rounded-lg bg-white border border-[#BCE3FA] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Rocket className="w-4 h-4 text-[#0284C7]" />
            <h2 className="text-sm font-semibold text-[#3A2449]">
              Quick Customer Onboarding (1-Click Setup)
            </h2>
          </div>
          <p className="text-xs text-[#6B527A] mt-1">
            Create the customer, mint their API key, attach an optional BYOK RPC URL or Webhook, and generate a ready-to-send handoff message in one step.
          </p>
        </div>
      </div>

      <form onSubmit={handleProvision} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-xs text-[#6B527A]">Customer Name</span>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Harbor Trading Bot"
              className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#6B527A]">Plan Tier</span>
            <select
              value={tier}
              onChange={(e) => setTier(e.target.value as TenantTier)}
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

        <div>
          <span className="text-xs text-[#6B527A] block mb-2">
            What are you giving this customer?
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
            <label className="flex items-start gap-2 p-2.5 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] cursor-pointer hover:border-[#7DD3FC]">
              <input
                type="checkbox"
                checked={includeApi}
                onChange={(e) => setIncludeApi(e.target.checked)}
                className="mt-0.5 accent-[#EC4899]"
              />
              <span>
                <span className="block font-medium text-[#3A2449]">Data API (Option-A)</span>
                <span className="block text-[11px] text-[#6B527A]">Scores, safety, holders via REST</span>
              </span>
            </label>

            <label className="flex items-start gap-2 p-2.5 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] cursor-pointer hover:border-[#7DD3FC]">
              <input
                type="checkbox"
                checked={includeSse}
                onChange={(e) => setIncludeSse(e.target.checked)}
                className="mt-0.5 accent-[#EC4899]"
              />
              <span>
                <span className="block font-medium text-[#3A2449]">Live SSE Stream</span>
                <span className="block text-[11px] text-[#6B527A]">Real-time scored asset feed</span>
              </span>
            </label>

            <label className="flex items-start gap-2 p-2.5 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] cursor-pointer hover:border-[#7DD3FC]">
              <input
                type="checkbox"
                checked={includeByok}
                onChange={(e) => setIncludeByok(e.target.checked)}
                className="mt-0.5 accent-[#EC4899]"
              />
              <span>
                <span className="block font-medium text-[#3A2449]">BYOK RPC Proxy</span>
                <span className="block text-[11px] text-[#6B527A]">Failover using their own RPC key</span>
              </span>
            </label>

            <label className="flex items-start gap-2 p-2.5 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] cursor-pointer hover:border-[#7DD3FC]">
              <input
                type="checkbox"
                checked={includeWebhook}
                onChange={(e) => setIncludeWebhook(e.target.checked)}
                className="mt-0.5 accent-[#EC4899]"
              />
              <span>
                <span className="block font-medium text-[#3A2449]">Webhook Alerts</span>
                <span className="block text-[11px] text-[#6B527A]">Push JSON alerts to their URL</span>
              </span>
            </label>
          </div>
        </div>

        {(includeByok || includeWebhook) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
            {includeByok && (
              <label className="block">
                <span className="text-xs text-[#6B527A]">
                  Customer’s Own RPC URL (encrypted at rest, isolated from your pool)
                </span>
                <input
                  type="password"
                  value={byokUrl}
                  onChange={(e) => setByokUrl(e.target.value)}
                  placeholder="https://mainnet.helius-rpc.com/?api-key=CUSTOMER_KEY"
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                />
              </label>
            )}
            {includeWebhook && (
              <div className="grid grid-cols-3 gap-2">
                <label className="block col-span-2">
                  <span className="text-xs text-[#6B527A]">Customer Webhook URL</span>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://customer-app.com/webhook"
                    className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-[#6B527A]">Min Score</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={webhookMinScore}
                    onChange={(e) => setWebhookMinScore(Number(e.target.value))}
                    className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums"
                  />
                </label>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 cursor-pointer"
          >
            <Rocket className="w-3.5 h-3.5" />
            {busy ? 'Provisioning…' : 'Provision Customer Access'}
          </button>
          {errorMsg && <span className="text-xs font-mono text-rose-600">{errorMsg}</span>}
        </div>
      </form>

      {kit && (
        <div className="mt-3 pt-5 border-t-2 border-[#F9C6DC] space-y-4 scroll-mt-28">
          {/* Header summary & actions */}
          <div className="rounded-xl bg-gradient-to-r from-[#FFE3F1] via-[#FFFFFF] to-[#DFF3FF] border-2 border-[#F9C6DC] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-[#DCFCE7] border border-[#86EFAC] text-[#15803D] text-[10px] font-bold uppercase tracking-wider">
                  Ready to Send
                </span>
                <h3 className="font-display text-base font-bold text-[#3A2449]">
                  {kit.tenantName}
                </h3>
                <span className="px-2 py-0.5 rounded-md bg-[#F0F9FF] border border-[#7DD3FC] text-[#0369A1] text-[10px] font-mono font-bold">
                  {kit.tier} · {fmtCompact(kit.monthlyCredits)} cr/mo · {kit.rpsLimit} RPS
                </span>
              </div>
              <p className="text-xs text-[#6B527A]">
                Save and share these credentials now — API keys and webhook signing secrets are shown <span className="font-bold text-[#DB2777]">only once</span>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => copyValue('all', handoffText)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-[#86EFAC] bg-[#DCFCE7] hover:bg-[#BBF7D0] text-[#15803D] cursor-pointer"
              >
                {copiedKey === 'all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'all' ? 'Copied Message' : 'Copy Full Message'}
              </button>
              <button
                type="button"
                onClick={handleDownloadKit}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-[#BCE3FA] bg-white hover:bg-[#F0F9FF] text-[#0369A1] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download .txt
              </button>
              <button
                type="button"
                onClick={() => onTestInPlayground(kit.apiKey)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white cursor-pointer"
              >
                Test in Playground
              </button>
            </div>
          </div>

          {isDevPreviewUrl && (
            <div className="rounded-xl bg-[#FFFBEB] border border-[#FCD34D] px-3.5 py-2.5 text-xs text-[#B45309] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                The Base URL below is your private <span className="font-mono font-bold">ais-dev-</span> preview link. Before sending to an external customer app, swap it for your published/shared URL so their requests aren&apos;t blocked by login redirects.
              </span>
            </div>
          )}

          {/* At-a-glance Credentials Grid */}
          <div className={`grid grid-cols-1 gap-3 ${kit.enabledWebhook && kit.webhookSecret ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
            <div className="rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#6B527A]">Base URL</span>
                <button
                  type="button"
                  onClick={() => copyValue('baseUrl', kit.baseUrl)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0284C7] hover:text-[#DB2777] cursor-pointer"
                >
                  {copiedKey === 'baseUrl' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedKey === 'baseUrl' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-xs text-[#3A2449] overflow-x-auto whitespace-nowrap pb-0.5">
                {kit.baseUrl}
              </div>
              <div className="text-[11px] text-[#7C5D8C]">
                Health check: <span className="font-mono">/api/health</span>
              </div>
            </div>

            <div className="rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#DB2777] flex items-center gap-1">
                  <KeyRound className="w-3 h-3" />
                  Customer API Key
                </span>
                <button
                  type="button"
                  onClick={() => copyValue('apiKey', kit.apiKey)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#DB2777] hover:text-[#BE185D] cursor-pointer"
                >
                  {copiedKey === 'apiKey' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedKey === 'apiKey' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-xs font-semibold text-[#3A2449] overflow-x-auto whitespace-nowrap pb-0.5">
                {kit.apiKey}
              </div>
              <div className="text-[11px] text-[#7C5D8C]">
                Send as <span className="font-mono">Authorization: Bearer &lt;key&gt;</span>
              </div>
            </div>

            {kit.enabledWebhook && kit.webhookSecret && (
              <div className="rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#0369A1]">
                    Webhook Signing Secret
                  </span>
                  <button
                    type="button"
                    onClick={() => copyValue('whSecret', kit.webhookSecret!)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0284C7] hover:text-[#DB2777] cursor-pointer"
                  >
                    {copiedKey === 'whSecret' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedKey === 'whSecret' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="font-mono text-xs font-semibold text-[#3A2449] overflow-x-auto whitespace-nowrap pb-0.5">
                  {kit.webhookSecret}
                </div>
                <div className="text-[11px] text-[#7C5D8C]">
                  HMAC-SHA256 verification header
                </div>
              </div>
            )}
          </div>

          {/* Numbered Quick-Start Service Cards */}
          <div className="space-y-2.5">
            <div className="text-xs font-bold uppercase tracking-wider text-[#6B527A]">
              Included Endpoints ({serviceCards.length})
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {serviceCards.map((card, idx) => {
                const Icon = card.icon;
                const spanFull = serviceCards.length % 2 === 1 && idx === serviceCards.length - 1;
                return (
                  <div
                    key={card.id}
                    className={`rounded-xl bg-white border border-[#BCE3FA] p-3.5 space-y-2.5 ${spanFull ? 'lg:col-span-2' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-lg bg-[#FFE3F1] text-[#DB2777] font-display text-xs font-bold flex items-center justify-center shrink-0">
                          {card.step}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Icon className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
                            <span className="text-xs font-bold text-[#3A2449]">{card.title}</span>
                          </div>
                          <p className="text-[11px] text-[#6B527A] mt-0.5 leading-relaxed">
                            {card.summary}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => copyValue(card.id, card.snippet)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#F0F9FF] hover:bg-[#BAE6FD] border border-[#BCE3FA] text-[#0369A1] text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        {copiedKey === card.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedKey === card.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="text-[10px] font-mono font-semibold text-[#0284C7]">
                      {card.endpoint}
                    </div>
                    <pre className="p-2.5 rounded-lg bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#4B315E] overflow-x-auto whitespace-pre leading-relaxed">
                      {card.snippet}
                    </pre>
                    {card.extraNote && (
                      <p className="text-[11px] text-[#7C5D8C]">{card.extraNote}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Toggleable raw plain-text message */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowRawMessage((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-[#6B527A] hover:text-[#DB2777] cursor-pointer"
            >
              {showRawMessage ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {showRawMessage ? 'Hide plain-text handoff message' : 'View plain-text handoff message (what "Copy Full Message" sends)'}
            </button>
            {showRawMessage && (
              <pre className="mt-2 p-3.5 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#4B315E] overflow-x-auto whitespace-pre leading-relaxed max-h-72 overflow-y-auto">
                {handoffText}
              </pre>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
