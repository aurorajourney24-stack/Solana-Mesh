import fs from 'node:fs';
import path from 'node:path';
import type { StripePaymentLinks } from '../../shared/types';

import { isValidSolanaAddress } from '../security/crypto';

export const DEFAULT_PAYMENT_LINKS_PATH = './data/solmesh-payment-links.json';

interface PersistedPaymentConfig extends StripePaymentLinks {
  solana_wallet_address?: string;
}

export function emptyPaymentLinks(): StripePaymentLinks {
  return {
    starter_10: '',
    founding_29: '',
    growth_50: '',
  };
}

export function validateSolanaReceivingWallet(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  if (/^(sk_|rk_|pk_|whsec_)/i.test(trimmed)) {
    return {
      ok: false,
      error: 'That looks like a Stripe key. Paste your public Solana wallet address only.',
    };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return {
      ok: false,
      error: 'Enter a public Solana wallet address (Base58), not a URL.',
    };
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return {
      ok: false,
      error:
        'That looks like a JSON keypair array (private key). Never paste private keys—only enter your public Solana receiving address.',
    };
  }
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (wordCount >= 4) {
    return {
      ok: false,
      error:
        'That looks like a recovery seed phrase. Never paste seed phrases—only enter your public Solana receiving address.',
    };
  }
  if (/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(trimmed)) {
    return {
      ok: false,
      error:
        'That looks like a Base58 private key (too long). Never paste private keys—only enter your 32–44 character public Solana wallet address.',
    };
  }
  if (!isValidSolanaAddress(trimmed)) {
    return {
      ok: false,
      error:
        'Enter a valid public Solana wallet address (32–44 Base58 characters, e.g. Phantom, Solflare, Backpack, or Ledger).',
    };
  }
  return { ok: true, value: trimmed };
}

export function validateStripePaymentLink(
  raw: string
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  if (/^(sk_|rk_|pk_|whsec_)/i.test(trimmed)) {
    return {
      ok: false,
      error:
        'That looks like a Stripe API or signing key. Never paste keys here—only use a public Payment Link starting with https://buy.stripe.com/.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Enter a valid URL starting with https://buy.stripe.com/.',
    };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'buy.stripe.com') {
    return {
      ok: false,
      error: 'Only public Stripe Payment Links (https://buy.stripe.com/...) are allowed.',
    };
  }
  if (!parsed.pathname || parsed.pathname === '/' || parsed.pathname.length < 5) {
    return {
      ok: false,
      error: 'Payment Link is missing its unique path (e.g., https://buy.stripe.com/...).',
    };
  }
  // Keep clean canonical origin + pathname so prefilled_email can be appended safely
  return { ok: true, value: `https://buy.stripe.com${parsed.pathname}` };
}

function readPersistedPaymentConfig(filePath: string): PersistedPaymentConfig {
  const out: PersistedPaymentConfig = { ...emptyPaymentLinks(), solana_wallet_address: '' };
  try {
    if (!fs.existsSync(filePath)) return out;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedPaymentConfig>;
    for (const key of ['starter_10', 'founding_29', 'growth_50'] as const) {
      const check = validateStripePaymentLink(String(raw?.[key] || ''));
      if (check.ok) out[key] = check.value;
    }
    const walletCheck = validateSolanaReceivingWallet(String(raw?.solana_wallet_address || ''));
    if (walletCheck.ok) out.solana_wallet_address = walletCheck.value;
    return out;
  } catch {
    return out;
  }
}

function writePersistedPaymentConfig(filePath: string, data: PersistedPaymentConfig): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function loadStripePaymentLinks(filePath = DEFAULT_PAYMENT_LINKS_PATH): StripePaymentLinks {
  const cfg = readPersistedPaymentConfig(filePath);
  return {
    starter_10: cfg.starter_10,
    founding_29: cfg.founding_29,
    growth_50: cfg.growth_50,
  };
}

export function saveStripePaymentLinks(
  input: Partial<Record<keyof StripePaymentLinks, unknown>>,
  filePath = DEFAULT_PAYMENT_LINKS_PATH
): { ok: true; data: StripePaymentLinks } | { ok: false; error: string } {
  const existing = readPersistedPaymentConfig(filePath);
  const next = emptyPaymentLinks();
  for (const key of ['starter_10', 'founding_29', 'growth_50'] as const) {
    const rawVal = input?.[key];
    const check = validateStripePaymentLink(typeof rawVal === 'string' ? rawVal : '');
    if (!check.ok) {
      return { ok: false, error: `${key}: ${check.error}` };
    }
    next[key] = check.value;
  }
  writePersistedPaymentConfig(filePath, {
    ...next,
    solana_wallet_address: existing.solana_wallet_address || '',
  });
  return { ok: true, data: next };
}

export function loadSolanaReceivingWallet(filePath = DEFAULT_PAYMENT_LINKS_PATH): string {
  return readPersistedPaymentConfig(filePath).solana_wallet_address || '';
}

export function saveSolanaReceivingWallet(
  rawAddress: unknown,
  filePath = DEFAULT_PAYMENT_LINKS_PATH
): { ok: true; walletAddress: string } | { ok: false; error: string } {
  const check = validateSolanaReceivingWallet(typeof rawAddress === 'string' ? rawAddress : '');
  if (!check.ok) {
    return { ok: false, error: check.error };
  }
  const existing = readPersistedPaymentConfig(filePath);
  writePersistedPaymentConfig(filePath, {
    starter_10: existing.starter_10,
    founding_29: existing.founding_29,
    growth_50: existing.growth_50,
    solana_wallet_address: check.value,
  });
  return { ok: true, walletAddress: check.value };
}

export function resolveUsdcTreasuryPubkey(
  envFallback = '',
  filePath = DEFAULT_PAYMENT_LINKS_PATH
): { address: string; source: 'SAVED_WALLET' | 'ENV' | 'UNSET'; savedWallet: string } {
  const saved = loadSolanaReceivingWallet(filePath);
  if (saved) {
    return { address: saved, source: 'SAVED_WALLET', savedWallet: saved };
  }
  const envClean = String(envFallback || '').trim();
  if (envClean) {
    return { address: envClean, source: 'ENV', savedWallet: '' };
  }
  return { address: '', source: 'UNSET', savedWallet: '' };
}
