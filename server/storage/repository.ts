import type {
  ApiKeySummary,
  ApiTenant,
  AssetIntelligence,
  CanonicalEvent,
  CreditLedgerEntry,
  DeployerReputation,
  PersistenceMode,
  RouterConfig,
  RpcProviderConfig,
  UsageLogEntry,
  WebhookDelivery,
  WebhookSubscription,
} from '../../shared/types';

export interface StoredApiKeyRecord extends ApiKeySummary {
  key_hash_sha256: string;
}

export interface StoredByokSlotRecord {
  id: string;
  label: string;
  region: string;
  priorityWeight: number;
  maskedUrl: string;
  encryptedUrl: string;
  enabled: boolean;
  createdAtMs: number;
}

export interface StoredTenantRecord {
  id: string;
  name: string;
  tier: ApiTenant['tier'];
  credits_remaining: number;
  credits_used_month: number;
  monthly_price_usd: number;
  byok_encrypted_slots: StoredByokSlotRecord[];
  created_at_ms: number;
}

export interface StoredWebhookSubscription extends WebhookSubscription {
  signing_secret_encrypted: string;
}

export interface StoredProviderRecord {
  config: RpcProviderConfig;
  encryptedSecretUrl: string | null;
  encryptedHeaders: string | null;
}

export interface StorageRepository {
  readonly mode: PersistenceMode;
  init(): Promise<void>;
  close(): Promise<void>;

  // Router Config
  getRouterConfig(): Promise<RouterConfig>;
  saveRouterConfig(cfg: RouterConfig): Promise<void>;

  // Providers
  listProviders(): Promise<StoredProviderRecord[]>;
  upsertProvider(record: StoredProviderRecord): Promise<void>;
  deleteProvider(id: string): Promise<void>;

  // Canonical Events (idempotent on chain_id, slot, signature, instruction_index)
  insertCanonicalEvent(event: CanonicalEvent): Promise<boolean>;
  listCanonicalEvents(limit?: number): Promise<CanonicalEvent[]>;

  // Asset Intelligence
  upsertAssetIntelligence(asset: AssetIntelligence): Promise<void>;
  getAssetIntelligence(chainId: string, assetId: string): Promise<AssetIntelligence | null>;
  listAssetIntelligence(filters?: {
    minScore?: number;
    mintRevokedOnly?: boolean;
    limit?: number;
  }): Promise<AssetIntelligence[]>;

  // Deployer Reputation
  upsertDeployerReputation(rep: DeployerReputation): Promise<void>;
  getDeployerReputation(chainId: string, wallet: string): Promise<DeployerReputation | null>;
  listDeployerReputations(limit?: number): Promise<DeployerReputation[]>;

  // Tenants & Keys
  listTenants(): Promise<StoredTenantRecord[]>;
  getTenant(id: string): Promise<StoredTenantRecord | null>;
  upsertTenant(tenant: StoredTenantRecord): Promise<void>;
  deleteTenant(id: string): Promise<boolean>;
  adjustTenantCredits(tenantId: string, delta: number, reason: string, paymentRef: string): Promise<number>;

  listApiKeys(tenantId?: string): Promise<StoredApiKeyRecord[]>;
  getApiKeyByHash(hash: string): Promise<StoredApiKeyRecord | null>;
  upsertApiKey(key: StoredApiKeyRecord): Promise<void>;
  revokeApiKey(keyId: string): Promise<boolean>;

  // Ledger & Usage
  listCreditLedger(tenantId?: string, limit?: number): Promise<CreditLedgerEntry[]>;
  insertUsageLog(entry: UsageLogEntry): Promise<void>;
  listUsageLogs(limit?: number): Promise<UsageLogEntry[]>;

  // Webhooks
  listWebhookSubscriptions(tenantId?: string): Promise<StoredWebhookSubscription[]>;
  getWebhookSubscription(id: string): Promise<StoredWebhookSubscription | null>;
  upsertWebhookSubscription(sub: StoredWebhookSubscription): Promise<void>;
  deleteWebhookSubscription(id: string): Promise<boolean>;

  insertWebhookDelivery(delivery: WebhookDelivery): Promise<void>;
  listWebhookDeliveries(limit?: number): Promise<WebhookDelivery[]>;

  // Counts
  getCounts(): Promise<{ events: number; assets: number; deployers: number; usageLogs: number }>;
}
