import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Code2,
  Copy,
  CreditCard,
  Database,
  ExternalLink,
  KeyRound,
  Lock,
  Moon,
  Server,
  ShieldCheck,
  Sun,
  Terminal,
  Wallet,
  Zap,
} from 'lucide-react';
import mascotImg from '../assets/images/solmesh_kawaii_mascot_1797696118802.jpg';
import heroNetworkImg from '../assets/images/hero_solmesh_network_1797711182380.jpg';
import forensicsShieldImg from '../assets/images/feature_forensics_shield_1797711183488.jpg';
import vaultLedgerImg from '../assets/images/feature_vault_ledger_1797711181693.jpg';
import { InteractiveMeshSimulator } from './marketing/InteractiveMeshSimulator';
import { SafetyScoreExplorer } from './marketing/SafetyScoreExplorer';
import { CreditCalculatorSection } from './marketing/CreditCalculatorSection';
import { PublicExhibitView } from './marketing/PublicExhibitView';

export interface PublicPlan {
  id: 'starter_10' | 'founding_29' | 'growth_50' | string;
  label: string;
  priceUsd: number;
  credits: number;
  rpsLimit: number;
  mode: 'payment' | 'subscription';
  description: string;
}

interface PublicStatusPayload {
  ok: boolean;
  tipSlot: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  cacheHitRatePct: number;
  syncedNodes: number;
  enabledNodes: number;
  assetsIndexedCount: number;
  eventsIndexedCount: number;
  persistenceMode?: string;
  stripeEnabled: boolean;
  usdcTreasuryPubkey: string | null;
  paymentLinks?: Record<string, string>;
  plans: PublicPlan[];
  creditSchedule?: Array<{ action: string; credits: number }>;
  apiBaseUrl?: string;
}

interface MintedKeyResult {
  apiKey: string;
  tenantName: string;
  credits: number;
  rpsLimit: number;
  planId: string;
}

interface PublicLandingPageProps {
  darkMode: boolean;
  onToggleDark: () => void;
  onOpenConsole: () => void;
}

export const PublicLandingPage: React.FC<PublicLandingPageProps> = ({
  darkMode,
  onToggleDark,
  onOpenConsole,
}) => {
  const [status, setStatus] = useState<PublicStatusPayload | null>(null);
  const [sandboxLabel, setSandboxLabel] = useState('');
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [minted, setMinted] = useState<MintedKeyResult | null>(null);

  const [checkoutEmail, setCheckoutEmail] = useState('');
  const [checkoutBusy, setCheckoutBusy] = useState<string | null>(null);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<'overview' | 'exhibit'>(() =>
    typeof window !== 'undefined' && window.location.pathname.startsWith('/exhibit')
      ? 'exhibit'
      : 'overview'
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeSnippet, setActiveSnippet] = useState<'curl' | 'ts'>('curl');

  const switchPublicView = (view: 'overview' | 'exhibit', scrollHash?: string) => {
    setActiveView(view);
    const targetPath = view === 'exhibit' ? '/exhibit' : '/';
    if (typeof window !== 'undefined' && window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    if (scrollHash) {
      window.setTimeout(() => {
        document.querySelector(scrollHash)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const apiBase = useMemo(() => {
    if (status?.apiBaseUrl) return status.apiBaseUrl;
    if (typeof window !== 'undefined') return window.location.origin;
    return 'https://solmesh.app';
  }, [status?.apiBaseUrl]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/public/status');
        if (!res.ok) return;
        const data = (await res.json()) as PublicStatusPayload;
        if (!cancelled) setStatus(data);
      } catch {
        // Silent retry on next poll
      }
    };
    void load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Fulfill Stripe checkout return if ?checkout=success&session_id=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutState = params.get('checkout');
    const sessionId = params.get('session_id');
    if (checkoutState === 'cancelled') {
      setCheckoutNotice('Checkout cancelled. No charges were made.');
      window.history.replaceState({}, '', '/');
      return;
    }
    if (checkoutState === 'success' && sessionId) {
      setCheckoutNotice('Confirming Stripe payment and minting your API key…');
      fetch(`/api/public/checkout-session/${encodeURIComponent(sessionId)}`)
        .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
        .then(({ ok, d }) => {
          if (ok && d.apiKey) {
            setMinted({
              apiKey: d.apiKey,
              tenantName: d.tenantName,
              credits: d.credits,
              rpsLimit: d.rpsLimit,
              planId: d.planId,
            });
            setCheckoutNotice('Payment confirmed! Copy and store your API key below.');
          } else {
            setCheckoutNotice(d.error || 'Could not confirm checkout session.');
          }
          window.history.replaceState({}, '', '/');
        })
        .catch(() => {
          setCheckoutNotice('Network error while verifying checkout session.');
        });
    }
  }, []);

  const copyText = (id: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
  };

  const handleMintSandbox = async (e: React.FormEvent) => {
    e.preventDefault();
    setSandboxError(null);
    setSandboxBusy(true);
    try {
      const res = await fetch('/api/public/sandbox-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: sandboxLabel.trim() || 'Developer Bot',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSandboxError(data.message || data.error || 'Could not create sandbox key.');
      } else {
        setMinted({
          apiKey: data.api_key_once || data.apiKey,
          tenantName: sandboxLabel.trim() || 'Sandbox Dev',
          credits: Number(data.credits ?? 500),
          rpsLimit: Number(data.rps_limit ?? data.rpsLimit ?? 2),
          planId: 'sandbox',
        });
        setSandboxLabel('');
      }
    } catch {
      setSandboxError('Network error while minting sandbox key.');
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleCheckout = async (plan: PublicPlan) => {
    setCheckoutNotice(null);
    setCheckoutBusy(plan.id);
    try {
      const res = await fetch('/api/public/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planId: plan.id,
          customerEmail: checkoutEmail.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      setCheckoutNotice(
        data.error ||
          'Stripe checkout is not configured yet. Start immediately with the free 500-credit sandbox key below.'
      );
    } catch {
      setCheckoutNotice('Network error reaching checkout endpoint.');
    } finally {
      setCheckoutBusy(null);
    }
  };

  const exampleKey = minted?.apiKey || 'sm_live_YOUR_API_KEY';

  const curlSnippet = `curl -s "${apiBase}/api/v1/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/intelligence" \\
  -H "x-api-key: ${exampleKey}"`;

  const tsSnippet = `const res = await fetch(
  "${apiBase}/api/v1/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/intelligence",
  { headers: { "x-api-key": "${exampleKey}" } }
);
const { data, meta } = await res.json();
console.log(data.composite_score, data.score_breakdown.riskFlags, meta.credits_remaining);`;

  const thinClientSnippet = `// solmesh-client.ts — Zero-dependency Solana safety & forensic API wrapper
export class SolMeshClient {
  constructor(private apiKey: string, private baseUrl = "${apiBase}") {}

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(\`\${this.baseUrl}\${path}\`, {
      ...init,
      headers: { "x-api-key": this.apiKey, "content-type": "application/json", ...init?.headers },
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.message || body?.error || \`HTTP \${res.status}\`);
    return body;
  }

  tokenIntelligence(mint: string, fresh = false) {
    return this.call(\`/api/v1/tokens/\${mint}/intelligence\${fresh ? "?fresh=true" : ""}\`);
  }
  assetsPulse(minScore = 70) {
    return this.call(\`/api/v1/assets/pulse?minScore=\${minScore}\`);
  }
  deployerProfile(wallet: string) {
    return this.call(\`/api/v1/deployers/\${wallet}/profile\`);
  }
}`;

  const sampleResponseJson = `{
  "data": {
    "mint": "So11111111111111111111111111111111111111112",
    "symbol": "SOL",
    "safetyScore": {
      "total": 96,
      "breakdown": { "authority": 30, "holders": 23, "deployer": 18, "curve": 15, "freshness": 10 },
      "riskFlags": []
    }
  },
  "meta": { "cache": "HIT", "creditsCharged": 1, "creditsRemaining": 499, "slot": ${
    status?.tipSlot ?? 318442910
  } }
}`;

  return (
    <div className="min-h-screen text-[#3A2449] flex flex-col">
      {/* Top Bar: Brand Wordmark | 4 Single-Line Nav Links | Primary Action + Theme Toggle */}
      <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md border-b border-[#F9C6DC]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <a href="#top" className="flex items-center gap-2.5 shrink-0">
            <img
              src={mascotImg}
              alt="SOL-MESH emblem"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-xl object-cover border border-[#F9C6DC]"
            />
            <span className="font-display text-lg font-bold tracking-tight text-[#3A2449]">
              SOL-MESH
            </span>
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-semibold text-[#5B426B]"
          >
            <button
              type="button"
              onClick={() => switchPublicView('overview', '#how-it-works')}
              className={`hover:text-[#DB2777] transition-colors cursor-pointer ${
                activeView === 'overview' ? 'text-[#3A2449] font-bold' : ''
              }`}
            >
              Overview
            </button>
            <button
              type="button"
              onClick={() => switchPublicView('exhibit')}
              aria-current={activeView === 'exhibit' ? 'page' : undefined}
              className={`hover:text-[#DB2777] transition-colors cursor-pointer ${
                activeView === 'exhibit'
                  ? 'text-[#DB2777] font-bold underline decoration-2 underline-offset-8'
                  : ''
              }`}
            >
              Live Proof Exhibit
            </button>
            <button
              type="button"
              onClick={() => switchPublicView('overview', '#score-lab')}
              className="hover:text-[#DB2777] transition-colors cursor-pointer"
            >
              Score Lab
            </button>
            <button
              type="button"
              onClick={() => switchPublicView('overview', '#pricing')}
              className="hover:text-[#DB2777] transition-colors cursor-pointer"
            >
              Pricing
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleDark}
              title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="p-2 rounded-xl border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFE3F1] text-[#3A2449] transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onOpenConsole}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#BCE3FA] bg-[#F4FAFF] hover:bg-[#DFF3FF] text-xs font-bold text-[#0369A1] transition-colors cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              Operator Console
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-16">
        {/* Compact Mobile View Switcher (Overview vs Live Proof Exhibit) */}
        <div className="flex md:hidden items-center gap-2">
          <button
            type="button"
            onClick={() => switchPublicView('overview')}
            className={`flex-1 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
              activeView === 'overview'
                ? 'bg-[#EC4899] border-[#EC4899] text-white'
                : 'bg-white border-[#F9C6DC] text-[#5B426B]'
            }`}
          >
            Overview
          </button>
          <button
            type="button"
            onClick={() => switchPublicView('exhibit')}
            className={`flex-1 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
              activeView === 'exhibit'
                ? 'bg-[#0EA5E9] border-[#0EA5E9] text-white'
                : 'bg-white border-[#BCE3FA] text-[#0369A1]'
            }`}
          >
            Live Proof Exhibit
          </button>
        </div>

        {activeView === 'exhibit' ? (
          <PublicExhibitView
            apiBase={apiBase}
            onJumpToPricing={() => switchPublicView('overview', '#pricing')}
          />
        ) : (
        <>
        {/* 1. HERO: Split Editorial Proposition + Studio Generated Visual Focal Carrier */}
        <section className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
            {/* Left Proposition */}
            <div className="lg:col-span-6 flex flex-col justify-center space-y-5">
              <div className="text-xs font-bold uppercase tracking-wider text-[#0284C7]">
                Solana Multi-RPC Routing · 42-Source Forensics · Zero-5xx Billing
              </div>

              <h1
                className="font-display font-bold tracking-tight text-[#3A2449] leading-[1.08] [text-wrap:balance]"
                style={{ fontSize: 'clamp(2.25rem, 3.8vw, 3.4rem)' }}
              >
                Multi-RPC Routing &amp; Forensic Safety Scores for Solana Bots.
              </h1>

              <p className="text-base text-[#5B426B] leading-relaxed max-w-xl">
                Stop nursing stalled RPC endpoints and gluing together six fragile APIs. SOL-MESH routes reads across your Solana RPC pool with automatic{' '}
                <code className="font-mono text-sm text-[#0284C7]">minContextSlot</code> failover and returns deterministic 100-point token safety scores from one sub-10ms endpoint.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="#pricing"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-sm font-bold shadow-sm transition-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  Get Free 500-Credit Key
                </a>
                <button
                  type="button"
                  onClick={() => switchPublicView('exhibit')}
                  className="inline-flex items-center gap-1.5 px-5 py-3 rounded-2xl bg-white border-2 border-[#BCE3FA] hover:border-[#0EA5E9] text-[#0369A1] text-sm font-bold transition-colors cursor-pointer"
                >
                  View Live Proof Exhibit
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              <div className="pt-2 text-xs font-semibold text-[#7C5D8C] flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>1 credit per token score</span>
                <span aria-hidden="true">·</span>
                <span>0 credits charged on 5xx</span>
                <span aria-hidden="true">·</span>
                <span>Direct 0% fee SOL / USDC or Stripe</span>
              </div>
            </div>

            {/* Right Dominant 16:9 Studio Visual */}
            <div className="lg:col-span-6 flex flex-col justify-center">
              <div className="relative rounded-3xl overflow-hidden border-2 border-[#BCE3FA] bg-white shadow-sm">
                <div className="aspect-[16/10] w-full overflow-hidden bg-[#F4FAFF]">
                  <img
                    src={heroNetworkImg}
                    alt="Isometric frosted-glass Solana multi-RPC routing prism connecting three crystalline data nodes via pastel rose and sky-blue fiber conduits"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                {/* Crisp Architectural Caption Strip */}
                <div className="p-4 bg-white border-t border-[#BCE3FA] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
                    <div className="text-xs">
                      <span className="font-bold text-[#3A2449]">Live Mesh Telemetry</span>
                      <span className="text-[#7C5D8C]">
                        {' '}· mainnet-beta · {status?.persistenceMode === 'POSTGRES' ? 'PostgreSQL' : 'Always-On SQLite WAL'}
                      </span>
                    </div>
                  </div>
                  <div className="font-mono text-xs font-bold text-[#0284C7]">
                    Slot {typeof status?.tipSlot === 'number' && status.tipSlot > 0 ? status.tipSlot.toLocaleString() : 'Syncing…'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Full-Width 4-Column Live Infrastructure Proof Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-2xl bg-white border border-[#F9C6DC] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#7C5D8C]">
                Cluster Tip Slot
              </div>
              <div className="font-mono text-xl font-bold text-[#3A2449] mt-1">
                {typeof status?.tipSlot === 'number' && status.tipSlot > 0
                  ? status.tipSlot.toLocaleString()
                  : '—'}
              </div>
              <div className="text-[11px] text-[#0284C7] mt-0.5">
                minContextSlot guarded
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#BCE3FA] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#7C5D8C]">
                Synced RPC Pool
              </div>
              <div className="font-mono text-xl font-bold text-[#3A2449] mt-1">
                {status ? `${status.syncedNodes ?? 0} / ${status.enabledNodes ?? 0}` : '—'}
              </div>
              <div className="text-[11px] text-emerald-600 mt-0.5">
                Auto circuit-breaker active
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#F9C6DC] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#7C5D8C]">
                Edge Cache Hit Rate
              </div>
              <div className="font-mono text-xl font-bold text-[#3A2449] mt-1">
                {status ? `${status.cacheHitRatePct ?? 0}%` : '—'}
              </div>
              <div className="text-[11px] text-[#DB2777] mt-0.5">
                15s normalized LRU TTL
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-[#BCE3FA] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#7C5D8C]">
                Indexed SQL Assets
              </div>
              <div className="font-mono text-xl font-bold text-[#3A2449] mt-1">
                {status ? (status.assetsIndexedCount ?? 0).toLocaleString() : '—'}
              </div>
              <div className="text-[11px] text-[#7C5D8C] mt-0.5">
                {status ? `${(status.eventsIndexedCount ?? 0).toLocaleString()} live events` : 'SQLite WAL'}
              </div>
            </div>
          </div>
        </section>

        {/* 2. WHAT SOL-MESH DOES: Asymmetric Visual Bento + Deep Product Knowledge */}
        <section id="how-it-works" className="space-y-8 scroll-mt-20">
          <div className="max-w-3xl space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">
              Inside The SOL-MESH Engine
            </div>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#3A2449] tracking-tight">
              Four Production Layers Built for High-Speed Solana Apps
            </h2>
            <p className="text-sm sm:text-base text-[#6B527A] leading-relaxed">
              Instead of wiring raw JSON-RPC calls, manual fallback loops, token forensic scrapers, and API billing spreadsheets yourself, SOL-MESH bundles all four layers into one clean control plane.
            </p>
          </div>

          {/* Asymmetric 12-Col Bento Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* 01: Forensics Showcase (Wide 7-col card with generated visual) */}
            <article className="lg:col-span-7 rounded-3xl bg-white border-2 border-[#F9C6DC] overflow-hidden grid grid-cols-1 sm:grid-cols-12">
              <div className="sm:col-span-5 bg-[#FFF6FA] overflow-hidden min-h-[210px]">
                <img
                  src={forensicsShieldImg}
                  alt="Sapphire and rose-quartz optical inspection lens analyzing translucent Solana ledger blocks"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="sm:col-span-7 p-6 flex flex-col justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="font-mono text-xs font-bold text-[#DB2777]">
                    01 · 42-Source Derivative Indexing
                  </div>
                  <h3 className="font-display text-xl font-bold text-[#3A2449]">
                    One Call Replaces Six Raw RPC &amp; Forensic Scrapers
                  </h3>
                  <p className="text-xs sm:text-sm text-[#6B527A] leading-relaxed">
                    Every <code className="font-mono text-[#0284C7]">/score</code> call inspects mint &amp; freeze authorities, top-10 holder distribution, deployer wallet provenance, bonding-curve depth, RugCheck, and GoPlus signals—then returns clean, deterministic JSON.
                  </p>
                </div>
                <div className="pt-3 border-t border-[#F9C6DC]/70 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-[#5B426B]">
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#EC4899]" />
                    Deterministic 0–100 score
                  </span>
                  <span>Batch up to 25 mints</span>
                </div>
              </div>
            </article>

            {/* 02: Multi-RPC Failover (5-col card) */}
            <article className="lg:col-span-5 rounded-3xl bg-[#F4FAFF] border-2 border-[#BCE3FA] p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-[#0284C7]">
                    02 · Multi-RPC Routing Mesh
                  </span>
                  <Server className="w-5 h-5 text-[#0EA5E9]" />
                </div>
                <h3 className="font-display text-xl font-bold text-[#3A2449]">
                  Zero Stale Reads During Congestion Spikes
                </h3>
                <p className="text-xs sm:text-sm text-[#6B527A] leading-relaxed">
                  Connect Helius, Triton, QuickNode, Alchemy, or your own validator nodes. SOL-MESH tracks rolling slot lag and EWMA latency, automatically failing over or racing hedged parallel reads whenever an upstream stalls.
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-2.5 pt-3 border-t border-[#BCE3FA]">
                <div className="rounded-xl bg-white border border-[#BCE3FA] p-2.5">
                  <dt className="text-[10px] uppercase font-bold text-[#7C5D8C]">Failover Guard</dt>
                  <dd className="font-mono text-xs font-bold text-[#3A2449] mt-0.5">minContextSlot</dd>
                </div>
                <div className="rounded-xl bg-white border border-[#BCE3FA] p-2.5">
                  <dt className="text-[10px] uppercase font-bold text-[#7C5D8C]">Burst Absorption</dt>
                  <dd className="font-mono text-xs font-bold text-[#3A2449] mt-0.5">15s LRU Cache</dd>
                </div>
              </dl>
            </article>

            {/* 03: Commercial Metering & 0% Fee Solana Payments (5-col card) */}
            <article className="lg:col-span-5 rounded-3xl bg-[#FFF6FA] border-2 border-[#F9C6DC] p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-[#DB2777]">
                    03 · Metered Monetization &amp; Rails
                  </span>
                  <Wallet className="w-5 h-5 text-[#EC4899]" />
                </div>
                <h3 className="font-display text-xl font-bold text-[#3A2449]">
                  Mint Tenant API Keys, Track Credits &amp; Accept SOL / Stripe
                </h3>
                <p className="text-xs sm:text-sm text-[#6B527A] leading-relaxed">
                  Ship your own commercial Solana data product out of the box: issue scoped API keys with per-second RPS caps, monitor real-time P&amp;L margins, and collect payments via Stripe Checkout or direct 0% fee Solana wallets.
                </p>
              </div>
              <div className="pt-3 border-t border-[#F9C6DC] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-[#5B426B]">
                <span className="inline-flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5 text-[#EC4899]" />
                  Zero 5xx credit deductions
                </span>
                <span>Instant key issuance</span>
              </div>
            </article>

            {/* 04: Always-On SQL + Encrypted Vault (Wide 7-col card with generated visual) */}
            <article className="lg:col-span-7 rounded-3xl bg-white border-2 border-[#BCE3FA] overflow-hidden grid grid-cols-1 sm:grid-cols-12">
              <div className="sm:col-span-7 p-6 flex flex-col justify-between gap-4 order-2 sm:order-1">
                <div className="space-y-2.5">
                  <div className="font-mono text-xs font-bold text-[#0284C7]">
                    04 · Always-On SQL &amp; AES-256-GCM Vault
                  </div>
                  <h3 className="font-display text-xl font-bold text-[#3A2449]">
                    Local SQLite WAL Today, PostgreSQL Scale Anytime
                  </h3>
                  <p className="text-xs sm:text-sm text-[#6B527A] leading-relaxed">
                    Every tenant, API key hash, credit ledger transaction, and cached token record persists in an always-on embedded SQLite WAL database—automatically upgrading to PostgreSQL when{' '}
                    <code className="font-mono text-[#0284C7]">DATABASE_URL</code> is set. RPC and 42-source keys stay sealed in an AES-256-GCM encrypted vault with verified JSON backup &amp; restore.
                  </p>
                </div>
                <div className="pt-3 border-t border-[#BCE3FA]/70 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-[#5B426B]">
                  <span className="inline-flex items-center gap-1">
                    <Database className="w-3.5 h-3.5 text-[#0284C7]" />
                    SQLite WAL + Postgres Ready
                  </span>
                  <span>AES-256-GCM Vault</span>
                </div>
              </div>
              <div className="sm:col-span-5 bg-[#F4FAFF] overflow-hidden min-h-[210px] order-1 sm:order-2">
                <img
                  src={vaultLedgerImg}
                  alt="Brushed silver and frosted-glass encrypted hardware vault beside translucent pastel-rose and sky-blue SQL ledger plates"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </article>
          </div>

          {/* Interactive Multi-RPC Failover & Caching Simulator */}
          <div id="simulator" className="scroll-mt-20 pt-2">
            <InteractiveMeshSimulator liveTipSlot={status?.tipSlot} />
          </div>
        </section>

        {/* 3. INTERACTIVE SAFETY SCORE LAB */}
        <section id="score-lab" className="scroll-mt-20">
          <SafetyScoreExplorer />
        </section>

        {/* 4. 60-SECOND QUICKSTART */}
        <section id="docs" className="space-y-4 scroll-mt-20">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-bold uppercase tracking-wider text-[#0284C7]">
                Developer Integration
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#3A2449] flex items-center gap-2">
                <Terminal className="w-6 h-6 text-[#EC4899]" />
                60-Second Quickstart
              </h2>
              <p className="text-sm text-[#6B527A]">
                Drop one HTTP header into your trading bot, screener, or wallet backend.
              </p>
            </div>
            <div className="inline-flex rounded-xl bg-white border border-[#BCE3FA] p-1">
              <button
                type="button"
                onClick={() => setActiveSnippet('curl')}
                aria-pressed={activeSnippet === 'curl'}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  activeSnippet === 'curl' ? 'bg-[#EC4899] text-white' : 'text-[#5B426B]'
                }`}
              >
                cURL
              </button>
              <button
                type="button"
                onClick={() => setActiveSnippet('ts')}
                aria-pressed={activeSnippet === 'ts'}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  activeSnippet === 'ts' ? 'bg-[#0EA5E9] text-white' : 'text-[#5B426B]'
                }`}
              >
                TypeScript
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-white border-2 border-[#F9C6DC] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">
                  1. Call Safety Score Endpoint
                </span>
                <button
                  type="button"
                  onClick={() =>
                    copyText('quickstart', activeSnippet === 'curl' ? curlSnippet : tsSnippet)
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] hover:bg-[#FFE3F1] text-xs font-bold text-[#DB2777] cursor-pointer"
                >
                  {copiedId === 'quickstart' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'quickstart' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="p-4 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#4B315E] overflow-x-auto leading-relaxed">
                {activeSnippet === 'curl' ? curlSnippet : tsSnippet}
              </pre>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-[#6B527A]">
                <span>GET /api/v1/tokens/:mint/intelligence</span>
                <span>GET /api/v1/assets/pulse</span>
                <span>GET /api/v1/deployers/:wallet/profile</span>
              </div>
            </div>

            <div className="rounded-2xl bg-white border-2 border-[#BCE3FA] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#0284C7]">
                  2. Receive Transparent 100-Point JSON
                </span>
                <span className="text-xs font-mono text-emerald-600 font-bold">
                  200 OK · 1 Credit
                </span>
              </div>
              <pre className="p-4 rounded-xl bg-[#F4FAFF] border border-[#BCE3FA] text-xs font-mono text-[#4B315E] overflow-x-auto leading-relaxed">
                {sampleResponseJson}
              </pre>
            </div>
          </div>
        </section>

        {/* 5. PRICING, INTERACTIVE CREDIT CALCULATOR, FREE SANDBOX & DIRECT SOLANA PAYMENTS */}
        <section id="pricing" className="space-y-6 scroll-mt-20">
          <div className="space-y-1.5">
            <div className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">
              Transparent Usage Billing
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#3A2449]">
              Start Free, Then Scale With Predictable Credits
            </h2>
            <p className="text-sm text-[#6B527A]">
              No opaque seat fees. Mint a free 500-credit sandbox key in 5 seconds, or fund production bots via Stripe or direct 0% fee Solana transfers.
            </p>
          </div>

          {/* Interactive Credit & Savings Calculator */}
          <CreditCalculatorSection />

          {checkoutNotice && (
            <div className="rounded-2xl bg-[#FFF6FA] border-2 border-[#EC4899] px-4 py-3 text-xs font-semibold text-[#3A2449]">
              {checkoutNotice}
            </div>
          )}

          {/* Minted Key Result Banner */}
          {minted && (
            <div className="rounded-2xl bg-[#ECFDF5] border-2 border-emerald-400 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-700 font-display font-bold text-base">
                  <KeyRound className="w-4 h-4" />
                  Your SOL-MESH API Key is Ready ({minted.credits.toLocaleString()} credits ·{' '}
                  {minted.rpsLimit} RPS)
                </div>
                <button
                  type="button"
                  onClick={() => copyText('minted-key', minted.apiKey)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  {copiedId === 'minted-key' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'minted-key' ? 'Copied Key' : 'Copy API Key'}
                </button>
              </div>
              <div className="p-3 rounded-xl bg-white border border-emerald-300 font-mono text-xs text-[#3A2449] break-all">
                {minted.apiKey}
              </div>
              <p className="text-xs text-emerald-700">
                Save this key now — for security it is stored as a SHA-256 hash on the server and cannot be displayed again. The Quickstart snippets above have been pre-filled with your key.
              </p>
            </div>
          )}

          {/* Free Sandbox Bar */}
          <form
            onSubmit={handleMintSandbox}
            className="rounded-3xl bg-gradient-to-r from-[#FFE3F1] via-[#FFFFFF] to-[#DFF3FF] border-2 border-[#BCE3FA] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <div className="text-xs font-bold uppercase tracking-wider text-[#0284C7]">
                Start Free · No Card Required
              </div>
              <h3 className="font-display text-lg sm:text-xl font-bold text-[#3A2449]">
                500-Credit Sandbox API Key (2 RPS Cap)
              </h3>
              <p className="text-xs sm:text-sm text-[#6B527A]">
                Test live Solana safety scoring right from your terminal or trading bot before upgrading.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
              <label htmlFor="sandbox-project-label" className="sr-only">
                Bot or project name
              </label>
              <input
                id="sandbox-project-label"
                type="text"
                value={sandboxLabel}
                onChange={(e) => setSandboxLabel(e.target.value)}
                placeholder="Bot or project name"
                className="sm:w-52 px-3.5 py-2.5 rounded-xl bg-white border border-[#F9C6DC] text-xs text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
              />
              <button
                type="submit"
                disabled={sandboxBusy}
                className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {sandboxBusy ? 'Minting…' : 'Create Free Key'}
              </button>
            </div>
          </form>
          {sandboxError && (
            <div className="text-xs font-semibold text-rose-600">{sandboxError}</div>
          )}

          {/* Paid Plans */}
          <div className="space-y-2">
            <label className="inline-flex items-center gap-2 text-xs text-[#6B527A]">
              <span>Receipt email (optional):</span>
              <input
                type="email"
                value={checkoutEmail}
                onChange={(e) => setCheckoutEmail(e.target.value)}
                placeholder="dev@yourbot.com"
                className="px-3 py-1.5 rounded-lg bg-white border border-[#BCE3FA] text-xs text-[#3A2449] focus:outline-none focus:border-[#0EA5E9]"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(status?.plans || []).map((plan) => {
              const highlight = plan.id === 'founding_29';
              const rawPayLink = status?.paymentLinks?.[plan.id] || '';
              const payLinkHref = rawPayLink
                ? checkoutEmail.trim()
                  ? `${rawPayLink}?prefilled_email=${encodeURIComponent(checkoutEmail.trim())}`
                  : rawPayLink
                : '';
              return (
                <div
                  key={plan.id}
                  className={`rounded-2xl p-5 flex flex-col justify-between gap-4 border-2 transition-transform hover:-translate-y-0.5 ${
                    highlight
                      ? 'bg-[#FFF6FA] border-[#EC4899] shadow-sm'
                      : 'bg-white border-[#BCE3FA]'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-base font-bold text-[#3A2449]">
                        {plan.label}
                      </span>
                      {highlight && (
                        <span className="text-[11px] font-mono font-bold uppercase text-[#DB2777]">
                          Most Popular
                        </span>
                      )}
                    </div>
                    <div className="font-display text-3xl font-bold text-[#3A2449]">
                      ${plan.priceUsd}
                      <span className="text-xs font-sans font-semibold text-[#7C5D8C]">
                        {plan.mode === 'subscription' ? '/month' : ' one-time'}
                      </span>
                    </div>
                    <div className="text-xs font-mono font-bold text-[#0284C7]">
                      {plan.credits.toLocaleString()} credits · {plan.rpsLimit} RPS
                    </div>
                    <p className="text-xs text-[#6B527A] leading-relaxed">
                      {plan.description}
                    </p>
                  </div>

                  {payLinkHref ? (
                    <a
                      href={payLinkHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold ${
                        highlight
                          ? 'bg-[#EC4899] hover:bg-[#DB2777] text-white'
                          : 'bg-[#0EA5E9] hover:bg-[#0284C7] text-white'
                      }`}
                    >
                      <CreditCard className="w-3.5 h-3.5" />
                      Pay ${plan.priceUsd} via Stripe
                      <ExternalLink className="w-3 h-3 opacity-85" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={checkoutBusy !== null}
                      onClick={() => void handleCheckout(plan)}
                      className={`inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-60 ${
                        highlight
                          ? 'bg-[#EC4899] hover:bg-[#DB2777] text-white'
                          : 'bg-[#0EA5E9] hover:bg-[#0284C7] text-white'
                      }`}
                    >
                      <CreditCard className="w-3.5 h-3.5" />
                      {checkoutBusy === plan.id
                        ? 'Opening Checkout…'
                        : status?.stripeEnabled
                        ? 'Buy with Card / USDC'
                        : `Checkout ($${plan.priceUsd})`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {status?.usdcTreasuryPubkey && (
            <div className="rounded-2xl bg-[#FFF6FA] border-2 border-[#F9C6DC] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#DB2777]">
                  <Wallet className="w-3.5 h-3.5" />
                  Direct Solana Payment · 0% Processor Fee (SOL / USDC)
                </div>
                <p className="text-xs text-[#6B527A] leading-relaxed">
                  Prefer paying directly on-chain? Send USDC or SOL equivalent for any plan above to our receiving wallet and share your transaction signature to activate credits immediately.
                </p>
                <div className="pt-1">
                  <code className="inline-block max-w-full px-3 py-1.5 rounded-lg bg-white border border-[#F9C6DC] text-xs font-mono text-[#3A2449] break-all">
                    {status.usdcTreasuryPubkey}
                  </code>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => copyText('solana-treasury', status.usdcTreasuryPubkey!)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-bold cursor-pointer"
                >
                  {copiedId === 'solana-treasury' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'solana-treasury' ? 'Copied Wallet' : 'Copy Wallet'}
                </button>
                <a
                  href={`https://solscan.io/account/${encodeURIComponent(status.usdcTreasuryPubkey)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#BCE3FA] hover:bg-[#EAF6FF] text-xs font-bold text-[#0369A1]"
                >
                  Solscan
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}
        </section>

        {/* 6. DROP-IN TYPESCRIPT CLIENT */}
        <section className="rounded-3xl bg-white border-2 border-[#BCE3FA] p-5 sm:p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#3A2449] flex items-center gap-2">
                <Code2 className="w-4 h-4 text-[#0284C7]" />
                Drop-In TypeScript Client
              </h2>
              <p className="text-xs text-[#6B527A]">
                Zero dependencies. Paste straight into your Node, Bun, or Deno trading bot.
              </p>
            </div>
            <button
              type="button"
              onClick={() => copyText('sdk', thinClientSnippet)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#F0F9FF] border border-[#BCE3FA] hover:bg-[#DFF3FF] text-[#0369A1] text-xs font-bold cursor-pointer"
            >
              {copiedId === 'sdk' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === 'sdk' ? 'Copied Client' : 'Copy Client'}
            </button>
          </div>
          <pre className="p-4 rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#4B315E] overflow-x-auto leading-relaxed">
            {thinClientSnippet}
          </pre>
        </section>
        </>
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-[#F9C6DC]/70 py-6 mt-4">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#7C5D8C]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="font-display font-bold text-[#3A2449]">SOL-MESH</span>
            <span>Commercial Multi-RPC &amp; Forensic API Engine</span>
            <a href="/llms.txt" target="_blank" rel="noopener noreferrer" className="font-mono hover:text-[#DB2777]">
              /llms.txt
            </a>
            <a href="/openapi.json" target="_blank" rel="noopener noreferrer" className="font-mono hover:text-[#0284C7]">
              /openapi.json
            </a>
            <a href="/api/health" target="_blank" rel="noopener noreferrer" className="font-mono hover:text-[#0284C7]">
              /api/health
            </a>
          </div>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => switchPublicView('exhibit')}
              className="hover:text-[#DB2777] cursor-pointer"
            >
              Live Exhibit
            </button>
            <button
              type="button"
              onClick={() => switchPublicView('overview', '#score-lab')}
              className="hover:text-[#DB2777] cursor-pointer"
            >
              Score Lab
            </button>
            <button
              type="button"
              onClick={() => switchPublicView('overview', '#pricing')}
              className="hover:text-[#DB2777] cursor-pointer"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={onOpenConsole}
              className="text-[#0284C7] hover:text-[#DB2777] font-semibold cursor-pointer"
            >
              Operator Console →
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
