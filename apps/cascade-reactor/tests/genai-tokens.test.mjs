import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createArchitectureFromSpec,
  setNodeSkuOrConfig,
  removeArchitectureNode,
} from '../src/diagram-state.js';
import { stepGcpPhysics } from '../src/hydro-solver.js';
import { getGcpTemplateById } from '../src/presets.js';
import {
  GENAI_TOKEN_PRICING,
  AGENT_WORKFLOW_PROFILES,
  evaluateGenAiTokenEconomics,
  formatTokensCompact,
} from '../src/genai-token-engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function settlePhysics(arch, seconds = 5.0, dt = 0.05) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepGcpPhysics(arch, dt);
  }
  return arch.telemetry;
}

function buildSingleAiArch({
  pumpRps = 50,
  serviceId = 'vertex-ai',
  skuId = 'gemini-flash',
  region = 'us-central1',
  agentProfile = 'rag-grounded',
  contextWindow = '4k',
  outputTokens = null,
  continuousBatching = true,
  withCache = false,
  cacheHitRate = 0.65,
  vectorServiceId = null,
} = {}) {
  const nodes = [
    { id: 'u', serviceId: 'end-users-web', label: 'AI Users', x: 100, y: 260, pumpRps },
    { id: 'run', serviceId: 'cloud-run', label: 'Agent Orchestrator', x: 340, y: 260, region, minUnits: 2, maxUnits: 40, units: 6 },
    {
      id: 'ai',
      serviceId,
      skuId,
      label: 'LLM Endpoint',
      x: 820,
      y: 260,
      region,
      units: 4,
      maxUnits: 32,
      config: {
        agentProfile,
        contextWindow,
        ...(outputTokens ? { outputTokens } : {}),
        continuousBatching,
      },
    },
  ];
  const edges = [{ id: 'e1', from: 'u', to: 'run' }];

  if (withCache) {
    nodes.push({
      id: 'cache',
      serviceId: 'memorystore-redis',
      label: 'Semantic Cache',
      x: 580,
      y: 200,
      region,
      hitRate: cacheHitRate,
    });
    edges.push({ id: 'e2', from: 'run', to: 'cache' });
    edges.push({ id: 'e3', from: 'cache', to: 'ai' });
  } else {
    edges.push({ id: 'e2', from: 'run', to: 'ai' });
  }

  if (vectorServiceId) {
    nodes.push({
      id: 'vec',
      serviceId: vectorServiceId,
      label: 'Vector DB',
      x: 580,
      y: 360,
      region,
      units: 2,
    });
    edges.push({ id: 'e_vec', from: 'run', to: 'vec' });
  }

  const arch = createArchitectureFromSpec({
    id: 'test-genai',
    name: 'Test GenAI Arch',
    waveMode: 'STEADY',
    loadMultiplier: 1.0,
    nodes,
    edges,
  });
  settlePhysics(arch, 4.0);
  return arch;
}

test('1. GENAI_TOKEN_PRICING & AGENT_WORKFLOW_PROFILES export realistic Gemini 2.5 & TPU/GPU specs', () => {
  assert.equal(GENAI_TOKEN_PRICING['gemini-flash-lite'].inputPer1MUsd, 0.10);
  assert.equal(GENAI_TOKEN_PRICING['gemini-flash-lite'].outputPer1MUsd, 0.40);
  assert.equal(GENAI_TOKEN_PRICING['gemini-flash'].inputPer1MUsd, 0.30);
  assert.equal(GENAI_TOKEN_PRICING['gemini-flash'].outputPer1MUsd, 2.50);
  assert.equal(GENAI_TOKEN_PRICING['gemini-pro'].inputPer1MUsd, 1.25);
  assert.equal(GENAI_TOKEN_PRICING['gemini-pro'].outputPer1MUsd, 10.00);

  for (const hwId of ['g2-l4-gpu', 'tpu-v5e-8', 'a3-h100-8g']) {
    const hw = GENAI_TOKEN_PRICING[hwId];
    assert.ok(hw, `Missing hardware SKU ${hwId}`);
    assert.ok(hw.tokensPerSecPerChip > 500, `Expected tokens/sec/chip > 500 on ${hwId}`);
    assert.ok(hw.hbmGbPerNode >= 24);
  }

  assert.equal(AGENT_WORKFLOW_PROFILES['single-turn'].stepsPerPrompt, 1.0);
  assert.equal(AGENT_WORKFLOW_PROFILES['single-turn'].defaultOutputTokens, 420);
  assert.equal(AGENT_WORKFLOW_PROFILES['rag-grounded'].stepsPerPrompt, 1.8);
  assert.equal(AGENT_WORKFLOW_PROFILES['rag-grounded'].defaultOutputTokens, 650);
  assert.equal(AGENT_WORKFLOW_PROFILES['agentic-loop'].stepsPerPrompt, 5.5);
  assert.equal(AGENT_WORKFLOW_PROFILES['agentic-loop'].defaultOutputTokens, 1900);
  assert.equal(AGENT_WORKFLOW_PROFILES['deep-research'].stepsPerPrompt, 12.0);
  assert.equal(AGENT_WORKFLOW_PROFILES['deep-research'].defaultOutputTokens, 4800);
});

test('2. gcp-vertex-rag template attaches live node.aiMetrics and arch.aiTelemetry accurately', () => {
  const tpl = getGcpTemplateById('gcp-vertex-rag');
  const arch = createArchitectureFromSpec(tpl);
  settlePhysics(arch, 5.0);

  const summary = evaluateGenAiTokenEconomics(arch);
  assert.equal(summary.hasAiNodes, true);
  assert.equal(arch.aiTelemetry, summary);
  assert.equal(summary.nodeReports.length, 1);

  const vertexNode = arch.nodes.find((n) => n.id === 'vertex');
  assert.ok(vertexNode.aiMetrics);
  assert.equal(vertexNode.aiMetrics.hasSemanticCache, true);
  assert.ok(vertexNode.aiMetrics.semanticCacheHitRate >= 0.6);
  assert.ok(vertexNode.aiMetrics.agentCallsPerSec > vertexNode.cleanInflowRps * 1.7);
  assert.ok(summary.totalTokensPerSec > 100_000);
  assert.ok(summary.monthlyBillionTokens > 50);
  assert.ok(summary.avgTtftMs > 15 && summary.avgTtftMs < 500);
  assert.ok(summary.avgItlMs > 4 && summary.avgItlMs < 40);
  assert.ok(summary.totalPayPerTokenUsd > 0);
  assert.ok(summary.totalProvisionedUsd > 0);
  assert.ok(summary.totalSelfHostedUsd > 0);
});

test('3. Multi-turn agentic loop amplification: single-turn vs 5.5-step agentic-loop vs 12-step deep-research', () => {
  const singleArch = buildSingleAiArch({ pumpRps: 40, agentProfile: 'single-turn' });
  const loopArch = buildSingleAiArch({ pumpRps: 40, agentProfile: 'agentic-loop' });
  const deepArch = buildSingleAiArch({ pumpRps: 40, agentProfile: 'deep-research' });

  const singleRes = evaluateGenAiTokenEconomics(singleArch);
  const loopRes = evaluateGenAiTokenEconomics(loopArch);
  const deepRes = evaluateGenAiTokenEconomics(deepArch);

  const singleRep = singleRes.nodeReports[0];
  const loopRep = loopRes.nodeReports[0];
  const deepRep = deepRes.nodeReports[0];

  // Agent calls/sec scales 1x -> 5.5x -> 12x
  assert.ok(Math.abs(deepRep.agentCallsPerSec / singleRep.agentCallsPerSec - 12.0) < 0.15);
  assert.ok(Math.abs(loopRep.agentCallsPerSec / singleRep.agentCallsPerSec - 5.5) < 0.15);

  // Growing context per turn makes average promptTokensPerCall strictly climb
  assert.ok(singleRep.promptTokensPerCall < loopRep.promptTokensPerCall);
  assert.ok(loopRep.promptTokensPerCall < deepRep.promptTokensPerCall);

  // Total token burn & monthly cost amplify > 18x from single-turn to 12-step deep-research
  const tokenAmp = deepRes.totalTokensPerSec / singleRes.totalTokensPerSec;
  assert.ok(tokenAmp > 18, `Expected >18x token amplification, got ${tokenAmp.toFixed(2)}x`);
  assert.ok(deepRes.monthlyBillionTokens > loopRes.monthlyBillionTokens * 2.2);
  assert.ok(deepRes.totalPayPerTokenUsd > singleRes.totalPayPerTokenUsd * 14);

  // Custom outputTokens override works cleanly
  setNodeSkuOrConfig(singleArch, 'ai', { config: { outputTokens: 1200 } });
  const customOutRes = evaluateGenAiTokenEconomics(singleArch);
  assert.equal(customOutRes.nodeReports[0].outputTokensPerReq, 1200);
  assert.ok(customOutRes.nodeReports[0].outputTokensPerSec > singleRep.outputTokensPerSec * 2.5);
});

test('4. Context window jump (4K -> 32K -> 128K) drives nonlinear TTFT prefill latency & KV-cache HBM growth', () => {
  const arch = buildSingleAiArch({
    pumpRps: 60,
    serviceId: 'gke-tpu-vllm',
    skuId: 'tpu-v5e-8',
    contextWindow: '4k',
  });
  const res4k = evaluateGenAiTokenEconomics(arch).nodeReports[0];

  setNodeSkuOrConfig(arch, 'ai', { config: { contextWindow: '32k' } });
  const res32k = evaluateGenAiTokenEconomics(arch).nodeReports[0];

  setNodeSkuOrConfig(arch, 'ai', { config: { contextWindow: '128k' } });
  const res128k = evaluateGenAiTokenEconomics(arch).nodeReports[0];

  assert.ok(res32k.ttftMs > res4k.ttftMs * 6, `Expected 32K TTFT >> 4K TTFT (${res32k.ttftMs} vs ${res4k.ttftMs})`);
  assert.ok(res128k.ttftMs > res32k.ttftMs * 4, `Expected 128K TTFT >> 32K TTFT (${res128k.ttftMs} vs ${res32k.ttftMs})`);
  assert.ok(res128k.ttftMs > res4k.ttftMs * 25, `Expected 128K TTFT > 25x 4K TTFT`);

  // Decode ITL also increases due to long KV-cache memory-bandwidth reads
  assert.ok(res4k.itlMs < res32k.itlMs && res32k.itlMs < res128k.itlMs);

  // Active KV-cache HBM footprint balloons at 128K context
  assert.ok(res128k.kvCacheFootprintGb > res4k.kvCacheFootprintGb * 50);
});

test('5. Low-RPS regime recommends PAY_PER_TOKEN over committed GSUs and self-hosted TPUs', () => {
  const lowArch = buildSingleAiArch({
    pumpRps: 2,
    skuId: 'gemini-flash',
    agentProfile: 'rag-grounded',
    contextWindow: '4k',
  });

  const summary = evaluateGenAiTokenEconomics(lowArch);
  const cmp = summary.nodeReports[0].deploymentComparison;

  assert.equal(cmp.recommendedBillingMode, 'PAY_PER_TOKEN');
  assert.ok(cmp.payPerTokenMonthlyUsd < cmp.provisionedGsuMonthlyUsd);
  assert.ok(cmp.payPerTokenMonthlyUsd < cmp.selfHostedTpuGpuMonthlyUsd);
  assert.ok(lowArch.nodes.find((n) => n.id === 'ai').cleanInflowRps < cmp.breakEvenRpsForGsu);
});

test('6. Medium-RPS Provisioned GSU crossover vs High-RPS Self-Hosted TPU v5e winner', () => {
  // Medium RPS (~10 RPS): crosses GSU threshold (~7.6 RPS) while staying below TPU v5e supremacy
  const midArch = buildSingleAiArch({
    pumpRps: 10,
    skuId: 'gemini-flash',
    agentProfile: 'rag-grounded',
    contextWindow: '4k',
  });
  const midCmp = evaluateGenAiTokenEconomics(midArch).nodeReports[0].deploymentComparison;

  assert.equal(midCmp.recommendedBillingMode, 'PROVISIONED_GSU');
  assert.ok(midCmp.provisionedGsuMonthlyUsd < midCmp.payPerTokenMonthlyUsd);
  assert.ok(midCmp.provisionedGsuMonthlyUsd < midCmp.selfHostedTpuGpuMonthlyUsd);

  // High RPS (180 RPS): Self-Hosted TPU v5e-8 beats both Pay-Per-Token and Provisioned GSUs!
  const highArch = buildSingleAiArch({
    pumpRps: 180,
    skuId: 'gemini-flash',
    agentProfile: 'rag-grounded',
    contextWindow: '4k',
  });
  const highSummary = evaluateGenAiTokenEconomics(highArch);
  const highCmp = highSummary.nodeReports[0].deploymentComparison;

  assert.equal(highCmp.recommendedBillingMode, 'SELF_HOSTED_TPU');
  assert.ok(highCmp.selfHostedTpuGpuMonthlyUsd < highCmp.provisionedGsuMonthlyUsd);
  assert.ok(highCmp.provisionedGsuMonthlyUsd < highCmp.payPerTokenMonthlyUsd);
  assert.ok(highSummary.potentialMonthlySavingsUsd > 50_000);
});

test('7. Exact breakEvenRpsForGsu and breakEvenRpsForTpu crossover thresholds hold across all Gemini tiers', () => {
  for (const skuId of ['gemini-flash-lite', 'gemini-flash', 'gemini-pro']) {
    const probeArch = buildSingleAiArch({ pumpRps: 10, skuId, agentProfile: 'rag-grounded' });
    const aiNode = probeArch.nodes.find((n) => n.id === 'ai');
    const baseCmp = evaluateGenAiTokenEconomics(probeArch).nodeReports[0].deploymentComparison;

    assert.ok(baseCmp.breakEvenRpsForGsu > 0, `Expected positive GSU break-even on ${skuId}`);
    assert.ok(
      baseCmp.breakEvenRpsForTpu > baseCmp.breakEvenRpsForGsu,
      `Expected TPU break-even > GSU break-even on ${skuId}`
    );

    // Below GSU break-even -> Pay-Per-Token beats GSU
    aiNode.cleanInflowRps = baseCmp.breakEvenRpsForGsu * 0.75;
    const belowGsu = evaluateGenAiTokenEconomics(probeArch).nodeReports[0].deploymentComparison;
    assert.ok(belowGsu.payPerTokenMonthlyUsd < belowGsu.provisionedGsuMonthlyUsd);

    // Above GSU break-even -> GSU beats Pay-Per-Token
    aiNode.cleanInflowRps = baseCmp.breakEvenRpsForGsu * 1.25;
    const aboveGsu = evaluateGenAiTokenEconomics(probeArch).nodeReports[0].deploymentComparison;
    assert.ok(aboveGsu.provisionedGsuMonthlyUsd < aboveGsu.payPerTokenMonthlyUsd);

    // Below TPU break-even -> Pay-Per-Token beats Self-Hosted TPU/GPU
    aiNode.cleanInflowRps = baseCmp.breakEvenRpsForTpu * 0.75;
    const belowTpu = evaluateGenAiTokenEconomics(probeArch).nodeReports[0].deploymentComparison;
    assert.ok(belowTpu.payPerTokenMonthlyUsd < belowTpu.selfHostedTpuGpuMonthlyUsd);

    // Above TPU break-even -> Self-Hosted TPU/GPU beats Pay-Per-Token
    aiNode.cleanInflowRps = baseCmp.breakEvenRpsForTpu * 1.25;
    const aboveTpu = evaluateGenAiTokenEconomics(probeArch).nodeReports[0].deploymentComparison;
    assert.ok(aboveTpu.selfHostedTpuGpuMonthlyUsd < aboveTpu.payPerTokenMonthlyUsd);
  }
});

test('8. Upstream Memorystore semantic cache & vector DB (AlloyDB/Firestore/Bigtable) detection and cost savings', () => {
  const uncachedArch = buildSingleAiArch({
    pumpRps: 120,
    skuId: 'gemini-pro',
    withCache: false,
    vectorServiceId: null,
  });
  const cachedArch = buildSingleAiArch({
    pumpRps: 120,
    skuId: 'gemini-pro',
    withCache: true,
    cacheHitRate: 0.65,
    vectorServiceId: 'alloydb',
  });

  const uncachedRep = evaluateGenAiTokenEconomics(uncachedArch).nodeReports[0];
  const cachedRep = evaluateGenAiTokenEconomics(cachedArch).nodeReports[0];

  assert.equal(uncachedRep.hasSemanticCache, false);
  assert.equal(uncachedRep.hasVectorStore, false);

  assert.equal(cachedRep.hasSemanticCache, true);
  assert.equal(cachedRep.hasVectorStore, true);
  assert.deepEqual(cachedRep.vectorStoreIds, ['alloydb']);

  // End-to-end token bill drops dramatically with inline Memorystore semantic cache + cached-input discount
  assert.ok(cachedRep.payPerTokenMonthlyUsd < uncachedRep.payPerTokenMonthlyUsd * 0.45);
  assert.ok(cachedRep.semanticCacheSavingsUsd > 100_000);

  // Even at identical cleanInflowRps, upstream Memorystore cached-input prefix discount lowers Pay-Per-Token bill
  const aiUncached = uncachedArch.nodes.find((n) => n.id === 'ai');
  const aiCached = cachedArch.nodes.find((n) => n.id === 'ai');
  aiUncached.cleanInflowRps = 50;
  aiCached.cleanInflowRps = 50;
  const sameRpsUncached = evaluateGenAiTokenEconomics(uncachedArch).nodeReports[0];
  const sameRpsCached = evaluateGenAiTokenEconomics(cachedArch).nodeReports[0];
  assert.ok(sameRpsCached.payPerTokenMonthlyUsd < sameRpsUncached.payPerTokenMonthlyUsd);
  assert.ok(sameRpsCached.cachedInputDiscountPct > 30);

  // Removing cache node eliminates semantic cache flag
  removeArchitectureNode(cachedArch, 'cache');
  const afterRemove = evaluateGenAiTokenEconomics(cachedArch).nodeReports[0];
  assert.equal(afterRemove.hasSemanticCache, false);
});

test('9. Self-hosted hardware accelerators (L4 vs TPU v5e vs H100) & continuousBatching toggle', () => {
  const l4Arch = buildSingleAiArch({
    pumpRps: 90,
    serviceId: 'gke-tpu-vllm',
    skuId: 'g2-l4-gpu',
    continuousBatching: true,
  });
  const h100Arch = buildSingleAiArch({
    pumpRps: 90,
    serviceId: 'gke-tpu-vllm',
    skuId: 'a3-h100-8g',
    continuousBatching: true,
  });

  const l4Rep = evaluateGenAiTokenEconomics(l4Arch).nodeReports[0];
  const h100Rep = evaluateGenAiTokenEconomics(h100Arch).nodeReports[0];

  assert.ok(h100Rep.ttftMs < l4Rep.ttftMs);
  assert.ok(h100Rep.itlMs < l4Rep.itlMs);

  // Disabling continuous batching degrades self-hosted throughput and increases required nodes & cost
  setNodeSkuOrConfig(l4Arch, 'ai', { config: { continuousBatching: false } });
  const l4NoBatchRep = evaluateGenAiTokenEconomics(l4Arch).nodeReports[0];
  assert.ok(
    l4NoBatchRep.deploymentComparison.requiredTpuGpuNodes >
      l4Rep.deploymentComparison.requiredTpuGpuNodes
  );
  assert.ok(l4NoBatchRep.selfHostedTpuGpuMonthlyUsd > l4Rep.selfHostedTpuGpuMonthlyUsd);
});

test('10. formatTokensCompact, non-AI template fallback, and offline bundler scope safety', () => {
  assert.equal(formatTokensCompact(0), '0 tok/s');
  assert.equal(formatTokensCompact(-15), '0 tok/s');
  assert.equal(formatTokensCompact(420), '420 tok/s');
  assert.equal(formatTokensCompact(48_500), '48.5k tok/s');
  assert.equal(formatTokensCompact(1_240_000), '1.24M tok/s');
  assert.equal(formatTokensCompact(2_500_000_000), '2.50B tok/s');

  // Non-AI architecture returns clean zeroed telemetry
  const webArch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  settlePhysics(webArch, 2.0);
  const nonAi = evaluateGenAiTokenEconomics(webArch);
  assert.equal(nonAi.hasAiNodes, false);
  assert.equal(nonAi.totalTokensPerSec, 0);
  assert.equal(nonAi.nodeReports.length, 0);

  // Verify zero external URLs & clean concatenation with core src modules
  const srcDir = path.join(__dirname, '..', 'src');
  const engineSrc = fs.readFileSync(path.join(srcDir, 'genai-token-engine.js'), 'utf8');
  assert.equal(/https?:\/\//i.test(engineSrc), false, 'Found forbidden external URL literal in genai-token-engine.js');

  const stripModuleSyntax = (code) =>
    code
      .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '')
      .replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');

  const coreFiles = [
    'constants.js',
    'gcp-catalog.js',
    'diagram-state.js',
    'hydro-solver.js',
    'finops-roi.js',
    'genai-token-engine.js',
    'presets.js',
  ];
  const combined = coreFiles
    .map((f) => stripModuleSyntax(fs.readFileSync(path.join(srcDir, f), 'utf8')))
    .join('\n');
  assert.doesNotThrow(() => new Function(`(() => {\n'use strict';\n${combined}\n})();`));
});
