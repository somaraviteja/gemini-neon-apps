/**
 * Cascade Reactor (GCP Edition) — hashicorp/google Terraform Generator,
 * docker-compose.yml -> GCP Mapper, TypeScript Middleware & Vector SVG Diagram Exporter
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';
import {
  createArchitectureFromSpec,
  getNodePortPosition,
  NODE_CARD_H,
  NODE_CARD_W,
  serializeArchitectureSpec,
} from './diagram-state.js';
import { formatMoneyCompact } from './finops-roi.js';

export const SAMPLE_DOCKER_COMPOSE = `version: "3.9"
services:
  global-lb:
    image: envoyproxy/envoy:v1.31
    depends_on:
      - storefront-api
      - gemini-rag-worker

  storefront-api:
    image: gcr.io/acme/storefront:latest
    deploy:
      replicas: 3
    depends_on:
      - redis-cache

  gemini-rag-worker:
    image: gcr.io/acme/ai-agent:latest
    deploy:
      replicas: 2
    depends_on:
      - pubsub-events
      - vllm-tpu

  redis-cache:
    image: redis:7.4-alpine
    depends_on:
      - postgres-db

  pubsub-events:
    image: kafka:latest

  vllm-tpu:
    image: vllm/vllm-openai:latest
    deploy:
      replicas: 3

  postgres-db:
    image: postgres:16
`;

function sanitizeTfId(str) {
  return (
    String(str || 'resource')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'gcp_node'
  );
}

/**
 * Compiles the live Google Cloud architecture canvas into idiomatic hashicorp/google Terraform HCL (main.tf).
 */
export function generateGcpTerraformHcl(arch, finops) {
  const usedRegions = Array.from(
    new Set(
      arch.nodes
        .map((n) => n.region)
        .filter((r) => r && r !== 'global' && r !== 'on-prem')
    )
  );
  const defaultRegion = usedRegions[0] || 'us-central1';

  const lines = [
    `# ============================================================================`,
    `# Cascade Reactor — Generated Google Cloud Terraform Blueprint (main.tf)`,
    `# Architecture : ${arch.name} (${arch.nodes.length} nodes, ${arch.edges.length} links)`,
    `# Live Goodput : ${arch.telemetry.goodputPct.toFixed(1)}% (${arch.telemetry.goodputRps.toLocaleString()} RPS) | End-to-End P99: ${arch.telemetry.endToEndP99Ms} ms`,
    `# Est. GCP Bill: $${finops.totalMonthlyGcpUsd.toLocaleString()}/mo (Cross-Region Egress: $${finops.crossRegionEgressUsd.toLocaleString()}/mo)`,
    `# ============================================================================`,
    ``,
    `terraform {`,
    `  required_version = ">= 1.6.0"`,
    `  required_providers {`,
    `    google = {`,
    `      source  = "hashicorp/google"`,
    `      version = "~> 6.12"`,
    `    }`,
    `  }`,
    `}`,
    ``,
    `variable "project_id" {`,
    `  type    = string`,
    `  default = "my-gcp-production-project"`,
    `}`,
    ``,
    `provider "google" {`,
    `  project = var.project_id`,
    `  region  = "${defaultRegion}"`,
    `}`,
    ``,
  ];

  const hasCdn = arch.nodes.some((n) => n.serviceId === 'cloud-cdn');

  for (const node of arch.nodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId];
    if (!svc || svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') continue;
    const specs = resolveNodeSkuSpecs(node);
    const cfg = node.config || {};
    const tfName = sanitizeTfId(`${node.label}_${node.id}`);
    const reg = node.region === 'global' || node.region === 'on-prem' ? defaultRegion : node.region;

    if (svc.id === 'cloud-armor') {
      lines.push(
        `resource "google_compute_security_policy" "${tfName}" {`,
        `  name = "${tfName.replace(/_/g, '-')}"`,
        `  type = "CLOUD_ARMOR"`,
        `  adaptive_protection_config {`,
        `    layer_7_ddos_defense_config {`,
        `      enable          = true`,
        `      rule_visibility = "${specs.sku?.tfValue === 'MANAGED_PROTECTION_PLUS' ? 'PREMIUM' : 'STANDARD'}"`,
        `    }`,
        `  }`,
        `}`,
        ``
      );
    } else if (svc.id === 'cloud-load-balancing') {
      lines.push(
        `resource "google_compute_backend_service" "${tfName}_backend" {`,
        `  name                  = "${tfName.replace(/_/g, '-')}-backend"`,
        `  load_balancing_scheme = "EXTERNAL_MANAGED"`,
        `  protocol              = "${cfg.protocol || 'HTTP2'}"`,
        `  enable_cdn            = ${hasCdn}`,
        `  outlier_detection {`,
        `    consecutive_errors = 4`,
        `  }`,
        `}`,
        ``
      );
    } else if (svc.id === 'compute-engine') {
      const machineType = specs.sku?.tfValue || 'e2-standard-4';
      const provModel = cfg.provisioning === 'spot' ? 'SPOT' : 'STANDARD';
      lines.push(
        `resource "google_compute_instance_template" "${tfName}_tpl" {`,
        `  name_prefix  = "${tfName.replace(/_/g, '-')}-"`,
        `  machine_type = "${machineType}"`,
        `  region       = "${reg}"`,
        `  scheduling {`,
        `    provisioning_model = "${provModel}"`,
        `    automatic_restart  = ${provModel !== 'SPOT'}`,
        `  }`,
        `  disk {`,
        `    source_image = "debian-cloud/debian-12"`,
        `    disk_type    = "${cfg.diskType === 'hyperdisk' ? 'hyperdisk-balanced' : 'pd-balanced'}"`,
        `    auto_delete  = true`,
        `    boot         = true`,
        `  }`,
        `}`,
        ``,
        `resource "google_compute_region_instance_group_manager" "${tfName}" {`,
        `  name               = "${tfName.replace(/_/g, '-')}-mig"`,
        `  base_instance_name = "${tfName.replace(/_/g, '-')}"`,
        `  region             = "${reg}"`,
        `  target_size        = ${Math.max(node.minUnits, Math.round(node.currentUnits))}`,
        `  version {`,
        `    instance_template = google_compute_instance_template.${tfName}_tpl.self_link`,
        `  }`,
        `}`,
        ``
      );
    } else if (svc.id === 'cloud-run' || svc.id === 'cloud-functions') {
      lines.push(
        `resource "google_cloud_run_v2_service" "${tfName}" {`,
        `  name     = "${tfName.replace(/_/g, '-')}"`,
        `  location = "${reg}"`,
        `  template {`,
        `    max_instance_request_concurrency = ${Number(cfg.concurrency || 80)}`,
        `    scaling {`,
        `      min_instance_count = ${node.minUnits}`,
        `      max_instance_count = ${node.maxUnits}`,
        `    }`,
        `    containers {`,
        `      image = "us-docker.pkg.dev/cloudrun/container/hello"`,
        `      resources {`,
        `        cpu_idle = ${cfg.cpuAllocation !== 'always-on'}`,
        `        limits = {`,
        `          cpu    = "${specs.sku?.tfValue || '1000m'}"`,
        `          memory = "${specs.sku?.memTf || '2Gi'}"`,
        `        }`,
        `      }`,
        `    }`,
        `  }`,
        `}`,
        ``
      );
    } else if (svc.id === 'gke-autopilot') {
      const isAutopilot = (cfg.clusterMode || 'autopilot') === 'autopilot';
      lines.push(
        `resource "google_container_cluster" "${tfName}" {`,
        `  name             = "${tfName.replace(/_/g, '-')}"`,
        `  location         = "${reg}"`,
        `  enable_autopilot = ${isAutopilot}`,
        `  # Pod / Node Class: ${specs.shortSpec} (HPA ${node.minUnits}..${node.maxUnits} pods)`,
        `}`,
        ``
      );
    } else if (svc.id === 'memorystore-redis') {
      lines.push(
        `resource "google_redis_instance" "${tfName}" {`,
        `  name           = "${tfName.replace(/_/g, '-')}"`,
        `  region         = "${reg}"`,
        `  tier           = "${specs.sku?.tfValue || 'STANDARD_HA'}"`,
        `  memory_size_gb = ${specs.sku?.memGb || 5}`,
        `  redis_configs  = { maxmemory-policy = "${cfg.evictionPolicy || 'allkeys-lru'}" }`,
        `}`,
        ``
      );
    } else if (svc.id === 'pubsub') {
      lines.push(
        `resource "google_pubsub_topic" "${tfName}" {`,
        `  name = "${tfName.replace(/_/g, '-')}"`,
        `}`,
        ``
      );
    } else if (svc.id === 'cloud-sql') {
      lines.push(
        `resource "google_sql_database_instance" "${tfName}" {`,
        `  name             = "${tfName.replace(/_/g, '-')}"`,
        `  region           = "${reg}"`,
        `  database_version = "${cfg.dbEngine || 'POSTGRES_16'}"`,
        `  settings {`,
        `    tier              = "${specs.sku?.tfValue || 'db-custom-4-16384'}"`,
        `    availability_type = "${cfg.haMode || 'ZONAL'}"`,
        `  }`,
        `}`,
        ``
      );
    } else if (svc.id === 'cloud-spanner') {
      const topo = cfg.spannerTopology || 'multi-region';
      const spConfig = topo === 'regional' ? `regional-${reg}` : topo === 'dual-region' ? 'nam14' : 'nam-eur-asia1';
      const pu = Number(specs.sku?.tfValue || 1000) * Math.max(1, Math.round(node.currentUnits));
      lines.push(
        `resource "google_spanner_instance" "${tfName}" {`,
        `  name             = "${tfName.replace(/_/g, '-')}"`,
        `  config           = "${spConfig}"`,
        `  display_name     = "${node.label}"`,
        `  processing_units = ${pu}`,
        `}`,
        ``
      );
    } else {
      lines.push(
        `resource "${svc.terraformResource}" "${tfName}" {`,
        `  # ${svc.name} (${specs.shortSpec}) in ${reg} — Scaling: ${node.minUnits}..${node.maxUnits}`,
        `  name = "${tfName.replace(/_/g, '-')}"`,
        `}`,
        ``
      );
    }
  }

  return lines.join('\n');
}

function mapDockerServiceToGcpId(name, image = '') {
  const tok = `${name} ${image}`.toLowerCase();
  if (/(armor|waf)/.test(tok)) return 'cloud-armor';
  if (/(cdn)/.test(tok)) return 'cloud-cdn';
  if (/(apigee)/.test(tok)) return 'apigee-gateway';
  if (/(envoy|nginx|traefik|kong|haproxy|gateway|ingress|lb)/.test(tok)) return 'cloud-load-balancing';
  if (/(redis|valkey|memcached|dragonfly|cache)/.test(tok)) return 'memorystore-redis';
  if (/(kafka|redpanda|rabbitmq|nats|pubsub|queue|events)/.test(tok)) return 'pubsub';
  if (/(spanner|cockroach|yugabyte)/.test(tok)) return 'cloud-spanner';
  if (/(alloy)/.test(tok)) return 'alloydb';
  if (/(bigquery|clickhouse|snowflake)/.test(tok)) return 'bigquery';
  if (/(postgres|mysql|mariadb|db|sql)/.test(tok)) return 'cloud-sql';
  if (/(mongo|firestore|dynamo)/.test(tok)) return 'firestore';
  if (/(vllm|tpu|h100|gpu|triton)/.test(tok)) return 'gke-tpu-vllm';
  if (/(k8s|gke|worker)/.test(tok)) return 'gke-autopilot';
  if (/(vertex|gemini|ollama|llm|ai)/.test(tok)) return 'vertex-ai';
  return 'cloud-run';
}

/**
 * Parses a standard docker-compose.yml and auto-generates a live-pumping Google Cloud architecture diagram!
 */
export function parseDockerComposeToGcp(yamlText) {
  if (!yamlText || typeof yamlText !== 'string') {
    throw new Error('Empty docker-compose YAML.');
  }

  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const services = {};
  let inServices = false;
  let servicesIndent = -1;
  let currentSvc = null;
  let svcIndent = -1;
  let activeDepBlock = false;
  let depIndent = -1;

  for (const raw of lines) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    const trimmed = line.trim();

    if (!inServices) {
      if (/^services\s*:/.test(trimmed)) {
        inServices = true;
        servicesIndent = indent;
      }
      continue;
    }

    if (indent <= servicesIndent && !/^services\s*:/.test(trimmed)) {
      inServices = false;
      currentSvc = null;
      continue;
    }

    if (svcIndent === -1 && indent > servicesIndent && /^[A-Za-z0-9_.-]+\s*:/.test(trimmed)) {
      svcIndent = indent;
    }

    if (indent === svcIndent && /^([A-Za-z0-9_.-]+)\s*:\s*$/.test(trimmed)) {
      currentSvc = trimmed.replace(/\s*:\s*$/, '');
      services[currentSvc] = { name: currentSvc, image: '', replicas: null, deps: new Set() };
      activeDepBlock = false;
      continue;
    }

    if (!currentSvc || indent <= svcIndent) continue;
    const s = services[currentSvc];

    const imgM = trimmed.match(/^image\s*:\s*['"]?([^\s'"]+)['"]?/);
    if (imgM) {
      s.image = imgM[1];
      continue;
    }
    const repM = trimmed.match(/^replicas\s*:\s*(\d+)/);
    if (repM) {
      s.replicas = Math.max(1, Math.min(24, Number(repM[1])));
      continue;
    }
    if (/^(depends_on|links)\s*:/.test(trimmed)) {
      activeDepBlock = true;
      depIndent = indent;
      const inline = trimmed.match(/\[([^\]]+)\]/);
      if (inline) {
        inline[1]
          .split(',')
          .map((x) => x.trim().replace(/['"]/g, ''))
          .filter(Boolean)
          .forEach((d) => s.deps.add(d));
        activeDepBlock = false;
      }
      continue;
    }
    if (activeDepBlock) {
      if (indent <= depIndent) {
        activeDepBlock = false;
      } else {
        const lm = trimmed.match(/^-\s*['"]?([A-Za-z0-9_.-]+)/);
        const km = indent === depIndent + 2 ? trimmed.match(/^([A-Za-z0-9_.-]+)\s*:/) : null;
        const dep = lm?.[1] || km?.[1];
        if (dep && dep !== 'condition') s.deps.add(dep);
      }
    }
  }

  const names = Object.keys(services);
  if (names.length === 0) {
    throw new Error('No services found under `services:` in docker-compose YAML.');
  }

  const edges = [];
  const incoming = Object.fromEntries(names.map((n) => [n, 0]));
  for (const n of names) {
    for (const d of services[n].deps) {
      if (services[d] && d !== n) {
        edges.push({ from: n, to: d });
        incoming[d]++;
      }
    }
  }

  const mappedIds = Object.fromEntries(
    names.map((n) => [n, mapDockerServiceToGcpId(n, services[n].image)])
  );

  if (edges.length === 0 && names.length > 1) {
    for (let i = 0; i < names.length - 1; i++) {
      edges.push({ from: names[i], to: names[i + 1] });
      incoming[names[i + 1]]++;
    }
  }

  const rank = Object.fromEntries(names.map((n) => [n, 1]));
  for (let pass = 0; pass < names.length; pass++) {
    for (const e of edges) {
      if (rank[e.from] + 1 > rank[e.to] && rank[e.from] < 8) {
        rank[e.to] = rank[e.from] + 1;
      }
    }
  }

  // Prepend an End Users live traffic generator wired to all entry services!
  const entryServices = names.filter((n) => incoming[n] === 0);
  const byRank = {};
  for (const n of names) {
    const r = rank[n];
    if (!byRank[r]) byRank[r] = [];
    byRank[r].push(n);
  }

  const nodes = [
    {
      id: 'end_users_auto',
      serviceId: 'end-users-web',
      label: 'Live Web Users',
      x: 110,
      y: 330,
      pumpRps: 1500,
    },
  ];

  for (const [rStr, group] of Object.entries(byRank)) {
    const col = Number(rStr);
    group.forEach((name, idx) => {
      const svcId = mappedIds[name];
      const svcMeta = GCP_SERVICE_MAP[svcId];
      nodes.push({
        id: name,
        serviceId: svcId,
        label: name,
        x: 120 + col * 225,
        y: 330 + (idx - (group.length - 1) * 0.5) * 135,
        region: svcMeta?.isGlobalService ? 'global' : 'us-central1',
        units: services[name].replicas ?? svcMeta?.defaultUnits,
      });
    });
  }

  for (const entry of entryServices.length ? entryServices : [names[0]]) {
    edges.unshift({ from: 'end_users_auto', to: entry });
  }

  const maxX = Math.max(...nodes.map((n) => n.x)) + 130;
  return createArchitectureFromSpec({
    id: 'imported-compose-gcp',
    name: 'Imported GCP Stack (docker-compose)',
    regions: [
      {
        id: 'reg_import',
        regionCode: 'us-central1',
        title: 'us-central1 · Imported GCP VPC',
        x: 260,
        y: 120,
        width: Math.max(480, maxX - 240),
        height: 420,
      },
    ],
    nodes,
    edges,
  });
}

export function generateTypeScriptResilienceCode(arch) {
  return `/**
 * Cascade Reactor — Production GCP Resilience Middleware (TypeScript)
 * Generated for: ${arch.name} (Timeout SLA: ${arch.clientTimeoutMs}ms)
 */

/** 1. Singleflight Coalescer — Prevents Memorystore / Cloud SQL Cache Stampedes */
export class SingleflightGroup<T> {
  private readonly inflight = new Map<string, Promise<T>>();
  async do(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.inflight.get(key);
    if (hit) return hit;
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}

/** 2. CoDel + LIFO Admission Valve — Protects Cloud Run / GKE / Cloud SQL Pools */
export class LifoCoDelShedder {
  private active = 0;
  private readonly queue: Array<{ resolve: () => void; reject: (e: Error) => void; t0: number }> = [];
  constructor(
    private readonly maxConcurrency = 120,
    private readonly maxQueue = 64,
    private readonly targetDelayMs = ${Math.round(arch.clientTimeoutMs * 0.25)}
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      if (this.queue.length >= this.maxQueue) {
        this.queue.shift()?.reject(new Error('HTTP_429_CODEL_SHED'));
      }
      const t0 = performance.now();
      await new Promise<void>((resolve, reject) => this.queue.push({ resolve, reject, t0 }));
      if (performance.now() - t0 > this.targetDelayMs * 2.2) {
        throw new Error('HTTP_503_DEADLINE_EXCEEDED');
      }
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.pop()?.resolve();
    }
  }
}

/** 3. Decorrelated Jitter Retry — Breaks Bistable Retry Hysteresis */
export async function withDecorrelatedJitterRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = ${Math.max(1, arch.maxClientRetries)},
  baseMs = 25,
  capMs = ${arch.clientTimeoutMs}
): Promise<T> {
  let sleep = baseMs;
  let lastErr: unknown;
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i === maxAttempts) break;
      sleep = Math.min(capMs, baseMs + Math.random() * (sleep * 3 - baseMs));
      await new Promise((r) => setTimeout(r, sleep));
    }
  }
  throw lastErr;
}
`;
}

export function generateGcpArchitectureMarkdown(arch, finops, manifold) {
  const rows = arch.nodes
    .map((n) => {
      const svc = GCP_SERVICE_MAP[n.serviceId];
      return `| **${n.label}** | ${svc?.name || n.serviceId} | \`${n.region}\` | ${n.currentUnits.toFixed(1)} (${n.minUnits}..${n.maxUnits}) | ${Math.round(n.cleanInflowRps)} RPS | ${Math.round(n.localLatencyMs)} ms |`;
    })
    .join('\n');

  return `# Google Cloud Architecture & Live Traffic Physics Report

- **Diagram:** ${arch.name} (\`${arch.nodes.length}\` GCP components, \`${arch.edges.length}\` live wires)
- **Live Traffic Demand:** \`${arch.telemetry.cleanDemandRps.toLocaleString()} RPS\` (${arch.loadMultiplier.toFixed(2)}×) ${arch.telemetry.ddosDemandRps > 0 ? `+ \`${arch.telemetry.ddosDemandRps.toLocaleString()} RPS\` DDoS (\`${arch.telemetry.blockedDdosRps.toLocaleString()} RPS\` scrubbed)` : ''}
- **End-to-End Goodput:** \`${arch.telemetry.goodputPct.toFixed(1)}%\` (\`${arch.telemetry.goodputRps.toLocaleString()} RPS\`) | **End-to-End P99:** \`${arch.telemetry.endToEndP99Ms} ms\`
- **Cross-Region Hops:** \`${arch.telemetry.crossRegionHopCount}\` | **Retry Hysteresis Gap:** \`${manifold.maxHysteresisGapPct.toFixed(1)}%\`

## Estimated Google Cloud Monthly FinOps Breakdown
- **Compute & Serverless:** \`$${finops.computeMonthlyUsd.toLocaleString()}/mo\`
- **Databases, Cache & Messaging:** \`$${finops.databaseMonthlyUsd.toLocaleString()}/mo\`
- **Networking, LB & Security:** \`$${finops.edgeSecurityMonthlyUsd.toLocaleString()}/mo\`
- **Vertex AI, TPUs & Analytics:** \`$${finops.aiAnalyticsMonthlyUsd.toLocaleString()}/mo\`
- **Cross-Region Data Transfer Egress:** \`$${finops.crossRegionEgressUsd.toLocaleString()}/mo\`
- **Total Monthly GCP Estimate:** **\`$${finops.totalMonthlyGcpUsd.toLocaleString()}/mo\`** (Resilience Value: \`${formatMoneyCompact(finops.netAnnualSavingsUsd)}/yr\`)

## Component Telemetry
| Label | GCP Product | Region | Units (Min..Max) | Clean Flow | Local P99 |
| --- | --- | --- | --- | --- | --- |
${rows}
`;
}

function escXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function generateGcpDiagramSvg(arch, finops) {
  const W = 1600;
  const H = 1000;
  const xmlns = 'http' + '://www.w3.org/2000/svg';
  const nodeMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n]));

  const out = [
    `<svg xmlns="${xmlns}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Google Cloud Architecture Diagram - ${escXml(arch.name)}">`,
    `<rect width="${W}" height="${H}" fill="#f8f9fa"/>`,
    `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="12" fill="#ffffff" stroke="#dadce0" stroke-width="1.5"/>`,
    `<circle cx="48" cy="54" r="5" fill="#4285f4"/><circle cx="62" cy="54" r="5" fill="#ea4335"/><circle cx="76" cy="54" r="5" fill="#fbbc04"/><circle cx="90" cy="54" r="5" fill="#34a853"/>`,
    `<text x="108" y="61" fill="#202124" font-family="system-ui, -apple-system, sans-serif" font-size="22" font-weight="700">Google Cloud Architecture Diagram — ${escXml(arch.name)}</text>`,
    `<text x="44" y="90" fill="#5f6368" font-family="system-ui, -apple-system, sans-serif" font-size="14">Live Demand: ${arch.telemetry.cleanDemandRps.toLocaleString()} RPS · Goodput: ${arch.telemetry.goodputPct.toFixed(1)}% · End-to-End P99: ${arch.telemetry.endToEndP99Ms} ms · Est. Monthly Bill: $${finops.totalMonthlyGcpUsd.toLocaleString()}/mo (Cross-Region Egress: $${finops.crossRegionEgressUsd.toLocaleString()}/mo)</text>`,
  ];

  const offsetX = 110;
  const offsetY = 120;

  for (const box of arch.regions) {
    const reg = GCP_REGIONS[box.regionCode] || GCP_REGIONS['us-central1'];
    const stroke = box.failed ? '#d93025' : reg.borderColor;
    const fill = box.failed ? '#fce8e6' : (reg.fillColor || '#eef4ff');
    out.push(
      `<rect x="${box.x + offsetX}" y="${box.y + offsetY}" width="${box.width}" height="${box.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-dasharray="6 4"/>`,
      `<text x="${box.x + offsetX + 16}" y="${box.y + offsetY + 24}" fill="#202124" font-family="system-ui, sans-serif" font-size="13" font-weight="600">${escXml(box.title)} (${escXml(box.regionCode)}) ${box.failed ? '— OUTAGE' : ''}</text>`
    );
  }

  for (const e of arch.edges) {
    const src = nodeMap[e.from];
    const dst = nodeMap[e.to];
    if (!src || !dst) continue;
    const p1 = getNodePortPosition(src, e.fromPort, dst);
    const p2 = getNodePortPosition(dst, e.toPort, src);
    const x1 = p1.x + offsetX;
    const y1 = p1.y + offsetY;
    const x2 = p2.x + offsetX;
    const y2 = p2.y + offsetY;
    const col = e.ddosFlowRps > 100 ? '#d93025' : e.isCrossRegion ? '#f29900' : '#1a73e8';
    out.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="2.2"/>`,
      `<text x="${((x1 + x2) * 0.5).toFixed(1)}" y="${((y1 + y2) * 0.5 - 7).toFixed(1)}" text-anchor="middle" fill="#3c4043" font-family="ui-monospace, monospace" font-size="11">${Math.round(e.flowRps)} RPS${e.isCrossRegion ? ` (+${(e.oneWayMs * 2).toFixed(0)} ms)` : ''}</text>`
    );
  }

  for (const n of arch.nodes) {
    const svc = GCP_SERVICE_MAP[n.serviceId];
    const specs = resolveNodeSkuSpecs(n);
    const x = n.x - NODE_CARD_W * 0.5 + offsetX;
    const y = n.y - NODE_CARD_H * 0.5 + offsetY;
    const col = svc?.color || '#4285f4';
    out.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${NODE_CARD_W}" height="${NODE_CARD_H}" rx="8" fill="#ffffff" stroke="#dadce0" stroke-width="1.5"/>`,
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="5" height="${NODE_CARD_H}" rx="2.5" fill="${col}"/>`,
      `<text x="${(x + 16).toFixed(1)}" y="${(y + 26).toFixed(1)}" fill="#202124" font-family="system-ui, sans-serif" font-size="13" font-weight="700">${escXml(n.label)}</text>`,
      `<text x="${(x + 16).toFixed(1)}" y="${(y + 45).toFixed(1)}" fill="#1a73e8" font-family="system-ui, sans-serif" font-size="11" font-weight="500">${escXml(specs.shortSpec)} · ${escXml(n.region)}</text>`,
      `<text x="${(x + 16).toFixed(1)}" y="${(y + 66).toFixed(1)}" fill="#5f6368" font-family="ui-monospace, monospace" font-size="11">${Math.round(n.cleanInflowRps)} RPS · ${Math.round(n.localLatencyMs)} ms${n.monthlyCostUsd ? ` · $${n.monthlyCostUsd}/mo` : ''}</text>`
    );
  }

  out.push(`</svg>`);
  return out.join('\n');
}

export function exportArchitectureJson(arch) {
  return JSON.stringify(serializeArchitectureSpec(arch), null, 2);
}

export function importArchitectureJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.nodes)) {
    throw new Error('Invalid GCP architecture JSON: missing nodes array.');
  }
  return createArchitectureFromSpec(parsed);
}
