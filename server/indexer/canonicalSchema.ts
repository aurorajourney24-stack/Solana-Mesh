import type { CanonicalEvent, HolderAccountSample } from '../../shared/types';

export function computeBondingCurveMetrics(
  virtualSolReserves: number | null | undefined,
  virtualTokenReserves: number | null | undefined,
  initialVirtualSol = 30,
  graduationTargetSol = 85
): {
  bondingCurvePct: number | null;
  impliedSpotPriceSol: number | null;
} {
  if (
    typeof virtualSolReserves !== 'number' ||
    !Number.isFinite(virtualSolReserves) ||
    virtualSolReserves <= 0
  ) {
    return { bondingCurvePct: null, impliedSpotPriceSol: null };
  }
  const span = Math.max(1, graduationTargetSol - initialVirtualSol);
  const rawPct = ((virtualSolReserves - initialVirtualSol) / span) * 100;
  const bondingCurvePct = Number(Math.min(100, Math.max(0, rawPct)).toFixed(2));
  const impliedSpotPriceSol =
    typeof virtualTokenReserves === 'number' &&
    Number.isFinite(virtualTokenReserves) &&
    virtualTokenReserves > 0
      ? Number((virtualSolReserves / virtualTokenReserves).toExponential(4))
      : null;
  return { bondingCurvePct, impliedSpotPriceSol };
}

export function computeHolderConcentration(
  largestAccounts: Array<{ address: string; amount: string; uiAmount: number }>,
  totalUiSupply: number
): {
  largestHolderPct: number;
  top10HolderPct: number;
  top20HolderPct: number;
  hhiIndex: number;
  samples: HolderAccountSample[];
} {
  if (!largestAccounts.length || totalUiSupply <= 0) {
    return {
      largestHolderPct: 0,
      top10HolderPct: 0,
      top20HolderPct: 0,
      hhiIndex: 0,
      samples: [],
    };
  }

  const samples: HolderAccountSample[] = largestAccounts
    .map((acc) => {
      const ui = Number.isFinite(acc.uiAmount) ? acc.uiAmount : 0;
      const pct = Math.min(100, Math.max(0, (ui / totalUiSupply) * 100));
      return {
        address: acc.address,
        amount: acc.amount,
        uiAmount: ui,
        pctOfSupply: Number(pct.toFixed(4)),
      };
    })
    .sort((a, b) => b.pctOfSupply - a.pctOfSupply);

  const largestHolderPct = Number((samples[0]?.pctOfSupply || 0).toFixed(2));
  const top10HolderPct = Number(
    Math.min(
      100,
      samples.slice(0, 10).reduce((sum, s) => sum + s.pctOfSupply, 0)
    ).toFixed(2)
  );
  const top20HolderPct = Number(
    Math.min(
      100,
      samples.slice(0, 20).reduce((sum, s) => sum + s.pctOfSupply, 0)
    ).toFixed(2)
  );
  // Herfindahl–Hirschman Index (0..10000 scale across sampled accounts)
  const hhiIndex = Math.round(
    samples.slice(0, 20).reduce((sum, s) => sum + s.pctOfSupply * s.pctOfSupply, 0)
  );

  return {
    largestHolderPct,
    top10HolderPct,
    top20HolderPct,
    hhiIndex,
    samples: samples.slice(0, 20),
  };
}

export function buildCanonicalEvent(input: {
  assetId: string;
  sourceModule: CanonicalEvent['source_module'];
  eventType: CanonicalEvent['event_type'];
  slot: number;
  signature: string;
  actorWallet?: string;
  amountNative?: number;
  amountToken?: number;
  instructionIndex?: number;
  protocolMeta?: Record<string, unknown>;
}): CanonicalEvent {
  return {
    chain_id: 'solana',
    asset_id: input.assetId,
    source_module: input.sourceModule,
    event_type: input.eventType,
    slot: input.slot || 0,
    block_time: Math.floor(Date.now() / 1000),
    signature: input.signature || `audit-${input.assetId.slice(0, 12)}-${input.slot}`,
    instruction_index: input.instructionIndex ?? 0,
    actor_wallet: input.actorWallet || 'unknown',
    amount_native: input.amountNative ?? 0,
    amount_token: input.amountToken ?? 0,
    protocol_meta: input.protocolMeta || {},
  };
}
