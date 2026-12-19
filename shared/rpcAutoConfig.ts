import type {
  ProviderCatalogEntry,
  ProviderRole,
  RpcProviderConfig,
  RpcProviderTelemetry,
} from './types';

export interface AutoRpcProfile {
  label: string;
  region: string;
  role: ProviderRole;
  tierPresetId: string;
  rpsLimit: number;
  monthlyBudgetUnits: number;
  hardBudgetCutoffPct: number;
  priorityWeight: number;
  blockedMethods: string[];
  reason: string;
}

export interface LiveProbeMetrics {
  ok: boolean;
  latencyMs?: number | null;
  slot?: number | null;
}

const REGION_HINTS: Array<{ match: RegExp; region: string }> = [
  { match: /\b(eu|fra|frankfurt|ams|amsterdam|lon|london|par|paris|zur|zurich)\b/i, region: 'eu-central' },
  { match: /\b(us-west|lax|sfo|sea|seattle|oregon|sjc)\b/i, region: 'us-west' },
  { match: /\b(us-east|nyc|ewr|iad|ashburn|ny\.)\b/i, region: 'us-east' },
  { match: /\b(ap|tok|tyo|tokyo|sin|sg|singapore|hkg|syd)\b/i, region: 'ap-east' },
  { match: /\b(global|edge|lb\.|publicnode|mainnet-beta)\b/i, region: 'global' },
];

export function detectCatalogIdFromUrl(
  url: string,
  catalog: ProviderCatalogEntry[]
): string | null {
  const hay = url.toLowerCase().trim();
  if (!hay) return null;
  const rules: Array<[string, string[]]> = [
    ['digital-energy', ['digitalenergy', 'digital-energy']],
    ['helius', ['helius']],
    ['alchemy', ['alchemy']],
    ['quicknode', ['quiknode', 'quicknode']],
    ['chainstack', ['chainstack']],
    ['solana-vibe-station', ['solanavibestation', 'vibe-station']],
    ['carbium', ['carbium']],
    ['fluxrpc', ['fluxbeam', 'fluxrpc']],
    ['triton', ['rpcpool', 'triton']],
    ['shyft', ['shyft']],
    ['drpc', ['drpc']],
    ['ankr', ['ankr']],
    ['syndica', ['syndica']],
    ['nownodes', ['nownodes']],
    ['getblock', ['getblock']],
  ];
  for (const [id, needles] of rules) {
    if (needles.some((n) => hay.includes(n)) && catalog.some((c) => c.id === id)) {
      return id;
    }
  }
  return null;
}

export function detectRegionFromInput(url: string, cat: ProviderCatalogEntry): string {
  const hay = `${url} ${cat.endpointTemplate}`;
  for (const hint of REGION_HINTS) {
    if (hint.match.test(hay)) return hint.region;
  }
  return 'us-east';
}

function chooseRecommendedRole(
  cat: ProviderCatalogEntry,
  existing: RpcProviderTelemetry[]
): ProviderRole {
  const activeCommercial = existing.filter((p) => !p.isPublicDiagnosticOnly && p.enabled);
  const hasPrimary = activeCommercial.some((p) => p.role === 'PRIMARY_READ');
  const hasHeavy = activeCommercial.some((p) => p.role === 'HEAVY_INDEX');
  const hasArchive = activeCommercial.some((p) => p.role === 'ARCHIVE');

  if (!hasPrimary && cat.supportsStakedSend && cat.defaultRpsLimit >= 50) {
    return 'PRIMARY_READ';
  }
  if (!hasHeavy && cat.supportsGetProgramAccounts && cat.billingModel === 'REQUEST_UNITS') {
    return 'HEAVY_INDEX';
  }
  if (!hasPrimary) {
    return 'PRIMARY_READ';
  }
  if (!hasHeavy && cat.supportsGetProgramAccounts) {
    return 'HEAVY_INDEX';
  }
  if (!hasArchive && cat.supportsArchive) {
    return 'ARCHIVE';
  }
  if (cat.supportsYellowstoneGrpc && cat.billingModel === 'DEDICATED_FLAT') {
    return 'YELLOWSTONE_GRPC';
  }
  return 'FAILOVER_BURST';
}

function chooseBudgetCutoffPct(
  cat: ProviderCatalogEntry,
  role: ProviderRole,
  monthlyPriceUsd: number
): number {
  if (cat.billingModel === 'DEDICATED_FLAT') {
    return 95;
  }
  if (role === 'ARCHIVE' || role === 'HEAVY_INDEX') {
    return 80;
  }
  if (monthlyPriceUsd === 0) {
    return 75;
  }
  return 85;
}

function computePriorityWeight(
  cat: ProviderCatalogEntry,
  rpsLimit: number,
  role: ProviderRole,
  existing: RpcProviderTelemetry[],
  probe?: LiveProbeMetrics | null
): number {
  let weight = 55;
  if (cat.supportsStakedSend) weight += 10;
  if (cat.supportsYellowstoneGrpc) weight += 6;
  if (cat.supportsArchive) weight += 4;
  if (cat.supportsGetProgramAccounts) weight += 4;

  if (rpsLimit >= 250) weight += 8;
  else if (rpsLimit >= 100) weight += 5;
  else if (rpsLimit >= 50) weight += 2;
  else weight -= 5;

  if (role === 'PRIMARY_READ') weight += 6;
  else if (role === 'FAILOVER_BURST') weight -= 6;
  else if (role === 'ARCHIVE') weight -= 4;

  if (cat.estimatedCostPerMillionUnitsUsd <= 0.6) weight += 5;
  else if (cat.estimatedCostPerMillionUnitsUsd >= 3) weight -= 4;

  const commercialCount = existing.filter((p) => !p.isPublicDiagnosticOnly && p.enabled).length;
  if (commercialCount === 0) {
    weight = Math.max(weight, 85);
  } else {
    const existingWeights = new Set(existing.map((p) => p.priorityWeight));
    while (existingWeights.has(weight) && weight > 20) {
      weight -= 2;
    }
  }

  if (probe?.ok && typeof probe.latencyMs === 'number' && probe.latencyMs > 0) {
    if (probe.latencyMs <= 80) weight += 8;
    else if (probe.latencyMs <= 180) weight += 4;
    else if (probe.latencyMs <= 450) weight += 0;
    else if (probe.latencyMs <= 1200) weight -= 8;
    else weight -= 16;
  }

  return Math.max(10, Math.min(100, Math.round(weight)));
}

function buildUniqueLabel(
  cat: ProviderCatalogEntry,
  region: string,
  existing: RpcProviderTelemetry[]
): string {
  const base = `${cat.shortName} ${region}`;
  const taken = new Set(existing.map((p) => p.label.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} #${n}`.toLowerCase()) && n < 20) n++;
  return `${base} #${n}`;
}

export function computeRecommendedRpcProfile(params: {
  catalog: ProviderCatalogEntry;
  tierPresetId?: string;
  url?: string;
  existingProviders?: RpcProviderTelemetry[];
  probe?: LiveProbeMetrics | null;
  regionOverride?: string;
  roleOverride?: ProviderRole;
}): AutoRpcProfile {
  const {
    catalog,
    tierPresetId,
    url = '',
    existingProviders = [],
    probe = null,
    regionOverride,
    roleOverride,
  } = params;

  const preset =
    catalog.tierPresets.find((t) => t.id === tierPresetId) || catalog.tierPresets[0];
  const region = regionOverride?.trim() || detectRegionFromInput(url, catalog);
  const role = roleOverride || chooseRecommendedRole(catalog, existingProviders);

  let rpsLimit = preset?.rpsLimit ?? catalog.defaultRpsLimit;
  const monthlyBudgetUnits = preset?.monthlyBudgetUnits ?? catalog.defaultMonthlyBudget;
  const hardBudgetCutoffPct = chooseBudgetCutoffPct(
    catalog,
    role,
    preset?.monthlyPriceUsd ?? 0
  );

  const probeNotes: string[] = [];
  if (probe?.ok && typeof probe.latencyMs === 'number' && probe.latencyMs > 0) {
    if (probe.latencyMs > 1200) {
      rpsLimit = Math.max(5, Math.round(rpsLimit * 0.35));
      probeNotes.push(`high ${probe.latencyMs}ms probe → throttled RPS`);
    } else if (probe.latencyMs > 500) {
      rpsLimit = Math.max(10, Math.round(rpsLimit * 0.65));
      probeNotes.push(`${probe.latencyMs}ms probe → conservative RPS`);
    } else if (probe.latencyMs <= 100) {
      probeNotes.push(`fast ${probe.latencyMs}ms probe → boosted weight`);
    } else {
      probeNotes.push(`${probe.latencyMs}ms live probe`);
    }
  }

  const priorityWeight = computePriorityWeight(catalog, rpsLimit, role, existingProviders, probe);

  const blockedMethods: string[] = [];
  if (!catalog.supportsGetProgramAccounts) {
    blockedMethods.push('getProgramAccounts');
  }

  const label = buildUniqueLabel(catalog, region, existingProviders);
  const commercialCount = existingProviders.filter(
    (p) => !p.isPublicDiagnosticOnly && p.enabled
  ).length;

  const reasonParts = [
    `${role.replace(/_/g, ' ')}`,
    `${rpsLimit} RPS`,
    `${hardBudgetCutoffPct}% cutoff`,
    `weight ${priorityWeight}`,
    commercialCount === 0
      ? 'first commercial node in pool'
      : `balanced vs ${commercialCount} commercial node${commercialCount === 1 ? '' : 's'}`,
  ];
  if (blockedMethods.length > 0) {
    reasonParts.push(`blocks ${blockedMethods.join(', ')}`);
  }
  if (probeNotes.length > 0) {
    reasonParts.push(probeNotes.join(', '));
  }

  return {
    label,
    region,
    role,
    tierPresetId: preset?.id || '',
    rpsLimit,
    monthlyBudgetUnits,
    hardBudgetCutoffPct,
    priorityWeight,
    blockedMethods,
    reason: reasonParts.join(' · '),
  };
}

export type EditableRpcField = keyof Pick<
  RpcProviderConfig,
  'label' | 'region' | 'role' | 'rpsLimit' | 'monthlyBudgetUnits' | 'hardBudgetCutoffPct' | 'priorityWeight' | 'blockedMethods'
>;
