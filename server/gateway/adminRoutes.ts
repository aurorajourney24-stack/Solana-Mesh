import crypto from 'node:crypto';
import express from 'express';
import {
  ALL_API_MODULES,
  COMMERCIAL_TIERS,
  CREDIT_TOPUP_PACKS,
  findCatalogEntry,
  getTierSpec,
  PROVIDER_CATALOG,
} from '../../shared/providerCatalog';
import { computeRecommendedRpcProfile } from '../../shared/rpcAutoConfig';
import type {
  EconomicsSummary,
  ProviderRole,
  RouterConfig,
  RpcProviderConfig,
  StripeBillingSummary,
  StripeLedgerTransaction,
  StripePaymentLinks,
  VaultBackupPayload,
} from '../../shared/types';
import type { AssetOverrideFlag, ScoringWeightsConfig } from '../../shared/auditTypes';
import type { AuditPatchEngine } from '../audit/auditPatchEngine';
import { config } from '../config';
import type { PumpDiscoveryConnector } from '../indexer/pumpDiscovery';
import type { FinalizedReconciler } from '../indexer/reconciler';
import {
  clearRuntimeChannelSecretsInMemory,
  deleteRuntimeChannelSecret,
  exportRuntimeChannelSecrets,
  fetchPublicDiscoveryFeeds,
  getAllSourceStatuses,
  probeDataSource,
  setRuntimeChannelSecret,
} from '../indexer/externalEnrichment';
import { DATA_SOURCE_REGISTRY } from '../../shared/sourceRegistry';
import { analyzeSolanaMint } from '../indexer/solanaAnalyzer';
import type { WebhookDispatcher } from '../indexer/webhookDispatcher';
import type { MultiRpcRouter } from '../rpc/router';
import {
  generateApiKey,
  generateSigningSecret,
  isValidSolanaAddress,
  maskRpcUrl,
  sanitizeErrorMessage,
  validateExternalHttpUrl,
} from '../security/crypto';
import {
  decryptRecordWithMasterKey,
  encryptRecordWithMasterKey,
  inferCatalogId,
  normalizeVaultEntryId,
  type RuntimeVaultManager,
  unsealVaultBackupFull,
  type VaultEntrySecret,
} from '../security/vault';
import {
  estimateColdStorageCost,
  exportAssetsAsCsv,
  exportAsNdjson,
} from '../storage/coldExport';
import {
  emptyPaymentLinks,
  loadSolanaReceivingWallet,
  loadStripePaymentLinks,
  resolveUsdcTreasuryPubkey,
  saveSolanaReceivingWallet,
  saveStripePaymentLinks,
} from '../storage/paymentLinks';
import type { StorageRepository, StoredTenantRecord } from '../storage/repository';
import type { ApiAuthService } from './authMiddleware';
import { PUBLIC_CHECKOUT_PLANS } from './publicRoutes';
import type { RealtimeHub } from './wsHub';

export function buildEconomicsSummary(params: {
  router: MultiRpcRouter;
  tenants: StoredTenantRecord[];
  activeApiKeys: number;
  creditPackSalesUsd: number;
  eventsCount: number;
  assetsCount: number;
}): EconomicsSummary {
  const { router, tenants, activeApiKeys, creditPackSalesUsd, eventsCount, assetsCount } = params;
  const telemetry = router.getTelemetry();
  const entries = router.listProviderEntries();

  const monthlyMrrUsd = tenants.reduce((sum, t) => sum + (t.monthly_price_usd || 0), 0);
  const totalRevenueUsd = Number((monthlyMrrUsd + creditPackSalesUsd).toFixed(2));

  const providerSpendBreakdown = telemetry.map((t) => {
    const entry = entries.find((e) => e.config.id === t.id);
    const fixedUsd = entry && !entry.config.isPublicDiagnosticOnly ? entry.config.monthlyPriceUsd : 0;
    return {
      providerId: t.id,
      label: t.label,
      billingModel: t.billingModel,
      usedUnitsMonth: t.usedUnitsMonth,
      budgetUnits: t.monthlyBudgetUnits,
      spendUsd: t.estimatedSpendUsdMonth,
      monthlyFixedUsd: fixedUsd,
    };
  });

  const variableBurn = providerSpendBreakdown.reduce((sum, p) => sum + p.spendUsd, 0);
  const fixedBurn = providerSpendBreakdown.reduce((sum, p) => sum + p.monthlyFixedUsd, 0);
  const upstreamRpcBurnUsd = Number(Math.max(variableBurn, fixedBurn * 0.25).toFixed(2));
  const infraBaselineUsd = config.infraBaselineMonthlyUsd;
  const stripeFeeEstimateUsd = Number((totalRevenueUsd * 0.045).toFixed(2));
  const usdcFeeEstimateUsd = 0;

  const grossMarginUsd = Number(
    (totalRevenueUsd - upstreamRpcBurnUsd - infraBaselineUsd - stripeFeeEstimateUsd).toFixed(2)
  );
  const grossMarginPct =
    totalRevenueUsd > 0 ? Number(((grossMarginUsd / totalRevenueUsd) * 100).toFixed(1)) : 0;
  const usdcGrossMarginUsd = totalRevenueUsd - upstreamRpcBurnUsd - infraBaselineUsd;
  const usdcGrossMarginPct =
    totalRevenueUsd > 0 ? Number(((usdcGrossMarginUsd / totalRevenueUsd) * 100).toFixed(1)) : 0;

  const totalCreditsRemaining = tenants.reduce((s, t) => s + t.credits_remaining, 0);
  const totalCreditsUsedMonth = tenants.reduce((s, t) => s + t.credits_used_month, 0);

  let stageRecommendation: EconomicsSummary['stageRecommendation'];
  if (upstreamRpcBurnUsd >= 550 || totalCreditsUsedMonth >= 50_000_000) {
    stageRecommendation = {
      stage: 3,
      title: 'Stage 3: Dedicated Bare-Metal Node Crossover',
      detail:
        'Upstream RPC spend warrants evaluating a flat-rate bare-metal Solana RPC node (~$600–$1,200/mo) with Yellowstone gRPC for unlimited reads.',
      triggerMetric: `Monthly burn $${upstreamRpcBurnUsd.toFixed(2)}`,
    };
  } else if (tenants.length >= 15 || eventsCount >= 100_000 || totalRevenueUsd >= 1000) {
    stageRecommendation = {
      stage: 2,
      title: 'Stage 2: ClickHouse / Timescale Analytics Fan-Out',
      detail:
        'Growing tenant count and event volume favor separating hot OLTP state (Postgres) from time-series cold storage (R2 Parquet + ClickHouse).',
      triggerMetric: `${tenants.length} tenants · ${eventsCount.toLocaleString()} events`,
    };
  } else {
    stageRecommendation = {
      stage: 1,
      title: 'Stage 1: Commercial Multi-RPC Wedge',
      detail:
        'Keep infrastructure lean on commercial pooled tiers + aggressive LRU TTL caching until MRR crosses $1,000 or upstream spend hits $550/mo.',
      triggerMetric: `${tenants.length} tenants · $${totalRevenueUsd.toFixed(2)} rev`,
    };
  }

  return {
    monthlyMrrUsd: Number(monthlyMrrUsd.toFixed(2)),
    creditPackSalesUsd: Number(creditPackSalesUsd.toFixed(2)),
    totalRevenueUsd,
    upstreamRpcBurnUsd,
    infraBaselineUsd,
    stripeFeeEstimateUsd,
    usdcFeeEstimateUsd,
    grossMarginUsd,
    grossMarginPct,
    usdcGrossMarginPct,
    totalCreditsRemaining,
    totalCreditsUsedMonth,
    activeTenants: tenants.length,
    activeApiKeys,
    stripeEnabled: Boolean(config.stripeSecretKey),
    usdcTreasuryConfigured: Boolean(resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address),
    stageRecommendation,
    coldStorageEstimate: estimateColdStorageCost(eventsCount, assetsCount),
    providerSpendBreakdown,
  };
}

export function summarizeStripeBilling(params: {
  stripeSecretConfigured: boolean;
  stripeWebhookConfigured: boolean;
  publicBaseUrl: string;
  usdcTreasuryPubkey: string;
  savedSolanaWallet?: string;
  usdcTreasurySource?: 'SAVED_WALLET' | 'ENV' | 'UNSET';
  paymentLinks?: StripePaymentLinks;
  ledger: Array<{
    id: string;
    tenant_id: string;
    delta_credits: number;
    reason: string;
    payment_ref: string;
    created_at_ms: number;
  }>;
  tenants: StoredTenantRecord[];
}): StripeBillingSummary {
  const feeSchedule = {
    cardPct: 2.9,
    cardFixedUsd: 0.3,
    stripeUsdcPct: 1.5,
    directUsdcPct: 0,
  };
  const round2 = (n: number) => Number(n.toFixed(2));
  const tenantNameMap = new Map(params.tenants.map((t) => [t.id, t.name]));

  const plans = PUBLIC_CHECKOUT_PLANS.map((plan) => {
    const cardFeeUsd = round2(plan.priceUsd * (feeSchedule.cardPct / 100) + feeSchedule.cardFixedUsd);
    const stripeUsdcFeeUsd = round2(plan.priceUsd * (feeSchedule.stripeUsdcPct / 100));
    return {
      id: plan.id,
      label: plan.label,
      mode: plan.mode,
      priceUsd: plan.priceUsd,
      credits: plan.credits,
      rpsLimit: plan.rpsLimit,
      tier: plan.tier,
      description: plan.description,
      cardFeeUsd,
      cardNetUsd: round2(plan.priceUsd - cardFeeUsd),
      stripeUsdcFeeUsd,
      stripeUsdcNetUsd: round2(plan.priceUsd - stripeUsdcFeeUsd),
      directUsdcNetUsd: round2(plan.priceUsd),
    };
  });

  const recentTransactions: StripeLedgerTransaction[] = params.ledger
    .filter((entry) => entry.payment_ref.startsWith('cs_') || entry.reason.startsWith('Stripe '))
    .sort((a, b) => b.created_at_ms - a.created_at_ms)
    .map((entry) => {
      const amountMatch = entry.reason.match(/\(\$(\d+(?:\.\d+)?)\)/);
      const amountUsd = amountMatch ? Number(amountMatch[1]) : 0;
      const method: StripeLedgerTransaction['method'] = entry.reason.includes('SOLANA_USDC')
        ? 'SOLANA_USDC'
        : entry.reason.includes('CARD')
          ? 'CARD'
          : 'UNKNOWN';
      const estimatedFeeUsd =
        amountUsd <= 0
          ? 0
          : method === 'SOLANA_USDC'
            ? round2(amountUsd * (feeSchedule.stripeUsdcPct / 100))
            : round2(amountUsd * (feeSchedule.cardPct / 100) + feeSchedule.cardFixedUsd);
      return {
        id: entry.id,
        tenant_id: entry.tenant_id,
        tenant_name: tenantNameMap.get(entry.tenant_id) || entry.tenant_id,
        payment_ref: entry.payment_ref,
        reason: entry.reason,
        method,
        amountUsd: round2(amountUsd),
        estimatedFeeUsd,
        netUsd: round2(Math.max(0, amountUsd - estimatedFeeUsd)),
        delta_credits: entry.delta_credits,
        created_at_ms: entry.created_at_ms,
      };
    });

  const totalStripeSalesUsd = round2(recentTransactions.reduce((sum, tx) => sum + tx.amountUsd, 0));
  const estimatedStripeFeesUsd = round2(recentTransactions.reduce((sum, tx) => sum + tx.estimatedFeeUsd, 0));
  const estimatedNetUsd = round2(Math.max(0, totalStripeSalesUsd - estimatedStripeFeesUsd));
  const cardCount = recentTransactions.filter((tx) => tx.method === 'CARD').length;
  const usdcCount = recentTransactions.filter((tx) => tx.method === 'SOLANA_USDC').length;

  return {
    stripeSecretConfigured: params.stripeSecretConfigured,
    stripeWebhookConfigured: params.stripeWebhookConfigured,
    publicBaseUrl: params.publicBaseUrl || null,
    usdcTreasuryPubkey: params.usdcTreasuryPubkey || null,
    savedSolanaWallet: params.savedSolanaWallet || '',
    usdcTreasurySource:
      params.usdcTreasurySource ||
      (params.savedSolanaWallet ? 'SAVED_WALLET' : params.usdcTreasuryPubkey ? 'ENV' : 'UNSET'),
    webhookPath: '/api/public/webhooks/stripe',
    webhookEvents: ['checkout.session.completed'],
    stablecoinNote:
      'Enable the Stablecoins payment toggle in Stripe Dashboard to accept Solana USDC at a flat 1.5% fee inside the same Checkout flow.',
    feeSchedule,
    plans,
    paymentLinks: params.paymentLinks || emptyPaymentLinks(),
    totals: {
      totalStripeSalesUsd,
      estimatedStripeFeesUsd,
      estimatedNetUsd,
      cardCount,
      usdcCount,
      totalOrders: recentTransactions.length,
    },
    recentTransactions: recentTransactions.slice(0, 20),
  };
}

export function createAdminRouter(deps: {
  repo: StorageRepository;
  router: MultiRpcRouter;
  vault: RuntimeVaultManager;
  pump: PumpDiscoveryConnector;
  reconciler: FinalizedReconciler;
  webhooks: WebhookDispatcher;
  auth: ApiAuthService;
  hub: RealtimeHub;
  auditEngine: AuditPatchEngine;
  buildSnapshot: () => Promise<any>;
}) {
  const r = express.Router();
  const { repo, router, vault, pump, reconciler, webhooks, auth, hub, auditEngine, buildSnapshot } = deps;

  const applySnapshotToLiveSystem = async (snap: ReturnType<AuditPatchEngine['captureSnapshot']>) => {
    const updatedRouter = router.updateConfig(snap.routerConfig);
    pump.setConcurrency(updatedRouter.discoveryConcurrency);
    pump.setEnabled(updatedRouter.pumpDiscoveryEnabled);
    await repo.saveRouterConfig(updatedRouter);

    const tuningMap = new Map(snap.providerTunings.map((p) => [p.id, p]));
    for (const entry of router.listProviderEntries()) {
      const t = tuningMap.get(entry.config.id);
      if (!t) continue;
      const nextCfg: RpcProviderConfig = {
        ...entry.config,
        role: t.role,
        priorityWeight: t.priorityWeight,
        rpsLimit: t.rpsLimit,
        hardBudgetCutoffPct: t.hardBudgetCutoffPct,
        enabled: t.enabled,
        blockedMethods: [...t.blockedMethods],
      };
      router.setProvider({ config: nextCfg, rawUrl: entry.rawUrl, headers: entry.headers });
      if (!nextCfg.isPublicDiagnosticOnly && entry.rawUrl) {
        await repo.upsertProvider({
          config: nextCfg,
          encryptedSecretUrl: encryptRecordWithMasterKey(entry.rawUrl),
          encryptedHeaders:
            Object.keys(entry.headers).length > 0
              ? encryptRecordWithMasterKey(JSON.stringify(entry.headers))
              : null,
        });
      }
    }
  };

  // --- Mesh Snapshot & Router Config ---
  r.get('/snapshot', async (_req, res) => {
    const snap = await buildSnapshot();
    return res.json(snap);
  });

  r.get('/catalog', (_req, res) => {
    return res.json({
      providers: PROVIDER_CATALOG,
      tiers: COMMERCIAL_TIERS,
      creditPacks: CREDIT_TOPUP_PACKS,
      modules: ALL_API_MODULES,
    });
  });

  const buildActiveSourceView = () => {
    const entries = router.listProviderEntries();
    const activeUrls = new Set(entries.map((e) => e.rawUrl.replace(/\/$/, '')));
    const activeMeta = entries.map((e) => ({
      id: e.config.id,
      catalogId: e.config.catalogId,
      maskedUrl: e.config.maskedUrl,
      isPublicDiagnosticOnly: Boolean(e.config.isPublicDiagnosticOnly),
    }));
    return getAllSourceStatuses(activeUrls, activeMeta);
  };

  const syncRpcSlotFromMatrix = async (specId: string, rawUrl: string): Promise<RpcProviderConfig | null> => {
    const spec = DATA_SOURCE_REGISTRY.find((s) => s.id === specId);
    if (!spec || spec.category !== 'RPC_POOL' || spec.preWiredPublic) return null;
    const check = validateExternalHttpUrl(rawUrl);
    if (!check.ok) return null;
    const existing = router.getProviderEntry(spec.id);
    const cat = findCatalogEntry(spec.catalogId || inferCatalogId(spec.id, check.url));
    const preset = cat.tierPresets[0];
    const pCfg: RpcProviderConfig = existing
      ? {
          ...existing.config,
          maskedUrl: maskRpcUrl(check.url),
          hasSecret: true,
          enabled: true,
        }
      : {
          id: spec.id,
          label: spec.name,
          catalogId: cat.id,
          region: spec.id.includes('flux') ? 'eu' : 'global',
          role: (spec.slotIndex || 10) <= 2 ? 'PRIMARY_READ' : 'FAILOVER_BURST',
          billingModel: cat.billingModel,
          tierLabel: preset?.label || spec.envVar || 'Vault',
          monthlyPriceUsd: preset?.monthlyPriceUsd ?? 0,
          monthlyBudgetUnits: preset?.monthlyBudgetUnits ?? cat.defaultMonthlyBudget,
          usedUnitsMonth: 0,
          usedBytesMonth: 0,
          rpsLimit: preset?.rpsLimit ?? cat.defaultRpsLimit,
          estimatedCostPerMillionUnitsUsd:
            preset?.estimatedCostPerMillionUnitsUsd ?? cat.estimatedCostPerMillionUnitsUsd,
          bandwidthUsdPerGb: preset?.bandwidthUsdPerGb ?? 0,
          priorityWeight: Math.max(20, 100 - ((spec.slotIndex || 1) - 1) * 8),
          hardBudgetCutoffPct: 85,
          allowedMethods: [],
          blockedMethods: [],
          methodWeightOverrides: {},
          enabled: true,
          isPublicDiagnosticOnly: false,
          maskedUrl: maskRpcUrl(check.url),
          hasSecret: true,
          supportsWebSocket: cat.supportsWebSocket,
          supportsYellowstoneGrpc: cat.supportsYellowstoneGrpc,
          supportsArchive: cat.supportsArchive,
          supportsGetProgramAccounts: cat.supportsGetProgramAccounts,
          supportsStakedSend: cat.supportsStakedSend,
          customHeadersKeys: [],
          createdAtMs: Date.now(),
        };
    vault.setSecret({
      id: pCfg.id,
      label: pCfg.label,
      catalogId: pCfg.catalogId,
      url: check.url,
      headers: existing?.headers || {},
      region: pCfg.region,
      providerConfig: pCfg,
    });
    router.setProvider({ config: pCfg, rawUrl: check.url, headers: existing?.headers || {} });
    await repo.upsertProvider({
      config: pCfg,
      encryptedSecretUrl: encryptRecordWithMasterKey(check.url),
      encryptedHeaders:
        existing && Object.keys(existing.headers).length > 0
          ? encryptRecordWithMasterKey(JSON.stringify(existing.headers))
          : null,
    });
    return pCfg;
  };

  // --- Full 42-Source Formulation Matrix & Public Discovery Feeds ---
  r.get('/sources', (_req, res) => {
    return res.json({ data: buildActiveSourceView() });
  });

  r.post('/sources/:id/probe', async (req, res) => {
    const result = await probeDataSource(String(req.params.id));
    return res.json({ data: result });
  });

  r.post('/sources/:id/secret', async (req, res) => {
    const id = String(req.params.id);
    const value = String(req.body?.value || '').trim();
    const spec = DATA_SOURCE_REGISTRY.find((s) => s.id === id);
    if (spec && spec.category === 'RPC_POOL' && !spec.preWiredPublic) {
      const check = validateExternalHttpUrl(value);
      if (!check.ok) {
        return res.status(400).json({ error: 'INVALID_RPC_URL', message: check.error });
      }
    }
    const result = setRuntimeChannelSecret(id, value);
    if (!result.ok) {
      const status = result.error?.includes('locked strictly') ? 403 : 400;
      return res.status(status).json({ error: 'CHANNEL_SECRET_REJECTED', message: result.error });
    }
    let syncedRpcProvider: RpcProviderConfig | null = null;
    if (spec && spec.category === 'RPC_POOL' && !spec.preWiredPublic) {
      syncedRpcProvider = await syncRpcSlotFromMatrix(id, value);
      if (syncedRpcProvider) {
        void router.probeProvider(syncedRpcProvider.id).catch(() => {});
      }
    }
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'SOURCE_KEY',
      action: 'SET_CHANNEL_SECRET',
      target: id,
      reason: syncedRpcProvider
        ? 'Updated encrypted RPC slot credential and synced to live pool'
        : 'Updated encrypted channel credential',
      after: { configured: true, syncedToPool: Boolean(syncedRpcProvider) },
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({
      ok: true,
      syncedToPool: Boolean(syncedRpcProvider),
      sources: buildActiveSourceView(),
    });
  });

  r.delete('/sources/:id/secret', async (req, res) => {
    const id = String(req.params.id);
    deleteRuntimeChannelSecret(id);
    const spec = DATA_SOURCE_REGISTRY.find((s) => s.id === id);
    if (spec && spec.category === 'RPC_POOL' && !spec.preWiredPublic) {
      if (router.getProviderEntry(id)) {
        router.removeProvider(id);
        vault.deleteSecret(id);
        await repo.deleteProvider(id);
      }
    }
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'SOURCE_KEY',
      action: 'DELETE_CHANNEL_SECRET',
      target: id,
      reason: 'Cleared encrypted channel credential',
      after: { configured: false },
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ deleted: true, sources: buildActiveSourceView() });
  });

  r.get('/discovery/feeds', async (req, res) => {
    const refresh = String(req.query.refresh || 'false') === 'true';
    const feeds = await fetchPublicDiscoveryFeeds(refresh);
    return res.json({ data: feeds });
  });

  r.patch('/router-config', async (req, res) => {
    const body = req.body as Partial<RouterConfig>;
    const allowedPolicies = new Set([
      'SMART_BALANCED',
      'LOWEST_LATENCY',
      'CHEAPEST_PER_METHOD',
      'HEDGED_PARALLEL',
      'STRICT_PRIORITY',
    ]);
    const patch: Partial<RouterConfig> = {};
    if (body.policy && allowedPolicies.has(body.policy)) patch.policy = body.policy;
    if (typeof body.maxSlotDrift === 'number') patch.maxSlotDrift = Math.max(1, Math.min(100, body.maxSlotDrift));
    if (typeof body.hedgeDelayMs === 'number') patch.hedgeDelayMs = Math.max(40, Math.min(2000, body.hedgeDelayMs));
    if (typeof body.requestTimeoutMs === 'number') patch.requestTimeoutMs = Math.max(500, Math.min(15000, body.requestTimeoutMs));
    if (typeof body.maxRetries === 'number') patch.maxRetries = Math.max(0, Math.min(5, body.maxRetries));
    if (typeof body.slotPollIntervalMs === 'number') {
      patch.slotPollIntervalMs = Math.max(2000, Math.min(30000, body.slotPollIntervalMs));
    }
    if (typeof body.discoveryConcurrency === 'number') {
      patch.discoveryConcurrency = Math.max(2, Math.min(10, body.discoveryConcurrency));
      pump.setConcurrency(patch.discoveryConcurrency);
    }
    if (typeof body.pumpDiscoveryEnabled === 'boolean') {
      patch.pumpDiscoveryEnabled = body.pumpDiscoveryEnabled;
      pump.setEnabled(body.pumpDiscoveryEnabled);
    }

    const beforeCfg = router.getConfig();
    const updated = router.updateConfig(patch);
    await repo.saveRouterConfig(updated);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'ROUTER_CONFIG',
      action: 'UPDATE_ROUTER_CONFIG',
      target: 'router',
      reason: 'Updated live routing settings',
      before: beforeCfg as unknown as Record<string, unknown>,
      after: updated as unknown as Record<string, unknown>,
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ data: updated });
  });

  // --- Providers Pool CRUD & Live Probe ---
  r.get('/providers', async (_req, res) => {
    const entries = router.listProviderEntries().map((e) => e.config);
    const telemetry = router.getTelemetry();
    return res.json({ configs: entries, telemetry });
  });

  r.post('/providers', async (req, res) => {
    try {
      const b = req.body as Record<string, any>;
      const rawUrl = String(b.url || '').trim();
      const urlCheck = validateExternalHttpUrl(rawUrl);
      if (!urlCheck.ok) {
        return res.status(400).json({ error: 'INVALID_URL', message: urlCheck.error });
      }
      const catalogId = String(b.catalogId || inferCatalogId(String(b.label || ''), urlCheck.url));
      const cat = findCatalogEntry(catalogId);
      const id = String(b.id || `${catalogId}-${crypto.randomBytes(3).toString('hex')}`).replace(/[^a-zA-Z0-9_-]/g, '-');
      const preset =
        cat.tierPresets.find((t) => t.id === b.tierPresetId) || cat.tierPresets[0];

      const customHeaders: Record<string, string> = {};
      if (b.customHeaders && typeof b.customHeaders === 'object') {
        for (const [k, v] of Object.entries(b.customHeaders)) {
          if (k.trim() && typeof v === 'string' && v.trim()) {
            customHeaders[k.trim()] = v.trim();
          }
        }
      }

      const existingTelemetry = router.getTelemetry();
      const autoProfile = computeRecommendedRpcProfile({
        catalog: cat,
        tierPresetId: preset?.id,
        url: urlCheck.url,
        existingProviders: existingTelemetry,
        regionOverride: typeof b.region === 'string' && b.region.trim() ? b.region.trim() : undefined,
        roleOverride: b.role ? (b.role as ProviderRole) : undefined,
      });

      const providerCfg: RpcProviderConfig = {
        id,
        label: String(b.label || autoProfile.label).slice(0, 64),
        catalogId: cat.id,
        region: String(b.region || autoProfile.region).slice(0, 32),
        role: (b.role as ProviderRole) || autoProfile.role,
        billingModel: cat.billingModel,
        tierLabel: String(b.tierLabel || preset?.label || 'Custom'),
        monthlyPriceUsd: Number(b.monthlyPriceUsd ?? preset?.monthlyPriceUsd ?? 0),
        monthlyBudgetUnits: Number(b.monthlyBudgetUnits ?? autoProfile.monthlyBudgetUnits),
        usedUnitsMonth: Number(b.usedUnitsMonth ?? 0),
        usedBytesMonth: 0,
        rpsLimit: Number(b.rpsLimit ?? autoProfile.rpsLimit),
        estimatedCostPerMillionUnitsUsd: Number(
          b.estimatedCostPerMillionUnitsUsd ??
            preset?.estimatedCostPerMillionUnitsUsd ??
            cat.estimatedCostPerMillionUnitsUsd
        ),
        bandwidthUsdPerGb: Number(b.bandwidthUsdPerGb ?? preset?.bandwidthUsdPerGb ?? cat.bandwidthUsdPerGb ?? 0),
        priorityWeight: Number(b.priorityWeight ?? autoProfile.priorityWeight),
        hardBudgetCutoffPct: Math.min(
          100,
          Math.max(10, Number(b.hardBudgetCutoffPct ?? autoProfile.hardBudgetCutoffPct))
        ),
        allowedMethods: Array.isArray(b.allowedMethods) ? b.allowedMethods.map(String) : [],
        blockedMethods: Array.isArray(b.blockedMethods)
          ? b.blockedMethods.map(String)
          : autoProfile.blockedMethods,
        methodWeightOverrides:
          b.methodWeightOverrides && typeof b.methodWeightOverrides === 'object'
            ? b.methodWeightOverrides
            : {},
        enabled: b.enabled !== false,
        isPublicDiagnosticOnly: Boolean(b.isPublicDiagnosticOnly),
        maskedUrl: maskRpcUrl(urlCheck.url),
        hasSecret: true,
        supportsWebSocket: Boolean(b.supportsWebSocket ?? cat.supportsWebSocket),
        supportsYellowstoneGrpc: Boolean(b.supportsYellowstoneGrpc ?? cat.supportsYellowstoneGrpc),
        supportsArchive: Boolean(b.supportsArchive ?? cat.supportsArchive),
        supportsGetProgramAccounts: Boolean(b.supportsGetProgramAccounts ?? cat.supportsGetProgramAccounts),
        supportsStakedSend: Boolean(b.supportsStakedSend ?? cat.supportsStakedSend),
        customHeadersKeys: Object.keys(customHeaders),
        createdAtMs: Date.now(),
      };

      vault.setSecret({
        id,
        label: providerCfg.label,
        catalogId: cat.id,
        url: urlCheck.url,
        headers: customHeaders,
        region: providerCfg.region,
      });

      router.setProvider({ config: providerCfg, rawUrl: urlCheck.url, headers: customHeaders });
      const probe = await router.probeProvider(id);

      // Re-calibrate dynamically from live probe latency when autoTune isn't disabled
      if (probe.ok && b.autoTune !== false && b.rpsLimit === undefined && b.priorityWeight === undefined) {
        const calibrated = computeRecommendedRpcProfile({
          catalog: cat,
          tierPresetId: preset?.id,
          url: urlCheck.url,
          existingProviders: existingTelemetry,
          probe: { ok: true, latencyMs: probe.latencyMs, slot: probe.slot },
          roleOverride: providerCfg.role,
          regionOverride: providerCfg.region,
        });
        providerCfg.rpsLimit = calibrated.rpsLimit;
        providerCfg.priorityWeight = calibrated.priorityWeight;
        router.setProvider({ config: providerCfg, rawUrl: urlCheck.url, headers: customHeaders });
      }

      await repo.upsertProvider({
        config: providerCfg,
        encryptedSecretUrl: encryptRecordWithMasterKey(urlCheck.url),
        encryptedHeaders:
          Object.keys(customHeaders).length > 0
            ? encryptRecordWithMasterKey(JSON.stringify(customHeaders))
            : null,
      });

      auditEngine.record({
        actor: 'OPERATOR',
        category: 'RPC_POOL',
        action: 'ADD_PROVIDER',
        target: providerCfg.label,
        reason: `Added ${cat.shortName} (${providerCfg.region})`,
        after: {
          id: providerCfg.id,
          role: providerCfg.role,
          rpsLimit: providerCfg.rpsLimit,
          priorityWeight: providerCfg.priorityWeight,
          maskedUrl: providerCfg.maskedUrl,
        },
      });
      hub.broadcastSnapshot(await buildSnapshot());
      return res.status(201).json({ data: providerCfg, probe });
    } catch (err) {
      return res.status(500).json({ error: 'PROVIDER_SAVE_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.post('/providers/auto-tune', async (_req, res) => {
    const entries = router.listProviderEntries().filter((e) => e.config.enabled);
    const updated: Array<{ id: string; label: string; rpsLimit: number; priorityWeight: number; latencyMs: number | null }> = [];
    for (const entry of entries) {
      const probe = await router.probeProvider(entry.config.id);
      const cat = findCatalogEntry(entry.config.catalogId);
      const peerTelemetry = router.getTelemetry().filter((t) => t.id !== entry.config.id);
      if (entry.config.isPublicDiagnosticOnly) {
        // Keep public diagnostic backups safely capped below commercial nodes, calibrated by real latency
        const lat = probe.ok && typeof probe.latencyMs === 'number' ? probe.latencyMs : 9999;
        const nextRps = lat <= 150 ? 12 : lat <= 600 ? 8 : 5;
        const nextWeight = lat <= 150 ? 18 : lat <= 600 ? 12 : 6;
        const nextCfg: RpcProviderConfig = { ...entry.config, rpsLimit: nextRps, priorityWeight: nextWeight };
        router.setProvider({ config: nextCfg, rawUrl: entry.rawUrl, headers: entry.headers });
        updated.push({ id: nextCfg.id, label: nextCfg.label, rpsLimit: nextCfg.rpsLimit, priorityWeight: nextCfg.priorityWeight, latencyMs: probe.latencyMs ?? null });
      } else {
        const tuned = computeRecommendedRpcProfile({
          catalog: cat,
          url: entry.rawUrl,
          existingProviders: peerTelemetry,
          probe: { ok: probe.ok, latencyMs: probe.latencyMs, slot: probe.slot },
          roleOverride: entry.config.role,
          regionOverride: entry.config.region,
        });
        const nextCfg: RpcProviderConfig = {
          ...entry.config,
          rpsLimit: tuned.rpsLimit,
          priorityWeight: tuned.priorityWeight,
          hardBudgetCutoffPct: tuned.hardBudgetCutoffPct,
        };
        router.setProvider({ config: nextCfg, rawUrl: entry.rawUrl, headers: entry.headers });
        await repo.upsertProvider({
          config: nextCfg,
          encryptedSecretUrl: encryptRecordWithMasterKey(entry.rawUrl),
          encryptedHeaders:
            Object.keys(entry.headers).length > 0
              ? encryptRecordWithMasterKey(JSON.stringify(entry.headers))
              : null,
        });
        updated.push({ id: nextCfg.id, label: nextCfg.label, rpsLimit: nextCfg.rpsLimit, priorityWeight: nextCfg.priorityWeight, latencyMs: probe.latencyMs ?? null });
      }
    }
    auditEngine.record({
      actor: 'AUTO_TUNER',
      category: 'RPC_POOL',
      action: 'AUTO_TUNE_POOL',
      target: 'rpc-pool',
      reason: `Calibrated ${updated.length} enabled node(s) from live probes`,
      after: { tunedCount: updated.length, nodes: updated },
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ tunedCount: updated.length, updated });
  });

  r.patch('/providers/:id', async (req, res) => {
    const id = String(req.params.id);
    const existing = router.getProviderEntry(id);
    if (!existing) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Provider not found.' });
    }
    const b = req.body as Record<string, any>;
    const updatedCfg: RpcProviderConfig = {
      ...existing.config,
      ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      ...(typeof b.priorityWeight === 'number' ? { priorityWeight: b.priorityWeight } : {}),
      ...(typeof b.hardBudgetCutoffPct === 'number'
        ? { hardBudgetCutoffPct: Math.min(100, Math.max(10, b.hardBudgetCutoffPct)) }
        : {}),
      ...(typeof b.rpsLimit === 'number' ? { rpsLimit: Math.max(1, b.rpsLimit) } : {}),
      ...(typeof b.role === 'string' ? { role: b.role as ProviderRole } : {}),
    };
    let rawUrl = existing.rawUrl;
    if (typeof b.url === 'string' && b.url.trim()) {
      const check = validateExternalHttpUrl(b.url.trim());
      if (!check.ok) {
        return res.status(400).json({ error: 'INVALID_URL', message: check.error });
      }
      rawUrl = check.url;
      updatedCfg.maskedUrl = maskRpcUrl(rawUrl);
      vault.setSecret({ id, label: updatedCfg.label, catalogId: updatedCfg.catalogId, url: rawUrl, headers: existing.headers });
    }

    router.setProvider({ config: updatedCfg, rawUrl, headers: existing.headers });
    await repo.upsertProvider({
      config: updatedCfg,
      encryptedSecretUrl: encryptRecordWithMasterKey(rawUrl),
      encryptedHeaders:
        Object.keys(existing.headers).length > 0
          ? encryptRecordWithMasterKey(JSON.stringify(existing.headers))
          : null,
    });
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'RPC_POOL',
      action: 'UPDATE_PROVIDER',
      target: updatedCfg.label,
      reason: 'Modified provider routing parameters',
      before: {
        enabled: existing.config.enabled,
        role: existing.config.role,
        rpsLimit: existing.config.rpsLimit,
        priorityWeight: existing.config.priorityWeight,
      },
      after: {
        enabled: updatedCfg.enabled,
        role: updatedCfg.role,
        rpsLimit: updatedCfg.rpsLimit,
        priorityWeight: updatedCfg.priorityWeight,
      },
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ data: updatedCfg });
  });

  r.delete('/providers/:id', async (req, res) => {
    const id = String(req.params.id);
    const existing = router.getProviderEntry(id);
    router.removeProvider(id);
    vault.deleteSecret(id);
    await repo.deleteProvider(id);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'RPC_POOL',
      action: 'DELETE_PROVIDER',
      target: existing?.config.label || id,
      reason: 'Removed endpoint from pool',
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ deleted: true, id });
  });

  r.post('/providers/:id/probe', async (req, res) => {
    const result = await router.probeProvider(String(req.params.id));
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json(result);
  });

  r.post('/providers/:id/reset-breaker', async (req, res) => {
    const ok = router.resetBreaker(String(req.params.id));
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ ok });
  });

  r.post('/providers/probe-url', async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    const check = validateExternalHttpUrl(rawUrl);
    if (!check.ok) {
      return res.status(400).json({ error: 'INVALID_URL', message: check.error });
    }
    const headers: Record<string, string> = {};
    if (req.body?.customHeaders && typeof req.body.customHeaders === 'object') {
      for (const [k, v] of Object.entries(req.body.customHeaders)) {
        if (k.trim() && typeof v === 'string' && v.trim()) {
          headers[k.trim()] = v.trim();
        }
      }
    }
    const probe = await router.probeRawUrl(check.url, headers);
    return res.json(probe);
  });

  // --- Encrypted Vault (AES-256-GCM + scrypt) ---
  r.get('/vault/status', (_req, res) => {
    const channelSecrets = exportRuntimeChannelSecrets();
    const entries = router.listProviderEntries();
    const commercialCount = entries.filter((e) => !e.config.isPublicDiagnosticOnly).length;
    const publicFallbackCount = entries.length - commercialCount;
    const vaultIds = new Set(vault.getAllSecrets().map((s) => s.id));
    for (const chId of Object.keys(channelSecrets)) vaultIds.add(chId);
    return res.json({
      locked: vault.isLocked(),
      sealedCount: vaultIds.size,
      commercialNodeCount: commercialCount,
      publicFallbackCount,
      channelSecretCount: Object.keys(channelSecrets).length,
      recognizedConnectors: vault.getRecognizedConnectors(),
      masterKeyMode: config.vaultMasterKeyIsEphemeral ? 'EPHEMERAL_RUNTIME' : 'PERSISTENT_LOCAL_OR_ENV',
    });
  });

  r.post('/vault/export', async (req, res) => {
    try {
      const passphrase = String(req.body?.passphrase || '');
      const combinedById = new Map<string, VaultEntrySecret>();

      // 1. Live router providers (authoritative active pool + full Commercial Registry configs)
      for (const e of router.listProviderEntries()) {
        const normId = normalizeVaultEntryId(e.config.id);
        combinedById.set(normId, {
          id: normId,
          label: e.config.label,
          catalogId: e.config.catalogId,
          url: e.rawUrl,
          headers: Object.keys(e.headers || {}).length > 0 ? { ...e.headers } : undefined,
          tierLabel: e.config.tierLabel,
          region: e.config.region,
          providerConfig: { ...e.config, id: normId },
        });
      }

      // 2. Persisted repository providers (catches disabled or not-yet-mounted records)
      const storedProviders = await repo.listProviders();
      for (const sp of storedProviders) {
        const normId = normalizeVaultEntryId(sp.config.id);
        if (combinedById.has(normId)) continue;
        let rawUrl = sp.config.isPublicDiagnosticOnly ? config.defaultSolanaRpcUrl : '';
        if (!rawUrl && sp.encryptedSecretUrl) {
          try {
            rawUrl = decryptRecordWithMasterKey(sp.encryptedSecretUrl);
          } catch {
            rawUrl = '';
          }
        }
        if (!rawUrl) continue;
        let headers: Record<string, string> | undefined;
        if (sp.encryptedHeaders) {
          try {
            const parsed = JSON.parse(decryptRecordWithMasterKey(sp.encryptedHeaders));
            if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
              headers = parsed;
            }
          } catch {
            headers = undefined;
          }
        }
        combinedById.set(normId, {
          id: normId,
          label: sp.config.label,
          catalogId: sp.config.catalogId,
          url: rawUrl,
          headers,
          tierLabel: sp.config.tierLabel,
          region: sp.config.region,
          providerConfig: { ...sp.config, id: normId },
        });
      }

      // 3. All non-locked 42-Source Matrix channel keys (and ensure any RPC_POOL slot is also a first-class pool entry)
      const channelSecrets = exportRuntimeChannelSecrets();
      for (const [chId, chVal] of Object.entries(channelSecrets)) {
        const spec = DATA_SOURCE_REGISTRY.find((s) => s.id === chId);
        if (!spec || spec.category !== 'RPC_POOL' || spec.preWiredPublic) continue;
        const normId = normalizeVaultEntryId(chId);
        if (combinedById.has(normId)) continue;
        const check = validateExternalHttpUrl(chVal);
        if (!check.ok) continue;
        const cat = findCatalogEntry(spec.catalogId || inferCatalogId(chId, check.url));
        combinedById.set(normId, {
          id: normId,
          label: spec.name,
          catalogId: cat.id,
          url: check.url,
          region: chId.includes('flux') ? 'eu' : 'global',
        });
      }

      const liveEntries = Array.from(combinedById.values());
      const registryConfigs = liveEntries
        .map((e) => e.providerConfig)
        .filter((cfg): cfg is Partial<RpcProviderConfig> => Boolean(cfg));
      const paymentLinks = loadStripePaymentLinks();
      const solanaWalletAddress = loadSolanaReceivingWallet();

      const backup = vault.exportBackup(
        passphrase,
        {
          routerConfig: router.getConfig(),
          channelSecrets,
          registryConfigs,
          paymentLinks,
          solanaWalletAddress,
        },
        liveEntries
      );

      // Self-verify ciphertext before returning so the user never receives a broken or truncated export
      const verified = unsealVaultBackupFull(backup, passphrase);
      if (
        verified.entries.length !== backup.sealedCount ||
        Object.keys(verified.channelSecrets || {}).length !== (backup.channelSecretCount || 0)
      ) {
        throw new Error('Export self-verification failed: sealed payload counts did not match.');
      }

      auditEngine.record({
        actor: 'OPERATOR',
        category: 'VAULT',
        action: 'EXPORT_VAULT',
        target: 'vault',
        reason: `Sealed & verified ${backup.commercialNodeCount ?? 0} commercial RPC(s), ${backup.publicFallbackCount ?? 0} public fallback(s), ${backup.channelSecretCount ?? 0} channel key(s), router config${backup.includesPaymentLinks ? ', and payment links' : ''}`,
        after: {
          sealedCount: backup.sealedCount,
          commercialNodeCount: backup.commercialNodeCount ?? 0,
          registryCount: backup.registryCount ?? 0,
          channelSecretCount: backup.channelSecretCount ?? 0,
          includesPaymentLinks: Boolean(backup.includesPaymentLinks),
        },
      });
      return res.json(backup);
    } catch (err) {
      return res.status(400).json({ error: 'EXPORT_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.post('/vault/import', async (req, res) => {
    try {
      const payload = req.body?.backup as VaultBackupPayload;
      const passphrase = String(req.body?.passphrase || '');
      const autoMap = req.body?.autoMap !== false;
      const bundle = vault.importFullBackup(payload, passphrase);
      const {
        entries,
        routerConfig: savedRouterCfg,
        channelSecrets,
        registryConfigs,
        paymentLinks,
        solanaWalletAddress,
      } = bundle;

      if (savedRouterCfg) {
        const applied = router.updateConfig(savedRouterCfg);
        pump.setConcurrency(applied.discoveryConcurrency);
        pump.setEnabled(applied.pumpDiscoveryEnabled);
        await repo.saveRouterConfig(applied);
      }

      let paymentLinksRestored = false;
      if (paymentLinks && Object.values(paymentLinks).some((v) => typeof v === 'string' && v.trim())) {
        const savedLinks = saveStripePaymentLinks(paymentLinks);
        paymentLinksRestored = savedLinks.ok;
      }
      if (solanaWalletAddress && solanaWalletAddress.trim()) {
        const savedWallet = saveSolanaReceivingWallet(solanaWalletAddress);
        if (savedWallet.ok) paymentLinksRestored = true;
      }

      const restoredChannelIds: string[] = [];
      if (channelSecrets) {
        for (const [id, secretVal] of Object.entries(channelSecrets)) {
          if (typeof secretVal === 'string' && secretVal.trim()) {
            const setRes = setRuntimeChannelSecret(id, secretVal);
            if (setRes.ok) restoredChannelIds.push(id);
          }
        }
      }

      const regById = new Map(
        (registryConfigs || [])
          .filter((c) => c?.id)
          .map((c) => [normalizeVaultEntryId(c.id!), c])
      );
      const mappedIds: string[] = [];
      const mappedLabels: string[] = [];
      let commercialRestoredCount = 0;

      if (autoMap) {
        for (const entry of entries) {
          const check = validateExternalHttpUrl(entry.url);
          if (!check.ok) continue;
          const normId = normalizeVaultEntryId(entry.providerConfig?.id || entry.id);
          const savedCfg = entry.providerConfig || regById.get(normId) || {};
          const catId = savedCfg.catalogId || entry.catalogId || inferCatalogId(normId, check.url);
          const cat = findCatalogEntry(catId);
          const preset = cat.tierPresets[0];
          const pCfg: RpcProviderConfig = {
            id: normId,
            label: savedCfg.label || entry.label || `${cat.shortName} (${normId})`,
            catalogId: cat.id,
            region: savedCfg.region || entry.region || 'us-east',
            role: (savedCfg.role as ProviderRole) || 'PRIMARY_READ',
            billingModel: savedCfg.billingModel || cat.billingModel,
            tierLabel: savedCfg.tierLabel || entry.tierLabel || preset?.label || 'Imported Vault',
            monthlyPriceUsd: Number(savedCfg.monthlyPriceUsd ?? preset?.monthlyPriceUsd ?? 0),
            monthlyBudgetUnits: Number(savedCfg.monthlyBudgetUnits ?? preset?.monthlyBudgetUnits ?? cat.defaultMonthlyBudget),
            usedUnitsMonth: Number(savedCfg.usedUnitsMonth ?? 0),
            usedBytesMonth: Number(savedCfg.usedBytesMonth ?? 0),
            rpsLimit: Number(savedCfg.rpsLimit ?? preset?.rpsLimit ?? cat.defaultRpsLimit),
            estimatedCostPerMillionUnitsUsd: Number(
              savedCfg.estimatedCostPerMillionUnitsUsd ??
                preset?.estimatedCostPerMillionUnitsUsd ??
                cat.estimatedCostPerMillionUnitsUsd
            ),
            bandwidthUsdPerGb: Number(savedCfg.bandwidthUsdPerGb ?? preset?.bandwidthUsdPerGb ?? 0),
            priorityWeight: Number(savedCfg.priorityWeight ?? 70),
            hardBudgetCutoffPct: Number(savedCfg.hardBudgetCutoffPct ?? 85),
            allowedMethods: Array.isArray(savedCfg.allowedMethods) ? savedCfg.allowedMethods.map(String) : [],
            blockedMethods: Array.isArray(savedCfg.blockedMethods) ? savedCfg.blockedMethods.map(String) : [],
            methodWeightOverrides:
              savedCfg.methodWeightOverrides && typeof savedCfg.methodWeightOverrides === 'object'
                ? savedCfg.methodWeightOverrides
                : {},
            enabled: savedCfg.enabled !== false,
            isPublicDiagnosticOnly: Boolean(savedCfg.isPublicDiagnosticOnly),
            maskedUrl: maskRpcUrl(check.url),
            hasSecret: true,
            supportsWebSocket: Boolean(savedCfg.supportsWebSocket ?? cat.supportsWebSocket),
            supportsYellowstoneGrpc: Boolean(savedCfg.supportsYellowstoneGrpc ?? cat.supportsYellowstoneGrpc),
            supportsArchive: Boolean(savedCfg.supportsArchive ?? cat.supportsArchive),
            supportsGetProgramAccounts: Boolean(savedCfg.supportsGetProgramAccounts ?? cat.supportsGetProgramAccounts),
            supportsStakedSend: Boolean(savedCfg.supportsStakedSend ?? cat.supportsStakedSend),
            customHeadersKeys: Object.keys(entry.headers || {}),
            createdAtMs: Number(savedCfg.createdAtMs || Date.now()),
          };
          vault.setSecret({
            id: pCfg.id,
            label: pCfg.label,
            catalogId: pCfg.catalogId,
            url: check.url,
            headers: entry.headers || {},
            tierLabel: pCfg.tierLabel,
            region: pCfg.region,
            providerConfig: pCfg,
          });
          router.setProvider({
            config: pCfg,
            rawUrl: check.url,
            headers: entry.headers || {},
          });
          await repo.upsertProvider({
            config: pCfg,
            encryptedSecretUrl: encryptRecordWithMasterKey(check.url),
            encryptedHeaders:
              entry.headers && Object.keys(entry.headers).length > 0
                ? encryptRecordWithMasterKey(JSON.stringify(entry.headers))
                : null,
          });
          // Keep matching 42-Source Matrix RPC slot synchronized if ID matches a registry slot
          const matchingRpcSpec = DATA_SOURCE_REGISTRY.find(
            (s) => s.id === pCfg.id && s.category === 'RPC_POOL' && !s.preWiredPublic
          );
          if (matchingRpcSpec) {
            setRuntimeChannelSecret(pCfg.id, check.url);
            if (!restoredChannelIds.includes(pCfg.id)) restoredChannelIds.push(pCfg.id);
          }
          mappedIds.push(pCfg.id);
          mappedLabels.push(pCfg.label);
          if (!pCfg.isPublicDiagnosticOnly) commercialRestoredCount++;
        }

        // Also map any RPC_POOL channelSecrets from older backups that weren't in entries
        if (channelSecrets) {
          for (const [chId, chVal] of Object.entries(channelSecrets)) {
            if (mappedIds.includes(normalizeVaultEntryId(chId))) continue;
            const synced = await syncRpcSlotFromMatrix(chId, chVal);
            if (synced) {
              mappedIds.push(synced.id);
              mappedLabels.push(synced.label);
              commercialRestoredCount++;
            }
          }
        }
      }

      // Probe restored nodes asynchronously so live slot/health updates immediately without blocking response
      if (mappedIds.length > 0) {
        void Promise.allSettled(mappedIds.map((id) => router.probeProvider(id))).then(async () => {
          hub.broadcastSnapshot(await buildSnapshot());
        });
      }

      auditEngine.record({
        actor: 'OPERATOR',
        category: 'VAULT',
        action: 'IMPORT_VAULT',
        target: 'vault',
        reason: `Imported ${mappedIds.length} RPC node(s) (${commercialRestoredCount} commercial), ${restoredChannelIds.length} channel key(s)${savedRouterCfg ? ' + router config' : ''}${paymentLinksRestored ? ' + payment links' : ''}`,
        after: {
          importedCount: mappedIds.length,
          commercialRestoredCount,
          mappedProviders: mappedIds,
          restoredChannelCount: restoredChannelIds.length,
          routerRestored: Boolean(savedRouterCfg),
          paymentLinksRestored,
        },
      });
      hub.broadcastSnapshot(await buildSnapshot());
      return res.json({
        unlocked: true,
        importedCount: mappedIds.length,
        commercialRestoredCount,
        mappedProviders: mappedIds,
        mappedLabels,
        restoredChannelCount: restoredChannelIds.length,
        restoredChannelIds,
        routerRestored: Boolean(savedRouterCfg),
        paymentLinksRestored,
        connectorIds: vault.getRecognizedConnectors(),
      });
    } catch (err) {
      return res.status(400).json({ error: 'UNLOCK_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.post('/vault/lock', async (_req, res) => {
    vault.lockAndWipe();
    clearRuntimeChannelSecretsInMemory();
    // Remove secret-backed non-diagnostic providers from live RAM router
    for (const entry of router.listProviderEntries()) {
      if (!entry.config.isPublicDiagnosticOnly) {
        router.removeProvider(entry.config.id);
      }
    }
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'VAULT',
      action: 'LOCK_AND_WIPE_VAULT',
      target: 'vault',
      reason: 'Cleared decrypted secrets from live RAM',
    });
    hub.broadcastSnapshot(await buildSnapshot());
    return res.json({ locked: true });
  });

  // --- Derivative Indexer & Token Intelligence ---
  r.get('/assets', async (req, res) => {
    const minScore = req.query.minScore !== undefined ? Number(req.query.minScore) : undefined;
    const mintRevokedOnly = String(req.query.mintRevoked || 'false') === 'true';
    const assets = await repo.listAssetIntelligence({ minScore, mintRevokedOnly, limit: 200 });
    return res.json({ data: assets });
  });

  r.get('/deployers', async (_req, res) => {
    const deployers = await repo.listDeployerReputations(100);
    return res.json({ data: deployers });
  });

  r.post('/assets/audit', async (req, res) => {
    const mint = String(req.body?.mint || '').trim();
    if (!isValidSolanaAddress(mint)) {
      return res.status(400).json({ error: 'INVALID_MINT', message: 'Enter a valid Solana base58 SPL mint address.' });
    }
    try {
      const asset = await analyzeSolanaMint(mint, router, repo, {
        symbol: typeof req.body?.symbol === 'string' && req.body.symbol.trim() ? req.body.symbol.trim() : undefined,
        name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined,
        virtualSolReserves:
          typeof req.body?.virtualSolReserves === 'number' && req.body.virtualSolReserves > 0
            ? req.body.virtualSolReserves
            : undefined,
        virtualTokenReserves:
          typeof req.body?.virtualTokenReserves === 'number' && req.body.virtualTokenReserves > 0
            ? req.body.virtualTokenReserves
            : undefined,
        bypassCache: true,
        source: 'INDEXER',
      });
      hub.broadcastAsset(asset);
      void webhooks.dispatchAssetEvent('ASSET_SCORED', asset);
      return res.json({ data: asset });
    } catch (err) {
      return res.status(502).json({ error: 'AUDIT_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.post('/assets/reconcile', async (_req, res) => {
    const result = await reconciler.reconcileStaleAssets(15, 0);
    auditEngine.record({
      actor: 'RECONCILER',
      category: 'INDEXER',
      action: 'RECONCILE_ASSETS',
      target: 'asset-intelligence',
      reason: 'Refreshed stale finalized mint snapshots',
      after: result as unknown as Record<string, unknown>,
    });
    return res.json(result);
  });

  r.get('/export/cold', async (req, res) => {
    const format = String(req.query.format || 'ndjson').toLowerCase();
    const [events, assets] = await Promise.all([
      repo.listCanonicalEvents(5000),
      repo.listAssetIntelligence({ limit: 5000 }),
    ]);
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="solmesh-assets-archive.csv"');
      return res.send(exportAssetsAsCsv(assets));
    }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="solmesh-canonical-archive.ndjson"');
    return res.send(exportAsNdjson(events, assets));
  });

  // --- Tenants, API Keys, BYOK & Billing ---
  r.get('/tenants', async (_req, res) => {
    const [tenants, keys, ledger, usageLogs] = await Promise.all([
      repo.listTenants(),
      repo.listApiKeys(),
      repo.listCreditLedger(undefined, 100),
      repo.listUsageLogs(100),
    ]);
    return res.json({
      tenants: tenants.map((t) => ({
        id: t.id,
        name: t.name,
        tier: t.tier,
        credits_remaining: t.credits_remaining,
        credits_used_month: t.credits_used_month,
        monthly_price_usd: t.monthly_price_usd,
        byok_slots: (t.byok_encrypted_slots || []).map(({ encryptedUrl: _, ...safe }) => safe),
        created_at_ms: t.created_at_ms,
      })),
      apiKeys: keys.map(({ key_hash_sha256: _, ...safe }) => safe),
      creditLedger: ledger,
      usageLogs,
    });
  });

  r.post('/tenants', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      return res.status(400).json({ error: 'INVALID_NAME', message: 'Tenant name is required.' });
    }
    const tier = getTierSpec(String(req.body?.tier || 'FOUNDING_BETA'));
    const tenant: StoredTenantRecord = {
      id: `ten_${crypto.randomUUID().slice(0, 8)}`,
      name: name.slice(0, 64),
      tier: tier.id,
      credits_remaining: tier.monthlyCredits,
      credits_used_month: 0,
      monthly_price_usd: tier.monthlyPriceUsd,
      byok_encrypted_slots: [],
      created_at_ms: Date.now(),
    };
    await repo.upsertTenant(tenant);
    await repo.adjustTenantCredits(tenant.id, 0, `Initial ${tier.id} plan grant`, `plan_${tier.id}`);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'TENANT',
      action: 'CREATE_TENANT',
      target: tenant.name,
      reason: `Onboarded on ${tier.id} ($${tier.monthlyPriceUsd}/mo)`,
      after: { id: tenant.id, tier: tenant.tier, monthlyPriceUsd: tenant.monthly_price_usd },
    });
    return res.status(201).json({
      data: {
        ...tenant,
        byok_slots: [],
      },
    });
  });

  r.delete('/tenants/:id', async (req, res) => {
    const tenantId = String(req.params.id);
    const tenant = await repo.getTenant(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Tenant not found.' });
    }
    const deleted = await repo.deleteTenant(tenantId);
    auth.invalidateCache();
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'TENANT',
      action: 'DELETE_TENANT',
      target: tenant.name,
      reason: 'Removed tenant and cascaded API keys/webhooks',
      before: { id: tenantId, tier: tenant.tier },
    });
    return res.json({ deleted, id: tenantId, name: tenant.name });
  });

  r.post('/tenants/:id/topup', async (req, res) => {
    const tenantId = String(req.params.id);
    const tenant = await repo.getTenant(tenantId);
    if (!tenant) return res.status(404).json({ error: 'NOT_FOUND', message: 'Tenant not found.' });
    const packId = String(req.body?.packId || '');
    const pack = CREDIT_TOPUP_PACKS.find((p) => p.id === packId);
    const credits = pack ? pack.credits : Math.max(100, Number(req.body?.credits || 15_000));
    const paymentRef = String(req.body?.paymentRef || `grant_${Date.now()}`);
    const reason = pack
      ? `Top-up ${pack.label} ($${pack.priceUsd})`
      : `Manual credit grant (${credits.toLocaleString()} cr)`;
    const remaining = await repo.adjustTenantCredits(tenantId, credits, reason, paymentRef);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'TENANT',
      action: 'TOPUP_CREDITS',
      target: tenant.name,
      reason,
      after: { added: credits, creditsRemaining: remaining },
    });
    return res.json({
      credits_remaining: remaining,
      added: credits,
      payment_ref: paymentRef,
      usdc_treasury: resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address || null,
      stripe_enabled: Boolean(config.stripeSecretKey),
    });
  });

  r.post('/tenants/:id/byok-slots', async (req, res) => {
    const tenantId = String(req.params.id);
    const tenant = await repo.getTenant(tenantId);
    if (!tenant) return res.status(404).json({ error: 'NOT_FOUND', message: 'Tenant not found.' });
    const rawUrl = String(req.body?.url || '').trim();
    const check = validateExternalHttpUrl(rawUrl);
    if (!check.ok) {
      return res.status(400).json({ error: 'INVALID_URL', message: check.error });
    }
    const slot = {
      id: `bs_${crypto.randomUUID().slice(0, 8)}`,
      label: String(req.body?.label || 'Tenant BYOK RPC').slice(0, 48),
      region: String(req.body?.region || 'us-east').slice(0, 24),
      priorityWeight: Number(req.body?.priorityWeight || 100),
      maskedUrl: maskRpcUrl(check.url),
      encryptedUrl: encryptRecordWithMasterKey(check.url),
      enabled: true,
      createdAtMs: Date.now(),
    };
    tenant.byok_encrypted_slots = [...(tenant.byok_encrypted_slots || []), slot];
    await repo.upsertTenant(tenant);
    const { encryptedUrl: _, ...safe } = slot;
    return res.status(201).json({ data: safe });
  });

  r.delete('/tenants/:id/byok-slots/:slotId', async (req, res) => {
    const tenant = await repo.getTenant(String(req.params.id));
    if (!tenant) return res.status(404).json({ error: 'NOT_FOUND', message: 'Tenant not found.' });
    tenant.byok_encrypted_slots = (tenant.byok_encrypted_slots || []).filter(
      (s) => s.id !== req.params.slotId
    );
    await repo.upsertTenant(tenant);
    return res.json({ deleted: true });
  });

  r.post('/api-keys', async (req, res) => {
    const tenantId = String(req.body?.tenantId || '');
    const tenant = await repo.getTenant(tenantId);
    if (!tenant) return res.status(404).json({ error: 'NOT_FOUND', message: 'Tenant not found.' });
    const tier = getTierSpec(tenant.tier);
    const { rawKey, prefix, hash } = generateApiKey();
    const allowedModules =
      Array.isArray(req.body?.allowedModules) && req.body.allowedModules.length > 0
        ? req.body.allowedModules.map(String)
        : [...tier.allowedModules];
    const allowedChains =
      Array.isArray(req.body?.allowedChains) && req.body.allowedChains.length > 0
        ? req.body.allowedChains.map(String)
        : ['solana'];
    const rpsLimit = Math.max(1, Number(req.body?.rpsLimit || tier.rpsLimit));

    const record = {
      key_id: `key_${crypto.randomUUID().slice(0, 10)}`,
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      key_prefix: prefix,
      key_hash_sha256: hash,
      allowed_chains: allowedChains,
      allowed_modules: allowedModules,
      rps_limit: rpsLimit,
      is_active: true,
      created_at_ms: Date.now(),
      last_used_ms: null,
    };
    await repo.upsertApiKey(record);
    auth.invalidateCache();
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'API_KEY',
      action: 'MINT_API_KEY',
      target: `${tenant.name} (${prefix})`,
      reason: `Issued scoped key (${allowedModules.join(', ')})`,
      after: { keyId: record.key_id, prefix, rpsLimit },
    });
    const { key_hash_sha256: _, ...safe } = record;
    return res.status(201).json({
      data: safe,
      api_key_once: rawKey,
    });
  });

  r.post('/api-keys/:keyId/revoke', async (req, res) => {
    const keyId = String(req.params.keyId);
    const ok = await repo.revokeApiKey(keyId);
    auth.invalidateCache();
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'API_KEY',
      action: 'REVOKE_API_KEY',
      target: keyId,
      reason: 'Revoked customer API key',
    });
    return res.json({ ok });
  });

  // --- Operator Trial & Test Developer Key Issuer ---
  r.get('/trial-keys', async (_req, res) => {
    const [tenants, keys, ledger] = await Promise.all([
      repo.listTenants(),
      repo.listApiKeys(),
      repo.listCreditLedger(undefined, 250),
    ]);

    const trialTenants = tenants.filter(
      (t) =>
        t.id.startsWith('ten_trial_') ||
        t.id.startsWith('ten_sb_') ||
        t.monthly_price_usd === 0
    );
    const tenantMap = new Map(trialTenants.map((t) => [t.id, t]));
    const ledgerByTenant = new Map<string, string>();
    for (const entry of ledger) {
      if (!ledgerByTenant.has(entry.tenant_id)) {
        ledgerByTenant.set(entry.tenant_id, entry.reason);
      }
    }

    const trialKeys = keys
      .filter((k) => tenantMap.has(k.tenant_id))
      .map((k) => {
        const tenant = tenantMap.get(k.tenant_id)!;
        const { key_hash_sha256: _, ...safeKey } = k;
        return {
          ...safeKey,
          tier: tenant.tier,
          credits_remaining: tenant.credits_remaining,
          credits_used_month: tenant.credits_used_month,
          source: tenant.id.startsWith('ten_trial_')
            ? 'OPERATOR_TRIAL'
            : tenant.id.startsWith('ten_sb_')
            ? 'SELF_SERVE_SANDBOX'
            : 'FREE_TIER',
          note: ledgerByTenant.get(tenant.id) || '',
        };
      })
      .sort((a, b) => b.created_at_ms - a.created_at_ms);

    return res.json({
      trialKeys,
      allowedModules: ALL_API_MODULES,
      baseUrl: config.publicBaseUrl || '',
    });
  });

  r.post('/trial-keys', async (req, res) => {
    const developerName = String(req.body?.developerName || '').trim().slice(0, 64);
    if (!developerName) {
      return res.status(400).json({
        error: 'INVALID_DEVELOPER_NAME',
        message: 'Developer or project name is required to issue a trial key.',
      });
    }

    const rawCredits = Number(req.body?.credits ?? 2500);
    const credits = Number.isFinite(rawCredits)
      ? Math.max(50, Math.min(500_000, Math.round(rawCredits)))
      : 2500;

    const rawRps = Number(req.body?.rpsLimit ?? 5);
    const rpsLimit = Number.isFinite(rawRps)
      ? Math.max(1, Math.min(100, Math.round(rawRps)))
      : 5;

    const requestedModules: string[] = Array.isArray(req.body?.allowedModules)
      ? req.body.allowedModules.map(String)
      : ['sol:core', 'sol:deployer'];
    const allowedModuleSet = new Set<string>(ALL_API_MODULES);
    const allowedModules = requestedModules.filter((m) => allowedModuleSet.has(m));
    const finalModules = allowedModules.length > 0 ? allowedModules : ['sol:core'];

    const contact = String(req.body?.contact || '').trim().slice(0, 80);
    const note = String(req.body?.note || '').trim().slice(0, 120);
    const expiresDaysRaw = Number(req.body?.expiresDays ?? 7);
    const expiresDays = Number.isFinite(expiresDaysRaw)
      ? Math.max(1, Math.min(90, Math.round(expiresDaysRaw)))
      : 7;

    const tenantId = `ten_trial_${crypto.randomUUID().slice(0, 8)}`;
    const tenantName = contact ? `${developerName} (${contact})`.slice(0, 64) : developerName;
    const tenant: StoredTenantRecord = {
      id: tenantId,
      name: tenantName,
      tier: 'STARTER',
      credits_remaining: credits,
      credits_used_month: 0,
      monthly_price_usd: 0,
      byok_encrypted_slots: [],
      created_at_ms: Date.now(),
    };
    await repo.upsertTenant(tenant);

    const ledgerReason = [
      `Operator Trial Grant (${credits.toLocaleString()} cr · ${rpsLimit} RPS · ${expiresDays}d eval)`,
      note ? `— ${note}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    await repo.adjustTenantCredits(tenant.id, 0, ledgerReason, `trial_${tenant.id}`);

    const { rawKey, prefix, hash } = generateApiKey();
    const record = {
      key_id: `key_${crypto.randomUUID().slice(0, 10)}`,
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      key_prefix: prefix,
      key_hash_sha256: hash,
      allowed_chains: ['solana'],
      allowed_modules: finalModules,
      rps_limit: rpsLimit,
      is_active: true,
      created_at_ms: Date.now(),
      last_used_ms: null,
    };
    await repo.upsertApiKey(record);
    auth.invalidateCache();

    auditEngine.record({
      actor: 'OPERATOR',
      category: 'API_KEY',
      action: 'ISSUE_TRIAL_KEY',
      target: `${tenant.name} (${prefix})`,
      reason: ledgerReason,
      after: {
        tenantId: tenant.id,
        keyId: record.key_id,
        prefix,
        credits,
        rpsLimit,
        allowedModules: finalModules,
        expiresDays,
      },
    });

    const { key_hash_sha256: _, ...safeKey } = record;
    return res.status(201).json({
      api_key_once: rawKey,
      trialKey: {
        ...safeKey,
        tier: tenant.tier,
        credits_remaining: credits,
        credits_used_month: 0,
        source: 'OPERATOR_TRIAL',
        note: ledgerReason,
        expires_days: expiresDays,
      },
    });
  });

  r.get('/economics', async (_req, res) => {
    const [tenants, keys, ledger, counts] = await Promise.all([
      repo.listTenants(),
      repo.listApiKeys(),
      repo.listCreditLedger(undefined, 500),
      repo.getCounts(),
    ]);
    const creditPackSalesUsd = ledger.reduce((sum, l) => {
      const m = l.reason.match(/\(\$(\d+(?:\.\d+)?)\)/);
      return m ? sum + Number(m[1]) : sum;
    }, 0);
    const summary = buildEconomicsSummary({
      router,
      tenants,
      activeApiKeys: keys.filter((k) => k.is_active).length,
      creditPackSalesUsd,
      eventsCount: counts.events,
      assetsCount: counts.assets,
    });
    return res.json(summary);
  });

  // --- Billing Checkout Helper (Stripe if configured, else USDC invoice builder) ---
  r.post('/billing/checkout-preview', async (req, res) => {
    const tenantId = String(req.body?.tenantId || '');
    const packId = String(req.body?.packId || 'pack-10');
    const pack = CREDIT_TOPUP_PACKS.find((p) => p.id === packId) || CREDIT_TOPUP_PACKS[0];
    const memo = `SOLMESH-${tenantId.slice(-6).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const treasury = resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey);
    return res.json({
      mode: config.stripeSecretKey ? 'STRIPE_READY' : 'USDC_AND_MANUAL',
      pack,
      memo,
      stripe_configured: Boolean(config.stripeSecretKey),
      usdc_treasury_pubkey: treasury.address || 'Add your Solana receiving wallet under Gateway & P&L',
    });
  });

  // Safe read-only Stripe payment rails status, fee schedule, and fulfilled ledger summary (zero secrets exposed)
  r.get('/billing/stripe-summary', async (_req, res) => {
    const [tenants, ledger] = await Promise.all([
      repo.listTenants(),
      repo.listCreditLedger(undefined, 500),
    ]);
    const treasury = resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey);
    const summary = summarizeStripeBilling({
      stripeSecretConfigured: Boolean(config.stripeSecretKey),
      stripeWebhookConfigured: Boolean(config.stripeWebhookSecret),
      publicBaseUrl: config.publicBaseUrl,
      usdcTreasuryPubkey: treasury.address,
      savedSolanaWallet: treasury.savedWallet,
      usdcTreasurySource: treasury.source,
      paymentLinks: loadStripePaymentLinks(),
      ledger,
      tenants,
    });
    return res.json(summary);
  });

  // Save public Stripe Payment Link URLs (https://buy.stripe.com/... only; rejects secret keys)
  r.put('/billing/payment-links', (req, res) => {
    const saved = saveStripePaymentLinks({
      starter_10: req.body?.starter_10,
      founding_29: req.body?.founding_29,
      growth_50: req.body?.growth_50,
    });
    if (!saved.ok) {
      return res.status(400).json({ error: 'INVALID_PAYMENT_LINK', message: saved.error });
    }
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'TENANT',
      action: 'UPDATE_STRIPE_PAYMENT_LINKS',
      target: 'billing/payment-links',
      reason: 'Updated public Stripe Payment Link URLs',
      after: {
        configured: Object.entries(saved.data)
          .filter(([, url]) => Boolean(url))
          .map(([k]) => k),
      },
    });
    return res.json({ ok: true, paymentLinks: saved.data });
  });

  // Save public Solana receiving wallet address (Base58 pubkey only; strictly rejects private keys / seed phrases)
  r.put('/billing/solana-wallet', (req, res) => {
    const saved = saveSolanaReceivingWallet(req.body?.walletAddress);
    if (!saved.ok) {
      return res.status(400).json({ error: 'INVALID_SOLANA_WALLET', message: saved.error });
    }
    const resolved = resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'TENANT',
      action: 'UPDATE_SOLANA_RECEIVING_WALLET',
      target: 'billing/solana-wallet',
      reason: saved.walletAddress
        ? 'Updated Solana receiving wallet for direct 0% fee payments'
        : 'Cleared saved Solana receiving wallet',
      after: {
        activeSource: resolved.source,
        walletTail: saved.walletAddress ? `••••${saved.walletAddress.slice(-6)}` : 'cleared',
      },
    });
    return res.json({
      ok: true,
      solanaWalletAddress: saved.walletAddress,
      usdcTreasuryPubkey: resolved.address || null,
      usdcTreasurySource: resolved.source,
    });
  });

  // --- Webhooks Admin ---
  r.get('/webhooks', async (_req, res) => {
    const [subs, deliveries] = await Promise.all([
      repo.listWebhookSubscriptions(),
      repo.listWebhookDeliveries(100),
    ]);
    return res.json({
      subscriptions: subs.map(({ signing_secret_encrypted: _, ...safe }) => safe),
      deliveries,
    });
  });

  r.post('/webhooks', async (req, res) => {
    const tenantId = String(req.body?.tenant_id || '');
    const tenant = await repo.getTenant(tenantId);
    if (!tenant) {
      return res.status(400).json({ error: 'TENANT_REQUIRED', message: 'Select a valid tenant.' });
    }
    const targetUrl = String(req.body?.target_url || '').trim();
    const check = validateExternalHttpUrl(targetUrl);
    if (!check.ok) {
      return res.status(400).json({ error: 'INVALID_URL', message: check.error });
    }
    const { rawSecret, prefix } = generateSigningSecret();
    const sub = {
      id: `wh_${crypto.randomUUID().slice(0, 10)}`,
      tenant_id: tenant.id,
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
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'WEBHOOK',
      action: 'CREATE_WEBHOOK',
      target: tenant.name,
      reason: `Subscribed webhook (min score ${sub.min_composite_score})`,
      after: { id: sub.id, targetUrl: sub.target_url },
    });
    const { signing_secret_encrypted: _, ...safe } = sub;
    return res.status(201).json({ data: safe, signing_secret_once: rawSecret });
  });

  r.delete('/webhooks/:id', async (req, res) => {
    const id = String(req.params.id);
    const ok = await repo.deleteWebhookSubscription(id);
    auditEngine.record({
      actor: 'OPERATOR',
      category: 'WEBHOOK',
      action: 'DELETE_WEBHOOK',
      target: id,
      reason: 'Removed webhook subscription',
    });
    return res.json({ deleted: ok });
  });

  r.post('/webhooks/:id/test', async (req, res) => {
    const sub = await repo.getWebhookSubscription(String(req.params.id));
    if (!sub) return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscription not found.' });
    const latest = (await repo.listAssetIntelligence({ limit: 1 }))[0];
    const payload = latest || {
      chain_id: 'solana',
      asset_id: 'So11111111111111111111111111111111111111112',
      symbol: 'WSOL',
      composite_score: 0,
      note: 'Test webhook event (no indexed assets stored yet).',
    };
    const delivery = await webhooks.sendSingleWebhook(sub, 'WEBHOOK_TEST_PING', payload);
    return res.json({ data: delivery });
  });

  // --- Audit Trail, System Integrity Checks, Versioned Patches & Layered Overrides ---
  r.get('/audit/logs', (req, res) => {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const actor = typeof req.query.actor === 'string' ? req.query.actor : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 120;
    return res.json({ data: auditEngine.listLogs({ category, actor, limit }) });
  });

  r.get('/audit/logs/export', (_req, res) => {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="solmesh-audit-log.ndjson"');
    return res.send(auditEngine.exportLogsNdjson());
  });

  r.post('/audit/run', async (_req, res) => {
    try {
      const report = await auditEngine.runIntegrityAudit({
        router,
        repo,
        vaultLocked: vault.isLocked(),
      });
      return res.json({ data: report });
    } catch (err) {
      return res.status(500).json({ error: 'AUDIT_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.get('/patches', (_req, res) => {
    return res.json({
      currentSnapshot: auditEngine.captureSnapshot(router),
      patches: auditEngine.listPatches(),
      scoringWeights: auditEngine.getScoringWeights(),
    });
  });

  r.post('/patches/preview', async (req, res) => {
    const before = auditEngine.captureSnapshot(router);
    const body = (req.body || {}) as {
      routerConfig?: Partial<RouterConfig>;
      providerTunings?: Array<{ id: string } & Record<string, any>>;
      scoringWeights?: Partial<ScoringWeightsConfig>;
    };
    const after = auditEngine.buildCandidateSnapshot(before, {
      routerConfig: body.routerConfig,
      providerTunings: body.providerTunings,
      scoringWeights: body.scoringWeights,
    });
    const assets = await repo.listAssetIntelligence({ limit: 50 });
    const preview = auditEngine.previewPatch(before, after, assets);
    return res.json({ data: preview, candidateSnapshot: after });
  });

  r.post('/patches/apply', async (req, res) => {
    try {
      const before = auditEngine.captureSnapshot(router);
      const body = (req.body || {}) as {
        title?: string;
        reason?: string;
        routerConfig?: Partial<RouterConfig>;
        providerTunings?: Array<{ id: string } & Record<string, any>>;
        scoringWeights?: Partial<ScoringWeightsConfig>;
      };
      const after = auditEngine.buildCandidateSnapshot(before, {
        routerConfig: body.routerConfig,
        providerTunings: body.providerTunings,
        scoringWeights: body.scoringWeights,
      });
      await applySnapshotToLiveSystem(after);
      const record = auditEngine.saveAppliedPatch({
        title: String(body.title || 'Configuration Patch').trim(),
        reason: String(body.reason || 'Operator tuning patch').trim(),
        actor: 'OPERATOR',
        beforeSnapshot: before,
        afterSnapshot: after,
      });
      hub.broadcastSnapshot(await buildSnapshot());
      return res.status(201).json({
        data: record,
        currentSnapshot: auditEngine.captureSnapshot(router),
      });
    } catch (err) {
      return res.status(500).json({ error: 'PATCH_APPLY_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.post('/patches/:id/rollback', async (req, res) => {
    const id = String(req.params.id);
    const existing = auditEngine.getPatch(id);
    if (!existing) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Patch not found.' });
    }
    try {
      await applySnapshotToLiveSystem(existing.beforeSnapshot);
      const updated = auditEngine.markPatchRolledBack(id, 'OPERATOR');
      hub.broadcastSnapshot(await buildSnapshot());
      return res.json({
        data: updated,
        currentSnapshot: auditEngine.captureSnapshot(router),
      });
    } catch (err) {
      return res.status(500).json({ error: 'ROLLBACK_FAILED', message: sanitizeErrorMessage(err) });
    }
  });

  r.get('/audit/overrides', (_req, res) => {
    return res.json({ data: auditEngine.listOverrides() });
  });

  r.post('/audit/overrides', (req, res) => {
    const body = (req.body || {}) as {
      assetId?: string;
      symbolOverride?: string;
      nameOverride?: string;
      flag?: AssetOverrideFlag;
      note?: string;
    };
    const allowedFlags = new Set<AssetOverrideFlag>(['VERIFIED', 'WATCH', 'SUSPICIOUS', 'RUG_CONFIRMED']);
    const flag = body.flag && allowedFlags.has(body.flag) ? body.flag : 'WATCH';
    const result = auditEngine.upsertOverride({
      assetId: String(body.assetId || ''),
      symbolOverride: body.symbolOverride || null,
      nameOverride: body.nameOverride || null,
      flag,
      note: String(body.note || ''),
      actor: 'OPERATOR',
    });
    if (!result.ok) {
      return res.status(400).json({ error: 'INVALID_OVERRIDE', message: result.error });
    }
    return res.status(201).json({ data: result.record });
  });

  r.delete('/audit/overrides/:assetId', (req, res) => {
    const ok = auditEngine.deleteOverride(String(req.params.assetId), 'OPERATOR');
    return res.json({ deleted: ok });
  });

  return r;
}
