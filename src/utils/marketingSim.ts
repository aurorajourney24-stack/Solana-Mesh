export type SimRoutingPolicy = 'SMART_BALANCED' | 'HEDGED_PARALLEL' | 'LOWEST_LATENCY';

export interface SimRpcNodeState {
  id: 'primary' | 'secondary' | 'backup';
  name: string;
  region: string;
  baseLatencyMs: number;
  slotOffset: number;
  degraded: boolean;
}

export interface SimRouteResult {
  servedBy: 'CACHE_LRU' | 'primary' | 'secondary' | 'backup';
  activeNodes: Array<'primary' | 'secondary' | 'backup'>;
  latencyMs: number;
  slotServed: number;
  minContextSlot: number;
  cacheHit: boolean;
  failoverTriggered: boolean;
  creditsCharged: number;
  httpStatus: 200;
  traceTitle: string;
  traceDetail: string;
}

export function simulateRpcRouting(params: {
  policy: SimRoutingPolicy;
  nodes: SimRpcNodeState[];
  cacheHit: boolean;
  tipSlot: number;
}): SimRouteResult {
  const { policy, nodes, cacheHit, tipSlot } = params;
  const minContextSlot = Math.max(0, tipSlot - 4);

  if (cacheHit) {
    return {
      servedBy: 'CACHE_LRU',
      activeNodes: [],
      latencyMs: 6,
      slotServed: tipSlot,
      minContextSlot,
      cacheHit: true,
      failoverTriggered: false,
      creditsCharged: 1,
      httpStatus: 200,
      traceTitle: 'Served from Edge Derivative Cache (15s TTL)',
      traceDetail:
        'Normalized token forensics served straight from in-memory LRU cache. Zero upstream RPC calls consumed.',
    };
  }

  const healthyNodes = nodes.filter((n) => !n.degraded);
  const primaryNode = nodes.find((n) => n.id === 'primary');
  const failoverTriggered = Boolean(primaryNode?.degraded);

  if (healthyNodes.length === 0) {
    // Graceful stale-while-revalidate safety fallback: never return a 5xx billing charge
    return {
      servedBy: 'CACHE_LRU',
      activeNodes: [],
      latencyMs: 14,
      slotServed: minContextSlot,
      minContextSlot,
      cacheHit: true,
      failoverTriggered: true,
      creditsCharged: 0,
      httpStatus: 200,
      traceTitle: 'Stale-While-Revalidate Shield (0 Credits Charged)',
      traceDetail:
        'All simulated upstreams degraded — SOL-MESH serves last verified snapshot and waives credit billing.',
    };
  }

  if (policy === 'HEDGED_PARALLEL') {
    const raced = healthyNodes.slice(0, 2);
    const winner = [...raced].sort((a, b) => a.baseLatencyMs - b.baseLatencyMs)[0];
    return {
      servedBy: winner.id,
      activeNodes: raced.map((n) => n.id),
      latencyMs: Math.max(18, winner.baseLatencyMs - 6),
      slotServed: tipSlot - winner.slotOffset,
      minContextSlot,
      cacheHit: false,
      failoverTriggered,
      creditsCharged: 1,
      httpStatus: 200,
      traceTitle:
        raced.length > 1
          ? `Hedged Race Won by ${winner.name} (${raced.length} upstreams)`
          : `Single-Healthy Failover via ${winner.name}`,
      traceDetail: failoverTriggered
        ? `Primary lagged beyond minContextSlot (${minContextSlot.toLocaleString()}). Parallel hedge completed cleanly on ${winner.name}.`
        : `Dispatched parallel reads to ${raced.map((n) => n.name).join(' + ')} and returned the fastest slot-fresh response.`,
    };
  }

  if (policy === 'LOWEST_LATENCY') {
    const fastest = [...healthyNodes].sort((a, b) => a.baseLatencyMs - b.baseLatencyMs)[0];
    return {
      servedBy: fastest.id,
      activeNodes: [fastest.id],
      latencyMs: fastest.baseLatencyMs,
      slotServed: tipSlot - fastest.slotOffset,
      minContextSlot,
      cacheHit: false,
      failoverTriggered,
      creditsCharged: 1,
      httpStatus: 200,
      traceTitle: `Lowest-Latency Route → ${fastest.name}`,
      traceDetail: failoverTriggered
        ? `Primary skipped after slot-lag check. Routed directly to fastest healthy node (${fastest.name} · ${fastest.baseLatencyMs}ms).`
        : `Selected ${fastest.name} (${fastest.region}) via rolling EWMA latency telemetry with minContextSlot guard.`,
    };
  }

  // SMART_BALANCED: prefers primary if healthy & fresh, otherwise seamlessly promotes secondary/backup
  const chosen = healthyNodes[0];
  return {
    servedBy: chosen.id,
    activeNodes: [chosen.id],
    latencyMs: chosen.baseLatencyMs,
    slotServed: tipSlot - chosen.slotOffset,
    minContextSlot,
    cacheHit: false,
    failoverTriggered,
    creditsCharged: 1,
    httpStatus: 200,
    traceTitle: failoverTriggered
      ? `Automatic minContextSlot Failover → ${chosen.name}`
      : `Smart Balanced Route → ${chosen.name}`,
    traceDetail: failoverTriggered
      ? `Primary node tripped health & slot-lag circuit breaker. Traffic shifted instantaneously to ${chosen.name} with zero dropped calls.`
      : `Balanced slot freshness, cost weight, and provider health score to serve verified Solana state via ${chosen.name}.`,
  };
}

export interface SafetyScoreInputs {
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  top10HolderPct: number; // 5..95
  deployerAgeDays: number; // 0..365
  lpLockedOrBurned: boolean;
  rugCheckClean: boolean;
  slotLag: number; // 0..25
}

export interface SafetyScorePillar {
  key: 'authority' | 'holders' | 'deployer' | 'liquidity' | 'freshness';
  label: string;
  score: number;
  max: number;
  detail: string;
}

export interface SafetyScoreResult {
  total: number;
  band: 'LOW_RISK' | 'MODERATE_RISK' | 'ELEVATED_RISK' | 'CRITICAL_RISK';
  bandLabel: string;
  botAction: 'ALLOW_AUTO_TRADE' | 'REQUIRE_MANUAL_REVIEW' | 'BLOCK_EXECUTION';
  pillars: SafetyScorePillar[];
  riskFlags: string[];
}

export interface TokenArchetype {
  id: string;
  symbol: string;
  name: string;
  mintPreview: string;
  summary: string;
  inputs: SafetyScoreInputs;
}

export const TOKEN_ARCHETYPES: TokenArchetype[] = [
  {
    id: 'bluechip',
    symbol: 'JUP',
    name: 'Verified Blue-Chip',
    mintPreview: 'JUPyiw…6vCN',
    summary: 'Immutable authorities, wide holder distribution, deep burned LP, clean forensics.',
    inputs: {
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
      top10HolderPct: 14,
      deployerAgeDays: 320,
      lpLockedOrBurned: true,
      rugCheckClean: true,
      slotLag: 1,
    },
  },
  {
    id: 'graduating',
    symbol: 'NOVA',
    name: 'Healthy Launch',
    mintPreview: '7xKq2P…9mRx',
    summary: 'Authorities revoked post-bonding, moderate early whale concentration, locked LP.',
    inputs: {
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
      top10HolderPct: 29,
      deployerAgeDays: 48,
      lpLockedOrBurned: true,
      rugCheckClean: true,
      slotLag: 2,
    },
  },
  {
    id: 'whale_heavy',
    symbol: 'ORBIT',
    name: 'Whale-Concentrated',
    mintPreview: '4nVb9T…2wLp',
    summary: 'Mint revoked, but top 10 wallets hold 58% of supply and LP lock is unverified.',
    inputs: {
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
      top10HolderPct: 58,
      deployerAgeDays: 9,
      lpLockedOrBurned: false,
      rugCheckClean: true,
      slotLag: 3,
    },
  },
  {
    id: 'rug_risk',
    symbol: 'FAKE',
    name: 'Active Mint Rug Risk',
    mintPreview: '9zDr4X…8kQm',
    summary: 'Active mint + freeze authorities, 76% insider supply, fresh burner deployer wallet.',
    inputs: {
      mintAuthorityRevoked: false,
      freezeAuthorityRevoked: false,
      top10HolderPct: 76,
      deployerAgeDays: 1,
      lpLockedOrBurned: false,
      rugCheckClean: false,
      slotLag: 12,
    },
  },
];

export function simulateSafetyScore(inputs: SafetyScoreInputs): SafetyScoreResult {
  const clampedTop10 = Math.max(5, Math.min(95, Math.round(inputs.top10HolderPct)));
  const clampedAge = Math.max(0, Math.min(365, Math.round(inputs.deployerAgeDays)));
  const clampedLag = Math.max(0, Math.min(30, Math.round(inputs.slotLag)));

  const riskFlags: string[] = [];

  // 1. Authority Safety (max 30)
  let authority = 0;
  if (inputs.mintAuthorityRevoked) authority += 18;
  else riskFlags.push('ACTIVE_MINT_AUTHORITY');

  if (inputs.freezeAuthorityRevoked) authority += 12;
  else riskFlags.push('FREEZE_AUTHORITY_ENABLED');

  // 2. Holder Distribution (max 25)
  let holders = 25;
  if (clampedTop10 <= 18) holders = 25;
  else if (clampedTop10 <= 32) holders = 19;
  else if (clampedTop10 <= 48) holders = 13;
  else if (clampedTop10 <= 65) {
    holders = 6;
    riskFlags.push('HIGH_TOP10_CONCENTRATION');
  } else {
    holders = 1;
    riskFlags.push('EXTREME_INSIDER_CONCENTRATION');
  }

  // 3. Deployer Reputation & Age (max 20)
  let deployer = 20;
  if (clampedAge >= 180) deployer = 20;
  else if (clampedAge >= 45) deployer = 15;
  else if (clampedAge >= 14) deployer = 10;
  else if (clampedAge >= 3) {
    deployer = 5;
    riskFlags.push('FRESH_DEPLOYER_WALLET');
  } else {
    deployer = 1;
    riskFlags.push('BURNER_DEPLOYER_AGE_LT_72H');
  }

  // 4. Liquidity & Forensic Audit (max 15)
  let liquidity = 0;
  if (inputs.lpLockedOrBurned) liquidity += 9;
  else riskFlags.push('UNLOCKED_LP_RISK');

  if (inputs.rugCheckClean) liquidity += 6;
  else riskFlags.push('FORENSIC_AUDIT_ALERT');

  // 5. Slot Freshness & Quorum (max 10)
  let freshness = 10;
  if (clampedLag <= 2) freshness = 10;
  else if (clampedLag <= 6) freshness = 7;
  else {
    freshness = 3;
    riskFlags.push('STALE_SLOT_LAG');
  }

  const total = authority + holders + deployer + liquidity + freshness;

  let band: SafetyScoreResult['band'];
  let bandLabel: string;
  let botAction: SafetyScoreResult['botAction'];

  if (total >= 80 && inputs.mintAuthorityRevoked && inputs.freezeAuthorityRevoked) {
    band = 'LOW_RISK';
    bandLabel = 'Low Risk · Safe Profile';
    botAction = 'ALLOW_AUTO_TRADE';
  } else if (total >= 60) {
    band = 'MODERATE_RISK';
    bandLabel = 'Moderate Risk · Review Flags';
    botAction = 'REQUIRE_MANUAL_REVIEW';
  } else if (total >= 38) {
    band = 'ELEVATED_RISK';
    bandLabel = 'Elevated Risk · Caution';
    botAction = 'REQUIRE_MANUAL_REVIEW';
  } else {
    band = 'CRITICAL_RISK';
    bandLabel = 'Critical Risk · Auto-Block';
    botAction = 'BLOCK_EXECUTION';
  }

  return {
    total,
    band,
    bandLabel,
    botAction,
    riskFlags,
    pillars: [
      {
        key: 'authority',
        label: 'Mint & Freeze Authority',
        score: authority,
        max: 30,
        detail:
          inputs.mintAuthorityRevoked && inputs.freezeAuthorityRevoked
            ? 'Both authorities permanently revoked'
            : !inputs.mintAuthorityRevoked && !inputs.freezeAuthorityRevoked
            ? 'Mint & freeze keys still active'
            : !inputs.mintAuthorityRevoked
            ? 'Supply can still be minted'
            : 'Accounts can still be frozen',
      },
      {
        key: 'holders',
        label: 'Holder Distribution',
        score: holders,
        max: 25,
        detail: `Top 10 wallets hold ${clampedTop10}% of supply`,
      },
      {
        key: 'deployer',
        label: 'Deployer Provenance',
        score: deployer,
        max: 20,
        detail: `Creator wallet age: ${clampedAge} days on-chain`,
      },
      {
        key: 'liquidity',
        label: 'Liquidity & Forensics',
        score: liquidity,
        max: 15,
        detail:
          inputs.lpLockedOrBurned && inputs.rugCheckClean
            ? 'LP locked/burned · RugCheck & GoPlus clean'
            : inputs.lpLockedOrBurned
            ? 'LP locked · forensic signal flagged'
            : 'Unverified LP lock status',
      },
      {
        key: 'freshness',
        label: 'Slot Freshness Quorum',
        score: freshness,
        max: 10,
        detail: `${clampedLag} slot lag vs cluster tip`,
      },
    ],
  };
}

export interface CreditEstimateInput {
  dailyTokenChecks: number;
  cacheHitPct: number; // 20..90
  mode: 'score' | 'deep';
}

export interface CreditEstimateResult {
  monthlyRequests: number;
  monthlyCredits: number;
  rawRpcCallsAvoided: number;
  recommendedPlanId: 'sandbox' | 'starter_10' | 'founding_29' | 'growth_50';
  recommendedPlanLabel: string;
  recommendedPriceLabel: string;
  effectiveCostPer1kUsd: number;
  estimatedSavingsPct: number;
}

export function estimateBotMonthlyUsage(input: CreditEstimateInput): CreditEstimateResult {
  const daily = Math.max(100, Math.min(100_000, Math.round(input.dailyTokenChecks)));
  const cachePct = Math.max(10, Math.min(95, Math.round(input.cacheHitPct)));
  const creditsPerCall = input.mode === 'deep' ? 3 : 1;

  const monthlyRequests = daily * 30;
  const monthlyCredits = monthlyRequests * creditsPerCall;

  // Each SOL-MESH normalized safety call aggregates ~6 raw Solana RPC + metadata lookups.
  const rawCallsEquivalent = monthlyRequests * (input.mode === 'deep' ? 9 : 6);
  const actualUpstreamRpcCalls = Math.round(monthlyRequests * (1 - cachePct / 100) * 2.2);
  const rawRpcCallsAvoided = Math.max(0, rawCallsEquivalent - actualUpstreamRpcCalls);
  const estimatedSavingsPct = Math.min(
    94,
    Math.max(40, Math.round((rawRpcCallsAvoided / Math.max(1, rawCallsEquivalent)) * 100))
  );

  let recommendedPlanId: CreditEstimateResult['recommendedPlanId'] = 'founding_29';
  let recommendedPlanLabel = 'Founding Beta';
  let recommendedPriceLabel = '$29/mo';
  let planPrice = 29;
  let planCredits = 100_000;

  if (monthlyCredits <= 500) {
    recommendedPlanId = 'sandbox';
    recommendedPlanLabel = 'Free Sandbox';
    recommendedPriceLabel = '$0';
    planPrice = 0;
    planCredits = 500;
  } else if (monthlyCredits <= 15_000) {
    recommendedPlanId = 'starter_10';
    recommendedPlanLabel = 'Starter Credit Pack';
    recommendedPriceLabel = '$10 one-time';
    planPrice = 10;
    planCredits = 15_000;
  } else if (monthlyCredits <= 100_000) {
    recommendedPlanId = 'founding_29';
    recommendedPlanLabel = 'Founding Beta';
    recommendedPriceLabel = '$29/mo';
    planPrice = 29;
    planCredits = 100_000;
  } else {
    recommendedPlanId = 'growth_50';
    recommendedPlanLabel = 'Growth Credit Pack';
    recommendedPriceLabel = '$50 one-time';
    planPrice = 50;
    planCredits = 100_000;
  }

  const effectiveCostPer1kUsd =
    planPrice === 0 ? 0 : Number(((planPrice / planCredits) * 1000).toFixed(3));

  return {
    monthlyRequests,
    monthlyCredits,
    rawRpcCallsAvoided,
    recommendedPlanId,
    recommendedPlanLabel,
    recommendedPriceLabel,
    effectiveCostPer1kUsd,
    estimatedSavingsPct,
  };
}
