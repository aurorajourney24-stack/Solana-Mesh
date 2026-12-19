import WebSocket from 'ws';
import type { AssetIntelligence, MeshSnapshot } from '../../shared/types';
import type { MultiRpcRouter } from '../rpc/router';
import { isValidSolanaAddress } from '../security/crypto';
import type { StorageRepository } from '../storage/repository';
import { analyzeSolanaMint } from './solanaAnalyzer';

const PUMPPORTAL_WS_URL = 'wss://pumpportal.fun/api/data';

interface DiscoveryJob {
  mint: string;
  symbol?: string;
  name?: string;
  deployerWallet?: string;
  virtualSolReserves?: number;
  virtualTokenReserves?: number;
  bondingCurveAddress?: string;
  signature?: string;
  migrated?: boolean;
}

/**
 * Connects to PumpPortal WebSocket subscribing EXCLUSIVELY to free discovery methods:
 *   - subscribeNewToken
 *   - subscribeMigration
 * NEVER sends subscribeTokenTrade or subscribeAccountTrade.
 */
export class PumpDiscoveryConnector {
  private ws: WebSocket | null = null;
  private status: MeshSnapshot['pumpStreamStatus'] = 'DISCONNECTED';
  private eventsReceived = 0;
  private queue: DiscoveryJob[] = [];
  private activeWorkers = 0;
  private concurrency = 3;
  private enabled = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private router: MultiRpcRouter;
  private repo: StorageRepository;
  private onStatus?: (status: MeshSnapshot['pumpStreamStatus'], eventsReceived: number) => void;
  private onAsset?: (asset: AssetIntelligence) => void;

  constructor(
    router: MultiRpcRouter,
    repo: StorageRepository,
    callbacks?: {
      onStatus?: (status: MeshSnapshot['pumpStreamStatus'], eventsReceived: number) => void;
      onAsset?: (asset: AssetIntelligence) => void;
    }
  ) {
    this.router = router;
    this.repo = repo;
    this.onStatus = callbacks?.onStatus;
    this.onAsset = callbacks?.onAsset;
  }

  getStatus(): { status: MeshSnapshot['pumpStreamStatus']; eventsReceived: number } {
    return { status: this.status, eventsReceived: this.eventsReceived };
  }

  setConcurrency(n: number): void {
    this.concurrency = Math.min(10, Math.max(2, Math.round(n)));
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.connect();
    } else {
      this.disconnect();
    }
  }

  private updateStatus(s: MeshSnapshot['pumpStreamStatus']): void {
    this.status = s;
    this.onStatus?.(s, this.eventsReceived);
  }

  private connect(): void {
    if (this.ws || !this.enabled) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.updateStatus('CONNECTING');
    try {
      const ws = new WebSocket(PUMPPORTAL_WS_URL);
      this.ws = ws;

      ws.on('open', () => {
        if (!this.enabled) {
          ws.close();
          return;
        }
        this.updateStatus('CONNECTED');
        // FREE discovery subscriptions only
        ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
        ws.send(JSON.stringify({ method: 'subscribeMigration' }));
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(String(data)) as Record<string, unknown>;
          const mint = typeof msg.mint === 'string' ? msg.mint : '';
          if (!isValidSolanaAddress(mint)) return;
          this.eventsReceived += 1;
          this.onStatus?.(this.status, this.eventsReceived);

          const isMigration = msg.txType === 'migrate' || msg.event === 'migration';
          const vSolRaw = Number(msg.vSolInBondingCurve);
          const vTokRaw = Number(msg.vTokensInBondingCurve);

          if (this.queue.length < 40) {
            this.queue.push({
              mint,
              symbol: typeof msg.symbol === 'string' ? msg.symbol.slice(0, 16) : undefined,
              name: typeof msg.name === 'string' ? msg.name.slice(0, 48) : undefined,
              deployerWallet:
                typeof msg.traderPublicKey === 'string' && isValidSolanaAddress(msg.traderPublicKey)
                  ? msg.traderPublicKey
                  : undefined,
              virtualSolReserves: Number.isFinite(vSolRaw) && vSolRaw > 0 ? vSolRaw : undefined,
              virtualTokenReserves: Number.isFinite(vTokRaw) && vTokRaw > 0 ? vTokRaw : undefined,
              bondingCurveAddress:
                typeof msg.bondingCurveKey === 'string' ? msg.bondingCurveKey : undefined,
              signature: typeof msg.signature === 'string' ? msg.signature : undefined,
              migrated: isMigration,
            });
            this.drainQueue();
          }
        } catch {
          // Ignore malformed WS frames
        }
      });

      ws.on('error', () => {
        this.updateStatus('ERROR');
      });

      ws.on('close', () => {
        this.ws = null;
        if (this.enabled) {
          this.updateStatus('CONNECTING');
          this.reconnectTimer = setTimeout(() => this.connect(), 5000);
        } else {
          this.updateStatus('DISCONNECTED');
        }
      });
    } catch {
      this.ws = null;
      this.updateStatus('ERROR');
    }
  }

  private drainQueue(): void {
    while (this.activeWorkers < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.activeWorkers += 1;
      analyzeSolanaMint(job.mint, this.router, this.repo, {
        symbol: job.symbol,
        name: job.name,
        deployerWallet: job.deployerWallet,
        virtualSolReserves: job.virtualSolReserves,
        virtualTokenReserves: job.virtualTokenReserves,
        bondingCurveAddress: job.bondingCurveAddress,
        signature: job.signature,
        migrated: job.migrated,
        source: 'INDEXER',
      })
        .then((asset) => {
          this.onAsset?.(asset);
        })
        .catch(() => {
          // Keep stream resilient if an individual mint RPC lookup fails
        })
        .finally(() => {
          this.activeWorkers -= 1;
          this.drainQueue();
        });
    }
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.queue = [];
    this.updateStatus('DISCONNECTED');
  }
}
