/**
 * Cascade Reactor (GCP & Lucidchart Edition) — Clean Google Cloud Marketing & Lucidchart Canvas
 *
 * Visual language:
 *  - Crisp Light Workspace (#F8F9FA canvas, #DADCE0 Lucidchart dot grid, #FFFFFF cards, zero neon)
 *  - Official Google Cloud solid faceted hexagon icons (#4285F4 Blue, #34A853 Green, #FBBC04 Yellow, #EA4335 Red)
 *  - Orthogonal (Lucidchart right-angle rounded) & Curved Bezier connectors with live traffic pulses
 *  - Live Wire/Card Overlay Modes: 'rps' | 'latency' | 'data' | 'security' | 'ai' | 'cost'
 *  - 1-Click 2.5D Cloudcraft-style Isometric Perspective Toggle
 */

import { GCP_REGIONS, RESILIENCE_POLICIES } from './constants.js';
import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';
import { getNodePortPosition, NODE_CARD_H, NODE_CARD_W } from './diagram-state.js';
import { formatBandwidthCompact, formatStorageTbCompact } from './data-volume-engine.js';
import { computeIamBlastRadius } from './security-posture.js';
import { formatTokensCompact } from './genai-token-engine.js';

/**
 * Generates a crisp official Lucidchart / Google Cloud solid faceted hexagonal SVG icon
 * with clean white inner product geometry (zero neon glow).
 */
export function renderGcpPaletteSvgIcon(svc, size = 28) {
  const c = svc.color || '#4285f4';
  const darkC = _shadeHex(c, -22);
  const lightC = _shadeHex(c, 16);
  const inner = _svgInnerWhiteGlyph(svc.glyph);
  return `<svg width="${size}" height="${size}" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <polygon points="14,1.8 25,8.1 25,19.9 14,26.2 3,19.9 3,8.1" fill="${c}"/>
    <polygon points="14,1.8 25,8.1 14,14 3,8.1" fill="${lightC}" fill-opacity="0.55"/>
    <polygon points="14,14 25,8.1 25,19.9 14,26.2" fill="${darkC}" fill-opacity="0.38"/>
    ${inner}
  </svg>`;
}

export function renderChaosItemSvgIcon(item, catColor = '#d93025', size = 24) {
  const s = `stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"`;
  let inner = `<polygon points="13,5.5 8.5,13 12.2,13 11,18.5 15.8,11 12.2,11" fill="#ffffff"/>`;
  switch (item?.glyph) {
    case 'clock':
    case 'hourglass':
      inner = `<circle cx="12" cy="12" r="5.2" ${s}/><path d="M12 9.2V12l2 1.4" ${s}/>`;
      break;
    case 'cut':
      inner = `<path d="M6.8 12h3.4M13.8 12h3.4M10.8 8.5l2.4 7" ${s}/>`;
      break;
    case 'drop':
    case 'leak':
      inner = `<path d="M12 6.8c2.6 3.1 3.9 5 3.9 6.6a3.9 3.9 0 0 1-7.8 0c0-1.6 1.3-3.5 3.9-6.6z" ${s}/>`;
      break;
    case 'gauge':
      inner = `<path d="M7.2 14.8a5 5 0 1 1 9.6 0" ${s}/><path d="M12 13.5l2.4-2.6" ${s}/>`;
      break;
    case 'flame':
    case 'stampede':
      inner = `<polygon points="13.2,5.8 8.4,12.8 12,12.8 10.8,18.2 16,11.2 12.4,11.2" fill="#ffffff"/>`;
      break;
    case 'disk':
    case 'dbcrash':
      inner = `<ellipse cx="12" cy="8.5" rx="4.6" ry="1.9" ${s}/><path d="M7.4 8.5v6.8c0 1.1 2.1 1.9 4.6 1.9s4.6-.8 4.6-1.9V8.5M9.8 12.2l4.4 3.2M14.2 12.2l-4.4 3.2" ${s}/>`;
      break;
    case 'cpu':
    case 'mem':
      inner = `<rect x="8.2" y="8.2" width="7.6" height="7.6" rx="1.4" ${s}/><path d="M10.5 6.4v1.8M13.5 6.4v1.8M10.5 15.8v1.8M13.5 15.8v1.8M6.4 10.5h1.8M6.4 13.5h1.8M15.8 10.5h1.8M15.8 13.5h1.8" ${s}/>`;
      break;
    case 'spike':
    case 'bloat':
      inner = `<path d="M6.8 15.5l3.2-3.4 2.2 2.2 4.6-5.6M13.6 8.7h3.2v3.2" ${s}/>`;
      break;
    case 'herd':
    case 'cascade':
    case 'threads':
      inner = `<circle cx="8.5" cy="9.2" r="1.5" fill="#ffffff"/><circle cx="8.5" cy="14.8" r="1.5" fill="#ffffff"/><circle cx="15.5" cy="12" r="1.8" fill="#ffffff"/><path d="M10 9.8l4 1.6M10 14.2l4-1.6" ${s}/>`;
      break;
    case 'lag':
    case 'pool':
      inner = `<path d="M7.5 9.5h9M7.5 14.5h5.5M14.5 12.8l2.2 1.7-2.2 1.7" ${s}/>`;
      break;
    case 'lock':
    case 'kms':
      inner = `<rect x="8.2" y="11.2" width="7.6" height="5.6" rx="1.2" ${s}/><path d="M9.8 11.2V9.6a2.2 2.2 0 0 1 4.4 0v1.6" ${s}/>`;
      break;
    case 'ai429':
      inner = `<path d="M12 6.5l1.6 3.8 3.9 1.7-3.9 1.7-1.6 3.8-1.6-3.8-3.9-1.7 3.9-1.7z" fill="#ffffff"/>`;
      break;
    default:
      break;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="${catColor}"/>
    ${inner}
  </svg>`;
}

function _svgInnerWhiteGlyph(glyph) {
  const s = `stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"`;
  switch (glyph) {
    case 'users':
      return `<circle cx="14" cy="10.5" r="2.7" ${s}/><path d="M8.8 19.5c0-2.6 2.3-4.4 5.2-4.4s5.2 1.8 5.2 4.4" ${s}/>`;
    case 'bolt':
      return `<polygon points="15.2,6.8 9.8,14.6 13.8,14.6 12.6,21.2 18.4,13.2 14.4,13.2" fill="#ffffff"/>`;
    case 'iot':
      return `<circle cx="14" cy="14" r="2.2" fill="#ffffff"/><path d="M10 10a5.6 5.6 0 0 1 8 0M8 14a8.2 8.2 0 0 1 12 0" ${s}/>`;
    case 'skull':
      return `<path d="M14 7.5l6 10.8H8z" ${s}/><line x1="14" y1="11.5" x2="14" y2="14.7" ${s}/><circle cx="14" cy="16.8" r="0.9" fill="#ffffff"/>`;
    case 'lb':
      return `<circle cx="9.2" cy="14" r="2" fill="#ffffff"/><circle cx="18.8" cy="9.5" r="1.9" fill="#ffffff"/><circle cx="18.8" cy="18.5" r="1.9" fill="#ffffff"/><path d="M11 13.2l6-3M11 14.8l6 3" ${s}/>`;
    case 'cdn':
    case 'globe':
      return `<circle cx="14" cy="14" r="5.5" ${s}/><line x1="8.5" y1="14" x2="19.5" y2="14" ${s}/><ellipse cx="14" cy="14" rx="2.6" ry="5.5" ${s}/>`;
    case 'gateway':
      return `<rect x="8.8" y="9.2" width="10.4" height="9.6" rx="1.8" ${s}/><path d="M12 14h4M14.5 12l2 2-2 2" ${s}/>`;
    case 'link':
      return `<path d="M11.8 16.2l-1.4 1.4a2.6 2.6 0 0 1-3.6-3.6l2.2-2.2a2.6 2.6 0 0 1 3.6 0M16.2 11.8l1.4-1.4a2.6 2.6 0 0 1 3.6 3.6L19 16.2a2.6 2.6 0 0 1-3.6 0" ${s}/><line x1="11.8" y1="16.2" x2="16.2" y2="11.8" ${s}/>`;
    case 'shield':
      return `<path d="M14 7.4l5.6 2.2v4.3c0 3.5-2.4 5.9-5.6 7-3.2-1.1-5.6-3.5-5.6-7V9.6z" ${s}/><path d="M11.6 14l1.7 1.7 3.3-3.3" ${s}/>`;
    case 'lock':
      return `<rect x="9.5" y="13.2" width="9" height="6.8" rx="1.5" ${s}/><path d="M11.3 13.2v-2a2.7 2.7 0 0 1 5.4 0v2" ${s}/>`;
    case 'run':
      return `<polygon points="11,9.2 19.2,14 11,18.8" fill="#ffffff"/>`;
    case 'k8s':
      return `<circle cx="14" cy="14" r="4.8" ${s}/><circle cx="14" cy="14" r="1.6" fill="#ffffff"/><path d="M14 7.5v2M14 18.5v2M7.5 14h2M18.5 14h2" ${s}/>`;
    case 'vm':
      return `<rect x="9.5" y="9.5" width="9" height="9" rx="1.6" ${s}/><rect x="12.2" y="12.2" width="3.6" height="3.6" fill="#ffffff"/><path d="M12 7.5v2M16 7.5v2M12 18.5v2M16 18.5v2M7.5 12h2M7.5 16h2M18.5 12h2M18.5 16h2" stroke="#ffffff" stroke-width="1.3"/>`;
    case 'cache':
      return `<polygon points="14,8.2 20,11.6 14,15 8,11.6" ${s}/><path d="M8 14.8l6 3.4 6-3.4" ${s}/>`;
    case 'queue':
      return `<circle cx="9.4" cy="10.5" r="1.6" fill="#ffffff"/><circle cx="9.4" cy="17.5" r="1.6" fill="#ffffff"/><circle cx="14.2" cy="14" r="2" fill="#ffffff"/><circle cx="19.2" cy="14" r="1.6" fill="#ffffff"/><path d="M10.8 11.3l2.6 2M10.8 16.7l2.6-2M16 14h2" ${s}/>`;
    case 'db':
      return `<ellipse cx="14" cy="9.8" rx="5" ry="2.1" ${s}/><path d="M9 9.8v8.2c0 1.2 2.2 2.1 5 2.1s5-.9 5-2.1V9.8" ${s}/><path d="M9 13.9c0 1.2 2.2 2.1 5 2.1s5-.9 5-2.1" ${s}/>`;
    case 'spanner':
      return `<circle cx="14" cy="14" r="2.1" fill="#ffffff"/><circle cx="14" cy="8.2" r="1.6" fill="#ffffff"/><circle cx="9" cy="17.4" r="1.6" fill="#ffffff"/><circle cx="19" cy="17.4" r="1.6" fill="#ffffff"/><path d="M14 9.8v2.4M12.4 15.1l-2.2 1.5M15.6 15.1l2.2 1.5" ${s}/>`;
    case 'bucket':
      return `<path d="M9 10h10l-1.3 9H10.3z" ${s}/><line x1="8.3" y1="10" x2="19.7" y2="10" ${s}/>`;
    case 'analytics':
      return `<circle cx="13.4" cy="13.4" r="4.6" ${s}/><line x1="16.8" y1="16.8" x2="20" y2="20" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><path d="M11.4 15v-2M13.5 15v-3.5M15.6 15v-1.3" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/>`;
    case 'stream':
      return `<path d="M8.5 11.2c2.5-1.8 4.5 1.8 7 0s2.5 0 4 0M8.5 16.2c2.5-1.8 4.5 1.8 7 0s2.5 0 4 0" ${s}/>`;
    case 'ai':
      return `<path d="M14 7.5l2 4.5 4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2z" fill="#ffffff"/>`;
    default:
      return `<circle cx="14" cy="14" r="3.2" ${s}/>`;
  }
}

export class GcpCanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    this.width = 1280;
    this.height = 800;
    this.dpr = 1;

    this.viewMode = '2d'; // '2d' (Lucidchart) | 'iso' (2.5D Cloudcraft)
    this.connectorStyle = 'orthogonal'; // 'orthogonal' | 'curved'
    this.overlayMode = 'rps'; // 'rps' | 'latency' | 'cost'

    this.panX = 0;
    this.panY = 0;
    this.zoom = 1.0;

    this.hitNodes = [];
    this.hitPorts = [];
    this.hitEdges = [];
    this.hitRegions = [];
    this.hitRegionFailBtns = [];
    this.hitRegionResizers = [];

    this.packetSeeds = Array.from({ length: 30 }, (_, i) => ({
      phase: (i * 0.6180339) % 1,
      speedJitter: 0.92 + (i % 4) * 0.05,
    }));
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  fitToViewport(arch) {
    const leftPad = 264;
    const rightPad = 336;
    const topPad = 76;
    const botPad = 68;
    const availW = Math.max(360, this.width - leftPad - rightPad);
    const availH = Math.max(280, this.height - topPad - botPad);

    let minX = 60;
    let maxX = 1040;
    let minY = 110;
    let maxY = 560;

    if (arch.nodes.length > 0 || arch.regions.length > 0) {
      const xs = [];
      const ys = [];
      for (const n of arch.nodes) {
        xs.push(n.x - 120, n.x + 120);
        ys.push(n.y - 70, n.y + 70);
      }
      for (const r of arch.regions) {
        xs.push(r.x - 20, r.x + r.width + 20);
        ys.push(r.y - 20, r.y + r.height + 20);
      }
      minX = Math.min(...xs);
      maxX = Math.max(...xs);
      minY = Math.min(...ys);
      maxY = Math.max(...ys);
    }

    const spanW = Math.max(380, maxX - minX);
    const spanH = Math.max(260, maxY - minY);
    this.zoom = Math.max(0.55, Math.min(1.18, Math.min(availW / spanW, availH / spanH) * 0.92));

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const targetScreenX = leftPad + availW * 0.5;
    const targetScreenY = topPad + availH * 0.5;

    this.panX = targetScreenX - cx * this.zoom;
    this.panY = targetScreenY - cy * this.zoom;
  }

  worldToScreen(wx, wy, wz = 0) {
    if (this.viewMode === '2d') {
      return {
        sx: wx * this.zoom + this.panX,
        sy: wy * this.zoom + this.panY,
      };
    }
    const cx = 560;
    const cy = 340;
    const dx = (wx - cx) * this.zoom;
    const dy = (wy - cy) * this.zoom;
    const isoX = (dx - dy * 0.72) * 0.86;
    const isoY = (dx * 0.34 + dy * 0.58) * 0.82 - wz * this.zoom;
    const screenCx = 264 + Math.max(360, this.width - 600) * 0.5 + (this.panX - (264 + Math.max(360, this.width - 600) * 0.5 - cx * this.zoom)) * 0.45;
    const screenCy = 76 + Math.max(280, this.height - 144) * 0.52;
    return {
      sx: screenCx + isoX,
      sy: screenCy + isoY,
    };
  }

  screenToWorld(sx, sy) {
    if (this.viewMode === '2d') {
      return {
        wx: (sx - this.panX) / this.zoom,
        wy: (sy - this.panY) / this.zoom,
      };
    }
    return {
      wx: (sx - this.panX) / this.zoom,
      wy: (sy - this.panY) / this.zoom,
    };
  }

  render(arch, uiState, nowSec) {
    const ctx = this.ctx;
    const W = this.width;
    const H = this.height;

    this.hitNodes = [];
    this.hitPorts = [];
    this.hitEdges = [];
    this.hitRegions = [];
    this.hitRegionFailBtns = [];
    this.hitRegionResizers = [];

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Clean Lucidchart / Google Cloud Light Canvas Surface
    ctx.fillStyle = this.viewMode === 'iso' ? '#f1f3f4' : '#f8f9fa';
    ctx.fillRect(0, 0, W, H);
    this._drawDotMatrix(ctx, W, H);

    // 2. Render GCP Region / VPC Swimlane Containers
    for (const box of arch.regions) {
      this._drawRegionContainer(ctx, box, uiState);
    }

    // 3. Lucidchart Smart Alignment Snap Guides
    if (this.viewMode === '2d' && uiState.snapGuides) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#1a73e8';
      ctx.lineWidth = 1;
      if (uiState.snapGuides.x !== null) {
        const p = this.worldToScreen(uiState.snapGuides.x, 0);
        ctx.beginPath();
        ctx.moveTo(p.sx, 56);
        ctx.lineTo(p.sx, H - 40);
        ctx.stroke();
      }
      if (uiState.snapGuides.y !== null) {
        const p = this.worldToScreen(0, uiState.snapGuides.y);
        ctx.beginPath();
        ctx.moveTo(250, p.sy);
        ctx.lineTo(W - 320, p.sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    const nodeMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n]));

    // 4. Render Traffic Connectors & Clean Animated Request Dots
    for (const edge of arch.edges) {
      const src = nodeMap[edge.from];
      const dst = nodeMap[edge.to];
      if (!src || !dst) continue;
      this._drawTrafficWire(ctx, edge, src, dst, uiState, nowSec);
    }

    // 5. Render In-Progress Port Wiring Line
    if (uiState.wiringDraft) {
      const { startWx, startWy, curSx, curSy } = uiState.wiringDraft;
      const pStart = this.worldToScreen(startWx, startWy);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#1a73e8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pStart.sx, pStart.sy);
      ctx.lineTo(curSx, curSy);
      ctx.stroke();
      ctx.fillStyle = '#1a73e8';
      ctx.beginPath();
      ctx.arc(curSx, curSy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 6. Subtle Drop / Swap Ripple Rings
    for (const sw of arch.shockwaves) {
      const p = this.worldToScreen(sw.x, sw.y);
      const prog = sw.age / sw.maxAge;
      const r = (20 + prog * 95) * this.zoom;
      ctx.save();
      ctx.strokeStyle = sw.color || '#1a73e8';
      ctx.globalAlpha = Math.max(0, (1 - prog) * 0.45);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(p.sx, p.sy, r, this.viewMode === 'iso' ? r * 0.56 : r, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 7. Render GCP Service Nodes (with IAM Blast-Radius perimeter context in Security lens)
    let blastCtx = null;
    if (this.overlayMode === 'security' && uiState.selectedNodeId) {
      const blast = computeIamBlastRadius(arch, uiState.selectedNodeId);
      if (blast && Array.isArray(blast.blastRadiusNodeIds)) {
        blastCtx = {
          blastSet: new Set(blast.blastRadiusNodeIds),
          riskLevel: blast.riskLevel || 'MEDIUM',
        };
      }
    }

    const orderedForDraw =
      this.viewMode === 'iso'
        ? [...arch.nodes].sort((a, b) => a.y + a.x * 0.35 - (b.y + b.x * 0.35))
        : arch.nodes;

    for (const node of orderedForDraw) {
      this._drawGcpNode(ctx, node, uiState, blastCtx);
    }

    // 8. Blank Canvas Onboarding Prompt
    if (arch.nodes.length === 0) {
      const center = this.worldToScreen(640, 345);
      ctx.fillStyle = '#3c4043';
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "Google Sans", "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Drag Google Cloud Services from the Left Library onto the Canvas', center.sx, center.sy - 8);
      ctx.font = '400 12.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = '#5f6368';
      ctx.fillText('Drop End Users → Global LB → Cloud Run / Compute Engine → Cloud SQL and connect ports ● to stream live traffic.', center.sx, center.sy + 16);
      ctx.textAlign = 'left';
    }

    ctx.restore();
  }

  _drawDotMatrix(ctx, W, H) {
    if (this.viewMode === 'iso') return;
    const step = Math.max(16, Math.round(24 * this.zoom));
    const ox = ((this.panX % step) + step) % step;
    const oy = ((this.panY % step) + step) % step;
    ctx.fillStyle = '#dadce0';
    for (let x = ox; x < W; x += step) {
      for (let y = oy; y < H; y += step) {
        ctx.fillRect(x, y, 1.4, 1.4);
      }
    }
  }

  _drawRegionContainer(ctx, box, uiState) {
    const regMeta = GCP_REGIONS[box.regionCode] || GCP_REGIONS['us-central1'];
    const isSelected = uiState.selectedRegionId === box.id;
    const strokeCol = box.failed ? '#d93025' : regMeta.borderColor;
    const fillCol = box.failed ? 'rgba(252, 232, 230, 0.78)' : (regMeta.fillColor || '#f0f6ff');

    const tl = this.worldToScreen(box.x, box.y);
    const tr = this.worldToScreen(box.x + box.width, box.y);
    const br = this.worldToScreen(box.x + box.width, box.y + box.height);
    const bl = this.worldToScreen(box.x, box.y + box.height);

    ctx.save();
    ctx.beginPath();
    if (this.viewMode === '2d') {
      ctx.roundRect(tl.sx, tl.sy, tr.sx - tl.sx, br.sy - tl.sy, 10);
    } else {
      ctx.moveTo(tl.sx, tl.sy);
      ctx.lineTo(tr.sx, tr.sy);
      ctx.lineTo(br.sx, br.sy);
      ctx.lineTo(bl.sx, bl.sy);
      ctx.closePath();
    }

    ctx.fillStyle = fillCol;
    ctx.globalAlpha = this.viewMode === 'iso' ? 0.75 : 0.72;
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = isSelected ? 2 : 1.4;
    ctx.stroke();
    ctx.restore();

    const headerX = tl.sx + 12;
    const headerY = tl.sy + 19;
    ctx.font = `600 ${Math.max(10, Math.round(11.5 * this.zoom))}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
    ctx.fillStyle = box.failed ? '#c5221f' : '#202124';
    const rawTitle = box.failed
      ? `⚠ ${box.title} — Region Outage`
      : `GCP Region: ${box.title}`;
    const maxTitleW = Math.max(40, tr.sx - tl.sx - (this.viewMode === '2d' ? 106 : 22));
    ctx.fillText(_fitTextToPx(ctx, rawTitle, maxTitleW), headerX, headerY);

    if (this.viewMode === '2d') {
      const btnW = box.failed ? 74 : 78;
      const btnH = 21;
      const bx = tr.sx - btnW - 10;
      const by = tl.sy + 7;

      ctx.fillStyle = box.failed ? '#e6f4ea' : '#ffffff';
      ctx.strokeStyle = box.failed ? '#1e8e3e' : '#dadce0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, btnW, btnH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = box.failed ? '#137333' : '#c5221f';
      ctx.fillText(box.failed ? '↺ Restore' : '⚡ Outage', bx + 10, by + 14);

      this.hitRegionFailBtns.push({ id: box.id, box, left: bx, top: by, right: bx + btnW, bottom: by + btnH });

      // Bottom-right Lucidchart resize grip
      ctx.strokeStyle = '#9aa0a6';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(br.sx - 12, br.sy - 4);
      ctx.lineTo(br.sx - 4, br.sy - 12);
      ctx.moveTo(br.sx - 7, br.sy - 4);
      ctx.lineTo(br.sx - 4, br.sy - 7);
      ctx.stroke();

      this.hitRegionResizers.push({
        id: box.id,
        box,
        left: br.sx - 16,
        top: br.sy - 16,
        right: br.sx + 4,
        bottom: br.sy + 4,
      });

      this.hitRegions.push({
        id: box.id,
        box,
        left: tl.sx,
        top: tl.sy,
        right: tr.sx,
        bottom: tl.sy + 30,
      });
    }
  }

  _drawTrafficWire(ctx, edge, src, dst, uiState, nowSec) {
    const p1World = getNodePortPosition(src, edge.fromPort, dst);
    const p2World = getNodePortPosition(dst, edge.toPort, src);

    const p1 = this.worldToScreen(p1World.x, p1World.y, this.viewMode === 'iso' ? 14 : 0);
    const p2 = this.worldToScreen(p2World.x, p2World.y, this.viewMode === 'iso' ? 14 : 0);

    const isSelected = uiState.selectedEdgeId === edge.id;
    const isSpliceTarget = uiState.dropTargetEdgeId === edge.id;
    const isChaosEdgeTarget = uiState.chaosDropTargetEdgeId === edge.id;
    const hasChaosWire = Boolean(edge.chaosSevered || (edge.chaosBadges && edge.chaosBadges.length > 0));
    const isDdos = edge.ddosFlowRps > 60;
    const isRetryHeavy = edge.flowRps > 10 && edge.retryFlowRps / edge.flowRps > 0.25;
    const dstSpecs = resolveNodeSkuSpecs(dst);
    const isOffline = (dst.regionFailed && !dstSpecs.isGlobalEffective) || Boolean(edge.chaosSevered);

    const secFlag = edge.securityFlag || 'ok';
    let wireCol = '#80868b';
    if (isChaosEdgeTarget || hasChaosWire) wireCol = '#d93025';
    else if (isSpliceTarget) wireCol = '#1e8e3e';
    else if (isSelected) wireCol = '#1a73e8';
    else if (isOffline) wireCol = '#bdc1c6';
    else if (this.overlayMode === 'security') {
      if (secFlag === 'unshielded-ingress' || secFlag === 'residency-violation') wireCol = '#d93025';
      else if (secFlag === 'exfiltration-risk') wireCol = '#f29900';
      else wireCol = '#1e8e3e';
    } else if (isDdos) wireCol = '#ea4335';
    else if (isRetryHeavy) wireCol = '#f29900';
    else if (edge.isCrossRegion) wireCol = '#f9ab00';
    else if (edge.flowRps > 3) wireCol = '#4285f4';

    // Build path samples: Orthogonal Lucidchart Right-Angle OR Curved Bezier
    const samples =
      this.viewMode === '2d' && this.connectorStyle === 'orthogonal'
        ? _buildOrthogonalSamples(p1.sx, p1.sy, p1World.side, p2.sx, p2.sy, p2World.side)
        : _buildCurvedSamples(p1.sx, p1.sy, p1World.side, p2.sx, p2.sy, p2World.side, this.zoom);

    ctx.save();
    if (isOffline) ctx.setLineDash([6, 4]);
    ctx.strokeStyle = wireCol;
    ctx.lineWidth =
      (isSpliceTarget || isChaosEdgeTarget ? 3.5 : isSelected || hasChaosWire ? 2.6 : 1.85) *
      Math.max(0.8, this.zoom);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(samples[0].x, samples[0].y);
    for (let i = 1; i < samples.length; i++) {
      ctx.lineTo(samples[i].x, samples[i].y);
    }
    ctx.stroke();
    ctx.restore();

    const mid = samples[Math.floor(samples.length / 2)];
    this.hitEdges.push({ id: edge.id, edge, samples, mid });

    // Clean arrowhead
    const preEnd = samples[samples.length - 2] || samples[0];
    const endPt = samples[samples.length - 1];
    const ang = Math.atan2(endPt.y - preEnd.y, endPt.x - preEnd.x);
    const ah = 6.2 * Math.max(0.8, this.zoom);
    ctx.fillStyle = wireCol;
    ctx.beginPath();
    ctx.moveTo(endPt.x, endPt.y);
    ctx.lineTo(endPt.x - ah * Math.cos(ang - 0.46), endPt.y - ah * Math.sin(ang - 0.46));
    ctx.lineTo(endPt.x - ah * Math.cos(ang + 0.46), endPt.y - ah * Math.sin(ang + 0.46));
    ctx.closePath();
    ctx.fill();

    // Clean Non-Neon Google-Colored Traffic Packets Streaming Along Wire
    if (edge.flowRps > 3 && !isOffline) {
      const speed = Math.min(1.35, 0.28 + (edge.flowRps / 4500) * 0.72);
      const count = Math.min(16, Math.max(3, Math.round(edge.flowRps / 280)));
      const ddosFrac = edge.ddosFlowRps / Math.max(1, edge.flowRps);
      const retryFrac = edge.retryFlowRps / Math.max(1, edge.flowRps);

      for (let i = 0; i < count; i++) {
        const seed = this.packetSeeds[i];
        const t = (seed.phase + nowSec * speed * seed.speedJitter) % 1;
        const pt = _interpPolyline(samples, t);

        let dotCol = '#1a73e8';
        if (i / count < ddosFrac) dotCol = '#d93025';
        else if (i / count < ddosFrac + retryFrac) dotCol = '#f29900';

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.8 * Math.max(0.75, this.zoom), 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = dotCol;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.7 * Math.max(0.75, this.zoom), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Wire Callout Pill (Chaos drop/badge, Splice target, selection, cross-region badge, or active overlay mode!)
    const tightSpanOffset = Math.hypot(p2.sx - p1.sx, p2.sy - p1.sy) < 58 * this.zoom ? -22 * this.zoom : 0;
    if (isChaosEdgeTarget) {
      this._drawPillTag(ctx, mid.x, mid.y + tightSpanOffset, '⚡ Release to inject fault on wire', '#d93025', '#fce8e6', '#c5221f');
    } else if (isSpliceTarget) {
      this._drawPillTag(ctx, mid.x, mid.y + tightSpanOffset, '+ Drop to insert inline', '#1e8e3e', '#e6f4ea', '#137333');
    } else if (hasChaosWire && edge.chaosBadges?.[0] && this.zoom >= 0.56) {
      this._drawPillTag(ctx, mid.x, mid.y + tightSpanOffset, edge.chaosBadges[0], '#d93025', '#fce8e6', '#c5221f');
    } else if (isSelected) {
      this._drawPillTag(ctx, mid.x, mid.y, `${Math.round(edge.flowRps)} RPS · Press Del to remove`, '#1a73e8', '#e8f0fe', '#1967d2');
    } else if (this.overlayMode === 'security' && this.zoom >= 0.62 && secFlag !== 'ok') {
      if (secFlag === 'unshielded-ingress') {
        this._drawPillTag(ctx, mid.x, mid.y, 'Unshielded Ingress', '#d93025', '#fce8e6', '#c5221f');
      } else if (secFlag === 'residency-violation') {
        this._drawPillTag(ctx, mid.x, mid.y, 'GDPR EU→US', '#d93025', '#fce8e6', '#c5221f');
      } else if (secFlag === 'exfiltration-risk') {
        this._drawPillTag(ctx, mid.x, mid.y, 'Exfil Risk', '#f29900', '#fef7e0', '#b06000');
      }
    } else if (this.overlayMode === 'data' && this.zoom >= 0.65 && (edge.mbPerSec || 0) > 0.05) {
      this._drawPillTag(ctx, mid.x, mid.y, formatBandwidthCompact(edge.mbPerSec), '#1a73e8', '#e8f0fe', '#1967d2');
    } else if (this.zoom >= 0.68 && edge.flowRps > 5) {
      if (this.overlayMode === 'latency') {
        const rtt = (edge.oneWayMs * 2).toFixed(1);
        this._drawPillTag(
          ctx,
          mid.x,
          mid.y,
          edge.isCrossRegion ? `+${Math.round(edge.oneWayMs * 2)} ms Cross-Reg` : `+${rtt} ms VPC`,
          edge.isCrossRegion ? '#f29900' : '#dadce0',
          edge.isCrossRegion ? '#fef7e0' : '#ffffff',
          edge.isCrossRegion ? '#b06000' : '#5f6368'
        );
      } else if (this.overlayMode === 'cost' && edge.egressUsdPerMonth >= 1) {
        this._drawPillTag(ctx, mid.x, mid.y, `$${Math.round(edge.egressUsdPerMonth)}/mo egress`, '#f29900', '#fef7e0', '#b06000');
      } else if (this.overlayMode === 'ai' && (dst.aiMetrics || src.aiMetrics)) {
        this._drawPillTag(ctx, mid.x, mid.y, `${Math.round(edge.flowRps)} req/s`, '#f29900', '#fef7e0', '#b06000');
      } else if (edge.isCrossRegion) {
        this._drawPillTag(ctx, mid.x, mid.y, `+${Math.round(edge.oneWayMs * 2)} ms · Cross-Region`, '#f9ab00', '#fef7e0', '#b06000');
      }
    }
  }

  _drawPillTag(ctx, cx, cy, text, borderCol, bgCol, textCol) {
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    const tw = ctx.measureText(text).width + 12;
    ctx.fillStyle = bgCol;
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cx - tw * 0.5, cy - 9, tw, 18, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = textCol || borderCol;
    ctx.fillText(text, cx - tw * 0.5 + 6, cy + 3.5);
  }

  _drawGcpNode(ctx, node, uiState, blastCtx = null) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = resolveNodeSkuSpecs(node);
    const isSelected = uiState.selectedNodeId === node.id;
    const isHovered = uiState.hoveredNodeId === node.id;
    const isSwapTarget = uiState.dropTargetNodeId === node.id;
    const isChaosNodeTarget = uiState.chaosDropTargetNodeId === node.id;
    const chaosBadge = node.chaosBadges && node.chaosBadges.length > 0 ? node.chaosBadges[0] : null;
    const isChaosMitigated = Boolean(chaosBadge && chaosBadge.includes('✓'));
    const isChaosOffline = Boolean(chaosBadge && chaosBadge.includes('OFFLINE'));

    if (this.viewMode === 'iso') {
      this._drawGcpNodeIso(ctx, node, svc, specs, isSelected, isHovered);
      return;
    }

    const center = this.worldToScreen(node.x, node.y);
    const w = NODE_CARD_W * this.zoom;
    const h = NODE_CARD_H * this.zoom;
    const left = center.sx - w * 0.5;
    const top = center.sy - h * 0.5;

    const isSource = svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS';
    const healthColor =
      (node.regionFailed && !specs.isGlobalEffective) || isChaosOffline
        ? '#9aa0a6'
        : node.utilization > 1.02 || (chaosBadge && !isChaosMitigated)
          ? '#d93025'
          : node.utilization > 0.78 || node.coldStartActiveMs > 30
            ? '#f29900'
            : '#1e8e3e';

    // IAM Blast-Radius Reachable Target Dashed Perimeter Ring in Security Lens
    if (this.overlayMode === 'security' && blastCtx?.blastSet?.has(node.id) && !isSelected) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle =
        blastCtx.riskLevel === 'CRITICAL' || blastCtx.riskLevel === 'HIGH' ? '#d93025' : '#f29900';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(
        left - 4.5 * this.zoom,
        top - 4.5 * this.zoom,
        w + 9 * this.zoom,
        h + 9 * this.zoom,
        10 * this.zoom
      );
      ctx.stroke();
      ctx.restore();
    }

    // Clean Lucidchart Card Elevation Shadow (no neon!)
    ctx.save();
    ctx.shadowColor = isSelected
      ? 'rgba(26, 115, 232, 0.22)'
      : 'rgba(60, 64, 67, 0.12)';
    ctx.shadowBlur = isSelected ? 12 : 6;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle =
      (node.regionFailed && !specs.isGlobalEffective) || isChaosOffline ? '#f8f9fa' : '#ffffff';
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 8 * this.zoom);
    ctx.fill();
    ctx.restore();

    // Crisp Lucidchart Card Border
    const secStatus = node.securityStatus || 'shielded';
    let borderCol = '#dadce0';
    let borderW = 1.15;
    if (isChaosNodeTarget) {
      borderCol = '#d93025';
      borderW = 2.2;
    } else if (isSwapTarget) {
      borderCol = '#1e8e3e';
      borderW = 2;
    } else if (isSelected) {
      borderCol = '#1a73e8';
      borderW = 2;
    } else if (chaosBadge) {
      borderCol = isChaosMitigated ? '#1e8e3e' : '#d93025';
      borderW = 1.75;
    } else if (this.overlayMode === 'security' && !isSource) {
      if (secStatus === 'exposed' || secStatus === 'violation') {
        borderCol = '#d93025';
        borderW = 1.75;
      } else if (secStatus === 'unencrypted') {
        borderCol = '#f29900';
        borderW = 1.6;
      } else {
        borderCol = '#1e8e3e';
        borderW = 1.35;
      }
    } else if (node.utilization > 1.02) {
      borderCol = '#ea4335';
    } else if (isHovered) {
      borderCol = '#8ab4f8';
    }

    ctx.strokeStyle = borderCol;
    ctx.lineWidth = borderW;
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, 8 * this.zoom);
    ctx.stroke();

    // Left Solid Google-Colored Accent Bar
    ctx.fillStyle = svc.color;
    ctx.beginPath();
    ctx.roundRect(left + 0.5, top + 6 * this.zoom, 3.5 * this.zoom, h - 12 * this.zoom, 2);
    ctx.fill();

    // Official Lucidchart Solid Google Cloud Hexagon Icon Badge
    const iconCx = left + 24 * this.zoom;
    const iconCy = top + 26 * this.zoom;
    this._drawSolidGcpHexIcon(ctx, svc.glyph, iconCx, iconCy, 14.5 * this.zoom, svc.color);

    // Component Name & Active Machine Type / SKU Subtitle
    const textX = left + 44 * this.zoom;
    const maxCardTextW = Math.max(30, w - 52 * this.zoom);
    ctx.fillStyle =
      (node.regionFailed && !specs.isGlobalEffective) || isChaosOffline ? '#80868b' : '#202124';
    ctx.font = `600 ${Math.max(9, Math.round(11.5 * this.zoom))}px -apple-system, BlinkMacSystemFont, "Google Sans", "Inter", sans-serif`;
    ctx.fillText(_fitTextToPx(ctx, node.label, maxCardTextW), textX, top + 21 * this.zoom);

    ctx.fillStyle = '#5f6368';
    ctx.font = `500 ${Math.max(8, Math.round(9.6 * this.zoom))}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
    let subTag = isSource
      ? `${svc.shortName} · ${specs.shortSpec}`
      : `${specs.shortSpec} · ${node.region === 'global' ? 'Global' : node.region}`;
    if (this.overlayMode === 'ai' && node.aiMetrics) {
      const ai = node.aiMetrics;
      const bestMode = (ai.deploymentComparison?.recommendedBillingMode || 'PAY_PER_TOKEN').replace(/_/g, ' ');
      subTag = `TTFT ${Math.round(ai.ttftMs)}ms · Best: ${bestMode}`;
    }
    ctx.fillText(_fitTextToPx(ctx, subTag, maxCardTextW), textX, top + 35 * this.zoom);

    // Slim Clean Utilization Bar
    const barX = left + 11 * this.zoom;
    const barY = top + 48 * this.zoom;
    const barW = w - 22 * this.zoom;
    const barH = 4 * this.zoom;
    ctx.fillStyle = '#f1f3f4';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 2);
    ctx.fill();

    const fillFrac = isSource
      ? Math.min(1, (node.cleanInflowRps + node.ddosInflowRps) / 6000)
      : Math.min(1, node.utilization);
    ctx.fillStyle = isSource ? svc.color : healthColor;
    ctx.beginPath();
    ctx.roundRect(barX, barY, Math.max(3 * this.zoom, barW * fillFrac), barH, 2);
    ctx.fill();

    // Bottom Live Metric Row (Responds to 6 Overlay Modes: RPS | Latency | Data | Security | AI | $/mo)
    ctx.font = `600 ${Math.max(8, Math.round(9.8 * this.zoom))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    let statLeft = '';
    let statRight = '';
    let rightCol = this.overlayMode === 'cost' ? '#1a73e8' : healthColor;

    const dm = node.dataMetrics;
    const ai = node.aiMetrics;

    if (node.regionFailed && !specs.isGlobalEffective) {
      statLeft = 'Region Outage';
      statRight = 'OFFLINE';
    } else if (isChaosOffline) {
      statLeft = 'Chaos Crash';
      statRight = 'OFFLINE';
      rightCol = '#d93025';
    } else if (this.overlayMode === 'data' && dm) {
      if (node.serviceId === 'bigquery') {
        statLeft = `${formatStorageTbCompact(dm.tbPerMonth)} · $${Math.round(dm.storageMonthlyUsd)}/mo`;
        statRight = `Slots ${Math.round(dm.bqSlotUtilizationPct)}%`;
        rightCol = dm.bqSlotSaturated ? '#d93025' : dm.bqSlotUtilizationPct > 75 ? '#f29900' : '#1e8e3e';
      } else if (dm.isStorageSink) {
        statLeft = formatStorageTbCompact(dm.tbPerMonth);
        statRight = `$${Math.round(dm.storageMonthlyUsd).toLocaleString()}/mo`;
        rightCol = '#1a73e8';
      } else if (dm.isStreamingStage) {
        statLeft = `Drain ${formatBandwidthCompact(dm.drainCapacityMbPerSec)}`;
        statRight = `Lag ${dm.consumerLagSec.toFixed(1)}s`;
        rightCol = dm.consumerLagSec > 15 ? '#d93025' : dm.isLagging ? '#f29900' : '#1e8e3e';
      } else {
        statLeft = formatBandwidthCompact(dm.ingestMbPerSec || dm.egressMbPerSec || 0);
        statRight = `${dm.payloadKb} KB`;
        rightCol = '#1a73e8';
      }
    } else if (this.overlayMode === 'security') {
      if (svc.behavior === 'SOURCE_DDOS') {
        statLeft = 'Attack Origin';
        statRight = 'Botnet';
        rightCol = '#d93025';
      } else if (isSource) {
        statLeft = 'External Traffic';
        statRight = 'Public';
        rightCol = '#5f6368';
      } else {
        if (node.config?.cmekEnabled && node.config?.vpcScPerimeter) statLeft = 'CMEK + VPC-SC';
        else if (node.config?.cmekEnabled) statLeft = 'CMEK Key';
        else if (node.config?.vpcScPerimeter) statLeft = 'VPC-SC Perim';
        else statLeft = node.region === 'global' ? 'Global Edge' : node.region;

        if (secStatus === 'exposed') {
          statRight = 'Exposed!';
          rightCol = '#d93025';
        } else if (secStatus === 'violation') {
          statRight = 'Violation';
          rightCol = '#d93025';
        } else if (secStatus === 'unencrypted') {
          statRight = 'No CMEK';
          rightCol = '#f29900';
        } else {
          statRight = 'Shielded ✓';
          rightCol = '#1e8e3e';
        }
      }
    } else if (this.overlayMode === 'ai') {
      if (ai) {
        const bestShort = (ai.deploymentComparison?.recommendedBillingMode || 'PAY_PER_TOKEN')
          .replace('PAY_PER_TOKEN', 'Pay-Token')
          .replace('PROVISIONED_GSU', 'Prov GSU')
          .replace('SELF_HOSTED_TPU', 'Self TPU');
        statLeft = formatTokensCompact(ai.totalTokensPerSec);
        statRight = `Best: ${bestShort}`;
        rightCol = '#1a73e8';
      } else if (node.serviceId === 'memorystore-redis') {
        statLeft = `Sem-Cache ${Math.round(node.hitRate * 100)}%`;
        statRight = `${_fmtRpsShort(node.cleanInflowRps)} RPS`;
        rightCol = '#1e8e3e';
      } else if (node.serviceId === 'alloydb' || node.serviceId === 'firestore' || node.serviceId === 'bigtable') {
        statLeft = 'Vector Index';
        statRight = `${_fmtRpsShort(node.cleanInflowRps)} RPS`;
        rightCol = '#1a73e8';
      } else {
        statLeft = `${_fmtRpsShort(node.cleanInflowRps)} RPS`;
        statRight = `${Math.round(node.localLatencyMs)} ms`;
      }
    } else if (this.overlayMode === 'cost' && !isSource) {
      statLeft = `${_fmtRpsShort(node.cleanInflowRps)} RPS · ×${Math.max(node.minUnits, Math.round(node.currentUnits))}`;
      statRight = `$${(node.monthlyCostUsd || 0).toLocaleString()}/mo`;
    } else if (this.overlayMode === 'latency' && !isSource) {
      statLeft = node.coldStartActiveMs > 25
        ? `Cold +${Math.round(node.coldStartActiveMs)}ms`
        : `Base ${specs.baseLatencyMs}ms`;
      statRight = `P99 ${Math.round(node.localLatencyMs)}ms`;
    } else if (svc.behavior === 'SOURCE_CLEAN') {
      statLeft = `${Math.round(node.cleanInflowRps).toLocaleString()} RPS`;
      statRight = 'LIVE';
    } else if (svc.behavior === 'SOURCE_DDOS') {
      statLeft = `${Math.round(node.ddosInflowRps).toLocaleString()} RPS`;
      statRight = 'DDOS';
    } else if (svc.behavior === 'WAF_SHIELD') {
      statLeft =
        node.blockedRps > 10
          ? `Blocked ${_fmtRpsShort(node.blockedRps)}`
          : `${_fmtRpsShort(node.cleanInflowRps)} RPS`;
      statRight = `${Math.round(node.localLatencyMs)} ms`;
    } else if (svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE') {
      statLeft = `Hit ${Math.round(node.hitRate * 100)}% · ${_fmtRpsShort(node.cleanInflowRps)} RPS`;
      statRight = `${node.localLatencyMs.toFixed(1)} ms`;
    } else if (node.coldStartActiveMs > 25) {
      statLeft = `Cold +${Math.round(node.coldStartActiveMs)} ms`;
      statRight = `${node.currentUnits.toFixed(1)}→${node.desiredUnits}`;
    } else if (svc.behavior === 'AI_ACCELERATOR') {
      statLeft = `KV ${node.kvCachePct}% · ${_fmtRpsShort(node.cleanInflowRps)} RPS`;
      statRight = `${Math.round(node.localLatencyMs)} ms`;
    } else {
      const scalingTxt =
        Math.abs(node.desiredUnits - node.currentUnits) > 0.35
          ? `${node.currentUnits.toFixed(1)}→${node.desiredUnits}`
          : `×${Math.round(node.currentUnits)}`;
      statLeft = `${_fmtRpsShort(node.cleanInflowRps)} RPS · ${scalingTxt}`;
      statRight = `${Math.round(node.localLatencyMs)} ms`;
    }

    const rw = ctx.measureText(statRight).width;
    const maxLeftStatW = Math.max(24, barW - rw - 8 * this.zoom);
    ctx.fillStyle = '#3c4043';
    ctx.fillText(_fitTextToPx(ctx, statLeft, maxLeftStatW), barX, top + 70 * this.zoom);
    ctx.fillStyle = rightCol;
    ctx.fillText(statRight, left + w - 11 * this.zoom - rw, top + 70 * this.zoom);

    // Clean Policy Pills on Top-Right Corner
    const pols = Array.from(node.policies);
    if (pols.length > 0 && this.zoom >= 0.65) {
      pols.forEach((pid, idx) => {
        const meta = RESILIENCE_POLICIES[pid];
        if (!meta) return;
        const px = left + w - (15 + idx * 19) * this.zoom;
        const py = top;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = meta.color;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(px, py, 7.5 * this.zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = meta.color;
        ctx.font = `700 ${Math.round(7.5 * this.zoom)}px -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(meta.icon, px, py + 2.6 * this.zoom);
        ctx.textAlign = 'left';
      });
    }

    if (isChaosNodeTarget) {
      this._drawPillTag(
        ctx,
        center.sx,
        top - 12,
        '⚡ Release to inject fault here',
        '#d93025',
        '#fce8e6',
        '#c5221f'
      );
    } else if (isSwapTarget) {
      this._drawPillTag(
        ctx,
        center.sx,
        top - 12,
        '⇄ Release to replace service',
        '#1e8e3e',
        '#e6f4ea',
        '#137333'
      );
    } else if (chaosBadge && this.zoom >= 0.56) {
      this._drawPillTag(
        ctx,
        center.sx,
        top - 11 * this.zoom,
        chaosBadge,
        isChaosMitigated ? '#1e8e3e' : '#d93025',
        isChaosMitigated ? '#e6f4ea' : '#fce8e6',
        isChaosMitigated ? '#137333' : '#c5221f'
      );
    }

    this.hitNodes.push({
      id: node.id,
      node,
      left,
      top,
      right: left + w,
      bottom: top + h,
    });

    // 4-Side Lucidchart Connection Ports (shown cleanly on hover/selection/wiring)
    const showPorts = Boolean(isSelected || isHovered || uiState.wiringDraft);
    const sides = ['top', 'right', 'bottom', 'left'];
    for (const side of sides) {
      const pw = getNodePortPosition(node, side);
      const ps = this.worldToScreen(pw.x, pw.y);
      const pr = (isSelected || isHovered ? 4.6 : 3.6) * Math.max(0.8, this.zoom);

      if (showPorts) {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#1a73e8';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(ps.sx, ps.sy, pr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      this.hitPorts.push({
        nodeId: node.id,
        node,
        side,
        sx: ps.sx,
        sy: ps.sy,
        wx: pw.x,
        wy: pw.y,
        r: Math.max(11, pr * 2.2),
      });
    }
  }

  /**
   * 2.5D Isometric Cloudcraft-style architectural block in clean Google Cloud Light styling.
   */
  _drawGcpNodeIso(ctx, node, svc, specs, isSelected, isHovered) {
    const base = this.worldToScreen(node.x, node.y, 0);
    const topPt = this.worldToScreen(node.x, node.y, 26);
    const rx = 38 * this.zoom;
    const ry = 21 * this.zoom;

    // Ground ring
    if (isSelected || isHovered) {
      ctx.strokeStyle = '#1a73e8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(base.sx, base.sy, rx * 1.18, ry * 1.18, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 3D Architectural Pedestal Body
    ctx.fillStyle = _shadeHex(svc.color, -14);
    ctx.beginPath();
    ctx.moveTo(topPt.sx - rx, topPt.sy);
    ctx.lineTo(base.sx - rx, base.sy);
    ctx.ellipse(base.sx, base.sy, rx, ry, 0, Math.PI, 0, true);
    ctx.lineTo(topPt.sx + rx, topPt.sy);
    ctx.closePath();
    ctx.fill();

    // Top White / Tinted Platform Cap
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = svc.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(topPt.sx, topPt.sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    this._drawSolidGcpHexIcon(ctx, svc.glyph, topPt.sx, topPt.sy, 12.5 * this.zoom, svc.color);

    // Clean White Floating Callout Label above 2.5D Block
    let tagTxt = `${node.label} (${specs.shortSpec}) · ${Math.round(node.localLatencyMs)}ms`;
    if (this.overlayMode === 'cost' && node.monthlyCostUsd) {
      tagTxt = `${node.label} · $${node.monthlyCostUsd}/mo`;
    } else if (this.overlayMode === 'data' && node.dataMetrics?.isStorageSink) {
      tagTxt = `${node.label} · ${formatStorageTbCompact(node.dataMetrics.tbPerMonth)}`;
    } else if (this.overlayMode === 'security') {
      const st = node.securityStatus === 'exposed' ? 'Exposed!' : node.securityStatus === 'violation' ? 'Violation' : node.securityStatus === 'unencrypted' ? 'No CMEK' : 'Shielded ✓';
      tagTxt = `${node.label} · ${st}`;
    } else if (this.overlayMode === 'ai' && node.aiMetrics) {
      tagTxt = `${node.label} · ${formatTokensCompact(node.aiMetrics.totalTokensPerSec)}`;
    }
    this._drawPillTag(
      ctx,
      topPt.sx,
      topPt.sy - 27 * this.zoom,
      tagTxt,
      isSelected ? '#1a73e8' : '#dadce0',
      '#ffffff',
      '#202124'
    );

    this.hitNodes.push({
      id: node.id,
      node,
      left: topPt.sx - rx,
      top: topPt.sy - 36 * this.zoom,
      right: topPt.sx + rx,
      bottom: base.sy + ry,
    });
  }

  _drawSolidGcpHexIcon(ctx, glyph, cx, cy, r, color) {
    ctx.save();
    // Full solid hexagon
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 6; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fill();

    // Top-left subtle Google Cloud facet highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(cx, cy);
    ctx.lineTo(pts[5].x, pts[5].y);
    ctx.closePath();
    ctx.fill();

    // Right facet shade
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.fill();

    // Crisp white inner glyph
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, r * 0.115);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const s = r * 0.44;

    if (glyph === 'users') {
      ctx.beginPath();
      ctx.arc(cx, cy - s * 0.35, s * 0.36, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + s * 0.72, s * 0.65, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    } else if (glyph === 'db') {
      ctx.beginPath();
      ctx.ellipse(cx, cy - s * 0.45, s * 0.68, s * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.68, cy - s * 0.45);
      ctx.lineTo(cx - s * 0.68, cy + s * 0.48);
      ctx.ellipse(cx, cy + s * 0.48, s * 0.68, s * 0.28, 0, Math.PI, 0, true);
      ctx.lineTo(cx + s * 0.68, cy - s * 0.45);
      ctx.stroke();
    } else if (glyph === 'shield') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - s * 0.85);
      ctx.lineTo(cx + s * 0.72, cy - s * 0.5);
      ctx.lineTo(cx + s * 0.55, cy + s * 0.42);
      ctx.lineTo(cx, cy + s * 0.88);
      ctx.lineTo(cx - s * 0.55, cy + s * 0.42);
      ctx.lineTo(cx - s * 0.72, cy - s * 0.5);
      ctx.closePath();
      ctx.stroke();
    } else if (glyph === 'run') {
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.38, cy - s * 0.62);
      ctx.lineTo(cx + s * 0.68, cy);
      ctx.lineTo(cx - s * 0.38, cy + s * 0.62);
      ctx.closePath();
      ctx.fill();
    } else if (glyph === 'vm') {
      ctx.strokeRect(cx - s * 0.62, cy - s * 0.62, s * 1.24, s * 1.24);
      ctx.fillRect(cx - s * 0.26, cy - s * 0.26, s * 0.52, s * 0.52);
    } else if (glyph === 'k8s') {
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.65, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.24, 0, Math.PI * 2);
      ctx.fill();
    } else if (glyph === 'lb' || glyph === 'spanner' || glyph === 'queue') {
      ctx.beginPath();
      ctx.arc(cx - s * 0.52, cy, s * 0.24, 0, Math.PI * 2);
      ctx.arc(cx + s * 0.5, cy - s * 0.48, s * 0.22, 0, Math.PI * 2);
      ctx.arc(cx + s * 0.5, cy + s * 0.48, s * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.3, cy);
      ctx.lineTo(cx + s * 0.35, cy - s * 0.42);
      ctx.moveTo(cx - s * 0.3, cy);
      ctx.lineTo(cx + s * 0.35, cy + s * 0.42);
      ctx.stroke();
    } else if (glyph === 'ai') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - s * 0.85);
      ctx.lineTo(cx + s * 0.28, cy - s * 0.28);
      ctx.lineTo(cx + s * 0.85, cy);
      ctx.lineTo(cx + s * 0.28, cy + s * 0.28);
      ctx.lineTo(cx, cy + s * 0.85);
      ctx.lineTo(cx - s * 0.28, cy + s * 0.28);
      ctx.lineTo(cx - s * 0.85, cy);
      ctx.lineTo(cx - s * 0.28, cy - s * 0.28);
      ctx.closePath();
      ctx.fill();
    } else if (glyph === 'skull') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - s * 0.78);
      ctx.lineTo(cx + s * 0.78, cy + s * 0.65);
      ctx.lineTo(cx - s * 0.78, cy + s * 0.65);
      ctx.closePath();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.56, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.56, cy);
      ctx.lineTo(cx + s * 0.56, cy);
      ctx.stroke();
    }

    ctx.restore();
  }

  hitTestPort(sx, sy) {
    if (this.viewMode !== '2d') return null;
    for (const p of this.hitPorts) {
      if (Math.hypot(sx - p.sx, sy - p.sy) <= p.r) return p;
    }
    return null;
  }

  hitTestNode(sx, sy) {
    for (let i = this.hitNodes.length - 1; i >= 0; i--) {
      const h = this.hitNodes[i];
      if (sx >= h.left && sx <= h.right && sy >= h.top && sy <= h.bottom) {
        return h.node;
      }
    }
    return null;
  }

  hitTestEdge(sx, sy, thresholdPx = 14) {
    let best = null;
    let bestD = thresholdPx;
    for (const item of this.hitEdges) {
      const pts = item.samples;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = _segDist(sx, sy, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
        if (d < bestD) {
          bestD = d;
          best = item.edge;
        }
      }
    }
    return best;
  }

  hitTestRegionFailBtn(sx, sy) {
    for (const b of this.hitRegionFailBtns) {
      if (sx >= b.left && sx <= b.right && sy >= b.top && sy <= b.bottom) return b;
    }
    return null;
  }

  hitTestRegionResizer(sx, sy) {
    for (const r of this.hitRegionResizers) {
      if (sx >= r.left && sx <= r.right && sy >= r.top && sy <= r.bottom) return r;
    }
    return null;
  }

  hitTestRegionHeader(sx, sy) {
    for (let i = this.hitRegions.length - 1; i >= 0; i--) {
      const r = this.hitRegions[i];
      if (sx >= r.left && sx <= r.right && sy >= r.top && sy <= r.bottom) return r;
    }
    return null;
  }
}

function _portNormal(side) {
  if (side === 'left') return { x: -1, y: 0 };
  if (side === 'top') return { x: 0, y: -1 };
  if (side === 'bottom') return { x: 0, y: 1 };
  return { x: 1, y: 0 };
}

function _buildOrthogonalSamples(x1, y1, side1, x2, y2, side2) {
  const pts = [{ x: x1, y: y1 }];
  if ((side1 === 'right' || side1 === 'left') && (side2 === 'left' || side2 === 'right')) {
    const midX = (x1 + x2) * 0.5;
    pts.push({ x: midX, y: y1 }, { x: midX, y: y2 });
  } else if ((side1 === 'top' || side1 === 'bottom') && (side2 === 'top' || side2 === 'bottom')) {
    const midY = (y1 + y2) * 0.5;
    pts.push({ x: x1, y: midY }, { x: x2, y: midY });
  } else if (side1 === 'right' || side1 === 'left') {
    pts.push({ x: x2, y: y1 });
  } else {
    pts.push({ x: x1, y: y2 });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}

function _buildCurvedSamples(x1, y1, side1, x2, y2, side2, zoom) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const bend = Math.min(85 * zoom, dist * 0.38);
  const n1 = _portNormal(side1);
  const n2 = _portNormal(side2);
  const c1x = x1 + n1.x * bend;
  const c1y = y1 + n1.y * bend;
  const c2x = x2 + n2.x * bend;
  const c2y = y2 + n2.y * bend;

  const samples = [];
  const N = 16;
  for (let i = 0; i <= N; i++) {
    samples.push(_evalBezier(x1, y1, c1x, c1y, c2x, c2y, x2, y2, i / N));
  }
  return samples;
}

function _interpPolyline(pts, t) {
  if (pts.length < 2) return pts[0] || { x: 0, y: 0 };
  let totalLen = 0;
  const segLens = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segLens.push(l);
    totalLen += l;
  }
  if (totalLen < 1e-3) return pts[0];
  let target = t * totalLen;
  for (let i = 0; i < segLens.length; i++) {
    if (target <= segLens[i] || i === segLens.length - 1) {
      const f = segLens[i] > 1e-3 ? target / segLens[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * f,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * f,
      };
    }
    target -= segLens[i];
  }
  return pts[pts.length - 1];
}

function _evalBezier(x0, y0, x1, y1, x2, y2, x3, y3, t) {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * x0 + 3 * uu * t * x1 + 3 * u * tt * x2 + ttt * x3,
    y: uuu * y0 + 3 * uu * t * y1 + 3 * u * tt * y2 + ttt * y3,
  };
}

function _segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-4) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function _shadeHex(hex, delta) {
  const h = String(hex || '#4285f4').replace('#', '');
  if (h.length !== 6) return hex;
  const r = Math.max(0, Math.min(255, parseInt(h.slice(0, 2), 16) + delta));
  const g = Math.max(0, Math.min(255, parseInt(h.slice(2, 4), 16) + delta));
  const b = Math.max(0, Math.min(255, parseInt(h.slice(4, 6), 16) + delta));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function _fitTextToPx(ctx, text, maxPx) {
  const s = String(text || '');
  if (!s || ctx.measureText(s).width <= maxPx) return s;
  let hi = s.length;
  while (hi > 1 && ctx.measureText(`${s.slice(0, hi)}…`).width > maxPx) {
    hi--;
  }
  return `${s.slice(0, hi)}…`;
}

function _fmtRpsShort(rps) {
  const n = Math.round(rps || 0);
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}
