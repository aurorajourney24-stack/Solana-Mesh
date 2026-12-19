import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

interface SnapshotFile {
  version: 1;
  routerConfig: RouterConfig;
  providers: StoredProviderRecord[];
  canonicalEvents: CanonicalEvent[];
  assets: AssetIntelligence[];
  deployers: DeployerReputation[];
  tenants: StoredTenantRecord[];
  apiKeys: StoredApiKeyRecord[];
  creditLedger: CreditLedgerEntry[];
  usageLogs: UsageLogEntry[];
  webhookSubscriptions: StoredWebhookSubscription[];
  webhookDeliveries: WebhookDelivery[];
}

export class EmbeddedRepository implements StorageRepository {
  readonly mode = 'EMBEDDED_LOCAL' as const;
  private filePath: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private routerConfig: RouterConfig = { ...DEFAULT_ROUTER_CONFIG };
  private providers = new Map<string, StoredProviderRecord>();
  private eventKeys = new Set<string>();
  private canonicalEvents: CanonicalEvent[] = [];
  private assets = new Map<string, AssetIntelligence>();
  private deployers = new Map<string, DeployerReputation>();
  private tenants = new Map<string, StoredTenantRecord>();
  private apiKeys = new Map<string, StoredApiKeyRecord>();
  private apiKeyByHash = new Map<string, string>();
  private creditLedger: CreditLedgerEntry[] = [];
  private usageLogs: UsageLogEntry[] = [];
  private webhookSubs = new Map<string, StoredWebhookSubscription>();
  private webhookDeliveries: WebhookDelivery[] = [];

  constructor(statePath = config.embeddedStatePath) {
    this.filePath = path.resolve(process.cwd(), statePath);
  }

  async init(): Promise<void> {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const snap = JSON.parse(raw) as Partial<SnapshotFile>;
        if (snap.routerConfig) {
          this.routerConfig = { ...DEFAULT_ROUTER_CONFIG, ...snap.routerConfig };
        }
        for (const p of snap.providers || []) {
          this.providers.set(p.config.id, p);
        }
        for (const e of snap.canonicalEvents || []) {
          const k = this.eventKey(e);
          if (!this.eventKeys.has(k)) {
            this.eventKeys.add(k);
            this.canonicalEvents.push(e);
          }
        }
        for (const a of snap.assets || []) {
          this.assets.set(`${a.chain_id}:${a.asset_id}`, a);
        }
        for (const d of snap.deployers || []) {
          this.deployers.set(`${d.chain_id}:${d.wallet_address}`, d);
        }
        for (const t of snap.tenants || []) {
          this.tenants.set(t.id, t);
        }
        for (const k of snap.apiKeys || []) {
          this.apiKeys.set(k.key_id, k);
          this.apiKeyByHash.set(k.key_hash_sha256, k.key_id);
        }
        this.creditLedger = snap.creditLedger || [];
        this.usageLogs = snap.usageLogs || [];
        for (const w of snap.webhookSubscriptions || []) {
          this.webhookSubs.set(w.id, w);
        }
        this.webhookDeliveries = snap.webhookDeliveries || [];
      } catch {
        // Corrupt snapshot ignored; start fresh
      }
    }
  }

  async close(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.flushSnapshotSync();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSnapshotSync();
    }, 350);
  }

  private flushSnapshotSync(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const snap: SnapshotFile = {
        version: 1,
        routerConfig: this.routerConfig,
        providers: Array.from(this.providers.values()),
        canonicalEvents: this.canonicalEvents.slice(-5000),
        assets: Array.from(this.assets.values()),
        deployers: Array.from(this.deployers.values()),
        tenants: Array.from(this.tenants.values()),
        apiKeys: Array.from(this.apiKeys.values()),
        creditLedger: this.creditLedger.slice(-5000),
        usageLogs: this.usageLogs.slice(-5000),
        webhookSubscriptions: Array.from(this.webhookSubs.values()),
        webhookDeliveries: this.webhookDeliveries.slice(-2000),
      };
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore disk write issues in read-only environments
    }
  }

  private eventKey(e: CanonicalEvent): string {
    return `${e.chain_id}:${e.slot}:${e.signature}:${e.instruction_index}`;
  }

  private flushNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.flushSnapshotSync();
  }

  async getRouterConfig(): Promise<RouterConfig> {
    return { ...this.routerConfig };
  }

  async saveRouterConfig(cfg: RouterConfig): Promise<void> {
    this.routerConfig = { ...cfg };
    this.flushNow();
  }

  async listProviders(): Promise<StoredProviderRecord[]> {
    return Array.from(this.providers.values());
  }

  async upsertProvider(record: StoredProviderRecord): Promise<void> {
    this.providers.set(record.config.id, record);
    this.flushNow();
  }

  async deleteProvider(id: string): Promise<void> {
    this.providers.delete(id);
    this.flushNow();
  }

  async insertCanonicalEvent(event: CanonicalEvent): Promise<boolean> {
    const k = this.eventKey(event);
    if (this.eventKeys.has(k)) return false;
    this.eventKeys.add(k);
    this.canonicalEvents.unshift(event);
    if (this.canonicalEvents.length > 5000) {
      this.canonicalEvents.length = 5000;
    }
    this.scheduleSave();
    return true;
  }

  async listCanonicalEvents(limit = 250): Promise<CanonicalEvent[]> {
    return this.canonicalEvents.slice(0, limit);
  }

  async upsertAssetIntelligence(asset: AssetIntelligence): Promise<void> {
    this.assets.set(`${asset.chain_id}:${asset.asset_id}`, asset);
    this.scheduleSave();
  }

  async getAssetIntelligence(chainId: string, assetId: string): Promise<AssetIntelligence | null> {
    return this.assets.get(`${chainId}:${assetId}`) || null;
  }

  async listAssetIntelligence(filters?: {
    minScore?: number;
    mintRevokedOnly?: boolean;
    limit?: number;
  }): Promise<AssetIntelligence[]> {
    let rows = Array.from(this.assets.values());
    if (filters?.minScore !== undefined) {
      rows = rows.filter((r) => r.composite_score >= filters.minScore!);
    }
    if (filters?.mintRevokedOnly) {
      rows = rows.filter((r) => r.mint_authority_revoked);
    }
    rows.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
    return rows.slice(0, filters?.limit ?? 200);
  }

  async upsertDeployerReputation(rep: DeployerReputation): Promise<void> {
    this.deployers.set(`${rep.chain_id}:${rep.wallet_address}`, rep);
    this.scheduleSave();
  }

  async getDeployerReputation(chainId: string, wallet: string): Promise<DeployerReputation | null> {
    return this.deployers.get(`${chainId}:${wallet}`) || null;
  }

  async listDeployerReputations(limit = 100): Promise<DeployerReputation[]> {
    return Array.from(this.deployers.values())
      .sort((a, b) => b.total_mints_launched - a.total_mints_launched)
      .slice(0, limit);
  }

  async listTenants(): Promise<StoredTenantRecord[]> {
    return Array.from(this.tenants.values()).sort((a, b) => b.created_at_ms - a.created_at_ms);
  }

  async getTenant(id: string): Promise<StoredTenantRecord | null> {
    return this.tenants.get(id) || null;
  }

  async upsertTenant(tenant: StoredTenantRecord): Promise<void> {
    this.tenants.set(tenant.id, tenant);
    this.scheduleSave();
  }

  async deleteTenant(id: string): Promise<boolean> {
    const existed = this.tenants.delete(id);
    if (!existed) return false;
    // Cascade remove API keys and hash lookup entries
    for (const [keyId, keyRec] of this.apiKeys.entries()) {
      if (keyRec.tenant_id === id) {
        this.apiKeyByHash.delete(keyRec.key_hash_sha256);
        this.apiKeys.delete(keyId);
      }
    }
    // Cascade remove webhook subscriptions
    for (const [subId, sub] of this.webhookSubs.entries()) {
      if (sub.tenant_id === id) {
        this.webhookSubs.delete(subId);
      }
    }
    // Remove ledger records tied to the removed tenant so revenue reports stay accurate
    this.creditLedger = this.creditLedger.filter((entry) => entry.tenant_id !== id);
    this.scheduleSave();
    return true;
  }

  async adjustTenantCredits(
    tenantId: string,
    delta: number,
    reason: string,
    paymentRef: string
  ): Promise<number> {
    const t = this.tenants.get(tenantId);
    if (!t) throw new Error('Tenant not found');
    t.credits_remaining = Math.max(0, t.credits_remaining + delta);
    if (delta < 0) {
      t.credits_used_month += Math.abs(delta);
    }
    this.creditLedger.unshift({
      id: `cl_${crypto.randomUUID().slice(0, 12)}`,
      tenant_id: tenantId,
      delta_credits: delta,
      reason,
      payment_ref: paymentRef,
      created_at_ms: Date.now(),
    });
    if (this.creditLedger.length > 5000) this.creditLedger.length = 5000;
    this.scheduleSave();
    return t.credits_remaining;
  }

  async listApiKeys(tenantId?: string): Promise<StoredApiKeyRecord[]> {
    let rows = Array.from(this.apiKeys.values());
    if (tenantId) rows = rows.filter((r) => r.tenant_id === tenantId);
    return rows.sort((a, b) => b.created_at_ms - a.created_at_ms);
  }

  async getApiKeyByHash(hash: string): Promise<StoredApiKeyRecord | null> {
    const id = this.apiKeyByHash.get(hash);
    if (!id) return null;
    return this.apiKeys.get(id) || null;
  }

  async upsertApiKey(key: StoredApiKeyRecord): Promise<void> {
    this.apiKeys.set(key.key_id, key);
    this.apiKeyByHash.set(key.key_hash_sha256, key.key_id);
    this.scheduleSave();
  }

  async revokeApiKey(keyId: string): Promise<boolean> {
    const k = this.apiKeys.get(keyId);
    if (!k) return false;
    k.is_active = false;
    this.scheduleSave();
    return true;
  }

  async listCreditLedger(tenantId?: string, limit = 150): Promise<CreditLedgerEntry[]> {
    const rows = tenantId
      ? this.creditLedger.filter((e) => e.tenant_id === tenantId)
      : this.creditLedger;
    return rows.slice(0, limit);
  }

  async insertUsageLog(entry: UsageLogEntry): Promise<void> {
    this.usageLogs.unshift(entry);
    if (this.usageLogs.length > 5000) this.usageLogs.length = 5000;
    this.scheduleSave();
  }

  async listUsageLogs(limit = 300): Promise<UsageLogEntry[]> {
    return this.usageLogs.slice(0, limit);
  }

  async listWebhookSubscriptions(tenantId?: string): Promise<StoredWebhookSubscription[]> {
    let rows = Array.from(this.webhookSubs.values());
    if (tenantId) rows = rows.filter((r) => r.tenant_id === tenantId);
    return rows.sort((a, b) => b.created_at_ms - a.created_at_ms);
  }

  async getWebhookSubscription(id: string): Promise<StoredWebhookSubscription | null> {
    return this.webhookSubs.get(id) || null;
  }

  async upsertWebhookSubscription(sub: StoredWebhookSubscription): Promise<void> {
    this.webhookSubs.set(sub.id, sub);
    this.scheduleSave();
  }

  async deleteWebhookSubscription(id: string): Promise<boolean> {
    const existed = this.webhookSubs.delete(id);
    if (existed) this.scheduleSave();
    return existed;
  }

  async insertWebhookDelivery(delivery: WebhookDelivery): Promise<void> {
    this.webhookDeliveries.unshift(delivery);
    if (this.webhookDeliveries.length > 2000) this.webhookDeliveries.length = 2000;
    this.scheduleSave();
  }

  async listWebhookDeliveries(limit = 150): Promise<WebhookDelivery[]> {
    return this.webhookDeliveries.slice(0, limit);
  }

  async getCounts(): Promise<{
    events: number;
    assets: number;
    deployers: number;
    usageLogs: number;
  }> {
    return {
      events: this.canonicalEvents.length,
      assets: this.assets.size,
      deployers: this.deployers.size,
      usageLogs: this.usageLogs.length,
    };
  }
}
