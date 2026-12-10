/**
 * Cascade Reactor (GCP & Lucidchart Edition) — GenAI Token Economics,
 * Multi-Turn Agentic Loop Amplification, TTFT/ITL Prefill-Decode Physics,
 * Semantic Cache Savings & 3-Way Vertex AI / GSU / TPU Break-Even Engine
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP } from './gcp-catalog.js';
import { evaluateActiveChaosEffects } from './chaos-engine.js';

const AI_SECONDS_PER_MONTH = 2_592_000;
const AI_DIURNAL_DUTY_FACTOR = 0.28;
const AI_EFFECTIVE_MONTHLY_SECONDS = AI_SECONDS_PER_MONTH * AI_DIURNAL_DUTY_FACTOR;

const AI_VECTOR_STORE_IDS = new Set(['alloydb', 'firestore', 'bigtable']);

const AI_CONTEXT_WINDOW_SPECS = {
  '4k': {
    id: '4k',
    maxTokens: 4_096,
    basePromptTokens: 900,
    attentionPrefillMult: 1.0,
    kvDecodeDragMult: 1.0,
  },
  '32k': {
    id: '32k',
    maxTokens: 32_768,
    basePromptTokens: 16_500,
    attentionPrefillMult: 1.38,
    kvDecodeDragMult: 1.22,
  },
  '128k': {
    id: '128k',
    maxTokens: 131_072,
    basePromptTokens: 72_000,
    attentionPrefillMult: 2.15,
    kvDecodeDragMult: 1.58,
  },
};

export const GENAI_TOKEN_PRICING = {
  'gemini-flash-lite': {
    skuId: 'gemini-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    providerMode: 'VERTEX_MANAGED',
    isSelfHostedHardware: false,
    inputPer1MUsd: 0.10,
    outputPer1MUsd: 0.40,
    cachedInputPer1MUsd: 0.025,
    embeddingPer1MUsd: 0.02,
    gsuMonthlyUsd: 950,
    minGsus: 4,
    gsuBurndownTokensPerSec: 19_000,
    outputBurndownWeight: 4.0,
    chipsPerNode: 1,
    tokensPerSecPerChip: 4_200,
    decodeTokensPerSecPerChip: 3_100,
    prefillTokensPerSecPerChip: 95_000,
    prefillTflopsPerChip: 150,
    prefillTokensPerSec: 95_000,
    baseDispatchMs: 14.0,
    baseItlMs: 5.4,
    pairedHardwareSkuId: 'g2-l4-gpu',
  },
  'gemini-flash': {
    skuId: 'gemini-flash',
    label: 'Gemini 2.5 Flash',
    providerMode: 'VERTEX_MANAGED',
    isSelfHostedHardware: false,
    inputPer1MUsd: 0.30,
    outputPer1MUsd: 2.50,
    cachedInputPer1MUsd: 0.075,
    embeddingPer1MUsd: 0.025,
    gsuMonthlyUsd: 2_400,
    minGsus: 5,
    gsuBurndownTokensPerSec: 18_500,
    outputBurndownWeight: 8.33,
    chipsPerNode: 1,
    tokensPerSecPerChip: 3_200,
    decodeTokensPerSecPerChip: 1_950,
    prefillTokensPerSecPerChip: 65_000,
    prefillTflopsPerChip: 220,
    prefillTokensPerSec: 65_000,
    baseDispatchMs: 22.0,
    baseItlMs: 9.6,
    pairedHardwareSkuId: 'tpu-v5e-8',
  },
  'gemini-pro': {
    skuId: 'gemini-pro',
    label: 'Gemini 2.5 Pro',
    providerMode: 'VERTEX_MANAGED',
    isSelfHostedHardware: false,
    inputPer1MUsd: 1.25,
    outputPer1MUsd: 10.00,
    cachedInputPer1MUsd: 0.3125,
    embeddingPer1MUsd: 0.025,
    gsuMonthlyUsd: 4_200,
    minGsus: 6,
    gsuBurndownTokensPerSec: 9_200,
    outputBurndownWeight: 8.0,
    chipsPerNode: 1,
    tokensPerSecPerChip: 1_450,
    decodeTokensPerSecPerChip: 820,
    prefillTokensPerSecPerChip: 34_000,
    prefillTflopsPerChip: 420,
    prefillTokensPerSec: 34_000,
    baseDispatchMs: 38.0,
    baseItlMs: 21.5,
    pairedHardwareSkuId: 'a3-h100-8g',
  },
  'g2-l4-gpu': {
    skuId: 'g2-l4-gpu',
    label: 'g2-standard-8 (1× NVIDIA L4 24GB GPU)',
    providerMode: 'SELF_HOSTED',
    isSelfHostedHardware: true,
    inputPer1MUsd: 0.10,
    outputPer1MUsd: 0.40,
    cachedInputPer1MUsd: 0.025,
    embeddingPer1MUsd: 0.02,
    chipsPerNode: 1,
    tokensPerSecPerChip: 3_400,
    decodeTokensPerSecPerChip: 2_600,
    prefillTokensPerSecPerChip: 22_000,
    prefillTflopsPerChip: 121,
    hbmGbPerNode: 24,
    usableKvHbmGbPerNode: 14,
    kvBytesPerToken: 128,
    nodeMonthlyUsd: 560,
    minHaNodes: 2,
    platformHaBaseUsd: 4_200,
    prefillTokensPerSec: 22_000,
    baseDispatchMs: 19.0,
    baseItlMs: 15.8,
    pairedApiSkuId: 'gemini-flash-lite',
  },
  'tpu-v5e-8': {
    skuId: 'tpu-v5e-8',
    label: 'Cloud TPU v5e-8 Pod Slice (128GB HBM)',
    providerMode: 'SELF_HOSTED',
    isSelfHostedHardware: true,
    inputPer1MUsd: 0.30,
    outputPer1MUsd: 2.50,
    cachedInputPer1MUsd: 0.075,
    embeddingPer1MUsd: 0.025,
    chipsPerNode: 8,
    tokensPerSecPerChip: 3_200,
    decodeTokensPerSecPerChip: 780,
    prefillTokensPerSecPerChip: 8_500,
    prefillTflopsPerChip: 197,
    hbmGbPerNode: 128,
    usableKvHbmGbPerNode: 72,
    kvBytesPerToken: 256,
    nodeMonthlyUsd: 2_250,
    minHaNodes: 2,
    platformHaBaseUsd: 14_500,
    prefillTokensPerSec: 68_000,
    baseDispatchMs: 16.0,
    baseItlMs: 7.8,
    pairedApiSkuId: 'gemini-flash',
  },
  'a3-h100-8g': {
    skuId: 'a3-h100-8g',
    label: 'a3-highgpu-8g (8× NVIDIA H100 80GB)',
    providerMode: 'SELF_HOSTED',
    isSelfHostedHardware: true,
    inputPer1MUsd: 1.25,
    outputPer1MUsd: 10.00,
    cachedInputPer1MUsd: 0.3125,
    embeddingPer1MUsd: 0.025,
    chipsPerNode: 8,
    tokensPerSecPerChip: 4_850,
    decodeTokensPerSecPerChip: 640,
    prefillTokensPerSecPerChip: 12_000,
    prefillTflopsPerChip: 989,
    hbmGbPerNode: 640,
    usableKvHbmGbPerNode: 460,
    kvBytesPerToken: 512,
    nodeMonthlyUsd: 6_800,
    minHaNodes: 2,
    platformHaBaseUsd: 28_000,
    prefillTokensPerSec: 96_000,
    baseDispatchMs: 12.0,
    baseItlMs: 5.2,
    pairedApiSkuId: 'gemini-pro',
  },
};

export const AGENT_WORKFLOW_PROFILES = {
  'single-turn': {
    id: 'single-turn',
    label: 'Single-Turn Prompt',
    stepsPerPrompt: 1.0,
    defaultOutputTokens: 420,
    contextGrowthFactor: 1.0,
    usesVectorRetrieval: false,
    embeddingTokensPerReq: 0,
    description: 'Single stateless LLM prompt-completion call (~420 output tokens).',
  },
  'rag-grounded': {
    id: 'rag-grounded',
    label: 'RAG-Grounded Copilot',
    stepsPerPrompt: 1.8,
    defaultOutputTokens: 650,
    contextGrowthFactor: 1.15,
    usesVectorRetrieval: true,
    embeddingTokensPerReq: 512,
    description: 'Query rewrite + vector embedding retrieval + grounded generation (~1.8 calls, ~650 output tokens).',
  },
  'agentic-loop': {
    id: 'agentic-loop',
    label: 'Multi-Turn Tool Agent',
    stepsPerPrompt: 5.5,
    defaultOutputTokens: 1_900,
    contextGrowthFactor: 1.60,
    usesVectorRetrieval: true,
    embeddingTokensPerReq: 768,
    description: '5.5 sequential ReAct tool-calling reasoning turns with accumulating scratchpad context (~1,900 output tokens).',
  },
  'deep-research': {
    id: 'deep-research',
    label: 'Autonomous Deep Research',
    stepsPerPrompt: 12.0,
    defaultOutputTokens: 4_800,
    contextGrowthFactor: 2.20,
    usesVectorRetrieval: true,
    embeddingTokensPerReq: 1_536,
    description: '12 autonomous planning, retrieval, verification & synthesis steps (~4,800 output tokens).',
  },
};

function _aiResolveContextSpec(contextWindow) {
  const key = String(contextWindow || '4k').toLowerCase();
  if (AI_CONTEXT_WINDOW_SPECS[key]) return AI_CONTEXT_WINDOW_SPECS[key];
  const parsedK = Number.parseFloat(key.replace(/k$/, ''));
  if (Number.isFinite(parsedK) && parsedK > 0) {
    const maxTokens = Math.round(parsedK * 1024);
    const ratio = maxTokens / 4_096;
    return {
      id: key,
      maxTokens,
      basePromptTokens: Math.round(900 * Math.pow(ratio, 0.92)),
      attentionPrefillMult: Number((1.0 + Math.log2(Math.max(1, ratio)) * 0.23).toFixed(2)),
      kvDecodeDragMult: Number((1.0 + Math.log2(Math.max(1, ratio)) * 0.11).toFixed(2)),
    };
  }
  return AI_CONTEXT_WINDOW_SPECS['4k'];
}

/**
 * Inspects upstream path ancestors and 1-hop orchestrator sidecars for:
 *   - Semantic / prefix caches (`memorystore-redis` / `MEM_CACHE`)
 *   - Vector databases (`alloydb`, `firestore`, `bigtable`)
 */
function _aiInspectUpstreamGraph(arch, aiNode) {
  const nodeMap = Object.fromEntries((arch.nodes || []).map((n) => [n.id, n]));
  const edges = arch.edges || [];

  const ancestorIds = new Set();
  const queue = [aiNode.id];
  while (queue.length > 0) {
    const currId = queue.shift();
    for (const e of edges) {
      if (e.to === currId && nodeMap[e.from] && !ancestorIds.has(e.from) && e.from !== aiNode.id) {
        ancestorIds.add(e.from);
        queue.push(e.from);
      }
    }
  }

  const inlineCacheNodes = [];
  const sidecarCacheNodes = [];
  const vectorNodesMap = new Map();

  for (const ancId of ancestorIds) {
    const anc = nodeMap[ancId];
    const svc = GCP_SERVICE_MAP[anc.serviceId];
    if (anc.serviceId === 'memorystore-redis' || svc?.behavior === 'MEM_CACHE') {
      inlineCacheNodes.push(anc);
    }
    if (AI_VECTOR_STORE_IDS.has(anc.serviceId)) {
      vectorNodesMap.set(anc.id, anc);
    }

    // Check 1-hop sidecars queried by upstream compute/orchestrator ancestors
    const isOrchestrator =
      svc &&
      (svc.category === 'compute' ||
        svc.behavior === 'SERVERLESS' ||
        svc.behavior === 'CONTAINER_K8S' ||
        svc.behavior === 'VM_MIG');
    if (isOrchestrator) {
      for (const e of edges) {
        if (e.from === ancId && nodeMap[e.to] && e.to !== aiNode.id) {
          const target = nodeMap[e.to];
          const tSvc = GCP_SERVICE_MAP[target.serviceId];
          if (
            (target.serviceId === 'memorystore-redis' || tSvc?.behavior === 'MEM_CACHE') &&
            !ancestorIds.has(target.id)
          ) {
            sidecarCacheNodes.push(target);
          }
          if (AI_VECTOR_STORE_IDS.has(target.serviceId)) {
            vectorNodesMap.set(target.id, target);
          }
        }
      }
    }
  }

  const allCaches = [...inlineCacheNodes];
  for (const sc of sidecarCacheNodes) {
    if (!allCaches.some((c) => c.id === sc.id)) allCaches.push(sc);
  }

  let combinedMissFrac = 1.0;
  let bypassedUpstreamRps = 0;
  for (const c of allCaches) {
    const hr = Math.max(0, Math.min(0.98, Number(c.hitRate ?? c.baseHitRate ?? 0)));
    combinedMissFrac *= 1 - hr;
  }
  for (const ic of inlineCacheNodes) {
    const hr = Math.max(0, Math.min(0.98, Number(ic.hitRate ?? ic.baseHitRate ?? 0)));
    const icInflow = Math.max(0, Number(ic.cleanInflowRps || 0));
    if (icInflow > 0 && hr > 0) {
      bypassedUpstreamRps += icInflow * hr;
    } else if (hr > 0 && Number(aiNode.cleanInflowRps || 0) > 0) {
      bypassedUpstreamRps += (Number(aiNode.cleanInflowRps) * hr) / Math.max(0.02, 1 - hr);
    }
  }

  const effectiveCacheHitRate = allCaches.length > 0 ? Number((1 - combinedMissFrac).toFixed(4)) : 0;
  const vectorNodes = Array.from(vectorNodesMap.values());

  return {
    hasSemanticCache: allCaches.length > 0 && effectiveCacheHitRate > 0,
    hasConnectedCacheNode: allCaches.length > 0,
    semanticCacheHitRate: effectiveCacheHitRate,
    bypassedUpstreamRps,
    hasVectorStore: vectorNodes.length > 0,
    vectorStoreIds: Array.from(new Set(vectorNodes.map((v) => v.serviceId))),
    vectorNodeIds: vectorNodes.map((v) => v.id),
  };
}

function _aiComputeLatencyMetrics(
  activePricing,
  contextSpec,
  node,
  promptTokensPerCall,
  hasSemanticCache,
  semanticCacheHitRate
) {
  const continuousBatching = node.config?.continuousBatching !== false;
  const util = Math.max(0, Number(node.utilization || 0));

  // Prefix / context KV reuse speeds up prefill moderately without masking 128K quadratic cost
  const prefixPrefillFactor = hasSemanticCache
    ? 1 - Math.min(0.24, semanticCacheHitRate * 0.28)
    : continuousBatching
      ? 0.92
      : 1.0;

  const queuePrefillFactor = util > 0.7 ? 1 + (util - 0.7) * 0.85 : 1.0;
  const rawPrefillMs =
    (promptTokensPerCall / Math.max(1_000, activePricing.prefillTokensPerSec)) *
    1_000 *
    contextSpec.attentionPrefillMult *
    prefixPrefillFactor;

  const ttftMs = Number(
    ((activePricing.baseDispatchMs + rawPrefillMs) * queuePrefillFactor).toFixed(1)
  );

  const batchDecodeFactor = continuousBatching ? 1.0 : 1.18;
  const queueDecodeFactor = util > 0.85 ? 1 + (util - 0.85) * 0.45 : 1.0;
  const itlMs = Number(
    (
      activePricing.baseItlMs *
      contextSpec.kvDecodeDragMult *
      batchDecodeFactor *
      queueDecodeFactor
    ).toFixed(2)
  );

  return { ttftMs, itlMs };
}

/**
 * Computes the exact sustained RPS crossover threshold where a committed/self-hosted
 * step-function cost curve permanently beats linear Pay-Per-Token API billing.
 */
function _aiComputeExactCrossoverRps(
  apiUsdPerRps,
  baseFixedUsd,
  perUnitUsd,
  minUnits,
  unitsPerRps
) {
  if (apiUsdPerRps <= 0 || unitsPerRps <= 0) return Infinity;
  const marginalUsdPerRps = unitsPerRps * perUnitUsd;
  if (marginalUsdPerRps >= apiUsdPerRps * 0.98) {
    return Infinity;
  }

  let n = Math.max(1, minUnits);
  const maxSearch = n + 2_500;
  while (n < maxSearch) {
    const rMaxN = n / unitsPerRps;
    const costN = baseFixedUsd + n * perUnitUsd;
    if (apiUsdPerRps * rMaxN >= costN) {
      const prevRMax = n > minUnits ? (n - 1) / unitsPerRps : 0;
      const nextCost = baseFixedUsd + (n + 1) * perUnitUsd;
      if (nextCost <= apiUsdPerRps * rMaxN) {
        return Number(Math.max(prevRMax, costN / apiUsdPerRps).toFixed(2));
      }
    }
    n += 1;
  }

  const asymp = baseFixedUsd / Math.max(1e-6, apiUsdPerRps - marginalUsdPerRps);
  return Number(asymp.toFixed(2));
}

function _aiEvaluateSingleNode(arch, node) {
  const cfg = node.config || {};
  const activeSkuId = GENAI_TOKEN_PRICING[node.skuId] ? node.skuId : 'gemini-flash';
  const activePricing = GENAI_TOKEN_PRICING[activeSkuId];

  const apiSkuId = activePricing.isSelfHostedHardware
    ? activePricing.pairedApiSkuId
    : activeSkuId;
  const hwSkuId = activePricing.isSelfHostedHardware
    ? activeSkuId
    : activePricing.pairedHardwareSkuId;

  const apiPricing = GENAI_TOKEN_PRICING[apiSkuId] || GENAI_TOKEN_PRICING['gemini-flash'];
  const hwPricing = GENAI_TOKEN_PRICING[hwSkuId] || GENAI_TOKEN_PRICING['tpu-v5e-8'];

  const profileId = AGENT_WORKFLOW_PROFILES[cfg.agentProfile]
    ? cfg.agentProfile
    : 'rag-grounded';
  const profile = AGENT_WORKFLOW_PROFILES[profileId];
  const contextSpec = _aiResolveContextSpec(cfg.contextWindow || '4k');
  const upstream = _aiInspectUpstreamGraph(arch, node);

  const cleanInflowRps = Math.max(0, Number(node.cleanInflowRps || 0));
  const stepsPerPrompt = profile.stepsPerPrompt;
  const agentCallsPerSec = Number((cleanInflowRps * stepsPerPrompt).toFixed(2));

  // Prompt tokens per step grow in multi-turn tool/research loops + retrieved vector chunks (+ active AI chaos bloat)
  const chaosEffects = evaluateActiveChaosEffects(arch);
  const tokenChaosMult = chaosEffects.aiTokenBloatMult || 1.0;
  const vectorContextBoost =
    upstream.hasVectorStore && profile.usesVectorRetrieval ? 1.12 : 1.0;
  const promptTokensPerCall = Math.min(
    Math.round(contextSpec.maxTokens * Math.max(1, tokenChaosMult)),
    Math.round(
      contextSpec.basePromptTokens * profile.contextGrowthFactor * vectorContextBoost * tokenChaosMult
    )
  );

  const llmInputTokensPerReq = Math.round(promptTokensPerCall * stepsPerPrompt);
  const embeddingTokensPerReq = profile.usesVectorRetrieval
    ? profile.embeddingTokensPerReq
    : 0;
  const inputTokensPerReq = llmInputTokensPerReq + embeddingTokensPerReq;

  const customOut = Number(cfg.outputTokens);
  const outputChaosMult = tokenChaosMult > 1 ? 2.2 : 1.0;
  const outputTokensPerReq = Math.round(
    (Number.isFinite(customOut) && customOut > 0 ? customOut : profile.defaultOutputTokens) *
      outputChaosMult
  );
  const outputTokensPerStep = outputTokensPerReq / Math.max(1, stepsPerPrompt);

  const inputTokensPerSec = Number((cleanInflowRps * inputTokensPerReq).toFixed(2));
  const outputTokensPerSec = Number((cleanInflowRps * outputTokensPerReq).toFixed(2));
  const totalTokensPerSec = Number((inputTokensPerSec + outputTokensPerSec).toFixed(2));

  const monthlyBillionTokens = Number(
    ((totalTokensPerSec * AI_EFFECTIVE_MONTHLY_SECONDS) / 1_000_000_000).toFixed(4)
  );

  const { ttftMs, itlMs } = _aiComputeLatencyMetrics(
    activePricing,
    contextSpec,
    node,
    promptTokensPerCall,
    upstream.hasSemanticCache,
    upstream.semanticCacheHitRate
  );

  // 1. Pay-Per-Token Monthly Cost (with Vertex AI Context Caching discount when Memorystore is connected)
  const cachedInputShare = upstream.hasSemanticCache
    ? Math.min(0.80, 0.20 + upstream.semanticCacheHitRate * 0.72)
    : 0;
  const effectiveInputRatePer1M =
    (1 - cachedInputShare) * apiPricing.inputPer1MUsd +
    cachedInputShare * apiPricing.cachedInputPer1MUsd;

  const uncachedApiCostPerReq =
    (llmInputTokensPerReq / 1_000_000) * apiPricing.inputPer1MUsd +
    (embeddingTokensPerReq / 1_000_000) * apiPricing.embeddingPer1MUsd +
    (outputTokensPerReq / 1_000_000) * apiPricing.outputPer1MUsd;

  const effectiveApiCostPerReq =
    (llmInputTokensPerReq / 1_000_000) * effectiveInputRatePer1M +
    (embeddingTokensPerReq / 1_000_000) * apiPricing.embeddingPer1MUsd +
    (outputTokensPerReq / 1_000_000) * apiPricing.outputPer1MUsd;

  const apiUsdPerRps = effectiveApiCostPerReq * AI_EFFECTIVE_MONTHLY_SECONDS;
  const uncachedApiUsdPerRps = uncachedApiCostPerReq * AI_EFFECTIVE_MONTHLY_SECONDS;
  const payPerTokenMonthlyUsd = Math.round(cleanInflowRps * apiUsdPerRps);

  const cachedPrefixDiscountSavingsUsd =
    cleanInflowRps * (uncachedApiUsdPerRps - apiUsdPerRps);
  const bypassedTrafficSavingsUsd =
    upstream.bypassedUpstreamRps * uncachedApiUsdPerRps;
  const semanticCacheSavingsUsd = Math.round(
    Math.max(0, cachedPrefixDiscountSavingsUsd + bypassedTrafficSavingsUsd)
  );

  // 2. Committed Vertex AI Provisioned Throughput GSUs (sized for peak burndown tokens/sec + 15% SLA headroom)
  const regMult = GCP_REGIONS[node.region]?.priceMult ?? 1.0;
  const gsuHeadroom = 1.15;
  const burndownTokensPerReq =
    llmInputTokensPerReq + apiPricing.outputBurndownWeight * outputTokensPerReq;
  const gsusPerRps =
    (burndownTokensPerReq * gsuHeadroom) /
    Math.max(1, apiPricing.gsuBurndownTokensPerSec);
  const requiredGsus = Math.max(
    apiPricing.minGsus,
    Math.ceil(cleanInflowRps * gsusPerRps)
  );
  const gsuUnitMonthlyUsd = apiPricing.gsuMonthlyUsd * regMult;
  const provisionedGsuMonthlyUsd = Math.round(requiredGsus * gsuUnitMonthlyUsd);

  // 3. Self-Hosted GKE Cloud TPU v5e-8 / L4 / H100 Pool (sized for peak prefill+decode tok/s AND Little's Law KV-cache HBM!)
  const continuousBatching = cfg.continuousBatching !== false;
  const batchThroughputFactor = continuousBatching ? 1.0 : 0.65;
  const slicePrefillCap =
    hwPricing.chipsPerNode *
    hwPricing.prefillTokensPerSecPerChip *
    batchThroughputFactor;
  const sliceDecodeCap =
    hwPricing.chipsPerNode *
    hwPricing.decodeTokensPerSecPerChip *
    batchThroughputFactor;

  const computeHeadroom = 1.18;
  const computeNodesPerRps =
    (llmInputTokensPerReq / Math.max(1, slicePrefillCap) +
      outputTokensPerReq / Math.max(1, sliceDecodeCap)) *
    computeHeadroom;

  // Little's Law active concurrent sequences -> KV-cache HBM footprint
  const hwLatency = _aiComputeLatencyMetrics(
    hwPricing,
    contextSpec,
    node,
    promptTokensPerCall,
    upstream.hasSemanticCache,
    upstream.semanticCacheHitRate
  );
  const singleStepDurationSec =
    (hwLatency.ttftMs + hwLatency.itlMs * outputTokensPerStep) / 1_000;
  const seqTokensInKv = promptTokensPerCall + outputTokensPerStep;
  const kvGbPerConcurrentSeq =
    (seqTokensInKv * hwPricing.kvBytesPerToken) / (1024 * 1024 * 1024);
  const kvReuseFactor = continuousBatching ? 0.82 : 1.0;
  const kvGbPerRps =
    stepsPerPrompt * singleStepDurationSec * kvGbPerConcurrentSeq * kvReuseFactor;
  const kvCacheFootprintGb = Number((cleanInflowRps * kvGbPerRps).toFixed(3));

  const kvNodesPerRps =
    (kvGbPerRps * 1.15) / Math.max(1, hwPricing.usableKvHbmGbPerNode);
  const effectiveHwNodesPerRps = Math.max(computeNodesPerRps, kvNodesPerRps);

  const requiredTpuGpuNodes = Math.max(
    hwPricing.minHaNodes,
    Math.ceil(cleanInflowRps * effectiveHwNodesPerRps)
  );
  const hwBaseMonthlyUsd = hwPricing.platformHaBaseUsd * regMult;
  const hwNodeMonthlyUsd = hwPricing.nodeMonthlyUsd * regMult;
  const selfHostedTpuGpuMonthlyUsd = Math.round(
    hwBaseMonthlyUsd + requiredTpuGpuNodes * hwNodeMonthlyUsd
  );

  // Exact RPS break-even crossover thresholds vs Pay-Per-Token API
  const breakEvenRpsForGsu = _aiComputeExactCrossoverRps(
    apiUsdPerRps,
    0,
    gsuUnitMonthlyUsd,
    apiPricing.minGsus,
    gsusPerRps
  );
  const breakEvenRpsForTpu = _aiComputeExactCrossoverRps(
    apiUsdPerRps,
    hwBaseMonthlyUsd,
    hwNodeMonthlyUsd,
    hwPricing.minHaNodes,
    effectiveHwNodesPerRps
  );

  // Recommended Billing Mode & Monthly FinOps Savings
  let recommendedBillingMode = 'PAY_PER_TOKEN';
  let minMonthlyUsd = payPerTokenMonthlyUsd;
  if (provisionedGsuMonthlyUsd < minMonthlyUsd) {
    minMonthlyUsd = provisionedGsuMonthlyUsd;
    recommendedBillingMode = 'PROVISIONED_GSU';
  }
  if (selfHostedTpuGpuMonthlyUsd < minMonthlyUsd) {
    minMonthlyUsd = selfHostedTpuGpuMonthlyUsd;
    recommendedBillingMode = 'SELF_HOSTED_TPU';
  }

  const costByMode = {
    PAY_PER_TOKEN: payPerTokenMonthlyUsd,
    PROVISIONED_GSU: provisionedGsuMonthlyUsd,
    SELF_HOSTED_TPU: selfHostedTpuGpuMonthlyUsd,
  };

  let inferredCurrentMode = 'PROVISIONED_GSU';
  if (node.serviceId === 'gke-tpu-vllm' || activePricing.isSelfHostedHardware) {
    inferredCurrentMode = 'SELF_HOSTED_TPU';
  } else if (activeSkuId === 'gemini-flash-lite') {
    inferredCurrentMode = 'PAY_PER_TOKEN';
  }

  let potentialMonthlySavingsUsd = 0;
  if (cleanInflowRps > 0) {
    const explicitMode = cfg.billingMode && costByMode[cfg.billingMode] !== undefined
      ? cfg.billingMode
      : null;
    const baselineUsd = explicitMode
      ? costByMode[explicitMode]
      : Math.max(costByMode[inferredCurrentMode], payPerTokenMonthlyUsd);
    potentialMonthlySavingsUsd = Math.max(0, Math.round(baselineUsd - minMonthlyUsd));
  }

  const deploymentComparison = {
    payPerTokenMonthlyUsd,
    provisionedGsuMonthlyUsd,
    selfHostedTpuGpuMonthlyUsd,
    recommendedBillingMode,
    breakEvenRpsForGsu,
    breakEvenRpsForTpu,
    potentialMonthlySavingsUsd,
    requiredGsus,
    requiredTpuGpuNodes,
    apiComparatorSkuId: apiSkuId,
    selfHostedHardwareSkuId: hwSkuId,
  };

  const cachedInputDiscountPct = Number(
    (
      cachedInputShare *
      (1 - apiPricing.cachedInputPer1MUsd / Math.max(0.001, apiPricing.inputPer1MUsd)) *
      100
    ).toFixed(1)
  );

  const report = {
    nodeId: node.id,
    label: node.label,
    serviceId: node.serviceId,
    skuId: activeSkuId,
    region: node.region,
    agentProfile: profileId,
    contextWindow: contextSpec.id,
    stepsPerPrompt,
    cleanInflowRps: Number(cleanInflowRps.toFixed(2)),
    agentCallsPerSec,
    promptTokensPerCall,
    inputTokensPerReq,
    outputTokensPerReq,
    inputTokensPerSec,
    outputTokensPerSec,
    totalTokensPerSec,
    monthlyBillionTokens,
    ttftMs,
    itlMs,
    kvCacheFootprintGb,
    hasSemanticCache: upstream.hasSemanticCache,
    semanticCacheHitRate: upstream.semanticCacheHitRate,
    cachedInputDiscountPct,
    semanticCacheSavingsUsd,
    hasVectorStore: upstream.hasVectorStore,
    vectorStoreIds: upstream.vectorStoreIds,
    deploymentComparison,
    payPerTokenMonthlyUsd,
    provisionedGsuMonthlyUsd,
    selfHostedTpuGpuMonthlyUsd,
    recommendedBillingMode,
    breakEvenRpsForGsu,
    breakEvenRpsForTpu,
    potentialMonthlySavingsUsd,
  };

  node.aiMetrics = report;
  return report;
}

export function evaluateGenAiTokenEconomics(arch) {
  if (!arch || !Array.isArray(arch.nodes)) {
    return {
      hasAiNodes: false,
      totalTokensPerSec: 0,
      monthlyBillionTokens: 0,
      avgTtftMs: 0,
      avgItlMs: 0,
      totalPayPerTokenUsd: 0,
      totalProvisionedUsd: 0,
      totalSelfHostedUsd: 0,
      potentialMonthlySavingsUsd: 0,
      nodeReports: [],
    };
  }

  const aiNodes = [];
  for (const node of arch.nodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId];
    if (svc?.behavior === 'AI_ACCELERATOR') {
      aiNodes.push(node);
    } else if (node.aiMetrics) {
      node.aiMetrics = null;
    }
  }

  if (aiNodes.length === 0) {
    const emptyTelemetry = {
      hasAiNodes: false,
      totalTokensPerSec: 0,
      monthlyBillionTokens: 0,
      avgTtftMs: 0,
      avgItlMs: 0,
      totalPayPerTokenUsd: 0,
      totalProvisionedUsd: 0,
      totalSelfHostedUsd: 0,
      potentialMonthlySavingsUsd: 0,
      nodeReports: [],
    };
    arch.aiTelemetry = emptyTelemetry;
    return emptyTelemetry;
  }

  const nodeReports = aiNodes.map((n) => _aiEvaluateSingleNode(arch, n));

  let totalTokensPerSec = 0;
  let totalInputTokensPerSec = 0;
  let totalOutputTokensPerSec = 0;
  let totalAgentCallsPerSec = 0;
  let monthlyBillionTokens = 0;
  let totalPayPerTokenUsd = 0;
  let totalProvisionedUsd = 0;
  let totalSelfHostedUsd = 0;
  let potentialMonthlySavingsUsd = 0;
  let totalSemanticCacheSavingsUsd = 0;

  let weightSum = 0;
  let weightedTtft = 0;
  let weightedItl = 0;
  let plainTtft = 0;
  let plainItl = 0;

  for (const rep of nodeReports) {
    totalTokensPerSec += rep.totalTokensPerSec;
    totalInputTokensPerSec += rep.inputTokensPerSec;
    totalOutputTokensPerSec += rep.outputTokensPerSec;
    totalAgentCallsPerSec += rep.agentCallsPerSec;
    monthlyBillionTokens += rep.monthlyBillionTokens;
    totalPayPerTokenUsd += rep.payPerTokenMonthlyUsd;
    totalProvisionedUsd += rep.provisionedGsuMonthlyUsd;
    totalSelfHostedUsd += rep.selfHostedTpuGpuMonthlyUsd;
    potentialMonthlySavingsUsd += rep.potentialMonthlySavingsUsd;
    totalSemanticCacheSavingsUsd += rep.semanticCacheSavingsUsd;

    const w = Math.max(0, rep.agentCallsPerSec);
    weightSum += w;
    weightedTtft += rep.ttftMs * w;
    weightedItl += rep.itlMs * w;
    plainTtft += rep.ttftMs;
    plainItl += rep.itlMs;
  }

  const avgTtftMs = Number(
    (weightSum > 0 ? weightedTtft / weightSum : plainTtft / nodeReports.length).toFixed(1)
  );
  const avgItlMs = Number(
    (weightSum > 0 ? weightedItl / weightSum : plainItl / nodeReports.length).toFixed(2)
  );

  const summary = {
    hasAiNodes: true,
    totalTokensPerSec: Number(totalTokensPerSec.toFixed(2)),
    totalInputTokensPerSec: Number(totalInputTokensPerSec.toFixed(2)),
    totalOutputTokensPerSec: Number(totalOutputTokensPerSec.toFixed(2)),
    totalAgentCallsPerSec: Number(totalAgentCallsPerSec.toFixed(2)),
    monthlyBillionTokens: Number(monthlyBillionTokens.toFixed(4)),
    avgTtftMs,
    avgItlMs,
    totalPayPerTokenUsd: Math.round(totalPayPerTokenUsd),
    totalProvisionedUsd: Math.round(totalProvisionedUsd),
    totalSelfHostedUsd: Math.round(totalSelfHostedUsd),
    potentialMonthlySavingsUsd: Math.round(potentialMonthlySavingsUsd),
    totalSemanticCacheSavingsUsd: Math.round(totalSemanticCacheSavingsUsd),
    nodeReports,
  };

  arch.aiTelemetry = summary;
  return summary;
}

export function formatTokensCompact(tokPerSec) {
  if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return '0 tok/s';
  if (tokPerSec >= 999_995_000) {
    return `${(tokPerSec / 1_000_000_000).toFixed(2)}B tok/s`;
  }
  if (tokPerSec >= 999_950) {
    return `${(tokPerSec / 1_000_000).toFixed(2)}M tok/s`;
  }
  if (tokPerSec >= 1_000) {
    return `${(tokPerSec / 1_000).toFixed(1)}k tok/s`;
  }
  if (tokPerSec < 10 && !Number.isInteger(tokPerSec)) {
    return `${tokPerSec.toFixed(1)} tok/s`;
  }
  return `${Math.round(tokPerSec)} tok/s`;
}
