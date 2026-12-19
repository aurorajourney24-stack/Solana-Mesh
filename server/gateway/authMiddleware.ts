import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { SlidingWindowRateLimiter } from '../rpc/rateLimiter';
import { sha256Hex } from '../security/crypto';
import type {
  StorageRepository,
  StoredApiKeyRecord,
  StoredTenantRecord,
} from '../storage/repository';

export interface AuthenticatedRequest extends Request {
  requestId?: string;
  startTimeMs?: number;
  apiKey?: StoredApiKeyRecord;
  tenant?: StoredTenantRecord;
  rateLimitRemaining?: number;
}

export class ApiAuthService {
  private repo: StorageRepository;
  private limiter = new SlidingWindowRateLimiter();
  private keyCache = new Map<string, { record: StoredApiKeyRecord; cachedAt: number }>();

  constructor(repo: StorageRepository) {
    this.repo = repo;
  }

  invalidateCache(keyHash?: string): void {
    if (keyHash) {
      this.keyCache.delete(keyHash);
    } else {
      this.keyCache.clear();
    }
  }

  extractRawKey(req: Request): string | null {
    const auth = req.header('authorization');
    if (auth && auth.toLowerCase().startsWith('bearer ')) {
      const token = auth.slice(7).trim();
      if (token) return token;
    }
    const headerKey = req.header('x-api-key');
    if (headerKey && headerKey.trim()) return headerKey.trim();
    // Allow query param strictly for browser EventSource SSE connections
    if (req.path === '/stream' && typeof req.query.api_key === 'string' && req.query.api_key.trim()) {
      return req.query.api_key.trim();
    }
    return null;
  }

  authenticate() {
    return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      req.requestId = `req_${crypto.randomUUID().slice(0, 12)}`;
      req.startTimeMs = Date.now();
      res.setHeader('X-Request-Id', req.requestId);

      const rawKey = this.extractRawKey(req);
      if (!rawKey) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Missing API key. Supply Authorization: Bearer sm_live_... or x-api-key header.',
        });
      }

      const keyHash = sha256Hex(rawKey);
      let keyRecord: StoredApiKeyRecord | null = null;
      const cached = this.keyCache.get(keyHash);
      if (cached && Date.now() - cached.cachedAt < 10_000) {
        keyRecord = cached.record;
      } else {
        keyRecord = await this.repo.getApiKeyByHash(keyHash);
        if (keyRecord) {
          this.keyCache.set(keyHash, { record: keyRecord, cachedAt: Date.now() });
        }
      }

      if (!keyRecord || !keyRecord.is_active) {
        return res.status(401).json({
          error: 'INVALID_API_KEY',
          message: 'API key is invalid or has been revoked.',
        });
      }

      const tenant = await this.repo.getTenant(keyRecord.tenant_id);
      if (!tenant) {
        return res.status(401).json({
          error: 'TENANT_NOT_FOUND',
          message: 'Associated tenant account was not found.',
        });
      }

      // Per-key sliding-window RPS limit
      const rl = this.limiter.tryAcquire(`key:${keyRecord.key_id}`, keyRecord.rps_limit);
      res.setHeader('X-RateLimit-Limit', String(keyRecord.rps_limit));
      res.setHeader('X-RateLimit-Remaining', String(rl.remaining));

      if (!rl.allowed) {
        res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterSec)));
        return res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message: `Exceeded ${keyRecord.rps_limit} requests/second limit.`,
          retry_after_sec: rl.retryAfterSec,
        });
      }

      req.apiKey = keyRecord;
      req.tenant = tenant;
      req.rateLimitRemaining = rl.remaining;

      // Update last_used_ms asynchronously
      keyRecord.last_used_ms = Date.now();
      void this.repo.upsertApiKey(keyRecord);

      return next();
    };
  }

  requireModule(moduleScope: string) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const allowed = req.apiKey?.allowed_modules || [];
      if (!allowed.includes(moduleScope)) {
        return res.status(403).json({
          error: 'MODULE_NOT_ENTITLED',
          missing_module: moduleScope,
          message: `API key lacks required module scope '${moduleScope}'. Upgrade tier or add scope in Gateway & Tenants.`,
        });
      }
      return next();
    };
  }
}
