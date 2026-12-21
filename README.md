Sol Mesh
API Project Sol Mesh
Requests
Tests
Hub Listing
Analytics
Settings
Expand sidebar
No payout account linked. Revenue from your API projects will be held by RapidAPI until an account is linked.
Version
1.0.4
Current
Adding a Readme: Empowering your API Journey! 🌟
Take a moment to unlock your API's full potential by adding a README to accompany your masterpiece in the Hub. Don't underestimate the power of a well-crafted README; it's like a guidebook that paves the way for developers to understand, utilize, and appreciate your API.
Markdown
# SOL-MESH — Real-Time Solana Token Forensics, Rug-Check Scoring & Multi-RPC Intelligence

**Stop burning 5–6 slow, fragile Solana RPC calls just to check whether a single SPL token is safe.**

**SOL-MESH** replaces fragmented Solana JSON-RPC polling and third-party forensic lookups with **one deterministic, slot-verified HTTP call**. Get instant **0–100 token safety scores**, **Mint & Freeze authority checks**, **Top-10 holder concentration**, **deployer wallet rug-history**, **real-time launch streams**, and **multi-RPC failover**—backed by sub-10ms edge caching and a **Zero-5xx Credit Guarantee**.

---

## Why Trading Bots, Wallets & Analytics Teams Switch to SOL-MESH

| Traditional Raw Solana RPC Stack | With SOL-MESH (1 API Call) |
| --- | --- |
| 5–6 sequential calls (`getAccountInfo`, `getTokenLargestAccounts`, `getSignaturesForAddress`, DAS metadata, DEX liquidity, security flags) | **1 normalized JSON response** with slot proof |
| Frequent HTTP 429 rate-limits & stale slots during memecoin spikes | **Automatic `minContextSlot` failover** & parallel RPC hedging |
| Opaque "trust me" risk labels with no explanation | **Transparent 100-point score breakdown** + explicit risk flags |
| Pay for failed calls and upstream timeouts | **Zero-5xx Billing Guarantee** — upstream errors cost **0 credits** |

---

## Core Capabilities

- **Deterministic 0–100 Token Safety Score** — Every SPL mint is scored transparently across 5 verifiable pillars:
  1. **Authority Safety** (Mint Authority & Freeze Authority revocation checks)
  2. **Holder Distribution** (Top-10 wallet concentration & whale-dump exposure)
  3. **Deployer Provenance** (Historical launches, migration rate & prior rug flags)
  4. **Liquidity & Curve Momentum** (DEX liquidity depth & bonding curve state)
  5. **Slot Freshness** (Verified against live Solana consensus tip slot)
- **Batch Asset Pulse** — Score up to **12 Solana mints in a single request** (`1 credit`).
- **Deployer Wallet Forensics** — Catch serial ruggers *before* liquidity pulls by inspecting a creator wallet's prior mint outcomes and risk tier.
- **Real-Time Launch Streams & Signed Webhooks** — Subscribe via Server-Sent Events (`/api/v1/stream`) or **HMAC-SHA256 signed webhooks** filtered by minimum safety score and revoked authorities.
- **BYOK Multi-RPC Passthrough** — Route raw Solana JSON-RPC 2.0 traffic through your own RPC endpoints with SOL-MESH failover, health scoring, and method-aware caching.

---

## Quick Start (30 Seconds)

### 1. Authenticate
Pass your API key in the `x-api-key` header (or RapidAPI's standard authentication headers when calling through RapidAPI Hub).

Need a direct sandbox key for local testing? Mint a free **500-credit key (no credit card required)**:
```bash
curl -X POST https://sol-mesh.ai.studio/api/public/sandbox-key \
  -H "Content-Type: application/json" \
  -d '{"label": "my-solana-bot"}'
2. Score Any Solana Token in 1 Call
cURL
Bash
curl -G "https://sol-mesh.ai.studio/api/v1/token-intelligence" \
  --data-urlencode "mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" \
  --data-urlencode "fresh=false" \
  -H "x-api-key: YOUR_API_KEY"
JavaScript / TypeScript
Js
const mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const res = await fetch(
  `https://sol-mesh.ai.studio/api/v1/token-intelligence?mint=${mint}&fresh=false`,
  { headers: { "x-api-key": process.env.SOLMESH_API_KEY } }
);
const { data, meta } = await res.json();

console.log({
  symbol: data.symbol,
  score: data.composite_score,
  mintRevoked: data.mint_authority_revoked,
  freezeRevoked: data.freeze_authority_revoked,
  top10Pct: data.top10_holder_pct,
  deployerRisk: data.deployer_risk_tier,
  cache: meta.cache,
});
Python
Python
import requests

resp = requests.get(
    "https://sol-mesh.ai.studio/api/v1/token-intelligence",
    params={"mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "fresh": "false"},
    headers={"x-api-key": "YOUR_API_KEY"},
    timeout=10,
)
payload = resp.json()
print(payload["data"]["composite_score"], payload["data"]["score_breakdown"]["riskFlags"])
Example Response
JSON
{
  "data": {
    "asset_id": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    "chain_id": "solana",
    "symbol": "JUP",
    "name": "Jupiter",
    "composite_score": 88,
    "mint_authority_revoked": true,
    "freeze_authority_revoked": true,
    "top10_holder_pct": 24.6,
    "deployer_risk_tier": "LOW",
    "slot_indexed": 312456789,
    "score_breakdown": {
      "authoritySafety": 30,
      "holderDistribution": 22,
      "deployerReputation": 18,
      "curveMomentum": 10,
      "dataFreshness": 8,
      "riskFlags": []
    }
  },
  "meta": {
    "cache": "HIT",
    "credits_charged": 1,
    "credits_remaining": 499,
    "slot": 312456789
  }
}
Endpoint Reference
Method	Path	Purpose	Cost
GET	/api/v1/token-intelligence?mint=&lt;MINT&gt;&fresh=false	Full 0–100 safety score, authority flags, holder concentration, deployer tier & slot proof	1 cr cached / 3 cr fresh
GET	/api/v1/assets/pulse?assets=&lt;MINT1,MINT2&gt;	Batch-query up to 12 comma-separated Solana mints in 1 call	1 cr
GET	/api/v1/deployer-profile?wallet=&lt;WALLET&gt;	Inspect creator wallet prior launches, migration ratio & rug-risk tier	5 cr
GET	/api/v1/stream?minScore=70&mintRevoked=true	Live Server-Sent Events (SSE) stream of newly scored token launches	Stream
GET	/api/v1/webhooks	List your active HMAC-SHA256 webhook subscriptions	0 cr
POST	/api/v1/webhooks	Register an HTTPS webhook with score, authority & holder filters	0 cr
DELETE	/api/v1/webhooks?id=&lt;WEBHOOK_ID&gt;	Remove a webhook subscription	0 cr
POST	/api/v1/byok/rpc	Route raw Solana JSON-RPC 2.0 payloads through your private BYOK pool	1 cr
GET	/api/public/exhibit	Live sanitized p50/p95/p99 latency & 1-call-vs-5-RPC savings receipts	Free
GET	/api/public/status	Live Solana tip slot, synced RPC node count & credit schedule	Free
GET	/api/health	Service health check & live consensus tip slot	Free
Popular Use Cases
Sniper & Copy-Trading Bots — Reject honeypots, active mint/freeze authorities, and serial-rugger wallets in milliseconds before submitting a swap.
Telegram / Discord Token Scanners — Power /scan &lt;mint&gt; commands with deterministic score breakdowns and batch watchlists without blowing up your RPC bill.
Wallets, DEX Frontends & Portfolio Trackers — Display clear safety badges, holder concentration warnings, and deployer risk tiers next to every SPL token.
AI Agents & Automated Research Pipelines — Machine-readable discovery via /openapi.json and /llms.txt makes SOL-MESH drop-in ready for autonomous crypto agents.
Reliability, Transparency & Billing Guarantee
Zero-5xx Credit Guarantee: Any upstream RPC timeout or 5xx error automatically waives credit charges (credits_charged: 0).
Slot-Verified Responses: Every forensic payload includes slot_indexed so your strategy never trades on stale state.
Live Public Telemetry: Inspect real-time p50/p95 latency percentiles, cache-hit savings, and live indexed token detections anytime at https://sol-mesh.ai.studio/exhibit.
Flexible Payment Options: Subscribe directly on RapidAPI Hub, purchase prepaid credit packs via card, or pay on-chain with Solana (SOL / USDC) with 0% processor fees.
Links & Discovery
Website & Interactive Docs: https://sol-mesh.ai.studio
Live Proof Exhibit: https://sol-mesh.ai.studio/exhibit
OpenAPI 3.0.3 Spec: https://sol-mesh.ai.studio/openapi.json
AI Crawler Discovery: https://sol-mesh.ai.studio/llms.txt
Health Status: https://sol-mesh.ai.studio/api/health
Markdown
# SOL-MESH — Real-Time Solana Token Forensics, Rug-Check Scoring & Multi-RPC Intelligence

**Stop burning 5–6 slow, fragile Solana RPC calls just to check whether a single SPL token is safe.**

**SOL-MESH** replaces fragmented Solana JSON-RPC polling and third-party forensic lookups with **one deterministic, slot-verified HTTP call**. Get instant **0–100 token safety scores**, **Mint & Freeze authority checks**, **Top-10 holder concentration**, **deployer wallet rug-history**, **real-time launch streams**, and **multi-RPC failover**—backed by sub-10ms edge caching and a **Zero-5xx Credit Guarantee**.

---

## Why Trading Bots, Wallets & Analytics Teams Switch to SOL-MESH

| Traditional Raw Solana RPC Stack | With SOL-MESH (1 API Call) |
| --- | --- |
| 5–6 sequential calls (`getAccountInfo`, `getTokenLargestAccounts`, `getSignaturesForAddress`, DAS metadata, DEX liquidity, security flags) | **1 normalized JSON response** with slot proof |
| Frequent HTTP 429 rate-limits & stale slots during memecoin spikes | **Automatic `minContextSlot` failover** & parallel RPC hedging |
| Opaque "trust me" risk labels with no explanation | **Transparent 100-point score breakdown** + explicit risk flags |
| Pay for failed calls and upstream timeouts | **Zero-5xx Billing Guarantee** — upstream errors cost **0 credits** |

---

## Core Capabilities

- **Deterministic 0–100 Token Safety Score** — Every SPL mint is scored transparently across 5 verifiable pillars:
  1. **Authority Safety** (Mint Authority & Freeze Authority revocation checks)
  2. **Holder Distribution** (Top-10 wallet concentration & whale-dump exposure)
  3. **Deployer Provenance** (Historical launches, migration rate & prior rug flags)
  4. **Liquidity & Curve Momentum** (DEX liquidity depth & bonding curve state)
  5. **Slot Freshness** (Verified against live Solana consensus tip slot)
- **Batch Asset Pulse** — Score up to **12 Solana mints in a single request** (`1 credit`).
- **Deployer Wallet Forensics** — Catch serial ruggers *before* liquidity pulls by inspecting a creator wallet's prior mint outcomes and risk tier.
- **Real-Time Launch Streams & Signed Webhooks** — Subscribe via Server-Sent Events (`/api/v1/stream`) or **HMAC-SHA256 signed webhooks** filtered by minimum safety score and revoked authorities.
- **BYOK Multi-RPC Passthrough** — Route raw Solana JSON-RPC 2.0 traffic through your own RPC endpoints with SOL-MESH failover, health scoring, and method-aware caching.

---

## Quick Start (30 Seconds)

### 1. Authenticate
Pass your API key in the `x-api-key` header (or RapidAPI's standard authentication headers when calling through RapidAPI Hub).

Need a direct sandbox key for local testing? Mint a free **500-credit key (no credit card required)**:
```bash
curl -X POST https://sol-mesh.ai.studio/api/public/sandbox-key \
  -H "Content-Type: application/json" \
  -d '{"label": "my-solana-bot"}'
2. Score Any Solana Token in 1 Call
cURL
Bash
curl -G "https://sol-mesh.ai.studio/api/v1/token-intelligence" \
  --data-urlencode "mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" \
  --data-urlencode "fresh=false" \
  -H "x-api-key: YOUR_API_KEY"
JavaScript / TypeScript
Js
const mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const res = await fetch(
  `https://sol-mesh.ai.studio/api/v1/token-intelligence?mint=${mint}&fresh=false`,
  { headers: { "x-api-key": process.env.SOLMESH_API_KEY } }
);
const { data, meta } = await res.json();

console.log({
  symbol: data.symbol,
  score: data.composite_score,
  mintRevoked: data.mint_authority_revoked,
  freezeRevoked: data.freeze_authority_revoked,
  top10Pct: data.top10_holder_pct,
  deployerRisk: data.deployer_risk_tier,
  cache: meta.cache,
});
Python
Python
import requests

resp = requests.get(
    "https://sol-mesh.ai.studio/api/v1/token-intelligence",
    params={"mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "fresh": "false"},
    headers={"x-api-key": "YOUR_API_KEY"},
    timeout=10,
)
payload = resp.json()
print(payload["data"]["composite_score"], payload["data"]["score_breakdown"]["riskFlags"])
Example Response
JSON
{
  "data": {
    "asset_id": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    "chain_id": "solana",
    "symbol": "JUP",
    "name": "Jupiter",
    "composite_score": 88,
    "mint_authority_revoked": true,
    "freeze_authority_revoked": true,
    "top10_holder_pct": 24.6,
    "deployer_risk_tier": "LOW",
    "slot_indexed": 312456789,
    "score_breakdown": {
      "authoritySafety": 30,
      "holderDistribution": 22,
      "deployerReputation": 18,
      "curveMomentum": 10,
      "dataFreshness": 8,
      "riskFlags": []
    }
  },
  "meta": {
    "cache": "HIT",
    "credits_charged": 1,
    "credits_remaining": 499,
    "slot": 312456789
  }
}
Endpoint Reference
Method	Path	Purpose	Cost
GET	/api/v1/token-intelligence?mint=&lt;MINT&gt;&fresh=false	Full 0–100 safety score, authority flags, holder concentration, deployer tier & slot proof	1 cr cached / 3 cr fresh
GET	/api/v1/assets/pulse?assets=&lt;MINT1,MINT2&gt;	Batch-query up to 12 comma-separated Solana mints in 1 call	1 cr
GET	/api/v1/deployer-profile?wallet=&lt;WALLET&gt;	Inspect creator wallet prior launches, migration ratio & rug-risk tier	5 cr
GET	/api/v1/stream?minScore=70&mintRevoked=true	Live Server-Sent Events (SSE) stream of newly scored token launches	Stream
GET	/api/v1/webhooks	List your active HMAC-SHA256 webhook subscriptions	0 cr
POST	/api/v1/webhooks	Register an HTTPS webhook with score, authority & holder filters	0 cr
DELETE	/api/v1/webhooks?id=&lt;WEBHOOK_ID&gt;	Remove a webhook subscription	0 cr
POST	/api/v1/byok/rpc	Route raw Solana JSON-RPC 2.0 payloads through your private BYOK pool	1 cr
GET	/api/public/exhibit	Live sanitized p50/p95/p99 latency & 1-call-vs-5-RPC savings receipts	Free
GET	/api/public/status	Live Solana tip slot, synced RPC node count & credit schedule	Free
GET	/api/health	Service health check & live consensus tip slot	Free
Popular Use Cases
Sniper & Copy-Trading Bots — Reject honeypots, active mint/freeze authorities, and serial-rugger wallets in milliseconds before submitting a swap.
Telegram / Discord Token Scanners — Power /scan &lt;mint&gt; commands with deterministic score breakdowns and batch watchlists without blowing up your RPC bill.
Wallets, DEX Frontends & Portfolio Trackers — Display clear safety badges, holder concentration warnings, and deployer risk tiers next to every SPL token.
AI Agents & Automated Research Pipelines — Machine-readable discovery via /openapi.json and /llms.txt makes SOL-MESH drop-in ready for autonomous crypto agents.
Reliability, Transparency & Billing Guarantee
Zero-5xx Credit Guarantee: Any upstream RPC timeout or 5xx error automatically waives credit charges (credits_charged: 0).
Slot-Verified Responses: Every forensic payload includes slot_indexed so your strategy never trades on stale state.
Live Public Telemetry: Inspect real-time p50/p95 latency percentiles, cache-hit savings, and live indexed token detections anytime at https://sol-mesh.ai.studio/exhibit.
Flexible Payment Options: Subscribe directly on RapidAPI Hub, purchase prepaid credit packs via card, or pay on-chain with Solana (SOL / USDC) with 0% processor fees.
Links & Discovery
Website & Interactive Docs: https://sol-mesh.ai.studio
Live Proof Exhibit: https://sol-mesh.ai.studio/exhibit
OpenAPI 3.0.3 Spec: https://sol-mesh.ai.studio/openapi.json
AI Crawler Discovery: https://sol-mesh.ai.studio/llms.txt
Health Status: https://sol-mesh.ai.studio/api/health
Markdown

SOL-MESH — Real-Time Solana Token Forensics, Rug-Check Scoring & Multi-RPC Intelligence
Stop burning 5–6 slow, fragile Solana RPC calls just to check whether a single SPL token is safe.

SOL-MESH replaces fragmented Solana JSON-RPC polling and third-party forensic lookups with one deterministic, slot-verified HTTP call. Get instant 0–100 token safety scores, Mint & Freeze authority checks, Top-10 holder concentration, deployer wallet rug-history, real-time launch streams, and multi-RPC failover—backed by sub-10ms edge caching and a Zero-5xx Credit Guarantee.

Why Trading Bots, Wallets & Analytics Teams Switch to SOL-MESH
Traditional Raw Solana RPC Stack	With SOL-MESH (1 API Call)
5–6 sequential calls (getAccountInfo, getTokenLargestAccounts, getSignaturesForAddress, DAS metadata, DEX liquidity, security flags)	1 normalized JSON response with slot proof
Frequent HTTP 429 rate-limits & stale slots during memecoin spikes	Automatic minContextSlot failover & parallel RPC hedging
Opaque "trust me" risk labels with no explanation	Transparent 100-point score breakdown + explicit risk flags
Pay for failed calls and upstream timeouts	Zero-5xx Billing Guarantee — upstream errors cost 0 credits
Core Capabilities
Deterministic 0–100 Token Safety Score — Every SPL mint is scored transparently across 5 verifiable pillars:
Authority Safety (Mint Authority & Freeze Authority revocation checks)
Holder Distribution (Top-10 wallet concentration & whale-dump exposure)
Deployer Provenance (Historical launches, migration rate & prior rug flags)
Liquidity & Curve Momentum (DEX liquidity depth & bonding curve state)
Slot Freshness (Verified against live Solana consensus tip slot)
Batch Asset Pulse — Score up to 12 Solana mints in a single request (1 credit).
Deployer Wallet Forensics — Catch serial ruggers before liquidity pulls by inspecting a creator wallet's prior mint outcomes and risk tier.
Real-Time Launch Streams & Signed Webhooks — Subscribe via Server-Sent Events (/api/v1/stream) or HMAC-SHA256 signed webhooks filtered by minimum safety score and revoked authorities.
BYOK Multi-RPC Passthrough — Route raw Solana JSON-RPC 2.0 traffic through your own RPC endpoints with SOL-MESH failover, health scoring, and method-aware caching.
Quick Start (30 Seconds)
1. Authenticate
Pass your API key in the x-api-key header (or RapidAPI's standard authentication headers when calling through RapidAPI Hub).

Need a direct sandbox key for local testing? Mint a free 500-credit key (no credit card required):

curl -X POST https://sol-mesh.ai.studio/api/public/sandbox-key \
  -H "Content-Type: application/json" \
  -d '{"label": "my-solana-bot"}'
2. Score Any Solana Token in 1 Call
cURL
Bash
curl -G "https://sol-mesh.ai.studio/api/v1/token-intelligence" \
  --data-urlencode "mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" \
  --data-urlencode "fresh=false" \
  -H "x-api-key: YOUR_API_KEY"
JavaScript / TypeScript
Js
const mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const res = await fetch(
  `https://sol-mesh.ai.studio/api/v1/token-intelligence?mint=${mint}&fresh=false`,
  { headers: { "x-api-key": process.env.SOLMESH_API_KEY } }
);
const { data, meta } = await res.json();

console.log({
  symbol: data.symbol,
  score: data.composite_score,
  mintRevoked: data.mint_authority_revoked,
  freezeRevoked: data.freeze_authority_revoked,
  top10Pct: data.top10_holder_pct,
  deployerRisk: data.deployer_risk_tier,
  cache: meta.cache,
});
Python
Python
import requests

resp = requests.get(
    "https://sol-mesh.ai.studio/api/v1/token-intelligence",
    params={"mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "fresh": "false"},
    headers={"x-api-key": "YOUR_API_KEY"},
    timeout=10,
)
payload = resp.json()
print(payload["data"]["composite_score"], payload["data"]["score_breakdown"]["riskFlags"])
Example Response
JSON
{
  "data": {
    "asset_id": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    "chain_id": "solana",
    "symbol": "JUP",
    "name": "Jupiter",
    "composite_score": 88,
    "mint_authority_revoked": true,
    "freeze_authority_revoked": true,
    "top10_holder_pct": 24.6,
    "deployer_risk_tier": "LOW",
    "slot_indexed": 312456789,
    "score_breakdown": {
      "authoritySafety": 30,
      "holderDistribution": 22,
      "deployerReputation": 18,
      "curveMomentum": 10,
      "dataFreshness": 8,
      "riskFlags": []
    }
  },
  "meta": {
    "cache": "HIT",
    "credits_charged": 1,
    "credits_remaining": 499,
    "slot": 312456789
  }
}
Endpoint Reference
Method	Path	Purpose	Cost
GET	/api/v1/token-intelligence?mint=&lt;MINT&gt;&fresh=false	Full 0–100 safety score, authority flags, holder concentration, deployer tier & slot proof	1 cr cached / 3 cr fresh
GET	/api/v1/assets/pulse?assets=&lt;MINT1,MINT2&gt;	Batch-query up to 12 comma-separated Solana mints in 1 call	1 cr
GET	/api/v1/deployer-profile?wallet=&lt;WALLET&gt;	Inspect creator wallet prior launches, migration ratio & rug-risk tier	5 cr
GET	/api/v1/stream?minScore=70&mintRevoked=true	Live Server-Sent Events (SSE) stream of newly scored token launches	Stream
GET	/api/v1/webhooks	List your active HMAC-SHA256 webhook subscriptions	0 cr
POST	/api/v1/webhooks	Register an HTTPS webhook with score, authority & holder filters	0 cr
DELETE	/api/v1/webhooks?id=&lt;WEBHOOK_ID&gt;	Remove a webhook subscription	0 cr
POST	/api/v1/byok/rpc	Route raw Solana JSON-RPC 2.0 payloads through your private BYOK pool	1 cr
GET	/api/public/exhibit	Live sanitized p50/p95/p99 latency & 1-call-vs-5-RPC savings receipts	Free
GET	/api/public/status	Live Solana tip slot, synced RPC node count & credit schedule	Free
GET	/api/health	Service health check & live consensus tip slot	Free
Popular Use Cases
Sniper & Copy-Trading Bots — Reject honeypots, active mint/freeze authorities, and serial-rugger wallets in milliseconds before submitting a swap.
Telegram / Discord Token Scanners — Power /scan &lt;mint&gt; commands with deterministic score breakdowns and batch watchlists without blowing up your RPC bill.
Wallets, DEX Frontends & Portfolio Trackers — Display clear safety badges, holder concentration warnings, and deployer risk tiers next to every SPL token.
AI Agents & Automated Research Pipelines — Machine-readable discovery via /openapi.json and /llms.txt makes SOL-MESH drop-in ready for autonomous crypto agents.
Reliability, Transparency & Billing Guarantee
Zero-5xx Credit Guarantee: Any upstream RPC timeout or 5xx error automatically waives credit charges (credits_charged: 0).
Slot-Verified Responses: Every forensic payload includes slot_indexed so your strategy never trades on stale state.
Live Public Telemetry: Inspect real-time p50/p95 latency percentiles, cache-hit savings, and live indexed token detections anytime at https://sol-mesh.ai.studio/exhibit.
Flexible Payment Options: Subscribe directly on RapidAPI Hub, purchase prepaid credit packs via card, or pay on-chain with Solana (SOL / USDC) with 0% processor fees.
Links & Discovery
Website & Interactive Docs: https://sol-mesh.ai.studio
Live Proof Exhibit: https://sol-mesh.ai.studio/exhibit
OpenAPI 3.0.3 Spec: https://sol-mesh.ai.studio/openapi.json
AI Crawler Discovery: https://sol-mesh.ai.studio/llms.txt
Health Status: https://sol-mesh.ai.studio/api/health
Last updated on 2026-12-20 15:49
