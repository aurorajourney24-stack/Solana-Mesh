import crypto from 'node:crypto';
import express from 'express';
import type { AssetIntelligence } from '../../shared/types';
import { analyzeSolanaMint } from '../indexer/solanaAnalyzer';
import type { WebhookDispatcher } from '../indexer/webhookDispatcher';
import type { MultiRpcRouter } from '../rpc/router';
import {
  generateSigningSecret,
  isValidSolanaAddress,
  sanitizeErrorMessage,
  validateExternalHttpUrl,
} from '../security/crypto';
import { encryptRecordWithMasterKey } from '../security/vault';
import type { StorageRepository } from '../storage/repository';
import type { ApiAuthService, AuthenticatedRequest } from './authMiddleware';
import { ensureCredits, finalizeMeteredResponse } from './meteringMiddleware';
import type { RealtimeHub } from './wsHub';

const ALL_PULSE_METRICS = [
  'score',
  'authority_safe',
  'top10_pct',
  'curve_pct',
  'deployer_risk',
  'risk_flags',
  'supply',
] as const;

function parseAssetToken(raw: string): { chainId: string; mint: string } {
  const s = raw.trim();
  if (s.includes(':')) {
    const [prefix, mint] = s.split(':', 2);
    const chainId = prefix.toLowerCase() === 'sol' ? 'solana' : prefix.toLowerCase();
    return { chainId, mint: mint.trim() };
  }
  return { chainId: 'solana', mint: s };
}

function projectAssetMetrics(
  asset: AssetIntelligence,
  metrics: string[],
  includeMeta: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    asset_id: asset.asset_id,
    chain_id: asset.chain_id,
    symbol: asset.symbol,
  };
  for (const m of metrics) {
    if (m === 'score') out.score = asset.composite_score;
    if (m === 'authority_safe') {
      out.authority_safe = asset.mint_authority_revoked && asset.freeze_authority_revoked;
      out.mint_authority_revoked = asset.mint_authority_revoked;
      out.freeze_authority_revoked = asset.freeze_authority_revoked;
    }
    if (m === 'top10_pct') out.top10_pct = asset.top10_holder_pct;
    if (m === 'curve_pct') out.curve_pct = asset.bonding_curve_pct;
    if (m === 'deployer_risk') {
      out.deployer_risk = asset.deployer_risk_tier;
      out.deployer_prior_mints = asset.deployer_prior_mints;
    }
    if (m === 'risk_flags') out.risk_flags = asset.score_breakdown.riskFlags;
    if (m === 'supply') out.supply = asset.ui_supply;
  }
  if (includeMeta) {
    out.meta = {
      name: asset.name,
      decimals: asset.decimals,
      slot_indexed: asset.slot_indexed,
      commitment: asset.commitment,
      updated_at_ms: asset.updated_at_ms,
      source_provider: asset.source_provider,
    };
  }
  return out;
}

export function createV1Router(deps: {
  repo: StorageRepository;
  router: MultiRpcRouter;
  auth: ApiAuthService;
  hub: RealtimeHub;
  webhooks: WebhookDispatcher;
}) {
  const r = express.Router();
  const { repo, router, auth, hub, webhooks } = deps;

  r.use(auth.authenticate());

  // 1. GET /api/v1/assets/pulse
  r.get('/assets/pulse', auth.requireModule('sol:core'), async (req: AuthenticatedRequest, res) => {
    const rawAssets = String(req.query.assets || '').trim();
    if (!rawAssets) {
      return res.status(400).json({
        error: 'MISSING_ASSETS',
        message: 'Provide comma-separated assets query param, e.g. ?assets=sol:So11111111111111111111111111111111111111112',
      });
    }
    const items = rawAssets.split(',').map(parseAssetToken).slice(0, 12);
    const invalid = items.find((i) => !isValidSolanaAddress(i.mint));
    if (invalid) {
      return res.status(400).json({
        error: 'INVALID_ASSET_ID',
        message: `Invalid Solana mint address: ${invalid.mint}`,
      });
    }

    const rawMetrics = String(req.query.metrics || '').trim();
    const metricsRequested = rawMetrics
      ? rawMetrics.split(',').map((s) => s.trim()).filter(Boolean)
      : [...ALL_PULSE_METRICS];
    const includeMeta = String(req.query.include_meta || 'false') === 'true';
    const forceFresh = String(req.query.fresh || 'false') === 'true';

    if (!(await ensureCredits(req, res, 1))) return;

    try {
      let hitCount = 0;
      let missCount = 0;
      let maxSlot = 0;
      let lastProvider = 'warm-db';
      const data: Record<string, unknown>[] = [];
      const errors: Array<{ asset_id: string; error: string }> = [];

      for (const item of items) {
        let asset = await repo.getAssetIntelligence('solana', item.mint);
        const ageMs = asset ? Date.now() - asset.updated_at_ms : Infinity;
        const stale = !asset || (forceFresh && ageMs > 10_000);

        if (stale) {
          missCount += 1;
          try {
            asset = await analyzeSolanaMint(item.mint, router, repo, {
              bypassCache: forceFresh,
              source: 'CUSTOMER_V1',
            });
            hub.broadcastAsset(asset);
            void webhooks.dispatchAssetEvent('ASSET_SCORED', asset);
            lastProvider = asset.source_provider;
          } catch (err) {
            errors.push({ asset_id: item.mint, error: sanitizeErrorMessage(err) });
            continue;
          }
        } else {
          hitCount += 1;
        }

        if (asset) {
          maxSlot = Math.max(maxSlot, asset.slot_indexed);
          data.push(projectAssetMetrics(asset, metricsRequested, includeMeta));
        }
      }

      if (data.length === 0 && errors.length > 0) {
        await finalizeMeteredResponse(repo, req, res, {
          endpoint: '/api/v1/assets/pulse',
          assetsQueried: items.length,
          metricsRequested,
          creditCost: 0,
          cacheStatus: 'MISS',
          upstreamProvider: lastProvider,
          slotServed: null,
          statusCode: 502,
        });
        return res.status(502).json({ error: 'UPSTREAM_ERROR', errors });
      }

      // Compute-weighted credit pricing:
      // Single cached = 1, single live = 3; batch = 1 per cached + 2 per live
      const creditCost =
        items.length === 1
          ? missCount > 0
            ? 3
            : 1
          : hitCount * 1 + missCount * 2;
      const cacheStatus =
        missCount === 0 ? 'HIT' : hitCount === 0 ? 'MISS' : 'PARTIAL';

      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/assets/pulse',
        assetsQueried: items.length,
        metricsRequested,
        creditCost,
        cacheStatus,
        upstreamProvider: missCount === 0 ? 'mesh-warm-db' : lastProvider,
        slotServed: maxSlot || router.getConsensus().tipSlot,
        statusCode: 200,
      });

      return res.json({
        request_id: req.requestId,
        chain_id: 'solana',
        count: data.length,
        metrics: metricsRequested,
        data,
        ...(errors.length ? { errors } : {}),
      });
    } catch (err) {
      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/assets/pulse',
        assetsQueried: items.length,
        metricsRequested,
        creditCost: 0,
        cacheStatus: 'MISS',
        upstreamProvider: 'none',
        slotServed: null,
        statusCode: 500,
      });
      return res.status(500).json({ error: 'INTERNAL_ERROR', message: sanitizeErrorMessage(err) });
    }
  });

  // 2. GET /api/v1/tokens/:mint/intelligence
  r.get('/tokens/:mint/intelligence', auth.requireModule('sol:core'), async (req: AuthenticatedRequest, res) => {
    const mint = String(req.params.mint || '').trim();
    if (!isValidSolanaAddress(mint)) {
      return res.status(400).json({ error: 'INVALID_MINT', message: 'Invalid Solana mint address.' });
    }
    const forceFresh = String(req.query.fresh || 'false') === 'true';
    const existing = await repo.getAssetIntelligence('solana', mint);
    const isHit = Boolean(existing && !forceFresh && Date.now() - existing.updated_at_ms < 60_000);
    const required = isHit ? 1 : 3;
    if (!(await ensureCredits(req, res, required))) return;

    try {
      let asset = existing;
      if (!isHit) {
        asset = await analyzeSolanaMint(mint, router, repo, {
          bypassCache: forceFresh,
          source: 'CUSTOMER_V1',
        });
        hub.broadcastAsset(asset);
        void webhooks.dispatchAssetEvent('ASSET_SCORED', asset);
      }
      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/tokens/:mint/intelligence',
        assetsQueried: 1,
        metricsRequested: ['full_report'],
        creditCost: required,
        cacheStatus: isHit ? 'HIT' : 'MISS',
        upstreamProvider: isHit ? 'mesh-warm-db' : asset!.source_provider,
        slotServed: asset!.slot_indexed,
        statusCode: 200,
      });
      return res.json({ request_id: req.requestId, compliance: 'OPTION_A_DERIVATIVE', data: asset });
    } catch (err) {
      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/tokens/:mint/intelligence',
        assetsQueried: 1,
        metricsRequested: ['full_report'],
        creditCost: 0,
        cacheStatus: 'MISS',
        upstreamProvider: 'none',
        slotServed: null,
        statusCode: 502,
      });
      return res.status(502).json({ error: 'UPSTREAM_ERROR', message: sanitizeErrorMessage(err) });
    }
  });

  // 3. GET /api/v1/deployers/:wallet/profile
  r.get('/deployers/:wallet/profile', auth.requireModule('sol:deployer'), async (req: AuthenticatedRequest, res) => {
    const wallet = String(req.params.wallet || '').trim();
    if (!isValidSolanaAddress(wallet)) {
      return res.status(400).json({ error: 'INVALID_WALLET', message: 'Invalid Solana wallet address.' });
    }
    if (!(await ensureCredits(req, res, 5))) return;

    try {
      const rep = await repo.getDeployerReputation('solana', wallet);
      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/deployers/:wallet/profile',
        assetsQueried: 1,
        metricsRequested: ['deployer_profile'],
        creditCost: 5,
        cacheStatus: rep ? 'HIT' : 'MISS',
        upstreamProvider: 'mesh-warm-db',
        slotServed: router.getConsensus().tipSlot,
        statusCode: 200,
      });
      if (!rep) {
        return res.json({
          request_id: req.requestId,
          found: false,
          data: {
            chain_id: 'solana',
            wallet_address: wallet,
            total_mints_launched: 0,
            migrated_count: 0,
            reputation_score: null,
            tags: [],
            note: 'No mint launches indexed for this deployer yet.',
          },
        });
      }
      return res.json({ request_id: req.requestId, found: true, data: rep });
    } catch (err) {
      await finalizeMeteredResponse(repo, req, res, {
        endpoint: '/api/v1/deployers/:wallet/profile',
        assetsQueried: 1,
        metricsRequested: ['deployer_profile'],
        creditCost: 0,
        cacheStatus: 'MISS',
        upstreamProvider: 'none',
        slotServed: null,
        statusCode: 500,
      });
      return res.status(500).json({ error: 'INTERNAL_ERROR', message: sanitizeErrorMessage(err) });
    }
  });

  // 4. GET /api/v1/stream (Authenticated SSE filtered stream)
  r.get('/stream', auth.requireModule('stream:sse'), (req: AuthenticatedRequest, res) => {
    const minScore = Number(req.query.minScore || 0);
    const mintRevokedOnly = String(req.query.mintRevoked || 'false') === 'true';
    const freezeRevokedOnly = String(req.query.freezeRevoked || 'false') === 'true';

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientId = `sse_${crypto.randomUUID().slice(0, 10)}`;
    hub.addSseClient({
      id: clientId,
      res,
      minScore: Number.isFinite(minScore) ? minScore : 0,
      mintRevokedOnly,
      freezeRevokedOnly,
      tenantId: req.tenant!.id,
    });

    res.write(
      `event: connected\ndata: ${JSON.stringify({
        client_id: clientId,
        filters: { minScore, mintRevokedOnly, freezeRevokedOnly },
        tip_slot: router.getConsensus().tipSlot,
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeat);
        hub.removeSseClient(clientId);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      hub.removeSseClient(clientId);
    });
  });

  // 5. Self-serve Webhooks
  r.get('/webhooks', async (req: AuthenticatedRequest, res) => {
    const subs = await repo.listWebhookSubscriptions(req.tenant!.id);
    return res.json({
      data: subs.map(({ signing_secret_encrypted: _, ...safe }) => safe),
    });
  });

  r.post('/webhooks', async (req: AuthenticatedRequest, res) => {
    const targetUrl = String(req.body?.target_url || '').trim();
    const check = validateExternalHttpUrl(targetUrl);
    if (!check.ok) {
      return res.status(400).json({ error: 'INVALID_TARGET_URL', message: check.error });
    }
    const { rawSecret, prefix } = generateSigningSecret();
    const sub = {
      id: `wh_${crypto.randomUUID().slice(0, 10)}`,
      tenant_id: req.tenant!.id,
      target_url: check.url,
      signing_secret_prefix: prefix,
      signing_secret_encrypted: encryptRecordWithMasterKey(rawSecret),
      chain_id: String(req.body?.chain_id || 'solana'),
      asset_watchlist: Array.isArray(req.body?.asset_watchlist)
        ? req.body.asset_watchlist.map(String).filter(isValidSolanaAddress)
        : [],
      min_composite_score: Math.min(100, Math.max(0, Number(req.body?.min_composite_score || 0))),
      require_mint_revoked: Boolean(req.body?.require_mint_revoked),
      require_freeze_revoked: Boolean(req.body?.require_freeze_revoked),
      max_top10_pct: Math.min(100, Math.max(1, Number(req.body?.max_top10_pct || 100))),
      is_active: true,
      created_at_ms: Date.now(),
    };
    await repo.upsertWebhookSubscription(sub);
    const { signing_secret_encrypted: _, ...safe } = sub;
    return res.status(201).json({
      data: safe,
      signing_secret_once: rawSecret,
    });
  });

  r.delete('/webhooks/:id', async (req: AuthenticatedRequest, res) => {
    const existing = await repo.getWebhookSubscription(String(req.params.id));
    if (!existing || existing.tenant_id !== req.tenant!.id) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Webhook subscription not found.' });
    }
    await repo.deleteWebhookSubscription(existing.id);
    return res.json({ deleted: true, id: existing.id });
  });

  return r;
}
