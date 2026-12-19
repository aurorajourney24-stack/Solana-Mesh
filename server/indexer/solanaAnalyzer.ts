import type { AssetIntelligence } from '../../shared/types';
import type { MultiRpcRouter } from '../rpc/router';
import { isValidSolanaAddress } from '../security/crypto';
import type { StorageRepository } from '../storage/repository';
import {
  buildCanonicalEvent,
  computeBondingCurveMetrics,
  computeHolderConcentration,
} from './canonicalSchema';
import { recordDeployerActivity } from './deployerTracker';
import { enrichMintFromExternalSources } from './externalEnrichment';
import { computeCompositeScore } from './scoringEngine';

const KNOWN_SYMBOL_MAP: Record<string, { symbol: string; name: string }> = {
  So11111111111111111111111111111111111111112: { symbol: 'WSOL', name: 'Wrapped SOL' },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', name: 'USD Coin' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', name: 'Tether USD' },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: 'BONK', name: 'Bonk' },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: 'JUP', name: 'Jupiter' },
};

export interface AnalyzeMintOptions {
  symbol?: string;
  name?: string;
  deployerWallet?: string;
  virtualSolReserves?: number;
  virtualTokenReserves?: number;
  bondingCurveAddress?: string;
  signature?: string;
  migrated?: boolean;
  commitment?: 'confirmed' | 'finalized';
  bypassCache?: boolean;
  minContextSlot?: number;
  source?: 'INDEXER' | 'CUSTOMER_V1' | 'INTERNAL';
}

interface ParsedMintInfo {
  decimals?: number;
  supply?: string;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
}

export async function analyzeSolanaMint(
  mint: string,
  router: MultiRpcRouter,
  repo: StorageRepository,
  opts: AnalyzeMintOptions = {}
): Promise<AssetIntelligence> {
  const cleanMint = mint.trim();
  if (!isValidSolanaAddress(cleanMint)) {
    throw new Error('Invalid Solana mint address format.');
  }

  const commitment = opts.commitment || 'confirmed';
  const source = opts.source || 'INDEXER';

  // Execute real parallel on-chain JSON-RPC calls + external DEX/forensics enrichment
  const [accountRes, largestRes, supplyRes, externalSignals] = await Promise.all([
    router.call<{ context?: { slot?: number }; value?: { data?: { parsed?: { info?: ParsedMintInfo }; program?: string }; owner?: string } | null }>(
      'getAccountInfo',
      [cleanMint, { encoding: 'jsonParsed', commitment }],
      {
        commitment,
        bypassCache: opts.bypassCache,
        minContextSlot: opts.minContextSlot,
        allowLaggingForFinalized: commitment === 'finalized',
        source,
      }
    ),
    router
      .call<{
        context?: { slot?: number };
        value?: Array<{ address: string; amount: string; uiAmount: number | null; uiAmountString?: string }>;
      }>('getTokenLargestAccounts', [cleanMint, { commitment }], {
        commitment,
        bypassCache: opts.bypassCache,
        allowLaggingForFinalized: commitment === 'finalized',
        source,
      })
      .catch(() => null),
    router
      .call<{
        context?: { slot?: number };
        value?: { amount: string; decimals: number; uiAmount: number | null; uiAmountString?: string };
      }>('getTokenSupply', [cleanMint, { commitment }], {
        commitment,
        bypassCache: opts.bypassCache,
        allowLaggingForFinalized: commitment === 'finalized',
        source,
      })
      .catch(() => null),
    enrichMintFromExternalSources(cleanMint, { bypassCache: opts.bypassCache }).catch(() => null),
  ]);

  const parsedInfo = accountRes.result?.value?.data?.parsed?.info;
  if (!parsedInfo && !supplyRes?.result?.value) {
    throw new Error('Account is not an initialized SPL token mint or was not found on-chain.');
  }

  const decimals = Number(parsedInfo?.decimals ?? supplyRes?.result?.value?.decimals ?? 0);
  const rawSupply = String(parsedInfo?.supply ?? supplyRes?.result?.value?.amount ?? '0');
  const uiSupplyFromRpc = supplyRes?.result?.value?.uiAmount;
  const uiSupply =
    typeof uiSupplyFromRpc === 'number' && Number.isFinite(uiSupplyFromRpc)
      ? uiSupplyFromRpc
      : Number(BigInt(rawSupply)) / Math.pow(10, decimals);

  const mintAuthority = parsedInfo?.mintAuthority ?? null;
  const freezeAuthority = parsedInfo?.freezeAuthority ?? null;
  const mintAuthorityRevoked = mintAuthority === null;
  const freezeAuthorityRevoked = freezeAuthority === null;

  const largestAccountsRaw = (largestRes?.result?.value || []).map((a) => ({
    address: a.address,
    amount: a.amount,
    uiAmount:
      typeof a.uiAmount === 'number' && Number.isFinite(a.uiAmount)
        ? a.uiAmount
        : Number(BigInt(a.amount || '0')) / Math.pow(10, decimals),
  }));

  const conc = computeHolderConcentration(largestAccountsRaw, uiSupply);

  const slotIndexed =
    accountRes.result?.context?.slot ||
    supplyRes?.result?.context?.slot ||
    accountRes.slotServed ||
    router.getConsensus().tipSlot ||
    0;

  // Attempt deployer discovery via mint creation signatures only if not supplied
  let deployerWallet: string | null = opts.deployerWallet || null;
  if (!deployerWallet && !mintAuthorityRevoked) {
    deployerWallet = mintAuthority;
  }

  let deployerRep = null;
  if (deployerWallet) {
    deployerRep = await recordDeployerActivity(repo, {
      wallet: deployerWallet,
      mint: cleanMint,
      top10HolderPct: conc.top10HolderPct,
      cleanAuthority: mintAuthorityRevoked && freezeAuthorityRevoked,
      migrated: opts.migrated,
    });
  } else {
    // Query recent signature purely for provenance slot/signature metadata (non-blocking)
    const sigRes = await router
      .call<Array<{ signature?: string; slot?: number }>>(
        'getSignaturesForAddress',
        [cleanMint, { limit: 1, commitment: 'finalized' }],
        { commitment: 'finalized', allowLaggingForFinalized: true, source }
      )
      .catch(() => null);
    if (sigRes?.result?.[0]?.signature && !opts.signature) {
      opts.signature = sigRes.result[0].signature;
    }
  }

  const curve = computeBondingCurveMetrics(opts.virtualSolReserves, opts.virtualTokenReserves);
  const { tipSlot } = router.getConsensus();

  const scoreOut = computeCompositeScore({
    mintAuthorityRevoked,
    freezeAuthorityRevoked,
    top10HolderPct: conc.top10HolderPct,
    largestHolderPct: conc.largestHolderPct,
    holderSampleCount: largestAccountsRaw.length,
    deployerReputationScore: deployerRep ? deployerRep.reputation_score : null,
    deployerTags: deployerRep ? deployerRep.tags : [],
    bondingCurvePct: curve.bondingCurvePct,
    virtualSolReserves: opts.virtualSolReserves ?? null,
    slotIndexed,
    tipSlot,
    externalSignals,
  });

  const known = KNOWN_SYMBOL_MAP[cleanMint];
  const symbol =
    opts.symbol || known?.symbol || externalSignals?.symbol || cleanMint.slice(0, 5).toUpperCase();
  const name =
    opts.name || known?.name || externalSignals?.name || `SPL Token (${cleanMint.slice(0, 6)}…)`;

  const intel: AssetIntelligence = {
    chain_id: 'solana',
    asset_id: cleanMint,
    symbol,
    name,
    decimals,
    total_supply: rawSupply,
    ui_supply: Number(uiSupply.toFixed(4)),
    mint_authority: mintAuthority,
    freeze_authority: freezeAuthority,
    mint_authority_revoked: mintAuthorityRevoked,
    freeze_authority_revoked: freezeAuthorityRevoked,
    top10_holder_pct: conc.top10HolderPct,
    top20_holder_pct: conc.top20HolderPct,
    largest_holder_pct: conc.largestHolderPct,
    hhi_index: conc.hhiIndex,
    holder_sample_count: largestAccountsRaw.length,
    top_holders: conc.samples,
    bonding_curve_pct: curve.bondingCurvePct,
    virtual_sol_reserves: opts.virtualSolReserves ?? null,
    virtual_token_reserves: opts.virtualTokenReserves ?? null,
    implied_spot_price_sol: curve.impliedSpotPriceSol,
    graduation_target_sol: 85,
    deployer_wallet: deployerWallet,
    deployer_prior_mints: deployerRep ? Math.max(0, deployerRep.total_mints_launched - 1) : 0,
    deployer_risk_tier: scoreOut.deployerRiskTier,
    composite_score: scoreOut.compositeScore,
    score_breakdown: scoreOut.breakdown,
    slot_indexed: slotIndexed,
    commitment,
    source_provider: accountRes.providerLabel,
    updated_at_ms: Date.now(),
    protocol_meta: {
      owner_program: accountRes.result?.value?.owner || 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      bonding_curve_address: opts.bondingCurveAddress || null,
      migrated: Boolean(opts.migrated),
      external_enrichment: externalSignals,
      sources_consulted: scoreOut.breakdown.sourcesUsed || ['Solana On-Chain RPC'],
    },
  };

  await repo.upsertAssetIntelligence(intel);
  await repo.insertCanonicalEvent(
    buildCanonicalEvent({
      assetId: cleanMint,
      sourceModule: opts.bondingCurveAddress || opts.virtualSolReserves ? 'sol:launchpad' : 'sol:core',
      eventType: opts.migrated ? 'MIGRATION' : 'LIQUIDITY_SNAPSHOT',
      slot: slotIndexed,
      signature: opts.signature || `audit-${cleanMint.slice(0, 12)}-${slotIndexed}`,
      actorWallet: deployerWallet || 'unknown',
      amountNative: opts.virtualSolReserves || 0,
      amountToken: uiSupply,
      protocolMeta: intel.protocol_meta,
    })
  );

  return intel;
}
