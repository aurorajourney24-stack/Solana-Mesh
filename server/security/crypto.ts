import crypto from 'node:crypto';
import net from 'node:net';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function generateApiKey(): { rawKey: string; prefix: string; hash: string } {
  const token = crypto.randomBytes(24).toString('base64url');
  const rawKey = `sm_live_${token}`;
  const prefix = rawKey.slice(0, 14);
  const hash = sha256Hex(rawKey);
  return { rawKey, prefix, hash };
}

export function generateSigningSecret(): { rawSecret: string; prefix: string } {
  const rawSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  return { rawSecret, prefix: rawSecret.slice(0, 12) };
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `••••${value.slice(-4)}`;
}

/**
 * Redacts API keys from RPC URLs so plaintext secrets never leave server RAM.
 */
export function maskRpcUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    // Redact query params like api-key, api_key, dkey, key, token
    for (const key of Array.from(u.searchParams.keys())) {
      const val = u.searchParams.get(key) || '';
      if (/key|token|secret|auth/i.test(key) || val.length >= 16) {
        u.searchParams.set(key, maskSecret(val));
      }
    }
    // Redact path tokens that look like API keys (>=16 chars hex/base64url)
    const segments = u.pathname.split('/').map((seg) => {
      if (!seg) return seg;
      if (seg === 'solana' || seg === 'v2' || seg === 'api-key' || seg === 'mainnet') {
        return seg;
      }
      if (seg.length >= 16 && /^[A-Za-z0-9_-]+$/.test(seg)) {
        return maskSecret(seg);
      }
      return seg;
    });
    u.pathname = segments.join('/');
    // Decode bullet character so UI displays cleanly
    return u.toString().replace(/%E2%80%A2/g, '•');
  } catch {
    return rawUrl.length > 12 ? `${rawUrl.slice(0, 8)}••••${rawUrl.slice(-4)}` : '••••';
  }
}

/**
 * Strips any URL or credential fragment from error messages before logging/sending.
 */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown error');
  return raw
    .replace(/https?:\/\/[^\s"'<>]+/gi, (m) => maskRpcUrl(m))
    .replace(/api[-_]?key=[^&\s"']+/gi, 'api-key=••••')
    .replace(/dkey=[^&\s"']+/gi, 'dkey=••••')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ••••')
    .slice(0, 260);
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().trim().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h === 'metadata.google.internal' ||
    h === '::1' ||
    h === '0:0:0:0:0:0:0:1' ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80')
  ) {
    return true;
  }
  const ipVer = net.isIP(h);
  if (ipVer === 4) return isPrivateOrBlockedIpv4(h);
  if (ipVer === 6 && h.startsWith('::ffff:')) {
    return isPrivateOrBlockedIpv4(h.slice(7));
  }
  return false;
}

export function validateExternalHttpUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Loopback, private network, and link-local hosts are blocked.' };
  }
  return { ok: true, url: parsed.toString() };
}

export function isValidSolanaAddress(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.trim());
}
