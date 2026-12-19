import crypto from 'node:crypto';
import type { Response } from 'express';
import type { StorageRepository } from '../storage/repository';
import type { AuthenticatedRequest } from './authMiddleware';

export interface MeteredOutcome {
  endpoint: string;
  assetsQueried: number;
  metricsRequested: string[];
  creditCost: number;
  cacheStatus: 'HIT' | 'MISS' | 'PARTIAL' | 'BYPASS';
  upstreamProvider: string;
  slotServed: number | null;
  statusCode: number;
}

export async function ensureCredits(
  req: AuthenticatedRequest,
  res: Response,
  requiredCredits: number
): Promise<boolean> {
  const remaining = req.tenant?.credits_remaining ?? 0;
  if (remaining < requiredCredits) {
    res.setHeader('X-Credits-Cost', '0');
    res.setHeader('X-Credits-Remaining', String(remaining));
    res.status(402).json({
      error: 'PAYMENT_REQUIRED',
      message: `Insufficient credits. Required: ${requiredCredits}, Available: ${remaining}.`,
      required_credits: requiredCredits,
      credits_remaining: remaining,
    });
    return false;
  }
  return true;
}

export async function finalizeMeteredResponse(
  repo: StorageRepository,
  req: AuthenticatedRequest,
  res: Response,
  outcome: MeteredOutcome
): Promise<number> {
  const latencyMs = Math.max(0, Date.now() - (req.startTimeMs || Date.now()));
  // Fair Billing Rule: 0 credit charge on 5xx errors
  const effectiveCost = outcome.statusCode >= 500 ? 0 : Math.max(0, Math.round(outcome.creditCost));

  let remaining = req.tenant?.credits_remaining ?? 0;
  if (req.tenant && effectiveCost > 0) {
    try {
      remaining = await repo.adjustTenantCredits(
        req.tenant.id,
        -effectiveCost,
        `API ${outcome.endpoint}`,
        req.requestId || 'api'
      );
      req.tenant.credits_remaining = remaining;
    } catch {
      // Keep header safe
    }
  }

  res.setHeader('X-Credits-Cost', String(effectiveCost));
  res.setHeader('X-Credits-Remaining', String(remaining));
  res.setHeader('X-Cache-Status', outcome.cacheStatus);
  res.setHeader('X-Upstream-Provider', outcome.upstreamProvider);
  res.setHeader('X-Slot-Served', String(outcome.slotServed ?? 0));
  res.setHeader('X-Response-Time-Ms', String(latencyMs));

  if (req.tenant && req.apiKey) {
    void repo.insertUsageLog({
      id: `ul_${crypto.randomUUID().slice(0, 12)}`,
      tenant_id: req.tenant.id,
      key_id: req.apiKey.key_id,
      endpoint: outcome.endpoint,
      assets_queried: outcome.assetsQueried,
      metrics_requested: outcome.metricsRequested,
      credit_cost: effectiveCost,
      cache_status: outcome.cacheStatus,
      upstream_provider: outcome.upstreamProvider,
      latency_ms: latencyMs,
      status_code: outcome.statusCode,
      slot_served: outcome.slotServed,
      timestamp_ms: Date.now(),
    });
  }

  return effectiveCost;
}
