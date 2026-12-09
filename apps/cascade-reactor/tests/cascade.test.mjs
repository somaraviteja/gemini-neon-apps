import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GCP_REGIONS,
  GCP_REGION_LIST,
  computeGcpLinkMetrics,
  TRAFFIC_WAVE_MODES,
  RESILIENCE_POLICIES,
} from '../src/constants.js';
import {
  GCP_CATEGORIES,
  GCP_SERVICES,
  GCP_SERVICE_MAP,
  getServiceSkuFamily,
  registerGcpService,
  resolveNodeSkuSpecs,
  searchGcpCatalog,
} from '../src/gcp-catalog.js';
import {
  createArchitectureFromSpec,
  syncNodesWithRegionContainers,
  addArchitectureNode,
  removeArchitectureNode,
  duplicateArchitectureNode,
  setNodeSkuOrConfig,
  swapArchitectureNodeService,
  connectArchitectureNodes,
  spliceServiceOntoEdge,
  addRegionContainer,
  getNodePortPosition,
  autoLayoutArchitecture,
  encodeArchitectureHash,
  decodeArchitectureHash,
  UndoHistoryManager,
} from '../src/diagram-state.js';
import {
  stepGcpPhysics,
  triggerGcpCacheStampede,
  computeGcpHysteresisManifold,
} from '../src/hydro-solver.js';
import {
  evaluateGcpFinOps,
  autoFixGcpBottlenecks,
  formatMoneyCompact,
} from '../src/finops-roi.js';
import { GCP_TEMPLATES, getGcpTemplateById } from '../src/presets.js';
import { GCP_CHALLENGES } from '../src/challenges.js';
import {
  SAMPLE_DOCKER_COMPOSE,
  generateGcpTerraformHcl,
  parseDockerComposeToGcp,
  generateTypeScriptResilienceCode,
  generateGcpArchitectureMarkdown,
  generateGcpDiagramSvg,
  exportArchitectureJson,
  importArchitectureJson,
} from '../src/compose-io.js';
import { evaluateDataVolumeAndLag } from '../src/data-volume-engine.js';
import { autoHardenSecurityPosture, evaluateSecurityPosture } from '../src/security-posture.js';
import { evaluateGenAiTokenEconomics } from '../src/genai-token-engine.js';
import {
  analyzeRasterDiagramImageData,
  generateSampleLucidPdfBytes,
  generateSampleLucidRasterImageData,
  parseLucidPdfBytes,
} from '../src/lucid-vision-importer.js';

function settlePhysics(arch, seconds = 6.0, dt = 0.05) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepGcpPhysics(arch, dt);
  }
  return arch.telemetry;
}

test('1. GCP Catalog registers >= 38 Google Cloud services across 8 categories & supports search', () => {
  assert.equal(GCP_CATEGORIES.length, 8);
  assert.ok(GCP_SERVICES.length >= 38, `Expected >= 38 GCP services, got ${GCP_SERVICES.length}`);
  assert.ok(GCP_SERVICE_MAP['cloud-run']);
  assert.ok(GCP_SERVICE_MAP['gke-autopilot']);
  assert.ok(GCP_SERVICE_MAP['cloud-armor']);
  assert.ok(GCP_SERVICE_MAP['cloud-spanner']);
  assert.ok(GCP_SERVICE_MAP['vertex-ai']);

  const spannerMatches = searchGcpCatalog('spanner', 'all');
  assert.ok(spannerMatches.some((s) => s.id === 'cloud-spanner'));

  const securityOnly = searchGcpCatalog('', 'security');
  assert.ok(securityOnly.length >= 3);
  assert.ok(securityOnly.every((s) => s.category === 'security'));
});

test('2. registerGcpService dynamically extends catalog for future GCP products', () => {
  const beforeCount = GCP_SERVICES.length;
  const custom = registerGcpService({
    id: 'cloud-composer-airflow-test',
    name: 'Cloud Composer (Airflow)',
    shortName: 'Composer',
    category: 'analytics',
    behavior: 'ANALYTICS_SINK',
    monthlyBaseUsd: 290,
    monthlyPerUnitUsd: 95,
    terraformResource: 'google_composer_environment',
  });

  assert.equal(GCP_SERVICES.length, beforeCount + 1);
  assert.equal(GCP_SERVICE_MAP['cloud-composer-airflow-test'].shortName, 'Composer');
  assert.equal(custom.terraformResource, 'google_composer_environment');

  // Clean up test registration so catalog stays pristine for downstream assertions
  GCP_SERVICES.pop();
  delete GCP_SERVICE_MAP['cloud-composer-airflow-test'];
});

test('3. computeGcpLinkMetrics models Andromeda intra-region vs intercontinental fiber RTT & egress', () => {
  assert.ok(GCP_REGION_LIST.length >= 15);
  assert.ok(Object.keys(TRAFFIC_WAVE_MODES).length >= 3);
  assert.ok(Object.keys(RESILIENCE_POLICIES).length >= 4);

  const intra = computeGcpLinkMetrics('us-central1', 'us-central1');
  assert.equal(intra.isCrossRegion, false);
  assert.ok(intra.rttMs < 1.5);
  assert.equal(intra.egressPerGbUsd, 0);

  const usCross = computeGcpLinkMetrics('us-central1', 'us-east4');
  assert.equal(usCross.isCrossRegion, true);
  assert.ok(usCross.rttMs > 10 && usCross.rttMs < 45);
  assert.equal(usCross.egressPerGbUsd, 0.02);

  const transocean = computeGcpLinkMetrics('us-central1', 'asia-southeast1');
  assert.equal(transocean.isCrossRegion, true);
  assert.ok(transocean.rttMs > 150, `Expected >150ms US-to-Singapore RTT, got ${transocean.rttMs}`);
  assert.ok(transocean.egressPerGbUsd >= 0.08);
});

test('4. Blank canvas starts at 0 RPS and adding + wiring GCP nodes starts real-time traffic pumping', () => {
  const blank = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  settlePhysics(blank, 1.0);
  assert.equal(blank.nodes.length, 0);
  assert.equal(blank.telemetry.cleanDemandRps, 0);

  const users = addArchitectureNode(blank, { serviceId: 'end-users-web', x: 120, y: 300, pumpRps: 2000 });
  const xlb = addArchitectureNode(blank, { serviceId: 'cloud-load-balancing', x: 290, y: 300 });
  const run = addArchitectureNode(blank, { serviceId: 'cloud-run', x: 500, y: 300, minUnits: 3, units: 5 });
  const spanner = addArchitectureNode(blank, { serviceId: 'cloud-spanner', x: 760, y: 300, units: 3 });

  connectArchitectureNodes(blank, users.id, xlb.id);
  connectArchitectureNodes(blank, xlb.id, run.id);
  connectArchitectureNodes(blank, run.id, spanner.id);

  const tel = settlePhysics(blank, 4.0);
  assert.ok(tel.cleanDemandRps >= 1950);
  assert.ok(tel.goodputRps >= 1900);
  assert.ok(tel.goodputPct >= 97);
  assert.ok(blank.edges.every((e) => e.flowRps > 1800));
});

test('5. Region containers automatically assign node GCP region and propagate regional failure state', () => {
  const arch = createArchitectureFromSpec({ regions: [], nodes: [], edges: [] });
  const euBox = addRegionContainer(arch, 'europe-west1', 300, 150);
  const gke = addArchitectureNode(arch, { serviceId: 'gke-autopilot', x: 420, y: 260, region: 'us-central1' });
  const xlb = addArchitectureNode(arch, { serviceId: 'cloud-load-balancing', x: 420, y: 200 });

  assert.equal(gke.region, 'europe-west1', 'Regional service dropped inside EU box adopts europe-west1');
  assert.equal(xlb.region, 'global', 'Global Anycast service keeps global scope');

  euBox.failed = true;
  syncNodesWithRegionContainers(arch);
  assert.equal(gke.regionFailed, true);
  assert.equal(xlb.regionFailed, false);
});

test('6. swapArchitectureNodeService hot-swaps GCP icon & physics in place while preserving wires', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const sqlNode = arch.nodes.find((n) => n.id === 'sql');
  const origX = sqlNode.x;
  const origY = sqlNode.y;
  const inboundEdgesBefore = arch.edges.filter((e) => e.to === 'sql').length;

  const swapped = swapArchitectureNodeService(arch, 'sql', 'cloud-spanner');
  assert.ok(swapped);
  assert.equal(swapped.serviceId, 'cloud-spanner');
  assert.equal(swapped.x, origX);
  assert.equal(swapped.y, origY);
  assert.equal(arch.edges.filter((e) => e.to === 'sql').length, inboundEdgesBefore);
});

test('7. spliceServiceOntoEdge inserts a GCP service inline onto an existing live wire', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-ddos-edge'));
  const attackEdge = arch.edges.find((e) => e.from === 'botnet' && e.to === 'xlb');
  assert.ok(attackEdge);

  const armor = spliceServiceOntoEdge(arch, attackEdge.id, 'cloud-armor', 210, 380);
  assert.ok(armor);
  assert.equal(armor.serviceId, 'cloud-armor');
  assert.ok(arch.edges.some((e) => e.from === 'botnet' && e.to === armor.id));
  assert.ok(arch.edges.some((e) => e.from === armor.id && e.to === 'xlb'));
  assert.ok(!arch.edges.some((e) => e.from === 'botnet' && e.to === 'xlb'));
});

test('8. duplicateArchitectureNode, removeArchitectureNode, port routing & autoLayoutArchitecture work cleanly', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const count0 = arch.nodes.length;
  const copy = duplicateArchitectureNode(arch, 'run');
  assert.equal(arch.nodes.length, count0 + 1);
  assert.equal(copy.serviceId, 'cloud-run');

  const port = getNodePortPosition(arch.nodes[0], 'auto', arch.nodes[1]);
  assert.equal(port.side, 'right');

  connectArchitectureNodes(arch, 'xlb', copy.id);
  autoLayoutArchitecture(arch);
  const usersNode = arch.nodes.find((n) => n.id === 'users');
  const sqlNode = arch.nodes.find((n) => n.id === 'sql');
  assert.ok(usersNode.x < sqlNode.x, 'Topological auto-layout places End Users left of Cloud SQL');

  removeArchitectureNode(arch, copy.id);
  assert.equal(arch.nodes.length, count0);
  assert.ok(!arch.edges.some((e) => e.to === copy.id || e.from === copy.id));
});

test('9. UndoHistoryManager restores previous and future Lucidchart edits accurately', () => {
  const history = new UndoHistoryManager(20);
  let arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  assert.equal(arch.nodes.length, 5);

  history.record(arch);
  addArchitectureNode(arch, { serviceId: 'pubsub', x: 600, y: 450 });
  assert.equal(arch.nodes.length, 6);

  arch = history.undo(arch);
  assert.equal(arch.nodes.length, 5);

  arch = history.redo(arch);
  assert.equal(arch.nodes.length, 6);
});

test('10. encodeArchitectureHash / decodeArchitectureHash & JSON export/import roundtrip losslessly', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  arch.nodes[3].policies.add('CODEL_SHED');

  const hash = encodeArchitectureHash(arch);
  assert.ok(hash.length > 40);
  const decoded = decodeArchitectureHash(`#arch=${hash}`);
  assert.equal(decoded.nodes.length, arch.nodes.length);
  assert.equal(decoded.edges.length, arch.edges.length);
  assert.equal(decoded.regions.length, 2);
  assert.ok(decoded.nodes[3].policies.has('CODEL_SHED'));

  const json = exportArchitectureJson(arch);
  const reimported = importArchitectureJson(json);
  assert.equal(reimported.name, arch.name);
  assert.equal(reimported.nodes.length, arch.nodes.length);
});

test('11. Cloud Run serverless cold-start spike triggers when minUnits=0 and vanishes when minUnits>=2', () => {
  const coldArch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const coldRun = coldArch.nodes.find((n) => n.id === 'run');
  coldRun.minUnits = 0;
  coldRun.currentUnits = 1;
  coldArch.loadMultiplier = 2.0;
  stepGcpPhysics(coldArch, 0.25);

  const warmArch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const warmRun = warmArch.nodes.find((n) => n.id === 'run');
  warmRun.minUnits = 4;
  warmRun.currentUnits = 4;
  warmArch.loadMultiplier = 2.0;
  stepGcpPhysics(warmArch, 0.25);

  assert.ok(coldRun.coldStartActiveMs > 40, `Expected cold-start penalty >40ms, got ${coldRun.coldStartActiveMs}`);
  assert.equal(warmRun.coldStartActiveMs, 0);
  assert.ok(coldArch.telemetry.endToEndP99Ms > warmArch.telemetry.endToEndP99Ms + 35);
});

test('12. Cross-region database hop adds real Andromeda RTT to P99 and accrues GCP inter-region egress', () => {
  const sameReg = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  settlePhysics(sameReg, 3.0);
  const finSame = evaluateGcpFinOps(sameReg);

  const crossReg = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  crossReg.regions = []; // detach container override so SQL stays in asia-southeast1
  const sql = crossReg.nodes.find((n) => n.id === 'sql');
  sql.region = 'asia-southeast1';
  settlePhysics(crossReg, 3.0);
  const finCross = evaluateGcpFinOps(crossReg);

  assert.ok(crossReg.telemetry.crossRegionHopCount >= 1);
  assert.ok(
    crossReg.telemetry.endToEndP99Ms > sameReg.telemetry.endToEndP99Ms + 140,
    `Expected transpacific P99 jump >140ms (${sameReg.telemetry.endToEndP99Ms} -> ${crossReg.telemetry.endToEndP99Ms})`
  );
  assert.ok(finCross.crossRegionEgressUsd > finSame.crossRegionEgressUsd);
});

test('13. Challenge 1: Unshielded 5,500 RPS DDoS crushes GKE until Cloud Armor is spliced at edge', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-ddos-edge'));
  const before = settlePhysics(arch, 5.0);
  assert.ok(before.ddosDemandRps >= 5000);
  assert.ok(before.goodputPct < 65, `Expected unshielded DDoS to degrade goodput <65%, got ${before.goodputPct}`);

  const c1 = GCP_CHALLENGES.find((c) => c.id === 'gcp-c1-ddos-armor');
  assert.equal(c1.evaluate(arch).passed, false);

  autoFixGcpBottlenecks(arch);
  const after = settlePhysics(arch, 6.0);
  assert.ok(after.blockedDdosRps >= after.ddosDemandRps * 0.96);
  assert.ok(after.goodputPct >= 96, `Expected Cloud Armor to restore goodput >=96%, got ${after.goodputPct}`);
  assert.equal(c1.evaluate(arch).passed, true);
});

test('14. Challenge 2: Metastable Cloud SQL Retry-Storm Trap exhibits hysteresis & heals via Cloud Spanner hot-swap', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-sql-retry-trap'));
  const manifoldBefore = computeGcpHysteresisManifold(arch);
  assert.ok(
    manifoldBefore.maxHysteresisGapPct > 12,
    `Expected bistable retry hysteresis gap >12%, got ${manifoldBefore.maxHysteresisGapPct}`
  );

  // Trigger surge -> return to 1.0x meltdown trap
  arch.loadMultiplier = 2.8;
  settlePhysics(arch, 4.5);
  arch.loadMultiplier = 1.0;
  const trapped = settlePhysics(arch, 4.0);
  assert.ok(trapped.goodputPct < 80, `Expected metastable retry trap <80% goodput, got ${trapped.goodputPct}`);

  const c2 = GCP_CHALLENGES.find((c) => c.id === 'gcp-c2-sql-to-spanner');
  assert.equal(c2.evaluate(arch).passed, false);

  // Hot-swap Cloud SQL -> Cloud Spanner & apply resilience auto-fix
  swapArchitectureNodeService(arch, 'sql', 'cloud-spanner');
  autoFixGcpBottlenecks(arch);
  const healed = settlePhysics(arch, 6.0);
  assert.ok(healed.goodputPct >= 97, `Expected Spanner swap to heal goodput >=97%, got ${healed.goodputPct}`);
  assert.equal(c2.evaluate(arch).passed, true);
});

test('15. Challenge 3: Multi-region Active-Active survives complete us-central1 outage via Global LB failover', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  settlePhysics(arch, 3.0);

  const c3 = GCP_CHALLENGES.find((c) => c.id === 'gcp-c3-region-failover');
  assert.equal(c3.evaluate(arch).passed, false, 'Challenge 3 requires us-central1 outage to be active');

  // Fail us-central1 region box
  const iowaBox = arch.regions.find((r) => r.regionCode === 'us-central1');
  iowaBox.failed = true;
  syncNodesWithRegionContainers(arch);

  const euGke = arch.nodes.find((n) => n.id === 'gke_eu');
  euGke.currentUnits = 8;
  euGke.maxUnits = 16;

  const afterFailover = settlePhysics(arch, 6.0);
  const usEdge = arch.edges.find((e) => e.to === 'gke_us');
  const euEdge = arch.edges.find((e) => e.to === 'gke_eu');
  assert.equal(usEdge.flowRps, 0, 'Global External LB stops routing traffic to failed us-central1 GKE');
  assert.ok(euEdge.flowRps > 1000, '100% of post-CDN traffic fails over to europe-west1 GKE');
  assert.ok(afterFailover.goodputPct >= 95);
  assert.equal(c3.evaluate(arch).passed, true);
});

test('16. Challenge 4 & Challenge 5 evaluate and pass when target GCP architecture criteria are met', () => {
  // Challenge 4: 2.2x flash sale without Cloud Run cold-starts under $3.5k/mo via Cloud CDN offload
  const arch4 = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  arch4.loadMultiplier = 2.25;
  spliceServiceOntoEdge(arch4, 'e1', 'cloud-cdn', 200, 330);
  autoFixGcpBottlenecks(arch4);
  settlePhysics(arch4, 6.0);
  const fin4 = evaluateGcpFinOps(arch4);
  const c4 = GCP_CHALLENGES.find((c) => c.id === 'gcp-c4-serverless-burst');
  assert.equal(c4.evaluate(arch4, fin4).passed, true);

  // Challenge 5: Build >= 5-node GCP architecture from blank canvas pumping >= 1,800 RPS
  const arch5 = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  const u = addArchitectureNode(arch5, { serviceId: 'end-users-web', x: 100, y: 300, pumpRps: 2200 });
  const lb = addArchitectureNode(arch5, { serviceId: 'cloud-load-balancing', x: 260, y: 300 });
  const gke = addArchitectureNode(arch5, { serviceId: 'gke-autopilot', x: 450, y: 300, units: 5 });
  const cache = addArchitectureNode(arch5, { serviceId: 'memorystore-redis', x: 650, y: 300, hitRate: 0.85 });
  const db = addArchitectureNode(arch5, { serviceId: 'cloud-spanner', x: 860, y: 300, units: 3 });
  connectArchitectureNodes(arch5, u.id, lb.id);
  connectArchitectureNodes(arch5, lb.id, gke.id);
  connectArchitectureNodes(arch5, gke.id, cache.id);
  connectArchitectureNodes(arch5, cache.id, db.id);
  settlePhysics(arch5, 5.0);
  const c5 = GCP_CHALLENGES.find((c) => c.id === 'gcp-c5-build-from-scratch');
  assert.equal(c5.evaluate(arch5).passed, true);
});

test('17. triggerGcpCacheStampede flushes Memorystore hit rate & Vertex AI template tracks KV-cache VRAM', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-vertex-rag'));
  settlePhysics(arch, 2.5);
  const vertex = arch.nodes.find((n) => n.id === 'vertex');
  const cache = arch.nodes.find((n) => n.id === 'cache');
  assert.ok(vertex.kvCachePct > 20 && vertex.kvCachePct <= 100);
  const normalVertexInflow = vertex.cleanInflowRps;

  triggerGcpCacheStampede(arch);
  stepGcpPhysics(arch, 0.2);
  assert.ok(cache.hitRate < 0.15, 'Cache stampede drops hit rate sharply');
  assert.ok(vertex.cleanInflowRps > normalVertexInflow * 1.4, 'Downstream Vertex AI sees cache-miss surge');
});

test('18. generateGcpTerraformHcl compiles canvas into idiomatic hashicorp/google Terraform HCL', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  addArchitectureNode(arch, { serviceId: 'cloud-armor', x: 200, y: 330 });
  settlePhysics(arch, 1.5);
  const finops = evaluateGcpFinOps(arch);
  const hcl = generateGcpTerraformHcl(arch, finops);

  assert.ok(hcl.includes('source  = "hashicorp/google"'));
  assert.ok(hcl.includes('resource "google_cloud_run_v2_service"'));
  assert.ok(hcl.includes('resource "google_redis_instance"'));
  assert.ok(hcl.includes('resource "google_sql_database_instance"'));
  assert.ok(hcl.includes('resource "google_compute_security_policy"'));
});

test('19. parseDockerComposeToGcp maps docker-compose.yml containers to native Google Cloud icons', () => {
  const imported = parseDockerComposeToGcp(SAMPLE_DOCKER_COMPOSE);
  assert.ok(imported.nodes.length >= 7);
  assert.ok(imported.nodes.some((n) => n.serviceId === 'end-users-web'));
  assert.ok(imported.nodes.some((n) => n.serviceId === 'cloud-load-balancing'));
  assert.ok(imported.nodes.some((n) => n.serviceId === 'memorystore-redis'));
  assert.ok(imported.nodes.some((n) => n.serviceId === 'cloud-sql'));
  assert.ok(imported.nodes.some((n) => n.serviceId === 'pubsub'));
  assert.ok(imported.nodes.some((n) => n.serviceId === 'gke-tpu-vllm'));

  const tel = settlePhysics(imported, 3.0);
  assert.ok(tel.cleanDemandRps > 1000);
  assert.ok(tel.goodputRps > 900);
});

test('20. FinOps formatting, TypeScript middleware, Markdown report & 1600x1000 SVG diagram export cleanly', () => {
  assert.equal(formatMoneyCompact(0), '$0');
  assert.equal(formatMoneyCompact(2450), '$2.5k');
  assert.equal(formatMoneyCompact(1_500_000), '$1.50M');

  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  settlePhysics(arch, 2.0);
  const finops = evaluateGcpFinOps(arch);
  const manifold = computeGcpHysteresisManifold(arch);

  const tsCode = generateTypeScriptResilienceCode(arch);
  assert.ok(tsCode.includes('export class SingleflightGroup'));
  assert.ok(tsCode.includes('export class LifoCoDelShedder'));
  assert.ok(tsCode.includes('export async function withDecorrelatedJitterRetry'));

  const md = generateGcpArchitectureMarkdown(arch, finops, manifold);
  assert.ok(md.includes('# Google Cloud Architecture & Live Traffic Physics Report'));
  assert.ok(md.includes('Cloud Spanner Global'));

  const svg = generateGcpDiagramSvg(arch, finops);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('width="1600" height="1000"'));
  assert.ok(svg.includes('us-central1'));
  assert.ok(svg.includes('europe-west1'));
  assert.ok(svg.endsWith('</svg>'));
});

test('21. All 10 Google Cloud Reference Templates + Blank Canvas (11 total) initialize cleanly & pump live traffic', () => {
  assert.equal(GCP_TEMPLATES.length, 11);
  const liveTemplates = GCP_TEMPLATES.filter((t) => t.id !== 'blank-canvas');
  assert.equal(liveTemplates.length, 10);

  for (const tpl of GCP_TEMPLATES) {
    const arch = createArchitectureFromSpec(tpl);
    const tel = settlePhysics(arch, 2.0);
    assert.ok(Number.isFinite(tel.goodputPct), `Template ${tpl.id} produced non-finite goodputPct`);
    assert.ok(Number.isFinite(tel.endToEndP99Ms), `Template ${tpl.id} produced non-finite P99`);
    if (tpl.id !== 'blank-canvas') {
      assert.ok(tel.cleanDemandRps >= 500, `Template ${tpl.id} should pump live traffic, got ${tel.cleanDemandRps}`);
      if (!tpl.preTrapMeltdown && tpl.id !== 'gcp-ddos-edge') {
        assert.ok(
          tel.goodputPct >= 92,
          `Reference template ${tpl.id} should run healthy >=92% goodput out of the box, got ${tel.goodputPct.toFixed(1)}%`
        );
      }
    }
    const fin = evaluateGcpFinOps(arch);
    assert.ok(Number.isFinite(fin.totalMonthlyGcpUsd), `Template ${tpl.id} produced non-finite GCP cost`);
    assert.ok(Array.isArray(fin.lineItems));
    const hcl = generateGcpTerraformHcl(arch, fin);
    assert.ok(hcl.includes('hashicorp/google'));
  }
});

test('22. Compute Engine machine type selection (e2-micro vs c3-highcpu-16) & CUD discounts update real-time throughput, P99 & Terraform', () => {
  const vmFamily = getServiceSkuFamily('compute-engine');
  assert.ok(vmFamily.skus.some((s) => s.id === 'e2-micro'));
  assert.ok(vmFamily.skus.some((s) => s.id === 'c3-highcpu-16'));

  const arch = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  const users = addArchitectureNode(arch, { serviceId: 'end-users-web', x: 120, y: 300, pumpRps: 2600 });
  const mig = addArchitectureNode(arch, {
    serviceId: 'compute-engine',
    x: 420,
    y: 300,
    minUnits: 2,
    maxUnits: 2,
    units: 2,
    skuId: 'e2-micro',
  });
  connectArchitectureNodes(arch, users.id, mig.id);

  const microTel = settlePhysics(arch, 4.0);
  assert.ok(microTel.goodputPct < 45, `2x e2-micro should saturate under 2600 RPS, got ${microTel.goodputPct}`);

  // Upgrade Compute Engine machine type in-place to c3-highcpu-16!
  const upgradedSpecs = setNodeSkuOrConfig(arch, mig.id, { skuId: 'c3-highcpu-16' });
  assert.ok(upgradedSpecs.capacityPerUnitRps >= 4000);
  mig.retryBacklogRps = 0;
  mig.queueDepth = 0;

  const c3Tel = settlePhysics(arch, 4.0);
  assert.ok(c3Tel.goodputPct >= 98, `2x c3-highcpu-16 should handle 2600 RPS at >=98% goodput, got ${c3Tel.goodputPct}`);
  assert.ok(c3Tel.endToEndP99Ms < 30);

  const finOnDemand = evaluateGcpFinOps(arch);
  setNodeSkuOrConfig(arch, mig.id, { config: { provisioning: 'cud-3yr' } });
  const finCud3Yr = evaluateGcpFinOps(arch);
  assert.ok(finCud3Yr.computeMonthlyUsd < finOnDemand.computeMonthlyUsd * 0.6);

  const hcl = generateGcpTerraformHcl(arch, finCud3Yr);
  assert.ok(hcl.includes('machine_type = "c3-highcpu-16"'));
});

test('23. Cloud SQL tier, Regional HA, Read Replicas & PgBouncer dynamically lift connection wall & emit itemized bill', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('blank-canvas'));
  const users = addArchitectureNode(arch, { serviceId: 'end-users-web', x: 120, y: 300, pumpRps: 1800 });
  const sql = addArchitectureNode(arch, {
    serviceId: 'cloud-sql',
    x: 420,
    y: 300,
    minUnits: 1,
    maxUnits: 1,
    units: 1,
    skuId: 'db-f1-micro',
  });
  connectArchitectureNodes(arch, users.id, sql.id);

  const overloaded = settlePhysics(arch, 4.0);
  assert.ok(overloaded.goodputPct < 40);

  // Upgrade Cloud SQL to db-custom-8-32768 + Regional HA + 2 Read Replicas + Managed PgBouncer
  const sqlSpecs = setNodeSkuOrConfig(arch, sql.id, {
    skuId: 'db-custom-8-32768',
    config: { haMode: 'REGIONAL', readReplicas: '2', connectionPooler: true },
  });
  assert.ok(sqlSpecs.maxConnectionsPerUnit >= 2500);
  assert.ok(sqlSpecs.capacityPerUnitRps >= 4000);
  sql.retryBacklogRps = 0;
  sql.queueDepth = 0;

  const healthy = settlePhysics(arch, 4.0);
  assert.ok(healthy.goodputPct >= 98);

  const fin = evaluateGcpFinOps(arch);
  assert.ok(fin.lineItems.length >= 1);
  assert.ok(fin.lineItems[0].skuSummary.includes('HA'));

  const hcl = generateGcpTerraformHcl(arch, fin);
  assert.ok(hcl.includes('tier              = "db-custom-8-32768"'));
  assert.ok(hcl.includes('availability_type = "REGIONAL"'));
});

test('24. Vertex AI model & context window (4K vs 128K) and Spanner Regional vs Multi-Region dynamically adjust latency & scope', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-vertex-rag'));
  const vertex = arch.nodes.find((n) => n.id === 'vertex');
  const fastSpecs = setNodeSkuOrConfig(arch, vertex.id, {
    skuId: 'gemini-flash-lite',
    config: { contextWindow: '4k', continuousBatching: true },
  });
  const longProSpecs = setNodeSkuOrConfig(arch, vertex.id, {
    skuId: 'gemini-pro',
    config: { contextWindow: '128k', continuousBatching: false },
  });
  assert.ok(fastSpecs.capacityPerUnitRps > longProSpecs.capacityPerUnitRps * 8);
  assert.ok(longProSpecs.baseLatencyMs > fastSpecs.baseLatencyMs * 6);

  // Spanner regional vs multi-region scope
  const spArch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  const spanner = spArch.nodes.find((n) => n.id === 'spanner');
  assert.equal(spanner.region, 'global');
  setNodeSkuOrConfig(spArch, spanner.id, { config: { spannerTopology: 'regional' } });
  assert.equal(spanner.region, 'us-central1');
});

test('25. Catalog SKU fields (lifecycleTier, agentProfile, cmekEnabled, vpcScPerimeter) drive Data, Security & GenAI multi-lens engines', () => {
  const bqFamily = getServiceSkuFamily('bigquery');
  const aiFamily = getServiceSkuFamily('vertex-ai');
  const sqlFamily = getServiceSkuFamily('cloud-sql');
  assert.ok(bqFamily.fields.some((f) => f.key === 'lifecycleTier'));
  assert.ok(aiFamily.fields.some((f) => f.key === 'agentProfile'));
  assert.ok(sqlFamily.fields.some((f) => f.key === 'cmekEnabled') && sqlFamily.fields.some((f) => f.key === 'vpcScPerimeter'));

  const ragArch = createArchitectureFromSpec(getGcpTemplateById('gcp-vertex-rag'));
  settlePhysics(ragArch, 3.0);

  const dv0 = evaluateDataVolumeAndLag(ragArch);
  const ai0 = evaluateGenAiTokenEconomics(ragArch);
  assert.ok(dv0.totalIngestMbPerSec > 0);
  assert.equal(ai0.hasAiNodes, true);

  setNodeSkuOrConfig(ragArch, 'bq', { config: { lifecycleTier: 'archive-365d' } });
  setNodeSkuOrConfig(ragArch, 'vertex', { config: { agentProfile: 'deep-research' } });
  const dv1 = evaluateDataVolumeAndLag(ragArch);
  const ai1 = evaluateGenAiTokenEconomics(ragArch);
  assert.ok(dv1.totalStorageMonthlyUsd < dv0.totalStorageMonthlyUsd);
  assert.ok(ai1.totalTokensPerSec > ai0.totalTokensPerSec * 2);

  const secBefore = evaluateSecurityPosture(ragArch, 'GENERAL');
  autoHardenSecurityPosture(ragArch);
  const secAfter = evaluateSecurityPosture(ragArch, 'GENERAL');
  assert.ok(secAfter.securityScore > secBefore.securityScore);
  assert.ok(secAfter.securityScore >= 90, `Expected Grade A >=90 after hardening, got ${secAfter.securityScore}`);
});

test('26. End-to-end Lucidchart PNG screenshot & Vector PDF imports reconstruct live multi-lens GCP architectures', async () => {
  const samplePng = generateSampleLucidRasterImageData('web-ha');
  const pngReport = analyzeRasterDiagramImageData(samplePng);
  const pngArch = createArchitectureFromSpec(pngReport.spec);
  const pngTel = settlePhysics(pngArch, 3.0);
  assert.ok(pngArch.nodes.length >= 6);
  assert.ok(pngTel.cleanDemandRps > 1000);
  assert.ok(evaluateGcpFinOps(pngArch).totalMonthlyGcpUsd > 0);
  assert.ok(evaluateDataVolumeAndLag(pngArch).totalIngestMbPerSec > 0);

  const pdfBytes = generateSampleLucidPdfBytes();
  const pdfReport = await parseLucidPdfBytes(pdfBytes);
  const pdfArch = createArchitectureFromSpec(pdfReport.spec);
  const pdfTel = settlePhysics(pdfArch, 3.0);
  assert.ok(pdfArch.nodes.length >= 6);
  assert.ok(pdfTel.cleanDemandRps > 1000);
  assert.equal(evaluateSecurityPosture(pdfArch, 'GENERAL').grade.length, 1);
});


