import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createArchitectureFromSpec,
  setNodeSkuOrConfig,
} from '../src/diagram-state.js';
import {
  stepGcpPhysics,
  triggerGcpCacheStampede,
} from '../src/hydro-solver.js';
import { getGcpTemplateById } from '../src/presets.js';
import {
  STORAGE_LIFECYCLE_POLICIES,
  evaluateDataVolumeAndLag,
  formatBandwidthCompact,
  formatStorageTbCompact,
} from '../src/data-volume-engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function settlePhysics(arch, seconds = 5.0, dt = 0.05) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepGcpPhysics(arch, dt);
  }
  return arch.telemetry;
}

test('1. STORAGE_LIFECYCLE_POLICIES exposes real GCP monthly $/TB pricing & retention tiers', () => {
  assert.equal(STORAGE_LIFECYCLE_POLICIES['hot-standard'].usdPerTbMonth, 20.0);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['warm-nearline'].usdPerTbMonth, 10.0);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['warm-nearline'].minRetentionDays, 30);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['coldline-90d'].usdPerTbMonth, 4.0);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['coldline-90d'].minRetentionDays, 90);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['archive-365d'].usdPerTbMonth, 1.2);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['archive-365d'].minRetentionDays, 365);
  assert.equal(STORAGE_LIFECYCLE_POLICIES['autoclass-tiered'].usdPerTbMonth, 7.5);
});

test('2. gcp-iot-lakehouse computes accurate wire bandwidth, compression-adjusted 30d TB/mo, and healthy lag', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  settlePhysics(arch, 5.0);

  const report = evaluateDataVolumeAndLag(arch);
  assert.equal(arch.dataTelemetry, report);

  // 4,800 RPS * 4 KB / 1024 = 18.75 MB/s
  assert.ok(
    Math.abs(report.totalIngestMbPerSec - 18.75) < 0.05,
    `Expected ~18.75 MB/s total ingest, got ${report.totalIngestMbPerSec}`
  );
  assert.ok(
    Math.abs(report.totalGbPerHour - (18.75 * 3600) / 1024) < 0.2,
    `Expected ~65.92 GB/hr, got ${report.totalGbPerHour}`
  );

  // Every active wire has mbPerSec and gbPerHour populated
  for (const edge of arch.edges) {
    assert.ok(edge.mbPerSec > 0, `Expected edge ${edge.id} mbPerSec > 0`);
    assert.ok(edge.gbPerHour > 0, `Expected edge ${edge.id} gbPerHour > 0`);
    assert.ok(Math.abs(edge.mbPerSec - (edge.flowRps * 4) / 1024) < 1e-4);
  }

  const bq = arch.nodes.find((n) => n.id === 'bq');
  const gcs = arch.nodes.find((n) => n.id === 'gcs');
  const bt = arch.nodes.find((n) => n.id === 'bt');

  assert.equal(bq.dataMetrics.compressionRatio, 0.28);
  assert.equal(gcs.dataMetrics.compressionRatio, 0.35);
  assert.equal(bt.dataMetrics.compressionRatio, 0.55);

  assert.ok(bq.dataMetrics.tbPerMonth > 3.0 && bq.dataMetrics.tbPerMonth < 3.6);
  assert.ok(gcs.dataMetrics.tbPerMonth > 2.3 && gcs.dataMetrics.tbPerMonth < 2.9);
  assert.ok(bt.dataMetrics.tbPerMonth > 3.3 && bt.dataMetrics.tbPerMonth < 4.0);
  assert.ok(report.totalStorageTbPerMonth > 9.0);
  assert.ok(report.totalStorageMonthlyUsd > 0);

  // Adequately provisioned 3x n2-standard-8 Dataflow + 2x Enterprise-200 BQ has no lag
  assert.equal(report.laggingPipelinesCount, 0);
  assert.ok(report.maxConsumerLagSec <= 5, `Expected maxConsumerLagSec <= 5, got ${report.maxConsumerLagSec}`);
});

test('3. Switching source payload from 4 KB to 96 KB scales wire bandwidth and 30-day storage growth by 24x', () => {
  const arch4k = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  settlePhysics(arch4k, 4.0);
  const rep4k = evaluateDataVolumeAndLag(arch4k);

  const arch96k = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  setNodeSkuOrConfig(arch96k, 'iot', { skuId: 'payload-96kb' });
  settlePhysics(arch96k, 4.0);
  const rep96k = evaluateDataVolumeAndLag(arch96k);

  const bwRatio = rep96k.totalIngestMbPerSec / rep4k.totalIngestMbPerSec;
  const storageRatio = rep96k.totalStorageTbPerMonth / rep4k.totalStorageTbPerMonth;

  assert.ok(
    Math.abs(bwRatio - 24.0) < 0.1,
    `Expected 24x ingest bandwidth ratio (96KB vs 4KB), got ${bwRatio}`
  );
  assert.ok(
    Math.abs(storageRatio - 24.0) < 0.1,
    `Expected 24x monthly TB storage growth ratio, got ${storageRatio}`
  );

  // At 96 KB (450 MB/s), 3x n2-standard-8 Dataflow byte ceiling is exceeded -> pipeline lags!
  assert.ok(rep96k.laggingPipelinesCount >= 1);
  assert.ok(rep96k.maxConsumerLagSec > 5);
});

test('4. GCS & BigQuery lifecycle tiering cuts monthly storage spend accurately across all 5 policies', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  setNodeSkuOrConfig(arch, 'iot', { skuId: 'payload-96kb' });
  settlePhysics(arch, 4.0);

  const gcs = arch.nodes.find((n) => n.id === 'gcs');
  const bq = arch.nodes.find((n) => n.id === 'bq');

  // 1. Default hot-standard ($20/TB/mo)
  const hotReport = evaluateDataVolumeAndLag(arch);
  const gcsTb = gcs.dataMetrics.tbPerMonth;
  const gcsHotUsd = gcs.dataMetrics.storageMonthlyUsd;
  assert.equal(gcs.dataMetrics.lifecycleTier, 'hot-standard');
  assert.ok(Math.abs(gcsHotUsd - gcsTb * 20.0) < 0.05);

  // 2. Nearline 30d ($10/TB/mo -> 50% savings)
  setNodeSkuOrConfig(arch, 'gcs', { config: { lifecycleTier: 'warm-nearline' } });
  evaluateDataVolumeAndLag(arch);
  assert.equal(gcs.dataMetrics.lifecycleTier, 'warm-nearline');
  assert.ok(Math.abs(gcs.dataMetrics.storageMonthlyUsd - gcsHotUsd * 0.5) < 0.05);

  // 3. Autoclass ($7.50/TB/mo -> 62.5% savings)
  setNodeSkuOrConfig(arch, 'gcs', { config: { lifecycleTier: 'autoclass-tiered' } });
  evaluateDataVolumeAndLag(arch);
  assert.equal(gcs.dataMetrics.lifecycleTier, 'autoclass-tiered');
  assert.ok(Math.abs(gcs.dataMetrics.storageMonthlyUsd - gcsHotUsd * 0.375) < 0.05);

  // 4. Coldline 90d ($4/TB/mo -> 80% savings)
  setNodeSkuOrConfig(arch, 'gcs', { config: { lifecycleTier: 'coldline-90d' } });
  evaluateDataVolumeAndLag(arch);
  assert.equal(gcs.dataMetrics.lifecycleTier, 'coldline-90d');
  assert.ok(Math.abs(gcs.dataMetrics.storageMonthlyUsd - gcsHotUsd * 0.2) < 0.05);

  // 5. Archive 365d ($1.20/TB/mo -> 94% savings) + BigQuery longterm storageClass (-50%)
  setNodeSkuOrConfig(arch, 'gcs', { config: { lifecycleTier: 'archive-365d' } });
  const bqHotUsd = bq.dataMetrics.storageMonthlyUsd;
  setNodeSkuOrConfig(arch, 'bq', { config: { storageClass: 'longterm' } });
  const coldReport = evaluateDataVolumeAndLag(arch);

  assert.equal(gcs.dataMetrics.lifecycleTier, 'archive-365d');
  assert.ok(Math.abs(gcs.dataMetrics.storageMonthlyUsd - gcsHotUsd * 0.06) < 0.05);
  assert.ok(Math.abs(bq.dataMetrics.storageMonthlyUsd - bqHotUsd * 0.5) < 0.05);
  assert.equal(gcs.dataMetrics.tbPerMonth, gcsTb, 'Lifecycle tier changes $/TB without altering physical TB/mo');
  assert.ok(coldReport.totalStorageMonthlyUsd < hotReport.totalStorageMonthlyUsd);
});

test('5. BigQuery slot saturation detects overload on bq-ondemand and clears when Enterprise 200-slot units scale', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  const bq = arch.nodes.find((n) => n.id === 'bq');
  bq.minUnits = 2;
  settlePhysics(arch, 4.0);

  // Baseline: 2 units of bq-enterprise-200 => 400 slots provisioned, < 100% utilization
  const baseReport = evaluateDataVolumeAndLag(arch);
  assert.equal(bq.dataMetrics.bqSlotsProvisioned, 400);
  assert.ok(bq.dataMetrics.bqSlotsRequired > 100 && bq.dataMetrics.bqSlotsRequired < 300);
  assert.ok(bq.dataMetrics.bqSlotUtilizationPct < 100);
  assert.equal(bq.dataMetrics.bqSlotSaturated, false);
  assert.ok(bq.dataMetrics.bytesScannedGbPerHour > 0);
  assert.equal(baseReport.totalBqSlotsUsed, bq.dataMetrics.bqSlotsRequired);

  // Downgrade BigQuery to 1 unit of bq-ondemand (100 shared slots) -> saturates slots (> 100%)
  setNodeSkuOrConfig(arch, 'bq', { skuId: 'bq-ondemand' });
  bq.currentUnits = 1;
  bq.minUnits = 1;
  bq.maxUnits = 1;
  const satReport = evaluateDataVolumeAndLag(arch);

  assert.equal(bq.dataMetrics.bqSlotsProvisioned, 100);
  assert.ok(
    bq.dataMetrics.bqSlotUtilizationPct > 100,
    `Expected >100% BQ slot utilization on 100-slot pool, got ${bq.dataMetrics.bqSlotUtilizationPct}%`
  );
  assert.equal(bq.dataMetrics.bqSlotSaturated, true);
  assert.ok(satReport.bottleneckPipelineHint.includes('BigQuery') || satReport.laggingPipelinesCount > 0);

  // Upgrade to 4 units of bq-enterprise-200 (800 slots) -> relieves saturation
  setNodeSkuOrConfig(arch, 'bq', { skuId: 'bq-enterprise-200' });
  bq.currentUnits = 4;
  bq.maxUnits = 8;
  evaluateDataVolumeAndLag(arch);
  assert.equal(bq.dataMetrics.bqSlotsProvisioned, 800);
  assert.ok(bq.dataMetrics.bqSlotUtilizationPct < 50);
  assert.equal(bq.dataMetrics.bqSlotSaturated, false);
});

test('6. Undersized Dataflow worker cluster builds Consumer Backlog (MB) & triggers RPO Lag (> 5s)', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  const df = arch.nodes.find((n) => n.id === 'df');
  const ps = arch.nodes.find((n) => n.id === 'ps');

  // Undersize Dataflow to 1x e2-micro worker capped at maxUnits=1 under 4,800 msg/s (18.75 MB/s)
  setNodeSkuOrConfig(arch, 'df', { skuId: 'e2-micro' });
  df.minUnits = 1;
  df.maxUnits = 1;
  df.currentUnits = 1;
  df.desiredUnits = 1;

  settlePhysics(arch, 4.0);
  const lagReport = evaluateDataVolumeAndLag(arch);

  assert.equal(df.dataMetrics.isLagging, true, 'Undersized Dataflow must mark isLagging=true');
  assert.ok(
    df.dataMetrics.consumerLagSec > 5,
    `Expected consumerLagSec > 5s, got ${df.dataMetrics.consumerLagSec}`
  );
  assert.ok(df.dataMetrics.backlogMb > 100, `Expected substantial backlogMb, got ${df.dataMetrics.backlogMb}`);

  // Upstream Pub/Sub subscription also experiences unacked backlog & RPO lag from slow Dataflow drain
  assert.equal(ps.dataMetrics.isLagging, true);
  assert.ok(ps.dataMetrics.consumerLagSec > 5);
  assert.ok(lagReport.laggingPipelinesCount >= 2);
  assert.ok(lagReport.maxConsumerLagSec > 5);
  assert.match(lagReport.bottleneckPipelineHint, /Streaming lag/);

  // Right-size Dataflow back to 4x c3-standard-8 workers -> clears backlog and restores sub-5s RPO
  setNodeSkuOrConfig(arch, 'df', { skuId: 'c3-standard-8' });
  df.maxUnits = 16;
  df.currentUnits = 4;
  df.desiredUnits = 4;
  df.queueDepth = 0;

  settlePhysics(arch, 4.0);
  const healthyReport = evaluateDataVolumeAndLag(arch);
  assert.equal(df.dataMetrics.isLagging, false);
  assert.equal(ps.dataMetrics.isLagging, false);
  assert.equal(healthyReport.laggingPipelinesCount, 0);
  assert.ok(healthyReport.maxConsumerLagSec <= 5);
});

test('7. Cache hit-rate offload (Memorystore) slashes downstream Cloud SQL write bandwidth & OLTP 1.15x growth', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  settlePhysics(arch, 4.0);
  evaluateDataVolumeAndLag(arch);

  const redis = arch.nodes.find((n) => n.id === 'redis');
  const sql = arch.nodes.find((n) => n.id === 'sql');

  assert.ok(redis.dataMetrics.cacheOffloadMbPerSec > redis.dataMetrics.ingestMbPerSec * 0.8);
  assert.equal(sql.dataMetrics.compressionRatio, 1.15);
  const warmSqlIngestMb = sql.dataMetrics.ingestMbPerSec;
  const warmSqlTb = sql.dataMetrics.tbPerMonth;
  assert.ok(
    warmSqlIngestMb < redis.dataMetrics.ingestMbPerSec * 0.2,
    '85% cache hit rate should offload ~85% of bandwidth before Cloud SQL'
  );

  // Trigger cache flush stampede (hitRate drops to 4%) -> Cloud SQL bandwidth spikes > 5x
  triggerGcpCacheStampede(arch);
  stepGcpPhysics(arch, 0.05);
  evaluateDataVolumeAndLag(arch);

  assert.ok(
    sql.dataMetrics.ingestMbPerSec > warmSqlIngestMb * 4.5,
    `Expected SQL ingest MB/s surge on cache flush: ${warmSqlIngestMb} -> ${sql.dataMetrics.ingestMbPerSec}`
  );
  assert.ok(sql.dataMetrics.tbPerMonth > warmSqlTb * 4.5);
});

test('8. Multi-hop async queue backpressure propagates on Cloud Tasks (gcp-fintech-saga) & Dataproc (gcp-adtech-bigtable)', () => {
  const fintech = createArchitectureFromSpec(getGcpTemplateById('gcp-fintech-saga'));
  settlePhysics(fintech, 4.0);
  const finHealthy = evaluateDataVolumeAndLag(fintech);
  const tasks = fintech.nodes.find((n) => n.id === 'tasks');
  assert.equal(tasks.dataMetrics.isLagging, false);
  assert.equal(finHealthy.laggingPipelinesCount, 0);

  // Throttle downstream 3rd-party Stripe webhook quota from 2,500 RPS to 150 RPS while Cloud Tasks receives ~832 RPS
  const stripe = fintech.nodes.find((n) => n.id === 'stripe');
  setNodeSkuOrConfig(fintech, 'stripe', { skuId: 'ext-strict-150' });
  stripe.maxUnits = 1;
  stripe.currentUnits = 1;
  settlePhysics(fintech, 3.0);
  const finThrottled = evaluateDataVolumeAndLag(fintech);

  assert.equal(tasks.dataMetrics.isLagging, true, 'Cloud Tasks queue must report lag when downstream webhook quota is exceeded');
  assert.ok(finThrottled.maxConsumerLagSec > 5);

  // Check Dataproc Spark streaming in gcp-adtech-bigtable
  const adtech = createArchitectureFromSpec(getGcpTemplateById('gcp-adtech-bigtable'));
  settlePhysics(adtech, 4.0);
  const adHealthy = evaluateDataVolumeAndLag(adtech);
  const spark = adtech.nodes.find((n) => n.id === 'spark');
  assert.equal(spark.dataMetrics.isLagging, false);
  assert.equal(adHealthy.laggingPipelinesCount, 0);
});

test('9. formatBandwidthCompact & formatStorageTbCompact format all unit scales cleanly', () => {
  assert.equal(formatBandwidthCompact(0), '0 MB/s');
  assert.equal(formatBandwidthCompact(-5), '0 MB/s');
  assert.equal(formatBandwidthCompact(Number.NaN), '0 MB/s');
  assert.equal(formatBandwidthCompact(0.05), '51.2 KB/s');
  assert.equal(formatBandwidthCompact(14.2), '14.2 MB/s');
  assert.equal(formatBandwidthCompact(450), '450 MB/s');
  assert.equal(formatBandwidthCompact(1.4 * 1024), '1.4 GB/s');

  assert.equal(formatStorageTbCompact(0), '0 GB/mo');
  assert.equal(formatStorageTbCompact(Number.NaN), '0 GB/mo');
  assert.equal(formatStorageTbCompact(420 / 1024), '420 GB/mo');
  assert.equal(formatStorageTbCompact(0.045), '46.1 GB/mo');
  assert.equal(formatStorageTbCompact(18.4), '18.4 TB/mo');
  assert.equal(formatStorageTbCompact(245.6), '246 TB/mo');
  assert.equal(formatStorageTbCompact(1.5 * 1024), '1.5 PB/mo');
});

test('10. Zero-step fallback works on fresh architectures and data-volume-engine.js obeys build.mjs offline flat-scope constraints', () => {
  // Blank canvas returns zeroed telemetry cleanly
  const blank = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  const blankRep = evaluateDataVolumeAndLag(blank);
  assert.equal(blankRep.totalIngestMbPerSec, 0);
  assert.equal(blankRep.totalStorageTbPerMonth, 0);
  assert.equal(blankRep.laggingPipelinesCount, 0);

  // Fresh template WITHOUT calling stepGcpPhysics first still estimates steady-state data volume
  const freshIot = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  const freshRep = evaluateDataVolumeAndLag(freshIot);
  assert.ok(Math.abs(freshRep.totalIngestMbPerSec - 18.75) < 0.05);
  assert.ok(freshRep.totalStorageTbPerMonth > 9.0);

  // Verify build.mjs flat-scope concatenation & zero external URL constraints
  const srcDir = path.resolve(__dirname, '../src');
  const engineCode = fs.readFileSync(path.join(srcDir, 'data-volume-engine.js'), 'utf8');
  const urlMatches = engineCode.match(/https?:\/\/[^\s"'<>]+/g);
  assert.equal(urlMatches, null, `Expected zero external URLs in data-volume-engine.js, found: ${urlMatches}`);

  const baseModules = [
    'constants.js',
    'gcp-catalog.js',
    'diagram-state.js',
    'hydro-solver.js',
    'finops-roi.js',
    'data-volume-engine.js',
    'presets.js',
    'challenges.js',
    'sonification.js',
    'compose-io.js',
  ];
  const stripModuleSyntax = (code, filename) => {
    let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
    out = out.replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '');
    out = out.replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');
    return `// ===== ${filename} =====\n${out.trim()}\n`;
  };
  const combined = baseModules
    .map((f) => stripModuleSyntax(fs.readFileSync(path.join(srcDir, f), 'utf8'), f))
    .join('\n');
  assert.doesNotThrow(() => {
    // eslint-disable-next-line no-new-func
    new Function(`(() => {\n'use strict';\n${combined}\n})();`);
  }, 'Bundled flat-scope JS with data-volume-engine.js must compile with zero identifier collisions');
});
