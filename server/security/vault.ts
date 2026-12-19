import crypto from 'node:crypto';
import type {
  RouterConfig,
  RpcProviderConfig,
  StripePaymentLinks,
  VaultBackupPayload,
} from '../../shared/types';
import { config } from '../config';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const KEY_LEN = 32;

export function normalizeVaultEntryId(rawId: string): string {
  const clean = String(rawId || 'rpc-node').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  return clean || 'rpc-node';
}

export interface VaultEntrySecret {
  id: string;
  label?: string;
  catalogId?: string;
  url: string;
  headers?: Record<string, string>;
  tierLabel?: string;
  region?: string;
  metadata?: Record<string, unknown>;
  /** Full commercial registry settings stored securely inside the encrypted ciphertext. */
  providerConfig?: Partial<RpcProviderConfig>;
}

export interface VaultSealExtras {
  routerConfig?: RouterConfig;
  channelSecrets?: Record<string, string>;
  /** Custom registry snapshot of saved provider profiles (metadata only; secrets stay in entries). */
  registryConfigs?: Array<Partial<RpcProviderConfig>>;
  paymentLinks?: StripePaymentLinks;
  solanaWalletAddress?: string;
}

export interface UnsealedVaultBundle {
  entries: VaultEntrySecret[];
  routerConfig?: RouterConfig;
  channelSecrets?: Record<string, string>;
  registryConfigs?: Array<Partial<RpcProviderConfig>>;
  paymentLinks?: StripePaymentLinks;
  solanaWalletAddress?: string;
}

interface EncryptedRecordEnvelope {
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
}

function deriveMasterKey(): Buffer {
  // Deterministic 32-byte key from configured VAULT_MASTER_KEY (or ephemeral boot key)
  return crypto.createHash('sha256').update(config.vaultMasterKeySource, 'utf8').digest();
}

export function encryptRecordWithMasterKey(plaintext: string): string {
  const key = deriveMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const env: EncryptedRecordEnvelope = {
    ivHex: iv.toString('hex'),
    tagHex: tag.toString('hex'),
    ciphertextHex: ct.toString('hex'),
  };
  return JSON.stringify(env);
}

export function decryptRecordWithMasterKey(envelopeJson: string): string {
  const env = JSON.parse(envelopeJson) as EncryptedRecordEnvelope;
  const key = deriveMasterKey();
  const iv = Buffer.from(env.ivHex, 'hex');
  const tag = Buffer.from(env.tagHex, 'hex');
  const ct = Buffer.from(env.ciphertextHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return plain.toString('utf8');
}

function deriveScryptKey(passphrase: string, salt: Buffer, params = SCRYPT_PARAMS): Buffer {
  return crypto.scryptSync(passphrase, salt, KEY_LEN, {
    N: params.N,
    r: params.r,
    p: params.p,
  });
}

export function sealVaultBackup(
  entries: VaultEntrySecret[],
  passphrase: string,
  extras?: VaultSealExtras
): VaultBackupPayload {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Vault passphrase must be at least 6 characters.');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveScryptKey(passphrase, salt, SCRYPT_PARAMS);
  const normalizedEntries = entries
    .filter((e) => e && typeof e.url === 'string' && e.url.trim().length > 0)
    .map((e) => ({
      ...e,
      id: normalizeVaultEntryId(e.id),
      url: e.url.trim(),
    }));
  const cleanChannelSecrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(extras?.channelSecrets || {})) {
    if (typeof v === 'string' && v.trim()) {
      cleanChannelSecrets[k] = v.trim();
    }
  }
  const registryConfigs = extras?.registryConfigs || [];
  const cleanSolanaWallet = typeof extras?.solanaWalletAddress === 'string' ? extras.solanaWalletAddress.trim() : '';
  const hasPaymentLinks = Boolean(
    cleanSolanaWallet ||
      (extras?.paymentLinks &&
        Object.values(extras.paymentLinks).some((v) => typeof v === 'string' && v.trim().length > 0))
  );
  const commercialNodeCount = normalizedEntries.filter(
    (e) => !e.providerConfig?.isPublicDiagnosticOnly
  ).length;
  const publicFallbackCount = normalizedEntries.length - commercialNodeCount;
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = JSON.stringify({
      entries: normalizedEntries,
      routerConfig: extras?.routerConfig,
      channelSecrets: Object.keys(cleanChannelSecrets).length > 0 ? cleanChannelSecrets : undefined,
      registryConfigs: registryConfigs.length > 0 ? registryConfigs : undefined,
      paymentLinks: hasPaymentLinks ? extras?.paymentLinks : undefined,
      solanaWalletAddress: cleanSolanaWallet || undefined,
      sealedAtMs: Date.now(),
    });
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      format: 'trench-os-vault-backup',
      version: 1,
      cipherSuite: 'AES-256-GCM',
      kdf: 'scrypt',
      kdfParams: {
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p,
        saltHex: salt.toString('hex'),
      },
      ivHex: iv.toString('hex'),
      tagHex: tag.toString('hex'),
      ciphertextHex: ct.toString('hex'),
      sealedCount: normalizedEntries.length,
      connectorIds: normalizedEntries.map((e) => e.id),
      exportedAtMs: Date.now(),
      includesRegistry:
        registryConfigs.length > 0 || normalizedEntries.some((e) => Boolean(e.providerConfig)),
      includesRouterConfig: Boolean(extras?.routerConfig),
      includesChannelSecrets: Object.keys(cleanChannelSecrets).length > 0,
      includesPaymentLinks: hasPaymentLinks,
      registryCount:
        registryConfigs.length || normalizedEntries.filter((e) => Boolean(e.providerConfig)).length,
      channelSecretCount: Object.keys(cleanChannelSecrets).length,
      commercialNodeCount,
      publicFallbackCount,
      exportedProviderLabels: normalizedEntries.map(
        (e) => e.providerConfig?.label || e.label || e.id
      ),
      exportedChannelIds: Object.keys(cleanChannelSecrets),
    };
  } finally {
    key.fill(0);
  }
}

export function unsealVaultBackupFull(
  payload: VaultBackupPayload,
  passphrase: string
): UnsealedVaultBundle {
  if (!payload || payload.format !== 'trench-os-vault-backup' || payload.version !== 1) {
    throw new Error('Unsupported vault backup format. Expected trench-os-vault-backup v1.');
  }
  if (payload.cipherSuite !== 'AES-256-GCM' || payload.kdf !== 'scrypt') {
    throw new Error('Unsupported cipher suite or KDF.');
  }
  if (!passphrase) {
    throw new Error('Passphrase is required to unlock vault.');
  }
  const salt = Buffer.from(payload.kdfParams.saltHex, 'hex');
  const iv = Buffer.from(payload.ivHex, 'hex');
  const tag = Buffer.from(payload.tagHex, 'hex');
  const ct = Buffer.from(payload.ciphertextHex, 'hex');
  const key = deriveScryptKey(passphrase, salt, {
    N: Number(payload.kdfParams.N) as 16384,
    r: Number(payload.kdfParams.r) as 8,
    p: Number(payload.kdfParams.p) as 1,
  });
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
    const parsed = JSON.parse(plainBuf.toString('utf8'));
    plainBuf.fill(0);

    const normalizeEntry = (x: any, fallbackIdx: number): VaultEntrySecret | null => {
      if (!x || typeof x !== 'object') return null;
      const rawUrl = x.url || x.rpcUrl || x.endpoint || x.value || '';
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
      return {
        ...x,
        id: normalizeVaultEntryId(x.id || `rpc-${fallbackIdx + 1}`),
        url: rawUrl.trim(),
      };
    };

    // Support both { entries: [...] } and { connectors: { id: ... } } or array payloads
    if (Array.isArray(parsed)) {
      return {
        entries: parsed
          .map((x, idx) => normalizeEntry(x, idx))
          .filter((x): x is VaultEntrySecret => x !== null),
      };
    }
    if (Array.isArray(parsed?.entries)) {
      return {
        entries: parsed.entries
          .map((x: any, idx: number) => normalizeEntry(x, idx))
          .filter((x: VaultEntrySecret | null): x is VaultEntrySecret => x !== null),
        routerConfig:
          parsed.routerConfig && typeof parsed.routerConfig === 'object'
            ? (parsed.routerConfig as RouterConfig)
            : undefined,
        channelSecrets:
          parsed.channelSecrets && typeof parsed.channelSecrets === 'object'
            ? (parsed.channelSecrets as Record<string, string>)
            : undefined,
        registryConfigs: Array.isArray(parsed.registryConfigs)
          ? (parsed.registryConfigs as Array<Partial<RpcProviderConfig>>)
          : undefined,
        paymentLinks:
          parsed.paymentLinks && typeof parsed.paymentLinks === 'object'
            ? (parsed.paymentLinks as StripePaymentLinks)
            : undefined,
        solanaWalletAddress:
          typeof parsed.solanaWalletAddress === 'string' && parsed.solanaWalletAddress.trim()
            ? parsed.solanaWalletAddress.trim()
            : undefined,
      };
    }
    if (parsed?.connectors && typeof parsed.connectors === 'object') {
      const out: VaultEntrySecret[] = [];
      for (const [id, val] of Object.entries<any>(parsed.connectors)) {
        const url =
          typeof val === 'string'
            ? val
            : val?.url || val?.rpcUrl || val?.endpoint || val?.value || '';
        if (typeof url === 'string' && url.trim().startsWith('http')) {
          out.push({
            id: normalizeVaultEntryId(id),
            label: val?.label || id,
            catalogId: val?.catalogId,
            url: url.trim(),
            headers: val?.headers,
            region: val?.region,
            providerConfig: val?.providerConfig,
          });
        }
      }
      return { entries: out };
    }
    return { entries: [] };
  } catch {
    throw new Error('Failed to decrypt vault: invalid passphrase or tampered ciphertext.');
  } finally {
    key.fill(0);
  }
}

export function unsealVaultBackup(
  payload: VaultBackupPayload,
  passphrase: string
): VaultEntrySecret[] {
  return unsealVaultBackupFull(payload, passphrase).entries;
}

/**
 * Infers a commercial provider catalog ID from a connector ID or RPC hostname.
 */
export function inferCatalogId(connectorId: string, url: string): string {
  const hay = `${connectorId} ${url}`.toLowerCase();
  if (hay.includes('digitalenergy') || hay.includes('digital-energy')) return 'digital-energy';
  if (hay.includes('helius')) return 'helius';
  if (hay.includes('alchemy')) return 'alchemy';
  if (hay.includes('quiknode') || hay.includes('quicknode')) return 'quicknode';
  if (hay.includes('chainstack')) return 'chainstack';
  if (hay.includes('solanavibestation') || hay.includes('vibe-station')) return 'solana-vibe-station';
  if (hay.includes('carbium')) return 'carbium';
  if (hay.includes('fluxbeam') || hay.includes('fluxrpc')) return 'fluxrpc';
  if (hay.includes('rpcpool') || hay.includes('triton')) return 'triton';
  if (hay.includes('shyft')) return 'shyft';
  if (hay.includes('drpc')) return 'drpc';
  if (hay.includes('ankr')) return 'ankr';
  if (hay.includes('syndica')) return 'syndica';
  if (hay.includes('nownodes')) return 'nownodes';
  if (hay.includes('getblock')) return 'getblock';
  return 'dedicated-custom';
}

export class RuntimeVaultManager {
  private secrets = new Map<string, VaultEntrySecret>();
  private recognizedConnectors: string[] = [];
  private locked = false;

  setSecret(entry: VaultEntrySecret): void {
    const id = normalizeVaultEntryId(entry.id);
    this.secrets.set(id, { ...entry, id, url: entry.url.trim() });
    this.locked = false;
  }

  getSecret(id: string): VaultEntrySecret | undefined {
    return this.secrets.get(normalizeVaultEntryId(id));
  }

  deleteSecret(id: string): void {
    const norm = normalizeVaultEntryId(id);
    const existing = this.secrets.get(norm);
    if (existing) {
      existing.url = '';
      this.secrets.delete(norm);
    }
  }

  getAllSecrets(): VaultEntrySecret[] {
    return Array.from(this.secrets.values());
  }

  getRecognizedConnectors(): string[] {
    return [...this.recognizedConnectors];
  }

  isLocked(): boolean {
    return this.locked;
  }

  sealedCount(): number {
    return this.secrets.size;
  }

  lockAndWipe(): void {
    for (const entry of this.secrets.values()) {
      entry.url = '';
      if (entry.headers) {
        for (const k of Object.keys(entry.headers)) {
          entry.headers[k] = '';
        }
      }
    }
    this.secrets.clear();
    this.locked = true;
  }

  importFullBackup(payload: VaultBackupPayload, passphrase: string): UnsealedVaultBundle {
    const bundle = unsealVaultBackupFull(payload, passphrase);
    this.recognizedConnectors = Array.from(
      new Set([
        ...(payload.connectorIds || []).map(normalizeVaultEntryId),
        ...bundle.entries.map((e) => normalizeVaultEntryId(e.id)),
      ])
    );
    for (const entry of bundle.entries) {
      const id = normalizeVaultEntryId(entry.id);
      this.secrets.set(id, { ...entry, id });
    }
    this.locked = false;
    return bundle;
  }

  importBackup(payload: VaultBackupPayload, passphrase: string): VaultEntrySecret[] {
    return this.importFullBackup(payload, passphrase).entries;
  }

  exportBackup(passphrase: string, extras?: VaultSealExtras, extraEntries?: VaultEntrySecret[]): VaultBackupPayload {
    const merged = new Map<string, VaultEntrySecret>();
    for (const entry of this.secrets.values()) {
      const id = normalizeVaultEntryId(entry.id);
      merged.set(id, { ...entry, id });
    }
    if (extraEntries) {
      for (const entry of extraEntries) {
        const id = normalizeVaultEntryId(entry.id);
        const existing = merged.get(id);
        merged.set(
          id,
          existing
            ? {
                ...existing,
                ...entry,
                id,
                headers: entry.headers || existing.headers,
                providerConfig: entry.providerConfig || existing.providerConfig,
              }
            : { ...entry, id }
        );
      }
    }
    return sealVaultBackup(Array.from(merged.values()), passphrase, extras);
  }
}
