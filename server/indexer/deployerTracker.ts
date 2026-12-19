import type { DeployerReputation } from '../../shared/types';
import type { StorageRepository } from '../storage/repository';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export async function recordDeployerActivity(
  repo: StorageRepository,
  input: {
    wallet: string;
    mint: string;
    top10HolderPct: number;
    cleanAuthority: boolean;
    migrated?: boolean;
    nowMs?: number;
  }
): Promise<DeployerReputation> {
  const now = input.nowMs ?? Date.now();
  const existing = await repo.getDeployerReputation('solana', input.wallet);

  if (!existing) {
    const tags: string[] = [];
    if (input.cleanAuthority) tags.push('CLEAN_AUTHORITY');
    if (input.migrated) tags.push('VERIFIED_GRADUATOR');
    const score = Math.min(100, Math.max(20, 68 + (input.cleanAuthority ? 12 : -15) + (input.migrated ? 15 : 0)));
    const rep: DeployerReputation = {
      chain_id: 'solana',
      wallet_address: input.wallet,
      first_seen_ms: now,
      total_mints_launched: 1,
      migrated_count: input.migrated ? 1 : 0,
      flagged_rug_count: 0,
      avg_initial_top10_pct: Number(input.top10HolderPct.toFixed(2)),
      reputation_score: score,
      tags,
      recent_mints: [input.mint],
      recent_launch_timestamps_ms: [now],
    };
    await repo.upsertDeployerReputation(rep);
    return rep;
  }

  const isNewMint = !existing.recent_mints.includes(input.mint);
  const totalMints = isNewMint ? existing.total_mints_launched + 1 : existing.total_mints_launched;
  const migratedCount = input.migrated ? existing.migrated_count + 1 : existing.migrated_count;
  const recentMints = isNewMint
    ? [input.mint, ...existing.recent_mints].slice(0, 25)
    : existing.recent_mints;
  const recentTimestamps = isNewMint
    ? [now, ...existing.recent_launch_timestamps_ms].filter((t) => now - t <= ONE_DAY_MS)
    : existing.recent_launch_timestamps_ms.filter((t) => now - t <= ONE_DAY_MS);

  const avgTop10 = Number(
    (
      (existing.avg_initial_top10_pct * existing.total_mints_launched + input.top10HolderPct) /
      Math.max(1, existing.total_mints_launched + (isNewMint ? 1 : 0))
    ).toFixed(2)
  );

  const tags = new Set<string>(existing.tags);
  if (input.cleanAuthority) tags.add('CLEAN_AUTHORITY');
  if (migratedCount > 0) tags.add('VERIFIED_GRADUATOR');

  // Serial-deployer heuristic: >=3 ungraduated launches within 24h
  const isSerial = recentTimestamps.length >= 3 && migratedCount === 0;
  if (isSerial) {
    tags.add('SERIAL_DEPLOYER');
  }

  let score = 68;
  if (input.cleanAuthority) score += 10;
  else score -= 18;
  if (migratedCount > 0) score += Math.min(20, migratedCount * 8);
  if (isSerial) score -= 35;
  if (existing.flagged_rug_count > 0) score -= existing.flagged_rug_count * 25;
  if (avgTop10 > 60) score -= 12;

  const rep: DeployerReputation = {
    ...existing,
    total_mints_launched: totalMints,
    migrated_count: migratedCount,
    avg_initial_top10_pct: avgTop10,
    reputation_score: Math.min(100, Math.max(0, Math.round(score))),
    tags: Array.from(tags),
    recent_mints: recentMints,
    recent_launch_timestamps_ms: recentTimestamps,
  };
  await repo.upsertDeployerReputation(rep);
  return rep;
}
