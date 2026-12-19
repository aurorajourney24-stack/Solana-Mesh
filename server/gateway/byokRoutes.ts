import express from 'express';
import type { MultiRpcRouter } from '../rpc/router';
import type { RuntimeProviderEntry } from '../rpc/types';
import { sanitizeErrorMessage, validateExternalHttpUrl } from '../security/crypto';
import { decryptRecordWithMasterKey, inferCatalogId } from '../security/vault';
import type { StorageRepository } from '../storage/repository';
import type { ApiAuthService, AuthenticatedRequest } from './authMiddleware';
import { ensureCredits, finalizeMeteredResponse } from './meteringMiddleware';

/**
 * Option-B Strict BYOK Isolation Router (/api/v1/byok/rpc).
 * Strictly REJECTS operator pool keys and executes ONLY against the authenticated tenant's own
 * encrypted BYOK upstream URLs.
 */
export function createByokRouter(deps: {
  repo: StorageRepository;
  router: MultiRpcRouter;
  auth: ApiAuthService;
}) {
  const r = express.Router();
  const { repo, router, auth } = deps;

  r.post(
    '/rpc',
    auth.authenticate(),
    auth.requireModule('byok:router'),
    async (req: AuthenticatedRequest, res) => {
      const tenant = req.tenant!;
      const body = req.body as {
        jsonrpc?: string;
        id?: string | number;
        method?: string;
        params?: unknown[];
      };

      if (!body || typeof body.method !== 'string' || !body.method.trim()) {
        return res.status(400).json({
          jsonrpc: '2.0',
          id: body?.id ?? null,
          error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request: missing method.' },
        });
      }

      // Strictly reject any attempt to force operator pool providers
      const encryptedSlots = (tenant.byok_encrypted_slots || []).filter((s) => s.enabled);
      if (encryptedSlots.length === 0) {
        return res.status(403).json({
          jsonrpc: '2.0',
          id: body.id ?? null,
          error: {
            code: -32001,
            message:
              'Option-B BYOK Isolation: no tenant BYOK RPC keys configured. Operator pool keys are never exposed for raw JSON-RPC proxy.',
          },
        });
      }

      if (!(await ensureCredits(req, res, 1))) return;

      const byokPool: RuntimeProviderEntry[] = [];
      for (const slot of encryptedSlots) {
        try {
          const decryptedUrl = decryptRecordWithMasterKey(slot.encryptedUrl);
          const check = validateExternalHttpUrl(decryptedUrl);
          if (!check.ok) continue;
          byokPool.push({
            rawUrl: check.url,
            headers: {},
            config: {
              id: `byok_${tenant.id}_${slot.id}`,
              label: `BYOK:${slot.label}`,
              catalogId: inferCatalogId(slot.label, check.url),
              region: slot.region || 'custom',
              role: 'PRIMARY_READ',
              billingModel: 'DEDICATED_FLAT',
              tierLabel: 'Tenant BYOK',
              monthlyPriceUsd: 0,
              monthlyBudgetUnits: 1_000_000_000,
              usedUnitsMonth: 0,
              usedBytesMonth: 0,
              rpsLimit: 100,
              estimatedCostPerMillionUnitsUsd: 0,
              bandwidthUsdPerGb: 0,
              priorityWeight: slot.priorityWeight || 100,
              hardBudgetCutoffPct: 100,
              allowedMethods: [],
              blockedMethods: [],
              methodWeightOverrides: {},
              enabled: true,
              isPublicDiagnosticOnly: false,
              maskedUrl: slot.maskedUrl,
              hasSecret: true,
              supportsWebSocket: true,
              supportsYellowstoneGrpc: false,
              supportsArchive: true,
              supportsGetProgramAccounts: true,
              supportsStakedSend: false,
              customHeadersKeys: [],
              createdAtMs: slot.createdAtMs,
            },
          });
        } catch {
          // Skip undecryptable slot
        }
      }

      if (!byokPool.length) {
        return res.status(403).json({
          jsonrpc: '2.0',
          id: body.id ?? null,
          error: { code: -32002, message: 'No valid decryptable BYOK upstream URLs available.' },
        });
      }

      try {
        const result = await router.executeAgainstPool(
          byokPool,
          body.method,
          Array.isArray(body.params) ? body.params : [],
          { source: 'BYOK', bypassCache: false },
          true
        );

        await finalizeMeteredResponse(repo, req, res, {
          endpoint: '/api/v1/byok/rpc',
          assetsQueried: 1,
          metricsRequested: [body.method],
          creditCost: 1, // flat 1 credit platform routing fee, $0 operator upstream cost
          cacheStatus: result.cacheStatus,
          upstreamProvider: result.providerLabel,
          slotServed: result.slotServed,
          statusCode: 200,
        });

        return res.json({
          jsonrpc: '2.0',
          id: body.id ?? 1,
          result: result.result,
        });
      } catch (err) {
        await finalizeMeteredResponse(repo, req, res, {
          endpoint: '/api/v1/byok/rpc',
          assetsQueried: 1,
          metricsRequested: [body.method],
          creditCost: 0,
          cacheStatus: 'MISS',
          upstreamProvider: 'byok-upstream',
          slotServed: null,
          statusCode: 502,
        });
        return res.status(502).json({
          jsonrpc: '2.0',
          id: body.id ?? null,
          error: { code: -32003, message: sanitizeErrorMessage(err) },
        });
      }
    }
  );

  return r;
}
