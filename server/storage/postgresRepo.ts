import crypto from 'node:crypto';
import pg from 'pg';
import type {
  AssetIntelligence,
  CanonicalEvent,
  CreditLedgerEntry,
  DeployerReputation,
  RouterConfig,
  UsageLogEntry,
  WebhookDelivery,
} from '../../shared/types';
import type {
  StorageRepository,
  StoredApiKeyRecord,
  StoredProviderRecord,
  StoredTenantRecord,
  StoredWebhookSubscription,
} from './repository';

const { Pool } = pg;

const DEFAULT_ROUTER_CONFIG: RouterConfig = {
  policy: 'SMART_BALANCED',
  maxSlotDrift: 6,
  hedgeDelayMs: 180,
  requestTimeoutMs: 4000,
  maxRetries: 3,
  slotPollIntervalMs: 5000,
  reconcileIntervalMin: 15,
  pumpDiscoveryEnabled: false,
  discoveryConcurrency: 3,
};

const DDL_MIGRATIONS = `
CREATE TABLE IF NOT EXISTS solmesh_router_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config_json JSONB NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS solmesh_providers (
  id TEXT PRIMARY KEY,
  config_json JSONB NOT NULL,
  encrypted_secret_url TEXT,
  encrypted_headers TEXT,
  updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS canonical_events (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  asset_id TEXT NOT NULL,
  source_module TEXT NOT NULL,
  event_type TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT NOT NULL,
  signature TEXT NOT NULL,
  instruction_index INTEGER NOT NULL,
  actor_wallet TEXT NOT NULL,
  amount_native DOUBLE PRECISION NOT NULL DEFAULT 0,
  amount_token DOUBLE PRECISION NOT NULL DEFAULT 0,
  protocol_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (chain_id, slot, signature, instruction_index)
);
CREATE INDEX IF NOT EXISTS idx_canonical_events_asset ON canonical_events (chain_id, asset_id, slot DESC);

CREATE TABLE IF NOT EXISTS asset_intelligence (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  asset_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  decimals INTEGER NOT NULL,
  total_supply TEXT NOT NULL,
  mint_authority_revoked BOOLEAN NOT NULL,
  freeze_authority_revoked BOOLEAN NOT NULL,
  top10_holder_pct DOUBLE PRECISION NOT NULL,
  top20_holder_pct DOUBLE PRECISION NOT NULL,
  largest_holder_pct DOUBLE PRECISION NOT NULL,
  holder_sample_count INTEGER NOT NULL,
  bonding_curve_pct DOUBLE PRECISION,
  virtual_sol_reserves DOUBLE PRECISION,
  virtual_token_reserves DOUBLE PRECISION,
  graduation_target_sol DOUBLE PRECISION NOT NULL DEFAULT 85,
  deployer_wallet TEXT,
  deployer_prior_mints INTEGER NOT NULL DEFAULT 0,
  deployer_risk_tier TEXT NOT NULL,
  composite_score INTEGER NOT NULL,
  score_breakdown JSONB NOT NULL,
  slot_indexed BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  protocol_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_json JSONB NOT NULL,
  PRIMARY KEY (chain_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_asset_intel_score ON asset_intelligence (composite_score DESC, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS deployer_reputation (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  wallet_address TEXT NOT NULL,
  first_seen_ms BIGINT NOT NULL,
  total_mints_launched INTEGER NOT NULL,
  migrated_count INTEGER NOT NULL,
  flagged_rug_count INTEGER NOT NULL,
  avg_initial_top10_pct DOUBLE PRECISION NOT NULL,
  reputation_score INTEGER NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload_json JSONB NOT NULL,
  PRIMARY KEY (chain_id, wallet_address)
);

CREATE TABLE IF NOT EXISTS api_tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tier TEXT NOT NULL,
  credits_remaining BIGINT NOT NULL,
  credits_used_month BIGINT NOT NULL,
  monthly_price_usd DOUBLE PRECISION NOT NULL,
  byok_encrypted_slots JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES api_tenants(id) ON DELETE CASCADE,
  tenant_name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash_sha256 TEXT UNIQUE NOT NULL,
  allowed_chains JSONB NOT NULL DEFAULT '["solana"]'::jsonb,
  allowed_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  rps_limit INTEGER NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at_ms BIGINT NOT NULL,
  last_used_ms BIGINT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys (key_hash_sha256);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  delta_credits BIGINT NOT NULL,
  reason TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  assets_queried INTEGER NOT NULL,
  metrics_requested JSONB NOT NULL DEFAULT '[]'::jsonb,
  credit_cost INTEGER NOT NULL,
  cache_status TEXT NOT NULL,
  upstream_provider TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  status_code INTEGER NOT NULL,
  slot_served BIGINT,
  timestamp_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_logs_ts ON usage_logs (timestamp_ms DESC);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  target_url TEXT NOT NULL,
  signing_secret_prefix TEXT NOT NULL,
  signing_secret_encrypted TEXT NOT NULL,
  chain_id TEXT NOT NULL DEFAULT 'solana',
  asset_watchlist JSONB NOT NULL DEFAULT '[]'::jsonb,
  min_composite_score INTEGER NOT NULL DEFAULT 0,
  require_mint_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  require_freeze_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  max_top10_pct DOUBLE PRECISION NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  target_url TEXT NOT NULL,
  event_type TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  status_code INTEGER,
  success BOOLEAN NOT NULL,
  attempts INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  signature_header TEXT NOT NULL,
  response_snippet TEXT NOT NULL,
  timestamp_ms BIGINT NOT NULL
);
`;

export class PostgresRepository implements StorageRepository {
  readonly mode = 'POSTGRESQL' as const;
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 12,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  async init(): Promise<void> {
    await this.pool.query(DDL_MIGRATIONS);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async getRouterConfig(): Promise<RouterConfig> {
    const res = await this.pool.query(
      'SELECT config_json FROM solmesh_router_config WHERE id = 1'
    );
    if (res.rowCount === 0) return { ...DEFAULT_ROUTER_CONFIG };
    return { ...DEFAULT_ROUTER_CONFIG, ...(res.rows[0].config_json as RouterConfig) };
  }

  async saveRouterConfig(cfg: RouterConfig): Promise<void> {
    await this.pool.query(
      `INSERT INTO solmesh_router_config (id, config_json, updated_at_ms)
       VALUES (1, $1::jsonb, $2)
       ON CONFLICT (id) DO UPDATE SET config_json = EXCLUDED.config_json, updated_at_ms = EXCLUDED.updated_at_ms`,
      [JSON.stringify(cfg), Date.now()]
    );
  }

  async listProviders(): Promise<StoredProviderRecord[]> {
    const res = await this.pool.query(
      'SELECT config_json, encrypted_secret_url, encrypted_headers FROM solmesh_providers ORDER BY updated_at_ms ASC'
    );
    return res.rows.map((r) => ({
      config: r.config_json,
      encryptedSecretUrl: r.encrypted_secret_url,
      encryptedHeaders: r.encrypted_headers,
    }));
  }

  async upsertProvider(record: StoredProviderRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO solmesh_providers (id, config_json, encrypted_secret_url, encrypted_headers, updated_at_ms)
       VALUES ($1, $2::jsonb, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET
         config_json = EXCLUDED.config_json,
         encrypted_secret_url = EXCLUDED.encrypted_secret_url,
         encrypted_headers = EXCLUDED.encrypted_headers,
         updated_at_ms = EXCLUDED.updated_at_ms`,
      [
        record.config.id,
        JSON.stringify(record.config),
        record.encryptedSecretUrl,
        record.encryptedHeaders,
        Date.now(),
      ]
    );
  }

  async deleteProvider(id: string): Promise<void> {
    await this.pool.query('DELETE FROM solmesh_providers WHERE id = $1', [id]);
  }

  async insertCanonicalEvent(e: CanonicalEvent): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO canonical_events
       (chain_id, asset_id, source_module, event_type, slot, block_time, signature, instruction_index, actor_wallet, amount_native, amount_token, protocol_meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
       ON CONFLICT (chain_id, slot, signature, instruction_index) DO NOTHING`,
      [
        e.chain_id,
        e.asset_id,
        e.source_module,
        e.event_type,
        e.slot,
        e.block_time,
        e.signature,
        e.instruction_index,
        e.actor_wallet,
        e.amount_native,
        e.amount_token,
        JSON.stringify(e.protocol_meta || {}),
      ]
    );
    return (res.rowCount || 0) > 0;
  }

  async listCanonicalEvents(limit = 250): Promise<CanonicalEvent[]> {
    const res = await this.pool.query(
      'SELECT * FROM canonical_events ORDER BY slot DESC, block_time DESC LIMIT $1',
      [limit]
    );
    return res.rows.map((r) => ({
      chain_id: r.chain_id,
      asset_id: r.asset_id,
      source_module: r.source_module,
      event_type: r.event_type,
      slot: Number(r.slot),
      block_time: Number(r.block_time),
      signature: r.signature,
      instruction_index: Number(r.instruction_index),
      actor_wallet: r.actor_wallet,
      amount_native: Number(r.amount_native),
      amount_token: Number(r.amount_token),
      protocol_meta: r.protocol_meta || {},
    }));
  }

  async upsertAssetIntelligence(a: AssetIntelligence): Promise<void> {
    await this.pool.query(
      `INSERT INTO asset_intelligence
       (chain_id, asset_id, symbol, name, decimals, total_supply, mint_authority_revoked, freeze_authority_revoked,
        top10_holder_pct, top20_holder_pct, largest_holder_pct, holder_sample_count,
        bonding_curve_pct, virtual_sol_reserves, virtual_token_reserves, graduation_target_sol,
        deployer_wallet, deployer_prior_mints, deployer_risk_tier, composite_score, score_breakdown,
        slot_indexed, updated_at_ms, protocol_meta, payload_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22,$23,$24::jsonb,$25::jsonb)
       ON CONFLICT (chain_id, asset_id) DO UPDATE SET
         symbol = EXCLUDED.symbol,
         name = EXCLUDED.name,
         mint_authority_revoked = EXCLUDED.mint_authority_revoked,
         freeze_authority_revoked = EXCLUDED.freeze_authority_revoked,
         top10_holder_pct = EXCLUDED.top10_holder_pct,
         top20_holder_pct = EXCLUDED.top20_holder_pct,
         largest_holder_pct = EXCLUDED.largest_holder_pct,
         holder_sample_count = EXCLUDED.holder_sample_count,
         bonding_curve_pct = EXCLUDED.bonding_curve_pct,
         virtual_sol_reserves = EXCLUDED.virtual_sol_reserves,
         virtual_token_reserves = EXCLUDED.virtual_token_reserves,
         deployer_wallet = EXCLUDED.deployer_wallet,
         deployer_prior_mints = EXCLUDED.deployer_prior_mints,
         deployer_risk_tier = EXCLUDED.deployer_risk_tier,
         composite_score = EXCLUDED.composite_score,
         score_breakdown = EXCLUDED.score_breakdown,
         slot_indexed = EXCLUDED.slot_indexed,
         updated_at_ms = EXCLUDED.updated_at_ms,
         protocol_meta = EXCLUDED.protocol_meta,
         payload_json = EXCLUDED.payload_json`,
      [
        a.chain_id,
        a.asset_id,
        a.symbol,
        a.name,
        a.decimals,
        a.total_supply,
        a.mint_authority_revoked,
        a.freeze_authority_revoked,
        a.top10_holder_pct,
        a.top20_holder_pct,
        a.largest_holder_pct,
        a.holder_sample_count,
        a.bonding_curve_pct,
        a.virtual_sol_reserves,
        a.virtual_token_reserves,
        a.graduation_target_sol,
        a.deployer_wallet,
        a.deployer_prior_mints,
        a.deployer_risk_tier,
        a.composite_score,
        JSON.stringify(a.score_breakdown),
        a.slot_indexed,
        a.updated_at_ms,
        JSON.stringify(a.protocol_meta || {}),
        JSON.stringify(a),
      ]
    );
  }

  async getAssetIntelligence(chainId: string, assetId: string): Promise<AssetIntelligence | null> {
    const res = await this.pool.query(
      'SELECT payload_json FROM asset_intelligence WHERE chain_id = $1 AND asset_id = $2',
      [chainId, assetId]
    );
    return res.rowCount ? (res.rows[0].payload_json as AssetIntelligence) : null;
  }

  async listAssetIntelligence(filters?: {
    minScore?: number;
    mintRevokedOnly?: boolean;
    limit?: number;
  }): Promise<AssetIntelligence[]> {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (filters?.minScore !== undefined) {
      params.push(filters.minScore);
      clauses.push(`composite_score >= $${params.length}`);
    }
    if (filters?.mintRevokedOnly) {
      clauses.push('mint_authority_revoked = TRUE');
    }
    params.push(filters?.limit ?? 200);
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT payload_json FROM asset_intelligence ${where} ORDER BY updated_at_ms DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => r.payload_json as AssetIntelligence);
  }

  async upsertDeployerReputation(rep: DeployerReputation): Promise<void> {
    await this.pool.query(
      `INSERT INTO deployer_reputation
       (chain_id, wallet_address, first_seen_ms, total_mints_launched, migrated_count, flagged_rug_count, avg_initial_top10_pct, reputation_score, tags, payload_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)
       ON CONFLICT (chain_id, wallet_address) DO UPDATE SET
         total_mints_launched = EXCLUDED.total_mints_launched,
         migrated_count = EXCLUDED.migrated_count,
         flagged_rug_count = EXCLUDED.flagged_rug_count,
         avg_initial_top10_pct = EXCLUDED.avg_initial_top10_pct,
         reputation_score = EXCLUDED.reputation_score,
         tags = EXCLUDED.tags,
         payload_json = EXCLUDED.payload_json`,
      [
        rep.chain_id,
        rep.wallet_address,
        rep.first_seen_ms,
        rep.total_mints_launched,
        rep.migrated_count,
        rep.flagged_rug_count,
        rep.avg_initial_top10_pct,
        rep.reputation_score,
        JSON.stringify(rep.tags),
        JSON.stringify(rep),
      ]
    );
  }

  async getDeployerReputation(chainId: string, wallet: string): Promise<DeployerReputation | null> {
    const res = await this.pool.query(
      'SELECT payload_json FROM deployer_reputation WHERE chain_id = $1 AND wallet_address = $2',
      [chainId, wallet]
    );
    return res.rowCount ? (res.rows[0].payload_json as DeployerReputation) : null;
  }

  async listDeployerReputations(limit = 100): Promise<DeployerReputation[]> {
    const res = await this.pool.query(
      'SELECT payload_json FROM deployer_reputation ORDER BY total_mints_launched DESC LIMIT $1',
      [limit]
    );
    return res.rows.map((r) => r.payload_json as DeployerReputation);
  }

  async listTenants(): Promise<StoredTenantRecord[]> {
    const res = await this.pool.query('SELECT * FROM api_tenants ORDER BY created_at_ms DESC');
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      tier: r.tier,
      credits_remaining: Number(r.credits_remaining),
      credits_used_month: Number(r.credits_used_month),
      monthly_price_usd: Number(r.monthly_price_usd),
      byok_encrypted_slots: r.byok_encrypted_slots || [],
      created_at_ms: Number(r.created_at_ms),
    }));
  }

  async getTenant(id: string): Promise<StoredTenantRecord | null> {
    const res = await this.pool.query('SELECT * FROM api_tenants WHERE id = $1', [id]);
    if (!res.rowCount) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      name: r.name,
      tier: r.tier,
      credits_remaining: Number(r.credits_remaining),
      credits_used_month: Number(r.credits_used_month),
      monthly_price_usd: Number(r.monthly_price_usd),
      byok_encrypted_slots: r.byok_encrypted_slots || [],
      created_at_ms: Number(r.created_at_ms),
    };
  }

  async upsertTenant(t: StoredTenantRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO api_tenants
       (id, name, tier, credits_remaining, credits_used_month, monthly_price_usd, byok_encrypted_slots, created_at_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         tier = EXCLUDED.tier,
         credits_remaining = EXCLUDED.credits_remaining,
         credits_used_month = EXCLUDED.credits_used_month,
         monthly_price_usd = EXCLUDED.monthly_price_usd,
         byok_encrypted_slots = EXCLUDED.byok_encrypted_slots`,
      [
        t.id,
        t.name,
        t.tier,
        t.credits_remaining,
        t.credits_used_month,
        t.monthly_price_usd,
        JSON.stringify(t.byok_encrypted_slots || []),
        t.created_at_ms,
      ]
    );
  }

  async deleteTenant(id: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM webhook_subscriptions WHERE tenant_id = $1', [id]);
      await client.query('DELETE FROM credit_ledger WHERE tenant_id = $1', [id]);
      // api_keys rows cascade via REFERENCES api_tenants(id) ON DELETE CASCADE
      const del = await client.query('DELETE FROM api_tenants WHERE id = $1', [id]);
      await client.query('COMMIT');
      return (del.rowCount || 0) > 0;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async adjustTenantCredits(
    tenantId: string,
    delta: number,
    reason: string,
    paymentRef: string
  ): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const usedDelta = delta < 0 ? Math.abs(delta) : 0;
      const upd = await client.query(
        `UPDATE api_tenants
         SET credits_remaining = GREATEST(0, credits_remaining + $2),
             credits_used_month = credits_used_month + $3
         WHERE id = $1
         RETURNING credits_remaining`,
        [tenantId, delta, usedDelta]
      );
      if (!upd.rowCount) throw new Error('Tenant not found');
      await client.query(
        `INSERT INTO credit_ledger (id, tenant_id, delta_credits, reason, payment_ref, created_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [`cl_${crypto.randomUUID().slice(0, 12)}`, tenantId, delta, reason, paymentRef, Date.now()]
      );
      await client.query('COMMIT');
      return Number(upd.rows[0].credits_remaining);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async listApiKeys(tenantId?: string): Promise<StoredApiKeyRecord[]> {
    const res = tenantId
      ? await this.pool.query(
          'SELECT * FROM api_keys WHERE tenant_id = $1 ORDER BY created_at_ms DESC',
          [tenantId]
        )
      : await this.pool.query('SELECT * FROM api_keys ORDER BY created_at_ms DESC');
    return res.rows.map((r) => ({
      key_id: r.key_id,
      tenant_id: r.tenant_id,
      tenant_name: r.tenant_name,
      key_prefix: r.key_prefix,
      key_hash_sha256: r.key_hash_sha256,
      allowed_chains: r.allowed_chains || ['solana'],
      allowed_modules: r.allowed_modules || [],
      rps_limit: Number(r.rps_limit),
      is_active: Boolean(r.is_active),
      created_at_ms: Number(r.created_at_ms),
      last_used_ms: r.last_used_ms ? Number(r.last_used_ms) : null,
    }));
  }

  async getApiKeyByHash(hash: string): Promise<StoredApiKeyRecord | null> {
    const res = await this.pool.query('SELECT * FROM api_keys WHERE key_hash_sha256 = $1', [hash]);
    if (!res.rowCount) return null;
    const r = res.rows[0];
    return {
      key_id: r.key_id,
      tenant_id: r.tenant_id,
      tenant_name: r.tenant_name,
      key_prefix: r.key_prefix,
      key_hash_sha256: r.key_hash_sha256,
      allowed_chains: r.allowed_chains || ['solana'],
      allowed_modules: r.allowed_modules || [],
      rps_limit: Number(r.rps_limit),
      is_active: Boolean(r.is_active),
      created_at_ms: Number(r.created_at_ms),
      last_used_ms: r.last_used_ms ? Number(r.last_used_ms) : null,
    };
  }

  async upsertApiKey(k: StoredApiKeyRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO api_keys
       (key_id, tenant_id, tenant_name, key_prefix, key_hash_sha256, allowed_chains, allowed_modules, rps_limit, is_active, created_at_ms, last_used_ms)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11)
       ON CONFLICT (key_id) DO UPDATE SET
         allowed_chains = EXCLUDED.allowed_chains,
         allowed_modules = EXCLUDED.allowed_modules,
         rps_limit = EXCLUDED.rps_limit,
         is_active = EXCLUDED.is_active,
         last_used_ms = EXCLUDED.last_used_ms`,
      [
        k.key_id,
        k.tenant_id,
        k.tenant_name,
        k.key_prefix,
        k.key_hash_sha256,
        JSON.stringify(k.allowed_chains),
        JSON.stringify(k.allowed_modules),
        k.rps_limit,
        k.is_active,
        k.created_at_ms,
        k.last_used_ms,
      ]
    );
  }

  async revokeApiKey(keyId: string): Promise<boolean> {
    const res = await this.pool.query('UPDATE api_keys SET is_active = FALSE WHERE key_id = $1', [
      keyId,
    ]);
    return (res.rowCount || 0) > 0;
  }

  async listCreditLedger(tenantId?: string, limit = 150): Promise<CreditLedgerEntry[]> {
    const res = tenantId
      ? await this.pool.query(
          'SELECT * FROM credit_ledger WHERE tenant_id = $1 ORDER BY created_at_ms DESC LIMIT $2',
          [tenantId, limit]
        )
      : await this.pool.query('SELECT * FROM credit_ledger ORDER BY created_at_ms DESC LIMIT $1', [
          limit,
        ]);
    return res.rows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      delta_credits: Number(r.delta_credits),
      reason: r.reason,
      payment_ref: r.payment_ref,
      created_at_ms: Number(r.created_at_ms),
    }));
  }

  async insertUsageLog(e: UsageLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO usage_logs
       (id, tenant_id, key_id, endpoint, assets_queried, metrics_requested, credit_cost, cache_status, upstream_provider, latency_ms, status_code, slot_served, timestamp_ms)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13)`,
      [
        e.id,
        e.tenant_id,
        e.key_id,
        e.endpoint,
        e.assets_queried,
        JSON.stringify(e.metrics_requested || []),
        e.credit_cost,
        e.cache_status,
        e.upstream_provider,
        e.latency_ms,
        e.status_code,
        e.slot_served,
        e.timestamp_ms,
      ]
    );
  }

  async listUsageLogs(limit = 300): Promise<UsageLogEntry[]> {
    const res = await this.pool.query(
      'SELECT * FROM usage_logs ORDER BY timestamp_ms DESC LIMIT $1',
      [limit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      key_id: r.key_id,
      endpoint: r.endpoint,
      assets_queried: Number(r.assets_queried),
      metrics_requested: r.metrics_requested || [],
      credit_cost: Number(r.credit_cost),
      cache_status: r.cache_status,
      upstream_provider: r.upstream_provider,
      latency_ms: Number(r.latency_ms),
      status_code: Number(r.status_code),
      slot_served: r.slot_served ? Number(r.slot_served) : null,
      timestamp_ms: Number(r.timestamp_ms),
    }));
  }

  async listWebhookSubscriptions(tenantId?: string): Promise<StoredWebhookSubscription[]> {
    const res = tenantId
      ? await this.pool.query(
          'SELECT * FROM webhook_subscriptions WHERE tenant_id = $1 ORDER BY created_at_ms DESC',
          [tenantId]
        )
      : await this.pool.query('SELECT * FROM webhook_subscriptions ORDER BY created_at_ms DESC');
    return res.rows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      target_url: r.target_url,
      signing_secret_prefix: r.signing_secret_prefix,
      signing_secret_encrypted: r.signing_secret_encrypted,
      chain_id: r.chain_id,
      asset_watchlist: r.asset_watchlist || [],
      min_composite_score: Number(r.min_composite_score),
      require_mint_revoked: Boolean(r.require_mint_revoked),
      require_freeze_revoked: Boolean(r.require_freeze_revoked),
      max_top10_pct: Number(r.max_top10_pct),
      is_active: Boolean(r.is_active),
      created_at_ms: Number(r.created_at_ms),
    }));
  }

  async getWebhookSubscription(id: string): Promise<StoredWebhookSubscription | null> {
    const res = await this.pool.query('SELECT * FROM webhook_subscriptions WHERE id = $1', [id]);
    if (!res.rowCount) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      tenant_id: r.tenant_id,
      target_url: r.target_url,
      signing_secret_prefix: r.signing_secret_prefix,
      signing_secret_encrypted: r.signing_secret_encrypted,
      chain_id: r.chain_id,
      asset_watchlist: r.asset_watchlist || [],
      min_composite_score: Number(r.min_composite_score),
      require_mint_revoked: Boolean(r.require_mint_revoked),
      require_freeze_revoked: Boolean(r.require_freeze_revoked),
      max_top10_pct: Number(r.max_top10_pct),
      is_active: Boolean(r.is_active),
      created_at_ms: Number(r.created_at_ms),
    };
  }

  async upsertWebhookSubscription(s: StoredWebhookSubscription): Promise<void> {
    await this.pool.query(
      `INSERT INTO webhook_subscriptions
       (id, tenant_id, target_url, signing_secret_prefix, signing_secret_encrypted, chain_id, asset_watchlist, min_composite_score, require_mint_revoked, require_freeze_revoked, max_top10_pct, is_active, created_at_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         target_url = EXCLUDED.target_url,
         min_composite_score = EXCLUDED.min_composite_score,
         require_mint_revoked = EXCLUDED.require_mint_revoked,
         require_freeze_revoked = EXCLUDED.require_freeze_revoked,
         max_top10_pct = EXCLUDED.max_top10_pct,
         is_active = EXCLUDED.is_active`,
      [
        s.id,
        s.tenant_id,
        s.target_url,
        s.signing_secret_prefix,
        s.signing_secret_encrypted,
        s.chain_id,
        JSON.stringify(s.asset_watchlist || []),
        s.min_composite_score,
        s.require_mint_revoked,
        s.require_freeze_revoked,
        s.max_top10_pct,
        s.is_active,
        s.created_at_ms,
      ]
    );
  }

  async deleteWebhookSubscription(id: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM webhook_subscriptions WHERE id = $1', [id]);
    return (res.rowCount || 0) > 0;
  }

  async insertWebhookDelivery(d: WebhookDelivery): Promise<void> {
    await this.pool.query(
      `INSERT INTO webhook_deliveries
       (id, subscription_id, target_url, event_type, asset_id, status_code, success, attempts, latency_ms, signature_header, response_snippet, timestamp_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        d.id,
        d.subscription_id,
        d.target_url,
        d.event_type,
        d.asset_id,
        d.status_code,
        d.success,
        d.attempts,
        d.latency_ms,
        d.signature_header,
        d.response_snippet,
        d.timestamp_ms,
      ]
    );
  }

  async listWebhookDeliveries(limit = 150): Promise<WebhookDelivery[]> {
    const res = await this.pool.query(
      'SELECT * FROM webhook_deliveries ORDER BY timestamp_ms DESC LIMIT $1',
      [limit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      subscription_id: r.subscription_id,
      target_url: r.target_url,
      event_type: r.event_type,
      asset_id: r.asset_id,
      status_code: r.status_code !== null ? Number(r.status_code) : null,
      success: Boolean(r.success),
      attempts: Number(r.attempts),
      latency_ms: Number(r.latency_ms),
      signature_header: r.signature_header,
      response_snippet: r.response_snippet,
      timestamp_ms: Number(r.timestamp_ms),
    }));
  }

  async getCounts(): Promise<{
    events: number;
    assets: number;
    deployers: number;
    usageLogs: number;
  }> {
    const [e, a, d, u] = await Promise.all([
      this.pool.query('SELECT COUNT(*)::int AS c FROM canonical_events'),
      this.pool.query('SELECT COUNT(*)::int AS c FROM asset_intelligence'),
      this.pool.query('SELECT COUNT(*)::int AS c FROM deployer_reputation'),
      this.pool.query('SELECT COUNT(*)::int AS c FROM usage_logs'),
    ]);
    return {
      events: e.rows[0].c,
      assets: a.rows[0].c,
      deployers: d.rows[0].c,
      usageLogs: u.rows[0].c,
    };
  }
}
