import type { ProviderRole, RouterConfig } from './types';

export type AuditActor = 'OPERATOR' | 'AUTO_TUNER' | 'RECONCILER' | 'SYSTEM';

export type AuditCategory =
  | 'RPC_POOL'
  | 'ROUTER_CONFIG'
  | 'VAULT'
  | 'TENANT'
  | 'API_KEY'
  | 'WEBHOOK'
  | 'INDEXER'
  | 'PATCH'
  | 'OVERRIDE'
  | 'SOURCE_KEY';

export interface AuditLogEntry {
  id: string;
  timestampMs: number;
  actor: AuditActor;
  category: AuditCategory;
  action: string;
  target: string;
  reason: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface ProviderTuningSnapshot {
  id: string;
  label: string;
  role: ProviderRole;
  priorityWeight: number;
  rpsLimit: number;
  hardBudgetCutoffPct: number;
  enabled: boolean;
  blockedMethods: string[];
}

export interface ScoringWeightsConfig {
  authorityMax: number;
  holderMax: number;
  deployerMax: number;
  momentumMax: number;
  freshnessMax: number;
}

export interface SystemConfigSnapshot {
  routerConfig: RouterConfig;
  providerTunings: ProviderTuningSnapshot[];
  scoringWeights: ScoringWeightsConfig;
}

export interface ConfigPatchRecord {
  id: string;
  version: number;
  title: string;
  reason: string;
  actor: AuditActor;
  createdAtMs: number;
  rolledBackAtMs: number | null;
  beforeSnapshot: SystemConfigSnapshot;
  afterSnapshot: SystemConfigSnapshot;
  diffLines: Array<{ path: string; before: string; after: string }>;
}

export interface PatchPreviewResult {
  diffLines: Array<{ path: string; before: string; after: string }>;
  affectedProviders: number;
  routerChanged: boolean;
  scoringImpact: Array<{
    assetId: string;
    symbol: string;
    currentScore: number;
    projectedScore: number;
    delta: number;
  }>;
  avgScoreDelta: number;
  warnings: string[];
}

export type AuditFindingSeverity = 'CRITICAL' | 'WARNING' | 'INFO' | 'PASS';

export type AuditFixAction =
  | 'AUTO_TUNE_POOL'
  | 'RESET_BREAKERS'
  | 'RECONCILE_ASSETS'
  | 'SNAPSHOT_BASELINE';

export interface IntegrityFinding {
  id: string;
  severity: AuditFindingSeverity;
  area: 'RPC_POOL' | 'DATA_INTEGRITY' | 'SECURITY' | 'GATEWAY' | 'CHANNELS';
  title: string;
  detail: string;
  fixAction?: AuditFixAction;
  fixLabel?: string;
}

export interface IntegrityAuditReport {
  runAtMs: number;
  healthScore: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  passCount: number;
  findings: IntegrityFinding[];
}

export type AssetOverrideFlag = 'VERIFIED' | 'WATCH' | 'SUSPICIOUS' | 'RUG_CONFIRMED';

export interface AssetOverrideRecord {
  assetId: string;
  symbolOverride: string | null;
  nameOverride: string | null;
  flag: AssetOverrideFlag;
  note: string;
  updatedAtMs: number;
  updatedBy: AuditActor;
}
