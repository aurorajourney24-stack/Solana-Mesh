import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOKEN_ARCHETYPES,
  estimateBotMonthlyUsage,
  simulateRpcRouting,
  simulateSafetyScore,
  type SimRpcNodeState,
} from './marketingSim';

const BASE_NODES: SimRpcNodeState[] = [
  { id: 'primary', name: 'Helius Primary', region: 'us-east', baseLatencyMs: 38, slotOffset: 0, degraded: false },
  { id: 'secondary', name: 'Triton Secondary', region: 'eu-central', baseLatencyMs: 52, slotOffset: 1, degraded: false },
  { id: 'backup', name: 'QuickNode Backup', region: 'us-west', baseLatencyMs: 68, slotOffset: 1, degraded: false },
];

test('simulateRpcRouting returns LRU cache hit in <10ms with 0 upstream nodes', () => {
  const res = simulateRpcRouting({
    policy: 'SMART_BALANCED',
    nodes: BASE_NODES,
    cacheHit: true,
    tipSlot: 318_420_100,
  });
  assert.equal(res.servedBy, 'CACHE_LRU');
  assert.equal(res.cacheHit, true);
  assert.equal(res.activeNodes.length, 0);
  assert.equal(res.httpStatus, 200);
  assert.ok(res.latencyMs <= 10);
});

test('simulateRpcRouting automatically fails over to secondary when primary is degraded', () => {
  const degradedPrimary = BASE_NODES.map((n) =>
    n.id === 'primary' ? { ...n, degraded: true } : n
  );
  const res = simulateRpcRouting({
    policy: 'SMART_BALANCED',
    nodes: degradedPrimary,
    cacheHit: false,
    tipSlot: 318_420_100,
  });
  assert.equal(res.servedBy, 'secondary');
  assert.equal(res.failoverTriggered, true);
  assert.equal(res.httpStatus, 200);
});

test('simulateRpcRouting HEDGED_PARALLEL dispatches to two healthy nodes', () => {
  const res = simulateRpcRouting({
    policy: 'HEDGED_PARALLEL',
    nodes: BASE_NODES,
    cacheHit: false,
    tipSlot: 318_420_100,
  });
  assert.equal(res.activeNodes.length, 2);
  assert.equal(res.servedBy, 'primary');
});

test('simulateRpcRouting waives credits when all upstreams degrade (zero 5xx billing)', () => {
  const allDown = BASE_NODES.map((n) => ({ ...n, degraded: true }));
  const res = simulateRpcRouting({
    policy: 'SMART_BALANCED',
    nodes: allDown,
    cacheHit: false,
    tipSlot: 318_420_100,
  });
  assert.equal(res.creditsCharged, 0);
  assert.equal(res.httpStatus, 200);
  assert.equal(res.failoverTriggered, true);
});

test('simulateSafetyScore produces clear separation between blue-chip and rug-risk archetypes', () => {
  const blueChip = simulateSafetyScore(TOKEN_ARCHETYPES[0].inputs);
  const rugRisk = simulateSafetyScore(TOKEN_ARCHETYPES[3].inputs);

  assert.ok(blueChip.total >= 90, `expected blue-chip >= 90, got ${blueChip.total}`);
  assert.equal(blueChip.band, 'LOW_RISK');
  assert.equal(blueChip.botAction, 'ALLOW_AUTO_TRADE');
  assert.equal(blueChip.riskFlags.length, 0);

  assert.ok(rugRisk.total <= 20, `expected rug-risk <= 20, got ${rugRisk.total}`);
  assert.equal(rugRisk.band, 'CRITICAL_RISK');
  assert.equal(rugRisk.botAction, 'BLOCK_EXECUTION');
  assert.ok(rugRisk.riskFlags.includes('ACTIVE_MINT_AUTHORITY'));
  assert.ok(rugRisk.riskFlags.includes('FREEZE_AUTHORITY_ENABLED'));
});

test('estimateBotMonthlyUsage picks matching tier and computes avoided RPC calls', () => {
  const starter = estimateBotMonthlyUsage({
    dailyTokenChecks: 400,
    cacheHitPct: 70,
    mode: 'score',
  });
  assert.equal(starter.monthlyRequests, 12_000);
  assert.equal(starter.recommendedPlanId, 'starter_10');
  assert.ok(starter.rawRpcCallsAvoided > 40_000);

  const growth = estimateBotMonthlyUsage({
    dailyTokenChecks: 4_000,
    cacheHitPct: 65,
    mode: 'deep',
  });
  assert.equal(growth.monthlyCredits, 360_000);
  assert.equal(growth.recommendedPlanId, 'growth_50');
  assert.ok(growth.estimatedSavingsPct >= 60);
});
