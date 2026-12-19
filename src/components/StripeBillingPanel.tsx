import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Link2,
  RefreshCw,
  Save,
  Trash2,
  Wallet,
  AlertCircle,
  Webhook,
} from 'lucide-react';
import type { StripeBillingSummary, StripePaymentLinks } from '../../shared/types';
import { adminFetch } from '../utils/adminAuth';
import { fmtUsd } from '../utils/format';

interface Props {
  summary: StripeBillingSummary;
  onRefresh: () => void;
  refreshing?: boolean;
}

export const StripeBillingPanel: React.FC<Props> = ({
  summary,
  onRefresh,
  refreshing = false,
}) => {
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedTreasury, setCopiedTreasury] = useState(false);
  const [linkDraft, setLinkDraft] = useState<StripePaymentLinks>(
    summary.paymentLinks || { starter_10: '', founding_29: '', growth_50: '' }
  );
  const [savingLinks, setSavingLinks] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [walletDraft, setWalletDraft] = useState<string>(
    summary.savedSolanaWallet ?? summary.usdcTreasuryPubkey ?? ''
  );
  const [savingWallet, setSavingWallet] = useState(false);
  const [walletFeedback, setWalletFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setLinkDraft(summary.paymentLinks || { starter_10: '', founding_29: '', growth_50: '' });
  }, [summary.paymentLinks]);

  useEffect(() => {
    setWalletDraft(summary.savedSolanaWallet ?? summary.usdcTreasuryPubkey ?? '');
  }, [summary.savedSolanaWallet, summary.usdcTreasuryPubkey]);

  const origin =
    summary.publicBaseUrl ||
    (typeof window !== 'undefined' ? window.location.origin : 'https://your-domain.com');
  const webhookUrl = `${origin.replace(/\/$/, '')}${summary.webhookPath}`;

  const activeLinkCount = Object.values(summary.paymentLinks || {}).filter(Boolean).length;
  const hasSolanaWallet = Boolean(summary.usdcTreasuryPubkey);
  const bothConfigured = summary.stripeSecretConfigured && summary.stripeWebhookConfigured;
  const anyConfigured =
    summary.stripeSecretConfigured ||
    summary.stripeWebhookConfigured ||
    activeLinkCount > 0 ||
    hasSolanaWallet;

  const overallBadge = bothConfigured
    ? {
        label: hasSolanaWallet ? 'API Checkout + Solana Live' : 'API Checkout Live',
        cls: 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]',
        Icon: CheckCircle2,
      }
    : activeLinkCount > 0
      ? {
          label: hasSolanaWallet
            ? `${activeLinkCount}/3 Links + Solana Live`
            : `${activeLinkCount}/3 Payment Links Active`,
          cls: 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]',
          Icon: CheckCircle2,
        }
      : hasSolanaWallet
        ? {
            label: 'Solana Wallet Live',
            cls: 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]',
            Icon: CheckCircle2,
          }
        : anyConfigured
          ? {
              label: 'Partial Setup',
              cls: 'bg-[#FFFBEB] border-[#FCD34D] text-[#B45309]',
              Icon: AlertCircle,
            }
          : {
              label: 'Add Wallet or Payment Links',
              cls: 'bg-[#FFE4EF] border-[#FDA4C4] text-rose-800',
              Icon: AlertCircle,
            };

  const envItems = [
    {
      name: 'STRIPE_SECRET_KEY',
      desc: 'Optional API checkout sessions',
      ok: summary.stripeSecretConfigured,
      required: false,
    },
    {
      name: 'STRIPE_WEBHOOK_SECRET',
      desc: 'Auto-mints keys on payment',
      ok: summary.stripeWebhookConfigured,
      required: false,
    },
    {
      name: 'PUBLIC_BASE_URL',
      desc: 'Redirect & webhook domain',
      ok: Boolean(summary.publicBaseUrl),
      required: false,
    },
    {
      name: 'SOLANA_WALLET',
      desc:
        summary.usdcTreasurySource === 'SAVED_WALLET'
          ? 'Saved receiving wallet'
          : summary.usdcTreasurySource === 'ENV'
            ? 'Server env pubkey'
            : 'Direct 0% fee wallet rail',
      ok: hasSolanaWallet,
      required: false,
    },
  ];

  const handleCopy = (text: string, setter: (v: boolean) => void) => {
    void navigator.clipboard.writeText(text);
    setter(true);
    setTimeout(() => setter(false), 1600);
  };

  const handleSavePaymentLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingLinks(true);
    setLinkFeedback(null);
    try {
      const res = await adminFetch('/api/admin/billing/payment-links', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(linkDraft),
      });
      const json = await res.json();
      if (!res.ok) {
        setLinkFeedback({ ok: false, text: json.message || 'Unable to save payment links.' });
        return;
      }
      setLinkDraft(json.paymentLinks);
      setLinkFeedback({
        ok: true,
        text: 'Saved public Stripe Payment Links. They are now live on the public pricing page.',
      });
      onRefresh();
    } catch {
      setLinkFeedback({ ok: false, text: 'Network error while saving payment links.' });
    } finally {
      setSavingLinks(false);
    }
  };

  const saveWalletValue = async (addressToSave: string) => {
    setSavingWallet(true);
    setWalletFeedback(null);
    try {
      const res = await adminFetch('/api/admin/billing/solana-wallet', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ walletAddress: addressToSave }),
      });
      const json = await res.json();
      if (!res.ok) {
        setWalletFeedback({
          ok: false,
          text: json.message || 'Unable to save Solana receiving wallet.',
        });
        return;
      }
      setWalletDraft(json.solanaWalletAddress || '');
      setWalletFeedback({
        ok: true,
        text: json.solanaWalletAddress
          ? 'Saved your Solana receiving wallet. It is now active for 0% fee direct payments on the public pricing page and included in encrypted vault backups.'
          : 'Cleared saved Solana receiving wallet.',
      });
      onRefresh();
    } catch {
      setWalletFeedback({ ok: false, text: 'Network error while saving Solana wallet.' });
    } finally {
      setSavingWallet(false);
    }
  };

  const handleSaveSolanaWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveWalletValue(walletDraft);
  };

  const formatDate = (ts: number) =>
    new Date(ts).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const planFields: Array<{ key: keyof StripePaymentLinks; label: string; hint: string }> = [
    { key: 'starter_10', label: 'Starter Credit Pack ($10 one-time)', hint: '15,000 cr · 15 RPS' },
    { key: 'founding_29', label: 'Founding Beta ($29/mo)', hint: '100,000 cr · 25 RPS' },
    { key: 'growth_50', label: 'Growth Credit Pack ($50 one-time)', hint: '100,000 cr · 40 RPS' },
  ];

  return (
    <section className="rounded-2xl bg-white border-2 border-[#BCE3FA] shadow-sm overflow-hidden scroll-mt-28">
      {/* Header */}
      <div className="px-4 py-3.5 bg-[#F4FAFF] border-b border-[#BCE3FA] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-white border border-[#BCE3FA] flex items-center justify-center shrink-0">
            <CreditCard className="w-4 h-4 text-[#0284C7]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#3A2449]">
                Payment Rails: Stripe &amp; Solana Receiving Wallet
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium ${overallBadge.cls}`}
              >
                <overallBadge.Icon className="w-3 h-3" />
                {overallBadge.label}
              </span>
            </div>
            <p className="text-xs text-[#6B527A] truncate">
              Configure your public Solana wallet for 0% fee SOL/USDC payments and public Stripe Payment Links—no secret keys needed.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-[#BCE3FA] hover:bg-[#EAF6FF] text-xs font-medium text-[#0369A1]"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Public Pricing
          </a>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-[#F9C6DC] hover:bg-[#FFEBF4] text-xs font-medium text-[#4B315E] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="p-4 space-y-5">
        {/* Public Stripe Payment Links (Browser-safe buy.stripe.com URLs — NO secret keys) */}
        <form
          onSubmit={handleSavePaymentLinks}
          className="p-4 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-[#3A2449] flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[#0284C7]" />
                Public Stripe Payment Links (Recommended · No Secret Key Needed)
              </h3>
              <p className="mt-0.5 text-[11px] text-[#6B527A]">
                Create Payment Links in Stripe Dashboard → Product catalog → Payment links, then paste the public{' '}
                <span className="font-mono text-[#3A2449]">https://buy.stripe.com/...</span> URLs below. Leave blank to clear.
              </p>
            </div>
            <button
              type="submit"
              disabled={savingLinks}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0EA5E9] hover:bg-[#0284C7] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              {savingLinks ? 'Saving…' : 'Save Payment Links'}
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {planFields.map((field) => {
              const savedUrl = summary.paymentLinks?.[field.key] || '';
              return (
                <div key={field.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`paylink-${field.key}`}
                      className="text-[11px] font-semibold text-[#3A2449] truncate"
                    >
                      {field.label}
                    </label>
                    {savedUrl && (
                      <a
                        href={savedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[10px] font-medium text-[#0284C7] hover:text-[#DB2777] shrink-0"
                      >
                        Test
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )}
                  </div>
                  <input
                    id={`paylink-${field.key}`}
                    type="url"
                    value={linkDraft[field.key]}
                    onChange={(e) =>
                      setLinkDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    placeholder="https://buy.stripe.com/..."
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#BCE3FA] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
                  />
                  <div className="text-[10px] font-mono text-[#7C5D8C]">{field.hint}</div>
                </div>
              );
            })}
          </div>

          {linkFeedback && (
            <div
              className={`px-3 py-2 rounded-lg border text-[11px] font-medium ${
                linkFeedback.ok
                  ? 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]'
                  : 'bg-[#FFE4EF] border-[#FDA4C4] text-rose-800'
              }`}
            >
              {linkFeedback.text}
            </div>
          )}
        </form>

        {/* Server Env Status Row (Read-Only Booleans, Zero Secrets) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {envItems.map((item) => (
            <div
              key={item.name}
              className="p-3 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] flex items-start justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-mono font-semibold text-[#3A2449] truncate">
                  {item.name}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B527A]">{item.desc}</div>
              </div>
              <span
                className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-medium ${
                  item.ok
                    ? 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]'
                    : 'bg-[#FFFBEB] border-[#FCD34D] text-[#B45309]'
                }`}
              >
                {item.ok ? 'Configured' : 'Optional'}
              </span>
            </div>
          ))}
        </div>

        {/* Webhook Endpoint + Direct USDC Treasury */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-3.5 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3A2449]">
                <Webhook className="w-3.5 h-3.5 text-[#0284C7]" />
                Optional Webhook (Auto-Mints API Keys)
              </div>
              <span className="text-[11px] font-mono text-[#0369A1]">
                Event: {summary.webhookEvents.join(', ')}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-white border border-[#BCE3FA] text-[11px] font-mono text-[#3A2449] truncate">
                {webhookUrl}
              </code>
              <button
                type="button"
                onClick={() => handleCopy(webhookUrl, setCopiedWebhook)}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-white border border-[#BCE3FA] hover:bg-[#EAF6FF] text-xs font-medium text-[#0369A1] shrink-0 cursor-pointer"
              >
                {copiedWebhook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedWebhook ? 'Copied' : 'Copy'}
              </button>
            </div>

            {webhookUrl.includes('ais-dev-') && (
              <div className="px-2.5 py-1.5 rounded-lg bg-[#FFFBEB] border border-[#FCD34D] text-[11px] text-[#B45309]">
                This host is a private preview URL. Use your published public domain (and set{' '}
                <span className="font-mono">PUBLIC_BASE_URL</span>) when registering the webhook in Stripe so deliveries are not redirected.
              </div>
            )}

            <p className="text-[11px] text-[#6B527A] leading-relaxed">
              Without a webhook, simply mint a key in the Customer Onboarding card below after each Payment Link receipt. To automate fulfillment, subscribe to{' '}
              <span className="font-mono text-[#3A2449]">checkout.session.completed</span> and set{' '}
              <span className="font-mono text-[#3A2449]">STRIPE_WEBHOOK_SECRET</span> in server secrets.{' '}
              {summary.stablecoinNote}
            </p>
          </div>

          <form
            onSubmit={handleSaveSolanaWallet}
            className="p-3.5 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3A2449]">
                <Wallet className="w-3.5 h-3.5 text-[#DB2777]" />
                Solana Receiving Wallet (0% Fee · SOL / USDC)
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${
                  summary.usdcTreasuryPubkey
                    ? 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]'
                    : 'bg-[#FFFBEB] border-[#FCD34D] text-[#B45309]'
                }`}
              >
                {summary.usdcTreasurySource === 'SAVED_WALLET'
                  ? 'Active · Saved Wallet'
                  : summary.usdcTreasurySource === 'ENV'
                    ? 'Active · Env Var'
                    : 'Not Set'}
              </span>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="solana-receiving-wallet-input"
                className="block text-[11px] font-medium text-[#5A3F6E]"
              >
                Your Public Solana Wallet Address (Phantom, Solflare, Backpack, or Ledger)
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  id="solana-receiving-wallet-input"
                  type="text"
                  value={walletDraft}
                  onChange={(e) => setWalletDraft(e.target.value)}
                  placeholder="Paste 32–44 char public address (e.g. 7xKX...9pQz)"
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
                />
                <button
                  type="submit"
                  disabled={savingWallet}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-semibold disabled:opacity-60 shrink-0 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingWallet ? 'Saving…' : 'Save Wallet'}
                </button>
              </div>
            </div>

            {summary.usdcTreasuryPubkey && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleCopy(summary.usdcTreasuryPubkey || '', setCopiedTreasury)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#F9C6DC] hover:bg-[#FFEBF4] text-[11px] font-medium text-[#DB2777] cursor-pointer"
                >
                  {copiedTreasury ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copiedTreasury ? 'Copied Address' : 'Copy Address'}
                </button>
                <a
                  href={`https://solscan.io/account/${encodeURIComponent(summary.usdcTreasuryPubkey)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#BCE3FA] hover:bg-[#EAF6FF] text-[11px] font-medium text-[#0369A1]"
                >
                  Verify on Solscan
                  <ExternalLink className="w-3 h-3" />
                </a>
                {summary.usdcTreasurySource === 'SAVED_WALLET' && (
                  <button
                    type="button"
                    disabled={savingWallet}
                    onClick={() => void saveWalletValue('')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#FDA4C4] hover:bg-[#FFE4EF] text-[11px] font-medium text-rose-700 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear
                  </button>
                )}
              </div>
            )}

            {walletFeedback && (
              <div
                className={`px-3 py-2 rounded-lg border text-[11px] font-medium ${
                  walletFeedback.ok
                    ? 'bg-[#DCFCE7] border-[#86EFAC] text-[#15803D]'
                    : 'bg-[#FFE4EF] border-[#FDA4C4] text-rose-800'
                }`}
              >
                {walletFeedback.text}
              </div>
            )}

            <p className="text-[11px] text-[#6B527A] leading-relaxed">
              Public address only—never paste a seed phrase or private key. Once saved, customers see this wallet on the public pricing page for direct 0% fee SOL/USDC payments, and it is included in your encrypted vault backup.
            </p>
          </form>
        </div>

        {/* Public Checkout Plans & Net Payout Breakdown */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#3A2449]">
              Public Checkout Plans &amp; Estimated Net Payout
            </h3>
            <span className="text-[11px] text-[#7C5D8C]">
              Live links automatically power the buttons on <span className="font-mono text-[#3A2449]">/</span>
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[#F9C6DC]">
            <table className="w-full text-left border-collapse">
              <thead className="bg-[#FFF6FA] border-b border-[#F9C6DC] text-[11px] font-medium text-[#6B527A]">
                <tr>
                  <th className="py-2 px-3">Plan</th>
                  <th className="py-2 px-3">Billing</th>
                  <th className="py-2 px-3 text-right">Price</th>
                  <th className="py-2 px-3 text-right">Card Net (2.9% + $0.30)</th>
                  <th className="py-2 px-3 text-right">Stripe USDC Net (1.5%)</th>
                  <th className="py-2 px-3 text-right">Direct USDC (0%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#FCE0EC] text-xs">
                {summary.plans.map((plan) => (
                  <tr key={plan.id}>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[#3A2449]">{plan.label}</div>
                      <div className="text-[11px] font-mono text-[#7C5D8C]">
                        {plan.credits.toLocaleString()} cr · {plan.rpsLimit} RPS
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-[#5A3F6E]">
                      {plan.mode === 'subscription' ? 'Monthly' : 'One-time'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-medium text-[#3A2449] tabular-nums">
                      {fmtUsd(plan.priceUsd)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <div className="text-emerald-600 font-medium">{fmtUsd(plan.cardNetUsd)}</div>
                      <div className="text-[10px] text-[#7C5D8C]">-{fmtUsd(plan.cardFeeUsd)} fee</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <div className="text-[#0284C7] font-medium">{fmtUsd(plan.stripeUsdcNetUsd)}</div>
                      <div className="text-[10px] text-[#7C5D8C]">-{fmtUsd(plan.stripeUsdcFeeUsd)} fee</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-medium text-[#DB2777] tabular-nums">
                      {fmtUsd(plan.directUsdcNetUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Live Stripe Sales & Recent Transactions */}
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC]">
              <div className="text-[11px] text-[#6B527A]">Stripe Sales</div>
              <div className="mt-1 text-base font-mono font-semibold text-emerald-600 tabular-nums">
                {fmtUsd(summary.totals.totalStripeSalesUsd)}
              </div>
              <div className="text-[10px] font-mono text-[#7C5D8C]">
                {summary.totals.totalOrders} fulfilled order{summary.totals.totalOrders === 1 ? '' : 's'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC]">
              <div className="text-[11px] text-[#6B527A]">Est. Stripe Fees</div>
              <div className="mt-1 text-base font-mono font-semibold text-amber-600 tabular-nums">
                {fmtUsd(summary.totals.estimatedStripeFeesUsd)}
              </div>
              <div className="text-[10px] font-mono text-[#7C5D8C]">
                Net est. {fmtUsd(summary.totals.estimatedNetUsd)}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC]">
              <div className="text-[11px] text-[#6B527A]">Card Orders</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#3A2449] tabular-nums">
                {summary.totals.cardCount}
              </div>
              <div className="text-[10px] text-[#7C5D8C]">2.9% + $0.30 rate</div>
            </div>
            <div className="p-3 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC]">
              <div className="text-[11px] text-[#6B527A]">Solana USDC Orders</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#0284C7] tabular-nums">
                {summary.totals.usdcCount}
              </div>
              <div className="text-[10px] text-[#7C5D8C]">1.5% flat stablecoin rate</div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#F9C6DC]">
            <table className="w-full text-left border-collapse">
              <thead className="bg-[#F4FAFF] border-b border-[#F9C6DC] text-[11px] font-medium text-[#6B527A]">
                <tr>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Method</th>
                  <th className="py-2 px-3">Order</th>
                  <th className="py-2 px-3">Session Ref</th>
                  <th className="py-2 px-3 text-right">Credits</th>
                  <th className="py-2 px-3 text-right">Gross / Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#FCE0EC] text-xs font-mono">
                {summary.recentTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-5 px-4 text-center text-[#7C5D8C] font-sans">
                      No completed Stripe checkouts yet. Fulfilled card and Solana USDC orders appear here automatically after{' '}
                      <span className="font-mono text-[#3A2449]">checkout.session.completed</span> fires.
                    </td>
                  </tr>
                ) : (
                  summary.recentTransactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2 px-3 text-[#6B527A] whitespace-nowrap">
                        {formatDate(tx.created_at_ms)}
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-sans font-medium ${
                            tx.method === 'SOLANA_USDC'
                              ? 'bg-[#F0F9FF] border-[#BCE3FA] text-[#0369A1]'
                              : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#5A3F6E]'
                          }`}
                        >
                          {tx.method === 'SOLANA_USDC' ? 'Solana USDC' : tx.method === 'CARD' ? 'Card' : 'Stripe'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-sans text-[#3A2449]">
                        {tx.tenant_name}
                      </td>
                      <td className="py-2 px-3 text-[#7C5D8C] truncate max-w-[140px]">
                        {tx.payment_ref}
                      </td>
                      <td className="py-2 px-3 text-right text-emerald-600 tabular-nums">
                        +{tx.delta_credits.toLocaleString()}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        <div className="text-[#3A2449]">{fmtUsd(tx.amountUsd)}</div>
                        <div className="text-[10px] text-[#7C5D8C]">net {fmtUsd(tx.netUsd)}</div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
};
