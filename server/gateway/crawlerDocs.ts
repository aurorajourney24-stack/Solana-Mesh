import type { StripePaymentLinks } from '../../shared/types';
import { PUBLIC_CHECKOUT_PLANS } from './publicRoutes';

export interface CrawlerDocsContext {
  baseUrl: string;
  tipSlot: number;
  persistenceMode: string;
  usdcTreasuryPubkey: string | null;
  paymentLinks?: Partial<StripePaymentLinks>;
}

export function normalizePublicOrigin(rawBaseUrl: string | undefined, reqProtocol: string, reqHost: string | undefined): string {
  const candidate = (rawBaseUrl || '').trim();
  if (candidate && /^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/.*)?$/.test(candidate)) {
    return candidate.replace(/\/+$/, '');
  }
  const safeProto = reqProtocol === 'https' ? 'https' : 'http';
  const safeHost = (reqHost || 'localhost:3000').split('/')[0].replace(/[^a-zA-Z0-9.:-]/g, '') || 'localhost:3000';
  return `${safeProto}://${safeHost}`;
}

export function buildLlmsTxt(ctx: CrawlerDocsContext): string {
  const { baseUrl, tipSlot, persistenceMode, usdcTreasuryPubkey } = ctx;
  const planLines = PUBLIC_CHECKOUT_PLANS.map(
    (p) =>
      `- ${p.label}: $${p.priceUsd} (${p.mode === 'subscription' ? 'monthly subscription' : 'one-time prepaid pack'}) — ${p.credits.toLocaleString()} credits, ${p.rpsLimit} RPS limit. ${p.description}`
  ).join('\n');

  const directSolLine = usdcTreasuryPubkey
    ? `- Direct On-Chain Solana Payment (0% processor fee, SOL / USDC): ${usdcTreasuryPubkey}`
    : '- Direct On-Chain Solana Payment (0% processor fee, SOL / USDC): Supported via operator treasury wallet.';

  return `# SOL-MESH — Commercial Solana Multi-RPC Routing & Forensic Data API

> SOL-MESH is a production Solana data and multi-RPC routing engine that replaces fragile raw JSON-RPC polling with deterministic 100-point token safety scores, deployer provenance forensics, minContextSlot failover, sub-10ms edge caching, and zero-5xx metered credit billing.

## Canonical URLs
- Website & Interactive Docs: ${baseUrl}/
- Live Public Proof & Latency Exhibit: ${baseUrl}/exhibit
- OpenAPI 3.1 Specification: ${baseUrl}/openapi.json
- Live Telemetry Status JSON: ${baseUrl}/api/public/status
- Live Proof Exhibit JSON: ${baseUrl}/api/public/exhibit
- Health Check: ${baseUrl}/api/health

## Why Developers & Trading Bots Choose SOL-MESH
- Replaces 5 to 6 raw Solana RPC + forensic calls (getAccountInfo, getTokenLargestAccounts, getSignaturesForAddress, DAS metadata, RugCheck/DEX liquidity) with a single cached HTTP request.
- Automatic minContextSlot failover and parallel RPC hedging across Helius, Triton, QuickNode, Alchemy, and custom validator nodes.
- Transparent 100-point safety score breakdown across 5 verifiable pillars: Mint/Freeze Authority, Top-10 Holder Concentration, Deployer Provenance, Liquidity/Curve Health, and Slot Freshness.
- Zero-5xx billing guarantee: upstream errors or degraded nodes never deduct tenant credits.
- Always-on relational SQL ledger (${persistenceMode}) with PostgreSQL upgrade path via DATABASE_URL.
- Current live cluster tip slot: ${tipSlot > 0 ? tipSlot.toLocaleString() : 'syncing'}.

## Authentication
Send your API key in the \`x-api-key\` HTTP header (or \`Authorization: Bearer <api_key>\`).
Instant free 500-credit sandbox keys (2 RPS cap) can be minted with zero credit card via:
\`POST ${baseUrl}/api/public/sandbox-key\` with JSON body \`{"label": "my-solana-bot"}\`.

## Core API Endpoints (\`/api/v1\`)
- \`GET ${baseUrl}/api/v1/tokens/{mint}/intelligence\` — (1 credit cached / 3 credits live scan, module \`sol:core\`). Returns deterministic 0-100 safety score, mint & freeze authority booleans, top-10 holder %, bonding curve/liquidity metrics, deployer risk tier, risk flags, and slot proof.
- \`GET ${baseUrl}/api/v1/assets/pulse\` — (1 credit, module \`sol:core\`). Query indexed Solana assets with filters (\`minScore\`, \`chain\`, \`authoritySafe\`, \`limit\`).
- \`GET ${baseUrl}/api/v1/deployers/{wallet}/profile\` — (5 credits, module \`sol:deployer\`). Returns deployer wallet history, prior launched mints, rug/risk ratio, and risk tier.
- \`GET ${baseUrl}/api/v1/stream\` — (module \`stream:sse\`). Real-time Server-Sent Events stream for indexed Solana asset launches and safety score alerts.
- \`GET/POST/DELETE ${baseUrl}/api/v1/webhooks\` — Manage HMAC-signed webhook subscriptions for real-time launch/risk notifications.
- \`POST ${baseUrl}/api/v1/byok/rpc\` — Bring-Your-Own-Key multi-RPC passthrough with SOL-MESH failover and caching.

## Pricing & Credit Schedule
- Free Sandbox: $0 — 500 credits, 2 RPS cap (instant self-serve minting).
${planLines}
${directSolLine}

### Credit Weights
- Cached pulse / token intelligence read: 1 credit
- Live compute / fresh mint scan: 3 credits
- Deployer history profile: 5 credits
- Any 5xx upstream error: 0 credits (automatically waived)
`;
}

export function buildOpenApiSpec(ctx: CrawlerDocsContext) {
  const { baseUrl } = ctx;
  return {
    openapi: '3.1.0',
    info: {
      title: 'SOL-MESH Solana Multi-RPC & Forensic Data API',
      version: '1.0.0',
      description:
        'Commercial Multi-RPC Routing, Option-A Derivative Indexing, 100-Point Solana Token Safety Scoring, Deployer Forensics, and Metered Data API Engine.',
    },
    servers: [
      {
        url: baseUrl,
        description: 'SOL-MESH Production API Origin',
      },
    ],
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'x-api-key',
          description: 'Tenant API key (format: sm_live_...). Mint a free 500-credit sandbox key via POST /api/public/sandbox-key.',
        },
      },
      schemas: {
        TokenIntelligenceResponse: {
          type: 'object',
          properties: {
            data: {
              type: 'object',
              properties: {
                asset_id: { type: 'string', description: 'Solana SPL mint address' },
                chain_id: { type: 'string', example: 'solana' },
                symbol: { type: 'string', example: 'JUP' },
                composite_score: { type: 'integer', minimum: 0, maximum: 100 },
                mint_authority_revoked: { type: 'boolean' },
                freeze_authority_revoked: { type: 'boolean' },
                top10_holder_pct: { type: 'number' },
                deployer_risk_tier: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN'] },
                slot_indexed: { type: 'integer' },
                score_breakdown: {
                  type: 'object',
                  properties: {
                    total: { type: 'integer' },
                    riskFlags: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
            meta: {
              type: 'object',
              properties: {
                cache: { type: 'string', enum: ['HIT', 'MISS'] },
                credits_charged: { type: 'integer' },
                credits_remaining: { type: 'integer' },
                slot: { type: 'integer' },
              },
            },
          },
        },
        PricingPlan: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            label: { type: 'string' },
            mode: { type: 'string', enum: ['payment', 'subscription'] },
            priceUsd: { type: 'number' },
            credits: { type: 'integer' },
            rpsLimit: { type: 'integer' },
            description: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/api/health': {
        get: {
          summary: 'Public health check and consensus slot',
          tags: ['Public'],
          responses: {
            '200': {
              description: 'Service health status, persistence mode, and live Solana tip slot',
            },
          },
        },
      },
      '/api/public/status': {
        get: {
          summary: 'Public live telemetry, pricing plans, and credit schedule',
          tags: ['Public'],
          responses: {
            '200': {
              description: 'Read-only live cluster status, latency percentiles, cache hit rate, and checkout plans',
            },
          },
        },
      },
      '/api/public/exhibit': {
        get: {
          summary: 'Public verifiable proof exhibit (p50/p95 latency, cached vs raw RPC receipts, real flagged mints)',
          tags: ['Public'],
          responses: {
            '200': {
              description: 'Sanitized latency distribution, cache savings proof, and real indexed Solana token receipts',
            },
          },
        },
      },
      '/api/public/sandbox-key': {
        post: {
          summary: 'Mint a free 500-credit sandbox API key (2 RPS cap)',
          tags: ['Public'],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', maxLength: 48, example: 'My Solana Bot' },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Sandbox API key minted once (SHA-256 hashed on server)',
            },
            '429': {
              description: 'Daily sandbox mint limit reached for IP',
            },
          },
        },
      },
      '/api/v1/tokens/{mint}/intelligence': {
        get: {
          summary: 'Get 100-point Solana token safety score and forensic breakdown',
          description:
            'Replaces 5-6 raw Solana RPC and forensic calls with a single cached or minContextSlot-verified response. Costs 1 credit on cache hit, 3 credits on live scan, and 0 credits on any 5xx error.',
          tags: ['Solana Intelligence'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'mint',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'Base58 Solana SPL token mint address',
            },
            {
              name: 'fresh',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Force live RPC + forensic recomputation (3 credits)',
            },
          ],
          responses: {
            '200': {
              description: 'Normalized Solana token safety score and forensic metadata',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/TokenIntelligenceResponse' },
                },
              },
            },
            '401': { description: 'Missing or invalid x-api-key' },
            '402': { description: 'Insufficient credits' },
            '429': { description: 'Tenant RPS limit exceeded' },
          },
        },
      },
      '/api/v1/assets/pulse': {
        get: {
          summary: 'List indexed Solana tokens with safety score filters',
          tags: ['Solana Intelligence'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            { name: 'minScore', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 100 } },
            { name: 'authoritySafe', in: 'query', schema: { type: 'boolean' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
          ],
          responses: {
            '200': { description: 'Filtered list of indexed Solana assets (1 credit)' },
          },
        },
      },
      '/api/v1/deployers/{wallet}/profile': {
        get: {
          summary: 'Inspect Solana deployer wallet provenance and launch risk history',
          tags: ['Deployer Forensics'],
          security: [{ ApiKeyAuth: [] }],
          parameters: [
            {
              name: 'wallet',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'Base58 Solana deployer wallet address',
            },
          ],
          responses: {
            '200': { description: 'Deployer wallet risk profile and historical mint outcomes (5 credits)' },
          },
        },
      },
      '/api/v1/stream': {
        get: {
          summary: 'Real-time Server-Sent Events (SSE) stream of indexed token launches & risk flags',
          tags: ['Streaming'],
          security: [{ ApiKeyAuth: [] }],
          responses: {
            '200': { description: 'text/event-stream feed of live Solana intelligence events' },
          },
        },
      },
      '/api/v1/webhooks': {
        get: {
          summary: 'List tenant webhook subscriptions',
          tags: ['Webhooks'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '200': { description: 'Configured webhook endpoints' } },
        },
        post: {
          summary: 'Create an HMAC-signed webhook subscription',
          tags: ['Webhooks'],
          security: [{ ApiKeyAuth: [] }],
          responses: { '201': { description: 'Created webhook with one-time signing secret' } },
        },
      },
    },
    'x-pricing': PUBLIC_CHECKOUT_PLANS,
  };
}
