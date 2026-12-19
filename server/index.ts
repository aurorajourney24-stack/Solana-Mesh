import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { findCatalogEntry } from '../shared/providerCatalog';
import { RPC_POOL_SLOTS } from '../shared/sourceRegistry';
import type { MeshSnapshot, RpcProviderConfig } from '../shared/types';
import { AuditPatchEngine } from './audit/auditPatchEngine';
import { config } from './config';
import { buildEconomicsSummary, createAdminRouter } from './gateway/adminRoutes';
import { ApiAuthService } from './gateway/authMiddleware';
import { createByokRouter } from './gateway/byokRoutes';
import { buildLlmsTxt, buildOpenApiSpec, normalizePublicOrigin } from './gateway/crawlerDocs';
import { createPublicRouter, createStripeWebhookHandler } from './gateway/publicRoutes';
import { loadStripePaymentLinks, resolveUsdcTreasuryPubkey } from './storage/paymentLinks';
import { createV1Router } from './gateway/v1Routes';
import { RealtimeHub } from './gateway/wsHub';
import {
  exportRuntimeChannelSecrets,
  hydrateRuntimeChannelSecrets,
} from './indexer/externalEnrichment';
import { PumpDiscoveryConnector } from './indexer/pumpDiscovery';
import { FinalizedReconciler } from './indexer/reconciler';
import { WebhookDispatcher } from './indexer/webhookDispatcher';
import { MultiRpcRouter } from './rpc/router';
import { maskRpcUrl, validateExternalHttpUrl } from './security/crypto';
import { OperatorAuthService } from './security/operatorAuth';
import {
  decryptRecordWithMasterKey,
  RuntimeVaultManager,
} from './security/vault';
import { EmbeddedRepository } from './storage/embeddedRepo';
import { PostgresRepository } from './storage/postgresRepo';
import type { StorageRepository } from './storage/repository';
import { SqliteRepository } from './storage/sqliteRepo';

async function bootstrap() {
  // 1. Always-On SQL Persistence Layer (External PostgreSQL if DATABASE_URL is set, else local SQLite WAL)
  let repo: StorageRepository;
  if (config.databaseUrl) {
    try {
      const pgRepo = new PostgresRepository(config.databaseUrl);
      await pgRepo.init();
      repo = pgRepo;
      console.log('[SOL-MESH] Connected to PostgreSQL repository.');
    } catch (err) {
      console.warn('[SOL-MESH] PostgreSQL connection failed; falling back to local SQLite:', (err as Error).message);
      const sqliteRepo = new SqliteRepository();
      try {
        await sqliteRepo.init();
        repo = sqliteRepo;
        console.log('[SOL-MESH] Running with local SQLite SQL database (./data/solmesh.db).');
      } catch (sqliteErr) {
        console.warn('[SOL-MESH] SQLite init failed; falling back to EmbeddedRepository:', (sqliteErr as Error).message);
        const emb = new EmbeddedRepository();
        await emb.init();
        repo = emb;
      }
    }
  } else {
    const sqliteRepo = new SqliteRepository();
    try {
      await sqliteRepo.init();
      repo = sqliteRepo;
      console.log('[SOL-MESH] Running with local SQLite SQL database (./data/solmesh.db).');
    } catch (sqliteErr) {
      console.warn('[SOL-MESH] SQLite init failed; falling back to EmbeddedRepository:', (sqliteErr as Error).message);
      const emb = new EmbeddedRepository();
      await emb.init();
      repo = emb;
    }
  }

  // 2. Security vault + Router + Real-time hub
  const vault = new RuntimeVaultManager();
  const hydratedChannelCount = hydrateRuntimeChannelSecrets();
  if (hydratedChannelCount > 0) {
    console.log(`[SOL-MESH] Restored ${hydratedChannelCount} encrypted runtime channel key(s).`);
  }
  const initialRouterCfg = await repo.getRouterConfig();

  let hub!: RealtimeHub;

  const usageSaveTimers = new Map<string, NodeJS.Timeout>();
  const router = new MultiRpcRouter(initialRouterCfg, {
    onWaterfall: (ev) => hub?.broadcastWaterfall(ev),
    onUsagePersisted: (providerId) => {
      if (usageSaveTimers.has(providerId)) return;
      const t = setTimeout(() => {
        usageSaveTimers.delete(providerId);
        const entry = router.getProviderEntry(providerId);
        if (!entry) return;
        void repo.listProviders().then((list) => {
          const found = list.find((r) => r.config.id === providerId);
          if (found) {
            found.config.usedUnitsMonth = entry.config.usedUnitsMonth;
            found.config.usedBytesMonth = entry.config.usedBytesMonth;
            void repo.upsertProvider(found);
          }
        });
      }, 4000);
      usageSaveTimers.set(providerId, t);
    },
  });

  // Restore saved providers from repository
  const savedProviders = await repo.listProviders();
  for (const sp of savedProviders) {
    let rawUrl = '';
    if (sp.config.isPublicDiagnosticOnly) {
      rawUrl = config.defaultSolanaRpcUrl;
    } else if (sp.encryptedSecretUrl) {
      try {
        rawUrl = decryptRecordWithMasterKey(sp.encryptedSecretUrl);
      } catch {
        // Ephemeral master key rotated on reboot; keep metadata disabled until re-unlocked
        sp.config.enabled = false;
      }
    }
    let headers: Record<string, string> = {};
    if (sp.encryptedHeaders && rawUrl) {
      try {
        headers = JSON.parse(decryptRecordWithMasterKey(sp.encryptedHeaders));
      } catch {
        headers = {};
      }
    }
    if (rawUrl) {
      vault.setSecret({
        id: sp.config.id,
        label: sp.config.label,
        catalogId: sp.config.catalogId,
        url: rawUrl,
        headers,
        region: sp.config.region,
      });
      router.setProvider({ config: sp.config, rawUrl, headers });
    }
  }

  // Auto-wire any dedicated SOLANA_RPC_URL_1..8 supplied via server environment
  for (const slot of RPC_POOL_SLOTS) {
    if (!slot.envVar || slot.preWiredPublic) continue;
    const rawEnvUrl = (process.env[slot.envVar] || '').trim();
    if (!rawEnvUrl) continue;
    const check = validateExternalHttpUrl(rawEnvUrl);
    if (!check.ok) continue;
    if (router.getProviderEntry(slot.id)) continue;
    const cat = findCatalogEntry(slot.catalogId || 'dedicated-custom');
    const preset = cat.tierPresets[0];
    const slotCfg: RpcProviderConfig = {
      id: slot.id,
      label: slot.name,
      catalogId: cat.id,
      region: slot.id.includes('flux') ? 'eu' : 'global',
      role: (slot.slotIndex || 10) <= 2 ? 'PRIMARY_READ' : 'FAILOVER_BURST',
      billingModel: cat.billingModel,
      tierLabel: preset?.label || slot.envVar,
      monthlyPriceUsd: preset?.monthlyPriceUsd ?? 0,
      monthlyBudgetUnits: preset?.monthlyBudgetUnits ?? cat.defaultMonthlyBudget,
      usedUnitsMonth: 0,
      usedBytesMonth: 0,
      rpsLimit: preset?.rpsLimit ?? cat.defaultRpsLimit,
      estimatedCostPerMillionUnitsUsd:
        preset?.estimatedCostPerMillionUnitsUsd ?? cat.estimatedCostPerMillionUnitsUsd,
      bandwidthUsdPerGb: preset?.bandwidthUsdPerGb ?? 0,
      priorityWeight: Math.max(20, 100 - ((slot.slotIndex || 1) - 1) * 8),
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
      id: slot.id,
      label: slot.name,
      catalogId: cat.id,
      url: check.url,
      region: slotCfg.region,
    });
    router.setProvider({ config: slotCfg, rawUrl: check.url, headers: {} });
  }

  // Also restore any RPC_POOL slot URLs saved via the 42-Source Matrix if not already loaded in router
  const savedChannelMap = exportRuntimeChannelSecrets();
  for (const slot of RPC_POOL_SLOTS) {
    if (slot.preWiredPublic || router.getProviderEntry(slot.id)) continue;
    const savedUrl = savedChannelMap[slot.id];
    if (!savedUrl) continue;
    const check = validateExternalHttpUrl(savedUrl);
    if (!check.ok) continue;
    const cat = findCatalogEntry(slot.catalogId || 'dedicated-custom');
    const preset = cat.tierPresets[0];
    const slotCfg: RpcProviderConfig = {
      id: slot.id,
      label: slot.name,
      catalogId: cat.id,
      region: slot.id.includes('flux') ? 'eu' : 'global',
      role: (slot.slotIndex || 10) <= 2 ? 'PRIMARY_READ' : 'FAILOVER_BURST',
      billingModel: cat.billingModel,
      tierLabel: preset?.label || slot.envVar || 'Vault',
      monthlyPriceUsd: preset?.monthlyPriceUsd ?? 0,
      monthlyBudgetUnits: preset?.monthlyBudgetUnits ?? cat.defaultMonthlyBudget,
      usedUnitsMonth: 0,
      usedBytesMonth: 0,
      rpsLimit: preset?.rpsLimit ?? cat.defaultRpsLimit,
      estimatedCostPerMillionUnitsUsd:
        preset?.estimatedCostPerMillionUnitsUsd ?? cat.estimatedCostPerMillionUnitsUsd,
      bandwidthUsdPerGb: preset?.bandwidthUsdPerGb ?? 0,
      priorityWeight: Math.max(20, 100 - ((slot.slotIndex || 1) - 1) * 8),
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
      id: slot.id,
      label: slot.name,
      catalogId: cat.id,
      url: check.url,
      region: slotCfg.region,
      providerConfig: slotCfg,
    });
    router.setProvider({ config: slotCfg, rawUrl: check.url, headers: {} });
  }

  // Ensure pre-wired public backups (#9 PublicNode + #10 Mainnet Fallback) exist when no commercial RPCs configured
  if (router.listProviderEntries().length === 0) {
    const publicSlots = RPC_POOL_SLOTS.filter((s) => s.preWiredPublic);
    for (const slot of publicSlots) {
      const envOverride = slot.envVar ? (process.env[slot.envVar] || '').trim() : '';
      const rawUrl =
        envOverride ||
        (slot.slotIndex === 10 ? config.defaultSolanaRpcUrl : slot.endpoint);
      const diagCatalog = findCatalogEntry('dedicated-custom');
      const diagConfig: RpcProviderConfig = {
        id: slot.id,
        label: slot.name,
        catalogId: diagCatalog.id,
        region: 'global',
        role: 'FAILOVER_BURST',
        billingModel: 'DEDICATED_FLAT',
        tierLabel: 'PUBLIC_DIAGNOSTIC_ONLY',
        monthlyPriceUsd: 0,
        monthlyBudgetUnits: 5_000_000,
        usedUnitsMonth: 0,
        usedBytesMonth: 0,
        rpsLimit: 10,
        estimatedCostPerMillionUnitsUsd: 0,
        bandwidthUsdPerGb: 0,
        priorityWeight: slot.slotIndex === 9 ? 15 : 10,
        hardBudgetCutoffPct: 100,
        allowedMethods: [],
        blockedMethods: ['getProgramAccounts'],
        methodWeightOverrides: {},
        enabled: true,
        isPublicDiagnosticOnly: true,
        maskedUrl: maskRpcUrl(rawUrl),
        hasSecret: false,
        supportsWebSocket: false,
        supportsYellowstoneGrpc: false,
        supportsArchive: false,
        supportsGetProgramAccounts: false,
        supportsStakedSend: false,
        customHeadersKeys: [],
        createdAtMs: Date.now(),
      };
      router.setProvider({
        config: diagConfig,
        rawUrl,
        headers: {},
      });
    }
  }

  const webhooks = new WebhookDispatcher(repo, (delivery) => {
    hub?.broadcastWebhookDelivery(delivery);
  });

  const pump = new PumpDiscoveryConnector(router, repo, {
    onStatus: (status, eventsReceived) => hub?.broadcastPumpStatus(status, eventsReceived),
    onAsset: (asset) => {
      hub?.broadcastAsset(asset);
      void webhooks.dispatchAssetEvent(
        asset.protocol_meta?.migrated ? 'MIGRATION' : 'MINT_DISCOVERY',
        asset
      );
    },
  });
  pump.setConcurrency(initialRouterCfg.discoveryConcurrency);
  if (initialRouterCfg.pumpDiscoveryEnabled) {
    pump.setEnabled(true);
  }

  const reconciler = new FinalizedReconciler(router, repo, (asset) => {
    hub?.broadcastAsset(asset);
  });
  reconciler.start(initialRouterCfg.reconcileIntervalMin);

  const auth = new ApiAuthService(repo);
  const auditEngine = new AuditPatchEngine();
  const operatorAuth = new OperatorAuthService({
    envPassword: config.operatorPassword,
    sessionSecret: config.operatorSessionSecret,
    storePath: config.operatorAuthPath,
  });

  const buildSnapshot = async (): Promise<MeshSnapshot> => {
    const telemetry = router.getTelemetry();
    const { tipSlot, medianSlot } = router.getConsensus();
    const traffic = router.getTrafficStats();
    const tenants = await repo.listTenants();
    const keys = await repo.listApiKeys();
    const counts = await repo.getCounts();
    const econ = buildEconomicsSummary({
      router,
      tenants,
      activeApiKeys: keys.filter((k) => k.is_active).length,
      creditPackSalesUsd: 0,
      eventsCount: counts.events,
      assetsCount: counts.assets,
    });
    const enabledCount = telemetry.filter((t) => t.enabled).length;
    const syncedCount = telemetry.filter((t) => t.enabled && t.healthStatus === 'HEALTHY').length;
    const pumpStatus = pump.getStatus();
    const hasCommercialProvider = telemetry.some(
      (t) => t.enabled && !t.isPublicDiagnosticOnly
    );

    const vaultIds = new Set(vault.getAllSecrets().map((s) => s.id));
    for (const chId of Object.keys(exportRuntimeChannelSecrets())) {
      vaultIds.add(chId);
    }

    return {
      tipSlot,
      medianSlot,
      syncedProviderCount: syncedCount,
      enabledProviderCount: enabledCount,
      routingConfig: router.getConfig(),
      persistenceMode: repo.mode,
      vaultLocked: vault.isLocked(),
      vaultSealedCount: vaultIds.size,
      vaultRecognizedConnectors: vault.getRecognizedConnectors(),
      pumpStreamStatus: pumpStatus.status,
      pumpEventsReceived: pumpStatus.eventsReceived,
      cacheStats: router.getCacheStats(),
      providers: telemetry,
      latencyHistory: router.getLatencyHistory(),
      waterfall: router.getWaterfall(60),
      monthlyUpstreamBurnUsd: econ.upstreamRpcBurnUsd,
      monthlyMrrUsd: econ.monthlyMrrUsd,
      grossMarginPct: econ.grossMarginPct,
      requestsPerMinute: traffic.requestsPerMinute,
      activeErrorRatePct: traffic.activeErrorRatePct,
      hasCommercialProvider,
      serverTimeMs: Date.now(),
    };
  };

  hub = new RealtimeHub(buildSnapshot);

  // 3. Express App
  const app = express();
  app.set('trust proxy', 1);

  // Raw body Stripe webhook route MUST be mounted before express.json() for HMAC signature verification
  app.post(
    '/api/public/webhooks/stripe',
    express.raw({ type: 'application/json', limit: '1mb' }),
    createStripeWebhookHandler({ repo, auth, auditEngine })
  );

  app.use(express.json({ limit: '2mb' }));

  // Allow same-origin and explicitly configured APP_URL on /api/v1 without wildcard credentials
  const allowedOrigins = new Set(
    [process.env.APP_URL, `http://localhost:${config.port}`, `http://127.0.0.1:${config.port}`].filter(
      Boolean
    ) as string[]
  );
  app.use(
    '/api/v1',
    cors({
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.has(origin)) return cb(null, true);
        return cb(null, false);
      },
      allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key'],
    })
  );

  const sendHealth = (_req: express.Request, res: express.Response) => {
    const { tipSlot } = router.getConsensus();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      status: 'ok',
      service: 'sol-mesh',
      persistence: repo.mode,
      tipSlot,
      uptimeSec: Math.round(process.uptime()),
      serverTimeMs: Date.now(),
    });
  };
  const publicHealthCors = cors({
    origin: '*',
    methods: ['GET', 'HEAD', 'OPTIONS'],
    credentials: false,
  });

  app.get('/healthz', publicHealthCors, sendHealth);
  app.get('/api/health', publicHealthCors, sendHealth);
  app.get('/api/v1/health', publicHealthCors, sendHealth);

  // On-site AI search & developer crawler discovery files at domain root
  app.get('/llms.txt', publicHealthCors, (req, res) => {
    const { tipSlot } = router.getConsensus();
    const baseUrl = normalizePublicOrigin(config.publicBaseUrl, req.protocol, req.get('host'));
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.send(
      buildLlmsTxt({
        baseUrl,
        tipSlot,
        persistenceMode: repo.mode,
        usdcTreasuryPubkey: resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address || null,
        paymentLinks: loadStripePaymentLinks(),
      })
    );
  });

  app.get('/openapi.json', publicHealthCors, (req, res) => {
    const { tipSlot } = router.getConsensus();
    const baseUrl = normalizePublicOrigin(config.publicBaseUrl, req.protocol, req.get('host'));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(
      buildOpenApiSpec({
        baseUrl,
        tipSlot,
        persistenceMode: repo.mode,
        usdcTreasuryPubkey: resolveUsdcTreasuryPubkey(config.usdcTreasuryPubkey).address || null,
        paymentLinks: loadStripePaymentLinks(),
      })
    );
  });

  // Public unauthenticated status, docs, sandbox key & Stripe checkout routes
  app.use('/api/public', publicHealthCors, createPublicRouter({ repo, router, auth, operatorAuth, auditEngine }));

  // Strictly protect all operator console routes behind verified operator Bearer token
  app.use('/api/admin', operatorAuth.requireAuth(), createAdminRouter({ repo, router, vault, pump, reconciler, webhooks, auth, hub, auditEngine, buildSnapshot }));
  app.use('/api/v1/byok', createByokRouter({ repo, router, auth }));
  app.use('/api/v1', createV1Router({ repo, router, auth, hub, webhooks }));

  // Return clean JSON 404 for unknown API paths instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'API route not found.' });
  });

  // 4. Mount Vite in development or serve built dist/ in production
  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  // Keep sockets open longer than upstream proxy/Cloud Run idle timeouts to prevent burst resets
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  hub.attach(server, (token) => operatorAuth.verifyToken(token));

  // Start real slot polling & snapshot broadcast loop
  router.startPolling();
  const snapshotTimer = setInterval(async () => {
    try {
      hub.broadcastSnapshot(await buildSnapshot());
    } catch {
      // Ignore broadcast error
    }
  }, 4000);

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[SOL-MESH] HTTP + WS server listening on http://0.0.0.0:${config.port}`);
  });

  const shutdown = async () => {
    clearInterval(snapshotTimer);
    router.stopPolling();
    pump.disconnect();
    reconciler.stop();
    hub.close();
    await repo.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('[SOL-MESH] Fatal startup error:', err);
  process.exit(1);
});
