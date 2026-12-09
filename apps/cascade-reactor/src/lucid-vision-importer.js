/**
 * Cascade Reactor (GCP & Lucidchart Edition) — Multi-Format Lucidchart Diagram Reader
 * & Architecture Reconstructor (Raster PNG/JPEG/WebP Computer Vision, Vector PDF & SVG)
 *
 * Pure zero-dependency ES module (100% offline browser + Node 22 compatible).
 * Note: All private top-level helpers and constants are prefixed with `LV_` / `_lv`
 * for flat single-scope bundle safety in `build.mjs`.
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP } from './gcp-catalog.js';
import { createArchitectureFromSpec, NODE_CARD_H, NODE_CARD_W } from './diagram-state.js';

// ============================================================================
// 1. FUZZY KEYWORD & SYNONYM MATCHERS FOR LUCIDCHART GCP LABELS & REGIONS
// ============================================================================

const LV_SERVICE_SYNONYM_RULES = [
  // AI Accelerators (must precede generic GKE / Vertex)
  {
    id: 'gke-tpu-vllm',
    pattern: /\b(cloud\s*tpu|tpus?|gpus?|vllm|h100|a100|nvidia\s*l4|l4\s*gpu|triton)\b/i,
  },
  {
    id: 'vertex-ai',
    pattern: /\b(vertex\s*ai|vertex|gemini|model\s*garden|genai|llm|embeddings?|rag\s*agent)\b/i,
  },

  // Databases & Storage (specific engines before generic SQL)
  {
    id: 'alloydb',
    pattern: /\b(alloy\s*db|alloydb|aurora)\b/i,
  },
  {
    id: 'cloud-spanner',
    pattern: /\b(cloud\s*spanner|spanner|cockroach\s*db|cockroach|truetime)\b/i,
  },
  {
    id: 'bigquery',
    pattern: /\b(big\s*query|bigquery|bq|data\s*warehouse|snowflake|redshift)\b/i,
  },
  {
    id: 'bigtable',
    pattern: /\b(cloud\s*bigtable|bigtable|hbase|cassandra|wide[-\s]*column)\b/i,
  },
  {
    id: 'firestore',
    pattern: /\b(cloud\s*firestore|firestore|datastore|mongo\s*db|mongodb|dynamo\s*db|dynamodb|document\s*db)\b/i,
  },
  {
    id: 'cloud-storage',
    pattern: /\b(cloud\s*storage|gcs|s3|buckets?|object\s*storage|blob\s*storage|lakehouse\s*blobs?)\b/i,
  },
  {
    id: 'cloud-sql',
    pattern: /\b(cloud\s*sql|postgres(?:ql)?|mysql|mariadb|sql\s*server|pgbouncer|rds|relational\s*db)\b/i,
  },

  // Analytics & Streaming ETL
  {
    id: 'dataflow',
    pattern: /\b(cloud\s*dataflow|dataflow|apache\s*beam|beam\s*etl|streaming\s*etl)\b/i,
  },
  {
    id: 'dataproc',
    pattern: /\b(cloud\s*dataproc|dataproc|apache\s*spark|spark|flink|hadoop)\b/i,
  },

  // Caching, Messaging & Orchestration
  {
    id: 'memorystore-redis',
    pattern: /\b(memory\s*store|memorystore|redis|valkey|memcached|elasticache|vector\s*cache|in[-\s]*memory\s*cache)\b/i,
  },
  {
    id: 'cloud-tasks',
    pattern: /\b(cloud\s*tasks?|task\s*queue|cloud\s*scheduler)\b/i,
  },
  {
    id: 'eventarc',
    pattern: /\b(eventarc|cloudevents|event\s*bridge|eventbridge)\b/i,
  },
  {
    id: 'workflows',
    pattern: /\b(cloud\s*workflows?|workflows?|step\s*functions?|cloud\s*composer|airflow)\b/i,
  },
  {
    id: 'pubsub',
    pattern: /\b(cloud\s*pub\s*\/?\s*sub|pub\s*\/?\s*sub|pubsub|kafka|redpanda|rabbitmq|sqs|sns|event\s*bus|message\s*bus)\b/i,
  },

  // Security & Identity (must precede DDoS botnet so "DDoS Shield" -> cloud-armor)
  {
    id: 'cloud-armor',
    pattern: /\b(cloud\s*armor|armor|waf|web\s*application\s*firewall|ddos\s*(?:shield|protection|scrub)|owasp|recaptcha)\b/i,
  },
  {
    id: 'cloud-iap',
    pattern: /\b(cloud\s*iap|iap|identity[-\s]*aware\s*proxy|beyondcorp|zero[-\s]*trust\s*proxy)\b/i,
  },
  {
    id: 'secret-manager',
    pattern: /\b(secret\s*manager|secrets?\s*vault|secrets|hashicorp\s*vault|credential\s*vault)\b/i,
  },
  {
    id: 'cloud-kms',
    pattern: /\b(cloud\s*kms|kms|cloud\s*hsm|hsm|cmek|encryption\s*keys?)\b/i,
  },

  // Networking & Edge Delivery
  {
    id: 'cloud-cdn',
    pattern: /\b(cloud\s*cdn|media\s*cdn|cdn|edge\s*cache)\b/i,
  },
  {
    id: 'apigee-gateway',
    pattern: /\b(apigee|api\s*gateway|api\s*management|cloud\s*endpoints)\b/i,
  },
  {
    id: 'cloud-dns',
    pattern: /\b(cloud\s*dns|dns|route\s*53|anycast\s*dns)\b/i,
  },
  {
    id: 'cloud-interconnect',
    pattern: /\b(dedicated\s*interconnect|partner\s*interconnect|cloud\s*interconnect|interconnect|direct\s*connect|cloud\s*vpn|hybrid\s*vpn)\b/i,
  },
  {
    id: 'cloud-nat',
    pattern: /\b(cloud\s*nat|cloud\s*router|nat\s*gateway|egress\s*nat)\b/i,
  },
  {
    id: 'regional-nlb',
    pattern: /\b(regional\s*nlb|network\s*load\s*balancer|nlb|passthrough\s*lb|maglev|l4\s*lb)\b/i,
  },
  {
    id: 'cloud-load-balancing',
    pattern: /\b(global\s*load\s*balancer|cloud\s*load\s*balancing|application\s*load\s*balancer|load\s*balanc(?:er|ing)|alb|xlb|glb|external\s*lb|global\s*lb|anycast\s*lb|gfe|ingress|envoy|nginx|haproxy)\b/i,
  },

  // Compute & Serverless (Cloud Functions must precede Cloud Run)
  {
    id: 'cloud-functions',
    pattern: /\b(cloud\s*run\s*functions?|cloud\s*functions?|functions?|faas|lambda)\b/i,
  },
  {
    id: 'app-engine',
    pattern: /\b(app\s*engine|gae)\b/i,
  },
  {
    id: 'gke-autopilot',
    pattern: /\b(google\s*kubernetes\s*engine|gke|kubernetes|k8s|autopilot|eks|aks|pods?)\b/i,
  },
  {
    id: 'compute-engine',
    pattern: /\b(compute\s*engine|gce|managed\s*instance\s*group|instance\s*group|virtual\s*machines?|vms?|mig|ec2|[enc][23]-(?:standard|micro|medium|highcpu))\b/i,
  },
  {
    id: 'cloud-run',
    pattern: /\b(cloud\s*run|knative|serverless\s*containers?)\b/i,
  },

  // Observability & External Partners
  {
    id: 'cloud-monitoring',
    pattern: /\b(cloud\s*monitoring|cloud\s*logging|cloud\s*ops|stackdriver|prometheus|opentelemetry|observability|audit\s*logs?)\b/i,
  },
  {
    id: 'external-webhook',
    pattern: /\b(3rd[-\s]*party|third[-\s]*party|webhooks?|stripe|twilio|partner\s*api|external\s*api|saas\s*api)\b/i,
  },

  // Traffic Sources (IoT before Mobile so "IoT / Mobile" -> iot-telemetry, while "Mobile" -> end-users-web)
  {
    id: 'ddos-botnet',
    pattern: /\b(ddos|botnet|attackers?|credential\s*stuffing|attack\s*traffic)\b/i,
  },
  {
    id: 'viral-flash-crowd',
    pattern: /\b(flash[-\s]*crowd|flash[-\s]*sale|viral\s*surge)\b/i,
  },
  {
    id: 'iot-telemetry',
    pattern: /\b(iot|mqtt|device\s*telemetry|telemetry\s*stream|sensor\s*fleet|sensors?)\b/i,
  },
  {
    id: 'end-users-web',
    pattern: /\b(end\s*users?|web\s*users?|users?|clients?|mobile|browsers?|shoppers?|customers?)\b/i,
  },
];

const LV_REGION_SYNONYM_RULES = [
  { code: 'us-central1', pattern: /\b(us[-_\s]?central[-_\s]?1|usc1|iowa|council\s*bluffs)\b/i },
  { code: 'us-east4', pattern: /\b(us[-_\s]?east[-_\s]?4|use4|n\.?\s*virginia|northern\s*virginia|virginia|ashburn)\b/i },
  { code: 'us-east1', pattern: /\b(us[-_\s]?east[-_\s]?[15]|use1|s\.?\s*carolina|south\s*carolina|moncks\s*corner)\b/i },
  { code: 'us-west1', pattern: /\b(us[-_\s]?west[-_\s]?[1234]|usw1|oregon|the\s*dalles)\b/i },
  { code: 'southamerica-east1', pattern: /\b(southamerica[-_\s]?east[-_\s]?1|s[aã]o\s*paulo|brazil|latam)\b/i },
  { code: 'europe-west3', pattern: /\b(europe[-_\s]?west[-_\s]?3|eu[-_\s]?west[-_\s]?3|frankfurt|germany)\b/i },
  { code: 'europe-west4', pattern: /\b(europe[-_\s]?west[-_\s]?4|eu[-_\s]?west[-_\s]?4|netherlands|amsterdam|eemshaven)\b/i },
  { code: 'europe-west1', pattern: /\b(europe[-_\s]?west[-_\s]?[12689]|eu[-_\s]?west[-_\s]?[12]|belgium|st\.?\s*ghislain|london)\b/i },
  { code: 'me-central1', pattern: /\b(me[-_\s]?central[-_\s]?[12]|me[-_\s]?west[-_\s]?1|doha|qatar|middle\s*east)\b/i },
  { code: 'asia-south1', pattern: /\b(asia[-_\s]?south[-_\s]?[12]|mumbai|delhi|india)\b/i },
  { code: 'asia-southeast1', pattern: /\b(asia[-_\s]?southeast[-_\s]?[12]|singapore|jurong|jakarta)\b/i },
  { code: 'asia-northeast1', pattern: /\b(asia[-_\s]?northeast[-_\s]?[123]|asia[-_\s]?east[-_\s]?[12]|tokyo|osaka|japan|taiwan)\b/i },
  { code: 'australia-southeast1', pattern: /\b(australia[-_\s]?southeast[-_\s]?[12]|sydney|melbourne|australia)\b/i },
  { code: 'on-prem', pattern: /\b(on[-\s]*prem(?:ises)?|hybrid\s*dc|private\s*dc|data\s*center|datacenter|colocation)\b/i },
  { code: 'global', pattern: /\b(global\s*anycast|global\s*edge|anycast\s*edge|^global$)\b/i },
];

/**
 * Maps a real-world Lucidchart text label or synonym to an exact `GCP_SERVICE_MAP` service ID.
 * Returns `null` if the label does not match any Google Cloud service or traffic source.
 */
export function matchTextToGcpServiceId(label) {
  if (label == null) return null;
  const raw = String(label).trim();
  if (!raw) return null;

  // Ignore diagram banner headers or pure wire telemetry strings
  if (/^google\s+cloud\s+architecture\s+diagram/i.test(raw)) return null;
  if (/^live\s+demand\s*:/i.test(raw)) return null;
  if (/^\d+(?:[.,]\d+)?\s*(?:rps|ms|gb|mb|tb|kb|%)/i.test(raw)) return null;

  const directKey = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (GCP_SERVICE_MAP[directKey]) {
    return directKey;
  }

  // Normalize slashes, underscores, and punctuation to spaces while keeping hyphenated tokens searchable
  const normalized = raw.replace(/[/|_(),:;]+/g, ' ').replace(/\s+/g, ' ').trim();

  for (const rule of LV_SERVICE_SYNONYM_RULES) {
    if (rule.pattern.test(normalized) && GCP_SERVICE_MAP[rule.id]) {
      return rule.id;
    }
  }

  return null;
}

/**
 * Maps a Lucidchart region header, city/state name, or GCP region code to an exact `GCP_REGIONS` key.
 * Returns `null` if no region is recognized.
 */
export function matchTextToGcpRegionCode(label) {
  if (label == null) return null;
  const raw = String(label).trim();
  if (!raw) return null;

  const direct = raw.toLowerCase();
  if (GCP_REGIONS[direct]) return direct;

  for (const rule of LV_REGION_SYNONYM_RULES) {
    if (rule.pattern.test(raw) && GCP_REGIONS[rule.code]) {
      return rule.code;
    }
  }
  return null;
}

// ============================================================================
// 2. SHARED WORLD-SPACE NORMALIZER & VECTOR TOPOLOGY RECONSTRUCTOR
// ============================================================================

const LV_WORLD_MIN_X = 105;
const LV_WORLD_MAX_X = 1015;
const LV_WORLD_MIN_Y = 150;
const LV_WORLD_MAX_Y = 515;

function _lvClamp(val, lo, hi) {
  return Math.max(lo, Math.min(hi, val));
}

function _lvInferRegionCodeFromRgb(rgb, usedRegionCodes) {
  if (rgb && Array.isArray(rgb) && rgb.length >= 3) {
    const [r, g, b] = rgb;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const delta = maxC - minC;
    // Blue tint (#E8F0FE / #4285F4)
    if (b - r >= 6 && b >= g) {
      return usedRegionCodes.has('us-central1') ? 'us-east4' : 'us-central1';
    }
    // Green tint (#E6F4EA / #34A853)
    if (g - r >= 5 && g - b >= 3) {
      return usedRegionCodes.has('europe-west1') ? 'europe-west3' : 'europe-west1';
    }
    // Amber / Yellow tint (#FEF7E0 / #F9AB00)
    if (r - b >= 8 && g - b >= 5) {
      return usedRegionCodes.has('asia-southeast1') ? 'asia-northeast1' : 'asia-southeast1';
    }
    // Neutral Gray tint (#F1F3F4 / #5F6368)
    if (delta <= 8 && maxC < 246) {
      return 'on-prem';
    }
  }
  const defaults = ['us-central1', 'europe-west1', 'asia-southeast1', 'us-east4'];
  for (const code of defaults) {
    if (!usedRegionCodes.has(code)) return code;
  }
  return 'us-central1';
}

function _lvCleanDisplayLabel(rawText, serviceId) {
  const svc = GCP_SERVICE_MAP[serviceId];
  if (!rawText) return svc?.shortName || serviceId;
  const lines = String(rawText)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^\d+\s*rps\b/i.test(s) && !/^live\s+demand/i.test(s));
  if (lines.length === 0) return svc?.shortName || serviceId;
  const primary = lines[0].replace(/\s+/g, ' ').trim();
  if (primary.length >= 2 && primary.length <= 34) return primary;
  return svc?.shortName || primary.slice(0, 32);
}

function _lvPointToRectBorderDist(px, py, rect) {
  const insideX = px >= rect.x && px <= rect.x + rect.width;
  const insideY = py >= rect.y && py <= rect.y + rect.height;
  if (insideX && insideY) {
    return Math.min(
      px - rect.x,
      rect.x + rect.width - px,
      py - rect.y,
      rect.y + rect.height - py
    );
  }
  const dx = px < rect.x ? rect.x - px : px > rect.x + rect.width ? px - (rect.x + rect.width) : 0;
  const dy = py < rect.y ? rect.y - py : py > rect.y + rect.height ? py - (rect.y + rect.height) : 0;
  return Math.hypot(dx, dy);
}

/**
 * Reconstructs `{ spec, detectedNodes, detectedRegions, detectedEdges, confidence }`
 * from extracted 2D vector primitives (`rects`, `texts`, `polylines`) in top-down page space.
 */
function _lvReconstructFromVectorPrimitives({
  rects,
  texts,
  polylines,
  pageW,
  pageH,
  diagramId,
  diagramName,
}) {
  // Filter out full-canvas background frames and ultra-thin decorative accent bars
  const validRects = rects.filter((r) => {
    if (r.width < 16 || r.height < 14) return false;
    if (r.width > pageW * 0.88 && r.height > pageH * 0.86) return false;
    return true;
  });

  // 1. Separate large enclosing Region Containers from smaller Node Card rectangles
  const candidateRegions = [];
  const candidateCards = [];

  for (const r of validRects) {
    const innerSmallRects = validRects.filter(
      (other) =>
        other !== r &&
        other.width < r.width * 0.82 &&
        other.height < r.height * 0.82 &&
        other.x + other.width * 0.5 >= r.x &&
        other.x + other.width * 0.5 <= r.x + r.width &&
        other.y + other.height * 0.5 >= r.y &&
        other.y + other.height * 0.5 <= r.y + r.height
    );
    const isLargeBox =
      (r.width >= 195 && r.height >= 125) ||
      (r.width >= pageW * 0.22 && r.height >= pageH * 0.22) ||
      Boolean(r.isDashed && r.width >= 170 && r.height >= 110);

    if (innerSmallRects.length >= 1 && (r.width >= 165 || isLargeBox)) {
      candidateRegions.push(r);
    } else if (isLargeBox && r.width > 215 && r.height > 135) {
      candidateRegions.push(r);
    } else {
      candidateCards.push(r);
    }
  }

  // Deduplicate nested card rects (e.g. an inner icon badge inside a node card)
  const cardRects = candidateCards.filter(
    (c) =>
      !candidateCards.some(
        (outer) =>
          outer !== c &&
          outer.width * outer.height > c.width * c.height * 1.15 &&
          c.x + c.width * 0.5 >= outer.x - 4 &&
          c.x + c.width * 0.5 <= outer.x + outer.width + 4 &&
          c.y + c.height * 0.5 >= outer.y - 4 &&
          c.y + c.height * 0.5 <= outer.y + outer.height + 4
      )
  );

  // Clean & filter raw text items (ignore diagram banner titles & pure RPS wire labels)
  const cleanTexts = texts
    .map((t) => ({
      ...t,
      text: String(t.text || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((t) => {
      if (!t.text) return false;
      if (/^google\s+cloud\s+architecture\s+diagram/i.test(t.text)) return false;
      if (/^live\s+demand\s*:/i.test(t.text)) return false;
      return true;
    });

  const consumedTextIdx = new Set();
  const usedRegionCodes = new Set();
  const rawRegions = [];

  // 2. Match header text to Region Container rectangles
  candidateRegions.sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < candidateRegions.length; i++) {
    const r = candidateRegions[i];
    let headerText = '';
    let matchedCode = null;

    for (let ti = 0; ti < cleanTexts.length; ti++) {
      if (consumedTextIdx.has(ti)) continue;
      const t = cleanTexts[ti];
      const insideX = t.x >= r.x - 10 && t.x <= r.x + r.width + 10;
      const nearTop = t.y >= r.y - 16 && t.y <= r.y + Math.min(54, r.height * 0.34);
      if (!insideX || !nearTop) continue;

      // Do not steal a text item that sits directly inside a child card rectangle
      const insideCard = cardRects.some(
        (c) =>
          t.x >= c.x - 4 &&
          t.x <= c.x + c.width + 4 &&
          t.y >= c.y - 6 &&
          t.y <= c.y + c.height + 10
      );
      if (insideCard) continue;

      const regCode = matchTextToGcpRegionCode(t.text);
      const svcId = matchTextToGcpServiceId(t.text);
      if (regCode || !svcId) {
        consumedTextIdx.add(ti);
        headerText = headerText ? `${headerText} ${t.text}` : t.text;
        if (regCode && !matchedCode) matchedCode = regCode;
      }
    }

    const regionCode =
      matchedCode ||
      matchTextToGcpRegionCode(headerText) ||
      _lvInferRegionCodeFromRgb(r.fillRgb || r.strokeRgb, usedRegionCodes);

    usedRegionCodes.add(regionCode);
    const cleanTitle =
      headerText.replace(/\s*—\s*OUTAGE\s*$/i, '').trim() ||
      GCP_REGIONS[regionCode]?.shortLabel ||
      regionCode;

    rawRegions.push({
      id: `lv_reg_${i + 1}`,
      regionCode: regionCode === 'global' ? 'us-central1' : regionCode,
      title: cleanTitle,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
    });
  }

  // 3. Assign each remaining text item to its single best-fitting Node Card rectangle
  // so adjacent cards never steal each other's interior labels!
  cardRects.sort((a, b) => a.x - b.x || a.y - b.y);
  const attachedByCard = cardRects.map(() => []);

  for (let ti = 0; ti < cleanTexts.length; ti++) {
    if (consumedTextIdx.has(ti)) continue;
    const t = cleanTexts[ti];
    let bestCardIdx = -1;
    let bestScore = Infinity;

    for (let ci = 0; ci < cardRects.length; ci++) {
      const c = cardRects[ci];
      const padBottom = c.height <= 56 ? 26 : 8;
      if (
        t.x >= c.x - 6 &&
        t.x <= c.x + c.width + 8 &&
        t.y >= c.y - 8 &&
        t.y <= c.y + c.height + padBottom
      ) {
        const strictlyInside =
          t.x >= c.x && t.x <= c.x + c.width && t.y >= c.y && t.y <= c.y + c.height;
        const centerDist = Math.hypot(
          t.x - (c.x + c.width * 0.35),
          t.y - (c.y + c.height * 0.5)
        );
        const score = (strictlyInside ? 0 : 200) + centerDist;
        if (score < bestScore) {
          bestScore = score;
          bestCardIdx = ci;
        }
      }
    }

    if (bestCardIdx >= 0) {
      attachedByCard[bestCardIdx].push({ ti, t });
    }
  }

  const rawNodes = [];

  for (let ci = 0; ci < cardRects.length; ci++) {
    const c = cardRects[ci];
    const attached = attachedByCard[ci];

    attached.sort((a, b) => a.t.y - b.t.y || a.t.x - b.t.x);
    let matchedServiceId = null;
    let bestLabel = '';

    for (const item of attached) {
      const sid = matchTextToGcpServiceId(item.t.text);
      if (sid && !matchedServiceId) {
        matchedServiceId = sid;
        bestLabel = item.t.text;
      }
    }

    const combinedText = attached.map((a) => a.t.text).join('\n');
    if (!matchedServiceId && combinedText) {
      matchedServiceId = matchTextToGcpServiceId(combinedText);
    }

    if (!matchedServiceId) {
      // Only treat as a standalone region rectangle if none of its lines looks like a card SKU/cost line
      const looksLikeCardMetrics = /\b(?:rps|ms|\$\d+\/mo|vcpu|gib)\b/i.test(combinedText);
      if (!looksLikeCardMetrics && combinedText && matchTextToGcpRegionCode(combinedText) && c.width >= 200) {
        const rc = matchTextToGcpRegionCode(combinedText);
        for (const a of attached) consumedTextIdx.add(a.ti);
        rawRegions.push({
          id: `lv_reg_${rawRegions.length + 1}`,
          regionCode: rc === 'global' ? 'us-central1' : rc,
          title: GCP_REGIONS[rc]?.shortLabel || rc,
          x: c.x,
          y: c.y,
          width: Math.max(c.width, 220),
          height: Math.max(c.height, 150),
        });
        continue;
      }
      if (!combinedText) continue;
      if (/^\d+(?:[.,]\d+)?\s*(?:rps|ms)\s*$/i.test(combinedText)) continue;
      matchedServiceId = 'cloud-run';
    }

    for (const a of attached) consumedTextIdx.add(a.ti);

    rawNodes.push({
      id: `lv_node_${rawNodes.length + 1}`,
      serviceId: matchedServiceId,
      label: _lvCleanDisplayLabel(bestLabel || combinedText, matchedServiceId),
      cx: c.x + c.width * 0.5,
      cy: c.y + c.height * 0.5,
      box: { x: c.x, y: c.y, width: c.width, height: c.height },
      confidence: 0.94,
    });
  }

  // 4. Cluster remaining unconsumed text items (for borderless/icon-free PDF/SVG text labels)
  const leftoverTexts = [];
  for (let ti = 0; ti < cleanTexts.length; ti++) {
    if (!consumedTextIdx.has(ti)) leftoverTexts.push(cleanTexts[ti]);
  }
  leftoverTexts.sort((a, b) => a.y - b.y || a.x - b.x);

  const textClusters = [];
  for (const t of leftoverTexts) {
    let merged = null;
    for (const cl of textClusters) {
      const dy = Math.abs(t.y - cl.lastY);
      const dx = Math.abs(t.x - cl.cx);
      if (dy <= 24 && dx <= 88) {
        merged = cl;
        break;
      }
    }
    if (merged) {
      merged.lines.push(t.text);
      merged.lastY = t.y;
      merged.minX = Math.min(merged.minX, t.x);
      merged.maxX = Math.max(merged.maxX, t.x + t.text.length * 6.5);
      merged.minY = Math.min(merged.minY, t.y - 10);
      merged.maxY = Math.max(merged.maxY, t.y + 8);
    } else {
      const estW = Math.max(64, Math.min(180, t.text.length * 7.2));
      textClusters.push({
        lines: [t.text],
        cx: t.x,
        lastY: t.y,
        minX: t.x - 6,
        maxX: t.x + estW,
        minY: t.y - 14,
        maxY: t.y + 10,
      });
    }
  }

  for (const cl of textClusters) {
    const joined = cl.lines.join(' ');
    const svcId = matchTextToGcpServiceId(joined);
    const regCode = matchTextToGcpRegionCode(joined);

    if (svcId) {
      const bw = Math.max(76, cl.maxX - cl.minX);
      const bh = Math.max(36, cl.maxY - cl.minY);
      const bx = cl.minX;
      const by = cl.minY;
      rawNodes.push({
        id: `lv_node_${rawNodes.length + 1}`,
        serviceId: svcId,
        label: _lvCleanDisplayLabel(cl.lines[0], svcId),
        cx: bx + bw * 0.5,
        cy: by + bh * 0.5,
        box: { x: bx, y: by, width: bw, height: bh },
        confidence: 0.86,
      });
    } else if (regCode && regCode !== 'global' && rawRegions.every((r) => r.regionCode !== regCode)) {
      rawRegions.push({
        id: `lv_reg_${rawRegions.length + 1}`,
        regionCode: regCode,
        title: GCP_REGIONS[regCode]?.shortLabel || regCode,
        x: Math.max(20, cl.minX - 24),
        y: Math.max(20, cl.minY - 12),
        width: 280,
        height: 200,
      });
    }
  }

  // 5. Assign region membership in source space
  for (const node of rawNodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId];
    if (svc?.isGlobalService) {
      node.region = 'global';
      node.enclosingRegionId = null;
      continue;
    }
    let enclosing = null;
    for (const reg of rawRegions) {
      if (
        node.cx >= reg.x - 8 &&
        node.cx <= reg.x + reg.width + 8 &&
        node.cy >= reg.y - 8 &&
        node.cy <= reg.y + reg.height + 8
      ) {
        enclosing = reg;
        break;
      }
    }
    if (enclosing) {
      node.region = enclosing.regionCode;
      node.enclosingRegionId = enclosing.id;
    } else {
      node.region = rawRegions[0]?.regionCode || svc?.defaultRegion || 'us-central1';
      node.enclosingRegionId = null;
    }
  }

  // 6. Infer directed edges from vector polylines connecting node bounding-box borders
  const rawEdges = [];
  const edgePairSet = new Set();
  const snapThreshold = Math.max(46, Math.min(pageW, pageH) * 0.085);

  for (const pl of polylines) {
    if (!pl.points || pl.points.length < 2) continue;
    const pStart = pl.points[0];
    const pEnd = pl.points[pl.points.length - 1];
    if (Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 3.5) continue;

    let startNode = null;
    let startDist = Infinity;
    let endNode = null;
    let endDist = Infinity;

    for (const n of rawNodes) {
      const d1 = _lvPointToRectBorderDist(pStart.x, pStart.y, n.box);
      if (d1 < startDist) {
        startDist = d1;
        startNode = n;
      }
      const d2 = _lvPointToRectBorderDist(pEnd.x, pEnd.y, n.box);
      if (d2 < endDist) {
        endDist = d2;
        endNode = n;
      }
    }

    if (
      startNode &&
      endNode &&
      startNode.id !== endNode.id &&
      startDist <= snapThreshold &&
      endDist <= snapThreshold
    ) {
      let fromNode = startNode;
      let toNode = endNode;
      const fromSvc = GCP_SERVICE_MAP[fromNode.serviceId];
      const toSvc = GCP_SERVICE_MAP[toNode.serviceId];

      // Never point an edge backward INTO a pure traffic generator source
      if (
        (toSvc?.behavior === 'SOURCE_CLEAN' || toSvc?.behavior === 'SOURCE_DDOS') &&
        fromSvc?.behavior !== 'SOURCE_CLEAN' &&
        fromSvc?.behavior !== 'SOURCE_DDOS'
      ) {
        fromNode = endNode;
        toNode = startNode;
      }

      const key = `${fromNode.id}->${toNode.id}`;
      const revKey = `${toNode.id}->${fromNode.id}`;
      if (!edgePairSet.has(key) && !edgePairSet.has(revKey)) {
        edgePairSet.add(key);
        rawEdges.push({
          id: `lv_edge_${rawEdges.length + 1}`,
          from: fromNode.id,
          to: toNode.id,
          inferred: false,
        });
      }
    }
  }

  return _lvNormalizeAndBuildSpec({
    rawRegions,
    rawNodes,
    rawEdges,
    diagramId,
    diagramName,
    baseConfidence: rawNodes.length >= 2 ? (rawEdges.length > 0 ? 0.93 : 0.82) : 0.45,
  });
}

/**
 * Normalizes source-space nodes & region containers onto Cascade Reactor world coordinates
 * (`x: 100..1020`, `y: 140..520`), completes topological fallback wiring for isolated nodes,
 * ensures at least one live traffic pump source exists, and compiles `spec`.
 */
function _lvNormalizeAndBuildSpec({
  rawRegions,
  rawNodes,
  rawEdges,
  diagramId = 'imported-lucid-gcp',
  diagramName = 'Imported Lucidchart GCP Architecture',
  baseConfidence = 0.88,
}) {
  if (rawNodes.length === 0) {
    const emptySpec = {
      id: diagramId,
      name: diagramName,
      regions: [],
      nodes: [],
      edges: [],
    };
    return {
      spec: emptySpec,
      detectedNodes: [],
      detectedRegions: [],
      detectedEdges: [],
      confidence: 0,
    };
  }

  // 1. Compute bounding envelope across all detected nodes & region boxes
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of rawNodes) {
    minX = Math.min(minX, n.cx);
    maxX = Math.max(maxX, n.cx);
    minY = Math.min(minY, n.cy);
    maxY = Math.max(maxY, n.cy);
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);

  const hasSourceAlready = rawNodes.some((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS';
  });

  const targetMinX = hasSourceAlready ? LV_WORLD_MIN_X : 265;
  const targetMaxX = rawNodes.length === 1 ? (targetMinX + LV_WORLD_MAX_X) * 0.5 : LV_WORLD_MAX_X;
  const targetMinY = rawNodes.length <= 2 && spanY < 30 ? 320 : LV_WORLD_MIN_Y + 25;
  const targetMaxY = rawNodes.length <= 2 && spanY < 30 ? 340 : LV_WORLD_MAX_Y - 25;

  const mapX = (sx) =>
    spanX < 8
      ? Math.round((targetMinX + targetMaxX) * 0.5)
      : Math.round(
          _lvClamp(
            targetMinX + ((sx - minX) / spanX) * (targetMaxX - targetMinX),
            LV_WORLD_MIN_X - 5,
            LV_WORLD_MAX_X + 5
          )
        );

  const mapY = (sy) =>
    spanY < 8
      ? 330
      : Math.round(
          _lvClamp(
            targetMinY + ((sy - minY) / spanY) * (targetMaxY - targetMinY),
            LV_WORLD_MIN_Y - 10,
            LV_WORLD_MAX_Y + 10
          )
        );

  const scaleX = spanX < 8 ? 1 : (targetMaxX - targetMinX) / spanX;
  const scaleY = spanY < 8 ? 1 : (targetMaxY - targetMinY) / spanY;

  const detectedNodes = rawNodes.map((n) => ({
    id: n.id,
    serviceId: n.serviceId,
    label: n.label,
    x: mapX(n.cx),
    y: mapY(n.cy),
    region: n.region || 'us-central1',
    confidence: Number((n.confidence ?? baseConfidence).toFixed(2)),
    _enclosingRegionId: n.enclosingRegionId || null,
  }));

  // Light card de-overlap pass for nodes mapped to nearly identical positions
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < detectedNodes.length; i++) {
      for (let j = i + 1; j < detectedNodes.length; j++) {
        const a = detectedNodes[i];
        const b = detectedNodes[j];
        const dx = Math.abs(a.x - b.x);
        const dy = Math.abs(a.y - b.y);
        if (dx < 155 && dy < 92) {
          if (dy >= dx * 0.35) {
            const midY = (a.y + b.y) * 0.5;
            if (a.y <= b.y) {
              a.y = Math.round(_lvClamp(midY - 52, 130, 535));
              b.y = Math.round(_lvClamp(midY + 52, 130, 535));
            } else {
              b.y = Math.round(_lvClamp(midY - 52, 130, 535));
              a.y = Math.round(_lvClamp(midY + 52, 130, 535));
            }
          } else {
            const midX = (a.x + b.x) * 0.5;
            if (a.x <= b.x) {
              a.x = Math.round(_lvClamp(midX - 95, 95, 1030));
              b.x = Math.round(_lvClamp(midX + 95, 95, 1030));
            } else {
              b.x = Math.round(_lvClamp(midX - 95, 95, 1030));
              a.x = Math.round(_lvClamp(midX + 95, 95, 1030));
            }
          }
        }
      }
    }
  }

  // 2. Map & fit Region Swimlane Containers around their enclosed world-space nodes
  const detectedRegions = rawRegions.map((reg) => {
    const members = detectedNodes.filter((n) => n._enclosingRegionId === reg.id);
    let rx = Math.round(mapX(reg.x) - 30);
    let ry = Math.round(mapY(reg.y) - 36);
    let rw = Math.round(Math.max(240, reg.width * scaleX));
    let rh = Math.round(Math.max(180, reg.height * scaleY));

    if (members.length > 0) {
      const mMinX = Math.min(...members.map((m) => m.x - NODE_CARD_W * 0.5)) - 28;
      const mMaxX = Math.max(...members.map((m) => m.x + NODE_CARD_W * 0.5)) + 28;
      const mMinY = Math.min(...members.map((m) => m.y - NODE_CARD_H * 0.5)) - 42;
      const mMaxY = Math.max(...members.map((m) => m.y + NODE_CARD_H * 0.5)) + 26;
      rx = Math.round(mMinX);
      ry = Math.round(mMinY);
      rw = Math.round(Math.max(240, mMaxX - mMinX));
      rh = Math.round(Math.max(180, mMaxY - mMinY));
    } else {
      rx = _lvClamp(rx, 80, 820);
      ry = _lvClamp(ry, 85, 420);
      rw = _lvClamp(rw, 240, 760);
      rh = _lvClamp(rh, 180, 440);
    }

    return {
      id: reg.id,
      regionCode: GCP_REGIONS[reg.regionCode] ? reg.regionCode : 'us-central1',
      title: reg.title || GCP_REGIONS[reg.regionCode]?.shortLabel || 'us-central1',
      x: rx,
      y: ry,
      width: rw,
      height: rh,
    };
  });

  // 3. Topological fallback wiring ONLY when edges are missing or a node is isolated
  const detectedEdges = rawEdges.map((e) => ({ ...e }));
  const edgeKeys = new Set(detectedEdges.map((e) => `${e.from}->${e.to}`));

  const addFallbackEdge = (fromId, toId) => {
    if (!fromId || !toId || fromId === toId) return;
    const k = `${fromId}->${toId}`;
    const rk = `${toId}->${fromId}`;
    if (edgeKeys.has(k) || edgeKeys.has(rk)) return;
    edgeKeys.add(k);
    detectedEdges.push({
      id: `lv_edge_${detectedEdges.length + 1}`,
      from: fromId,
      to: toId,
      inferred: true,
    });
  };

  // Group nodes into left-to-right topological columns
  const sortedByX = [...detectedNodes].sort((a, b) => a.x - b.x || a.y - b.y);
  const columns = [];
  for (const n of sortedByX) {
    const lastCol = columns[columns.length - 1];
    if (lastCol && Math.abs(n.x - lastCol.avgX) <= 105) {
      lastCol.nodes.push(n);
      lastCol.avgX = lastCol.nodes.reduce((s, item) => s + item.x, 0) / lastCol.nodes.length;
    } else {
      columns.push({ avgX: n.x, nodes: [n] });
    }
  }

  if (detectedEdges.length === 0 && columns.length >= 2) {
    for (let c = 0; c < columns.length - 1; c++) {
      for (const up of columns[c].nodes) {
        for (const down of columns[c + 1].nodes) {
          addFallbackEdge(up.id, down.id);
        }
      }
    }
  } else if (detectedNodes.length >= 2) {
    // Wire only isolated nodes (0 incoming and 0 outgoing edges) to nearest rank neighbor
    const degreeOf = (id) =>
      detectedEdges.reduce((cnt, e) => cnt + (e.from === id || e.to === id ? 1 : 0), 0);

    for (let ci = 0; ci < columns.length; ci++) {
      for (const n of columns[ci].nodes) {
        if (degreeOf(n.id) > 0) continue;
        if (ci > 0) {
          const prev = [...columns[ci - 1].nodes].sort(
            (a, b) => Math.abs(a.y - n.y) - Math.abs(b.y - n.y)
          )[0];
          if (prev) addFallbackEdge(prev.id, n.id);
        }
        if (ci < columns.length - 1) {
          const next = [...columns[ci + 1].nodes].sort(
            (a, b) => Math.abs(a.y - n.y) - Math.abs(b.y - n.y)
          )[0];
          if (next) addFallbackEdge(n.id, next.id);
        }
        if (degreeOf(n.id) === 0 && sortedByX[0].id !== n.id) {
          addFallbackEdge(sortedByX[0].id, n.id);
        }
      }
    }
  }

  // Ensure any detected source node with 0 outgoing wires connects to leftmost entry nodes
  const inDeg = Object.fromEntries(detectedNodes.map((n) => [n.id, 0]));
  const outDeg = Object.fromEntries(detectedNodes.map((n) => [n.id, 0]));
  for (const e of detectedEdges) {
    if (inDeg[e.to] !== undefined) inDeg[e.to]++;
    if (outDeg[e.from] !== undefined) outDeg[e.from]++;
  }

  const sourceNodes = detectedNodes.filter((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS';
  });
  const nonSourceEntries = detectedNodes.filter((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return b !== 'SOURCE_CLEAN' && b !== 'SOURCE_DDOS' && inDeg[n.id] === 0;
  });

  if (sourceNodes.length > 0) {
    for (const src of sourceNodes) {
      if (outDeg[src.id] === 0) {
        const targets =
          nonSourceEntries.length > 0
            ? nonSourceEntries
            : sortedByX.filter((n) => n.id !== src.id).slice(0, 1);
        for (const t of targets) addFallbackEdge(src.id, t.id);
      }
    }
  } else {
    // Synthesize a live traffic source if the diagram began at Load Balancer / API Gateway / Compute
    const targets = nonSourceEntries.length > 0 ? nonSourceEntries : [sortedByX[0]];
    const avgY = Math.round(targets.reduce((s, t) => s + t.y, 0) / targets.length);
    const autoSrcId = 'lv_users_auto';
    detectedNodes.unshift({
      id: autoSrcId,
      serviceId: 'end-users-web',
      label: 'Live Web Users',
      x: LV_WORLD_MIN_X,
      y: _lvClamp(avgY, LV_WORLD_MIN_Y, LV_WORLD_MAX_Y),
      region: 'global',
      confidence: 0.9,
      _enclosingRegionId: null,
    });
    for (const t of targets) {
      addFallbackEdge(autoSrcId, t.id);
    }
  }

  // Strip internal helper key from public `detectedNodes` & `spec.nodes`
  const publicNodes = detectedNodes.map((n) => {
    const svc = GCP_SERVICE_MAP[n.serviceId];
    const isSource = svc?.behavior === 'SOURCE_CLEAN' || svc?.behavior === 'SOURCE_DDOS';
    const rec = {
      id: n.id,
      serviceId: n.serviceId,
      label: n.label,
      x: n.x,
      y: n.y,
      region: svc?.isGlobalService ? 'global' : n.region,
      confidence: n.confidence,
    };
    if (isSource) {
      rec.pumpRps = svc.defaultPumpRps || 2200;
    }
    return rec;
  });

  const spec = {
    id: diagramId,
    name: diagramName,
    regions: detectedRegions.map((r) => ({ ...r })),
    nodes: publicNodes.map(({ confidence: _c, ...nodeSpec }) => nodeSpec),
    edges: detectedEdges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
    })),
  };

  return {
    spec,
    detectedNodes: publicNodes,
    detectedRegions,
    detectedEdges,
    confidence: Number(_lvClamp(baseConfidence, 0.1, 0.99).toFixed(2)),
  };
}

// ============================================================================
// 3. PURE-JS VECTOR PDF & FLATEDECODE / DCTDECODE ARCHITECTURE EXTRACTOR
// ============================================================================

function _lvBytesToLatin1(uint8) {
  const CHUNK = 16384;
  let out = '';
  for (let i = 0; i < uint8.length; i += CHUNK) {
    const slice = uint8.subarray(i, Math.min(uint8.length, i + CHUNK));
    out += String.fromCharCode.apply(null, slice);
  }
  return out;
}

async function _lvTryDecompressFormat(bytes, format) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const readPromise = new Response(ds.readable).arrayBuffer();
    try {
      await writer.write(bytes);
      await writer.close();
      const buf = await readPromise;
      return new Uint8Array(buf);
    } catch {
      await readPromise.catch(() => {});
      try {
        await writer.abort();
      } catch {
        // Ignore secondary abort errors
      }
      return null;
    }
  } catch {
    return null;
  }
}

async function _lvInflatePdfStream(rawBytes) {
  if (!rawBytes || rawBytes.length === 0) return null;

  // Trim trailing CR/LF/whitespace that PDF writers often place before `endstream`
  let end = rawBytes.length;
  while (end > 0 && (rawBytes[end - 1] === 10 || rawBytes[end - 1] === 13 || rawBytes[end - 1] === 32)) {
    end--;
  }
  const candidates = end > 0 && end !== rawBytes.length ? [rawBytes, rawBytes.subarray(0, end)] : [rawBytes];

  for (const slice of candidates) {
    const zlibOut = await _lvTryDecompressFormat(slice, 'deflate');
    if (zlibOut && zlibOut.length > 0) return zlibOut;
  }
  for (const slice of candidates) {
    const rawOut = await _lvTryDecompressFormat(slice, 'deflate-raw');
    if (rawOut && rawOut.length > 0) return rawOut;
  }
  return null;
}

function _lvDecodePdfLiteralString(inner) {
  const bytes = [];
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next >= '0' && next <= '7') {
        let oct = next;
        let adv = 2;
        if (i + 2 < inner.length && inner[i + 2] >= '0' && inner[i + 2] <= '7') {
          oct += inner[i + 2];
          adv++;
          if (i + 3 < inner.length && inner[i + 3] >= '0' && inner[i + 3] <= '7') {
            oct += inner[i + 3];
            adv++;
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        i += adv;
        continue;
      }
      if (next === 'n') bytes.push(10);
      else if (next === 'r') bytes.push(13);
      else if (next === 't') bytes.push(9);
      else if (next === 'b') bytes.push(8);
      else if (next === 'f') bytes.push(12);
      else if (next === '\n' || next === '\r') {
        // Line continuation escape
        if (next === '\r' && inner[i + 2] === '\n') i++;
      } else {
        bytes.push(next.charCodeAt(0) & 0xff);
      }
      i += 2;
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
      i++;
    }
  }

  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let u16 = '';
    for (let j = 2; j + 1 < bytes.length; j += 2) {
      u16 += String.fromCharCode((bytes[j] << 8) | bytes[j + 1]);
    }
    return u16;
  }
  return String.fromCharCode.apply(null, bytes);
}

function _lvDecodePdfHexString(hexRaw) {
  let clean = hexRaw.replace(/\s+/g, '');
  if (clean.length === 0) return '';
  if (clean.length % 2 === 1) clean += '0';
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const val = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    bytes[i] = Number.isNaN(val) ? 32 : val;
  }

  // UTF-16BE with BOM (FEFF)
  if (bytes.length >= 4 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }

  // UTF-16BE without BOM (common 2-byte glyph encoding `<0043006C006F...>`)
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    let zeroHighCount = 0;
    const pairs = bytes.length / 2;
    for (let i = 0; i < bytes.length; i += 2) {
      if (bytes[i] === 0 && bytes[i + 1] >= 0x20 && bytes[i + 1] <= 0x7e) zeroHighCount++;
    }
    if (zeroHighCount >= Math.ceil(pairs * 0.7)) {
      let out = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      }
      return out;
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return _lvBytesToLatin1(bytes);
  }
}

function _lvMultiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function _lvApplyMatrix(pt, m) {
  return {
    x: pt.x * m[0] + pt.y * m[2] + m[4],
    y: pt.x * m[1] + pt.y * m[3] + m[5],
  };
}

function _lvTokenizePdfContent(content) {
  const tokens = [];
  let i = 0;
  const n = content.length;

  while (i < n) {
    const ch = content[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
      i++;
      continue;
    }

    // Comment
    if (ch === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
      continue;
    }

    // Literal string (...) with balanced nested parentheses
    if (ch === '(') {
      let depth = 1;
      i++;
      let start = i;
      let buf = '';
      while (i < n && depth > 0) {
        const c = content[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            buf = content.slice(start, i);
            i++;
            break;
          }
        }
        i++;
      }
      tokens.push({ type: 'str', value: _lvDecodePdfLiteralString(buf) });
      continue;
    }

    // Dictionary << ... >> or Hex string < ... >
    if (ch === '<') {
      if (content[i + 1] === '<') {
        tokens.push({ type: 'op', value: '<<' });
        i += 2;
        continue;
      }
      i++;
      const start = i;
      while (i < n && content[i] !== '>') i++;
      const hex = content.slice(start, i);
      if (i < n && content[i] === '>') i++;
      tokens.push({ type: 'str', value: _lvDecodePdfHexString(hex) });
      continue;
    }

    if (ch === '>' && content[i + 1] === '>') {
      tokens.push({ type: 'op', value: '>>' });
      i += 2;
      continue;
    }

    // Array [ ... ]
    if (ch === '[') {
      tokens.push({ type: 'arr_start' });
      i++;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'arr_end' });
      i++;
      continue;
    }

    // Name /Foo
    if (ch === '/') {
      const start = i;
      i++;
      while (i < n && !/[\s()<>[\]{}/%]/.test(content[i])) i++;
      tokens.push({ type: 'name', value: content.slice(start, i) });
      continue;
    }

    // Number or Operator
    const start = i;
    if (ch === '\'' || ch === '"') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    while (i < n && !/[\s()<>[\]{}/%'"]/.test(content[i])) i++;
    const word = content.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ type: 'num', value: Number(word) });
    } else {
      tokens.push({ type: 'op', value: word });
    }
  }

  return tokens;
}

function _lvExtractPdfPrimitives(content, pageW, pageH) {
  const tokens = _lvTokenizePdfContent(content);
  const rects = [];
  const texts = [];
  const polylines = [];

  let ctm = [1, 0, 0, 1, 0, 0];
  let fillRgb = null;
  let strokeRgb = null;
  let isDashed = false;
  const stateStack = [];

  let inText = false;
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 14;
  let fontSize = 12;

  let currentSubpath = null;
  let pendingSubpaths = [];
  let pendingRectsInPath = [];

  const operands = [];
  let arrStack = null;

  const toScreenPt = (px, py) => {
    const world = _lvApplyMatrix({ x: px, y: py }, ctm);
    return { x: world.x, y: pageH - world.y };
  };

  const emitText = (txt) => {
    const cleaned = String(txt || '').replace(/\0/g, '').trim();
    if (!cleaned) return;
    const combined = _lvMultiplyMatrix(tm, ctm);
    const tx = combined[4];
    const ty = pageH - combined[5];
    const scaledFont = Math.max(8, Math.hypot(combined[0], combined[1]) * fontSize || fontSize);
    texts.push({ x: tx, y: ty, text: cleaned, fontSize: scaledFont });
  };

  for (const tok of tokens) {
    if (tok.type === 'arr_start') {
      arrStack = [];
      continue;
    }
    if (tok.type === 'arr_end') {
      operands.push({ type: 'array', value: arrStack || [] });
      arrStack = null;
      continue;
    }
    if (arrStack !== null) {
      arrStack.push(tok);
      continue;
    }
    if (tok.type !== 'op') {
      operands.push(tok);
      continue;
    }

    const op = tok.value;
    const nums = () => operands.filter((o) => o.type === 'num').map((o) => o.value);

    switch (op) {
      case 'q':
        stateStack.push({ ctm: [...ctm], fillRgb, strokeRgb, isDashed });
        break;
      case 'Q': {
        const prev = stateStack.pop();
        if (prev) {
          ctm = prev.ctm;
          fillRgb = prev.fillRgb;
          strokeRgb = prev.strokeRgb;
          isDashed = prev.isDashed;
        }
        break;
      }
      case 'cm': {
        const v = nums();
        if (v.length >= 6) {
          ctm = _lvMultiplyMatrix(v.slice(-6), ctm);
        }
        break;
      }
      case 'rg': {
        const v = nums();
        if (v.length >= 3) {
          const [r, g, b] = v.slice(-3);
          fillRgb = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
        }
        break;
      }
      case 'RG': {
        const v = nums();
        if (v.length >= 3) {
          const [r, g, b] = v.slice(-3);
          strokeRgb = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
        }
        break;
      }
      case 'g': {
        const v = nums();
        if (v.length >= 1) {
          const gray = Math.round(v[v.length - 1] * 255);
          fillRgb = [gray, gray, gray];
        }
        break;
      }
      case 'G': {
        const v = nums();
        if (v.length >= 1) {
          const gray = Math.round(v[v.length - 1] * 255);
          strokeRgb = [gray, gray, gray];
        }
        break;
      }
      case 'd': {
        const arr = operands.find((o) => o.type === 'array');
        isDashed = Boolean(arr && arr.value.some((x) => x.type === 'num' && x.value > 0));
        break;
      }
      case 're': {
        const v = nums();
        if (v.length >= 4) {
          const [rx, ry, rw, rh] = v.slice(-4);
          const p1 = toScreenPt(rx, ry);
          const p2 = toScreenPt(rx + rw, ry + rh);
          const x = Math.min(p1.x, p2.x);
          const y = Math.min(p1.y, p2.y);
          const width = Math.abs(p2.x - p1.x);
          const height = Math.abs(p2.y - p1.y);
          pendingRectsInPath.push({ x, y, width, height, fillRgb, strokeRgb, isDashed });
        }
        break;
      }
      case 'm': {
        const v = nums();
        if (v.length >= 2) {
          if (currentSubpath && currentSubpath.points.length >= 2) {
            pendingSubpaths.push(currentSubpath);
          }
          const pt = toScreenPt(v[v.length - 2], v[v.length - 1]);
          currentSubpath = { points: [pt], closed: false };
        }
        break;
      }
      case 'l': {
        const v = nums();
        if (v.length >= 2 && currentSubpath) {
          currentSubpath.points.push(toScreenPt(v[v.length - 2], v[v.length - 1]));
        }
        break;
      }
      case 'c': {
        const v = nums();
        if (v.length >= 6 && currentSubpath) {
          currentSubpath.points.push(toScreenPt(v[v.length - 2], v[v.length - 1]));
        }
        break;
      }
      case 'v':
      case 'y': {
        const v = nums();
        if (v.length >= 4 && currentSubpath) {
          currentSubpath.points.push(toScreenPt(v[v.length - 2], v[v.length - 1]));
        }
        break;
      }
      case 'h': {
        if (currentSubpath) {
          currentSubpath.closed = true;
          pendingSubpaths.push(currentSubpath);
          currentSubpath = null;
        }
        break;
      }
      case 'S':
      case 's':
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
      case 'b':
      case 'b*': {
        if (op === 's' || op === 'b' || op === 'b*') {
          if (currentSubpath) currentSubpath.closed = true;
        }
        if (currentSubpath && currentSubpath.points.length >= 2) {
          pendingSubpaths.push(currentSubpath);
        }
        currentSubpath = null;

        for (const r of pendingRectsInPath) {
          rects.push({
            ...r,
            fillRgb: op === 'S' || op === 's' ? null : r.fillRgb,
          });
        }
        pendingRectsInPath = [];

        const isStrokeOp = op === 'S' || op === 's' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*';
        for (const sp of pendingSubpaths) {
          if (sp.closed && sp.points.length >= 4) {
            // Closed 4-corner polygon might be a card/region rectangle drawn with m/l/h!
            const xs = sp.points.map((p) => p.x);
            const ys = sp.points.map((p) => p.y);
            const minPx = Math.min(...xs);
            const maxPx = Math.max(...xs);
            const minPy = Math.min(...ys);
            const maxPy = Math.max(...ys);
            const w = maxPx - minPx;
            const h = maxPy - minPy;
            if (w >= 24 && h >= 18 && sp.points.length <= 6) {
              rects.push({ x: minPx, y: minPy, width: w, height: h, fillRgb, strokeRgb, isDashed });
              continue;
            }
          }
          if (!sp.closed && isStrokeOp && sp.points.length >= 2) {
            polylines.push({ points: sp.points });
          }
        }
        pendingSubpaths = [];
        break;
      }
      case 'n': {
        currentSubpath = null;
        pendingSubpaths = [];
        pendingRectsInPath = [];
        break;
      }
      case 'BT':
        inText = true;
        tm = [1, 0, 0, 1, 0, 0];
        tlm = [1, 0, 0, 1, 0, 0];
        break;
      case 'ET':
        inText = false;
        break;
      case 'Tf': {
        const v = nums();
        if (v.length >= 1) fontSize = Math.abs(v[v.length - 1]) || 12;
        break;
      }
      case 'TL': {
        const v = nums();
        if (v.length >= 1) leading = v[v.length - 1];
        break;
      }
      case 'Tm': {
        const v = nums();
        if (v.length >= 6 && inText) {
          tm = v.slice(-6);
          tlm = [...tm];
        }
        break;
      }
      case 'Td':
      case 'TD': {
        const v = nums();
        if (v.length >= 2 && inText) {
          const tx = v[v.length - 2];
          const ty = v[v.length - 1];
          if (op === 'TD') leading = -ty;
          tlm = _lvMultiplyMatrix([1, 0, 0, 1, tx, ty], tlm);
          tm = [...tlm];
        }
        break;
      }
      case 'T*': {
        if (inText) {
          tlm = _lvMultiplyMatrix([1, 0, 0, 1, 0, -leading], tlm);
          tm = [...tlm];
        }
        break;
      }
      case 'Tj': {
        const strOp = operands[operands.length - 1];
        if (inText && strOp && strOp.type === 'str') {
          emitText(strOp.value);
        }
        break;
      }
      case '\'':
      case '"': {
        const strOp = operands[operands.length - 1];
        if (inText && strOp && strOp.type === 'str') {
          tlm = _lvMultiplyMatrix([1, 0, 0, 1, 0, -leading], tlm);
          tm = [...tlm];
          emitText(strOp.value);
        }
        break;
      }
      case 'TJ': {
        const arrOp = operands.find((o) => o.type === 'array');
        if (inText && arrOp) {
          let buf = '';
          for (const item of arrOp.value) {
            if (item.type === 'str') {
              buf += item.value;
            } else if (item.type === 'num' && item.value < -160) {
              if (buf && !buf.endsWith(' ')) buf += ' ';
            }
          }
          emitText(buf);
        }
        break;
      }
      default:
        break;
    }

    operands.length = 0;
  }

  return { rects, texts, polylines };
}

/**
 * Pure-JS PDF architecture extractor:
 *  - Decompresses `/FlateDecode` streams via standard `DecompressionStream('deflate')` (+ `deflate-raw` fallback)
 *  - Extracts positioned PDF text (`BT...ET`, `Tm`/`Td`, `Tj`, `TJ`, UTF-16BE & ASCII hex `<...>`)
 *  - Extracts vector region & card rectangles (`re`) and connector polylines (`m`, `l`, `c`)
 *  - Detects embedded `/DCTDecode` JPEG screenshot streams (`embeddedJpegBytes`)
 */
async function parseLucidPdfBytes(uint8Array) {
  let bytes;
  if (uint8Array instanceof Uint8Array) {
    bytes = uint8Array;
  } else if (uint8Array instanceof ArrayBuffer) {
    bytes = new Uint8Array(uint8Array);
  } else if (ArrayBuffer.isView(uint8Array)) {
    bytes = new Uint8Array(uint8Array.buffer, uint8Array.byteOffset, uint8Array.byteLength);
  } else {
    throw new Error('parseLucidPdfBytes expects a Uint8Array or ArrayBuffer.');
  }

  const rawLatin1 = _lvBytesToLatin1(bytes);

  // Extract MediaBox dimensions if present
  let pageW = 960;
  let pageH = 560;
  const mediaMatch = rawLatin1.match(
    /\/MediaBox\s*\[\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\]/
  );
  if (mediaMatch) {
    const w = Math.abs(Number(mediaMatch[3]) - Number(mediaMatch[1]));
    const h = Math.abs(Number(mediaMatch[4]) - Number(mediaMatch[2]));
    if (w > 50 && h > 50) {
      pageW = w;
      pageH = h;
    }
  }

  const decodedContentParts = [];
  let embeddedJpegBytes = null;

  // Locate every `<< ... >> stream ... endstream` object
  const streamRegex = /<<([\s\S]*?)>>\s*stream(?:\r\n|\n|\r)/g;
  let match;
  while ((match = streamRegex.exec(rawLatin1)) !== null) {
    const dict = match[1];
    const dataStart = match.index + match[0].length;
    const endIdx = rawLatin1.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    let dataEnd = endIdx;
    if (rawLatin1[dataEnd - 1] === '\n') {
      dataEnd--;
      if (rawLatin1[dataEnd - 1] === '\r') dataEnd--;
    } else if (rawLatin1[dataEnd - 1] === '\r') {
      dataEnd--;
    }

    const rawStreamBytes = bytes.subarray(dataStart, Math.max(dataStart, dataEnd));
    streamRegex.lastIndex = endIdx + 9;

    const isDct = /\/DCTDecode\b|\/DCT\b/.test(dict);
    const isImage = /\/Subtype\s*\/Image\b/.test(dict);
    const isFlate = /\/FlateDecode\b|\/Fl\b/.test(dict);
    const isFontOrMeta = /\/Subtype\s*\/(?:Type1C|CIDFontType0C|OpenType|XML)\b|\/Type\s*\/(?:Metadata|XRef|ObjStm)\b/.test(
      dict
    );

    if (isDct || (isImage && rawStreamBytes.length > 4 && rawStreamBytes[0] === 0xff && rawStreamBytes[1] === 0xd8)) {
      let jpegSlice = rawStreamBytes;
      // If Flate+DCT chained, inflate first
      if (isFlate && !(jpegSlice[0] === 0xff && jpegSlice[1] === 0xd8)) {
        const inf = await _lvInflatePdfStream(jpegSlice);
        if (inf) jpegSlice = inf;
      }
      // Snap to JPEG SOI marker 0xFF 0xD8 if padded
      let soi = 0;
      while (soi + 1 < jpegSlice.length && !(jpegSlice[soi] === 0xff && jpegSlice[soi + 1] === 0xd8)) {
        soi++;
      }
      if (soi + 1 < jpegSlice.length) {
        jpegSlice = jpegSlice.slice(soi);
      }
      if (!embeddedJpegBytes || jpegSlice.length > embeddedJpegBytes.length) {
        embeddedJpegBytes = new Uint8Array(jpegSlice);
      }
      continue;
    }

    if (isImage || isFontOrMeta) continue;

    if (isFlate) {
      const inflated = await _lvInflatePdfStream(rawStreamBytes);
      if (inflated) {
        decodedContentParts.push(_lvBytesToLatin1(inflated));
      }
    } else if (!/\/Filter\b/.test(dict)) {
      decodedContentParts.push(_lvBytesToLatin1(rawStreamBytes));
    }
  }

  // Fallback plain scan if minimal PDF put BT..ET directly in body without standard dict spacing
  if (decodedContentParts.length === 0 && /\bBT\b[\s\S]*?\bET\b/.test(rawLatin1)) {
    decodedContentParts.push(rawLatin1);
  }

  const combinedContent = decodedContentParts.join('\n');
  const { rects, texts, polylines } = _lvExtractPdfPrimitives(combinedContent, pageW, pageH);

  const reconstructed = _lvReconstructFromVectorPrimitives({
    rects,
    texts,
    polylines,
    pageW,
    pageH,
    diagramId: 'imported-lucid-pdf',
    diagramName: 'Imported Lucidchart PDF Architecture',
  });

  return {
    ...reconstructed,
    sourceFormat: 'pdf',
    embeddedJpegBytes,
  };
}

/**
 * Generates a valid, self-contained vector PDF-1.4 byte buffer (`Uint8Array`)
 * containing positioned Lucidchart-style GCP region swimlanes, 6 GCP service cards (`BT/ET`),
 * and orthogonal vector connector wires (`re` / `m` / `l` / `S`).
 */
export function generateSampleLucidPdfBytes() {
  // PDF page: 960 x 560 pt (bottom-left origin: y=0 bottom, y=560 top)
  const streamLines = [
    '% Lucidchart Sample GCP Multi-Region Vector Architecture',
    'q',
    // Region 1: us-central1 (top swimlane: y=300..495 in PDF bottom-up coords -> screen y=65..260)
    '0.91 0.94 0.99 rg 0.26 0.52 0.96 RG [6 4] 0 d 1.5 w',
    '430 300 265 195 re B',
    'BT /F1 13 Tf 446 472 Td (us-central1 - Iowa VPC) Tj ET',
    // Region 2: europe-west1 (bottom swimlane: y=65..260 in PDF bottom-up coords -> screen y=300..495)
    '0.90 0.96 0.92 rg 0.20 0.66 0.33 RG [6 4] 0 d 1.5 w',
    '430 65 265 195 re B',
    'BT /F1 13 Tf 446 237 Td (europe-west1 - Belgium VPC) Tj ET',
    '[] 0 d',
    // Node 1: End Users (x=36..146, y=250..310)
    '1 1 1 rg 0.37 0.39 0.41 RG 1.4 w 36 250 110 60 re B',
    'BT /F1 12 Tf 48 276 Td (Web & Mobile Users) Tj ET',
    // Node 2: Cloud Armor WAF (x=176..286, y=250..310)
    '1 1 1 rg 0.92 0.26 0.21 RG 1.4 w 176 250 110 60 re B',
    'BT /F1 12 Tf 190 276 Td (Cloud Armor WAF) Tj ET',
    // Node 3: Global Load Balancer (x=312..412, y=250..310)
    '1 1 1 rg 0.26 0.52 0.96 RG 1.4 w 312 250 100 60 re B',
    'BT /F1 12 Tf 320 276 Td (Global Load Balancer) Tj ET',
    // Node 4: Cloud Run inside us-central1 (x=495..625, y=365..425)
    '1 1 1 rg 0.26 0.52 0.96 RG 1.4 w 495 365 130 60 re B',
    'BT /F1 12 Tf 514 391 Td (Cloud Run API) Tj ET',
    // Node 5: GKE Kubernetes inside europe-west1 (x=495..625, y=130..190) using TJ array syntax
    '1 1 1 rg 0.26 0.52 0.96 RG 1.4 w 495 130 130 60 re B',
    'BT /F1 12 Tf 508 156 Td [(GKE) -220 (Kubernetes)] TJ ET',
    // Node 6: Cloud Spanner Global DB (x=765..905, y=250..310)
    '1 1 1 rg 0.26 0.52 0.96 RG 1.4 w 765 250 140 60 re B',
    'BT /F1 12 Tf 788 276 Td (Cloud Spanner) Tj ET',
    // Orthogonal Vector Wires (m / l / S)
    '0.10 0.45 0.91 RG 2.0 w',
    '146 280 m 176 280 l S',
    '286 280 m 312 280 l S',
    '412 290 m 455 290 l 455 395 l 495 395 l S',
    '412 270 m 455 270 l 455 160 l 495 160 l S',
    '625 395 m 725 395 l 725 290 l 765 290 l S',
    '625 160 m 725 160 l 725 270 l 765 270 l S',
    'Q',
  ];

  const contentStream = streamLines.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 560] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  const out = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) {
    out[i] = pdf.charCodeAt(i) & 0xff;
  }
  return out;
}

// ============================================================================
// 4. PURE-JS VECTOR SVG ARCHITECTURE EXTRACTOR (LUCIDCHART / DRAW.IO / CASCADE)
// ============================================================================

function _lvDecodeXmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .replace(/&#39;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function _lvParseSvgAttrs(attrText) {
  const attrs = {};
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function _lvParseSvgTransform(transformStr) {
  let mat = [1, 0, 0, 1, 0, 0];
  if (!transformStr) return mat;
  const re = /(translate|scale|matrix)\s*\(([^)]+)\)/gi;
  let m;
  while ((m = re.exec(transformStr)) !== null) {
    const fn = m[1].toLowerCase();
    const args = m[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => !Number.isNaN(n));
    let next = [1, 0, 0, 1, 0, 0];
    if (fn === 'translate') {
      next = [1, 0, 0, 1, args[0] || 0, args[1] || 0];
    } else if (fn === 'scale') {
      const sx = args[0] ?? 1;
      const sy = args[1] ?? sx;
      next = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'matrix' && args.length >= 6) {
      next = args.slice(0, 6);
    }
    // Pre-multiply in SVG transform order: parent * local
    mat = _lvMultiplyMatrix(next, mat);
  }
  return mat;
}

function _lvParseSvgColor(raw) {
  if (!raw || raw === 'none' || raw === 'transparent') return null;
  const s = raw.trim().toLowerCase();
  const hex6 = s.match(/^#([0-9a-f]{6})$/);
  if (hex6) {
    const v = parseInt(hex6[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  const hex3 = s.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    return [
      parseInt(hex3[1][0] + hex3[1][0], 16),
      parseInt(hex3[1][1] + hex3[1][1], 16),
      parseInt(hex3[1][2] + hex3[1][2], 16),
    ];
  }
  const rgbM = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgbM) {
    return [Number(rgbM[1]), Number(rgbM[2]), Number(rgbM[3])];
  }
  return null;
}

function _lvParseSvgPathPolylines(d, ctm) {
  if (!d) return [];
  const tokens = d.match(/[MmLlHhVvCcSsQqTtZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g);
  if (!tokens) return [];

  const polylines = [];
  let cur = null;
  let cx = 0;
  let cy = 0;
  let cmd = 'M';
  let idx = 0;

  const nextNum = () => (idx < tokens.length ? Number(tokens[idx++]) : 0);
  const hasNum = () => idx < tokens.length && !/^[A-Za-z]$/.test(tokens[idx]);

  while (idx < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[idx])) {
      cmd = tokens[idx++];
    }

    if (cmd === 'Z' || cmd === 'z') {
      if (cur) cur.closed = true;
      continue;
    }

    if (cmd === 'M' || cmd === 'm') {
      let first = true;
      while (hasNum()) {
        const nx = nextNum();
        const ny = nextNum();
        cx = cmd === 'm' && !first ? cx + nx : cmd === 'm' ? cx + nx : nx;
        cy = cmd === 'm' && !first ? cy + ny : cmd === 'm' ? cy + ny : ny;
        const pt = _lvApplyMatrix({ x: cx, y: cy }, ctm);
        if (first) {
          if (cur && !cur.closed && cur.points.length >= 2) polylines.push(cur);
          cur = { points: [pt], closed: false };
          first = false;
        } else if (cur) {
          cur.points.push(pt);
        }
      }
    } else if (cmd === 'L' || cmd === 'l') {
      while (hasNum()) {
        const nx = nextNum();
        const ny = nextNum();
        cx = cmd === 'l' ? cx + nx : nx;
        cy = cmd === 'l' ? cy + ny : ny;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else if (cmd === 'H' || cmd === 'h') {
      while (hasNum()) {
        const nx = nextNum();
        cx = cmd === 'h' ? cx + nx : nx;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else if (cmd === 'V' || cmd === 'v') {
      while (hasNum()) {
        const ny = nextNum();
        cy = cmd === 'v' ? cy + ny : ny;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else if (cmd === 'C' || cmd === 'c') {
      while (hasNum()) {
        nextNum();
        nextNum();
        nextNum();
        nextNum();
        const ex = nextNum();
        const ey = nextNum();
        cx = cmd === 'c' ? cx + ex : ex;
        cy = cmd === 'c' ? cy + ey : ey;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else if (cmd === 'S' || cmd === 's' || cmd === 'Q' || cmd === 'q') {
      while (hasNum()) {
        nextNum();
        nextNum();
        const ex = nextNum();
        const ey = nextNum();
        const isRel = cmd === 's' || cmd === 'q';
        cx = isRel ? cx + ex : ex;
        cy = isRel ? cy + ey : ey;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else if (cmd === 'T' || cmd === 't') {
      while (hasNum()) {
        const ex = nextNum();
        const ey = nextNum();
        cx = cmd === 't' ? cx + ex : ex;
        cy = cmd === 't' ? cy + ey : ey;
        if (cur) cur.points.push(_lvApplyMatrix({ x: cx, y: cy }, ctm));
      }
    } else {
      idx++;
    }
  }

  if (cur && !cur.closed && cur.points.length >= 2) {
    polylines.push(cur);
  }
  return polylines;
}

/**
 * Parses a Lucidchart / draw.io / Cascade Reactor exported `.svg` XML string into
 * `{ spec, detectedNodes, detectedRegions, detectedEdges, sourceFormat: 'svg', confidence }`.
 */
export function parseLucidSvgText(svgString) {
  if (!svgString || typeof svgString !== 'string' || !/<svg\b/i.test(svgString)) {
    throw new Error('Invalid SVG input: missing <svg> root element.');
  }

  let pageW = 1280;
  let pageH = 800;
  const svgOpen = svgString.match(/<svg\b([^>]*)>/i);
  if (svgOpen) {
    const rootAttrs = _lvParseSvgAttrs(svgOpen[1]);
    if (rootAttrs.viewBox) {
      const vb = rootAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[2] > 20 && vb[3] > 20) {
        pageW = vb[2];
        pageH = vb[3];
      }
    } else {
      const w = parseFloat(rootAttrs.width);
      const h = parseFloat(rootAttrs.height);
      if (w > 20 && h > 20) {
        pageW = w;
        pageH = h;
      }
    }
  }

  const rects = [];
  const texts = [];
  const polylines = [];

  const gTransformStack = [[1, 0, 0, 1, 0, 0]];
  const currentCtm = () => gTransformStack[gTransformStack.length - 1];

  // Single pass tag scanner tracking `<g transform="...">` hierarchy alongside primitives
  const tagRe = /<!--[\s\S]*?-->|<\/?([A-Za-z][A-Za-z0-9:_-]*)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(svgString)) !== null) {
    if (m[0].startsWith('<!--')) continue;
    const isClosing = m[0].startsWith('</');
    const isSelfClosing = m[0].endsWith('/>');
    const tag = (m[1] || '').toLowerCase().replace(/^.*:/, '');
    const attrStr = m[2] || '';

    if (tag === 'g') {
      if (isClosing) {
        if (gTransformStack.length > 1) gTransformStack.pop();
      } else if (!isSelfClosing) {
        const attrs = _lvParseSvgAttrs(attrStr);
        const localMat = _lvParseSvgTransform(attrs.transform);
        gTransformStack.push(_lvMultiplyMatrix(localMat, currentCtm()));
      }
      continue;
    }

    if (isClosing) continue;
    const attrs = _lvParseSvgAttrs(attrStr);
    const elemCtm = attrs.transform
      ? _lvMultiplyMatrix(_lvParseSvgTransform(attrs.transform), currentCtm())
      : currentCtm();

    if (tag === 'rect') {
      const rx = parseFloat(attrs.x || '0') || 0;
      const ry = parseFloat(attrs.y || '0') || 0;
      const rw = parseFloat(attrs.width || '0') || 0;
      const rh = parseFloat(attrs.height || '0') || 0;
      if (rw <= 0 || rh <= 0) continue;

      const p1 = _lvApplyMatrix({ x: rx, y: ry }, elemCtm);
      const p2 = _lvApplyMatrix({ x: rx + rw, y: ry + rh }, elemCtm);
      let fillRaw = attrs.fill;
      let strokeRaw = attrs.stroke;
      let dashed = Boolean(attrs['stroke-dasharray']);
      if (attrs.style) {
        const fm = attrs.style.match(/fill\s*:\s*([^;]+)/i);
        if (fm) fillRaw = fm[1];
        const sm = attrs.style.match(/stroke\s*:\s*([^;]+)/i);
        if (sm) strokeRaw = sm[1];
        if (/stroke-dasharray\s*:\s*(?!none)/i.test(attrs.style)) dashed = true;
      }
      rects.push({
        x: Math.min(p1.x, p2.x),
        y: Math.min(p1.y, p2.y),
        width: Math.abs(p2.x - p1.x),
        height: Math.abs(p2.y - p1.y),
        fillRgb: _lvParseSvgColor(fillRaw),
        strokeRgb: _lvParseSvgColor(strokeRaw),
        isDashed: dashed,
      });
    } else if (tag === 'line') {
      const p1 = _lvApplyMatrix(
        { x: parseFloat(attrs.x1 || '0') || 0, y: parseFloat(attrs.y1 || '0') || 0 },
        elemCtm
      );
      const p2 = _lvApplyMatrix(
        { x: parseFloat(attrs.x2 || '0') || 0, y: parseFloat(attrs.y2 || '0') || 0 },
        elemCtm
      );
      polylines.push({ points: [p1, p2] });
    } else if (tag === 'polyline' && attrs.points) {
      const nums = attrs.points
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter((v) => !Number.isNaN(v));
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push(_lvApplyMatrix({ x: nums[i], y: nums[i + 1] }, elemCtm));
      }
      if (pts.length >= 2) polylines.push({ points: pts });
    } else if (tag === 'path' && attrs.d) {
      const sub = _lvParseSvgPathPolylines(attrs.d, elemCtm);
      for (const sp of sub) polylines.push(sp);
    } else if ((tag === 'text' || tag === 'foreignobject') && !isSelfClosing) {
      const closeRe = new RegExp(`</(?:[A-Za-z0-9_-]+:)?${tag}\\s*>`, 'ig');
      closeRe.lastIndex = tagRe.lastIndex;
      const closeMatch = closeRe.exec(svgString);
      if (!closeMatch) continue;

      const innerXml = svgString.slice(tagRe.lastIndex, closeMatch.index);
      tagRe.lastIndex = closeMatch.index + closeMatch[0].length;

      const baseX = parseFloat(attrs.x || '0') || 0;
      const baseY = parseFloat(attrs.y || '0') || 0;

      if (tag === 'text' && /<tspan\b/i.test(innerXml)) {
        const tspanRe = /<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/gi;
        let tm;
        let curY = baseY;
        let foundTspan = false;
        while ((tm = tspanRe.exec(innerXml)) !== null) {
          foundTspan = true;
          const tAttrs = _lvParseSvgAttrs(tm[1]);
          const tx = tAttrs.x !== undefined ? parseFloat(tAttrs.x) || baseX : baseX;
          if (tAttrs.y !== undefined) curY = parseFloat(tAttrs.y) || curY;
          else if (tAttrs.dy !== undefined) curY += parseFloat(tAttrs.dy) || 14;
          const plain = _lvDecodeXmlEntities(tm[2].replace(/<[^>]+>/g, ' ')).trim();
          if (plain) {
            const pt = _lvApplyMatrix({ x: tx, y: curY }, elemCtm);
            texts.push({ x: pt.x, y: pt.y, text: plain });
          }
        }
        if (foundTspan) continue;
      }

      const plain = _lvDecodeXmlEntities(
        innerXml.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (plain) {
        const pt = _lvApplyMatrix({ x: baseX, y: baseY }, elemCtm);
        texts.push({ x: pt.x, y: pt.y, text: plain });
      }
    }
  }

  let diagramName = 'Imported Lucidchart SVG Architecture';
  const ariaM = svgOpen?.[1]?.match(/aria-label="([^"]+)"/i);
  if (ariaM) {
    diagramName = _lvDecodeXmlEntities(ariaM[1])
      .replace(/^Google Cloud Architecture Diagram\s*[—-]\s*/i, '')
      .trim() || diagramName;
  }

  const reconstructed = _lvReconstructFromVectorPrimitives({
    rects,
    texts,
    polylines,
    pageW,
    pageH,
    diagramId: 'imported-lucid-svg',
    diagramName,
  });

  return {
    ...reconstructed,
    sourceFormat: 'svg',
  };
}

// ============================================================================
// 5. PURE-JS COMPUTER VISION RASTER DIAGRAM ANALYZER (RGBA IMAGEDATA)
// ============================================================================

function _lvColorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function _lvRgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const maxC = Math.max(rn, gn, bn);
  const minC = Math.min(rn, gn, bn);
  const delta = maxC - minC;
  let h = 0;
  if (delta > 1e-5) {
    if (maxC === rn) h = 60 * (((gn - bn) / delta) % 6);
    else if (maxC === gn) h = 60 * ((bn - rn) / delta + 2);
    else h = 60 * ((rn - gn) / delta + 4);
    if (h < 0) h += 360;
  }
  const s = maxC === 0 ? 0 : delta / maxC;
  return { h, s, v: maxC };
}

/**
 * Step A: Estimates background color `(bgR, bgG, bgB)` from image perimeter pixels
 * (supporting both Light-mode white/gray Lucidchart canvases and Dark-mode diagrams).
 */
function _lvEstimatePerimeterBackground(data, width, height) {
  const bins = new Map();

  const samplePixel = (x, y) => {
    const idx = (y * width + x) * 4;
    const a = data[idx + 3];
    const r = a < 20 ? 248 : data[idx];
    const g = a < 20 ? 249 : data[idx + 1];
    const b = a < 20 ? 250 : data[idx + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let rec = bins.get(key);
    if (!rec) {
      rec = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
      bins.set(key, rec);
    }
    rec.count++;
    rec.sumR += r;
    rec.sumG += g;
    rec.sumB += b;
  };

  const marginY = Math.min(3, height);
  const marginX = Math.min(3, width);
  for (let y = 0; y < marginY; y++) {
    for (let x = 0; x < width; x++) {
      samplePixel(x, y);
      samplePixel(x, height - 1 - y);
    }
  }
  for (let x = 0; x < marginX; x++) {
    for (let y = 0; y < height; y++) {
      samplePixel(x, y);
      samplePixel(width - 1 - x, y);
    }
  }

  let best = null;
  for (const rec of bins.values()) {
    if (!best || rec.count > best.count) best = rec;
  }

  const bgR = best ? Math.round(best.sumR / best.count) : 248;
  const bgG = best ? Math.round(best.sumG / best.count) : 249;
  const bgB = best ? Math.round(best.sumB / best.count) : 250;
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  return {
    bgR,
    bgG,
    bgB,
    bgLum,
    isDarkMode: bgLum < 115,
  };
}

/**
 * Downsamples `imageData` to a fast `~320x220` analysis grid while preserving both
 * block-average RGB (for pastel region fills) AND max-contrast RGB (so 1-2px wires stay crisp).
 */
function _lvBuildAnalysisGrid(data, width, height, bg) {
  const gw = Math.min(width, 320);
  const gh = Math.min(height, Math.max(64, Math.min(220, Math.round((height * gw) / Math.max(1, width)))));
  const size = gw * gh;

  const meanR = new Uint8Array(size);
  const meanG = new Uint8Array(size);
  const meanB = new Uint8Array(size);
  const peakR = new Uint8Array(size);
  const peakG = new Uint8Array(size);
  const peakB = new Uint8Array(size);

  for (let gy = 0; gy < gh; gy++) {
    const sy0 = Math.floor((gy * height) / gh);
    const sy1 = Math.max(sy0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const sx0 = Math.floor((gx * width) / gw);
      const sx1 = Math.max(sx0 + 1, Math.floor(((gx + 1) * width) / gw));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let cnt = 0;
      let bestScore = -1;
      let bR = bg.bgR;
      let bG = bg.bgG;
      let bB = bg.bgB;

      for (let y = sy0; y < sy1; y++) {
        let off = (y * width + sx0) * 4;
        for (let x = sx0; x < sx1; x++, off += 4) {
          const a = data[off + 3];
          const r = a < 20 ? bg.bgR : data[off];
          const g = a < 20 ? bg.bgG : data[off + 1];
          const b = a < 20 ? bg.bgB : data[off + 2];
          sumR += r;
          sumG += g;
          sumB += b;
          cnt++;

          const d = _lvColorDist(r, g, b, bg.bgR, bg.bgG, bg.bgB);
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          const score = d + sat * 0.45;
          if (score > bestScore) {
            bestScore = score;
            bR = r;
            bG = g;
            bB = b;
          }
        }
      }

      const cell = gy * gw + gx;
      meanR[cell] = Math.round(sumR / cnt);
      meanG[cell] = Math.round(sumG / cnt);
      meanB[cell] = Math.round(sumB / cnt);
      peakR[cell] = bR;
      peakG[cell] = bG;
      peakB[cell] = bB;
    }
  }

  return {
    gw,
    gh,
    scaleToImgX: width / gw,
    scaleToImgY: height / gh,
    meanR,
    meanG,
    meanB,
    peakR,
    peakG,
    peakB,
  };
}

function _lvClassifyPastelCell(r, g, b, bg) {
  const d = _lvColorDist(r, g, b, bg.bgR, bg.bgG, bg.bgB);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const spread = maxC - minC;

  if (!bg.isDarkMode) {
    // Pastel region fills are bright (`lum >= 205`), subtly distinct from canvas bg (`d` 5..62), and low-to-medium chroma
    if (lum < 204 || d < 5 || d > 68 || spread > 48) return 0;
    // 1: Pastel Blue (#E8F0FE / #EEF4FF -> us-central1)
    if (b - r >= 6 && b >= g) return 1;
    // 2: Pastel Green (#E6F4EA / #EEF9F1 -> europe-west1)
    if (g - r >= 5 && g - b >= 3) return 2;
    // 3: Pastel Amber (#FEF7E0 / #FEF9E7 -> asia-southeast1)
    if (r - b >= 8 && g - b >= 4) return 3;
    // 4: Pastel Gray (#F1F3F4 / #ECEFF1 -> on-prem): noticeably darker neutral gray than white/off-white canvas
    if (spread <= 7 && bg.bgLum - lum >= 5.5 && bg.bgLum - lum <= 28) return 4;
    return 0;
  }

  // Dark-mode subtle tinted swimlanes
  if (lum > 95 || d < 7 || d > 58 || spread > 52) return 0;
  if (b - r >= 6 && b >= g) return 1;
  if (g - r >= 5 && g - b >= 3) return 2;
  if (r - b >= 7 && g - b >= 4) return 3;
  if (spread <= 8 && lum - bg.bgLum >= 7) return 4;
  return 0;
}

/**
 * Step B1: Detects large pastel-tinted or hollow-framed GCP Region Swimlane containers.
 */
function _lvDetectRasterRegions(grid, bg) {
  const { gw, gh, meanR, meanG, meanB } = grid;
  const size = gw * gh;
  const tintMap = new Uint8Array(size);

  for (let i = 0; i < size; i++) {
    tintMap[i] = _lvClassifyPastelCell(meanR[i], meanG[i], meanB[i], bg);
  }

  const tintToCode = {
    1: 'us-central1',
    2: 'europe-west1',
    3: 'asia-southeast1',
    4: 'on-prem',
  };

  const regions = [];
  const usedCodes = new Set();

  for (let targetTint = 1; targetTint <= 4; targetTint++) {
    // Dilate by radius 2 to bridge across any 1-2 cell connector wire cutting across a region box
    const mask = new Uint8Array(size);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        if (tintMap[y * gw + x] !== targetTint) continue;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < gw) mask[ny * gw + nx] = 1;
          }
        }
      }
    }

    const visited = new Uint8Array(size);
    const queue = new Int32Array(size);

    for (let start = 0; start < size; start++) {
      if (!mask[start] || visited[start]) continue;
      visited[start] = 1;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;

      let minX = gw;
      let maxX = 0;
      let minY = gh;
      let maxY = 0;
      let exactCount = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % gw;
        const cy = (cur - cx) / gw;
        if (tintMap[cur] === targetTint) {
          exactCount++;
          sumR += meanR[cur];
          sumG += meanG[cur];
          sumB += meanB[cur];
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
        }

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= gw) continue;
            const ni = ny * gw + nx;
            if (mask[ni] && !visited[ni]) {
              visited[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }

      if (exactCount < 80) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < gw * 0.16 || bh < gh * 0.18) continue;
      if (bw > gw * 0.94 && bh > gh * 0.94) continue;
      const fillRatio = exactCount / (bw * bh);
      if (fillRatio < 0.24) continue;

      let code = tintToCode[targetTint] || 'us-central1';
      if (usedCodes.has(code)) {
        if (code === 'us-central1') code = 'us-east4';
        else if (code === 'europe-west1') code = 'europe-west3';
        else if (code === 'asia-southeast1') code = 'asia-northeast1';
      }
      usedCodes.add(code);

      regions.push({
        id: `lv_reg_${regions.length + 1}`,
        regionCode: code,
        title: GCP_REGIONS[code]?.shortLabel || code,
        gx0: minX,
        gy0: minY,
        gx1: maxX,
        gy1: maxY,
        fillR: Math.round(sumR / exactCount),
        fillG: Math.round(sumG / exactCount),
        fillB: Math.round(sumB / exactCount),
      });
    }
  }

  regions.sort((a, b) => a.gy0 - b.gy0 || a.gx0 - b.gx0);
  return regions;
}

/**
 * Step B2: Detects distinct foreground GCP Node Card / Icon bounding boxes on the grid
 * while sealing white card interiors and eroding thin 1-2 cell connector wires so adjacent
 * cards connected by lines never merge into a single component.
 */
function _lvDetectRasterNodeBoxes(grid, bg, regions) {
  const { gw, gh, meanR, meanG, meanB, peakR, peakG, peakB } = grid;
  const size = gw * gh;

  // Map each cell to its enclosing detected pastel region (if any)
  const cellRegionIdx = new Int16Array(size).fill(-1);
  for (let ri = 0; ri < regions.length; ri++) {
    const reg = regions[ri];
    for (let y = reg.gy0; y <= reg.gy1; y++) {
      for (let x = reg.gx0; x <= reg.gx1; x++) {
        cellRegionIdx[y * gw + x] = ri;
      }
    }
  }

  // 1. Identify background-like cells (matching canvas bg OR enclosing region's pastel fill)
  const isBgCell = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const dCanvasPeak = _lvColorDist(peakR[i], peakG[i], peakB[i], bg.bgR, bg.bgG, bg.bgB);
    const ri = cellRegionIdx[i];
    if (ri >= 0) {
      const reg = regions[ri];
      const dRegPeak = _lvColorDist(peakR[i], peakG[i], peakB[i], reg.fillR, reg.fillG, reg.fillB);
      const dRegMean = _lvColorDist(meanR[i], meanG[i], meanB[i], reg.fillR, reg.fillG, reg.fillB);
      // Inside a pastel region, pure white (#FFFFFF) card body differs from pastel (#E8F0FE) by ~20-26!
      if (dRegPeak < 14 && dRegMean < 9) {
        isBgCell[i] = 1;
      }
    } else if (dCanvasPeak < 16) {
      isBgCell[i] = 1;
    }
  }

  // Mask out the 1-cell region border strokes so dashed/solid region frames don't act as foreground boxes
  for (const reg of regions) {
    for (let x = reg.gx0; x <= reg.gx1; x++) {
      for (const by of [reg.gy0, reg.gy0 + 1, reg.gy1 - 1, reg.gy1]) {
        if (by >= 0 && by < gh) isBgCell[by * gw + x] = 1;
      }
    }
    for (let y = reg.gy0; y <= reg.gy1; y++) {
      for (const bx of [reg.gx0, reg.gx0 + 1, reg.gx1 - 1, reg.gx1]) {
        if (bx >= 0 && bx < gw) isBgCell[y * gw + bx] = 1;
      }
    }
  }

  // 2. Seal closed card interiors (e.g. white card interior on white canvas enclosed by a 1px gray border):
  // Any connected component of `isBgCell === 1` that does NOT touch the image perimeter AND has small card-sized
  // area (`< 7%` of grid) is a sealed card interior; large enclosed components (`>= 7%`) are hollow region frames!
  const bgVisited = new Uint8Array(size);
  const queue = new Int32Array(size);
  const solidFg = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    solidFg[i] = isBgCell[i] ? 0 : 1;
  }

  for (let start = 0; start < size; start++) {
    if (!isBgCell[start] || bgVisited[start]) continue;
    bgVisited[start] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    let touchesEdge = false;
    let minX = gw;
    let maxX = 0;
    let minY = gh;
    let maxY = 0;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      if (cx === 0 || cx === gw - 1 || cy === 0 || cy === gh - 1) touchesEdge = true;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const nbs = [
        cy > 0 ? cur - gw : -1,
        cy + 1 < gh ? cur + gw : -1,
        cx > 0 ? cur - 1 : -1,
        cx + 1 < gw ? cur + 1 : -1,
      ];
      for (const nb of nbs) {
        if (nb >= 0 && isBgCell[nb] && !bgVisited[nb]) {
          bgVisited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    const compArea = tail;
    if (!touchesEdge && compArea >= 16 && compArea < size * 0.075) {
      for (let k = 0; k < tail; k++) {
        solidFg[queue[k]] = 1;
      }
    } else if (!touchesEdge && compArea >= size * 0.08 && regions.length === 0) {
      // Hollow solid-bordered large frame detected as a Region Container!
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw >= gw * 0.2 && bh >= gh * 0.2 && !(bw > gw * 0.92 && bh > gh * 0.92)) {
        regions.push({
          id: `lv_reg_${regions.length + 1}`,
          regionCode: 'us-central1',
          title: GCP_REGIONS['us-central1'].shortLabel,
          gx0: Math.max(0, minX - 1),
          gy0: Math.max(0, minY - 1),
          gx1: Math.min(gw - 1, maxX + 1),
          gy1: Math.min(gh - 1, maxY + 1),
          fillR: bg.bgR,
          fillG: bg.bgG,
          fillB: bg.bgB,
        });
      }
    }
  }

  // 3. Morphological erosion to sever thin 1-2 cell connector lines while preserving solid cards/icons:
  // Require a solid 3x3 block (all 9 cells in 3x3 window === 1, AND horizontal + vertical local run >= 4)
  const eroded = new Uint8Array(size);
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const idx = y * gw + x;
      if (!solidFg[idx]) continue;
      let count3x3 = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = (y + dy) * gw;
        for (let dx = -1; dx <= 1; dx++) {
          count3x3 += solidFg[row + x + dx];
        }
      }
      if (count3x3 < 9) continue;

      // Measure local horizontal & vertical chord thickness to reject thick 3-cell wire junctions
      let hRun = 1;
      for (let dx = 1; dx <= 4 && x - dx >= 0 && solidFg[y * gw + (x - dx)]; dx++) hRun++;
      for (let dx = 1; dx <= 4 && x + dx < gw && solidFg[y * gw + (x + dx)]; dx++) hRun++;
      let vRun = 1;
      for (let dy = 1; dy <= 4 && y - dy >= 0 && solidFg[(y - dy) * gw + x]; dy++) vRun++;
      for (let dy = 1; dy <= 4 && y + dy < gh && solidFg[(y + dy) * gw + x]; dy++) vRun++;

      if (hRun >= 5 && vRun >= 5) {
        eroded[idx] = 1;
      }
    }
  }

  // 4. Connected components on eroded solid cores -> recover exact card/icon bounding boxes
  const visited = new Uint8Array(size);
  const rawBoxes = [];

  for (let start = 0; start < size; start++) {
    if (!eroded[start] || visited[start]) continue;
    visited[start] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;

    let minX = gw;
    let maxX = 0;
    let minY = gh;
    let maxY = 0;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= gw) continue;
          const ni = ny * gw + nx;
          if (eroded[ni] && !visited[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }
    }

    // Dilate bounding box back by +1 cell to restore eroded card perimeter
    const gx0 = Math.max(0, minX - 1);
    const gy0 = Math.max(0, minY - 1);
    const gx1 = Math.min(gw - 1, maxX + 1);
    const gy1 = Math.min(gh - 1, maxY + 1);
    const bw = gx1 - gx0 + 1;
    const bh = gy1 - gy0 + 1;

    if (tail < 12) continue;
    if (bw < 6 || bh < 5) continue;
    if (bw > gw * 0.55 || bh > gh * 0.55) continue;
    const aspect = bw / Math.max(1, bh);
    if (aspect > 5.5 || aspect < 0.22) continue;

    // Ignore thin region title text bars sitting right against the top-left corner of a region container
    const isRegionTitleStrip = regions.some(
      (reg) =>
        Math.abs(gy0 - reg.gy0) <= 4 &&
        Math.abs(gx0 - reg.gx0) <= 8 &&
        bh <= 8 &&
        tail < 35
    );
    if (isRegionTitleStrip) continue;

    rawBoxes.push({ gx0, gy0, gx1, gy1, bw, bh, area: tail });
  }

  // Deduplicate any small inner badge completely contained inside a larger card box
  const filtered = rawBoxes.filter(
    (b) =>
      !rawBoxes.some(
        (outer) =>
          outer !== b &&
          outer.bw * outer.bh > b.bw * b.bh &&
          b.gx0 >= outer.gx0 - 1 &&
          b.gx1 <= outer.gx1 + 1 &&
          b.gy0 >= outer.gy0 - 1 &&
          b.gy1 <= outer.gy1 + 1
      )
  );

  filtered.sort((a, b) => a.gx0 - b.gx0 || a.gy0 - b.gy0);
  return filtered.map((b, idx) => ({
    idx,
    id: `lv_node_${idx + 1}`,
    ...b,
    gcx: (b.gx0 + b.gx1) * 0.5,
    gcy: (b.gy0 + b.gy1) * 0.5,
  }));
}

/**
 * Step D: Pixel-Walk Connector & Wire Tracer!
 * Masks out detected node interiors (leaving a 2-cell collar around each node box),
 * removes region border strokes while preserving perpendicular wire crossings, and
 * performs monotonic pixel walks across continuous non-background wire strokes.
 */
function _lvTraceRasterConnectorEdges(grid, bg, regions, nodeBoxes) {
  const { gw, gh, peakR, peakG, peakB } = grid;
  const size = gw * gh;
  if (nodeBoxes.length < 2) return [];

  const cellRegionIdx = new Int16Array(size).fill(-1);
  for (let ri = 0; ri < regions.length; ri++) {
    const reg = regions[ri];
    for (let y = reg.gy0; y <= reg.gy1; y++) {
      for (let x = reg.gx0; x <= reg.gx1; x++) {
        cellRegionIdx[y * gw + x] = ri;
      }
    }
  }

  // 1. Raw wire stroke mask from peak-contrast pixels
  const rawWire = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const r = peakR[i];
    const g = peakG[i];
    const b = peakB[i];
    const dBg = _lvColorDist(r, g, b, bg.bgR, bg.bgG, bg.bgB);
    if (dBg < 24) continue;
    const ri = cellRegionIdx[i];
    if (ri >= 0) {
      const reg = regions[ri];
      const dReg = _lvColorDist(r, g, b, reg.fillR, reg.fillG, reg.fillB);
      if (dReg < 24) continue;
    }
    rawWire[i] = 1;
  }

  // 2. Erase region perimeter strokes EXCEPT where a wire clearly crosses perpendicular to the border!
  const wireMask = new Uint8Array(rawWire);
  for (const reg of regions) {
    // Vertical left & right borders of region
    for (const bx of [reg.gx0, reg.gx1]) {
      for (let y = Math.max(0, reg.gy0 - 1); y <= Math.min(gh - 1, reg.gy1 + 1); y++) {
        const leftHasWire = bx - 2 >= 0 && (rawWire[y * gw + (bx - 2)] || rawWire[y * gw + (bx - 3 >= 0 ? bx - 3 : 0)]);
        const rightHasWire = bx + 2 < gw && (rawWire[y * gw + (bx + 2)] || rawWire[y * gw + (bx + 3 < gw ? bx + 3 : gw - 1)]);
        if (!(leftHasWire && rightHasWire)) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = bx + dx;
            if (xx >= 0 && xx < gw) wireMask[y * gw + xx] = 0;
          }
        }
      }
    }
    // Horizontal top & bottom borders of region
    for (const by of [reg.gy0, reg.gy1]) {
      for (let x = Math.max(0, reg.gx0 - 1); x <= Math.min(gw - 1, reg.gx1 + 1); x++) {
        const upHasWire = by - 2 >= 0 && (rawWire[(by - 2) * gw + x] || rawWire[(by - 3 >= 0 ? by - 3 : 0) * gw + x]);
        const downHasWire = by + 2 < gh && (rawWire[(by + 2) * gw + x] || rawWire[(by + 3 < gh ? by + 3 : gh - 1) * gw + x]);
        if (!(upHasWire && downHasWire)) {
          for (let dy = -1; dy <= 1; dy++) {
            const yy = by + dy;
            if (yy >= 0 && yy < gh) wireMask[yy * gw + x] = 0;
          }
        }
      }
    }
  }

  // Slightly dilate remaining wire strokes by 1 orthogonal neighbor to heal anti-aliased 1-cell gaps
  const healedWire = new Uint8Array(wireMask);
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const i = y * gw + x;
      if (wireMask[i]) continue;
      if (
        (wireMask[i - 1] && wireMask[i + 1]) ||
        (wireMask[i - gw] && wireMask[i + gw])
      ) {
        healedWire[i] = 1;
      }
    }
  }

  // 3. Mask out detected node interiors and tag a 2-cell collar around each node box
  const nodeInterior = new Uint8Array(size);
  const collarOwner = new Int16Array(size).fill(-1);

  for (const box of nodeBoxes) {
    for (let y = Math.max(0, box.gy0 - 2); y <= Math.min(gh - 1, box.gy1 + 2); y++) {
      for (let x = Math.max(0, box.gx0 - 2); x <= Math.min(gw - 1, box.gx1 + 2); x++) {
        const idx = y * gw + x;
        const inside = x >= box.gx0 && x <= box.gx1 && y >= box.gy0 && y <= box.gy1;
        if (inside) {
          nodeInterior[idx] = 1;
          healedWire[idx] = 0;
          collarOwner[idx] = -1;
        } else if (!nodeInterior[idx]) {
          collarOwner[idx] = box.idx;
        }
      }
    }
  }

  const edges = [];
  const edgeSet = new Set();
  const recordEdge = (aIdx, bIdx) => {
    if (aIdx === bIdx || aIdx < 0 || bIdx < 0) return;
    const nodeA = nodeBoxes[aIdx];
    const nodeB = nodeBoxes[bIdx];
    // Order upstream -> downstream (left-to-right, or top-to-bottom when vertically stacked)
    let from = nodeA;
    let to = nodeB;
    if (Math.abs(nodeA.gcx - nodeB.gcx) > 12) {
      if (nodeA.gcx > nodeB.gcx) {
        from = nodeB;
        to = nodeA;
      }
    } else if (nodeA.gcy > nodeB.gcy) {
      from = nodeB;
      to = nodeA;
    }

    const key = `${from.id}->${to.id}`;
    const rev = `${to.id}->${from.id}`;
    if (!edgeSet.has(key) && !edgeSet.has(rev)) {
      edgeSet.add(key);
      edges.push({
        id: `lv_edge_${edges.length + 1}`,
        from: from.id,
        to: to.id,
        inferred: false,
      });
    }
  };

  const queue = new Int32Array(size);
  const visited = new Uint8Array(size);

  // Pass 1: Monotonic Left-to-Right Pixel Walk (`dx >= 0`) from each node's wire-touching collar!
  // Handles both 1-to-1 connectors AND shared T-junction fan-out / fan-in trunks without cross-linking siblings.
  for (const srcBox of nodeBoxes) {
    visited.fill(0);
    let head = 0;
    let tail = 0;

    for (let y = Math.max(0, srcBox.gy0 - 2); y <= Math.min(gh - 1, srcBox.gy1 + 2); y++) {
      for (let x = Math.max(0, srcBox.gx0); x <= Math.min(gw - 1, srcBox.gx1 + 2); x++) {
        const idx = y * gw + x;
        if (collarOwner[idx] === srcBox.idx && healedWire[idx] && !visited[idx]) {
          visited[idx] = 1;
          queue[tail++] = idx;
        }
      }
    }

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      const owner = collarOwner[cur];
      if (owner >= 0 && owner !== srcBox.idx) {
        const dstBox = nodeBoxes[owner];
        if (dstBox.gcx >= srcBox.gcx + 8) {
          recordEdge(srcBox.idx, owner);
        }
        // Stop at the reached node rather than walking through its collar to further nodes
        continue;
      }

      // Monotonic rightward + vertical steps (`dx` in `0..1`, `dy` in `-1..1`)
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = 0; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx >= gw) continue;
          const ni = ny * gw + nx;
          if (!visited[ni] && healedWire[ni] && !nodeInterior[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }
    }
  }

  // Pass 2: Same-Column Top-to-Bottom Vertical Pixel Walk (`dy >= 0`) for stacked cards
  for (const srcBox of nodeBoxes) {
    visited.fill(0);
    let head = 0;
    let tail = 0;

    for (let y = Math.max(0, srcBox.gy1); y <= Math.min(gh - 1, srcBox.gy1 + 2); y++) {
      for (let x = Math.max(0, srcBox.gx0 - 1); x <= Math.min(gw - 1, srcBox.gx1 + 1); x++) {
        const idx = y * gw + x;
        if (collarOwner[idx] === srcBox.idx && healedWire[idx] && !visited[idx]) {
          visited[idx] = 1;
          queue[tail++] = idx;
        }
      }
    }

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      const owner = collarOwner[cur];
      if (owner >= 0 && owner !== srcBox.idx) {
        const dstBox = nodeBoxes[owner];
        if (dstBox.gcy > srcBox.gcy + 6 && Math.abs(dstBox.gcx - srcBox.gcx) <= 26) {
          recordEdge(srcBox.idx, owner);
        }
        continue;
      }

      for (let dy = 0; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= gw || Math.abs(nx - srcBox.gcx) > 26) continue;
          const ni = ny * gw + nx;
          if (!visited[ni] && healedWire[ni] && !nodeInterior[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }
    }
  }

  // Pass 3: Any isolated wire component touching EXACTLY 2 distinct node collars (handles wraparound wires)
  visited.fill(0);
  for (let start = 0; start < size; start++) {
    if (!healedWire[start] || nodeInterior[start] || visited[start]) continue;
    visited[start] = 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    const touchedNodes = new Set();

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gw;
      const cy = (cur - cx) / gw;
      if (collarOwner[cur] >= 0) touchedNodes.add(collarOwner[cur]);

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= gw) continue;
          const ni = ny * gw + nx;
          if (!visited[ni] && healedWire[ni] && !nodeInterior[ni]) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }
    }

    if (touchedNodes.size === 2 && tail <= size * 0.12) {
      const [a, b] = Array.from(touchedNodes);
      recordEdge(a, b);
    }
  }

  return edges;
}

/**
 * Step C: Color-Hue + Topological Rank GCP Service Classifier!
 * Samples full-resolution `imageData` inside each detected node box to determine dominant
 * non-neutral icon/accent RGB/HSV hue, combines with topological column rank, fan-out degree,
 * region enclosure, and optional `opts.filenameHint` / `opts.metadataText`.
 */
function _lvClassifyRasterNodes(data, width, height, grid, bg, regions, nodeBoxes, tracedEdges, opts = {}) {
  const hint = `${opts.filenameHint || ''} ${opts.metadataText || ''}`.toLowerCase();

  // Check if metadataText encodes explicit line-by-line service labels
  const hintServiceTokens = [];
  if (opts.metadataText) {
    for (const part of String(opts.metadataText).split(/[\n,;]+/)) {
      const sid = matchTextToGcpServiceId(part);
      if (sid) hintServiceTokens.push(sid);
    }
  }

  // Group boxes into left-to-right topological columns
  const sortedByX = [...nodeBoxes].sort((a, b) => a.gcx - b.gcx || a.gcy - b.gcy);
  const columns = [];
  for (const b of sortedByX) {
    const last = columns[columns.length - 1];
    if (last && Math.abs(b.gcx - last.avgX) <= grid.gw * 0.09) {
      last.boxes.push(b);
      last.avgX = last.boxes.reduce((s, item) => s + item.gcx, 0) / last.boxes.length;
    } else {
      columns.push({ avgX: b.gcx, boxes: [b] });
    }
  }
  const colIndexById = {};
  columns.forEach((col, ci) => {
    for (const b of col.boxes) colIndexById[b.id] = ci;
  });
  const numCols = Math.max(1, columns.length);

  // Compute graph degrees & region membership
  const inDeg = Object.fromEntries(nodeBoxes.map((b) => [b.id, 0]));
  const outDeg = Object.fromEntries(nodeBoxes.map((b) => [b.id, 0]));
  const incomingFromRegions = Object.fromEntries(nodeBoxes.map((b) => [b.id, new Set()]));
  const outgoingTargets = Object.fromEntries(nodeBoxes.map((b) => [b.id, []]));

  const boxRegionById = {};
  for (const b of nodeBoxes) {
    let enc = null;
    for (const reg of regions) {
      if (b.gcx >= reg.gx0 && b.gcx <= reg.gx1 && b.gcy >= reg.gy0 && b.gcy <= reg.gy1) {
        enc = reg;
        break;
      }
    }
    boxRegionById[b.id] = enc;
  }

  for (const e of tracedEdges) {
    if (outDeg[e.from] !== undefined) outDeg[e.from]++;
    if (inDeg[e.to] !== undefined) inDeg[e.to]++;
    if (outgoingTargets[e.from]) outgoingTargets[e.from].push(e.to);
    const srcReg = boxRegionById[e.from];
    if (srcReg && incomingFromRegions[e.to]) {
      incomingFromRegions[e.to].add(srcReg.regionCode);
    }
  }

  // Analyze full-res RGB/HSV accent pixels inside each node box
  const colorStatsById = {};
  for (const b of nodeBoxes) {
    const px0 = Math.max(0, Math.floor(b.gx0 * grid.scaleToImgX));
    const py0 = Math.max(0, Math.floor(b.gy0 * grid.scaleToImgY));
    const px1 = Math.min(width - 1, Math.ceil((b.gx1 + 1) * grid.scaleToImgX) - 1);
    const py1 = Math.min(height - 1, Math.ceil((b.gy1 + 1) * grid.scaleToImgY) - 1);

    const buckets = {
      red: 0,
      amber: 0,
      green: 0,
      cyan: 0,
      royalBlue: 0,
      googleBlue: 0,
      darkSlate: 0,
    };
    let chromaticTotal = 0;

    // Sample interior (inset by 2px so card outer border doesn't dominate icon hue)
    const ix0 = Math.min(px1, px0 + 2);
    const iy0 = Math.min(py1, py0 + 2);
    const ix1 = Math.max(ix0, px1 - 2);
    const iy1 = Math.max(iy0, py1 - 2);

    for (let y = iy0; y <= iy1; y++) {
      let off = (y * width + ix0) * 4;
      for (let x = ix0; x <= ix1; x++, off += 4) {
        if (data[off + 3] < 40) continue;
        const r = data[off];
        const g = data[off + 1];
        const bl = data[off + 2];

        const { h, s, v } = _lvRgbToHsv(r, g, bl);
        if (s >= 0.24 && v >= 0.22) {
          chromaticTotal += s;
          if (h < 20 || h >= 340) buckets.red += s;
          else if (h >= 20 && h < 66) buckets.amber += s;
          else if (h >= 66 && h < 166) buckets.green += s;
          else if (h >= 166 && h < 201) buckets.cyan += s;
          else if (h >= 201 && h < 255) {
            if (r < 42 && bl > 190) buckets.royalBlue += s;
            else buckets.googleBlue += s;
          } else {
            buckets.royalBlue += s;
          }
        } else if (!bg.isDarkMode && s < 0.2 && v >= 0.16 && v <= 0.48) {
          // Focus on left half of card where solid dark/slate user icon sits
          const isIconSide = x <= ix0 + (ix1 - ix0) * 0.46;
          buckets.darkSlate += isIconSide ? 1.0 : 0.15;
        }
      }
    }

    let dominantHue = 'neutral';
    let bestChroma = 0;
    for (const key of ['red', 'amber', 'green', 'cyan', 'royalBlue', 'googleBlue']) {
      if (buckets[key] > bestChroma) {
        bestChroma = buckets[key];
        dominantHue = key;
      }
    }
    if (bestChroma < 8 && buckets.darkSlate > 12) {
      dominantHue = 'darkSlate';
    }

    colorStatsById[b.id] = { buckets, dominantHue, chromaticTotal };
  }

  let computeSeenCount = 0;
  const classifiedNodes = [];

  for (let i = 0; i < sortedByX.length; i++) {
    const b = sortedByX[i];
    const colIdx = colIndexById[b.id] ?? 0;
    const colNorm = numCols <= 1 ? 0.5 : colIdx / (numCols - 1);
    const stats = colorStatsById[b.id];
    const hue = stats.dominantHue;
    const encReg = boxRegionById[b.id];
    const fanOut = outDeg[b.id] || 0;
    const incomingCount = inDeg[b.id] || 0;
    const isLeftmost = colIdx === 0;
    const isRightmost = colIdx === numCols - 1 && numCols >= 2;

    let serviceId = null;

    if (hintServiceTokens[i] && hintServiceTokens.length === sortedByX.length) {
      serviceId = hintServiceTokens[i];
    } else if (isLeftmost && incomingCount === 0 && (hue === 'darkSlate' || hue === 'neutral' || !encReg)) {
      if (hue === 'red' && /ddos|botnet|attack/.test(hint)) {
        serviceId = 'ddos-botnet';
      } else if (hue === 'green' && /iot|mqtt|telemetry/.test(hint)) {
        serviceId = 'iot-telemetry';
      } else if (hue === 'darkSlate' || hue === 'neutral' || numCols >= 3) {
        serviceId = 'end-users-web';
      }
    }

    if (!serviceId) {
      if (hue === 'red') {
        if (isRightmost || colNorm > 0.72) {
          serviceId = /secret/.test(hint) ? 'secret-manager' : 'cloud-kms';
        } else if (/iap|zerotrust|beyondcorp/.test(hint)) {
          serviceId = 'cloud-iap';
        } else {
          serviceId = 'cloud-armor';
        }
      } else if (hue === 'amber') {
        serviceId = /tpu|gpu|vllm|h100/.test(hint) ? 'gke-tpu-vllm' : 'vertex-ai';
      } else if (hue === 'green') {
        if (isLeftmost && incomingCount === 0) {
          serviceId = 'iot-telemetry';
        } else if (fanOut > 0 && !isRightmost) {
          serviceId = 'dataflow';
        } else {
          serviceId = 'bigquery';
        }
      } else if (hue === 'cyan') {
        serviceId = 'cloud-cdn';
      } else if (hue === 'darkSlate') {
        serviceId = isLeftmost ? 'end-users-web' : 'external-webhook';
      } else {
        // Google Blue / Royal Blue / Neutral cards classified by topological tier & graph degree
        const downstreamHasGreen = (outgoingTargets[b.id] || []).some(
          (tid) => colorStatsById[tid]?.dominantHue === 'green'
        );

        if (!encReg && (fanOut >= 2 || (colIdx <= 1 && colNorm < 0.48 && !isRightmost))) {
          serviceId = /apigee|rag|gateway/.test(hint) ? 'apigee-gateway' : 'cloud-load-balancing';
        } else if (isRightmost || (fanOut === 0 && colNorm >= 0.65)) {
          const multiRegIn = incomingFromRegions[b.id]?.size >= 2 || regions.length >= 2;
          if (multiRegIn && (!encReg || /spanner|multi/.test(hint))) {
            serviceId = 'cloud-spanner';
          } else if (/alloy/.test(hint)) {
            serviceId = 'alloydb';
          } else if (/spanner/.test(hint)) {
            serviceId = 'cloud-spanner';
          } else if (/storage|gcs|bucket/.test(hint)) {
            serviceId = 'cloud-storage';
          } else {
            serviceId = 'cloud-sql';
          }
        } else if (
          hue === 'royalBlue' &&
          colNorm >= 0.48 &&
          fanOut >= 1
        ) {
          serviceId = downstreamHasGreen || /pubsub|kafka|stream/.test(hint) ? 'pubsub' : 'memorystore-redis';
        } else if (numCols >= 5 && colIdx === numCols - 2 && !encReg) {
          serviceId = downstreamHasGreen ? 'pubsub' : 'memorystore-redis';
        } else {
          computeSeenCount++;
          if (/vm|mig|compute/.test(hint)) {
            serviceId = 'compute-engine';
          } else if (/gke|k8s|kube/.test(hint)) {
            serviceId = 'gke-autopilot';
          } else if (regions.length >= 2) {
            serviceId = computeSeenCount === 1 ? 'cloud-run' : 'gke-autopilot';
          } else if (computeSeenCount === 1) {
            serviceId = 'cloud-run';
          } else if (computeSeenCount === 2) {
            serviceId = 'gke-autopilot';
          } else {
            serviceId = 'compute-engine';
          }
        }
      }
    }

    const svc = GCP_SERVICE_MAP[serviceId] || GCP_SERVICE_MAP['cloud-run'];
    classifiedNodes.push({
      id: b.id,
      serviceId: svc.id,
      label: svc.shortName,
      cx: b.gcx * grid.scaleToImgX,
      cy: b.gcy * grid.scaleToImgY,
      region: svc.isGlobalService
        ? 'global'
        : encReg?.regionCode || regions[0]?.regionCode || svc.defaultRegion || 'us-central1',
      enclosingRegionId: svc.isGlobalService ? null : encReg?.id || null,
      confidence: stats.chromaticTotal > 12 || hue === 'darkSlate' ? 0.91 : 0.8,
    });
  }

  return classifiedNodes;
}

/**
 * Pure-JS computer-vision analyzer operating directly on `{ width, height, data }`
 * (`Uint8ClampedArray` RGBA `ImageData` — testable directly in Node 22 without a DOM).
 */
export function analyzeRasterDiagramImageData(imageData, opts = {}) {
  if (
    !imageData ||
    typeof imageData.width !== 'number' ||
    typeof imageData.height !== 'number' ||
    !imageData.data ||
    imageData.width < 16 ||
    imageData.height < 16
  ) {
    throw new Error('analyzeRasterDiagramImageData requires valid { width, height, data } ImageData.');
  }

  const { width, height, data } = imageData;

  // Step A: Perimeter background detection
  const bg = _lvEstimatePerimeterBackground(data, width, height);

  // Step B: Downsample to ~320x220 analysis grid + detect pastel/hollow region swimlanes & node card boxes
  const grid = _lvBuildAnalysisGrid(data, width, height, bg);
  const gridRegions = _lvDetectRasterRegions(grid, bg);
  const nodeBoxes = _lvDetectRasterNodeBoxes(grid, bg, gridRegions);

  // Step D: Pixel-walk connector & wire tracer across masked grid
  const tracedEdges = _lvTraceRasterConnectorEdges(grid, bg, gridRegions, nodeBoxes);

  // Step C: HSV Color-Hue + Topological Rank GCP service classifier
  const rawNodes = _lvClassifyRasterNodes(
    data,
    width,
    height,
    grid,
    bg,
    gridRegions,
    nodeBoxes,
    tracedEdges,
    opts
  );

  const rawRegions = gridRegions.map((r) => ({
    id: r.id,
    regionCode: r.regionCode,
    title: r.title,
    x: r.gx0 * grid.scaleToImgX,
    y: r.gy0 * grid.scaleToImgY,
    width: (r.gx1 - r.gx0 + 1) * grid.scaleToImgX,
    height: (r.gy1 - r.gy0 + 1) * grid.scaleToImgY,
  }));

  const diagramName = opts.filenameHint
    ? `Imported Lucidchart Diagram (${String(opts.filenameHint).replace(/^.*[\\/]/, '')})`
    : 'Imported Lucidchart Screenshot Architecture';

  const baseConfidence =
    rawNodes.length >= 4
      ? tracedEdges.length >= 2
        ? 0.91
        : 0.81
      : rawNodes.length >= 2
      ? 0.75
      : 0.4;

  const normalized = _lvNormalizeAndBuildSpec({
    rawRegions,
    rawNodes,
    rawEdges: tracedEdges,
    diagramId: 'imported-lucid-raster',
    diagramName,
    baseConfidence,
  });

  return {
    ...normalized,
    sourceFormat: 'raster',
  };
}

// ============================================================================
// SYNTHETIC LUCIDCHART SCREENSHOT GENERATOR (`ImageData`) FOR DEMO & UNIT TESTS
// ============================================================================

function _lvParseHexRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function _lvFillRectRgba(data, W, H, x0, y0, w, h, rgb) {
  const [r, g, b] = rgb;
  const xs = Math.max(0, Math.round(x0));
  const ys = Math.max(0, Math.round(y0));
  const xe = Math.min(W, Math.round(x0 + w));
  const ye = Math.min(H, Math.round(y0 + h));
  for (let y = ys; y < ye; y++) {
    let off = (y * W + xs) * 4;
    for (let x = xs; x < xe; x++, off += 4) {
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = 255;
    }
  }
}

function _lvStrokeRectRgba(data, W, H, x0, y0, w, h, rgb, thickness = 2, dashed = false) {
  const xs = Math.round(x0);
  const ys = Math.round(y0);
  const xe = Math.round(x0 + w) - 1;
  const ye = Math.round(y0 + h) - 1;

  for (let x = xs; x <= xe; x++) {
    if (dashed && Math.floor((x - xs) / 7) % 2 === 1) continue;
    _lvFillRectRgba(data, W, H, x, ys, 1, thickness, rgb);
    _lvFillRectRgba(data, W, H, x, ye - thickness + 1, 1, thickness, rgb);
  }
  for (let y = ys; y <= ye; y++) {
    if (dashed && Math.floor((y - ys) / 7) % 2 === 1) continue;
    _lvFillRectRgba(data, W, H, xs, y, thickness, 1, rgb);
    _lvFillRectRgba(data, W, H, xe - thickness + 1, y, thickness, 1, rgb);
  }
}

function _lvDrawOrthoWireRgba(data, W, H, pts, rgb, thickness = 3) {
  const half = Math.floor(thickness / 2);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    if (Math.abs(y1 - y2) <= 1) {
      const lx = Math.min(x1, x2);
      const len = Math.abs(x2 - x1) + thickness;
      _lvFillRectRgba(data, W, H, lx, y1 - half, len, thickness, rgb);
    } else if (Math.abs(x1 - x2) <= 1) {
      const ty = Math.min(y1, y2);
      const len = Math.abs(y2 - y1) + thickness;
      _lvFillRectRgba(data, W, H, x1 - half, ty, thickness, len, rgb);
    } else {
      const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
      for (let s = 0; s <= steps; s++) {
        const px = Math.round(x1 + ((x2 - x1) * s) / steps);
        const py = Math.round(y1 + ((y2 - y1) * s) / steps);
        _lvFillRectRgba(data, W, H, px - half, py - half, thickness, thickness, rgb);
      }
    }
  }
}

function _lvDrawLucidCardRgba(data, W, H, cx, cy, cw, ch, accentHex) {
  const x0 = Math.round(cx - cw * 0.5);
  const y0 = Math.round(cy - ch * 0.5);
  const white = [255, 255, 255];
  const border = _lvParseHexRgb('#BDC1C6');
  const accent = _lvParseHexRgb(accentHex);
  const textDark = _lvParseHexRgb('#3C4043');
  const textSub = _lvParseHexRgb('#80868B');

  _lvFillRectRgba(data, W, H, x0, y0, cw, ch, white);
  _lvStrokeRectRgba(data, W, H, x0, y0, cw, ch, border, 2, false);
  // Left accent bar + solid GCP icon badge
  _lvFillRectRgba(data, W, H, x0 + 2, y0 + 2, 4, ch - 4, accent);
  _lvFillRectRgba(data, W, H, x0 + 12, Math.round(cy - 14), 28, 28, accent);
  // Simulated crisp title & subtitle lines inside card
  _lvFillRectRgba(data, W, H, x0 + 48, Math.round(cy - 10), Math.max(24, cw - 62), 6, textDark);
  _lvFillRectRgba(data, W, H, x0 + 48, Math.round(cy + 4), Math.max(18, cw - 76), 4, textSub);
}

/**
 * Generates a realistic synthetic Lucidchart-style RGBA `ImageData` diagram
 * (`#F8F9FA` light canvas, pastel US & EU region containers, colored GCP icon cards,
 * and orthogonal connector wires) for 1-click UI demoing and deterministic Node unit tests.
 */
export function generateSampleLucidRasterImageData(presetKind = 'web-ha') {
  const width = 960;
  const height = 560;
  const data = new Uint8ClampedArray(width * height * 4);

  // Canvas background: Lucidchart light gray-white #F8F9FA
  _lvFillRectRgba(data, width, height, 0, 0, width, height, _lvParseHexRgb('#F8F9FA'));

  const wireRgb = _lvParseHexRgb('#1A73E8');

  if (presetKind === 'genai-rag') {
    // Pastel Amber APAC/AI Region swimlane (#FEF7E0)
    _lvFillRectRgba(data, width, height, 330, 75, 570, 410, _lvParseHexRgb('#FEF7E0'));
    _lvStrokeRectRgba(data, width, height, 330, 75, 570, 410, _lvParseHexRgb('#F9AB00'), 2, true);

    const cardW = 108;
    const cardH = 56;
    // Wires drawn first or up to card borders
    _lvDrawOrthoWireRgba(data, width, height, [[134, 280], [176, 280]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[284, 280], [386, 280]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[494, 268], [540, 268], [540, 185], [586, 185]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[494, 292], [540, 292], [540, 385], [586, 385]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[694, 185], [766, 185]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[694, 385], [766, 385]], wireRgb, 3);

    _lvDrawLucidCardRgba(data, width, height, 80, 280, cardW, cardH, '#5F6368'); // End Users
    _lvDrawLucidCardRgba(data, width, height, 230, 280, cardW, cardH, '#EA4335'); // Cloud Armor / IAP
    _lvDrawLucidCardRgba(data, width, height, 440, 280, cardW, cardH, '#4285F4'); // Cloud Run Orchestrator
    _lvDrawLucidCardRgba(data, width, height, 640, 185, cardW, cardH, '#1A73E8'); // Memorystore Vector Cache
    _lvDrawLucidCardRgba(data, width, height, 640, 385, cardW, cardH, '#1A73E8'); // Pub/Sub Telemetry
    _lvDrawLucidCardRgba(data, width, height, 820, 185, cardW, cardH, '#F9AB00'); // Vertex AI Gemini
    _lvDrawLucidCardRgba(data, width, height, 820, 385, cardW, cardH, '#34A853'); // BigQuery Sink
  } else {
    // Default 'web-ha': Multi-Region Active-Active US + EU High-Availability Architecture
    // Top region: us-central1 (#E8F0FE pastel blue)
    _lvFillRectRgba(data, width, height, 455, 65, 250, 185, _lvParseHexRgb('#E8F0FE'));
    _lvStrokeRectRgba(data, width, height, 455, 65, 250, 185, _lvParseHexRgb('#4285F4'), 2, true);

    // Bottom region: europe-west1 (#E6F4EA pastel green)
    _lvFillRectRgba(data, width, height, 455, 310, 250, 185, _lvParseHexRgb('#E6F4EA'));
    _lvStrokeRectRgba(data, width, height, 455, 310, 250, 185, _lvParseHexRgb('#34A853'), 2, true);

    const cardW = 108;
    const cardH = 56;

    // Orthogonal connector wires between card borders
    _lvDrawOrthoWireRgba(data, width, height, [[134, 280], [166, 280]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[274, 280], [306, 280]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[414, 268], [436, 268], [436, 160], [526, 160]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[414, 292], [436, 292], [436, 400], [526, 400]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[634, 160], [740, 160], [740, 200], [786, 200]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[634, 392], [740, 392], [740, 222], [786, 222]], wireRgb, 3);
    _lvDrawOrthoWireRgba(data, width, height, [[634, 412], [786, 412]], wireRgb, 3);

    // 7 distinct GCP cards across 4 topological ranks
    _lvDrawLucidCardRgba(data, width, height, 80, 280, cardW, cardH, '#5F6368'); // 1. End Users (slate)
    _lvDrawLucidCardRgba(data, width, height, 220, 280, cardW, cardH, '#EA4335'); // 2. Cloud Armor (red)
    _lvDrawLucidCardRgba(data, width, height, 360, 280, cardW, cardH, '#4285F4'); // 3. Global LB (blue fan-out)
    _lvDrawLucidCardRgba(data, width, height, 580, 160, cardW, cardH, '#4285F4'); // 4. Cloud Run (us-central1)
    _lvDrawLucidCardRgba(data, width, height, 580, 400, cardW, cardH, '#4285F4'); // 5. GKE Cluster (europe-west1)
    _lvDrawLucidCardRgba(data, width, height, 840, 210, cardW, cardH, '#4285F4'); // 6. Cloud Spanner (multi-region DB)
    _lvDrawLucidCardRgba(data, width, height, 840, 412, cardW, cardH, '#34A853'); // 7. BigQuery (green analytics)
  }

  return { width, height, data };
}

// ============================================================================
// 6. PNG METADATA SCANNER & UNIVERSAL FILE / BLOB DISPATCHER
// ============================================================================

function _lvExtractPngTextMetadata(bytes) {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    !bytes ||
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return '';
  }

  const found = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len =
      ((bytes[pos] << 24) >>> 0) +
      (bytes[pos + 1] << 16) +
      (bytes[pos + 2] << 8) +
      bytes[pos + 3];
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;

    if (type === 'tEXt' || type === 'iTXt') {
      const chunkBytes = bytes.subarray(dataStart, dataEnd);
      const str = _lvBytesToLatin1(chunkBytes).replace(/\0+/g, ' ').trim();
      if (str) found.push(str);
    }
    if (type === 'IEND') break;
    pos = dataEnd + 4;
  }

  return found.join('\n');
}

async function _lvDecodeImageBytesInBrowser(bytes, mime = 'image/png') {
  const blob = new Blob([bytes], { type: mime || 'image/png' });
  const maxDim = 1600;

  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, maxDim / Math.max(1, bmp.width, bmp.height));
      const w = Math.max(16, Math.round(bmp.width * scale));
      const h = Math.max(16, Math.round(bmp.height * scale));
      let canvas;
      if (typeof OffscreenCanvas !== 'undefined') {
        canvas = new OffscreenCanvas(w, h);
      } else if (typeof document !== 'undefined') {
        canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
      } else {
        throw new Error('Canvas unavailable for raster decoding in current environment.');
      }
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h);
    } finally {
      if (typeof bmp.close === 'function') bmp.close();
    }
  }

  if (typeof Image !== 'undefined' && typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode uploaded raster image.'));
        el.src = objUrl;
      });
      const rawW = img.naturalWidth || img.width;
      const rawH = img.naturalHeight || img.height;
      const scale = Math.min(1, maxDim / Math.max(1, rawW, rawH));
      const w = Math.max(16, Math.round(rawW * scale));
      const h = Math.max(16, Math.round(rawH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  throw new Error('Browser canvas image decoder is not available in headless Node without decodeImageBytes.');
}

/**
 * Browser & universal convenience dispatcher accepting `.pdf`, `.svg`, `.png`, `.jpg`, `.jpeg`,
 * or `.webp` `File` / `Blob` objects (or raw `ImageData` / `Uint8Array`), invoking the appropriate
 * vector or computer-vision analyzer, and returning `{ arch, report }`.
 */
async function importLucidDiagramFile(fileOrBlob, opts = {}) {
  if (!fileOrBlob) {
    throw new Error('importLucidDiagramFile requires a File, Blob, Uint8Array, or ImageData object.');
  }

  // Direct ImageData passthrough
  if (
    typeof fileOrBlob.width === 'number' &&
    typeof fileOrBlob.height === 'number' &&
    fileOrBlob.data
  ) {
    const report = analyzeRasterDiagramImageData(fileOrBlob, opts);
    return { arch: createArchitectureFromSpec(report.spec), report };
  }

  const name = String(fileOrBlob.name || opts.filename || '').trim();
  const lowerName = name.toLowerCase();
  const mime = String(fileOrBlob.type || opts.mimeType || '').toLowerCase();

  let bytes;
  if (fileOrBlob instanceof Uint8Array) {
    bytes = fileOrBlob;
  } else if (fileOrBlob instanceof ArrayBuffer) {
    bytes = new Uint8Array(fileOrBlob);
  } else if (typeof fileOrBlob.arrayBuffer === 'function') {
    bytes = new Uint8Array(await fileOrBlob.arrayBuffer());
  } else if (typeof fileOrBlob === 'string') {
    bytes = new TextEncoder().encode(fileOrBlob);
  } else {
    throw new Error('Unsupported diagram input object.');
  }

  const isPdfMagic =
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46;

  if (isPdfMagic || mime.includes('pdf') || lowerName.endsWith('.pdf')) {
    let report = await parseLucidPdfBytes(bytes);
    if (report.embeddedJpegBytes && report.detectedNodes.length === 0) {
      const decodeFn = opts.decodeImageBytes || _lvDecodeImageBytesInBrowser;
      try {
        const jpegImageData = await decodeFn(report.embeddedJpegBytes, 'image/jpeg');
        const rasterReport = analyzeRasterDiagramImageData(jpegImageData, {
          filenameHint: name || 'lucid-pdf-scan.jpg',
        });
        report = {
          ...rasterReport,
          sourceFormat: 'pdf',
          embeddedJpegBytes: report.embeddedJpegBytes,
        };
      } catch {
        // Keep vector/raw report with embeddedJpegBytes exposed for caller if headless Node lacks JPEG decoder
      }
    }
    const arch = createArchitectureFromSpec(report.spec);
    return { arch, report };
  }

  // Check for SVG XML by extension, MIME, or leading `<svg` / `<?xml`
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .trim();
  const isSvg =
    mime.includes('svg') ||
    lowerName.endsWith('.svg') ||
    /^<svg\b/i.test(headText) ||
    (/^<\?xml\b/i.test(headText) && /<svg\b/i.test(new TextDecoder('utf-8', { fatal: false }).decode(bytes)));

  if (isSvg) {
    const fullSvgText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const report = parseLucidSvgText(fullSvgText);
    const arch = createArchitectureFromSpec(report.spec);
    return { arch, report };
  }

  // Raster image (.png, .jpg, .jpeg, .webp)
  const pngMeta = _lvExtractPngTextMetadata(bytes);
  const decodeFn = opts.decodeImageBytes || _lvDecodeImageBytesInBrowser;
  const inferredMime =
    mime ||
    (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')
      ? 'image/jpeg'
      : lowerName.endsWith('.webp')
      ? 'image/webp'
      : 'image/png');

  const imageData = await decodeFn(bytes, inferredMime);
  const report = analyzeRasterDiagramImageData(imageData, {
    filenameHint: name || opts.filenameHint || '',
    metadataText: [opts.metadataText || '', pngMeta].filter(Boolean).join('\n'),
  });
  const arch = createArchitectureFromSpec(report.spec);
  return { arch, report };
}

export { parseLucidPdfBytes, importLucidDiagramFile };
