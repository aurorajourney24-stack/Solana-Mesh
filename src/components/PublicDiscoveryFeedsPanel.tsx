import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { DiscoveryFeedResult } from '../../shared/types';
import { shortAddr } from '../utils/format';
import { adminFetch } from '../utils/adminAuth';

interface Props {
  onAuditMint: (mint: string) => Promise<void>;
  auditing: boolean;
}

export const PublicDiscoveryFeedsPanel: React.FC<Props> = ({ onAuditMint, auditing }) => {
  const [feeds, setFeeds] = useState<DiscoveryFeedResult[]>([]);
  const [activeFeedId, setActiveFeedId] = useState<string>('disc-dexscreener-boosts-top');
  const [loading, setLoading] = useState(false);

  const loadFeeds = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await adminFetch(`/api/admin/discovery/feeds${forceRefresh ? '?refresh=true' : ''}`);
      const json = await res.json();
      if (Array.isArray(json.data)) {
        setFeeds(json.data);
      }
    } catch {
      // Ignore transient load error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeeds(false);
  }, [loadFeeds]);

  const activeFeed = feeds.find((f) => f.id === activeFeedId) || feeds[0] || null;

  return (
    <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#3A2449]">
            Live Public Discovery Scrape Feeds (5 No-Key Feeds)
          </h2>
          <p className="text-xs text-[#6B527A] mt-0.5">
            Pump.fun Live Launches, DEXScreener Boosts &amp; Profiles, and RugCheck Recent Scans. Click any discovered mint to score it across on-chain RPC + all live forensics oracles.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadFeeds(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#4B315E] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Refreshing…' : 'Refresh Live Feeds'}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        {feeds.map((f) => {
          const active = activeFeed?.id === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setActiveFeedId(f.id)}
              className={`text-left p-2.5 rounded-md border transition-colors cursor-pointer ${
                active
                  ? 'bg-[#F0F9FF] border-[#7DD3FC]'
                  : 'bg-[#FFF6FA] border-[#F9C6DC] hover:border-[#7DD3FC]'
              }`}
            >
              <div className="text-xs font-medium text-[#3A2449] truncate">{f.name}</div>
              <div className="flex items-center justify-between mt-1 text-[11px] font-mono tabular-nums">
                <span className={f.ok ? 'text-emerald-600' : 'text-rose-600'}>
                  {f.ok ? `${f.itemCount} mints` : f.error || 'Error'}
                </span>
                <span className="text-[#7C5D8C]">{f.latencyMs} ms</span>
              </div>
            </button>
          );
        })}
      </div>

      {activeFeed && (
        <div className="border-t border-[#F9C6DC] pt-3">
          {activeFeed.items.length === 0 ? (
            <div className="text-xs font-mono text-[#7C5D8C] py-3">
              {activeFeed.ok
                ? 'No Solana mints returned in this snapshot.'
                : `Feed unreachable (${activeFeed.error || 'upstream blocked'}).`}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
              {activeFeed.items.slice(0, 9).map((item) => (
                <div
                  key={`${item.sourceId}-${item.mint}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#3A2449] truncate">
                      {item.symbol || shortAddr(item.mint, 4, 4)}
                      {item.name ? (
                        <span className="text-[#7C5D8C] font-normal ml-1.5">{item.name}</span>
                      ) : null}
                    </div>
                    <div className="text-[11px] font-mono text-[#6B527A] truncate mt-0.5">
                      {shortAddr(item.mint, 5, 4)} · {item.metricLabel || 'Discovered'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={auditing}
                    onClick={() => void onAuditMint(item.mint)}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#93D5FA] bg-[#F0F9FF] hover:bg-[#BAE6FD] text-[#DB2777] text-[11px] font-medium disabled:opacity-50 cursor-pointer"
                  >
                    <Search className="w-3 h-3" />
                    Audit
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
