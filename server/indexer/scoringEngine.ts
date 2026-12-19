import type {
  DeployerRiskTier,
  ExternalEnrichmentSignals,
  ScoreBreakdown,
} from '../../shared/types';

export interface ScoringInput {
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  top10HolderPct: number;
  largestHolderPct: number;
  holderSampleCount?: number;
  deployerReputationScore: number | null; // 0-100
  deployerTags: string[];
  bondingCurvePct: number | null;
  virtualSolReserves: number | null;
  slotIndexed: number;
  tipSlot: number;
  externalSignals?: ExternalEnrichmentSignals | null;
}

export interface ScoringOutput {
  compositeScore: number;
  breakdown: ScoreBreakdown;
  deployerRiskTier: DeployerRiskTier;
}

/**
 * Deterministic 0-100 Option-A derivative conviction & safety score.
 * Authority Safety (30) + Holder Distribution (25) + Deployer Rep (20) + Momentum/Liquidity (15) + Freshness (10)
 * minus corroborated external forensics penalties (RugCheck / GoPlus when available).
 */
export function computeCompositeScore(input: ScoringInput): ScoringOutput {
  const riskFlags: string[] = [];
  const sourcesUsed: string[] = ['Solana On-Chain RPC'];
  const ext = input.externalSignals || null;
  if (ext?.sourcesSucceeded?.length) {
    for (const s of ext.sourcesSucceeded) {
      if (!sourcesUsed.includes(s)) sourcesUsed.push(s);
    }
  }

  // 1. Authority Safety (30 pts)
  let authoritySafety = 0;
  if (input.mintAuthorityRevoked) {
    authoritySafety += 18;
  } else {
    riskFlags.push('MINT_AUTHORITY_ACTIVE');
  }
  if (input.freezeAuthorityRevoked) {
    authoritySafety += 12;
  } else {
    riskFlags.push('FREEZE_AUTHORITY_ACTIVE');
  }

  // External forensics corroboration penalty (RugCheck v1 + GoPlus)
  let forensicsPenalty = 0;
  if (ext?.rugCheck?.ok) {
    if (ext.rugCheck.rugged) {
      forensicsPenalty += 25;
      riskFlags.push('RUGCHECK_RUGGED');
    } else if (
      typeof ext.rugCheck.scoreNormalized === 'number' &&
      ext.rugCheck.scoreNormalized >= 60
    ) {
      forensicsPenalty += 10;
      riskFlags.push('RUGCHECK_RISK_HIGH');
    } else if (ext.rugCheck.riskCount >= 3) {
      forensicsPenalty += 5;
      riskFlags.push('RUGCHECK_MULTIPLE_RISKS');
    }
  }
  if (ext?.goPlus?.ok && ext.goPlus.riskFlags.length > 0) {
    if (ext.goPlus.closable) {
      forensicsPenalty += 6;
      riskFlags.push('GOPLUS_CLOSABLE');
    }
    if (ext.goPlus.metadataMutable) {
      forensicsPenalty += 2;
      riskFlags.push('GOPLUS_MUTABLE_META');
    }
    if (ext.goPlus.mintable && input.mintAuthorityRevoked) {
      forensicsPenalty += 8;
      riskFlags.push('GOPLUS_MINTABLE');
    }
    if (ext.goPlus.freezable && input.freezeAuthorityRevoked) {
      forensicsPenalty += 6;
      riskFlags.push('GOPLUS_FREEZABLE');
    }
  }

  // 2. Holder Distribution (25 pts): 25 at <=20% top10 down to 0 at >=65%
  // If holder samples were unavailable from upstream RPC, award neutral 13/25 instead of 25/25.
  let holderDistribution: number;
  if (input.holderSampleCount === 0) {
    holderDistribution = 13;
    riskFlags.push('HOLDER_DATA_UNAVAILABLE');
  } else if (input.top10HolderPct <= 20) {
    holderDistribution = 25;
  } else if (input.top10HolderPct >= 65) {
    holderDistribution = 0;
  } else {
    holderDistribution = Math.round(((65 - input.top10HolderPct) / 45) * 25);
  }
  if ((input.holderSampleCount ?? 1) > 0) {
    if (input.top10HolderPct >= 60) {
      riskFlags.push('WHALE_CONCENTRATION_HIGH');
    } else if (input.top10HolderPct >= 45) {
      riskFlags.push('WHALE_CONCENTRATION_ELEVATED');
    }
    if (input.largestHolderPct >= 25) {
      riskFlags.push('SINGLE_HOLDER_DOMINANT');
    }
  }

  // 3. Deployer Reputation (20 pts)
  const depScore =
    input.deployerReputationScore !== null
      ? Math.min(100, Math.max(0, input.deployerReputationScore))
      : 65; // Neutral baseline for established/unknown SPL tokens
  const deployerReputation = Math.round((depScore / 100) * 20);
  if (input.deployerTags.includes('SERIAL_DEPLOYER')) {
    riskFlags.push('SERIAL_DEPLOYER_DETECTED');
  }

  // 4. Curve / Live DEX Liquidity Momentum (15 pts)
  let curveMomentum = 8; // Neutral fallback when neither bonding curve nor live DEX feed available
  let liquiditySource: string | null = null;
  if (input.bondingCurvePct !== null) {
    liquiditySource = 'Bonding Curve';
    const pct = input.bondingCurvePct;
    const hasReserves = (input.virtualSolReserves ?? 0) > 0;
    if (pct >= 25 && pct <= 75) {
      curveMomentum = hasReserves ? 15 : 10;
    } else if (pct > 75) {
      curveMomentum = hasReserves ? 13 : 9;
    } else if (pct >= 5) {
      curveMomentum = hasReserves ? 10 : 6;
    } else {
      curveMomentum = hasReserves ? 5 : 2;
      riskFlags.push('LOW_CURVE_LIQUIDITY');
    }
  } else if (ext?.dexScreener?.ok || ext?.geckoTerminal?.ok || ext?.raydiumV3?.ok) {
    const liqUsd = Math.max(
      ext.dexScreener?.liquidityUsd || 0,
      ext.geckoTerminal?.reserveUsd || 0,
      ext.raydiumV3?.topPoolTvlUsd || 0
    );
    const vol24hUsd = Math.max(
      ext.dexScreener?.volume24hUsd || 0,
      ext.geckoTerminal?.volume24hUsd || 0
    );
    const hasRaydium = Boolean(ext.raydiumV3?.ok && ext.raydiumV3.poolCount > 0);
    liquiditySource = ext.dexScreener?.ok
      ? 'DEXScreener AMM'
      : ext.geckoTerminal?.ok
        ? 'GeckoTerminal Pools'
        : 'Raydium v3';

    if (liqUsd >= 500_000 && vol24hUsd >= 250_000) {
      curveMomentum = 15;
    } else if (liqUsd >= 100_000 || vol24hUsd >= 100_000) {
      curveMomentum = hasRaydium ? 13 : 12;
    } else if (liqUsd >= 25_000 || vol24hUsd >= 25_000) {
      curveMomentum = 10;
    } else if (liqUsd >= 10_000) {
      curveMomentum = 7;
    } else if (liqUsd > 0) {
      curveMomentum = 4;
      riskFlags.push('LOW_DEX_LIQUIDITY');
    } else {
      curveMomentum = 3;
      riskFlags.push('LOW_DEX_LIQUIDITY');
    }
    if ((ext.dexScreener?.boostTotal || 0) > 0 && curveMomentum < 15) {
      curveMomentum = Math.min(15, curveMomentum + 1);
    }
  } else if ((input.virtualSolReserves ?? 0) > 0) {
    liquiditySource = 'On-Chain Reserves';
    curveMomentum = 12;
  }

  // 5. Data Freshness & Finality (10 pts)
  const slotGap =
    input.tipSlot > 0 && input.slotIndexed > 0
      ? Math.max(0, input.tipSlot - input.slotIndexed)
      : 0;
  let dataFreshness: number;
  if (slotGap <= 10) {
    dataFreshness = 10;
  } else if (slotGap <= 30) {
    dataFreshness = 7;
  } else if (slotGap <= 120) {
    dataFreshness = 4;
  } else {
    dataFreshness = 2;
    riskFlags.push('STALE_SLOT_INDEX');
  }

  const rawTotal =
    authoritySafety +
    holderDistribution +
    deployerReputation +
    curveMomentum +
    dataFreshness -
    forensicsPenalty;
  const compositeScore = Math.min(100, Math.max(0, rawTotal));

  let deployerRiskTier: DeployerRiskTier = 'UNKNOWN';
  if (input.deployerReputationScore !== null) {
    if (input.deployerReputationScore >= 75) deployerRiskTier = 'LOW';
    else if (input.deployerReputationScore >= 50) deployerRiskTier = 'MODERATE';
    else if (input.deployerReputationScore >= 30) deployerRiskTier = 'HIGH';
    else deployerRiskTier = 'CRITICAL';
  }

  return {
    compositeScore,
    deployerRiskTier,
    breakdown: {
      authoritySafety,
      authorityMax: 30,
      holderDistribution,
      holderMax: 25,
      deployerReputation,
      deployerMax: 20,
      curveMomentum,
      curveMax: 15,
      dataFreshness,
      freshnessMax: 10,
      riskFlags,
      sourcesUsed,
      forensicsPenalty,
      liquiditySource,
    },
  };
}

