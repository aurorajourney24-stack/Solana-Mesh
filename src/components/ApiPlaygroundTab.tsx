import React, { useMemo, useState } from 'react';
import { Copy, Play } from 'lucide-react';
import { QUICK_TEST_MINTS } from '../../shared/providerCatalog';

interface Props {
  activeApiKey: string;
  onApiKeyChange: (k: string) => void;
  onNavigateTab: (tab: string) => void;
}

type EndpointKind = 'pulse' | 'intelligence' | 'deployer' | 'byok';

const PULSE_METRICS = [
  'score',
  'authority_safe',
  'top10_pct',
  'curve_pct',
  'deployer_risk',
  'risk_flags',
  'supply',
] as const;

export const ApiPlaygroundTab: React.FC<Props> = ({
  activeApiKey,
  onApiKeyChange,
  onNavigateTab,
}) => {
  const [endpoint, setEndpoint] = useState<EndpointKind>('pulse');
  const [assetsInput, setAssetsInput] = useState<string>(`sol:${QUICK_TEST_MINTS[0].mint}`);
  const [targetMint, setTargetMint] = useState<string>(QUICK_TEST_MINTS[1].mint);
  const [targetDeployer, setTargetDeployer] = useState<string>(QUICK_TEST_MINTS[0].mint);
  const [byokMethod, setByokMethod] = useState<string>('getSlot');
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([
    'score',
    'authority_safe',
    'top10_pct',
    'risk_flags',
  ]);
  const [includeMeta, setIncludeMeta] = useState(true);
  const [forceFresh, setForceFresh] = useState(false);

  const [executing, setExecuting] = useState(false);
  const [respStatus, setRespStatus] = useState<number | null>(null);
  const [respHeaders, setRespHeaders] = useState<Record<string, string>>({});
  const [respBody, setRespBody] = useState<string>('');
  const [copiedMode, setCopiedMode] = useState<'curl' | 'ts' | null>(null);

  const requestUrl = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-solmesh-host';
    if (endpoint === 'pulse') {
      const params = new URLSearchParams();
      params.set('assets', assetsInput.trim());
      if (selectedMetrics.length) params.set('metrics', selectedMetrics.join(','));
      if (includeMeta) params.set('include_meta', 'true');
      if (forceFresh) params.set('fresh', 'true');
      return `${origin}/api/v1/assets/pulse?${params.toString()}`;
    }
    if (endpoint === 'intelligence') {
      return `${origin}/api/v1/tokens/${encodeURIComponent(targetMint.trim())}/intelligence${
        forceFresh ? '?fresh=true' : ''
      }`;
    }
    if (endpoint === 'deployer') {
      return `${origin}/api/v1/deployers/${encodeURIComponent(targetDeployer.trim())}/profile`;
    }
    return `${origin}/api/v1/byok/rpc`;
  }, [endpoint, assetsInput, selectedMetrics, includeMeta, forceFresh, targetMint, targetDeployer]);

  const relativePath = useMemo(() => {
    try {
      const u = new URL(requestUrl);
      return `${u.pathname}${u.search}`;
    } catch {
      return requestUrl;
    }
  }, [requestUrl]);

  const curlSnippet = useMemo(() => {
    const keyDisplay = activeApiKey || 'sm_live_YOUR_API_KEY';
    if (endpoint === 'byok') {
      return `curl -sS -X POST "${requestUrl}" \\
  -H "Authorization: Bearer ${keyDisplay}" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"${byokMethod}","params":[]}'`;
    }
    return `curl -sS "${requestUrl}" \\
  -H "Authorization: Bearer ${keyDisplay}"`;
  }, [endpoint, requestUrl, activeApiKey, byokMethod]);

  const tsSnippet = useMemo(() => {
    const keyDisplay = activeApiKey || 'sm_live_YOUR_API_KEY';
    if (endpoint === 'byok') {
      return `const res = await fetch("${requestUrl}", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ${keyDisplay}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "${byokMethod}", params: [] }),
});
const data = await res.json();
console.log(res.headers.get("X-Credits-Remaining"), data);`;
    }
    return `const res = await fetch("${requestUrl}", {
  headers: { "Authorization": "Bearer ${keyDisplay}" },
});
const data = await res.json();
console.log({
  cost: res.headers.get("X-Credits-Cost"),
  cache: res.headers.get("X-Cache-Status"),
  slot: res.headers.get("X-Slot-Served"),
  data,
});`;
  }, [endpoint, requestUrl, activeApiKey, byokMethod]);

  const toggleMetric = (m: string) => {
    setSelectedMetrics((prev) =>
      prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]
    );
  };

  const handleExecute = async () => {
    setExecuting(true);
    setRespStatus(null);
    setRespHeaders({});
    setRespBody('');
    try {
      const headers: Record<string, string> = {};
      if (activeApiKey.trim()) headers.Authorization = `Bearer ${activeApiKey.trim()}`;
      let res: Response;
      if (endpoint === 'byok') {
        headers['Content-Type'] = 'application/json';
        res = await fetch(relativePath, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: byokMethod,
            params: byokMethod === 'getSlot' ? [{ commitment: 'confirmed' }] : [],
          }),
        });
      } else {
        res = await fetch(relativePath, { headers });
      }
      setRespStatus(res.status);
      const interesting = [
        'x-request-id',
        'x-credits-cost',
        'x-credits-remaining',
        'x-ratelimit-limit',
        'x-ratelimit-remaining',
        'x-cache-status',
        'x-upstream-provider',
        'x-slot-served',
        'x-response-time-ms',
      ];
      const captured: Record<string, string> = {};
      for (const h of interesting) {
        const v = res.headers.get(h);
        if (v !== null) captured[h] = v;
      }
      setRespHeaders(captured);
      const text = await res.text();
      try {
        setRespBody(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        setRespBody(text);
      }
    } catch (err) {
      setRespBody(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setExecuting(false);
    }
  };

  const copySnippet = (mode: 'curl' | 'ts', content: string) => {
    void navigator.clipboard.writeText(content);
    setCopiedMode(mode);
    setTimeout(() => setCopiedMode(null), 1500);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#3A2449]">Scoped API Playground &amp; SDK Generator</h2>
            <p className="text-xs text-[#6B527A] mt-0.5">
              Execute real metered requests against your live SOL-MESH gateway and inspect commercial response headers.
            </p>
          </div>
          {!activeApiKey && (
            <button
              type="button"
              onClick={() => onNavigateTab('gateway')}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#FCD34D] bg-[#FFFBEB] text-amber-800 hover:bg-[#FEF3C7] cursor-pointer"
            >
              Mint API Key in Gateway
            </button>
          )}
        </div>

        {/* Endpoint Selector */}
        <div className="flex flex-wrap gap-1.5 p-1 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] w-fit">
          {(
            [
              { id: 'pulse', label: 'GET /assets/pulse' },
              { id: 'intelligence', label: 'GET /tokens/:mint/intelligence' },
              { id: 'deployer', label: 'GET /deployers/:wallet/profile' },
              { id: 'byok', label: 'POST /byok/rpc' },
            ] as const
          ).map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => setEndpoint(e.id)}
              className={`px-3 py-1.5 text-xs font-mono rounded transition-colors whitespace-nowrap cursor-pointer ${
                endpoint === e.id
                  ? 'bg-[#FFEBF4] text-[#DB2777]'
                  : 'text-[#6B527A] hover:text-[#DB2777]'
              }`}
            >
              {e.label}
            </button>
          ))}
        </div>

        <label className="block">
          <span className="text-xs text-[#6B527A]">API Key (held strictly in React memory)</span>
          <input
            type="password"
            value={activeApiKey}
            onChange={(e) => onApiKeyChange(e.target.value)}
            placeholder="sm_live_..."
            className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
          />
        </label>

        {endpoint === 'pulse' && (
          <div className="space-y-3">
            <label className="block">
              <span className="text-xs text-[#6B527A]">Assets (comma-separated chain:asset_id)</span>
              <input
                type="text"
                value={assetsInput}
                onChange={(e) => setAssetsInput(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449] focus:outline-none focus:border-[#EC4899]"
              />
            </label>
            <div>
              <span className="text-xs text-[#6B527A] block mb-1.5">Field Mask Metrics</span>
              <div className="flex flex-wrap gap-2">
                {PULSE_METRICS.map((m) => (
                  <label
                    key={m}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] text-xs font-mono text-[#5A3F6E] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedMetrics.includes(m)}
                      onChange={() => toggleMetric(m)}
                      className="accent-[#EC4899]"
                    />
                    {m}
                  </label>
                ))}
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] text-xs font-mono text-[#5A3F6E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeMeta}
                    onChange={(e) => setIncludeMeta(e.target.checked)}
                    className="accent-[#EC4899]"
                  />
                  include_meta
                </label>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#F9C6DC] bg-[#FFF6FA] text-xs font-mono text-[#5A3F6E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceFresh}
                    onChange={(e) => setForceFresh(e.target.checked)}
                    className="accent-[#EC4899]"
                  />
                  fresh=true
                </label>
              </div>
            </div>
          </div>
        )}

        {endpoint === 'intelligence' && (
          <label className="block">
            <span className="text-xs text-[#6B527A]">Solana Mint Address</span>
            <input
              type="text"
              value={targetMint}
              onChange={(e) => setTargetMint(e.target.value)}
              className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
            />
          </label>
        )}

        {endpoint === 'deployer' && (
          <label className="block">
            <span className="text-xs text-[#6B527A]">Deployer Wallet Address</span>
            <input
              type="text"
              value={targetDeployer}
              onChange={(e) => setTargetDeployer(e.target.value)}
              className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
            />
          </label>
        )}

        {endpoint === 'byok' && (
          <label className="block">
            <span className="text-xs text-[#6B527A]">JSON-RPC Method (strictly routed via tenant BYOK pool)</span>
            <select
              value={byokMethod}
              onChange={(e) => setByokMethod(e.target.value)}
              className="mt-1 w-full px-3 py-2 rounded-md bg-[#FFF6FA] border border-[#F9C6DC] text-xs font-mono text-[#3A2449]"
            >
              <option value="getSlot">getSlot</option>
              <option value="getHealth">getHealth</option>
              <option value="getVersion">getVersion</option>
              <option value="getBlockHeight">getBlockHeight</option>
            </select>
          </label>
        )}

        <button
          type="button"
          disabled={executing}
          onClick={() => void handleExecute()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-[#EC4899] hover:bg-[#DB2777] text-white disabled:opacity-50 cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          {executing ? 'Executing…' : 'Execute Call'}
        </button>
      </section>

      {/* Response & Headers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#3A2449]">Response</h3>
            {respStatus !== null && (
              <span
                className={`text-xs font-mono font-semibold ${
                  respStatus < 300
                    ? 'text-emerald-600'
                    : respStatus < 500
                      ? 'text-amber-600'
                      : 'text-rose-600'
                }`}
              >
                HTTP {respStatus}
              </span>
            )}
          </div>

          {Object.keys(respHeaders).length > 0 && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 p-3 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono">
              {Object.entries(respHeaders).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-2 truncate">
                  <span className="text-[#7C5D8C]">{k}</span>
                  <span className="text-[#DB2777] truncate">{v}</span>
                </div>
              ))}
            </div>
          )}

          <pre className="p-3 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#4B315E] overflow-x-auto max-h-80 whitespace-pre">
            {respBody || '// Click Execute Call to inspect live commercial API output'}
          </pre>
        </section>

        <section className="rounded-2xl bg-white border-2 border-[#F9C6DC] shadow-sm p-4 space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <h3 className="text-xs font-semibold text-[#4B315E]">cURL Snippet</h3>
              <button
                type="button"
                onClick={() => copySnippet('curl', curlSnippet)}
                className="inline-flex items-center gap-1 text-[11px] text-[#0284C7] hover:text-[#DB2777] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                {copiedMode === 'curl' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="p-3 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#5A3F6E] whitespace-pre-wrap break-all">
              {curlSnippet}
            </pre>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <h3 className="text-xs font-semibold text-[#4B315E]">TypeScript Fetch SDK</h3>
              <button
                type="button"
                onClick={() => copySnippet('ts', tsSnippet)}
                className="inline-flex items-center gap-1 text-[11px] text-[#0284C7] hover:text-[#DB2777] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                {copiedMode === 'ts' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="p-3 rounded bg-[#FFF6FA] border border-[#F9C6DC] text-[11px] font-mono text-[#5A3F6E] whitespace-pre-wrap break-all">
              {tsSnippet}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
};
