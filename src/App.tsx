import React, { useEffect, useState } from 'react';
import {
  ClipboardCheck,
  Code2,
  Database,
  Gift,
  Globe,
  Layers,
  Lock,
  LogOut,
  Moon,
  Radio,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  Unlock,
  Users,
} from 'lucide-react';
import type { RoutingPolicy } from '../shared/types';
import { ApiPlaygroundTab } from './components/ApiPlaygroundTab';
import { AuditPatchesTab } from './components/AuditPatchesTab';
import { GatewayTenantsTab } from './components/GatewayTenantsTab';
import { IndexerIntelligenceTab } from './components/IndexerIntelligenceTab';
import { MeshOverviewTab } from './components/MeshOverviewTab';
import { OperatorAuthGate } from './components/OperatorAuthGate';
import { PublicLandingPage } from './components/PublicLandingPage';
import { RpcPoolVaultTab } from './components/RpcPoolVaultTab';
import { TrialKeysTab } from './components/TrialKeysTab';
import { WebhooksStreamsTab } from './components/WebhooksStreamsTab';
import { useMeshSocket } from './hooks/useMeshSocket';
import { onOperatorUnauthorized, setOperatorToken, adminFetch } from './utils/adminAuth';
import { fmtSlot, fmtUsd } from './utils/format';

type TabId = 'overview' | 'pool' | 'indexer' | 'gateway' | 'trials' | 'playground' | 'webhooks' | 'audit';

const TABS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Mesh Overview', icon: Layers },
  { id: 'pool', label: 'RPC Pool & Vault', icon: Server },
  { id: 'indexer', label: 'Indexer & Intel', icon: ShieldCheck },
  { id: 'gateway', label: 'Gateway & P&L', icon: Users },
  { id: 'trials', label: 'Trial Keys', icon: Gift },
  { id: 'playground', label: 'API Playground', icon: Code2 },
  { id: 'webhooks', label: 'Webhooks & SSE', icon: Radio },
  { id: 'audit', label: 'Audit & Patches', icon: ClipboardCheck },
];

const ROUTING_POLICIES: Array<{ value: RoutingPolicy; label: string }> = [
  { value: 'SMART_BALANCED', label: 'SMART_BALANCED' },
  { value: 'LOWEST_LATENCY', label: 'LOWEST_LATENCY' },
  { value: 'CHEAPEST_PER_METHOD', label: 'CHEAPEST_PER_METHOD' },
  { value: 'HEDGED_PARALLEL', label: 'HEDGED_PARALLEL' },
  { value: 'STRICT_PRIORITY', label: 'STRICT_PRIORITY' },
];

function isConsolePath(pathname: string): boolean {
  return pathname === '/console' || pathname.startsWith('/console/') || pathname === '/admin' || pathname.startsWith('/admin/');
}

interface OperatorConsoleProps {
  darkMode: boolean;
  onToggleDark: () => void;
  onBackToDocs: () => void;
  onSignOut: () => void;
}

function OperatorConsole({ darkMode, onToggleDark, onBackToDocs, onSignOut }: OperatorConsoleProps) {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [sessionApiKey, setSessionApiKey] = useState('');
  const { snapshot, waterfall, latestAsset, latestDelivery, connected, refreshSnapshot } =
    useMeshSocket(true);

  const handlePolicyChange = async (policy: RoutingPolicy) => {
    await adminFetch('/api/admin/router-config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy }),
    });
    await refreshSnapshot();
  };

  return (
    <div className="min-h-screen text-[#3A2449] flex flex-col">
      {/* Persistent Pastel Kawaii Header Bar */}
      <header className="sticky top-0 z-30 bg-white/85 backdrop-blur-md border-b-2 border-[#F9C6DC] shadow-[0_4px_20px_-8px_rgba(236,72,153,0.18)]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 shrink-0">
            <img
              src="/src/assets/images/solmesh_kawaii_mascot_1797696118802.jpg"
              alt="SOL-MESH mascot"
              className="w-10 h-10 rounded-2xl object-cover border-2 border-[#F9C6DC] shadow-sm"
            />
            <div className="flex flex-col leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="font-display text-lg font-bold tracking-tight bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] bg-clip-text text-transparent whitespace-nowrap">
                  SOL-MESH
                </span>
                <Sparkles className="w-3.5 h-3.5 text-[#F472B6]" aria-hidden="true" />
              </div>
              <span className="hidden xl:inline text-[10px] font-semibold text-[#7C5D8C] whitespace-nowrap">
                Operator Command Center
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 overflow-x-auto no-scrollbar text-xs font-mono tabular-nums">
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFF0F7] border border-[#F9C6DC] whitespace-nowrap shrink-0">
              <span
                className={`w-2 h-2 rounded-full ${
                  connected ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
                aria-hidden="true"
              />
              <span className="text-[#7C5D8C] font-sans font-semibold">Tip</span>
              <span className="text-[#3A2449] font-bold">
                {fmtSlot(snapshot?.tipSlot)}
              </span>
            </div>

            <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F0F9FF] border border-[#BCE3FA] whitespace-nowrap shrink-0">
              <span className="text-[#0369A1] font-sans font-semibold">Synced</span>
              <span className="text-[#3A2449] font-bold">
                {snapshot?.syncedProviderCount ?? 0}/{snapshot?.enabledProviderCount ?? 0}
              </span>
            </div>

            <div className="hidden lg:flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <span className="text-[#7C5D8C] font-sans font-semibold">Cache</span>
              <span className="text-emerald-600 font-bold">
                {(snapshot?.cacheStats.hitRatePct ?? 0).toFixed(1)}%
              </span>
            </div>

            <div className="hidden xl:flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <span className="text-[#7C5D8C] font-sans font-semibold">Burn/MRR</span>
              <span className="text-[#3A2449] font-semibold">
                {fmtUsd(snapshot?.monthlyUpstreamBurnUsd)} /{' '}
                <span className="text-emerald-600 font-bold">{fmtUsd(snapshot?.monthlyMrrUsd)}</span>
              </span>
            </div>

            <label className="hidden sm:flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <span className="text-[#7C5D8C] font-sans font-semibold">Route</span>
              <select
                aria-label="Routing policy"
                value={snapshot?.routingConfig.policy || 'SMART_BALANCED'}
                onChange={(e) => void handlePolicyChange(e.target.value as RoutingPolicy)}
                className="px-2.5 py-1 rounded-xl bg-[#F0F9FF] border border-[#7DD3FC] text-[11px] font-bold text-[#0369A1] focus:outline-none focus:border-[#EC4899] cursor-pointer"
              >
                {ROUTING_POLICIES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="hidden md:flex items-center gap-1 text-[11px] font-bold whitespace-nowrap shrink-0">
              {snapshot?.vaultLocked ? (
                <Lock className="w-3.5 h-3.5 text-amber-600" />
              ) : (
                <Unlock className="w-3.5 h-3.5 text-emerald-600" />
              )}
              <span className={snapshot?.vaultLocked ? 'text-amber-600' : 'text-emerald-600'}>
                {snapshot?.vaultLocked ? 'LOCKED' : 'VAULT'}
              </span>
            </div>

            <div className="hidden xl:flex items-center gap-1 text-[11px] text-[#7C5D8C] whitespace-nowrap shrink-0">
              <Database className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>{snapshot?.persistenceMode || 'SQLITE_LOCAL'}</span>
            </div>

            <button
              type="button"
              onClick={onBackToDocs}
              title="View public developer landing page"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F0F9FF] hover:bg-[#DFF3FF] border border-[#BCE3FA] text-[#0369A1] text-[11px] font-bold font-sans whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Docs</span>
            </button>

            <button
              type="button"
              onClick={onToggleDark}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFEBF4] hover:bg-[#FFE3F1] border border-[#F9C6DC] text-[#DB2777] text-[11px] font-bold font-sans transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              {darkMode ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-600" />
                  <span className="hidden sm:inline">Light</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-[#0284C7]" />
                  <span className="hidden sm:inline">Dark</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onSignOut}
              title="Lock operator console"
              aria-label="Lock operator console"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-[#FFE4EF] border border-[#F9C6DC] text-[#6B527A] hover:text-[#BE123C] text-[11px] font-bold font-sans whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Lock</span>
            </button>
          </div>
        </div>

        {/* 7-Tab Cute Navigation Strip */}
        <nav
          aria-label="SOL-MESH sections"
          className="max-w-[1440px] mx-auto px-4 sm:px-6 flex items-center gap-1.5 overflow-x-auto border-t border-[#F9C6DC]/60 bg-[#FFF9FC]/80 py-1.5"
        >
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-gradient-to-r from-[#EC4899] to-[#0EA5E9] text-white shadow-sm'
                    : 'text-[#6B527A] hover:text-[#DB2777] hover:bg-[#FFE8F3]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'overview' && (
          <MeshOverviewTab
            snapshot={snapshot}
            waterfall={waterfall}
            onRefresh={refreshSnapshot}
            onNavigateTab={(t) => setActiveTab(t as TabId)}
          />
        )}
        {activeTab === 'pool' && (
          <RpcPoolVaultTab snapshot={snapshot} onRefresh={refreshSnapshot} />
        )}
        {activeTab === 'indexer' && (
          <IndexerIntelligenceTab
            snapshot={snapshot}
            latestAsset={latestAsset}
            onRefresh={refreshSnapshot}
          />
        )}
        {activeTab === 'gateway' && (
          <GatewayTenantsTab
            mintedKey={sessionApiKey}
            onMintedKey={setSessionApiKey}
            onUseKeyInPlayground={(key) => {
              setSessionApiKey(key);
              setActiveTab('playground');
            }}
          />
        )}
        {activeTab === 'trials' && (
          <TrialKeysTab
            onUseKeyInPlayground={(key) => {
              setSessionApiKey(key);
              setActiveTab('playground');
            }}
          />
        )}
        {activeTab === 'playground' && (
          <ApiPlaygroundTab
            activeApiKey={sessionApiKey}
            onApiKeyChange={setSessionApiKey}
            onNavigateTab={(t) => setActiveTab(t as TabId)}
          />
        )}
        {activeTab === 'webhooks' && (
          <WebhooksStreamsTab activeApiKey={sessionApiKey} latestDelivery={latestDelivery} />
        )}
        {activeTab === 'audit' && (
          <AuditPatchesTab snapshot={snapshot} onRefresh={refreshSnapshot} />
        )}
      </main>
    </div>
  );
}

export default function App() {
  const [routeMode, setRouteMode] = useState<'public' | 'console'>(() =>
    typeof window !== 'undefined' && isConsolePath(window.location.pathname) ? 'console' : 'public'
  );
  // Operator token stays strictly in JS memory
  const [operatorToken, setOperatorTokenState] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('solmesh-theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('solmesh-theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage failures in restricted contexts
    }
  }, [darkMode]);

  useEffect(() => {
    const onPop = () => {
      setRouteMode(isConsolePath(window.location.pathname) ? 'console' : 'public');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    onOperatorUnauthorized(() => {
      setOperatorTokenState(null);
    });
    return () => onOperatorUnauthorized(null);
  }, []);

  const navigate = (next: 'public' | 'console') => {
    const targetPath = next === 'console' ? '/console' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRouteMode(next);
  };

  const handleAuthenticated = (token: string) => {
    setOperatorToken(token);
    setOperatorTokenState(token);
  };

  const handleSignOut = () => {
    setOperatorToken(null);
    setOperatorTokenState(null);
  };

  if (routeMode === 'public') {
    return (
      <PublicLandingPage
        darkMode={darkMode}
        onToggleDark={() => setDarkMode((p) => !p)}
        onOpenConsole={() => navigate('console')}
      />
    );
  }

  if (!operatorToken) {
    return (
      <OperatorAuthGate
        onAuthenticated={handleAuthenticated}
        onBackToDocs={() => navigate('public')}
      />
    );
  }

  return (
    <OperatorConsole
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((p) => !p)}
      onBackToDocs={() => navigate('public')}
      onSignOut={handleSignOut}
    />
  );
}
