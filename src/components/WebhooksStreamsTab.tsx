import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Radio, Send, Trash2 } from 'lucide-react';
import type {
  ApiTenant,
  WebhookDelivery,
  WebhookSubscription,
} from '../../shared/types';
import { fmtTime, shortAddr } from '../utils/format';
import { adminFetch } from '../utils/adminAuth';

interface Props {
  activeApiKey: string;
  latestDelivery: WebhookDelivery | null;
}

const HMAC_SAMPLE = `import crypto from 'node:crypto';

export function verifySolMeshSignature(rawBody: string, header: string, secret: string): boolean {
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}`;

export const WebhooksStreamsTab: React.FC<Props> = ({
  activeApiKey,
  latestDelivery,
}) => {
  const [tenants, setTenants] = useState<ApiTenant[]>([]);
  const [subs, setSubs] = useState<WebhookSubscription[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);

  const [tenantId, setTenantId] = useState('');
  const [targetUrl, setTargetUrl] = useState('https://httpbin.org/post');
  const [minScore, setMinScore] = useState(70);
  const [maxTop10, setMaxTop10] = useState(50);
  const [reqMintRevoked, setReqMintRevoked] = useState(true);
  const [reqFreezeRevoked, setReqFreezeRevoked] = useState(false);
  const [watchlist, setWatchlist] = useState('');
  const [signingSecretOnce, setSigningSecretOnce] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Live SSE Stream Viewer
  const [sseMinScore, setSseMinScore] = useState(0);
  const [sseMintRevoked, setSseMintRevoked] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseLogs, setSseLogs] = useState<string[]>([]);
  const esRef = useRef<EventSource | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [wRes, tRes] = await Promise.all([
        adminFetch('/api/admin/webhooks'),
        adminFetch('/api/admin/tenants'),
      ]);
      const wJson = await wRes.json();
      const tJson = await tRes.json();
      setSubs(wJson.subscriptions || []);
      setDeliveries(wJson.deliveries || []);
      const tList: ApiTenant[] = tJson.tenants || [];
      setTenants(tList);
      if (!tenantId && tList.length > 0) setTenantId(tList[0].id);
    } catch {
      // Ignore transient error
    }
  }, [tenantId]);

  useEffect(() => {
    void loadData();
    return () => {
      esRef.current?.close();
    };
  }, [loadData]);

  useEffect(() => {
    if (!latestDelivery) return;
    setDeliveries((prev) => {
      if (prev.some((d) => d.id === latestDelivery.id)) return prev;
      return [latestDelivery, ...prev].slice(0, 100);
    });
  }, [latestDelivery]);

  const handleCreateSub = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSigningSecretOnce(null);
    const res = await adminFetch('/api/admin/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: tenantId,
        target_url: targetUrl.trim(),
        min_composite_score: Number(minScore),
        max_top10_pct: Number(maxTop10),
        require_mint_revoked: reqMintRevoked,
        require_freeze_revoked: reqFreezeRevoked,
        asset_watchlist: watchlist
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setFeedback(`Error: ${json.message}`);
      return;
    }
    setSigningSecretOnce(json.signing_secret_once);
    setFeedback(`Created webhook rule ${json.data.id}.`);
    await loadData();
  };

  const handleTestFire = async (id: string) => {
    setFeedback('Dispatching signed test webhook…');
    const res = await adminFetch(`/api/admin/webhooks/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    });
    const json = await res.json();
    if (res.ok) {
      const d: WebhookDelivery = json.data;
      setFeedback(
        `Test delivery ${d.success ? 'succeeded' : 'failed'} · HTTP ${d.status_code ?? 'ERR'} · ${d.latency_ms} ms`
      );
      await loadData();
    } else {
      setFeedback(`Test failed: ${json.message}`);
    }
  };

  const handleDeleteSub = async (id: string) => {
    await adminFetch(`/api/admin/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadData();
  };

  const toggleSse = () => {
    if (sseConnected) {
      esRef.current?.close();
      esRef.current = null;
      setSseConnected(false);
      return;
    }
    if (!activeApiKey.trim()) {
      setSseLogs((prev) => ['[error] Mint or paste an API key with stream:sse scope in Gateway / Playground first.', ...prev]);
      return;
    }
    const url = `/api/v1/stream?api_key=${encodeURIComponent(activeApiKey.trim())}&minScore=${sseMinScore}&mintRevoked=${sseMintRevoked}`;
    const es = new EventSource(url);
    esRef.current = es;

    es.addEventListener('connected', (ev) => {
      setSseConnected(true);
      setSseLogs((prev) => [`[${fmtTime(Date.now())}] connected ${ev.data}`, ...prev].slice(0, 40));
    });
    es.addEventListener('asset_intelligence', (ev) => {
      setSseLogs((prev) => [`[${fmtTime(Date.now())}] asset_intelligence ${ev.data}`, ...prev].slice(0, 40));
    });
    es.onerror = () => {
      setSseConnected(false);
      setSseLogs((prev) => [`[${fmtTime(Date.now())}] stream closed or unauthorized (check stream:sse scope)`, ...prev].slice(0, 40));
      es.close();
      esRef.current = null;
    };
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Webhook Rule Builder */}
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#3A2449]">Filtered Webhook Rule Builder</h2>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Delivers HMAC-SHA256 signed JSON payloads whenever indexed assets satisfy your filter rules.
            </p>
          </div>

          <form onSubmit={handleCreateSub} className="space-y-3">
            <label className="block">
              <span className="text-xs text-[#6B527A]">Tenant</span>
              <select
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs text-[#3A2449]"
              >
                <option value="">Select tenant…</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.tier})
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-xs text-[#6B527A]">Target Webhook URL</span>
              <input
                type="url"
                required
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs text-[#6B527A]">Min Composite Score</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={minScore}
                  onChange={(e) => setMinScore(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums"
                />
              </label>
              <label className="block">
                <span className="text-xs text-[#6B527A]">Max Top-10 Holder %</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxTop10}
                  onChange={(e) => setMaxTop10(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] tabular-nums"
                />
              </label>
            </div>

            <label className="block">
              <span className="text-xs text-[#6B527A]">Asset Watchlist (optional comma-separated mints)</span>
              <input
                type="text"
                value={watchlist}
                onChange={(e) => setWatchlist(e.target.value)}
                placeholder="Leave blank to match all indexed Solana mints"
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
              />
            </label>

            <div className="flex flex-wrap gap-4 text-xs text-[#5A3F6E]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reqMintRevoked}
                  onChange={(e) => setReqMintRevoked(e.target.checked)}
                  className="accent-[#EC4899]"
                />
                Require Mint Authority Revoked
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reqFreezeRevoked}
                  onChange={(e) => setReqFreezeRevoked(e.target.checked)}
                  className="accent-[#EC4899]"
                />
                Require Freeze Authority Revoked
              </label>
            </div>

            <button
              type="submit"
              disabled={!tenantId}
              className="px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 cursor-pointer"
            >
              Create Webhook Subscription
            </button>
          </form>

          {signingSecretOnce && (
            <div className="p-3 rounded bg-[#FFF6FA] border border-[#86EFAC] text-xs font-mono text-emerald-700 break-all">
              Signing secret (shown once): {signingSecretOnce}
            </div>
          )}
          {feedback && <div className="text-xs font-mono text-[#DB2777]">{feedback}</div>}
        </section>

        {/* Live SSE Filtered Stream Viewer */}
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#3A2449]">Live SSE Filtered Stream Viewer</h2>
              <p className="text-xs text-[#6B527A] mt-0.5">
                Connects directly to <span className="font-mono">/api/v1/stream</span>
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-mono ${
                sseConnected ? 'text-emerald-600' : 'text-[#6B527A]'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {sseConnected ? 'STREAMING' : 'IDLE'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-[#6B527A]">
              <span>minScore</span>
              <input
                type="number"
                min={0}
                max={100}
                value={sseMinScore}
                onChange={(e) => setSseMinScore(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded bg-[#FFF6FA] border border-[#F9C6DC] font-mono text-[#3A2449] tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-[#6B527A] cursor-pointer">
              <input
                type="checkbox"
                checked={sseMintRevoked}
                onChange={(e) => setSseMintRevoked(e.target.checked)}
                className="accent-[#EC4899]"
              />
              <span>mintRevoked</span>
            </label>
            <button
              type="button"
              onClick={toggleSse}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                sseConnected
                  ? 'border-[#FDA4C4] bg-[#FFF0F6] text-rose-800'
                  : 'border-[#86EFAC] bg-[#DCFCE7] text-emerald-800'
              }`}
            >
              {sseConnected ? 'Disconnect SSE' : 'Connect SSE Stream'}
            </button>
          </div>

          <pre className="flex-1 min-h-[180px] max-h-64 overflow-y-auto p-3 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#5A3F6E] whitespace-pre-wrap">
            {sseLogs.length
              ? sseLogs.join('\n')
              : '// Connect to view real-time derivative asset_intelligence events matching your filters.'}
          </pre>

          <div>
            <div className="text-xs font-semibold text-[#5A3F6E] mb-1">
              X-SolMesh-Signature Verification (Node.js)
            </div>
            <pre className="p-2.5 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#6B527A] overflow-x-auto">
              {HMAC_SAMPLE}
            </pre>
          </div>
        </section>
      </div>

      {/* Subscriptions List */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F9C6DC]">
          <h3 className="text-sm font-semibold text-[#3A2449]">Active Webhook Subscriptions</h3>
        </div>
        <div className="divide-y divide-[#FCE0EC] text-xs">
          {subs.length === 0 ? (
            <div className="py-6 text-center text-[#7C5D8C]">No webhook subscriptions registered yet.</div>
          ) : (
            subs.map((s) => (
              <div key={s.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-[#3A2449]">{s.target_url}</div>
                  <div className="text-[11px] font-mono text-[#6B527A] mt-0.5">
                    minScore ≥ {s.min_composite_score} · top10 ≤ {s.max_top10_pct}% · mintRevoked:{' '}
                    {s.require_mint_revoked ? 'yes' : 'any'} · secret: {s.signing_secret_prefix}••••
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleTestFire(s.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] hover:bg-[#FFEBF4] text-[#DB2777] cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    Test Fire
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete webhook ${s.target_url}`}
                    onClick={() => void handleDeleteSub(s.id)}
                    className="p-1.5 rounded border border-[#F9C6DC] text-[#6B527A] hover:text-rose-700 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Delivery Log */}
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F9C6DC]">
          <h3 className="text-sm font-semibold text-[#3A2449]">Webhook Delivery Audit Log</h3>
        </div>
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#F4FAFF] border-b border-[#F9C6DC] text-xs font-medium text-[#6B527A]">
              <tr>
                <th className="py-2 px-4">Time</th>
                <th className="py-2 px-3">Event</th>
                <th className="py-2 px-3">Asset</th>
                <th className="py-2 px-3">Target</th>
                <th className="py-2 px-3 text-right">Status</th>
                <th className="py-2 px-3 text-right">Latency</th>
                <th className="py-2 px-4">Signature</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#FCE0EC] text-xs font-mono">
              {deliveries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[#7C5D8C] font-sans">
                    No webhook deliveries recorded yet. Click Test Fire on a subscription above.
                  </td>
                </tr>
              ) : (
                deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 px-4 text-[#6B527A] tabular-nums">{fmtTime(d.timestamp_ms)}</td>
                    <td className="py-2 px-3 text-[#4B315E]">{d.event_type}</td>
                    <td className="py-2 px-3 text-[#6B527A]">{shortAddr(d.asset_id, 4, 4)}</td>
                    <td className="py-2 px-3 text-[#5A3F6E] truncate max-w-[200px]">{d.target_url}</td>
                    <td
                      className={`py-2 px-3 text-right tabular-nums ${
                        d.success ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    >
                      {d.status_code ?? 'ERR'}
                    </td>
                    <td className="py-2 px-3 text-right text-[#DB2777] tabular-nums">{d.latency_ms} ms</td>
                    <td className="py-2 px-4 text-[#7C5D8C] truncate max-w-[160px]">{d.signature_header}</td>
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
