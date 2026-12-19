import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import {
  TOKEN_ARCHETYPES,
  simulateSafetyScore,
  type SafetyScoreInputs,
} from '../../utils/marketingSim';

export const SafetyScoreExplorer: React.FC = () => {
  const [activeArchetypeId, setActiveArchetypeId] = useState<string>(TOKEN_ARCHETYPES[0].id);
  const [inputs, setInputs] = useState<SafetyScoreInputs>(TOKEN_ARCHETYPES[0].inputs);

  const result = useMemo(() => simulateSafetyScore(inputs), [inputs]);

  const selectArchetype = (id: string) => {
    const found = TOKEN_ARCHETYPES.find((a) => a.id === id);
    if (!found) return;
    setActiveArchetypeId(found.id);
    setInputs(found.inputs);
  };

  const updateInput = <K extends keyof SafetyScoreInputs>(
    key: K,
    value: SafetyScoreInputs[K]
  ) => {
    setActiveArchetypeId('custom');
    setInputs((prev) => ({ ...prev, [key]: value }));
  };

  const gaugeRadius = 52;
  const gaugeCircumference = 2 * Math.PI * gaugeRadius;
  const gaugeOffset = gaugeCircumference * (1 - result.total / 100);

  const scoreAccent =
    result.band === 'LOW_RISK'
      ? { stroke: '#10B981', text: 'text-emerald-600', bar: 'bg-emerald-500' }
      : result.band === 'MODERATE_RISK'
      ? { stroke: '#0EA5E9', text: 'text-[#0284C7]', bar: 'bg-[#0EA5E9]' }
      : result.band === 'ELEVATED_RISK'
      ? { stroke: '#F59E0B', text: 'text-amber-600', bar: 'bg-amber-500' }
      : { stroke: '#F43F5E', text: 'text-rose-600', bar: 'bg-rose-500' };

  return (
    <div className="rounded-3xl bg-white border-2 border-[#F9C6DC] p-5 sm:p-7 space-y-6 shadow-sm">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="text-xs font-bold uppercase tracking-wider text-[#DB2777]">
            Transparent Option-A Derivative Indexing · Zero Black-Box Scoring
          </div>
          <h3 className="font-display text-2xl sm:text-3xl font-bold text-[#3A2449] tracking-tight">
            Interactive 100-Point Solana Safety Score Lab
          </h3>
          <p className="text-sm text-[#6B527A] leading-relaxed">
            Pick a realistic Solana token profile or adjust on-chain risk switches yourself to inspect the exact 5-pillar math your bot receives from <code className="font-mono text-[#0284C7]">/api/v1/tokens/:mint/score</code>.
          </p>
        </div>
      </div>

      {/* Archetype Preset Selector */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5" role="group" aria-label="Solana token archetype presets">
        {TOKEN_ARCHETYPES.map((arch) => {
          const active = activeArchetypeId === arch.id;
          return (
            <button
              key={arch.id}
              type="button"
              onClick={() => selectArchetype(arch.id)}
              aria-pressed={active}
              className={`text-left p-3.5 rounded-2xl border-2 transition-all cursor-pointer ${
                active
                  ? 'bg-[#FFF6FA] border-[#EC4899]'
                  : 'bg-[#F4FAFF]/60 border-[#BCE3FA] hover:border-[#0EA5E9]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold text-[#0284C7]">
                  ${arch.symbol}
                </span>
                <span className="text-[10px] font-mono text-[#7C5D8C]">
                  {arch.mintPreview}
                </span>
              </div>
              <div className="font-display text-sm font-bold text-[#3A2449] mt-1">
                {arch.name}
              </div>
              <p className="text-[11px] text-[#6B527A] mt-0.5 line-clamp-2 leading-snug">
                {arch.summary}
              </p>
            </button>
          );
        })}
      </div>

      {/* Main Split: Left Interactive Controls | Right Live Score Readout & 5 Pillars */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Risk Factor Controls */}
        <div className="lg:col-span-5 rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#5B426B]">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#EC4899]" />
            Adjust On-Chain Forensic Signals
          </div>

          {/* Toggle switches */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() =>
                updateInput('mintAuthorityRevoked', !inputs.mintAuthorityRevoked)
              }
              aria-pressed={inputs.mintAuthorityRevoked}
              className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                inputs.mintAuthorityRevoked
                  ? 'bg-white border-emerald-300 text-[#3A2449]'
                  : 'bg-[#FFF1F5] border-rose-300 text-[#3A2449]'
              }`}
            >
              <div className="text-[11px] font-bold">Mint Authority</div>
              <div
                className={`text-xs font-mono font-bold mt-0.5 ${
                  inputs.mintAuthorityRevoked ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {inputs.mintAuthorityRevoked ? 'Revoked (+18)' : 'Active (0)'}
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                updateInput('freezeAuthorityRevoked', !inputs.freezeAuthorityRevoked)
              }
              aria-pressed={inputs.freezeAuthorityRevoked}
              className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                inputs.freezeAuthorityRevoked
                  ? 'bg-white border-emerald-300 text-[#3A2449]'
                  : 'bg-[#FFF1F5] border-rose-300 text-[#3A2449]'
              }`}
            >
              <div className="text-[11px] font-bold">Freeze Authority</div>
              <div
                className={`text-xs font-mono font-bold mt-0.5 ${
                  inputs.freezeAuthorityRevoked ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {inputs.freezeAuthorityRevoked ? 'Revoked (+12)' : 'Enabled (0)'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => updateInput('lpLockedOrBurned', !inputs.lpLockedOrBurned)}
              aria-pressed={inputs.lpLockedOrBurned}
              className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                inputs.lpLockedOrBurned
                  ? 'bg-white border-emerald-300 text-[#3A2449]'
                  : 'bg-[#FFF1F5] border-rose-300 text-[#3A2449]'
              }`}
            >
              <div className="text-[11px] font-bold">Liquidity Pool (LP)</div>
              <div
                className={`text-xs font-mono font-bold mt-0.5 ${
                  inputs.lpLockedOrBurned ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {inputs.lpLockedOrBurned ? 'Locked / Burned' : 'Unlocked Risk'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => updateInput('rugCheckClean', !inputs.rugCheckClean)}
              aria-pressed={inputs.rugCheckClean}
              className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                inputs.rugCheckClean
                  ? 'bg-white border-emerald-300 text-[#3A2449]'
                  : 'bg-[#FFF1F5] border-rose-300 text-[#3A2449]'
              }`}
            >
              <div className="text-[11px] font-bold">RugCheck &amp; GoPlus</div>
              <div
                className={`text-xs font-mono font-bold mt-0.5 ${
                  inputs.rugCheckClean ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {inputs.rugCheckClean ? 'Clean Audit' : 'Forensic Alert'}
              </div>
            </button>
          </div>

          {/* Sliders */}
          <div className="space-y-3 pt-1">
            <label className="block space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#3A2449]">
                <span>Top-10 Wallet Supply Concentration</span>
                <span className="font-mono font-bold text-[#DB2777]">
                  {inputs.top10HolderPct}%
                </span>
              </div>
              <input
                type="range"
                min={8}
                max={85}
                step={1}
                value={inputs.top10HolderPct}
                onChange={(e) =>
                  updateInput('top10HolderPct', Number(e.target.value))
                }
                aria-label="Top-10 Wallet Supply Concentration"
                className="w-full accent-[#EC4899] cursor-pointer"
              />
            </label>

            <label className="block space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#3A2449]">
                <span>Deployer Wallet On-Chain Age</span>
                <span className="font-mono font-bold text-[#0284C7]">
                  {inputs.deployerAgeDays} days
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={365}
                step={5}
                value={inputs.deployerAgeDays}
                onChange={(e) =>
                  updateInput('deployerAgeDays', Number(e.target.value))
                }
                aria-label="Deployer Wallet On-Chain Age"
                className="w-full accent-[#0EA5E9] cursor-pointer"
              />
            </label>
          </div>
        </div>

        {/* Right: Animated Score Gauge + 5-Pillar Breakdown + Bot Verdict */}
        <div className="lg:col-span-7 rounded-2xl bg-[#F4FAFF] border border-[#BCE3FA] p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col sm:flex-row items-center gap-5">
            {/* Animated Circular SVG Gauge */}
            <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
              <svg viewBox="0 0 128 128" className="w-full h-full -rotate-90">
                <circle
                  cx="64"
                  cy="64"
                  r={gaugeRadius}
                  fill="none"
                  stroke="#E0F2FE"
                  strokeWidth="10"
                />
                <circle
                  cx="64"
                  cy="64"
                  r={gaugeRadius}
                  fill="none"
                  stroke={scoreAccent.stroke}
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeDasharray={gaugeCircumference}
                  strokeDashoffset={gaugeOffset}
                  style={{ transition: 'stroke-dashoffset 320ms ease, stroke 240ms ease' }}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span
                  data-testid="safety-score-total"
                  className="font-display text-3xl font-bold text-[#3A2449] leading-none"
                >
                  {result.total}
                </span>
                <span className="text-[11px] font-mono text-[#7C5D8C] mt-0.5">/ 100</span>
              </div>
            </div>

            <div className="space-y-2 flex-1 text-center sm:text-left">
              <div className="inline-flex items-center gap-1.5 text-sm font-bold">
                {result.band === 'LOW_RISK' ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-500" />
                ) : result.band === 'CRITICAL_RISK' ? (
                  <AlertOctagon className="w-4 h-4 text-rose-500" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-amber-500" />
                )}
                <span className={scoreAccent.text}>{result.bandLabel}</span>
              </div>
              <div className="text-xs font-mono text-[#4B315E]">
                Bot Policy Action:{' '}
                <strong className="text-[#3A2449]">{result.botAction}</strong>
              </div>
              <div className="text-xs text-[#6B527A] leading-relaxed">
                {result.riskFlags.length === 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Zero risk flags triggered across all 5 derivative scoring pillars.
                  </span>
                ) : (
                  <div className="flex flex-wrap justify-center sm:justify-start gap-1.5 pt-0.5">
                    {result.riskFlags.map((flag) => (
                      <code
                        key={flag}
                        className="px-2 py-0.5 rounded-md bg-[#FFF1F5] border border-rose-200 text-rose-600 text-[10px] font-mono font-semibold"
                      >
                        {flag}
                      </code>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 5-Pillar Horizontal Progress Bars */}
          <div className="space-y-2.5 pt-2 border-t border-[#BCE3FA]/70">
            {result.pillars.map((pillar) => {
              const pct = Math.round((pillar.score / pillar.max) * 100);
              return (
                <div key={pillar.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-[#3A2449]">{pillar.label}</span>
                    <span className="font-mono text-[11px] text-[#5B426B]">
                      <strong className="text-[#3A2449]">{pillar.score}</strong> / {pillar.max}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-white border border-[#BCE3FA]/70 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        pct >= 75
                          ? 'bg-emerald-400'
                          : pct >= 45
                          ? 'bg-[#0EA5E9]'
                          : 'bg-[#EC4899]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-[#7C5D8C]">{pillar.detail}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
