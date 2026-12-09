/**
 * Cascade Reactor — docker-compose.yml Topology Importer & Production Resilience Exporter
 *   1. parseDockerComposeYaml()         : Parses real docker-compose.yml into 2.5D Reactor Topology
 *   2. generateEnvoyResilienceYaml()    : Generates Envoy circuit_breakers & retry_budget config
 *   3. generateTypeScriptResilienceCode(): Zero-dep TypeScript Singleflight + CoDel + Jitter middleware
 *   4. generatePostmortemMarkdown()     : Executive SRE & FinOps Chaos Audit Report
 *   5. generateReactorSvgPoster()       : 1600x1000 Vector SVG Hydrodynamic & Hysteresis Blueprint
 */

import { RESILIENCE_VALVES } from './constants.js';
import { formatMoneyCompact } from './finops-roi.js';

export const SAMPLE_DOCKER_COMPOSE = `version: "3.9"
services:
  envoy-edge:
    image: envoyproxy/envoy:v1.31
    deploy:
      replicas: 4
    depends_on:
      - api-core
      - ai-copilot

  api-core:
    image: acme/checkout-service:latest
    deploy:
      replicas: 4
    depends_on:
      - redis-session
      - postgres-primary

  ai-copilot:
    image: acme/rag-agent:latest
    deploy:
      replicas: 3
    depends_on:
      - redis-session
      - vllm-h100

  redis-session:
    image: redis:7.4-alpine
    deploy:
      replicas: 2
    depends_on:
      - postgres-primary

  vllm-h100:
    image: vllm/vllm-openai:latest
    deploy:
      replicas: 2

  postgres-primary:
    image: postgres:16
    deploy:
      replicas: 2
`;

function classifyServiceKind(name, image = '') {
  const token = `${name} ${image}`.toLowerCase();
  if (/(envoy|nginx|traefik|kong|caddy|haproxy|gateway|ingress|alb|cdn|edge)/.test(token)) {
    return 'GATEWAY';
  }
  if (/(redis|valkey|memcached|dragonfly|cache)/.test(token)) {
    return 'CACHE';
  }
  if (/(vllm|ollama|triton|tgi|tensorrt|h100|gpu|llm)/.test(token)) {
    return 'GPU_BATCHER';
  }
  if (/(kafka|redpanda|rabbitmq|nats|pulsar|sqs|celery|queue|broker)/.test(token)) {
    return 'QUEUE';
  }
  if (/(postgres|mysql|mariadb|mongo|cockroach|scylladb|cassandra|aurora|rds|db|ledger)/.test(token)) {
    return 'DATABASE';
  }
  if (/(webhook|stripe|twilio|partner|serp|external)/.test(token)) {
    return 'WEBHOOK';
  }
  return 'SERVICE';
}

/**
 * Zero-dependency indentation-aware docker-compose.yml topology parser.
 */
export function parseDockerComposeYaml(yamlText) {
  if (!yamlText || typeof yamlText !== 'string') {
    throw new Error('Empty docker-compose YAML.');
  }

  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const services = {};
  let inServices = false;
  let servicesIndent = -1;
  let currentSvc = null;
  let svcIndent = -1;
  let activeSection = null;
  let sectionIndent = -1;

  for (const rawLine of lines) {
    const strippedComment = rawLine.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    if (!strippedComment.trim()) continue;

    const indent = strippedComment.match(/^(\s*)/)[1].length;
    const trimmed = strippedComment.trim();

    if (!inServices) {
      if (/^services\s*:/.test(trimmed)) {
        inServices = true;
        servicesIndent = indent;
      }
      continue;
    }

    // Exited services block
    if (indent <= servicesIndent && !/^services\s*:/.test(trimmed)) {
      inServices = false;
      currentSvc = null;
      continue;
    }

    // Service declaration level
    if (svcIndent === -1 && indent > servicesIndent && /^[A-Za-z0-9_.-]+\s*:/.test(trimmed)) {
      svcIndent = indent;
    }

    if (indent === svcIndent && /^([A-Za-z0-9_.-]+)\s*:\s*$/.test(trimmed)) {
      const name = trimmed.replace(/\s*:\s*$/, '');
      currentSvc = name;
      services[name] = { name, image: '', replicas: null, deps: new Set() };
      activeSection = null;
      continue;
    }

    if (!currentSvc || indent <= svcIndent) continue;
    const svc = services[currentSvc];

    const imgMatch = trimmed.match(/^image\s*:\s*['"]?([^\s'"]+)['"]?/);
    if (imgMatch) {
      svc.image = imgMatch[1];
      continue;
    }

    const repMatch = trimmed.match(/^replicas\s*:\s*(\d+)/);
    if (repMatch) {
      svc.replicas = Math.max(1, Math.min(32, Number(repMatch[1])));
      continue;
    }

    if (/^(depends_on|links)\s*:/.test(trimmed)) {
      activeSection = 'deps';
      sectionIndent = indent;
      // Inline array e.g. depends_on: [redis, db]
      const inlineArr = trimmed.match(/\[([^\]]+)\]/);
      if (inlineArr) {
        inlineArr[1]
          .split(',')
          .map((s) => s.trim().replace(/['"]/g, ''))
          .filter(Boolean)
          .forEach((d) => svc.deps.add(d.split(':')[0]));
        activeSection = null;
      }
      continue;
    }

    if (activeSection === 'deps') {
      if (indent <= sectionIndent) {
        activeSection = null;
      } else {
        const listMatch = trimmed.match(/^-\s*['"]?([A-Za-z0-9_.-]+)/);
        const mapKeyMatch =
          indent === sectionIndent + 2 ? trimmed.match(/^([A-Za-z0-9_.-]+)\s*:/) : null;
        const depName = listMatch?.[1] || mapKeyMatch?.[1];
        if (depName && depName !== 'condition') {
          svc.deps.add(depName);
        }
      }
    }
  }

  const svcNames = Object.keys(services);
  if (svcNames.length === 0) {
    throw new Error('No services found under `services:` in docker-compose YAML.');
  }

  // Filter deps to known services & compute topological tiers (0 = ingress, max = leaf DB/GPU)
  const edges = [];
  const incomingCount = Object.fromEntries(svcNames.map((n) => [n, 0]));
  for (const s of svcNames) {
    for (const d of services[s].deps) {
      if (services[d] && d !== s) {
        edges.push({ from: s, to: d, weight: 0.9 });
        incomingCount[d]++;
      }
    }
  }

  // If user pasted services without depends_on, wire smart tier chain Gateway -> Service -> Cache -> DB/GPU
  const kinds = Object.fromEntries(
    svcNames.map((n) => [n, classifyServiceKind(n, services[n].image)])
  );
  if (edges.length === 0 && svcNames.length > 1) {
    const rankOrder = ['GATEWAY', 'SERVICE', 'CACHE', 'QUEUE', 'GPU_BATCHER', 'DATABASE', 'WEBHOOK'];
    const sortedByKind = [...svcNames].sort(
      (a, b) => rankOrder.indexOf(kinds[a]) - rankOrder.indexOf(kinds[b])
    );
    for (let i = 0; i < sortedByKind.length - 1; i++) {
      edges.push({ from: sortedByKind[i], to: sortedByKind[i + 1], weight: 0.9 });
      incomingCount[sortedByKind[i + 1]]++;
    }
  }

  // Longest-path DAG tier assignment (cycle-safe)
  const tierOf = Object.fromEntries(svcNames.map((n) => [n, 0]));
  for (let pass = 0; pass < svcNames.length; pass++) {
    for (const e of edges) {
      if (tierOf[e.from] + 1 > tierOf[e.to] && tierOf[e.from] < 6) {
        tierOf[e.to] = tierOf[e.from] + 1;
      }
    }
  }

  // Group by tier to assign balanced symmetric 2.5D lanes
  const byTier = {};
  for (const n of svcNames) {
    const t = tierOf[n];
    if (!byTier[t]) byTier[t] = [];
    byTier[t].push(n);
  }

  const nodes = svcNames.map((name) => {
    const t = tierOf[name];
    const siblings = byTier[t];
    const idx = siblings.indexOf(name);
    const lane = siblings.length === 1 ? 0 : (idx - (siblings.length - 1) / 2) * 1.15;
    const kind = kinds[name];
    return {
      id: name,
      name,
      kind,
      tier: t,
      lane,
      replicas: services[name].replicas ?? undefined,
      critical: kind !== 'WEBHOOK',
      valves: [],
    };
  });

  return {
    id: 'docker-compose-import',
    name: 'Imported docker-compose Stack',
    baseIngressRps: kinds[svcNames[0]] === 'GPU_BATCHER' || svcNames.some((n) => kinds[n] === 'GPU_BATCHER') ? 650 : 2800,
    initialLoadMultiplier: 1.15,
    maxClientRetries: 3,
    clientTimeoutMs: 440,
    nodes,
    edges,
  };
}

export function generateEnvoyResilienceYaml(sim) {
  const lines = [
    `# ============================================================================`,
    `# Cascade Reactor — Generated Envoy Proxy Circuit-Breaker & Retry-Budget YAML`,
    `# Topology: ${sim.name} | Goodput: ${sim.telemetry.goodputPct.toFixed(1)}% | P99: ${sim.telemetry.endToEndP99Ms} ms`,
    `# ============================================================================`,
    `static_resources:`,
    `  clusters:`,
  ];

  for (const node of sim.nodes) {
    const maxReq = Math.round(node.nominalCapacityRps * 0.9);
    const maxPending = node.valves.has('CODEL_SHED')
      ? Math.max(32, Math.round(node.maxQueueDepth * 0.28))
      : node.maxQueueDepth;
    const retryPct = node.valves.has('JITTER_BUDGET') ? '14.0' : '25.0';

    lines.push(
      `    - name: ${node.name}_cluster`,
      `      connect_timeout: 0.25s`,
      `      lb_policy: LEAST_REQUEST`,
      `      circuit_breakers:`,
      `        thresholds:`,
      `          - priority: DEFAULT`,
      `            max_connections: ${node.replicas * node.kindMeta.concurrencyPerReplica}`,
      `            max_requests: ${maxReq}`,
      `            max_pending_requests: ${maxPending}`,
      `            retry_budget:`,
      `              budget_percent:`,
      `                value: ${retryPct}`,
      `              min_retry_concurrency: 5`,
      ...(node.valves.has('CIRCUIT_BREAKER')
        ? [
            `      outlier_detection:`,
            `        consecutive_5xx: 4`,
            `        interval: 2s`,
            `        base_ejection_time: 15s`,
            `        max_ejection_percent: 50`,
          ]
        : [])
    );
  }
  return lines.join('\n');
}

export function generateTypeScriptResilienceCode(sim) {
  return `/**
 * Cascade Reactor — Zero-Dependency Production Resilience Primitives
 * Generated for topology: ${sim.name} (Client Timeout: ${sim.clientTimeoutMs}ms)
 */

/** 1. Singleflight Coalescer — Defeats Redis/DB Cache Stampedes (Water-Hammer Protection) */
export class SingleflightGroup<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  async do(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }
}

/** 2. CoDel + LIFO Load Shedder — Prevents Metastable Queue Saturation */
export class LifoCoDelShedder {
  private active = 0;
  private readonly waitQueue: Array<{ resolve: () => void; reject: (e: Error) => void; enqueuedAt: number }> = [];

  constructor(
    private readonly maxConcurrency = 128,
    private readonly maxQueueDepth = 64,
    private readonly targetSojournMs = ${Math.round(sim.clientTimeoutMs * 0.25)}
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      if (this.waitQueue.length >= this.maxQueueDepth) {
        // Drop oldest stale item so fresh LIFO requests complete inside client timeout!
        const stale = this.waitQueue.shift();
        stale?.reject(new Error('HTTP_429_CODEL_SHED_STALE'));
      }
      const admittedAt = performance.now();
      await new Promise<void>((resolve, reject) => {
        this.waitQueue.push({ resolve, reject, enqueuedAt: admittedAt });
      });
      if (performance.now() - admittedAt > this.targetSojournMs * 2.2) {
        throw new Error('HTTP_503_SOJOURN_DEADLINE_EXCEEDED');
      }
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      // LIFO pop keeps tail latency crisp during overload bursts
      const next = this.waitQueue.pop();
      next?.resolve();
    }
  }
}

/** 3. AWS Decorrelated Jitter + Token Retry Budget — Breaks Bistable Retry Hysteresis */
export async function withDecorrelatedJitterRetry<T>(
  fn: () => Promise<T>,
  opts = { maxAttempts: 3, baseMs: 25, capMs: ${sim.clientTimeoutMs} }
): Promise<T> {
  let sleepMs = opts.baseMs;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === opts.maxAttempts) break;
      sleepMs = Math.min(opts.capMs, opts.baseMs + Math.random() * (sleepMs * 3 - opts.baseMs));
      await new Promise((r) => setTimeout(r, sleepMs));
    }
  }
  throw lastErr;
}
`;
}

export function generatePostmortemMarkdown(sim, finops, manifold) {
  const valveSummary = sim.nodes
    .map((n) => {
      const list = Array.from(n.valves)
        .map((v) => RESILIENCE_VALVES[v]?.shortLabel || v)
        .join(', ');
      return `| \`${n.name}\` | ${n.kind} | ×${n.replicas} | ${n.utilization >= 1 ? '**' + Math.round(n.utilization * 100) + '%**' : Math.round(n.utilization * 100) + '%'} | ${Math.round(n.latencyP99Ms)} ms | ${list || '_None_'} |`;
    })
    .join('\n');

  return `# Cascade Reactor — Hydrodynamic Resilience & FinOps Audit

- **Architecture:** ${sim.name} (\`${sim.nodes.length}\` vessels, \`${sim.edges.length}\` fluid conduits)
- **External Demand:** \`${sim.telemetry.externalDemandRps.toLocaleString()} RPS\` (\`${sim.loadMultiplier.toFixed(2)}×\` baseline)
- **Effective Cluster Goodput:** \`${sim.telemetry.goodputPct.toFixed(1)}%\` (\`${sim.telemetry.goodputRps.toLocaleString()} RPS\`)
- **End-to-End P99 Latency:** \`${sim.telemetry.endToEndP99Ms} ms\` | **Retry Amplification:** \`${sim.telemetry.retryAmplification}×\`
- **Bistable Hysteresis Gap:** \`${manifold.maxHysteresisGapPct.toFixed(1)}%\` ${manifold.maxHysteresisGapPct < 10 ? '(Metastable Collapse Eliminated)' : '(Bistable Retry Trap Present)'}

## Business & FinOps Justification
- **Current Monthly Cloud/GPU Spend:** \`$${finops.monthlyInfraUsd.toLocaleString()}/mo\`
- **Brute-Force 3.4× Over-Provisioning Cost:** \`$${finops.bruteForce3xMonthlyUsd.toLocaleString()}/mo\`
- **Live Outage SLA Burn Rate:** \`$${finops.hourlySlaBurnUsd.toLocaleString()}/hr\`
- **Net Annual Resilience Engineering Value:** **\`${formatMoneyCompact(finops.netAnnualResilienceValueUsd)}/yr\`**

## Pressure Vessel Telemetry
| Service | Archetype | Replicas | Pressure Util | Local P99 | Active Valves |
| --- | --- | --- | --- | --- | --- |
${valveSummary}
`;
}

function escSvg(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function generateReactorSvgPoster(sim, finops, manifold) {
  const W = 1600;
  const H = 1000;
  const xmlns = 'http' + '://www.w3.org/2000/svg';
  const out = [
    `<svg xmlns="${xmlns}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Cascade Reactor Hydrodynamic Resilience Blueprint">`,
    `<rect width="${W}" height="${H}" fill="#060911"/>`,
    `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="14" fill="#0b111e" stroke="#24324a" stroke-width="1.5"/>`,
    `<text x="44" y="64" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="26" font-weight="700">CASCADE REACTOR — HYDRODYNAMIC QUEUING &amp; RETRY HYSTERESIS BLUEPRINT</text>`,
    `<text x="44" y="92" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="14">${escSvg(sim.name)} · Traffic ${sim.loadMultiplier.toFixed(2)}× (${sim.telemetry.externalDemandRps} RPS) · Goodput ${sim.telemetry.goodputPct.toFixed(1)}% · P99 ${sim.telemetry.endToEndP99Ms} ms · Retry Amp ${sim.telemetry.retryAmplification}×</text>`,
  ];

  // Reactor Flow Diagram Panel
  const rx = 44;
  const ry = 124;
  const rw = 960;
  const rh = 550;
  out.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="10" fill="#070c17" stroke="#1e293b" stroke-width="1.2"/>`);

  const maxTier = Math.max(1, ...sim.nodes.map((n) => n.tier));
  const posOf = {};
  for (const n of sim.nodes) {
    const x = rx + 130 + (n.tier / maxTier) * (rw - 260);
    const y = ry + rh * 0.5 + n.lane * 145;
    posOf[n.id] = [x, y];
  }

  for (const e of sim.edges) {
    const p1 = posOf[e.from];
    const p2 = posOf[e.to];
    if (!p1 || !p2) continue;
    const hot = e.retryFlowRps > 80;
    out.push(
      `<line x1="${p1[0].toFixed(1)}" y1="${p1[1].toFixed(1)}" x2="${p2[0].toFixed(1)}" y2="${p2[1].toFixed(1)}" stroke="${hot ? '#f59e0b' : '#38bdf8'}" stroke-width="4" stroke-opacity="0.72"/>`
    );
  }

  for (const n of sim.nodes) {
    const [cx, cy] = posOf[n.id];
    const qRatio = Math.min(1, n.queueDepth / Math.max(1, n.maxQueueDepth));
    const fillH = Math.round(78 * Math.max(0.12, qRatio));
    const liqCol = qRatio > 0.72 ? '#f43f5e' : qRatio > 0.42 ? '#f59e0b' : '#10b981';
    out.push(
      `<rect x="${(cx - 56).toFixed(1)}" y="${(cy - 44).toFixed(1)}" width="112" height="88" rx="10" fill="#10192b" stroke="${n.kindMeta.vesselColor}" stroke-width="2"/>`,
      `<rect x="${(cx - 52).toFixed(1)}" y="${(cy + 40 - fillH).toFixed(1)}" width="104" height="${fillH}" rx="6" fill="${liqCol}" fill-opacity="0.38"/>`,
      `<text x="${cx.toFixed(1)}" y="${(cy - 18).toFixed(1)}" text-anchor="middle" fill="#f8fafc" font-family="ui-monospace, monospace" font-size="12" font-weight="700">${escSvg(n.name)}</text>`,
      `<text x="${cx.toFixed(1)}" y="${(cy + 2).toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="11">${n.kindMeta.shortLabel} ×${n.replicas}</text>`,
      `<text x="${cx.toFixed(1)}" y="${(cy + 22).toFixed(1)}" text-anchor="middle" fill="${liqCol}" font-family="ui-monospace, monospace" font-size="11" font-weight="700">${Math.round(n.latencyP99Ms)}ms · ${n.pressureBar.toFixed(1)} bar</text>`
    );
  }

  // Right Hysteresis Phase-Space Panel
  const hx = 1028;
  const hw = 528;
  out.push(
    `<rect x="${hx}" y="${ry}" width="${hw}" height="${rh}" rx="10" fill="#0d1526" stroke="#1e2d47" stroke-width="1.2"/>`,
    `<text x="${hx + 22}" y="${ry + 34}" fill="#f59e0b" font-family="ui-monospace, monospace" font-size="13" font-weight="700">CUSP-CATASTROPHE HYSTERESIS MANIFOLD</text>`
  );

  const px0 = hx + 48;
  const py0 = ry + 290;
  const pw = hw - 76;
  const ph = 215;
  const mapPt = (pt) => {
    const x = px0 + ((pt.load - 0.4) / 2.8) * pw;
    const y = py0 - (pt.goodputPct / 100) * ph;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };

  out.push(
    `<rect x="${px0}" y="${py0 - ph}" width="${pw}" height="${ph}" fill="#070c17" stroke="#1e293b"/>`,
    `<polyline fill="none" stroke="#10b981" stroke-width="2.5" points="${manifold.upCurve.map(mapPt).join(' ')}"/>`,
    `<polyline fill="none" stroke="#f43f5e" stroke-width="2.2" stroke-dasharray="6 4" points="${manifold.downCurve.map(mapPt).join(' ')}"/>`
  );

  // FinOps Summary Footer
  out.push(
    `<rect x="44" y="698" width="${W - 88}" height="254" rx="10" fill="#070c17" stroke="#1e293b"/>`,
    `<text x="68" y="742" fill="#38bdf8" font-family="ui-monospace, monospace" font-size="14" font-weight="700">SRE &amp; FINOPS BUSINESS JUSTIFICATION</text>`,
    `<text x="68" y="784" fill="#f8fafc" font-family="ui-monospace, monospace" font-size="18">Current Infra Spend: $${finops.monthlyInfraUsd.toLocaleString()}/mo   |   Brute-Force 3.4× Equivalent: $${finops.bruteForce3xMonthlyUsd.toLocaleString()}/mo</text>`,
    `<text x="68" y="824" fill="#10b981" font-family="ui-monospace, monospace" font-size="20" font-weight="700">Net Annual Resilience Engineering Value: ${formatMoneyCompact(finops.netAnnualResilienceValueUsd)}/yr   |   Live SLA Burn: $${finops.hourlySlaBurnUsd.toLocaleString()}/hr</text>`,
    `<text x="68" y="868" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="14">Active Valves Installed: ${sim.telemetry.activeValvesCount} ($0/mo Singleflight Coalescing, Decorrelated Jitter Retry Budgets, LIFO CoDel Load Shedding &amp; Adaptive Circuit Breakers)</text>`,
    `</svg>`
  );
  return out.join('\n');
}
