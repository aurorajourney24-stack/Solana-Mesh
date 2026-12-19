import type { AssetIntelligence, CanonicalEvent } from '../../shared/types';

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportAsNdjson(
  events: CanonicalEvent[],
  assets: AssetIntelligence[]
): string {
  const lines: string[] = [];
  for (const a of assets) {
    lines.push(JSON.stringify({ record_type: 'asset_intelligence', ...a }));
  }
  for (const e of events) {
    lines.push(JSON.stringify({ record_type: 'canonical_event', ...e }));
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

export function exportAssetsAsCsv(assets: AssetIntelligence[]): string {
  const headers = [
    'chain_id',
    'asset_id',
    'symbol',
    'name',
    'decimals',
    'total_supply',
    'mint_authority_revoked',
    'freeze_authority_revoked',
    'top10_holder_pct',
    'top20_holder_pct',
    'largest_holder_pct',
    'bonding_curve_pct',
    'deployer_wallet',
    'deployer_prior_mints',
    'deployer_risk_tier',
    'composite_score',
    'slot_indexed',
    'updated_at_ms',
  ];
  const rows = assets.map((a) =>
    headers.map((h) => escapeCsvCell((a as unknown as Record<string, unknown>)[h])).join(',')
  );
  return [headers.join(','), ...rows].join('\n') + '\n';
}

export function estimateColdStorageCost(eventsCount: number, assetsCount: number): {
  estimatedMb: number;
  r2MonthlyCostUsd: number;
  s3MonthlyCostUsd: number;
  eventsCount: number;
  assetsCount: number;
} {
  // Approximate compressed JSON/Parquet footprint: ~1.2 KB per event, ~2.4 KB per asset snapshot
  const estimatedBytes = eventsCount * 1200 + assetsCount * 2400;
  const estimatedMb = Math.round((estimatedBytes / (1024 * 1024)) * 100) / 100;
  const estimatedGb = Math.max(estimatedMb / 1024, 0.001);
  return {
    estimatedMb,
    r2MonthlyCostUsd: Number((estimatedGb * 0.015).toFixed(4)),
    s3MonthlyCostUsd: Number((estimatedGb * 0.023).toFixed(4)),
    eventsCount,
    assetsCount,
  };
}
