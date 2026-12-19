import type { RoutingPolicy, RpcProviderConfig, WaterfallEvent } from '../../shared/types';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown[];
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface RuntimeProviderEntry {
  config: RpcProviderConfig;
  rawUrl: string;
  headers: Record<string, string>;
}

export interface RouteCallOptions {
  policy?: RoutingPolicy;
  minContextSlot?: number;
  source?: WaterfallEvent['source'];
  bypassCache?: boolean;
  commitment?: 'processed' | 'confirmed' | 'finalized';
  allowLaggingForFinalized?: boolean;
  timeoutMs?: number;
  providerOverrideId?: string;
}

export interface RouteCallResult<T = unknown> {
  result: T;
  providerId: string;
  providerLabel: string;
  slotServed: number | null;
  latencyMs: number;
  cacheStatus: 'HIT' | 'MISS' | 'BYPASS';
  unitsCost: number;
  estimatedUsdSaved: number;
}
