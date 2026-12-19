export type BillingModel =
  | 'CREDITS'
  | 'COMPUTE_UNITS'
  | 'REQUEST_UNITS'
  | 'REQUESTS'
  | 'DEDICATED_FLAT';

export type ProviderRole =
  | 'PRIMARY_READ'
  | 'HEAVY_INDEX'
  | 'ARCHIVE'
  | 'FAILOVER_BURST'
  | 'YELLOWSTONE_GRPC';

export type ProviderHealthStatus =
  | 'HEALTHY'
  | 'LAGGING'
  | 'DEGRADED'
  | 'CIRCUIT_OPEN'
  | 'BUDGET_EXHAUSTED'
  | 'UNCONFIGURED';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type RoutingPolicy =
  | 'SMART_BALANCED'
  | 'LOWEST_LATENCY'
  | 'CHEAPEST_PER_METHOD'
  | 'HEDGED_PARALLEL'
  | 'STRICT_PRIORITY';

export type PersistenceMode = 'POSTGRESQL' | 'SQLITE_LOCAL' | 'EMBEDDED_LOCAL';

export interface ProviderTierPreset {
  id: string;
  label: string;
  monthlyPriceUsd: number;
  monthlyBudgetUnits: number;
  rpsLimit: number;
  estimatedCostPerMillionUnitsUsd: number;
  bandwidthUsdPerGb?: number;
  notes?: string;
}

export interface ProviderCatalogEntry {
  id: string;
  name: string;
  shortName: string;
  billingModel: BillingModel;
  defaultMonthlyBudget: number;
  defaultRpsLimit: number;
  estimatedCostPerMillionUnitsUsd: number;
  bandwidthUsdPerGb?: number;
  estimatedBytesPerCall?: number;
  supportsWebSocket: boolean;
  supportsYellowstoneGrpc: boolean;
  supportsArchive: boolean;
  supportsGetProgramAccounts: boolean;
  supportsGetTokenAccountsByOwner: boolean;
  supportsStakedSend: boolean;
  endpointTemplate: string;
  methodWeights: Record<string, number>;
  tierPresets: ProviderTierPreset[];
  docsNote: string;
}

export interface RpcProviderConfig {
  id: string;
  label: string;
  catalogId: string;
  region: string;
  role: ProviderRole;
  billingModel: BillingModel;
  tierLabel: string;
  monthlyPriceUsd: number;
  monthlyBudgetUnits: number;
  usedUnitsMonth: number;
  usedBytesMonth: number;
  rpsLimit: number;
  estimatedCostPerMillionUnitsUsd: number;
  bandwidthUsdPerGb: number;
  priorityWeight: number;
  hardBudgetCutoffPct: number;
  allowedMethods: string[];
  blockedMethods: string[];
  methodWeightOverrides: Record<string, number>;
  enabled: boolean;
  isPublicDiagnosticOnly: boolean;
  maskedUrl: string;
  hasSecret: boolean;
  supportsWebSocket: boolean;
  supportsYellowstoneGrpc: boolean;
  supportsArchive: boolean;
  supportsGetProgramAccounts: boolean;
  supportsStakedSend: boolean;
  customHeadersKeys: string[];
  createdAtMs: number;
}

export interface RpcProviderTelemetry {
  id: string;
  label: string;
  catalogId: string;
  region: string;
  role: ProviderRole;
  healthStatus: ProviderHealthStatus;
  circuitState: CircuitState;
  currentSlot: number | null;
  slotDrift: number | null;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  lastLatencyMs: number | null;
  successRatePct: number;
  totalCalls: number;
  errorCount: number;
  http429Count: number;
  consecutiveFailures: number;
  nextProbeAtMs: number | null;
  lastProbedAtMs: number | null;
  lastError: string | null;
  version: string | null;
  healthRpcResult: string | null;
  usedUnitsMonth: number;
  monthlyBudgetUnits: number;
  quotaUtilizationPct: number;
  estimatedSpendUsdMonth: number;
  isPublicDiagnosticOnly: boolean;
  maskedUrl: string;
  enabled: boolean;
  billingModel: BillingModel;
  priorityWeight: number;
  hardBudgetCutoffPct: number;
}

export interface LatencyHistoryPoint {
  ts: number;
  label: string;
  byProvider: Record<string, number>;
  cacheHits: number;
  upstreamCalls: number;
  tipSlot: number;
}

export interface WaterfallEvent {
  id: string;
  timestampMs: number;
  source: 'INTERNAL' | 'CUSTOMER_V1' | 'BYOK' | 'PROBE' | 'INDEXER';
  method: string;
  providerId: string;
  providerLabel: string;
  slot: number | null;
  latencyMs: number;
  cacheStatus: 'HIT' | 'MISS' | 'PARTIAL' | 'BYPASS';
  unitsCost: number;
  estimatedUsdSaved: number;
  statusCode: number;
  error?: string;
}

export interface RouterConfig {
  policy: RoutingPolicy;
  maxSlotDrift: number;
  hedgeDelayMs: number;
  requestTimeoutMs: number;
  maxRetries: number;
  slotPollIntervalMs: number;
  reconcileIntervalMin: number;
  pumpDiscoveryEnabled: boolean;
  discoveryConcurrency: number;
}

export interface CacheStats {
  entries: number;
  hits: number;
  misses: number;
  bypasses: number;
  hitRatePct: number;
  estimatedUsdSaved: number;
  upstreamUnitsSaved: number;
}

export interface MeshSnapshot {
  tipSlot: number;
  medianSlot: number;
  syncedProviderCount: number;
  enabledProviderCount: number;
  routingConfig: RouterConfig;
  persistenceMode: PersistenceMode;
  vaultLocked: boolean;
  vaultSealedCount: number;
  vaultRecognizedConnectors: string[];
  pumpStreamStatus: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
  pumpEventsReceived: number;
  cacheStats: CacheStats;
  providers: RpcProviderTelemetry[];
  latencyHistory: LatencyHistoryPoint[];
  waterfall: WaterfallEvent[];
  monthlyUpstreamBurnUsd: number;
  monthlyMrrUsd: number;
  grossMarginPct: number;
  requestsPerMinute: number;
  activeErrorRatePct: number;
  hasCommercialProvider: boolean;
  serverTimeMs: number;
}

export interface VaultBackupPayload {
  format: 'trench-os-vault-backup';
  version: 1;
  cipherSuite: 'AES-256-GCM';
  kdf: 'scrypt';
  kdfParams: { N: number; r: number; p: number; saltHex: string };
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
  sealedCount: number;
  connectorIds: string[];
  exportedAtMs: number;
  includesRegistry?: boolean;
  includesRouterConfig?: boolean;
  includesChannelSecrets?: boolean;
  includesPaymentLinks?: boolean;
  registryCount?: number;
  channelSecretCount?: number;
  commercialNodeCount?: number;
  publicFallbackCount?: number;
  exportedProviderLabels?: string[];
  exportedChannelIds?: string[];
}

export interface CanonicalEvent {
  chain_id: string;
  asset_id: string;
  source_module: 'sol:launchpad' | 'sol:dex' | 'sol:core';
  event_type:
    | 'MINT_DISCOVERY'
    | 'MIGRATION'
    | 'LIQUIDITY_SNAPSHOT'
    | 'AUTHORITY_CHANGE'
    | 'SIGNAL_SPIKE';
  slot: number;
  block_time: number;
  signature: string;
  instruction_index: number;
  actor_wallet: string;
  amount_native: number;
  amount_token: number;
  protocol_meta: Record<string, unknown>;
}

export interface ScoreBreakdown {
  authoritySafety: number;
  authorityMax: number;
  holderDistribution: number;
  holderMax: number;
  deployerReputation: number;
  deployerMax: number;
  curveMomentum: number;
  curveMax: number;
  dataFreshness: number;
  freshnessMax: number;
  riskFlags: string[];
  sourcesUsed?: string[];
  forensicsPenalty?: number;
  liquiditySource?: string | null;
}

export interface HolderAccountSample {
  address: string;
  amount: string;
  uiAmount: number;
  pctOfSupply: number;
}

export type DeployerRiskTier = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL' | 'UNKNOWN';

export interface AssetIntelligence {
  chain_id: string;
  asset_id: string;
  symbol: string;
  name: string;
  decimals: number;
  total_supply: string;
  ui_supply: number;
  mint_authority: string | null;
  freeze_authority: string | null;
  mint_authority_revoked: boolean;
  freeze_authority_revoked: boolean;
  top10_holder_pct: number;
  top20_holder_pct: number;
  largest_holder_pct: number;
  hhi_index: number;
  holder_sample_count: number;
  top_holders: HolderAccountSample[];
  bonding_curve_pct: number | null;
  virtual_sol_reserves: number | null;
  virtual_token_reserves: number | null;
  implied_spot_price_sol: number | null;
  graduation_target_sol: number;
  deployer_wallet: string | null;
  deployer_prior_mints: number;
  deployer_risk_tier: DeployerRiskTier;
  composite_score: number;
  score_breakdown: ScoreBreakdown;
  slot_indexed: number;
  commitment: 'confirmed' | 'finalized';
  source_provider: string;
  updated_at_ms: number;
  protocol_meta: Record<string, unknown>;
}

export interface DeployerReputation {
  chain_id: string;
  wallet_address: string;
  first_seen_ms: number;
  total_mints_launched: number;
  migrated_count: number;
  flagged_rug_count: number;
  avg_initial_top10_pct: number;
  reputation_score: number;
  tags: string[];
  recent_mints: string[];
  recent_launch_timestamps_ms: number[];
}

export type TenantTier = 'FOUNDING_BETA' | 'STARTER' | 'PRO' | 'TEAM';

export interface CommercialTierSpec {
  id: TenantTier;
  name: string;
  monthlyPriceUsd: number;
  monthlyCredits: number;
  rpsLimit: number;
  allowedModules: string[];
  features: string[];
}

export interface CreditTopUpPack {
  id: string;
  label: string;
  priceUsd: number;
  credits: number;
}

export interface ByokSlotSummary {
  id: string;
  label: string;
  region: string;
  priorityWeight: number;
  maskedUrl: string;
  enabled: boolean;
  createdAtMs: number;
}

export interface ApiTenant {
  id: string;
  name: string;
  tier: TenantTier;
  credits_remaining: number;
  credits_used_month: number;
  monthly_price_usd: number;
  byok_slots: ByokSlotSummary[];
  created_at_ms: number;
}

export interface ApiKeySummary {
  key_id: string;
  tenant_id: string;
  tenant_name: string;
  key_prefix: string;
  allowed_chains: string[];
  allowed_modules: string[];
  rps_limit: number;
  is_active: boolean;
  created_at_ms: number;
  last_used_ms: number | null;
}

export interface CreditLedgerEntry {
  id: string;
  tenant_id: string;
  delta_credits: number;
  reason: string;
  payment_ref: string;
  created_at_ms: number;
}

export interface UsageLogEntry {
  id: string;
  tenant_id: string;
  key_id: string;
  endpoint: string;
  assets_queried: number;
  metrics_requested: string[];
  credit_cost: number;
  cache_status: 'HIT' | 'MISS' | 'PARTIAL' | 'BYPASS';
  upstream_provider: string;
  latency_ms: number;
  status_code: number;
  slot_served: number | null;
  timestamp_ms: number;
}

export interface WebhookSubscription {
  id: string;
  tenant_id: string;
  target_url: string;
  signing_secret_prefix: string;
  chain_id: string;
  asset_watchlist: string[];
  min_composite_score: number;
  require_mint_revoked: boolean;
  require_freeze_revoked: boolean;
  max_top10_pct: number;
  is_active: boolean;
  created_at_ms: number;
}

export interface WebhookDelivery {
  id: string;
  subscription_id: string;
  target_url: string;
  event_type: string;
  asset_id: string;
  status_code: number | null;
  success: boolean;
  attempts: number;
  latency_ms: number;
  signature_header: string;
  response_snippet: string;
  timestamp_ms: number;
}

export interface EconomicsSummary {
  monthlyMrrUsd: number;
  creditPackSalesUsd: number;
  totalRevenueUsd: number;
  upstreamRpcBurnUsd: number;
  infraBaselineUsd: number;
  stripeFeeEstimateUsd: number;
  usdcFeeEstimateUsd: number;
  grossMarginUsd: number;
  grossMarginPct: number;
  usdcGrossMarginPct: number;
  totalCreditsRemaining: number;
  totalCreditsUsedMonth: number;
  activeTenants: number;
  activeApiKeys: number;
  stripeEnabled: boolean;
  usdcTreasuryConfigured: boolean;
  stageRecommendation: {
    stage: 1 | 2 | 3;
    title: string;
    detail: string;
    triggerMetric: string;
  };
  coldStorageEstimate: {
    estimatedMb: number;
    r2MonthlyCostUsd: number;
    s3MonthlyCostUsd: number;
    eventsCount: number;
    assetsCount: number;
  };
  providerSpendBreakdown: Array<{
    providerId: string;
    label: string;
    billingModel: BillingModel;
    usedUnitsMonth: number;
    budgetUnits: number;
    spendUsd: number;
    monthlyFixedUsd: number;
  }>;
}

export interface StripeFeeSchedule {
  cardPct: number;
  cardFixedUsd: number;
  stripeUsdcPct: number;
  directUsdcPct: number;
}

export interface StripePlanPayout {
  id: string;
  label: string;
  mode: 'payment' | 'subscription';
  priceUsd: number;
  credits: number;
  rpsLimit: number;
  tier: TenantTier;
  description: string;
  cardFeeUsd: number;
  cardNetUsd: number;
  stripeUsdcFeeUsd: number;
  stripeUsdcNetUsd: number;
  directUsdcNetUsd: number;
}

export interface StripeLedgerTransaction {
  id: string;
  tenant_id: string;
  tenant_name: string;
  payment_ref: string;
  reason: string;
  method: 'CARD' | 'SOLANA_USDC' | 'UNKNOWN';
  amountUsd: number;
  estimatedFeeUsd: number;
  netUsd: number;
  delta_credits: number;
  created_at_ms: number;
}

export interface StripePaymentLinks {
  starter_10: string;
  founding_29: string;
  growth_50: string;
}

export interface StripeBillingSummary {
  stripeSecretConfigured: boolean;
  stripeWebhookConfigured: boolean;
  publicBaseUrl: string | null;
  usdcTreasuryPubkey: string | null;
  savedSolanaWallet?: string;
  usdcTreasurySource?: 'SAVED_WALLET' | 'ENV' | 'UNSET';
  webhookPath: string;
  webhookEvents: string[];
  stablecoinNote: string;
  feeSchedule: StripeFeeSchedule;
  plans: StripePlanPayout[];
  paymentLinks: StripePaymentLinks;
  totals: {
    totalStripeSalesUsd: number;
    estimatedStripeFeesUsd: number;
    estimatedNetUsd: number;
    cardCount: number;
    usdcCount: number;
    totalOrders: number;
  };
  recentTransactions: StripeLedgerTransaction[];
}

export type WsMessage =
  | { type: 'snapshot'; data: MeshSnapshot }
  | { type: 'waterfall'; data: WaterfallEvent }
  | { type: 'asset'; data: AssetIntelligence }
  | { type: 'webhook_delivery'; data: WebhookDelivery }
  | { type: 'pump_status'; data: { status: MeshSnapshot['pumpStreamStatus']; eventsReceived: number } };

export type DataSourceRuntimeStatus =
  | 'ACTIVE_PUBLIC'
  | 'ENV_CONFIGURED'
  | 'VAULT_SEALED'
  | 'LOCKED_ENV_MISSING'
  | 'UNCONFIGURED';

export interface DataSourceStatusRecord {
  id: string;
  category: string;
  name: string;
  envVar?: string;
  endpoint: string;
  authMode: string;
  preWiredPublic: boolean;
  lockedEnvOnly: boolean;
  usedInScoring: boolean;
  formulationRole: string;
  formulationNote: string;
  slotIndex?: number;
  catalogId?: string;
  status: DataSourceRuntimeStatus;
  maskedHint: string | null;
  lastProbeOk: boolean | null;
  lastProbeMs: number | null;
  lastProbeError: string | null;
  lastProbedAtMs: number | null;
  lastProbeSummary: string | null;
}

export interface ExternalEnrichmentSignals {
  symbol?: string | null;
  name?: string | null;
  dexScreener: {
    ok: boolean;
    pairCount: number;
    liquidityUsd: number;
    volume24hUsd: number;
    priceUsd: number | null;
    priceChange24hPct: number | null;
    topDex: string | null;
    boostTotal: number;
  } | null;
  geckoTerminal: {
    ok: boolean;
    poolCount: number;
    reserveUsd: number;
    volume24hUsd: number;
    buys24h: number;
    sells24h: number;
  } | null;
  raydiumV3: {
    ok: boolean;
    poolCount: number;
    topPoolTvlUsd: number;
    topPoolType: string | null;
  } | null;
  rugCheck: {
    ok: boolean;
    score: number | null;
    scoreNormalized: number | null;
    rugged: boolean;
    riskCount: number;
    riskNames: string[];
  } | null;
  goPlus: {
    ok: boolean;
    mintable: boolean | null;
    freezable: boolean | null;
    closable: boolean | null;
    metadataMutable: boolean | null;
    riskFlags: string[];
  } | null;
  jupiterPrice: {
    ok: boolean;
    priceUsd: number | null;
  } | null;
  sourcesConsulted: string[];
  sourcesSucceeded: string[];
  fetchedAtMs: number;
}

export interface DiscoveredMintItem {
  mint: string;
  symbol?: string;
  name?: string;
  sourceId: string;
  sourceName: string;
  metricLabel?: string;
  score?: number | null;
  url?: string;
  timestampMs: number;
}

export interface DiscoveryFeedResult {
  id: string;
  name: string;
  endpoint: string;
  ok: boolean;
  latencyMs: number;
  itemCount: number;
  error: string | null;
  fetchedAtMs: number;
  items: DiscoveredMintItem[];
}

