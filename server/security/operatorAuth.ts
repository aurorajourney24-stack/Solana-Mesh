import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';

const SCRYPT_KEYLEN = 64;
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface StoredOperatorRecord {
  saltHex: string;
  hashHex: string;
  claimedAtMs: number;
}

export function hashOperatorPassword(password: string): { saltHex: string; hashHex: string } {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  return { saltHex: salt.toString('hex'), hashHex: hash.toString('hex') };
}

export function verifyOperatorPasswordHash(
  password: string,
  saltHex: string,
  hashHex: string
): boolean {
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    if (expected.length !== SCRYPT_KEYLEN) return false;
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function safeEqualStrings(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    // Burn comparable time before rejecting mismatch length
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

export function signOperatorToken(secret: string, ttlMs = TOKEN_TTL_MS): { token: string; expiresAtMs: number } {
  const expiresAtMs = Date.now() + ttlMs;
  const payload = Buffer.from(
    JSON.stringify({ role: 'operator', iat: Date.now(), exp: expiresAtMs, jti: crypto.randomBytes(8).toString('hex') }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: `op_${payload}.${sig}`, expiresAtMs };
}

export function verifyOperatorToken(token: string | undefined | null, secret: string): boolean {
  if (!token || !token.startsWith('op_')) return false;
  const body = token.slice(3);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = body.slice(0, dotIdx);
  const sig = body.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'operator' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function verifyStripeSignature(params: {
  rawBody: Buffer | string;
  signatureHeader: string;
  webhookSecret: string;
  toleranceSec?: number;
}): boolean {
  const { rawBody, signatureHeader, webhookSecret, toleranceSec = 300 } = params;
  if (!signatureHeader || !webhookSecret) return false;
  const parts = signatureHeader.split(',').map((p) => p.trim());
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    if (key === 't') timestamp = val;
    if (key === 'v1' && val) signatures.push(val);
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || signatures.length === 0) return false;
  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - tsNum);
  if (ageSec > toleranceSec) return false;

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const signedPayload = `${timestamp}.${bodyStr}`;
  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload)
    .digest('hex');

  return signatures.some((sig) => safeEqualStrings(sig, expectedHex));
}

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly maxRequests: number, private readonly windowMs: number) {}

  allow(key: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const prev = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (prev.length >= this.maxRequests) {
      this.hits.set(key, prev);
      return false;
    }
    prev.push(nowMs);
    this.hits.set(key, prev);
    if (this.hits.size > 5000) {
      for (const [k, vals] of this.hits.entries()) {
        if (vals.every((t) => t <= cutoff)) this.hits.delete(k);
      }
    }
    return true;
  }
}

export class OperatorAuthService {
  private envPassword: string;
  private sessionSecret: string;
  private storePath: string;
  private claimed: StoredOperatorRecord | null = null;
  private loginLimiter = new SlidingWindowLimiter(10, 5 * 60 * 1000);

  constructor(opts: { envPassword: string; sessionSecret: string; storePath: string }) {
    this.envPassword = opts.envPassword;
    this.sessionSecret = opts.sessionSecret;
    this.storePath = path.resolve(opts.storePath);
    this.loadClaimed();
  }

  private loadClaimed(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as StoredOperatorRecord;
      if (raw?.saltHex && raw?.hashHex) {
        this.claimed = raw;
      }
    } catch {
      this.claimed = null;
    }
  }

  private saveClaimed(rec: StoredOperatorRecord): void {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.storePath);
    this.claimed = rec;
  }

  getStatus(): { configured: boolean; source: 'ENV' | 'CLAIMED' | 'UNSET'; setupRequired: boolean } {
    if (this.envPassword) {
      return { configured: true, source: 'ENV', setupRequired: false };
    }
    if (this.claimed) {
      return { configured: true, source: 'CLAIMED', setupRequired: false };
    }
    return { configured: false, source: 'UNSET', setupRequired: true };
  }

  claimFirstRunPassword(password: string): { ok: true; token: string; expiresAtMs: number } | { ok: false; status: number; message: string } {
    if (this.envPassword || this.claimed) {
      return { ok: false, status: 409, message: 'Operator password is already configured.' };
    }
    if (password.length < 10) {
      return { ok: false, status: 400, message: 'Choose a password of at least 10 characters.' };
    }
    const { saltHex, hashHex } = hashOperatorPassword(password);
    this.saveClaimed({ saltHex, hashHex, claimedAtMs: Date.now() });
    const session = signOperatorToken(this.sessionSecret);
    return { ok: true, ...session };
  }

  login(password: string, ipKey: string): { ok: true; token: string; expiresAtMs: number } | { ok: false; status: number; message: string } {
    if (!this.loginLimiter.allow(ipKey)) {
      return { ok: false, status: 429, message: 'Too many login attempts. Please wait a few minutes.' };
    }
    if (this.envPassword) {
      if (!safeEqualStrings(password, this.envPassword)) {
        return { ok: false, status: 401, message: 'Invalid operator password.' };
      }
      return { ok: true, ...signOperatorToken(this.sessionSecret) };
    }
    if (!this.claimed) {
      return { ok: false, status: 412, message: 'Operator password not set yet. Complete first-run setup.' };
    }
    if (!verifyOperatorPasswordHash(password, this.claimed.saltHex, this.claimed.hashHex)) {
      return { ok: false, status: 401, message: 'Invalid operator password.' };
    }
    return { ok: true, ...signOperatorToken(this.sessionSecret) };
  }

  verifyToken(token: string | undefined | null): boolean {
    return verifyOperatorToken(token, this.sessionSecret);
  }

  extractBearer(req: express.Request): string | null {
    const header = String(req.headers.authorization || '');
    if (header.toLowerCase().startsWith('bearer ')) {
      return header.slice(7).trim();
    }
    return null;
  }

  requireAuth(): express.RequestHandler {
    return (req, res, next) => {
      const token = this.extractBearer(req);
      if (!this.verifyToken(token)) {
        return res.status(401).json({
          error: 'OPERATOR_AUTH_REQUIRED',
          message: 'Sign in at /console to access operator endpoints.',
          setupRequired: this.getStatus().setupRequired,
        });
      }
      return next();
    };
  }
}
