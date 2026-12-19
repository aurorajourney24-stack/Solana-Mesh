import React, { useMemo, useState } from 'react';
import { Calculator, Sparkles, TrendingDown } from 'lucide-react';
import { estimateBotMonthlyUsage } from '../../utils/marketingSim';

export const CreditCalculatorSection: React.FC = () => {
  const [dailyChecks, setDailyChecks] = useState<number>(2500);
  const [cacheHitPct, setCacheHitPct] = useState<number>(68);
  const [mode, setMode] = useState<'score' | 'deep'>('score');

  const estimate = useMemo(
    () =>
      estimateBotMonthlyUsage({
        dailyTokenChecks: dailyChecks,
        cacheHitPct,
        mode,
      }),
    [dailyChecks, cacheHitPct, mode]
  );

  return (
    <div className="rounded-3xl bg-white border-2 border-[#BCE3FA] p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0284C7]">
            <Calculator className="w-3.5 h-3.5" />
            Interactive Volume &amp; RPC Savings Estimator
          </div>
          <h3 className="font-display text-xl font-bold text-[#3A2449]">
            Size Your Bot Credits Before You Buy
          </h3>
        </div>

        <div className="inline-flex rounded-xl bg-[#FFF6FA] border border-[#F9C6DC] p-1 self-start">
          <button
            type="button"
            onClick={() => setMode('score')}
            aria-pressed={mode === 'score'}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
              mode === 'score'
                ? 'bg-[#EC4899] text-white'
                : 'text-[#5B426B] hover:text-[#3A2449]'
            }`}
          >
            Cached Score (1 cr)
          </button>
          <button
            type="button"
            onClick={() => setMode('deep')}
            aria-pressed={mode === 'deep'}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
              mode === 'deep'
                ? 'bg-[#0EA5E9] text-white'
                : 'text-[#5B426B] hover:text-[#3A2449]'
            }`}
          >
            Live Scan (3 cr)
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
        {/* Sliders */}
        <div className="lg:col-span-6 space-y-4">
          <label className="block space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#3A2449]">
              <span>Daily Token Checks</span>
              <span className="font-mono font-bold text-[#DB2777]">
                {dailyChecks.toLocaleString()} / day
              </span>
            </div>
            <input
              type="range"
              min={500}
              max={30000}
              step={500}
              value={dailyChecks}
              onChange={(e) => setDailyChecks(Number(e.target.value))}
              aria-label="Daily Token Checks"
              className="w-full accent-[#EC4899] cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-[#7C5D8C]">
              <span>500/day</span>
              <span>15,000/day</span>
              <span>30,000/day</span>
            </div>
          </label>

          <label className="block space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#3A2449]">
              <span>Expected Edge Cache Hit Rate</span>
              <span className="font-mono font-bold text-[#0284C7]">{cacheHitPct}%</span>
            </div>
            <input
              type="range"
              min={25}
              max={90}
              step={5}
              value={cacheHitPct}
              onChange={(e) => setCacheHitPct(Number(e.target.value))}
              aria-label="Expected Edge Cache Hit Rate"
              className="w-full accent-[#0EA5E9] cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-[#7C5D8C]">
              <span>25% (all brand-new mints)</span>
              <span>90% (shared trending pool)</span>
            </div>
          </label>
        </div>

        {/* Output Summary Grid */}
        <div className="lg:col-span-6 grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-[#FFF6FA] border border-[#F9C6DC] p-3.5">
            <div className="text-[11px] font-semibold text-[#7C5D8C]">Monthly Credits</div>
            <div
              data-testid="calc-monthly-credits"
              className="font-display text-xl font-bold text-[#3A2449] mt-0.5"
            >
              {estimate.monthlyCredits.toLocaleString()}
            </div>
            <div className="text-[11px] font-mono text-[#DB2777]">
              {estimate.monthlyRequests.toLocaleString()} API calls / mo
            </div>
          </div>

          <div className="rounded-2xl bg-[#F4FAFF] border border-[#BCE3FA] p-3.5">
            <div className="text-[11px] font-semibold text-[#7C5D8C] flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-[#0EA5E9]" />
              Recommended Plan
            </div>
            <div
              data-testid="calc-recommended-plan"
              className="font-display text-xl font-bold text-[#3A2449] mt-0.5"
            >
              {estimate.recommendedPlanLabel}
            </div>
            <div className="text-[11px] font-mono text-[#0284C7]">
              {estimate.recommendedPriceLabel}
              {estimate.effectiveCostPer1kUsd > 0
                ? ` · $${estimate.effectiveCostPer1kUsd}/1k`
                : ' · Free'}
            </div>
          </div>

          <div className="col-span-2 rounded-2xl bg-gradient-to-r from-[#FFF6FA] to-[#F4FAFF] border border-[#BCE3FA] px-4 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <TrendingDown className="w-4 h-4 text-emerald-500 shrink-0" />
              <div className="text-xs text-[#4B315E]">
                Eliminates ~<strong className="font-mono text-[#3A2449]">{estimate.rawRpcCallsAvoided.toLocaleString()}</strong> raw upstream Solana RPC calls per month
              </div>
            </div>
            <span className="font-mono text-xs font-bold text-emerald-600 shrink-0">
              -{estimate.estimatedSavingsPct}% RPC load
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
