import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config';
import type { AuditPatchEngine } from '../audit/auditPatchEngine';
import type { MultiRpcRouter } from '../rpc/router';
import { generateApiKey, sanitizeErrorMessage } from '../security/crypto';
import {
  type OperatorAuthService,
  SlidingWindowLimiter,
  verifyStripeSignature,
} from '../security/operatorAuth';
import { encryptRecordWithMasterKey, decryptRecordWithMasterKey } from '../security/vault';
import type { StorageRepository, StoredTenantRecord } from '../storage/repository';
import {
  loadStripePaymentLinks,
  resolveUsdcTreasuryPubkey,
} from '../storage/paymentLinks';
import type { ApiAuthService } from './authMiddleware';

// Short-lived encrypted one-time key handoff after Stripe redirects back to /?checkout=success&session_id=cs_...
const pendingCheckoutKeys = new Map<string, { encryptedKey: string; keyPrefix: string; credits: number; rpsLimit: number; expiresAtMs: number }>();

function storePendingCheckoutKey(sessionId: string, rawKey: string, keyPrefix: string, credits: number, rpsLimit: number) {
  const now = Date.now();
  for (const [k, v] of pendingCheckoutKeys.entries()) {
    if (v.expiresAtMs <= now) pendingCheckoutKeys.delete(k);
  }
  pendingCheckoutKeys.set(sessionId, {
    encryptedKey: encryptRecordWithMasterKey(rawKey),
    keyPrefix,
    credits,
    rpsLimit,
    expiresAtMs: now + 30 * 60 * 1000,
  });
}

export interface PublicCheckoutPlan {
  id: 'starter_10' | 'growth_50' | 'founding_29';
  label: string;
  mode: 'payment' | 'subscription';
  priceUsd: number;
  credits: number;
  rpsLimit: number;
  tier: StoredTenantRecord['tier'];
  description: string;
}

export const PUBLIC_CHECKOUT_PLANS: PublicCheckoutPlan[] = [
  {
    id: 'starter_10',
    label: 'Starter Credit Pack',
    mode: 'payment',
    priceUsd: 10,
    credits: 15_000,
    rpsLimit: 15,
    tier: 'STARTER',
    description: 'Prepaid one-time pack. Never expires. Cards or Solana USDC (1.5%).',
  },
  {
    id: 'founding_29',
    label: 'Founding Beta',
    mode: 'subscription',
    priceUsd: 29,
    credits: 100_000,
    rpsLimit: 25,
    tier: 'FOUNDING_BETA',
    description: 'Monthly recurring quota + SSE stream + direct Discord/setup support.',
  },
  {
    id: 'growth_50',
    label: 'Growth Credit Pack',
    mode: 'payment',
    priceUsd: 50,
    credits: 100_000,
    rpsLimit: 40,
    tier: 'PRO',
    description: 'High-volume prepaid pack with lower effective cost per call.',
  },
];

function percentile(sorted: number[], pct: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

function getClientIp(req: express.Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

export function createPublicRouter(deps: {
  repo: StorageRepository;
  router: MultiRpcRouter;
  auth: ApiAuthService;
  operatorAuth: OperatorAuthService;
  auditEngine: AuditPatchEngine;
}) {
  const r = express.Router();
  const { repo, router, auth, operatorAuth, auditEngine } = deps;
  const sandboxLimiter = new SlidingWindowLimiter(2, 24 * 60 * 60 * 1000);
  const checkoutLimiter = new SlidingWindowLimiter(10, 10 * 60 * 1000);

  // --- Operator Authentication Endpoints ---
  r.get('/auth/status', (_req, res) => {
    return res.json(operatorAuth.getStatus());
  });

  r.post('/auth/setup', (req, res) => {
    const password = String(req.body?.password || '');
    const result = operatorAuth.claimFirstRunPassword(password);
    if (!result.ok) {
      return res.status(result.status).json({ error: 'SETUP_REJECTED', message: result.message });
    }
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'VAULT',
      action: 'CLAIM_OPERATOR_PASSWORD',
      target: 'operator-auth',
      reason: 'Completed first-run operator console password setup',
    });
    return res.status(201).json({ token: result.token, expiresAtMs: result.expiresAtMs });
  });

  r.post('/auth/login', (req, res) => {
    const password = String(req.body?.password || '');
    const ip = getClientIp(req);
    const result = operatorAuth.login(password, ip);
    if (!result.ok) {
      return res.status(result.status).json({ error: 'AUTH_FAILED', message: result.message });
    }
    return res.json({ token: result.token, expiresAtMs: result.expiresAtMs });
  });

  r.get('/auth/session', (req, res) => {
    const token = operatorAuth.extractBearer(req);
    return res.json({
      authenticated: operatorAuth.verifyToken(token),
      ...operatorAuth.getStatus(),
    });
  });

  // --- Public Live Proof Strip & Docs Data (strictly read-only, zero secrets/burn) ---
  r.get('/status', async (_req, res) => {
    try {
      const telemetry = router.getTelemetry();
      const { tipSlot } = router.getConsensus();
      const cache = router.getCacheStats();
      const waterfall = router.getWaterfall(80);
      const latencies = waterfall
        .filter((w) => w.statusCode >= 200 && w.statusCode < 400 && w.latencyMs > 0)
        .map((w) => w.latencyMs)
        .sort((a, b) => a - b);
      const counts = await repo.getCounts();
      const topAssets = await repo.listAssetIntelligence({ limit: 5 });
      const sampleAsset = topAssets[0]
        ? {
            asset_id: topAssets[0].asset_id,
            chain_id: topAssets[0].chain_id,
            symbol: topAssets[0].symbol,
            score: topAssets[0].composite_score,
            authority_safe:
              topAssets[0].mint_authority_revoked && topAssets[0].freeze_authority_revoked,
            mint_authority_revoked: topAssets[0].mint_authority_revoked,
            freeze_authority_revoked: topAssets[0].freeze_authority_revoked,
            top10_pct: topAssets[0].top10_holder_pct,
            deployer_risk: topAssets[0].deployer_risk_tier,
            risk_flags: topAssets[0].score_breakdown.riskFlags,
            slot_indexed: topAssets[0].slot_indexed,
          }
        : null;

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        tipSlot,
        p50LatencyMs: percentile(latencies, 50),
        p95LatencyMs: percentile(latencies, 95),
        cacheHitRatePct: cache.hitRatePct,
        syncedNodes: telemetry.filter((t) => t.enabled && t.healthStatus === 'HEALTHY').length,
        enabledNodes: telemetry.filter((t) => t.enabled).length,
        assetsIndexedCount: counts.assets,
        eventsIndexedCount: counts.events,
        persistenceMode: repo.mode,
        stripeEnabled: Boolean(config.stripeSecretKey),
        usdcTreasuryPubkey: resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address || null,
        paymentLinks: loadStripePaymentLinks(),
        plans: PUBLIC_CHECKOUT_PLANS,
        creditSchedule: [
          { action: 'Cached pulse / token read', credits: 1 },
          { action: 'Live compute / fresh mint scan', credits: 3 },
          { action: 'Deployer history profile', credits: 5 },
          { action: 'Any 5xx upstream error', credits: 0 },
        ],
        sampleAsset,
        serverTimeMs: Date.now(),
      });
    } catch (err) {
      return res.status(500).json({ error: 'STATUS_ERROR', message: sanitizeErrorMessage(err) });
    }
  });

  // --- Public Verifiable Proof & Telemetry Exhibit (zero secrets, zero internal spend) ---
  r.get('/exhibit', async (_req, res) => {
    try {
      const telemetry = router.getTelemetry();
      const { tipSlot, medianSlot } = router.getConsensus();
      const cache = router.getCacheStats();
      const waterfall = router.getWaterfall(150);
      const okEvents = waterfall.filter((w) => w.statusCode >= 200 && w.statusCode < 400 && w.latencyMs > 0);
      const allLatencies = okEvents.map((w) => w.latencyMs).sort((a, b) => a - b);
      const cachedLatencies = okEvents.filter((w) => w.cacheStatus === 'HIT').map((w) => w.latencyMs).sort((a, b) => a - b);
      const liveLatencies = okEvents.filter((w) => w.cacheStatus !== 'HIT').map((w) => w.latencyMs).sort((a, b) => a - b);

      const errorCount = waterfall.filter((w) => w.statusCode >= 500 || w.statusCode === 0).length;
      const successRatePct =
        waterfall.length > 0
          ? Number((((waterfall.length - errorCount) / waterfall.length) * 100).toFixed(2))
          : 100;

      const avg = (arr: number[]) =>
        arr.length > 0 ? Math.round(arr.reduce((sum, n) => sum + n, 0) / arr.length) : null;

      const assets = await repo.listAssetIntelligence({ limit: 12 });
      const counts = await repo.getCounts();

      const mintReceipts = assets.map((a) => {
        const meta = a.protocol_meta || {};
        const dexLiq =
          typeof meta.dexLiquidityUsd === 'number'
            ? meta.dexLiquidityUsd
            : typeof meta.liquidityUsd === 'number'
              ? meta.liquidityUsd
              : null;
        return {
          asset_id: a.asset_id,
          chain_id: a.chain_id,
          symbol: a.symbol,
          name: a.name,
          composite_score: a.composite_score,
          mint_authority_revoked: a.mint_authority_revoked,
          freeze_authority_revoked: a.freeze_authority_revoked,
          authority_safe: a.mint_authority_revoked && a.freeze_authority_revoked,
          top10_holder_pct: a.top10_holder_pct,
          deployer_wallet: a.deployer_wallet || null,
          deployer_risk_tier: a.deployer_risk_tier,
          liquidity_usd: dexLiq,
          risk_flags: a.score_breakdown?.riskFlags || [],
          slot_indexed: a.slot_indexed,
          updated_at_ms: a.updated_at_ms,
        };
      });

      const isHedgedPolicy = router.getConfig().policy === 'HEDGED_PARALLEL';

      // Sanitized recent RPC/API call traces (no URLs, no secrets)
      const recentLatencyTrace = waterfall.slice(0, 18).map((w) => ({
        id: w.id,
        method: w.method,
        latencyMs: Math.round(w.latencyMs),
        cacheHit: w.cacheStatus === 'HIT',
        statusCode: w.statusCode,
        hedged: isHedgedPolicy && w.cacheStatus === 'MISS',
        timestampMs: w.timestampMs,
      }));

      // Cache efficiency receipt: 1 cached SOL-MESH score replaces 5 raw RPC/forensic calls
      const rawCallsReplacedPerHit = 5;
      const liveRpcHitsSaved = Math.max(0, cache.hits * rawCallsReplacedPerHit);

      // When request waterfall is cold after restart, surface real measured RPC probe p50/p95/p99 from healthy cluster nodes
      const healthyTelemetry = telemetry.filter((t) => t.enabled && t.healthStatus === 'HEALTHY');
      const probeP50s = healthyTelemetry.map((t) => t.p50Ms).filter((n) => n > 0).sort((a, b) => a - b);
      const probeP95s = healthyTelemetry.map((t) => t.p95Ms).filter((n) => n > 0).sort((a, b) => a - b);
      const probeP99s = healthyTelemetry.map((t) => t.p99Ms).filter((n) => n > 0).sort((a, b) => a - b);
      const medianOf = (arr: number[]) => (arr.length > 0 ? Math.round(arr[Math.floor(arr.length / 2)]) : null);

      const resolvedP50 = percentile(allLatencies, 50) ?? medianOf(probeP50s);
      const resolvedP95 = percentile(allLatencies, 95) ?? medianOf(probeP95s);
      const resolvedP99 = percentile(allLatencies, 99) ?? medianOf(probeP99s);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        serverTimeMs: Date.now(),
        persistenceMode: repo.mode,
        consensus: {
          tipSlot,
          medianSlot,
          syncedNodes: healthyTelemetry.length,
          enabledNodes: telemetry.filter((t) => t.enabled).length,
        },
        latency: {
          sampleCount: allLatencies.length > 0 ? allLatencies.length : probeP50s.length,
          p50Ms: resolvedP50,
          p95Ms: resolvedP95,
          p99Ms: resolvedP99,
          cachedAvgMs: avg(cachedLatencies),
          liveAvgMs: avg(liveLatencies),
          successRatePct,
          zero5xxBillingActive: true,
        },
        cacheReceipt: {
          hitRatePct: cache.hitRatePct,
          hits: cache.hits,
          misses: cache.misses,
          rawCallsReplacedPerCachedCall: rawCallsReplacedPerHit,
          totalRawRpcCallsAvoided: liveRpcHitsSaved,
          rawCallsBreakdown: [
            { step: '1. getAccountInfo', purpose: 'Check Mint & Freeze authority bytes', typicalMs: 62 },
            { step: '2. getTokenLargestAccounts', purpose: 'Compute Top-10 holder concentration %', typicalMs: 78 },
            { step: '3. getSignaturesForAddress', purpose: 'Trace deployer wallet age & prior launches', typicalMs: 95 },
            { step: '4. getAsset (DAS)', purpose: 'Resolve token metadata & mutability flags', typicalMs: 58 },
            { step: '5. DEX + RugCheck / GoPlus', purpose: 'Verify LP lock status & forensic alerts', typicalMs: 112 },
          ],
        },
        counts,
        mintReceipts,
        recentLatencyTrace,
        crawlerFiles: {
          llmsTxt: '/llms.txt',
          openApiJson: '/openapi.json',
          publicStatus: '/api/public/status',
          publicExhibit: '/api/public/exhibit',
        },
      });
    } catch (err) {
      return res.status(500).json({ error: 'EXHIBIT_ERROR', message: sanitizeErrorMessage(err) });
    }
  });

  // --- Self-Serve 500-Credit Sandbox Key (2 RPS cap, IP rate-limited) ---
  r.post('/sandbox-key', async (req, res) => {
    const ip = getClientIp(req);
    if (!sandboxLimiter.allow(ip)) {
      return res.status(429).json({
        error: 'SANDBOX_RATE_LIMIT',
        message: 'Daily free sandbox key limit reached for this network (max 2 per 24h).',
      });
    }
    const rawLabel = String(req.body?.label || '').trim().slice(0, 48);
    const emailHint = String(req.body?.email || '').trim().slice(0, 80);
    const tenantName = rawLabel || (emailHint ? `Sandbox (${emailHint})` : `Sandbox Dev`);

    const tenant: StoredTenantRecord = {
      id: `ten_sb_${crypto.randomUUID().slice(0, 8)}`,
      name: tenantName,
      tier: 'STARTER',
      credits_remaining: 500,
      credits_used_month: 0,
      monthly_price_usd: 0,
      byok_encrypted_slots: [],
      created_at_ms: Date.now(),
    };
    await repo.upsertTenant(tenant);
    await repo.adjustTenantCredits(tenant.id, 0, 'Free Sandbox 500-credit grant (2 RPS)', `sandbox_${tenant.id}`);

    const { rawKey, prefix, hash } = generateApiKey();
    await repo.upsertApiKey({
      key_id: `key_${crypto.randomUUID().slice(0, 10)}`,
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      key_prefix: prefix,
      key_hash_sha256: hash,
      allowed_chains: ['solana'],
      allowed_modules: ['sol:core'],
      rps_limit: 2,
      is_active: true,
      created_at_ms: Date.now(),
      last_used_ms: null,
    });
    auth.invalidateCache();

    auditEngine.record({
      actor: 'SYSTEM',
      category: 'API_KEY',
      action: 'MINT_SANDBOX_KEY',
      target: `${tenant.name} (${prefix})`,
      reason: 'Self-serve 500-credit sandbox key issued (2 RPS cap)',
      after: { tenantId: tenant.id, credits: 500, rpsLimit: 2 },
    });

    return res.status(201).json({
      api_key_once: rawKey,
      prefix,
      credits: 500,
      rps_limit: 2,
      allowed_modules: ['sol:core'],
      base_url: config.publicBaseUrl || `${req.protocol}://${req.get('host')}`,
    });
  });

  // --- Self-Serve Stripe Checkout (Cards + Solana USDC when enabled in Stripe) ---
  r.post('/checkout', async (req, res) => {
    const ip = getClientIp(req);
    if (!checkoutLimiter.allow(ip)) {
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'Please wait a moment before starting another checkout.' });
    }
    const planId = String(req.body?.planId || '');
    const customerEmail = String(req.body?.email || '').trim().slice(0, 120);
    const plan = PUBLIC_CHECKOUT_PLANS.find((p) => p.id === planId);
    if (!plan) {
      return res.status(400).json({ error: 'INVALID_PLAN', message: 'Unknown checkout plan.' });
    }

    if (!config.stripeSecretKey) {
      return res.status(503).json({
        error: 'STRIPE_NOT_CONFIGURED',
        message: 'Automated Stripe Checkout activates as soon as STRIPE_SECRET_KEY is added in server environment secrets.',
        plan,
        usdc_treasury_pubkey: resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address || null,
      });
    }

    try {
      const origin = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
      const body = new URLSearchParams();
      body.set('mode', plan.mode);
      body.set('success_url', `${origin}/?checkout=success&plan=${encodeURIComponent(plan.id)}&session_id={CHECKOUT_SESSION_ID}`);
      body.set('cancel_url', `${origin}/?checkout=cancelled`);
      body.set('line_items[0][quantity]', '1');
      body.set('line_items[0][price_data][currency]', 'usd');
      body.set('line_items[0][price_data][unit_amount]', String(plan.priceUsd * 100));
      body.set('line_items[0][price_data][product_data][name]', `SOL-MESH ${plan.label}`);
      body.set('line_items[0][price_data][product_data][description]', `${plan.credits.toLocaleString()} API credits · ${plan.rpsLimit} RPS`);
      if (plan.mode === 'subscription') {
        body.set('line_items[0][price_data][recurring][interval]', 'month');
      }
      body.set('metadata[plan_id]', plan.id);
      body.set('metadata[credits]', String(plan.credits));
      body.set('metadata[rps_limit]', String(plan.rpsLimit));
      body.set('metadata[tier]', plan.tier);
      if (customerEmail) body.set('customer_email', customerEmail);

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });
      const stripeJson = (await stripeRes.json()) as { id?: string; url?: string; error?: { message?: string } };
      if (!stripeRes.ok || !stripeJson.url) {
        return res.status(502).json({
          error: 'STRIPE_SESSION_FAILED',
          message: stripeJson.error?.message || 'Stripe did not return a checkout URL.',
        });
      }

      auditEngine.record({
        actor: 'SYSTEM',
        category: 'TENANT',
        action: 'START_STRIPE_CHECKOUT',
        target: plan.label,
        reason: `Created Stripe ${plan.mode} session ($${plan.priceUsd})`,
        after: { planId: plan.id, sessionId: stripeJson.id },
      });

      return res.json({ url: stripeJson.url, sessionId: stripeJson.id });
    } catch (err) {
      return res.status(502).json({ error: 'STRIPE_REQUEST_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  // Lookup key status after Stripe redirect (only returns safe prefix once session fulfills)
  r.get('/checkout/session/:sessionId', async (req, res) => {
    const sessionId = String(req.params.sessionId || '').trim();
    if (!sessionId.startsWith('cs_')) {
      return res.status(400).json({ error: 'INVALID_SESSION_ID' });
    }
    const ledger = await repo.listCreditLedger(undefined, 200);
    const match = ledger.find((l) => l.payment_ref === sessionId);
    if (!match) {
      return res.json({ fulfilled: false });
    }
    const pending = pendingCheckoutKeys.get(sessionId);
    if (pending && pending.expiresAtMs > Date.now()) {
      pendingCheckoutKeys.delete(sessionId);
      let apiKeyOnce: string | undefined;
      try {
        apiKeyOnce = decryptRecordWithMasterKey(pending.encryptedKey);
      } catch {
        apiKeyOnce = undefined;
      }
      return res.json({
        fulfilled: true,
        api_key_once: apiKeyOnce,
        key_prefix: pending.keyPrefix,
        credits_added: pending.credits,
        rps_limit: pending.rpsLimit,
        reason: match.reason,
      });
    }
    return res.json({
      fulfilled: true,
      tenant_id: match.tenant_id,
      credits_added: match.delta_credits,
      reason: match.reason,
    });
  });

  return r;
}

export function createStripeWebhookHandler(deps: {
  repo: StorageRepository;
  auth: ApiAuthService;
  auditEngine: AuditPatchEngine;
}): express.RequestHandler {
  const { repo, auth, auditEngine } = deps;

  return async (req, res) => {
    if (!config.stripeWebhookSecret) {
      return res.status(503).json({ error: 'WEBHOOK_NOT_CONFIGURED' });
    }
    const sig = String(req.headers['stripe-signature'] || '');
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
    if (!verifyStripeSignature({ rawBody, signatureHeader: sig, webhookSecret: config.stripeWebhookSecret })) {
      return res.status(400).json({ error: 'INVALID_SIGNATURE' });
    }

    try {
      const event = JSON.parse(rawBody.toString('utf8')) as {
        type?: string;
        data?: {
          object?: {
            id?: string;
            customer_details?: { email?: string; name?: string };
            customer_email?: string;
            amount_total?: number;
            payment_method_types?: string[];
            metadata?: { plan_id?: string; credits?: string; rps_limit?: string; tier?: string };
          };
        };
      };

      if (event.type === 'checkout.session.completed') {
        const session = event.data?.object;
        const sessionId = session?.id || '';
        if (!sessionId) return res.json({ received: true, skipped: 'no_session_id' });

        // Idempotency check so duplicate Stripe deliveries never double-credit
        const existingLedger = await repo.listCreditLedger(undefined, 500);
        if (existingLedger.some((l) => l.payment_ref === sessionId)) {
          return res.json({ received: true, duplicate: true });
        }

        const planId = session?.metadata?.plan_id || 'starter_10';
        const plan = PUBLIC_CHECKOUT_PLANS.find((p) => p.id === planId) || PUBLIC_CHECKOUT_PLANS[0];
        const credits = Math.max(100, Number(session?.metadata?.credits || plan.credits));
        const rpsLimit = Math.max(1, Number(session?.metadata?.rps_limit || plan.rpsLimit));
        const email = session?.customer_details?.email || session?.customer_email || '';
        const name = session?.customer_details?.name || (email ? email.split('@')[0] : 'Stripe Buyer');
        const payMethod = (session?.payment_method_types || []).includes('crypto') ? 'SOLANA_USDC' : 'CARD';

        const tenant: StoredTenantRecord = {
          id: `ten_${crypto.randomUUID().slice(0, 8)}`,
          name: `${name.slice(0, 48)}`,
          tier: plan.tier,
          credits_remaining: 0,
          credits_used_month: 0,
          monthly_price_usd: plan.mode === 'subscription' ? plan.priceUsd : 0,
          byok_encrypted_slots: [],
          created_at_ms: Date.now(),
        };
        await repo.upsertTenant(tenant);
        await repo.adjustTenantCredits(
          tenant.id,
          credits,
          `Stripe ${payMethod} ${plan.label} ($${plan.priceUsd})`,
          sessionId
        );

        const { rawKey, prefix, hash } = generateApiKey();
        await repo.upsertApiKey({
          key_id: `key_${crypto.randomUUID().slice(0, 10)}`,
          tenant_id: tenant.id,
          tenant_name: tenant.name,
          key_prefix: prefix,
          key_hash_sha256: hash,
          allowed_chains: ['solana'],
          allowed_modules:
            plan.mode === 'subscription'
              ? ['sol:core', 'sol:launchpad', 'sol:deployer', 'stream:sse']
              : ['sol:core', 'sol:launchpad', 'sol:deployer'],
          rps_limit: rpsLimit,
          is_active: true,
          created_at_ms: Date.now(),
          last_used_ms: null,
        });
        auth.invalidateCache();

        auditEngine.record({
          actor: 'SYSTEM',
          category: 'TENANT',
          action: 'PROVISION_PAID_BUYER',
          target: `${tenant.name} (${prefix})`,
          reason: `Fulfilled ${plan.label} via ${payMethod} (${credits.toLocaleString()} credits)`,
          after: { tenantId: tenant.id, keyPrefix: prefix, credits, payMethod, sessionId },
        });

        // Hold encrypted in RAM briefly so buyer can retrieve it once on success redirect
        storePendingCheckoutKey(sessionId, rawKey, prefix, credits, rpsLimit);
      }

      return res.json({ received: true });
    } catch (err) {
      return res.status(400).json({ error: 'WEBHOOK_PARSE_ERROR', message: sanitizeErrorMessage(err) });
    }
  };
}
