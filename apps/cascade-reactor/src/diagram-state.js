/**
 * Cascade Reactor (GCP Edition) — Lucidchart Interactive Graph, Region Swimlanes,
 * In-Place Service Hot-Swap, Wire Splicing, Undo/Redo & Shareable #arch=... State
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';

export const NODE_CARD_W = 192;
export const NODE_CARD_H = 84;

let _idSeq = 100;
export function nextEntityId(prefix = 'n') {
  _idSeq += 1;
  return `${prefix}_${_idSeq}`;
}

export function createArchitectureFromSpec(spec = {}) {
  const regions = (spec.regions || []).map((r) => ({
    id: r.id || nextEntityId('reg'),
    regionCode: GCP_REGIONS[r.regionCode] ? r.regionCode : 'us-central1',
    title: r.title || GCP_REGIONS[r.regionCode]?.shortLabel || r.regionCode,
    x: Number(r.x ?? 260),
    y: Number(r.y ?? 120),
    width: Math.max(240, Number(r.width ?? 520)),
    height: Math.max(180, Number(r.height ?? 340)),
    failed: Boolean(r.failed),
  }));

  const nodes = (spec.nodes || []).map((n) => createNodeRecord(n));
  const nodeIds = new Set(nodes.map((n) => n.id));

  const edges = (spec.edges || [])
    .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to)
    .map((e) => ({
      id: e.id || nextEntityId('e'),
      from: e.from,
      to: e.to,
      fromPort: e.fromPort || 'auto',
      toPort: e.toPort || 'auto',
      weight: Number(e.weight ?? 1.0),
      // Live telemetry on wire
      flowRps: 0,
      ddosFlowRps: 0,
      retryFlowRps: 0,
      oneWayMs: 0.5,
      isCrossRegion: false,
      egressUsdPerMonth: 0,
    }));

  const arch = {
    id: spec.id || 'custom-gcp',
    name: spec.name || 'Custom GCP Architecture',
    loadMultiplier: Number(spec.loadMultiplier ?? 1.0),
    waveMode: spec.waveMode || 'STEADY',
    maxClientRetries: Number(spec.maxClientRetries ?? 3),
    clientTimeoutMs: Number(spec.clientTimeoutMs ?? 500),
    simTimeSec: 0,
    cacheFlushTimerSec: 0,
    regions,
    nodes,
    edges,
    activeChaos: Array.isArray(spec.activeChaos)
      ? spec.activeChaos.map((c) => ({ ...c }))
      : [],
    shockwaves: [],
    telemetry: {
      cleanDemandRps: 0,
      ddosDemandRps: 0,
      blockedDdosRps: 0,
      effectiveTotalInflowRps: 0,
      goodputRps: 0,
      goodputPct: 100,
      endToEndP99Ms: 0,
      crossRegionHopCount: 0,
      retryAmplification: 1.0,
      trappedInMetastable: false,
      coldStartNodesCount: 0,
      activePoliciesCount: 0,
    },
  };

  syncNodesWithRegionContainers(arch);
  return arch;
}

export function createNodeRecord(n) {
  const svc = GCP_SERVICE_MAP[n.serviceId] || GCP_SERVICE_MAP['cloud-run'];
  const minUnits = n.minUnits ?? svc.minUnits;
  const maxUnits = Math.max(minUnits, n.maxUnits ?? svc.maxUnits);
  const initialUnits = Math.max(minUnits, Math.min(maxUnits, n.units ?? svc.defaultUnits));
  const skuId = n.skuId || svc.defaultSkuId;
  const config = { ...(svc.defaultConfig || {}), ...(n.config || {}) };

  const rec = {
    id: n.id || nextEntityId('n'),
    serviceId: svc.id,
    skuId,
    config,
    label: n.label || svc.shortName,
    x: Number(n.x ?? 400),
    y: Number(n.y ?? 300),
    region: svc.isGlobalService ? 'global' : (n.region || svc.defaultRegion || 'us-central1'),
    minUnits,
    maxUnits,
    currentUnits: initialUnits,
    desiredUnits: initialUnits,
    pumpRps: n.pumpRps ?? svc.defaultPumpRps,
    hitRate: n.hitRate ?? svc.defaultHitRate,
    baseHitRate: n.hitRate ?? svc.defaultHitRate,
    policies: new Set(n.policies || []),
    critical: n.critical !== false,
    faultSlowdown: Number(n.faultSlowdown ?? 1.0),
    regionFailed: false,
    // Live transient physics variables
    queueDepth: 0,
    retryBacklogRps: 0,
    cleanInflowRps: 0,
    ddosInflowRps: 0,
    blockedRps: 0,
    retryInflowRps: 0,
    goodputRps: 0,
    shedRps: 0,
    timeoutRps: 0,
    utilization: 0,
    localLatencyMs: svc.baseLatencyMs,
    coldStartActiveMs: 0,
    activeConnections: 0,
    kvCachePct: svc.behavior === 'AI_ACCELERATOR' ? 24 : 0,
    breakerOpenFraction: 0,
  };
  const resolved = resolveNodeSkuSpecs(rec);
  rec.localLatencyMs = resolved.baseLatencyMs;
  if (!resolved.isGlobalEffective && rec.region === 'global') {
    rec.region = n.region && n.region !== 'global' ? n.region : 'us-central1';
  }
  return rec;
}

/**
 * Automatically assigns each non-global node's `region` and `regionFailed` flag
 * if its center lies inside a GCP Region container box on the canvas.
 */
export function syncNodesWithRegionContainers(arch) {
  for (const node of arch.nodes) {
    const resolved = resolveNodeSkuSpecs(node);
    if (resolved.isGlobalEffective) {
      node.region = 'global';
      node.regionFailed = false;
      continue;
    }
    if (node.region === 'global') {
      node.region = 'us-central1';
    }

    let matchedBox = null;
    for (let i = arch.regions.length - 1; i >= 0; i--) {
      const box = arch.regions[i];
      if (
        node.x >= box.x &&
        node.x <= box.x + box.width &&
        node.y >= box.y &&
        node.y <= box.y + box.height
      ) {
        matchedBox = box;
        break;
      }
    }

    if (matchedBox) {
      node.region = matchedBox.regionCode;
      node.regionFailed = Boolean(matchedBox.failed);
    } else {
      const sameRegFailed = arch.regions.some(
        (b) => b.regionCode === node.region && b.failed
      );
      node.regionFailed = sameRegFailed;
    }
  }
}

export function setNodeSkuOrConfig(arch, nodeId, patch = {}) {
  const node = arch.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  if (patch.skuId) node.skuId = patch.skuId;
  if (patch.config && typeof patch.config === 'object') {
    node.config = { ...(node.config || {}), ...patch.config };
  }
  syncNodesWithRegionContainers(arch);
  arch.shockwaves.push({ x: node.x, y: node.y, age: 0, maxAge: 0.7, color: '#1a73e8' });
  return resolveNodeSkuSpecs(node);
}

export function addArchitectureNode(arch, opts) {
  const node = createNodeRecord(opts);
  arch.nodes.push(node);
  syncNodesWithRegionContainers(arch);
  arch.shockwaves.push({ x: node.x, y: node.y, age: 0, maxAge: 0.8, color: '#4285f4' });
  return node;
}

export function removeArchitectureNode(arch, nodeId) {
  arch.nodes = arch.nodes.filter((n) => n.id !== nodeId);
  arch.edges = arch.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
}

export function removeArchitectureEdge(arch, edgeId) {
  arch.edges = arch.edges.filter((e) => e.id !== edgeId);
}

export function duplicateArchitectureNode(arch, nodeId) {
  const src = arch.nodes.find((n) => n.id === nodeId);
  if (!src) return null;
  return addArchitectureNode(arch, {
    serviceId: src.serviceId,
    skuId: src.skuId,
    config: { ...(src.config || {}) },
    label: `${src.label} Copy`,
    x: src.x + 44,
    y: src.y + 44,
    region: src.region,
    minUnits: src.minUnits,
    maxUnits: src.maxUnits,
    units: Math.round(src.currentUnits),
    pumpRps: src.pumpRps,
    hitRate: src.baseHitRate,
    policies: Array.from(src.policies),
  });
}

/**
 * Hot-swaps an existing node's Google Cloud service icon & physics profile in place
 * while preserving its canvas position and all connected wires!
 */
export function swapArchitectureNodeService(arch, nodeId, newServiceId) {
  const node = arch.nodes.find((n) => n.id === nodeId);
  const newSvc = GCP_SERVICE_MAP[newServiceId];
  if (!node || !newSvc) return null;

  const oldSvc = GCP_SERVICE_MAP[node.serviceId];
  const hadDefaultLabel = !oldSvc || node.label === oldSvc.shortName || node.label === oldSvc.name;

  node.serviceId = newSvc.id;
  node.skuId = newSvc.defaultSkuId;
  node.config = { ...(newSvc.defaultConfig || {}) };
  if (hadDefaultLabel) node.label = newSvc.shortName;
  if (newSvc.isGlobalService) {
    node.region = 'global';
  } else if (node.region === 'global') {
    node.region = newSvc.defaultRegion || 'us-central1';
  }

  node.minUnits = newSvc.minUnits;
  node.maxUnits = newSvc.maxUnits;
  node.currentUnits = newSvc.defaultUnits;
  node.desiredUnits = newSvc.defaultUnits;
  if (newSvc.defaultPumpRps > 0) node.pumpRps = newSvc.defaultPumpRps;
  node.hitRate = newSvc.defaultHitRate;
  node.baseHitRate = newSvc.defaultHitRate;
  node.queueDepth = 0;
  node.retryBacklogRps *= 0.2;
  node.coldStartActiveMs = 0;

  syncNodesWithRegionContainers(arch);
  arch.shockwaves.push({ x: node.x, y: node.y, age: 0, maxAge: 0.9, color: newSvc.color });
  return node;
}

export function connectArchitectureNodes(arch, fromId, toId, opts = {}) {
  if (!fromId || !toId || fromId === toId) return null;
  const exists = arch.edges.find((e) => e.from === fromId && e.to === toId);
  if (exists) return exists;

  const edge = {
    id: opts.id || nextEntityId('e'),
    from: fromId,
    to: toId,
    fromPort: opts.fromPort || 'auto',
    toPort: opts.toPort || 'auto',
    weight: Number(opts.weight ?? 1.0),
    flowRps: 0,
    ddosFlowRps: 0,
    retryFlowRps: 0,
    oneWayMs: 0.5,
    isCrossRegion: false,
    egressUsdPerMonth: 0,
  };
  arch.edges.push(edge);
  return edge;
}

/**
 * Lucidchart inline wire-splicing: dropping a GCP icon (e.g. Cloud Armor, Cloud CDN, Memorystore, Pub/Sub)
 * directly onto wire `A -> B` inserts the new node and rewires `A -> NewNode -> B`!
 */
export function spliceServiceOntoEdge(arch, edgeId, serviceId, x, y) {
  const edge = arch.edges.find((e) => e.id === edgeId);
  if (!edge) return null;
  const fromNode = arch.nodes.find((n) => n.id === edge.from);
  const newNode = addArchitectureNode(arch, {
    serviceId,
    x,
    y,
    region: fromNode?.region || 'us-central1',
  });
  const oldTo = edge.to;
  const oldWeight = edge.weight;
  removeArchitectureEdge(arch, edgeId);
  connectArchitectureNodes(arch, fromNode.id, newNode.id, { weight: oldWeight });
  connectArchitectureNodes(arch, newNode.id, oldTo, { weight: 1.0 });
  return newNode;
}

export function addRegionContainer(arch, regionCode = 'us-central1', x = 260, y = 140) {
  const regMeta = GCP_REGIONS[regionCode] || GCP_REGIONS['us-central1'];
  const box = {
    id: nextEntityId('reg'),
    regionCode: regMeta.code,
    title: regMeta.shortLabel,
    x,
    y,
    width: 480,
    height: 300,
    failed: false,
  };
  arch.regions.push(box);
  syncNodesWithRegionContainers(arch);
  return box;
}

/**
 * Computes 2D port coordinates ('top', 'right', 'bottom', 'left', or 'auto') for a node card.
 */
export function getNodePortPosition(node, side, targetNode = null) {
  let resolved = side;
  if (!side || side === 'auto') {
    if (targetNode) {
      const dx = targetNode.x - node.x;
      const dy = targetNode.y - node.y;
      if (Math.abs(dx) >= Math.abs(dy) * 0.75) {
        resolved = dx >= 0 ? 'right' : 'left';
      } else {
        resolved = dy >= 0 ? 'bottom' : 'top';
      }
    } else {
      resolved = 'right';
    }
  }

  const hw = NODE_CARD_W * 0.5;
  const hh = NODE_CARD_H * 0.5;
  if (resolved === 'left') return { x: node.x - hw, y: node.y, side: 'left' };
  if (resolved === 'top') return { x: node.x, y: node.y - hh, side: 'top' };
  if (resolved === 'bottom') return { x: node.x, y: node.y + hh, side: 'bottom' };
  return { x: node.x + hw, y: node.y, side: 'right' };
}

/**
 * Auto-layouts nodes left-to-right by topological rank and frames any existing region boxes cleanly.
 */
export function autoLayoutArchitecture(arch) {
  if (arch.nodes.length === 0) return;
  const rankOf = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));

  for (let pass = 0; pass < arch.nodes.length; pass++) {
    for (const e of arch.edges) {
      if (rankOf[e.from] !== undefined && rankOf[e.to] !== undefined) {
        if (rankOf[e.from] + 1 > rankOf[e.to] && rankOf[e.from] < 10) {
          rankOf[e.to] = rankOf[e.from] + 1;
        }
      }
    }
  }

  const byRank = {};
  for (const n of arch.nodes) {
    const r = rankOf[n.id] || 0;
    if (!byRank[r]) byRank[r] = [];
    byRank[r].push(n);
  }

  const ranks = Object.keys(byRank)
    .map(Number)
    .sort((a, b) => a - b);

  ranks.forEach((r, colIdx) => {
    const colNodes = byRank[r];
    colNodes.sort((a, b) => a.region.localeCompare(b.region));
    colNodes.forEach((node, rowIdx) => {
      node.x = 160 + colIdx * 245;
      node.y = 370 + (rowIdx - (colNodes.length - 1) * 0.5) * 145;
    });
  });

  // Refit region containers around member nodes
  for (const box of arch.regions) {
    const members = arch.nodes.filter(
      (n) => !GCP_SERVICE_MAP[n.serviceId]?.isGlobalService && n.region === box.regionCode
    );
    if (members.length > 0) {
      const minX = Math.min(...members.map((m) => m.x - NODE_CARD_W * 0.5)) - 34;
      const maxX = Math.max(...members.map((m) => m.x + NODE_CARD_W * 0.5)) + 34;
      const minY = Math.min(...members.map((m) => m.y - NODE_CARD_H * 0.5)) - 48;
      const maxY = Math.max(...members.map((m) => m.y + NODE_CARD_H * 0.5)) + 32;
      box.x = minX;
      box.y = minY;
      box.width = Math.max(230, maxX - minX);
      box.height = Math.max(150, maxY - minY);
    }
  }
  syncNodesWithRegionContainers(arch);
}

export function serializeArchitectureSpec(arch) {
  return {
    schema: 'cascade-reactor.gcp-arch.v2',
    id: arch.id,
    name: arch.name,
    loadMultiplier: Number(arch.loadMultiplier.toFixed(2)),
    waveMode: arch.waveMode,
    maxClientRetries: arch.maxClientRetries,
    clientTimeoutMs: arch.clientTimeoutMs,
    regions: arch.regions.map((r) => ({
      id: r.id,
      regionCode: r.regionCode,
      title: r.title,
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      failed: Boolean(r.failed),
    })),
    nodes: arch.nodes.map((n) => ({
      id: n.id,
      serviceId: n.serviceId,
      skuId: n.skuId,
      config: { ...(n.config || {}) },
      label: n.label,
      x: Math.round(n.x),
      y: Math.round(n.y),
      region: n.region,
      minUnits: n.minUnits,
      maxUnits: n.maxUnits,
      units: Math.max(n.minUnits, Math.round(n.currentUnits)),
      pumpRps: Math.round(n.pumpRps),
      hitRate: Number(n.baseHitRate.toFixed(2)),
      critical: n.critical,
      faultSlowdown: n.faultSlowdown,
      policies: Array.from(n.policies),
    })),
    edges: arch.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      fromPort: e.fromPort,
      toPort: e.toPort,
      weight: Number(e.weight.toFixed(2)),
    })),
    activeChaos: Array.isArray(arch.activeChaos)
      ? arch.activeChaos.map((c) => ({ ...c }))
      : [],
  };
}

export function encodeArchitectureHash(arch) {
  const spec = serializeArchitectureSpec(arch);
  const json = JSON.stringify(spec);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(json, 'utf8').toString('base64url');
  }
  const b64 = btoa(unescape(encodeURIComponent(json)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeArchitectureHash(encoded) {
  const clean = encoded.replace(/^#?arch=/, '').trim();
  if (!clean) throw new Error('Empty architecture hash.');
  let json;
  if (typeof Buffer !== 'undefined') {
    json = Buffer.from(clean, 'base64url').toString('utf8');
  } else {
    const pad = clean.replace(/-/g, '+').replace(/_/g, '/');
    json = decodeURIComponent(escape(atob(pad)));
  }
  const parsed = JSON.parse(json);
  if (!parsed || !Array.isArray(parsed.nodes)) {
    throw new Error('Malformed architecture payload.');
  }
  return createArchitectureFromSpec(parsed);
}

export class UndoHistoryManager {
  constructor(limit = 50) {
    this.limit = limit;
    this.past = [];
    this.future = [];
  }

  record(arch) {
    this.past.push(JSON.stringify(serializeArchitectureSpec(arch)));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }

  undo(currentArch) {
    if (this.past.length === 0) return null;
    this.future.push(JSON.stringify(serializeArchitectureSpec(currentArch)));
    const prevJson = this.past.pop();
    return createArchitectureFromSpec(JSON.parse(prevJson));
  }

  redo(currentArch) {
    if (this.future.length === 0) return null;
    this.past.push(JSON.stringify(serializeArchitectureSpec(currentArch)));
    const nextJson = this.future.pop();
    return createArchitectureFromSpec(JSON.parse(nextJson));
  }
}
