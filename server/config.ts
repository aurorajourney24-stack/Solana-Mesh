import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const LOCAL_MASTER_KEY_PATH = path.resolve(process.cwd(), './data/solmesh-master.key');

/**
 * Ensures locally encrypted RPC endpoints, channel keys, BYOK slots, and webhook secrets
 * survive server restarts even when VAULT_MASTER_KEY is not configured in process.env.
 */
function loadOrCreateLocalMasterKey(): { key: string; persisted: boolean } {
  try {
    if (fs.existsSync(LOCAL_MASTER_KEY_PATH)) {
      const existing = fs.readFileSync(LOCAL_MASTER_KEY_PATH, 'utf8').trim();
      if (existing.length >= 32) {
        return { key: existing, persisted: true };
      }
    }
    const dir = path.dirname(LOCAL_MASTER_KEY_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(LOCAL_MASTER_KEY_PATH, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
    return { key: generated, persisted: true };
  } catch {
    return { key: crypto.randomBytes(32).toString('hex'), persisted: false };
  }
}

const envMasterKey = (process.env.VAULT_MASTER_KEY || '').trim();
const localMaster = envMasterKey ? null : loadOrCreateLocalMasterKey();
const ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  redisUrl: (process.env.REDIS_URL || '').trim(),
  stripeSecretKey: (process.env.STRIPE_SECRET_KEY || '').trim(),
  stripeWebhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || '').trim(),
  usdcTreasuryPubkey: (process.env.USDC_TREASURY_PUBKEY || '').trim(),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').trim().replace(/\/$/, ''),
  operatorPassword: (process.env.OPERATOR_ADMIN_PASSWORD || '').trim(),
  operatorSessionSecret:
    (process.env.OPERATOR_SESSION_SECRET || '').trim() || ephemeralSessionSecret,
  defaultSolanaRpcUrl:
    (process.env.DEFAULT_SOLANA_RPC_URL || '').trim() ||
    'https://api.mainnet-beta.solana.com',
  vaultMasterKeySource: envMasterKey || localMaster!.key,
  vaultMasterKeyIsEphemeral: !envMasterKey && !localMaster?.persisted,
  sqliteDbPath: './data/solmesh.db',
  embeddedStatePath: './data/solmesh-state.json',
  channelSecretsPath: './data/solmesh-channel-secrets.json',
  operatorAuthPath: './data/solmesh-operator.json',
  infraBaselineMonthlyUsd: 35,
};
