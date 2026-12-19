import type { AssetIntelligence } from '../../shared/types';
import type { MultiRpcRouter } from '../rpc/router';
import type { StorageRepository } from '../storage/repository';
import { analyzeSolanaMint } from './solanaAnalyzer';

export class FinalizedReconciler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private router: MultiRpcRouter;
  private repo: StorageRepository;
  private onAsset?: (asset: AssetIntelligence) => void;

  constructor(
    router: MultiRpcRouter,
    repo: StorageRepository,
    onAsset?: (asset: AssetIntelligence) => void
  ) {
    this.router = router;
    this.repo = repo;
    this.onAsset = onAsset;
  }

  start(intervalMinutes: number): void {
    this.stop();
    const ms = Math.max(60_000, intervalMinutes * 60_000);
    this.timer = setInterval(() => {
      void this.reconcileStaleAssets(10, intervalMinutes);
    }, ms);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async reconcileStaleAssets(
    maxBatch = 10,
    olderThanMinutes = 0
  ): Promise<{ checked: number; updated: number; failed: number }> {
    if (this.isRunning) return { checked: 0, updated: 0, failed: 0 };
    this.isRunning = true;
    let checked = 0;
    let updated = 0;
    let failed = 0;

    try {
      const assets = await this.repo.listAssetIntelligence({ limit: maxBatch * 3 });
      const cutoff = Date.now() - olderThanMinutes * 60_000;
      const targets = assets
        .filter((a) => olderThanMinutes === 0 || a.updated_at_ms < cutoff || a.commitment !== 'finalized')
        .slice(0, maxBatch);

      for (const a of targets) {
        checked += 1;
        try {
          const fresh = await analyzeSolanaMint(a.asset_id, this.router, this.repo, {
            symbol: a.symbol,
            name: a.name,
            deployerWallet: a.deployer_wallet || undefined,
            virtualSolReserves: a.virtual_sol_reserves ?? undefined,
            virtualTokenReserves: a.virtual_token_reserves ?? undefined,
            commitment: 'finalized',
            bypassCache: true,
            source: 'INDEXER',
          });
          updated += 1;
          this.onAsset?.(fresh);
        } catch {
          failed += 1;
        }
      }
      return { checked, updated, failed };
    } finally {
      this.isRunning = false;
    }
  }
}
