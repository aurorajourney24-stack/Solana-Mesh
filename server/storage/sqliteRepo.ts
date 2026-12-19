import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AssetIntelligence,
  CanonicalEvent,
  CreditLedgerEntry,
  DeployerReputation,
  RouterConfig,
  UsageLogEntry,
  WebhookDelivery,
} from '../../shared/types';
import { config } from '../config';
import type {
  StorageRepository,
  StoredApiKeyRecord,
  StoredProviderRecord,
  StoredTenantRecord,
  StoredWebhookSubscription,
} from './repository';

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

const SQLITE_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS solmesh_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS solmesh_router_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS solmesh_providers (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  encrypted_secret_url TEXT,
  encrypted_headers TEXT,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS canonical_events (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  asset_id TEXT NOT NULL,
  source_module TEXT NOT NULL,
  event_type TEXT NOT NULL,
  slot INTEGER NOT NULL,
  block_time INTEGER NOT NULL,
  signature TEXT NOT NULL,
  instruction_index INTEGER NOT NULL,
  actor_wallet TEXT NOT NULL,
  amount_native REAL NOT NULL DEFAULT 0,
  amount_token REAL NOT NULL DEFAULT 0,
  protocol_meta TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (chain_id, slot, signature, instruction_index)
);
CREATE INDEX IF NOT EXISTS idx_canonical_events_slot ON canonical_events (slot DESC, block_time DESC);
CREATE INDEX IF NOT EXISTS idx_canonical_events_asset ON canonical_events (chain_id, asset_id, slot DESC);

CREATE TABLE IF NOT EXISTS asset_intelligence (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  asset_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  mint_authority_revoked INTEGER NOT NULL,
  composite_score INTEGER NOT NULL,
  slot_indexed INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (chain_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_asset_intel_updated ON asset_intelligence (updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_asset_intel_score ON asset_intelligence (composite_score DESC, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS deployer_reputation (
  chain_id TEXT NOT NULL DEFAULT 'solana',
  wallet_address TEXT NOT NULL,
  total_mints_launched INTEGER NOT NULL,
  reputation_score INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (chain_id, wallet_address)
);
CREATE INDEX IF NOT EXISTS idx_deployer_mints ON deployer_reputation (total_mints_launched DESC);

CREATE TABLE IF NOT EXISTS api_tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tier TEXT NOT NULL,
  credits_remaining INTEGER NOT NULL,
  credits_used_month INTEGER NOT NULL,
  monthly_price_usd REAL NOT NULL,
  byok_encrypted_slots TEXT NOT NULL DEFAULT '[]',
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  tenant_name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash_sha256 TEXT NOT NULL UNIQUE,
  allowed_chains TEXT NOT NULL,
  allowed_modules TEXT NOT NULL,
  rps_limit INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL,
  last_used_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys (tenant_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys (key_hash_sha256);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  delta_credits INTEGER NOT NULL,
  reason TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_tenant ON credit_ledger (tenant_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_ts ON credit_ledger (created_at_ms DESC);

CREATE TABLE IF NOT EXISTS usage_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_logs_ts ON usage_logs (timestamp_ms DESC);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_subs_tenant ON webhook_subscriptions (tenant_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_ts ON webhook_deliveries (timestamp_ms DESC);
`;

function clampLimit(limit: number | undefined, fallback: number, max = 5000): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

interface LegacyJsonSnapshot {
  routerConfig?: RouterConfig;
  providers?: StoredProviderRecord[];
  canonicalEvents?: CanonicalEvent[];
  assets?: AssetIntelligence[];
  deployers?: DeployerReputation[];
  tenants?: StoredTenantRecord[];
  apiKeys?: StoredApiKeyRecord[];
  creditLedger?: CreditLedgerEntry[];
  usageLogs?: UsageLogEntry[];
  webhookSubscriptions?: StoredWebhookSubscription[];
  webhookDeliveries?: WebhookDelivery[];
}

export class SqliteRepository implements StorageRepository {
  readonly mode = 'SQLITE_LOCAL' as const;
  private dbPath: string;
  private legacyJsonPath: string | null;
  private db: DatabaseSync | null = null;

  constructor(dbPath = config.sqliteDbPath, legacyJsonPath: string | null = config.embeddedStatePath) {
    this.dbPath = path.resolve(process.cwd(), dbPath);
    this.legacyJsonPath = legacyJsonPath ? path.resolve(process.cwd(), legacyJsonPath) : null;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteRepository is not initialized.');
    }
    return this.db;
  }

  private runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if already rolled back
      }
      throw err;
    }
  }

  async init(): Promise<void> {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const existedBefore = fs.existsSync(this.dbPath);
    const db = new DatabaseSync(this.dbPath);
    this.db = db;
    db.exec(SQLITE_DDL);

    if (!existedBefore) {
      try {
        fs.chmodSync(this.dbPath, 0o600);
      } catch {
        // Best-effort permission hardening
      }
    }

    this.migrateLegacyJsonIfNeeded();
  }

  private migrateLegacyJsonIfNeeded(): void {
    if (!this.legacyJsonPath || !fs.existsSync(this.legacyJsonPath)) return;
    const db = this.getDb();
    const migrated = db
      .prepare('SELECT value FROM solmesh_meta WHERE key = ?')
      .get('migrated_from_json_v1') as { value: string } | undefined;
    if (migrated) return;

    // Only import if the SQLite database has no existing tenants/providers/assets yet
    const existingCounts = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM solmesh_providers) AS p,
          (SELECT COUNT(*) FROM api_tenants) AS t,
          (SELECT COUNT(*) FROM asset_intelligence) AS a`
      )
      .get() as { p: number; t: number; a: number };

    if ((existingCounts.p || 0) > 0 || (existingCounts.t || 0) > 0 || (existingCounts.a || 0) > 0) {
      db.prepare('INSERT OR REPLACE INTO solmesh_meta (key, value) VALUES (?, ?)').run(
        'migrated_from_json_v1',
        'skipped_nonempty'
      );
      return;
    }

    try {
      const raw = fs.readFileSync(this.legacyJsonPath, 'utf8');
      const snap = JSON.parse(raw) as LegacyJsonSnapshot;
      this.runInTransaction((tx) => {
        if (snap.routerConfig) {
          tx.prepare(
            `INSERT OR REPLACE INTO solmesh_router_config (id, config_json, updated_at_ms)
             VALUES (1, ?, ?)`
          ).run(JSON.stringify({ ...DEFAULT_ROUTER_CONFIG, ...snap.routerConfig }), Date.now());
        }
        const upsertProv = tx.prepare(
          `INSERT OR REPLACE INTO solmesh_providers (id, config_json, encrypted_secret_url, encrypted_headers, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const p of snap.providers || []) {
          if (!p?.config?.id) continue;
          upsertProv.run(
            p.config.id,
            JSON.stringify(p.config),
            p.encryptedSecretUrl ?? null,
            p.encryptedHeaders ?? null,
            Date.now()
          );
        }

        const insertEv = tx.prepare(
          `INSERT OR IGNORE INTO canonical_events
           (chain_id, asset_id, source_module, event_type, slot, block_time, signature, instruction_index, actor_wallet, amount_native, amount_token, protocol_meta)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const e of snap.canonicalEvents || []) {
          insertEv.run(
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
            JSON.stringify(e.protocol_meta || {})
          );
        }

        const upsertAsset = tx.prepare(
          `INSERT OR REPLACE INTO asset_intelligence
           (chain_id, asset_id, symbol, name, mint_authority_revoked, composite_score, slot_indexed, updated_at_ms, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const a of snap.assets || []) {
          upsertAsset.run(
            a.chain_id,
            a.asset_id,
            a.symbol,
            a.name,
            a.mint_authority_revoked ? 1 : 0,
            a.composite_score,
            a.slot_indexed,
            a.updated_at_ms,
            JSON.stringify(a)
          );
        }

        const upsertDep = tx.prepare(
          `INSERT OR REPLACE INTO deployer_reputation
           (chain_id, wallet_address, total_mints_launched, reputation_score, payload_json)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const d of snap.deployers || []) {
          upsertDep.run(
            d.chain_id,
            d.wallet_address,
            d.total_mints_launched,
            d.reputation_score,
            JSON.stringify(d)
          );
        }

        const upsertTen = tx.prepare(
          `INSERT OR REPLACE INTO api_tenants
           (id, name, tier, credits_remaining, credits_used_month, monthly_price_usd, byok_encrypted_slots, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const t of snap.tenants || []) {
          upsertTen.run(
            t.id,
            t.name,
            t.tier,
            t.credits_remaining,
            t.credits_used_month,
            t.monthly_price_usd,
            JSON.stringify(t.byok_encrypted_slots || []),
            t.created_at_ms
          );
        }

        const upsertKey = tx.prepare(
          `INSERT OR REPLACE INTO api_keys
           (key_id, tenant_id, tenant_name, key_prefix, key_hash_sha256, allowed_chains, allowed_modules, rps_limit, is_active, created_at_ms, last_used_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const k of snap.apiKeys || []) {
          upsertKey.run(
            k.key_id,
            k.tenant_id,
            k.tenant_name,
            k.key_prefix,
            k.key_hash_sha256,
            JSON.stringify(k.allowed_chains || []),
            JSON.stringify(k.allowed_modules || []),
            k.rps_limit,
            k.is_active ? 1 : 0,
            k.created_at_ms,
            k.last_used_ms ?? null
          );
        }

        const insertLedger = tx.prepare(
          `INSERT OR IGNORE INTO credit_ledger (id, tenant_id, delta_credits, reason, payment_ref, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const l of snap.creditLedger || []) {
          insertLedger.run(l.id, l.tenant_id, l.delta_credits, l.reason, l.payment_ref, l.created_at_ms);
        }

        const insertUsage = tx.prepare(
          `INSERT OR IGNORE INTO usage_logs (id, tenant_id, timestamp_ms, payload_json)
           VALUES (?, ?, ?, ?)`
        );
        for (const u of snap.usageLogs || []) {
          insertUsage.run(u.id, u.tenant_id, u.timestamp_ms, JSON.stringify(u));
        }

        const upsertSub = tx.prepare(
          `INSERT OR REPLACE INTO webhook_subscriptions (id, tenant_id, created_at_ms, payload_json)
           VALUES (?, ?, ?, ?)`
        );
        for (const w of snap.webhookSubscriptions || []) {
          upsertSub.run(w.id, w.tenant_id, w.created_at_ms, JSON.stringify(w));
        }

        const insertDel = tx.prepare(
          `INSERT OR IGNORE INTO webhook_deliveries (id, subscription_id, timestamp_ms, payload_json)
           VALUES (?, ?, ?, ?)`
        );
        for (const d of snap.webhookDeliveries || []) {
          insertDel.run(d.id, d.subscription_id, d.timestamp_ms, JSON.stringify(d));
        }

        tx.prepare('INSERT OR REPLACE INTO solmesh_meta (key, value) VALUES (?, ?)').run(
          'migrated_from_json_v1',
          String(Date.now())
        );
      });
      console.log('[SOL-MESH] Migrated existing local state into SQLite (./data/solmesh.db).');
    } catch {
      // Ignore corrupt legacy JSON and proceed with clean SQLite DB
    }
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async getRouterConfig(): Promise<RouterConfig> {
    const row = this.getDb()
      .prepare('SELECT config_json FROM solmesh_router_config WHERE id = 1')
      .get() as { config_json: string } | undefined;
    if (!row) return { ...DEFAULT_ROUTER_CONFIG };
    return { ...DEFAULT_ROUTER_CONFIG, ...(JSON.parse(row.config_json) as Partial<RouterConfig>) };
  }

  async saveRouterConfig(cfg: RouterConfig): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO solmesh_router_config (id, config_json, updated_at_ms)
         VALUES (1, ?, ?)`
      )
      .run(JSON.stringify(cfg), Date.now());
  }

  async listProviders(): Promise<StoredProviderRecord[]> {
    const rows = this.getDb()
      .prepare(
        'SELECT config_json, encrypted_secret_url, encrypted_headers FROM solmesh_providers ORDER BY id ASC'
      )
      .all() as Array<{
      config_json: string;
      encrypted_secret_url: string | null;
      encrypted_headers: string | null;
    }>;
    return rows.map((r) => ({
      config: JSON.parse(r.config_json),
      encryptedSecretUrl: r.encrypted_secret_url,
      encryptedHeaders: r.encrypted_headers,
    }));
  }

  async upsertProvider(record: StoredProviderRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO solmesh_providers
         (id, config_json, encrypted_secret_url, encrypted_headers, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        record.config.id,
        JSON.stringify(record.config),
        record.encryptedSecretUrl ?? null,
        record.encryptedHeaders ?? null,
        Date.now()
      );
  }

  async deleteProvider(id: string): Promise<void> {
    this.getDb().prepare('DELETE FROM solmesh_providers WHERE id = ?').run(id);
  }

  async insertCanonicalEvent(event: CanonicalEvent): Promise<boolean> {
    const res = this.getDb()
      .prepare(
        `INSERT OR IGNORE INTO canonical_events
         (chain_id, asset_id, source_module, event_type, slot, block_time, signature, instruction_index, actor_wallet, amount_native, amount_token, protocol_meta)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.chain_id,
        event.asset_id,
        event.source_module,
        event.event_type,
        event.slot,
        event.block_time,
        event.signature,
        event.instruction_index,
        event.actor_wallet,
        event.amount_native,
        event.amount_token,
        JSON.stringify(event.protocol_meta || {})
      );
    return Number(res.changes) > 0;
  }

  async listCanonicalEvents(limit = 250): Promise<CanonicalEvent[]> {
    const rows = this.getDb()
      .prepare(
        `SELECT chain_id, asset_id, source_module, event_type, slot, block_time, signature,
                instruction_index, actor_wallet, amount_native, amount_token, protocol_meta
         FROM canonical_events
         ORDER BY slot DESC, block_time DESC
         LIMIT ?`
      )
      .all(clampLimit(limit, 250)) as Array<Record<string, any>>;
    return rows.map((r) => ({
      chain_id: String(r.chain_id),
      asset_id: String(r.asset_id),
      source_module: r.source_module,
      event_type: r.event_type,
      slot: Number(r.slot),
      block_time: Number(r.block_time),
      signature: String(r.signature),
      instruction_index: Number(r.instruction_index),
      actor_wallet: String(r.actor_wallet),
      amount_native: Number(r.amount_native),
      amount_token: Number(r.amount_token),
      protocol_meta: JSON.parse(String(r.protocol_meta || '{}')),
    }));
  }

  async upsertAssetIntelligence(asset: AssetIntelligence): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO asset_intelligence
         (chain_id, asset_id, symbol, name, mint_authority_revoked, composite_score, slot_indexed, updated_at_ms, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        asset.chain_id,
        asset.asset_id,
        asset.symbol,
        asset.name,
        asset.mint_authority_revoked ? 1 : 0,
        asset.composite_score,
        asset.slot_indexed,
        asset.updated_at_ms,
        JSON.stringify(asset)
      );
  }

  async getAssetIntelligence(chainId: string, assetId: string): Promise<AssetIntelligence | null> {
    const row = this.getDb()
      .prepare('SELECT payload_json FROM asset_intelligence WHERE chain_id = ? AND asset_id = ?')
      .get(chainId, assetId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as AssetIntelligence) : null;
  }

  async listAssetIntelligence(filters?: {
    minScore?: number;
    mintRevokedOnly?: boolean;
    limit?: number;
  }): Promise<AssetIntelligence[]> {
    const where: string[] = [];
    const params: Array<number> = [];
    if (filters?.minScore !== undefined && Number.isFinite(filters.minScore)) {
      where.push('composite_score >= ?');
      params.push(Number(filters.minScore));
    }
    if (filters?.mintRevokedOnly) {
      where.push('mint_authority_revoked = 1');
    }
    const sql = `SELECT payload_json FROM asset_intelligence${
      where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY updated_at_ms DESC LIMIT ?`;
    params.push(clampLimit(filters?.limit, 200));
    const rows = this.getDb().prepare(sql).all(...params) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as AssetIntelligence);
  }

  async upsertDeployerReputation(rep: DeployerReputation): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO deployer_reputation
         (chain_id, wallet_address, total_mints_launched, reputation_score, payload_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        rep.chain_id,
        rep.wallet_address,
        rep.total_mints_launched,
        rep.reputation_score,
        JSON.stringify(rep)
      );
  }

  async getDeployerReputation(chainId: string, wallet: string): Promise<DeployerReputation | null> {
    const row = this.getDb()
      .prepare('SELECT payload_json FROM deployer_reputation WHERE chain_id = ? AND wallet_address = ?')
      .get(chainId, wallet) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as DeployerReputation) : null;
  }

  async listDeployerReputations(limit = 100): Promise<DeployerReputation[]> {
    const rows = this.getDb()
      .prepare(
        'SELECT payload_json FROM deployer_reputation ORDER BY total_mints_launched DESC LIMIT ?'
      )
      .all(clampLimit(limit, 100)) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as DeployerReputation);
  }

  private mapTenantRow(r: Record<string, any>): StoredTenantRecord {
    return {
      id: String(r.id),
      name: String(r.name),
      tier: r.tier,
      credits_remaining: Number(r.credits_remaining),
      credits_used_month: Number(r.credits_used_month),
      monthly_price_usd: Number(r.monthly_price_usd),
      byok_encrypted_slots: JSON.parse(String(r.byok_encrypted_slots || '[]')),
      created_at_ms: Number(r.created_at_ms),
    };
  }

  async listTenants(): Promise<StoredTenantRecord[]> {
    const rows = this.getDb()
      .prepare('SELECT * FROM api_tenants ORDER BY created_at_ms DESC')
      .all() as Array<Record<string, any>>;
    return rows.map((r) => this.mapTenantRow(r));
  }

  async getTenant(id: string): Promise<StoredTenantRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM api_tenants WHERE id = ?')
      .get(id) as Record<string, any> | undefined;
    return row ? this.mapTenantRow(row) : null;
  }

  async upsertTenant(tenant: StoredTenantRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO api_tenants
         (id, name, tier, credits_remaining, credits_used_month, monthly_price_usd, byok_encrypted_slots, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tenant.id,
        tenant.name,
        tenant.tier,
        tenant.credits_remaining,
        tenant.credits_used_month,
        tenant.monthly_price_usd,
        JSON.stringify(tenant.byok_encrypted_slots || []),
        tenant.created_at_ms
      );
  }

  async deleteTenant(id: string): Promise<boolean> {
    return this.runInTransaction((tx) => {
      const existing = tx.prepare('SELECT id FROM api_tenants WHERE id = ?').get(id);
      if (!existing) return false;
      tx.prepare('DELETE FROM api_keys WHERE tenant_id = ?').run(id);
      tx.prepare('DELETE FROM webhook_subscriptions WHERE tenant_id = ?').run(id);
      tx.prepare('DELETE FROM credit_ledger WHERE tenant_id = ?').run(id);
      tx.prepare('DELETE FROM api_tenants WHERE id = ?').run(id);
      return true;
    });
  }

  async adjustTenantCredits(
    tenantId: string,
    delta: number,
    reason: string,
    paymentRef: string
  ): Promise<number> {
    return this.runInTransaction((tx) => {
      const row = tx
        .prepare('SELECT credits_remaining, credits_used_month FROM api_tenants WHERE id = ?')
        .get(tenantId) as { credits_remaining: number; credits_used_month: number } | undefined;
      if (!row) throw new Error('Tenant not found');
      const nextRemaining = Math.max(0, Number(row.credits_remaining) + delta);
      const nextUsed = Number(row.credits_used_month) + (delta < 0 ? Math.abs(delta) : 0);
      tx.prepare(
        'UPDATE api_tenants SET credits_remaining = ?, credits_used_month = ? WHERE id = ?'
      ).run(nextRemaining, nextUsed, tenantId);
      tx.prepare(
        `INSERT INTO credit_ledger (id, tenant_id, delta_credits, reason, payment_ref, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        `cl_${crypto.randomUUID().slice(0, 12)}`,
        tenantId,
        delta,
        reason,
        paymentRef,
        Date.now()
      );
      return nextRemaining;
    });
  }

  private mapApiKeyRow(r: Record<string, any>): StoredApiKeyRecord {
    return {
      key_id: String(r.key_id),
      tenant_id: String(r.tenant_id),
      tenant_name: String(r.tenant_name),
      key_prefix: String(r.key_prefix),
      key_hash_sha256: String(r.key_hash_sha256),
      allowed_chains: JSON.parse(String(r.allowed_chains || '[]')),
      allowed_modules: JSON.parse(String(r.allowed_modules || '[]')),
      rps_limit: Number(r.rps_limit),
      is_active: Number(r.is_active) === 1,
      created_at_ms: Number(r.created_at_ms),
      last_used_ms: r.last_used_ms === null || r.last_used_ms === undefined ? null : Number(r.last_used_ms),
    };
  }

  async listApiKeys(tenantId?: string): Promise<StoredApiKeyRecord[]> {
    const rows = tenantId
      ? (this.getDb()
          .prepare('SELECT * FROM api_keys WHERE tenant_id = ? ORDER BY created_at_ms DESC')
          .all(tenantId) as Array<Record<string, any>>)
      : (this.getDb()
          .prepare('SELECT * FROM api_keys ORDER BY created_at_ms DESC')
          .all() as Array<Record<string, any>>);
    return rows.map((r) => this.mapApiKeyRow(r));
  }

  async getApiKeyByHash(hash: string): Promise<StoredApiKeyRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM api_keys WHERE key_hash_sha256 = ?')
      .get(hash) as Record<string, any> | undefined;
    return row ? this.mapApiKeyRow(row) : null;
  }

  async upsertApiKey(key: StoredApiKeyRecord): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO api_keys
         (key_id, tenant_id, tenant_name, key_prefix, key_hash_sha256, allowed_chains, allowed_modules, rps_limit, is_active, created_at_ms, last_used_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        key.key_id,
        key.tenant_id,
        key.tenant_name,
        key.key_prefix,
        key.key_hash_sha256,
        JSON.stringify(key.allowed_chains || []),
        JSON.stringify(key.allowed_modules || []),
        key.rps_limit,
        key.is_active ? 1 : 0,
        key.created_at_ms,
        key.last_used_ms ?? null
      );
  }

  async revokeApiKey(keyId: string): Promise<boolean> {
    const res = this.getDb()
      .prepare('UPDATE api_keys SET is_active = 0 WHERE key_id = ?')
      .run(keyId);
    return Number(res.changes) > 0;
  }

  async listCreditLedger(tenantId?: string, limit = 150): Promise<CreditLedgerEntry[]> {
    const lim = clampLimit(limit, 150);
    const rows = tenantId
      ? (this.getDb()
          .prepare(
            'SELECT * FROM credit_ledger WHERE tenant_id = ? ORDER BY created_at_ms DESC LIMIT ?'
          )
          .all(tenantId, lim) as Array<Record<string, any>>)
      : (this.getDb()
          .prepare('SELECT * FROM credit_ledger ORDER BY created_at_ms DESC LIMIT ?')
          .all(lim) as Array<Record<string, any>>);
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      delta_credits: Number(r.delta_credits),
      reason: String(r.reason),
      payment_ref: String(r.payment_ref),
      created_at_ms: Number(r.created_at_ms),
    }));
  }

  async insertUsageLog(entry: UsageLogEntry): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO usage_logs (id, tenant_id, timestamp_ms, payload_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(entry.id, entry.tenant_id, entry.timestamp_ms, JSON.stringify(entry));
  }

  async listUsageLogs(limit = 300): Promise<UsageLogEntry[]> {
    const rows = this.getDb()
      .prepare('SELECT payload_json FROM usage_logs ORDER BY timestamp_ms DESC LIMIT ?')
      .all(clampLimit(limit, 300)) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as UsageLogEntry);
  }

  async listWebhookSubscriptions(tenantId?: string): Promise<StoredWebhookSubscription[]> {
    const rows = tenantId
      ? (this.getDb()
          .prepare('SELECT payload_json FROM webhook_subscriptions WHERE tenant_id = ? ORDER BY created_at_ms DESC')
          .all(tenantId) as Array<{ payload_json: string }>)
      : (this.getDb()
          .prepare('SELECT payload_json FROM webhook_subscriptions ORDER BY created_at_ms DESC')
          .all() as Array<{ payload_json: string }>);
    return rows.map((r) => JSON.parse(r.payload_json) as StoredWebhookSubscription);
  }

  async getWebhookSubscription(id: string): Promise<StoredWebhookSubscription | null> {
    const row = this.getDb()
      .prepare('SELECT payload_json FROM webhook_subscriptions WHERE id = ?')
      .get(id) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as StoredWebhookSubscription) : null;
  }

  async upsertWebhookSubscription(sub: StoredWebhookSubscription): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO webhook_subscriptions (id, tenant_id, created_at_ms, payload_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(sub.id, sub.tenant_id, sub.created_at_ms, JSON.stringify(sub));
  }

  async deleteWebhookSubscription(id: string): Promise<boolean> {
    const res = this.getDb().prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  async insertWebhookDelivery(delivery: WebhookDelivery): Promise<void> {
    this.getDb()
      .prepare(
        `INSERT OR REPLACE INTO webhook_deliveries (id, subscription_id, timestamp_ms, payload_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(delivery.id, delivery.subscription_id, delivery.timestamp_ms, JSON.stringify(delivery));
  }

  async listWebhookDeliveries(limit = 150): Promise<WebhookDelivery[]> {
    const rows = this.getDb()
      .prepare('SELECT payload_json FROM webhook_deliveries ORDER BY timestamp_ms DESC LIMIT ?')
      .all(clampLimit(limit, 150)) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as WebhookDelivery);
  }

  async getCounts(): Promise<{
    events: number;
    assets: number;
    deployers: number;
    usageLogs: number;
  }> {
    const row = this.getDb()
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM canonical_events) AS events,
          (SELECT COUNT(*) FROM asset_intelligence) AS assets,
          (SELECT COUNT(*) FROM deployer_reputation) AS deployers,
          (SELECT COUNT(*) FROM usage_logs) AS usageLogs`
      )
      .get() as { events: number; assets: number; deployers: number; usageLogs: number };
    return {
      events: Number(row.events || 0),
      assets: Number(row.assets || 0),
      deployers: Number(row.deployers || 0),
      usageLogs: Number(row.usageLogs || 0),
    };
  }
}
