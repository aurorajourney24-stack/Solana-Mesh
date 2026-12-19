import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AuditPatchEngine,
  buildConfigDiffLines,
  DEFAULT_SCORING_WEIGHTS,
  projectAssetScoreWithWeights,
  redactForAudit,
} from './audit/auditPatchEngine';
import { summarizeStripeBilling } from './gateway/adminRoutes';
import {
  loadSolanaReceivingWallet,
  loadStripePaymentLinks,
  resolveUsdcTreasuryPubkey,
  saveSolanaReceivingWallet,
  saveStripePaymentLinks,
  validateSolanaReceivingWallet,
  validateStripePaymentLink,
} from './storage/paymentLinks';
import { SqliteRepository } from './storage/sqliteRepo';
import {
  computeBondingCurveMetrics,
  computeHolderConcentration,
} from './indexer/canonicalSchema';
import { computeCompositeScore } from './indexer/scoringEngine';
import { getMethodTtlMs, MethodAwareRpcCache } from './rpc/cache';
import { CircuitBreaker } from './rpc/circuitBreaker';
import { injectMinContextSlot } from './rpc/router';
import { computeConsensusSlots } from './rpc/slotMonitor';
import {
  maskRpcUrl,
  sanitizeErrorMessage,
  validateExternalHttpUrl,
} from './security/crypto';
import { PROVIDER_CATALOG } from '../shared/providerCatalog';
import { DATA_SOURCE_REGISTRY } from '../shared/sourceRegistry';
import {
  computeRecommendedRpcProfile,
  detectCatalogIdFromUrl,
} from '../shared/rpcAutoConfig';
import {
  clearRuntimeChannelSecretsInMemory,
  deleteRuntimeChannelSecret,
  exportRuntimeChannelSecrets,
  getRuntimeChannelSecretCount,
  hydrateRuntimeChannelSecrets,
  setRuntimeChannelSecret,
} from './indexer/externalEnrichment';
import crypto from 'node:crypto';
import {
  hashOperatorPassword,
  OperatorAuthService,
  signOperatorToken,
  SlidingWindowLimiter,
  verifyOperatorPasswordHash,
  verifyOperatorToken,
  verifyStripeSignature,
} from './security/operatorAuth';
import {
  inferCatalogId,
  normalizeVaultEntryId,
  RuntimeVaultManager,
  sealVaultBackup,
  unsealVaultBackup,
  unsealVaultBackupFull,
} from './security/vault';

test('vault seals and unseals trench-os-vault-backup format with AES-256-GCM', () => {
  const backup = sealVaultBackup(
    [
      {
        id: 'helius-main',
        label: 'Helius US-East',
        url: 'https://mainnet.helius-rpc.com/?api-key=abcdef1234567890',
      },
    ],
    'super-secret-pass'
  );
  assert.equal(backup.format, 'trench-os-vault-backup');
  assert.equal(backup.version, 1);
  assert.equal(backup.cipherSuite, 'AES-256-GCM');
  assert.equal(backup.kdf, 'scrypt');
  assert.equal(backup.sealedCount, 1);

  const restored = unsealVaultBackup(backup, 'super-secret-pass');
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, 'helius-main');
  assert.ok(restored[0].url.includes('abcdef1234567890'));

  assert.throws(() => unsealVaultBackup(backup, 'wrong-password'));
});

test('vault seals and restores full Commercial Registry provider configs, router config, and channel secrets', () => {
  const backup = sealVaultBackup(
    [
      {
        id: 'helius-prod',
        label: 'Helius Dedicated US',
        catalogId: 'helius',
        url: 'https://mainnet.helius-rpc.com/?api-key=secret123456',
        region: 'us-east',
        providerConfig: {
          id: 'helius-prod',
          role: 'HEAVY_INDEX',
          rpsLimit: 120,
          priorityWeight: 92,
          hardBudgetCutoffPct: 88,
          monthlyBudgetUnits: 25_000_000,
          blockedMethods: ['sendTransaction'],
        },
      },
    ],
    'my-strong-pass',
    {
      routerConfig: {
        policy: 'HEDGED_PARALLEL',
        maxSlotDrift: 3,
        hedgeDelayMs: 120,
        requestTimeoutMs: 4000,
        maxRetries: 2,
        slotPollIntervalMs: 5000,
        reconcileIntervalMin: 10,
        pumpDiscoveryEnabled: false,
        discoveryConcurrency: 4,
      },
      channelSecrets: { 'onchain-birdeye': 'bd_test_key_99' },
      registryConfigs: [{ id: 'helius-prod', role: 'HEAVY_INDEX', rpsLimit: 120 }],
    }
  );

  assert.equal(backup.includesRegistry, true);
  assert.equal(backup.includesRouterConfig, true);
  assert.equal(backup.includesChannelSecrets, true);
  assert.equal(backup.registryCount, 1);
  assert.equal(backup.channelSecretCount, 1);
  // Plaintext secrets must never appear outside ciphertextHex
  assert.ok(!JSON.stringify(backup).includes('secret123456'));
  assert.ok(!JSON.stringify(backup).includes('bd_test_key_99'));

  const bundle = unsealVaultBackupFull(backup, 'my-strong-pass');
  assert.equal(bundle.entries[0].providerConfig?.role, 'HEAVY_INDEX');
  assert.equal(bundle.entries[0].providerConfig?.rpsLimit, 120);
  assert.equal(bundle.entries[0].providerConfig?.priorityWeight, 92);
  assert.equal(bundle.routerConfig?.policy, 'HEDGED_PARALLEL');
  assert.equal(bundle.channelSecrets?.['onchain-birdeye'], 'bd_test_key_99');
});

test('maskRpcUrl and sanitizeErrorMessage redact secrets cleanly', () => {
  const masked = maskRpcUrl('https://mainnet.helius-rpc.com/?api-key=1234567890abcdef');
  assert.ok(!masked.includes('1234567890'));
  assert.ok(masked.includes('cdef'));

  const sanitized = sanitizeErrorMessage(
    new Error('GET https://mainnet.helius-rpc.com/?api-key=secret9999 failed 429')
  );
  assert.ok(!sanitized.includes('secret9999'));
});

test('validateExternalHttpUrl blocks loopback and private metadata hosts', () => {
  assert.equal(validateExternalHttpUrl('https://api.mainnet-beta.solana.com').ok, true);
  assert.equal(validateExternalHttpUrl('http://127.0.0.1:8080/rpc').ok, false);
  assert.equal(validateExternalHttpUrl('http://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateExternalHttpUrl('file:///etc/passwd').ok, false);
});

test('inferCatalogId maps known commercial vendors', () => {
  assert.equal(inferCatalogId('prod-rpc', 'https://mainnet.helius-rpc.com/?api-key=x'), 'helius');
  assert.equal(inferCatalogId('west', 'https://solana-mainnet.g.alchemy.com/v2/x'), 'alchemy');
  assert.equal(inferCatalogId('eu', 'https://solana-mainnet.core.chainstack.com/x'), 'chainstack');
  assert.equal(inferCatalogId('custom', 'https://my-node.example.com'), 'dedicated-custom');
});

test('computeConsensusSlots rejects outliers >50 slots ahead of median', () => {
  const res = computeConsensusSlots([300_000_000, 300_000_002, 300_000_003, 300_000_500]);
  assert.equal(res.medianSlot, 300_000_003);
  assert.equal(res.tipSlot, 300_000_003);
});

test('CircuitBreaker opens after 5 consecutive failures and recovers via HALF_OPEN', () => {
  const cb = new CircuitBreaker();
  assert.equal(cb.canExecute(1000), true);
  for (let i = 0; i < 5; i++) cb.recordFailure('HTTP 502', 1000);
  assert.equal(cb.getSnapshot().state, 'OPEN');
  assert.equal(cb.canExecute(2000), false);
  assert.equal(cb.canExecute(7000), true);
  assert.equal(cb.getSnapshot().state, 'HALF_OPEN');
  cb.recordSuccess();
  assert.equal(cb.getSnapshot().state, 'CLOSED');
});

test('MethodAwareRpcCache never caches sendTransaction and tracks USD savings', () => {
  assert.equal(getMethodTtlMs('sendTransaction'), null);
  assert.equal(getMethodTtlMs('getLatestBlockhash'), null);
  assert.equal(getMethodTtlMs('getTransaction', 'finalized'), 3_600_000);

  const cache = new MethodAwareRpcCache(100);
  cache.set('getAccountInfo', ['mintA', { encoding: 'jsonParsed' }], 'confirmed', { ok: true }, 123, 1);
  const hit = cache.get('getAccountInfo', ['mintA', { encoding: 'jsonParsed' }], 'confirmed', false, 10, 5);
  assert.equal(hit.hit, true);
  if (hit.hit) {
    assert.equal(hit.slotServed, 123);
    assert.ok(hit.usdSaved > 0);
  }
  const bypass = cache.get('sendTransaction', ['rawtx'], 'confirmed', false, 1, 5);
  assert.equal(bypass.hit, false);
});

test('injectMinContextSlot injects into config object cleanly', () => {
  const out = injectMinContextSlot('getAccountInfo', ['abc', { encoding: 'jsonParsed' }], 99999);
  assert.deepEqual(out, ['abc', { encoding: 'jsonParsed', minContextSlot: 99999 }]);
});

test('bonding curve and holder concentration math', () => {
  const curve = computeBondingCurveMetrics(57.5, 500_000_000, 30, 85);
  assert.equal(curve.bondingCurvePct, 50);
  assert.ok(curve.impliedSpotPriceSol !== null && curve.impliedSpotPriceSol > 0);

  const conc = computeHolderConcentration(
    [
      { address: 'a', amount: '200', uiAmount: 20 },
      { address: 'b', amount: '100', uiAmount: 10 },
    ],
    100
  );
  assert.equal(conc.largestHolderPct, 20);
  assert.equal(conc.top10HolderPct, 30);
  assert.equal(conc.hhiIndex, 500);
});

test('computeCompositeScore enforces transparent factor weights and risk flags', () => {
  const clean = computeCompositeScore({
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    top10HolderPct: 15,
    largestHolderPct: 4,
    deployerReputationScore: 90,
    deployerTags: ['VERIFIED_GRADUATOR'],
    bondingCurvePct: 50,
    virtualSolReserves: 55,
    slotIndexed: 1000,
    tipSlot: 1002,
  });
  assert.equal(clean.compositeScore, 98);
  assert.equal(clean.breakdown.riskFlags.length, 0);
  assert.equal(clean.deployerRiskTier, 'LOW');

  const risky = computeCompositeScore({
    mintAuthorityRevoked: false,
    freezeAuthorityRevoked: false,
    top10HolderPct: 75,
    largestHolderPct: 40,
    deployerReputationScore: 20,
    deployerTags: ['SERIAL_DEPLOYER'],
    bondingCurvePct: 2,
    virtualSolReserves: 31,
    slotIndexed: 500,
    tipSlot: 1000,
  });
  assert.ok(risky.compositeScore < 20);
  assert.ok(risky.breakdown.riskFlags.includes('MINT_AUTHORITY_ACTIVE'));
  assert.ok(risky.breakdown.riskFlags.includes('WHALE_CONCENTRATION_HIGH'));
  assert.ok(risky.breakdown.riskFlags.includes('SERIAL_DEPLOYER_DETECTED'));
  assert.equal(risky.deployerRiskTier, 'CRITICAL');

  const noHolders = computeCompositeScore({
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    top10HolderPct: 0,
    largestHolderPct: 0,
    holderSampleCount: 0,
    deployerReputationScore: null,
    deployerTags: [],
    bondingCurvePct: null,
    virtualSolReserves: null,
    slotIndexed: 1000,
    tipSlot: 1000,
  });
  assert.equal(noHolders.breakdown.holderDistribution, 13);
  assert.ok(noHolders.breakdown.riskFlags.includes('HOLDER_DATA_UNAVAILABLE'));
});

test('data source registry tracks all 42 unique channels and protects locked env-only secrets', () => {
  assert.equal(DATA_SOURCE_REGISTRY.length, 42);
  const uniqueIds = new Set(DATA_SOURCE_REGISTRY.map((s) => s.id));
  assert.equal(uniqueIds.size, 42);

  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'RPC_POOL').length, 10);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'ON_CHAIN').length, 9);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'DEX_FORENSICS').length, 7);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'SOCIAL_NARRATIVE').length, 5);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'EXECUTION_MEV').length, 4);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'AI_ALERTS').length, 2);
  assert.equal(DATA_SOURCE_REGISTRY.filter((s) => s.category === 'PUBLIC_DISCOVERY').length, 5);

  const lockedIds = ['exec-hot-wallet', 'onchain-gmgn-signer', 'ai-gemini'];
  for (const id of lockedIds) {
    const res = setRuntimeChannelSecret(id, 'should-be-blocked');
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes('locked strictly'));
  }

  assert.equal(inferCatalogId('rpc1', 'https://rpc.digitalenergy.io'), 'digital-energy');
  assert.equal(inferCatalogId('rpc4', 'https://rpc.solanavibestation.com'), 'solana-vibe-station');
  assert.equal(inferCatalogId('rpc7', 'https://rpc.carbium.io'), 'carbium');
  assert.equal(inferCatalogId('rpc8', 'https://eu.rpc.fluxbeam.xyz'), 'fluxrpc');
});

test('computeCompositeScore integrates live DEX liquidity and RugCheck/GoPlus forensics penalties', () => {
  const liquidClean = computeCompositeScore({
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    top10HolderPct: 18,
    largestHolderPct: 5,
    holderSampleCount: 10,
    deployerReputationScore: 80,
    deployerTags: [],
    bondingCurvePct: null,
    virtualSolReserves: null,
    slotIndexed: 1000,
    tipSlot: 1002,
    externalSignals: {
      dexScreener: {
        ok: true,
        pairCount: 6,
        liquidityUsd: 1_200_000,
        volume24hUsd: 800_000,
        priceUsd: 0.72,
        priceChange24hPct: 4.5,
        topDex: 'raydium',
        boostTotal: 0,
      },
      geckoTerminal: null,
      raydiumV3: { ok: true, poolCount: 3, topPoolTvlUsd: 900_000, topPoolType: 'Concentrated' },
      rugCheck: { ok: true, score: 1, scoreNormalized: 1, rugged: false, riskCount: 0, riskNames: [] },
      goPlus: { ok: true, mintable: false, freezable: false, closable: false, metadataMutable: false, riskFlags: [] },
      jupiterPrice: { ok: true, priceUsd: 0.72 },
      sourcesConsulted: ['DEXScreener AMM', 'Raydium v3', 'RugCheck v1', 'GoPlus Security'],
      sourcesSucceeded: ['DEXScreener AMM', 'Raydium v3', 'RugCheck v1', 'GoPlus Security'],
      fetchedAtMs: Date.now(),
    },
  });
  assert.equal(liquidClean.breakdown.curveMomentum, 15);
  assert.equal(liquidClean.breakdown.forensicsPenalty, 0);
  assert.equal(liquidClean.breakdown.liquiditySource, 'DEXScreener AMM');
  assert.ok(liquidClean.breakdown.sourcesUsed?.includes('RugCheck v1'));

  const rugged = computeCompositeScore({
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    top10HolderPct: 18,
    largestHolderPct: 5,
    holderSampleCount: 10,
    deployerReputationScore: 80,
    deployerTags: [],
    bondingCurvePct: null,
    virtualSolReserves: null,
    slotIndexed: 1000,
    tipSlot: 1002,
    externalSignals: {
      dexScreener: {
        ok: true,
        pairCount: 1,
        liquidityUsd: 1_500,
        volume24hUsd: 200,
        priceUsd: 0.0001,
        priceChange24hPct: -90,
        topDex: 'raydium',
        boostTotal: 0,
      },
      geckoTerminal: null,
      raydiumV3: null,
      rugCheck: { ok: true, score: 5000, scoreNormalized: 95, rugged: true, riskCount: 5, riskNames: ['Rugged'] },
      goPlus: { ok: true, mintable: false, freezable: false, closable: true, metadataMutable: true, riskFlags: ['GOPLUS_CLOSABLE', 'GOPLUS_MUTABLE_META'] },
      jupiterPrice: null,
      sourcesConsulted: ['DEXScreener AMM', 'RugCheck v1', 'GoPlus Security'],
      sourcesSucceeded: ['DEXScreener AMM', 'RugCheck v1', 'GoPlus Security'],
      fetchedAtMs: Date.now(),
    },
  });
  assert.ok(rugged.breakdown.riskFlags.includes('RUGCHECK_RUGGED'));
  assert.ok(rugged.breakdown.riskFlags.includes('GOPLUS_CLOSABLE'));
  assert.ok(rugged.breakdown.riskFlags.includes('LOW_DEX_LIQUIDITY'));
  assert.equal(rugged.breakdown.forensicsPenalty, 33);
  assert.ok(rugged.compositeScore < liquidClean.compositeScore - 40);
});

test('rpcAutoConfig dynamically selects provider profile, region, blocked methods, and probe calibration', () => {
  assert.equal(detectCatalogIdFromUrl('https://eu.rpc.fluxbeam.xyz', PROVIDER_CATALOG), 'fluxrpc');
  assert.equal(detectCatalogIdFromUrl('https://mainnet.helius-rpc.com/?api-key=x', PROVIDER_CATALOG), 'helius');

  const ankr = PROVIDER_CATALOG.find((c) => c.id === 'ankr')!;
  const ankrProfile = computeRecommendedRpcProfile({
    catalog: ankr,
    existingProviders: [],
  });
  assert.ok(ankrProfile.blockedMethods.includes('getProgramAccounts'));
  assert.ok(ankrProfile.priorityWeight >= 85); // First commercial node gets high baseline

  const helius = PROVIDER_CATALOG.find((c) => c.id === 'helius')!;
  const fast = computeRecommendedRpcProfile({
    catalog: helius,
    url: 'https://mainnet.helius-rpc.com',
    probe: { ok: true, latencyMs: 45, slot: 483000000 },
  });
  const slow = computeRecommendedRpcProfile({
    catalog: helius,
    url: 'https://mainnet.helius-rpc.com',
    probe: { ok: true, latencyMs: 1800, slot: 483000000 },
  });
  assert.ok(fast.rpsLimit > slow.rpsLimit);
  assert.ok(fast.priorityWeight > slow.priorityWeight);
  assert.equal(fast.hardBudgetCutoffPct, 85);

  const flux = PROVIDER_CATALOG.find((c) => c.id === 'fluxrpc')!;
  const fluxProfile = computeRecommendedRpcProfile({ catalog: flux });
  assert.equal(fluxProfile.region, 'eu-central');
  assert.equal(fluxProfile.hardBudgetCutoffPct, 95);
});

test('redactForAudit recursively masks URLs, API keys, secrets, and tokens', () => {
  const scrubbed = redactForAudit({
    endpointUrl: 'https://mainnet.helius-rpc.com/?api-key=supersecret123456',
    apiKey: 'sm_live_9999998888777766',
    signingSecret: 'whsec_abcdef1234567890',
    nested: { privateKey: '5JzRawPrivateKeyMaterial' },
    note: 'Safe human note',
  }) as Record<string, any>;
  assert.ok(!JSON.stringify(scrubbed).includes('supersecret'));
  assert.ok(!JSON.stringify(scrubbed).includes('9999998888'));
  assert.ok(!JSON.stringify(scrubbed).includes('abcdef123456'));
  assert.ok(!JSON.stringify(scrubbed).includes('5JzRawPrivateKey'));
  assert.equal(scrubbed.note, 'Safe human note');
});

test('AuditPatchEngine handles config diffs, dry-run projections, patch versioning, rollback, and overrides', () => {
  const tmpFile = path.join(os.tmpdir(), `solmesh-audit-test-${Date.now()}.json`);
  try {
    const engine = new AuditPatchEngine(tmpFile);
    const beforeSnap = {
      routerConfig: {
        policy: 'SMART_BALANCED' as const,
        maxSlotDrift: 4,
        hedgeDelayMs: 180,
        requestTimeoutMs: 4000,
        maxRetries: 2,
        slotPollIntervalMs: 5000,
        pumpDiscoveryEnabled: true,
        discoveryConcurrency: 4,
        reconcileIntervalMin: 5,
      },
      providerTunings: [
        {
          id: 'rpc-9',
          label: 'PublicNode Backup',
          role: 'FAILOVER_BURST' as const,
          priorityWeight: 15,
          rpsLimit: 10,
          hardBudgetCutoffPct: 100,
          enabled: true,
          blockedMethods: ['getProgramAccounts'],
        },
      ],
      scoringWeights: { ...DEFAULT_SCORING_WEIGHTS },
    };

    const afterSnap = engine.buildCandidateSnapshot(beforeSnap, {
      routerConfig: { policy: 'LOWEST_LATENCY', maxSlotDrift: 2 },
      scoringWeights: { authorityMax: 40, momentumMax: 5 },
      providerTunings: [{ id: 'rpc-9', rpsLimit: 14 }],
    });
    const diffs = buildConfigDiffLines(beforeSnap, afterSnap);
    assert.ok(diffs.some((d) => d.path === 'router.policy' && d.after === '"LOWEST_LATENCY"'));
    assert.ok(diffs.some((d) => d.path === 'scoring.authorityMax' && d.after === '40'));
    assert.ok(diffs.some((d) => d.path === 'provider.rpc-9.rpsLimit' && d.after === '14'));

    const mockAsset = {
      asset_id: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      symbol: 'JUP',
      composite_score: 79,
      score_breakdown: {
        authoritySafety: 30,
        authorityMax: 30,
        holderDistribution: 20,
        holderMax: 25,
        deployerReputation: 16,
        deployerMax: 20,
        curveMomentum: 5,
        curveMax: 15,
        dataFreshness: 10,
        freshnessMax: 10,
        forensicsPenalty: 2,
        riskFlags: [],
      },
    } as any;

    const projected = projectAssetScoreWithWeights(mockAsset, afterSnap.scoringWeights);
    assert.ok(projected > 79);

    const preview = engine.previewPatch(beforeSnap, afterSnap, [mockAsset]);
    assert.equal(preview.routerChanged, true);
    assert.equal(preview.affectedProviders, 1);
    assert.equal(preview.scoringImpact[0].symbol, 'JUP');

    const applied = engine.saveAppliedPatch({
      title: 'Favor Safety',
      reason: 'Unit test patch',
      actor: 'OPERATOR',
      beforeSnapshot: beforeSnap,
      afterSnapshot: afterSnap,
    });
    assert.equal(applied.version, 1);
    assert.equal(engine.getScoringWeights().authorityMax, 40);

    const rolled = engine.markPatchRolledBack(applied.id, 'OPERATOR');
    assert.ok(rolled?.rolledBackAtMs);
    assert.equal(engine.getScoringWeights().authorityMax, 30);

    const badOv = engine.upsertOverride({
      assetId: 'not-a-mint',
      flag: 'VERIFIED',
      note: 'bad',
    });
    assert.equal(badOv.ok, false);

    const goodOv = engine.upsertOverride({
      assetId: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      symbolOverride: 'JUP',
      flag: 'VERIFIED',
      note: 'Verified official Jupiter mint',
    });
    assert.equal(goodOv.ok, true);
    assert.equal(engine.listOverrides().length, 1);
    assert.equal(engine.deleteOverride('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true);
    assert.equal(engine.listOverrides().length, 0);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('operatorAuth hashes passwords, signs expiring tokens, enforces first-run lock, and verifies Stripe signatures', () => {
  const { saltHex, hashHex } = hashOperatorPassword('cute-secure-pass-123');
  assert.equal(verifyOperatorPasswordHash('cute-secure-pass-123', saltHex, hashHex), true);
  assert.equal(verifyOperatorPasswordHash('wrong-pass', saltHex, hashHex), false);

  const secret = 'test-session-secret-xyz';
  const valid = signOperatorToken(secret, 60_000);
  assert.equal(verifyOperatorToken(valid.token, secret), true);
  assert.equal(verifyOperatorToken(valid.token, 'different-secret'), false);
  const expired = signOperatorToken(secret, -1000);
  assert.equal(verifyOperatorToken(expired.token, secret), false);

  const tmpAuthFile = path.join(os.tmpdir(), `solmesh-op-test-${Date.now()}.json`);
  try {
    const authSvc = new OperatorAuthService({
      envPassword: '',
      sessionSecret: secret,
      storePath: tmpAuthFile,
    });
    assert.equal(authSvc.getStatus().setupRequired, true);
    assert.equal(authSvc.claimFirstRunPassword('short').ok, false);
    const claim = authSvc.claimFirstRunPassword('my-strong-operator-pw');
    assert.equal(claim.ok, true);
    assert.equal(authSvc.getStatus().setupRequired, false);
    assert.equal(authSvc.claimFirstRunPassword('second-claim-blocked').ok, false);
    assert.equal(authSvc.login('wrong', '1.2.3.4').ok, false);
    assert.equal(authSvc.login('my-strong-operator-pw', '1.2.3.4').ok, true);
  } finally {
    if (fs.existsSync(tmpAuthFile)) fs.unlinkSync(tmpAuthFile);
  }

  // Env password always overrides claimed fallback
  const envSvc = new OperatorAuthService({
    envPassword: 'env-master-password',
    sessionSecret: secret,
    storePath: path.join(os.tmpdir(), 'unused-op-auth.json'),
  });
  assert.equal(envSvc.getStatus().source, 'ENV');
  assert.equal(envSvc.login('env-master-password', '9.9.9.9').ok, true);
  assert.equal(envSvc.login('anything-else', '9.9.9.9').ok, false);

  // Stripe webhook HMAC-SHA256 verification + timestamp replay protection
  const rawBody = JSON.stringify({ id: 'evt_test', type: 'checkout.session.completed' });
  const whSecret = 'whsec_test_signing_key';
  const nowSec = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', whSecret).update(`${nowSec}.${rawBody}`).digest('hex');
  assert.equal(verifyStripeSignature({ rawBody, signatureHeader: `t=${nowSec},v1=${sig}`, webhookSecret: whSecret }), true);
  assert.equal(verifyStripeSignature({ rawBody: rawBody + ' ', signatureHeader: `t=${nowSec},v1=${sig}`, webhookSecret: whSecret }), false);
  const oldSec = nowSec - 600;
  const oldSig = crypto.createHmac('sha256', whSecret).update(`${oldSec}.${rawBody}`).digest('hex');
  assert.equal(verifyStripeSignature({ rawBody, signatureHeader: `t=${oldSec},v1=${oldSig}`, webhookSecret: whSecret }), false);

  // Rate limiter
  const lim = new SlidingWindowLimiter(2, 1000);
  assert.equal(lim.allow('ip1', 100), true);
  assert.equal(lim.allow('ip1', 200), true);
  assert.equal(lim.allow('ip1', 300), false);
  assert.equal(lim.allow('ip1', 1200), true);
});

test('summarizeStripeBilling computes card vs Solana USDC fees, plan payouts, and filters non-Stripe ledger rows', () => {
  const result = summarizeStripeBilling({
    stripeSecretConfigured: true,
    stripeWebhookConfigured: false,
    publicBaseUrl: 'https://api.example.com',
    usdcTreasuryPubkey: '11111111111111111111111111111111',
    tenants: [
      {
        id: 'ten_1',
        name: 'Alpha Bot',
        tier: 'FOUNDING_BETA',
        credits_remaining: 100000,
        credits_used_month: 0,
        monthly_price_usd: 29,
        byok_encrypted_slots: [],
        created_at_ms: 1000,
      },
      {
        id: 'ten_2',
        name: 'Beta Desk',
        tier: 'STARTER',
        credits_remaining: 15000,
        credits_used_month: 0,
        monthly_price_usd: 0,
        byok_encrypted_slots: [],
        created_at_ms: 2000,
      },
    ],
    ledger: [
      {
        id: 'l1',
        tenant_id: 'ten_1',
        delta_credits: 100000,
        reason: 'Stripe CARD Founding Beta ($29)',
        payment_ref: 'cs_test_card_1',
        created_at_ms: 5000,
      },
      {
        id: 'l2',
        tenant_id: 'ten_2',
        delta_credits: 15000,
        reason: 'Stripe SOLANA_USDC Starter Credit Pack ($10)',
        payment_ref: 'cs_test_usdc_2',
        created_at_ms: 6000,
      },
      {
        id: 'l3',
        tenant_id: 'ten_2',
        delta_credits: -3,
        reason: 'GET /api/v1/tokens/mint/intelligence',
        payment_ref: 'req_123',
        created_at_ms: 7000,
      },
    ],
  });

  assert.equal(result.stripeSecretConfigured, true);
  assert.equal(result.stripeWebhookConfigured, false);
  assert.equal(result.webhookPath, '/api/public/webhooks/stripe');
  assert.equal(result.plans.length, 3);

  const starter = result.plans.find((p) => p.id === 'starter_10')!;
  assert.equal(starter.cardFeeUsd, 0.59);
  assert.equal(starter.cardNetUsd, 9.41);
  assert.equal(starter.stripeUsdcFeeUsd, 0.15);
  assert.equal(starter.stripeUsdcNetUsd, 9.85);
  assert.equal(starter.directUsdcNetUsd, 10);

  assert.equal(result.totals.totalOrders, 2);
  assert.equal(result.totals.cardCount, 1);
  assert.equal(result.totals.usdcCount, 1);
  assert.equal(result.totals.totalStripeSalesUsd, 39);
  // Card $29 fee: 0.841 + 0.30 = 1.14; USDC $10 fee: 0.15 => total 1.29
  assert.equal(result.totals.estimatedStripeFeesUsd, 1.29);
  assert.equal(result.totals.estimatedNetUsd, 37.71);
  assert.equal(result.recentTransactions[0].tenant_name, 'Beta Desk');
  assert.equal(result.recentTransactions[0].method, 'SOLANA_USDC');
});

test('validateStripePaymentLink accepts buy.stripe.com URLs, rejects secret keys and foreign domains, and persists cleanly', () => {
  assert.deepEqual(validateStripePaymentLink(''), { ok: true, value: '' });
  assert.deepEqual(
    validateStripePaymentLink('https://buy.stripe.com/test_abc123456?prefilled_email=a@b.com'),
    { ok: true, value: 'https://buy.stripe.com/test_abc123456' }
  );
  assert.equal(validateStripePaymentLink('sk_live_1234567890').ok, false);
  assert.equal(validateStripePaymentLink('whsec_1234567890').ok, false);
  assert.equal(validateStripePaymentLink('http://buy.stripe.com/abc12345').ok, false);
  assert.equal(validateStripePaymentLink('https://evil.example.com/abc12345').ok, false);
  assert.equal(validateStripePaymentLink('https://buy.stripe.com/').ok, false);

  const tmpLinks = path.join(os.tmpdir(), `solmesh-paylinks-${Date.now()}.json`);
  try {
    const bad = saveStripePaymentLinks({ starter_10: 'sk_test_nope' }, tmpLinks);
    assert.equal(bad.ok, false);
    assert.equal(fs.existsSync(tmpLinks), false);

    const good = saveStripePaymentLinks(
      {
        starter_10: 'https://buy.stripe.com/starter123',
        founding_29: 'https://buy.stripe.com/founding456',
        growth_50: '',
      },
      tmpLinks
    );
    assert.equal(good.ok, true);
    const loaded = loadStripePaymentLinks(tmpLinks);
    assert.equal(loaded.starter_10, 'https://buy.stripe.com/starter123');
    assert.equal(loaded.founding_29, 'https://buy.stripe.com/founding456');
    assert.equal(loaded.growth_50, '');
  } finally {
    if (fs.existsSync(tmpLinks)) fs.unlinkSync(tmpLinks);
  }
});

test('RuntimeVaultManager preserves all RPC nodes, public fallbacks, channel secrets, payment links, and normalized IDs without duplicates', () => {
  const vault = new RuntimeVaultManager();
  vault.setSecret({
    id: 'helius primary/us',
    label: 'Helius Primary US',
    catalogId: 'helius',
    url: 'https://mainnet.helius-rpc.com/?api-key=rpc_secret_alpha_111',
    headers: { 'x-api-key': 'hdr_secret_beta_222' },
    providerConfig: {
      id: 'helius primary/us',
      label: 'Helius Primary US',
      role: 'PRIMARY_READ',
      rpsLimit: 100,
      isPublicDiagnosticOnly: false,
    },
  });
  vault.setSecret({
    id: 'rpc-9-public',
    label: 'PublicNode Backup',
    catalogId: 'dedicated-custom',
    url: 'https://solana-rpc.publicnode.com',
    providerConfig: {
      id: 'rpc-9-public',
      label: 'PublicNode Backup',
      role: 'FAILOVER_BURST',
      rpsLimit: 10,
      isPublicDiagnosticOnly: true,
    },
  });

  const extraEntries = [
    {
      id: 'helius primary/us', // Duplicate raw ID should merge cleanly, not duplicate
      label: 'Helius Primary US',
      catalogId: 'helius',
      url: 'https://mainnet.helius-rpc.com/?api-key=rpc_secret_alpha_111',
      providerConfig: {
        id: 'helius-primary-us',
        label: 'Helius Primary US',
        role: 'PRIMARY_READ' as const,
        rpsLimit: 150,
        isPublicDiagnosticOnly: false,
      },
    },
    {
      id: 'rpc-1-digital-energy',
      label: 'Digital Energy Primary',
      catalogId: 'digital-energy',
      url: 'https://rpc.digitalenergy.io/?key=de_secret_gamma_333',
      providerConfig: {
        id: 'rpc-1-digital-energy',
        label: 'Digital Energy Primary',
        role: 'PRIMARY_READ' as const,
        rpsLimit: 80,
        isPublicDiagnosticOnly: false,
      },
    },
  ];

  const backup = vault.exportBackup(
    'vault-pass-strong-99',
    {
      channelSecrets: {
        'rpc-1-digital-energy': 'https://rpc.digitalenergy.io/?key=de_secret_gamma_333',
        'onchain-birdeye': 'bd_secret_delta_444',
        'dex-rugcheck': 'rc_secret_eps_555',
      },
      paymentLinks: {
        starter_10: 'https://buy.stripe.com/test_starter_10',
        founding_29: 'https://buy.stripe.com/test_founding_29',
        growth_50: '',
      },
    },
    extraEntries
  );

  assert.equal(normalizeVaultEntryId('helius primary/us'), 'helius-primary-us');
  assert.equal(backup.sealedCount, 3);
  assert.equal(backup.commercialNodeCount, 2);
  assert.equal(backup.publicFallbackCount, 1);
  assert.equal(backup.channelSecretCount, 3);
  assert.equal(backup.includesPaymentLinks, true);
  assert.deepEqual(backup.exportedProviderLabels, [
    'Helius Primary US',
    'PublicNode Backup',
    'Digital Energy Primary',
  ]);
  assert.deepEqual(backup.exportedChannelIds, [
    'rpc-1-digital-energy',
    'onchain-birdeye',
    'dex-rugcheck',
  ]);

  // Manifest must never leak raw URLs or API keys outside ciphertextHex
  const outerWithoutCipher = JSON.stringify({ ...backup, ciphertextHex: '' });
  assert.ok(!outerWithoutCipher.includes('rpc_secret_alpha_111'));
  assert.ok(!outerWithoutCipher.includes('hdr_secret_beta_222'));
  assert.ok(!outerWithoutCipher.includes('de_secret_gamma_333'));
  assert.ok(!outerWithoutCipher.includes('bd_secret_delta_444'));
  assert.ok(!outerWithoutCipher.includes('rc_secret_eps_555'));

  // Import into a brand-new vault and verify exact restoration + no duplicates on re-export
  const restoredVault = new RuntimeVaultManager();
  const bundle = restoredVault.importFullBackup(backup, 'vault-pass-strong-99');
  assert.equal(bundle.entries.length, 3);
  const heliusRestored = bundle.entries.find((e) => e.id === 'helius-primary-us')!;
  assert.equal(heliusRestored.url, 'https://mainnet.helius-rpc.com/?api-key=rpc_secret_alpha_111');
  assert.equal(heliusRestored.headers?.['x-api-key'], 'hdr_secret_beta_222');
  assert.equal(heliusRestored.providerConfig?.rpsLimit, 150);
  assert.equal(bundle.channelSecrets?.['onchain-birdeye'], 'bd_secret_delta_444');
  assert.equal(bundle.paymentLinks?.starter_10, 'https://buy.stripe.com/test_starter_10');

  const reExport = restoredVault.exportBackup('vault-pass-strong-99');
  assert.equal(reExport.sealedCount, 3);
});

test('runtime channel secrets persist encrypted at rest and survive memory wipes', () => {
  const tmpSecrets = path.join(os.tmpdir(), `solmesh-ch-secrets-${Date.now()}.json`);
  try {
    clearRuntimeChannelSecretsInMemory();
    const r1 = setRuntimeChannelSecret('onchain-birdeye', 'bd_persist_test_777', {
      persist: true,
      storePath: tmpSecrets,
    });
    const r2 = setRuntimeChannelSecret('rpc-1-digital-energy', 'https://rpc.digitalenergy.io/?k=de_persist_888', {
      persist: true,
      storePath: tmpSecrets,
    });
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(getRuntimeChannelSecretCount(), 2);

    // On-disk JSON must never store plaintext secrets
    const rawDisk = fs.readFileSync(tmpSecrets, 'utf8');
    assert.ok(!rawDisk.includes('bd_persist_test_777'));
    assert.ok(!rawDisk.includes('de_persist_888'));

    // Simulate process restart (wipe RAM, re-hydrate from disk)
    clearRuntimeChannelSecretsInMemory();
    assert.equal(getRuntimeChannelSecretCount(), 0);
    const hydratedCount = hydrateRuntimeChannelSecrets(tmpSecrets);
    assert.equal(hydratedCount, 2);

    const exported = exportRuntimeChannelSecrets();
    assert.equal(exported['onchain-birdeye'], 'bd_persist_test_777');
    assert.equal(exported['rpc-1-digital-energy'], 'https://rpc.digitalenergy.io/?k=de_persist_888');

    // Deleting updates disk persistence cleanly
    assert.equal(deleteRuntimeChannelSecret('onchain-birdeye', { persist: true, storePath: tmpSecrets }), true);
    clearRuntimeChannelSecretsInMemory();
    assert.equal(hydrateRuntimeChannelSecrets(tmpSecrets), 1);
    assert.equal(exportRuntimeChannelSecrets()['onchain-birdeye'], undefined);
    assert.equal(
      exportRuntimeChannelSecrets()['rpc-1-digital-energy'],
      'https://rpc.digitalenergy.io/?k=de_persist_888'
    );
  } finally {
    clearRuntimeChannelSecretsInMemory();
    if (fs.existsSync(tmpSecrets)) fs.unlinkSync(tmpSecrets);
  }
});

test('validateSolanaReceivingWallet rejects private keys/seed phrases, persists alongside Stripe links, and round-trips in vault backup', () => {
  const validPubkey = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  assert.deepEqual(validateSolanaReceivingWallet(''), { ok: true, value: '' });
  assert.deepEqual(validateSolanaReceivingWallet(`  ${validPubkey}  `), {
    ok: true,
    value: validPubkey,
  });

  // Security rejections: seed phrase, JSON keypair, 88-char base58 private key, Stripe key, URL, invalid Base58
  assert.equal(
    validateSolanaReceivingWallet('abandon ability able about above absent absorb abstract absurd abuse access accident').ok,
    false
  );
  assert.equal(validateSolanaReceivingWallet('[12, 34, 56, 78, 90]').ok, false);
  assert.equal(validateSolanaReceivingWallet('5'.repeat(88)).ok, false);
  assert.equal(validateSolanaReceivingWallet('sk_live_1234567890abcdef').ok, false);
  assert.equal(validateSolanaReceivingWallet('https://solscan.io/account/abc').ok, false);
  assert.equal(validateSolanaReceivingWallet('0OIlInvalidBase58Chars111111111111111').ok, false);

  const tmpFile = path.join(os.tmpdir(), `solmesh-sol-wallet-${Date.now()}.json`);
  try {
    // Save Stripe link first, then Solana wallet — both must coexist
    assert.equal(
      saveStripePaymentLinks({ starter_10: 'https://buy.stripe.com/starter999' }, tmpFile).ok,
      true
    );
    const savedW = saveSolanaReceivingWallet(validPubkey, tmpFile);
    assert.equal(savedW.ok, true);
    assert.equal(loadSolanaReceivingWallet(tmpFile), validPubkey);
    assert.equal(loadStripePaymentLinks(tmpFile).starter_10, 'https://buy.stripe.com/starter999');

    // Saved wallet takes priority over env fallback
    const resolvedSaved = resolveUsdcTreasuryPubkey('11111111111111111111111111111111', tmpFile);
    assert.equal(resolvedSaved.address, validPubkey);
    assert.equal(resolvedSaved.source, 'SAVED_WALLET');

    // Updating Stripe links must preserve the saved Solana wallet
    assert.equal(
      saveStripePaymentLinks({ founding_29: 'https://buy.stripe.com/founding777' }, tmpFile).ok,
      true
    );
    assert.equal(loadSolanaReceivingWallet(tmpFile), validPubkey);

    // Clearing saved wallet falls back cleanly to env var
    assert.equal(saveSolanaReceivingWallet('', tmpFile).ok, true);
    const resolvedEnv = resolveUsdcTreasuryPubkey('11111111111111111111111111111111', tmpFile);
    assert.equal(resolvedEnv.address, '11111111111111111111111111111111');
    assert.equal(resolvedEnv.source, 'ENV');

    // Vault round-trip preserves solanaWalletAddress encrypted inside ciphertext
    const vault = new RuntimeVaultManager();
    const backup = vault.exportBackup('vault-sol-pass-12', {
      solanaWalletAddress: validPubkey,
    });
    assert.equal(backup.includesPaymentLinks, true);
    assert.ok(!JSON.stringify({ ...backup, ciphertextHex: '' }).includes(validPubkey));
    const bundle = unsealVaultBackupFull(backup, 'vault-sol-pass-12');
    assert.equal(bundle.solanaWalletAddress, validPubkey);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('SqliteRepository persists relational SQL data across restarts, migrates legacy JSON once, and cascades deletes safely', async () => {
  const base = path.join(os.tmpdir(), `solmesh-sqlite-test-${Date.now()}`);
  const dbPath = `${base}.db`;
  const legacyJson = `${base}-legacy.json`;

  // Seed a legacy JSON file to verify automatic one-time migration
  fs.writeFileSync(
    legacyJson,
    JSON.stringify({
      version: 1,
      routerConfig: { policy: 'LOWEST_LATENCY', maxSlotDrift: 2 },
      providers: [
        {
          config: {
            id: 'helius-migrated',
            label: 'Helius Migrated',
            catalogId: 'helius',
            role: 'PRIMARY_READ',
            billingModel: 'CREDITS',
            usdPerMillionUnits: 4.9,
            monthlyFixedUsd: 49,
            monthlyBudgetUnits: 10_000_000,
            hardBudgetCutoffPct: 85,
            rpsLimit: 100,
            priorityWeight: 95,
            region: 'us-east',
            tierLabel: 'Developer',
            enabled: true,
            isPublicDiagnosticOnly: false,
            blockedMethods: [],
          },
          encryptedSecretUrl: 'enc_url_abc',
          encryptedHeaders: null,
        },
      ],
      tenants: [
        {
          id: 'ten_migrated',
          name: 'Migrated Desk',
          tier: 'FOUNDING_BETA',
          credits_remaining: 5000,
          credits_used_month: 200,
          monthly_price_usd: 29,
          byok_encrypted_slots: [],
          created_at_ms: 1000,
        },
      ],
      apiKeys: [
        {
          key_id: 'key_mig_1',
          tenant_id: 'ten_migrated',
          tenant_name: 'Migrated Desk',
          key_prefix: 'sm_live_mig1',
          key_hash_sha256: 'hash_mig_1',
          allowed_chains: ['solana'],
          allowed_modules: ['sol:core'],
          rps_limit: 25,
          is_active: true,
          created_at_ms: 1000,
          last_used_ms: null,
        },
      ],
    }),
    'utf8'
  );

  try {
    const repo = new SqliteRepository(dbPath, legacyJson);
    assert.equal(repo.mode, 'SQLITE_LOCAL');
    await repo.init();

    // Verify migrated records exist in SQLite
    const cfg = await repo.getRouterConfig();
    assert.equal(cfg.policy, 'LOWEST_LATENCY');
    assert.equal((await repo.listProviders()).length, 1);
    assert.equal((await repo.getTenant('ten_migrated'))?.name, 'Migrated Desk');
    assert.equal((await repo.getApiKeyByHash('hash_mig_1'))?.key_id, 'key_mig_1');

    // Transactional credit adjustment + ledger append
    const nextCredits = await repo.adjustTenantCredits(
      'ten_migrated',
      -50,
      'API call',
      'req_sql_1'
    );
    assert.equal(nextCredits, 4950);
    const ledger = await repo.listCreditLedger('ten_migrated', 10);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].delta_credits, -50);

    // Idempotent canonical event insert
    const ev = {
      chain_id: 'solana',
      asset_id: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      source_module: 'sol:dex' as const,
      event_type: 'LIQUIDITY_SNAPSHOT' as const,
      slot: 483000100,
      block_time: 1797700000,
      signature: 'sig_sql_unique_1',
      instruction_index: 0,
      actor_wallet: 'wallet_1',
      amount_native: 12.5,
      amount_token: 1000,
      protocol_meta: { pool: 'raydium' },
    };
    assert.equal(await repo.insertCanonicalEvent(ev), true);
    assert.equal(await repo.insertCanonicalEvent(ev), false);

    // Parameterized lookup safely handles SQL injection attempt strings without error or leak
    const sqliLookup = await repo.getTenant("' OR '1'='1");
    assert.equal(sqliLookup, null);

    // Close and re-open to verify true on-disk SQLite durability
    await repo.close();
    const reopened = new SqliteRepository(dbPath, legacyJson);
    await reopened.init();
    assert.equal((await reopened.getTenant('ten_migrated'))?.credits_remaining, 4950);
    assert.equal((await reopened.getCounts()).events, 1);

    // Cascading delete removes tenant, its API keys, and ledger entries atomically
    assert.equal(await reopened.deleteTenant('ten_migrated'), true);
    assert.equal(await reopened.getTenant('ten_migrated'), null);
    assert.equal(await reopened.getApiKeyByHash('hash_mig_1'), null);
    assert.equal((await reopened.listCreditLedger('ten_migrated')).length, 0);

    await reopened.close();
  } finally {
    for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, legacyJson]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
});



