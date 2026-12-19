import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Layers,
  RefreshCw,
  Send,
  Zap,
} from 'lucide-react';
import {
  simulateRpcRouting,
  type SimRoutingPolicy,
  type SimRpcNodeState,
} from '../../utils/marketingSim';

interface InteractiveMeshSimulatorProps {
  liveTipSlot?: number;
}

const INITIAL_NODES: SimRpcNodeState[] = [
  {
    id: 'primary',
    name: 'Helius Primary',
    region: 'us-east-1',
    baseLatencyMs: 36,
    slotOffset: 0,
    degraded: false,
  },
  {
    id: 'secondary',
    name: 'Triton Secondary',
    region: 'eu-central-1',
    baseLatencyMs: 51,
    slotOffset: 1,
    degraded: false,
  },
  {
    id: 'backup',
    name: 'QuickNode Backup',
    region: 'us-west-2',
    baseLatencyMs: 66,
    slotOffset: 1,
    degraded: false,
  },
];

const POLICY_OPTIONS: Array<{
  id: SimRoutingPolicy;
  label: string;
  caption: string;
}> = [
  {
    id: 'SMART_BALANCED',
    label: 'Smart Balanced',
    caption: 'Weighs slot freshness, health score, and cost weight',
  },
  {
    id: 'HEDGED_PARALLEL',
    label: 'Hedged Parallel',
    caption: 'Races two healthy RPCs and returns the fastest slot-fresh read',
  },
  {
    id: 'LOWEST_LATENCY',
    label: 'Lowest Latency',
    caption: 'Routes straight to the lowest EWMA latency node',
  },
];

export const InteractiveMeshSimulator: React.FC<InteractiveMeshSimulatorProps> = ({
  liveTipSlot,
}) => {
  const [policy, setPolicy] = useState<SimRoutingPolicy>('SMART_BALANCED');
  const [nodes, setNodes] = useState<SimRpcNodeState[]>(INITIAL_NODES);
  const [cacheHit, setCacheHit] = useState<boolean>(false);
  const [burstCount, setBurstCount] = useState<number>(1);
  const [burstFlash, setBurstFlash] = useState<boolean>(false);

  const tipSlot = liveTipSlot && liveTipSlot > 0 ? liveTipSlot : 318_442_910;

  const result = useMemo(
    () =>
      simulateRpcRouting({
        policy,
        nodes,
        cacheHit,
        tipSlot: tipSlot + burstCount,
      }),
    [policy, nodes, cacheHit, tipSlot, burstCount]
  );

  const toggleNodeDegraded = (nodeId: SimRpcNodeState['id']) => {
    setCacheHit(false);
    setNodes((prev) =>
      prev.map((n) => (n.id === nodeId ? { ...n, degraded: !n.degraded } : n))
    );
  };

  const triggerBurst = () => {
    setBurstCount((c) => c + 1);
    setBurstFlash(true);
    window.setTimeout(() => setBurstFlash(false), 450);
  };

  const resetSimulation = () => {
    setPolicy('SMART_BALANCED');
    setNodes(INITIAL_NODES);
    setCacheHit(false);
    setBurstCount(1);
  };

  const isFlowFast = policy === 'HEDGED_PARALLEL' || policy === 'LOWEST_LATENCY';

  return (
    <div className="rounded-3xl bg-white border-2 border-[#BCE3FA] p-5 sm:p-7 space-y-6 shadow-sm">
      {/* Header & Controls */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
        <div className="space-y-1.5 max-w-xl">
          <div className="text-xs font-bold uppercase tracking-wider text-[#0284C7]">
            Interactive Architecture Sandbox · Click Nodes to Test Failover
          </div>
          <h3 className="font-display text-2xl sm:text-3xl font-bold text-[#3A2449] tracking-tight">
            Watch Multi-RPC Failover &amp; Slot-Safe Caching Live
          </h3>
          <p className="text-sm text-[#6B527A] leading-relaxed">
            Switch routing policies, toggle Edge LRU Cache, or knock out the Primary RPC to see how SOL-MESH protects your bot from lag spikes and 5xx outages.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={triggerBurst}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#EC4899] hover:bg-[#DB2777] text-white text-xs font-bold cursor-pointer transition-transform active:scale-95"
          >
            <Send className="w-3.5 h-3.5" />
            Send Request #{burstCount}
          </button>
          <button
            type="button"
            onClick={() => setCacheHit((v) => !v)}
            aria-pressed={cacheHit}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
              cacheHit
                ? 'bg-[#DFF3FF] border-[#0EA5E9] text-[#0369A1]'
                : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#5B426B] hover:border-[#EC4899]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            {cacheHit ? 'LRU Cache: HIT (6ms)' : 'LRU Cache: MISS'}
          </button>
          <button
            type="button"
            onClick={resetSimulation}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white border border-[#BCE3FA] hover:bg-[#F4FAFF] text-xs font-semibold text-[#5B426B] cursor-pointer"
            aria-label="Reset RPC simulation"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Policy selector tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5" role="group" aria-label="Routing policy selector">
        {POLICY_OPTIONS.map((opt) => {
          const active = policy === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setPolicy(opt.id);
                setCacheHit(false);
              }}
              aria-pressed={active}
              className={`text-left p-3.5 rounded-2xl border-2 transition-all cursor-pointer ${
                active
                  ? 'bg-[#FFF6FA] border-[#EC4899]'
                  : 'bg-[#F4FAFF]/70 border-[#BCE3FA] hover:border-[#0EA5E9]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-bold text-[#3A2449]">
                  {opt.label}
                </span>
                <span
                  className={`text-[10px] font-mono font-bold uppercase ${
                    active ? 'text-[#DB2777]' : 'text-[#7C5D8C]'
                  }`}
                >
                  {active ? 'Active' : 'Select'}
                </span>
              </div>
              <p className="text-xs text-[#6B527A] mt-1 leading-snug">{opt.caption}</p>
            </button>
          );
        })}
      </div>

      {/* Visual Animated Mesh Flow Diagram + Clickable RPC Nodes */}
      <div className="rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] p-4 sm:p-5 space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1.2fr] items-center gap-4">
          {/* Left: Client -> Router SVG Flow */}
          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch gap-3">
            <div className="rounded-2xl bg-white border border-[#BCE3FA] p-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-mono uppercase text-[#0284C7] font-semibold">
                  Your Trading Bot / App
                </div>
                <div className="font-display text-sm font-bold text-[#3A2449]">
                  GET /api/v1/tokens/:mint/score
                </div>
              </div>
              <span
                className={`text-xs font-mono font-bold transition-transform ${
                  burstFlash ? 'scale-110 text-[#DB2777]' : 'text-[#0284C7]'
                }`}
              >
                Req #{burstCount}
              </span>
            </div>

            {/* Animated Vertical Downward SVG Optical Conduit */}
            <div className="flex items-center justify-center py-0.5" aria-hidden="true">
              <svg viewBox="0 0 36 44" className="w-9 h-11 overflow-visible">
                <path
                  d="M 18 4 L 18 36"
                  fill="none"
                  stroke="#BCE3FA"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <path
                  d="M 18 4 L 18 36"
                  fill="none"
                  stroke={result.cacheHit ? '#0EA5E9' : '#EC4899'}
                  strokeWidth="3"
                  strokeLinecap="round"
                  className={isFlowFast ? 'mesh-packet-flow-fast' : 'mesh-packet-flow'}
                />
                <circle cx="18" cy="4" r="4" fill="#0EA5E9" />
                <path
                  d="M 12 31 L 18 39 L 24 31"
                  fill="none"
                  stroke={result.cacheHit ? '#0EA5E9' : '#EC4899'}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            {/* SOL-MESH Router Core */}
            <div
              className={`rounded-2xl border-2 p-4 transition-colors ${
                result.cacheHit
                  ? 'bg-[#EAF6FF] border-[#0EA5E9]'
                  : 'bg-white border-[#EC4899]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[#DB2777]" />
                  <span className="font-display text-sm font-bold text-[#3A2449]">
                    SOL-MESH Router + 15s LRU
                  </span>
                </div>
                <span className="text-[11px] font-mono font-bold text-[#0284C7]">
                  {result.httpStatus} OK
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] font-mono text-[#5B426B]">
                <div>
                  <span className="text-[#7C5D8C]">Latency: </span>
                  <strong className="text-[#3A2449]">{result.latencyMs}ms</strong>
                </div>
                <div>
                  <span className="text-[#7C5D8C]">Credits: </span>
                  <strong className="text-[#3A2449]">{result.creditsCharged}</strong>
                </div>
                <div className="col-span-2 truncate">
                  <span className="text-[#7C5D8C]">minContextSlot: </span>
                  <strong className="text-[#3A2449]">
                    {result.minContextSlot.toLocaleString()}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Center Animated Fan-Out Conduits (desktop SVG) */}
          <div className="hidden lg:flex items-center justify-center" aria-hidden="true">
            <svg viewBox="0 0 110 210" className="w-24 h-52 overflow-visible">
              {nodes.map((node, idx) => {
                const targetY = idx === 0 ? 35 : idx === 1 ? 105 : 175;
                const isActive = !result.cacheHit && result.activeNodes.includes(node.id);
                const isWinner = result.servedBy === node.id;
                const d = `M 4 105 C 48 105, 58 ${targetY}, 106 ${targetY}`;
                return (
                  <g key={node.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke={node.degraded ? '#F43F5E' : '#BCE3FA'}
                      strokeOpacity={node.degraded ? 0.35 : 0.7}
                      strokeWidth="2.5"
                      strokeDasharray={node.degraded ? '4 5' : undefined}
                    />
                    {isActive && (
                      <path
                        d={d}
                        fill="none"
                        stroke={isWinner ? '#EC4899' : '#0EA5E9'}
                        strokeWidth={isWinner ? '3.5' : '2.5'}
                        strokeLinecap="round"
                        className={isFlowFast ? 'mesh-packet-flow-fast' : 'mesh-packet-flow'}
                      />
                    )}
                  </g>
                );
              })}
              <circle cx="4" cy="105" r="5" fill="#EC4899" />
            </svg>
          </div>

          {/* Right: 3 Interactive Upstream Solana RPC Nodes */}
          <div className="space-y-2.5">
            {nodes.map((node) => {
              const isWinner = result.servedBy === node.id;
              const isRaced = result.activeNodes.includes(node.id);
              return (
                <div
                  key={node.id}
                  className={`rounded-2xl p-3.5 border-2 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                    node.degraded
                      ? 'bg-[#FFF1F5] border-rose-300 opacity-90'
                      : isWinner
                      ? 'bg-white border-[#EC4899] shadow-xs'
                      : isRaced
                      ? 'bg-[#F4FAFF] border-[#0EA5E9]'
                      : 'bg-white/90 border-[#BCE3FA]'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      {node.degraded ? (
                        <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                      ) : (
                        <CheckCircle2
                          className={`w-4 h-4 shrink-0 ${
                            isWinner ? 'text-[#EC4899]' : 'text-emerald-500'
                          }`}
                        />
                      )}
                      <span className="font-display text-sm font-bold text-[#3A2449] truncate">
                        {node.name}
                      </span>
                      <span className="text-[11px] font-mono text-[#7C5D8C] shrink-0">
                        {node.region}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#6B527A] pl-6 truncate">
                      {node.degraded
                        ? 'Slot lag (-42 slots) · circuit open'
                        : isWinner
                        ? `Served · ${node.baseLatencyMs}ms · slot ${(
                            tipSlot +
                            burstCount -
                            node.slotOffset
                          ).toLocaleString()}`
                        : isRaced
                        ? `Hedged standby · ${node.baseLatencyMs}ms`
                        : result.cacheHit
                        ? 'Idle (Edge cache absorbed request)'
                        : `Healthy standby · ${node.baseLatencyMs}ms`}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleNodeDegraded(node.id)}
                    aria-pressed={node.degraded}
                    className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border cursor-pointer transition-colors shrink-0 self-start sm:self-center ${
                      node.degraded
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-700 hover:bg-emerald-100'
                        : 'bg-[#FFF6FA] border-[#F9C6DC] text-[#DB2777] hover:bg-[#FFE3F1]'
                    }`}
                  >
                    {node.degraded
                      ? `Restore ${node.id === 'primary' ? 'Primary' : node.id === 'secondary' ? 'Secondary' : 'Backup'}`
                      : `Simulate ${node.id === 'primary' ? 'Primary' : node.id === 'secondary' ? 'Secondary' : 'Backup'} Outage`}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Live Trace Footer Bar */}
        <div className="rounded-xl bg-white border border-[#BCE3FA] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start sm:items-center gap-2.5">
            {result.failoverTriggered ? (
              <Zap className="w-4 h-4 text-[#EC4899] shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <Activity className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5 sm:mt-0" />
            )}
            <div>
              <div className="text-xs font-bold text-[#3A2449]">{result.traceTitle}</div>
              <div className="text-xs text-[#6B527A]">{result.traceDetail}</div>
            </div>
          </div>
          <div className="text-[11px] font-mono font-bold text-[#0284C7] shrink-0">
            Slot {result.slotServed.toLocaleString()} · {result.latencyMs}ms
          </div>
        </div>
      </div>
    </div>
  );
};
