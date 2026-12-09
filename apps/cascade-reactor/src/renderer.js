/**
 * Cascade Reactor — 2.5D Isometric Hydrodynamic Pressure-Vessel & Hysteresis Phase-Scope Renderer
 */

import { RESILIENCE_VALVES } from './constants.js';

export class CascadeIsometricRenderer {
  constructor(canvas, hysteresisCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hCanvas = hysteresisCanvas;
    this.hCtx = hysteresisCanvas ? hysteresisCanvas.getContext('2d') : null;

    this.width = 1280;
    this.height = 800;
    this.dpr = 1;
    this.panX = 0;
    this.panY = 0;
    this.zoom = 1.0;

    // Deterministic pipe droplet phases
    this.particles = [];
    for (let i = 0; i < 44; i++) {
      this.particles.push({
        offset: i / 44,
        jitter: ((i * 73) % 19) / 19 - 0.5,
      });
    }

    this.screenVessels = [];
  }

  resize() {
    if (typeof window === 'undefined') return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(320, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);

    if (this.hCanvas) {
      const hr = this.hCanvas.getBoundingClientRect();
      if (hr.width > 10 && hr.height > 10) {
        this.hCanvas.width = Math.floor(hr.width * this.dpr);
        this.hCanvas.height = Math.floor(hr.height * this.dpr);
      }
    }
  }

  /**
   * Projects logical reactor coordinates (tier, lane, zHeight) into 2.5D isometric screen space.
   */
  projectIso(tier, lane, zPx, maxTier) {
    const normTier = tier - maxTier * 0.5;
    const spacingX = 165 * this.zoom;
    const spacingY = 148 * this.zoom;

    // 2.5D oblique isometric basis so upstream->downstream flows cleanly left-top to right-bottom
    const wx = normTier * spacingX - lane * spacingY * 0.58;
    const wy = normTier * spacingX * 0.24 + lane * spacingY * 0.68;

    const cx = this.width * 0.485 + this.panX;
    const cy = this.height * 0.52 + this.panY;

    return {
      sx: cx + wx,
      sy: cy + wy - zPx * this.zoom,
      sortKey: wy + normTier * 12,
    };
  }

  render(sim, manifold, uiState, nowSec) {
    const ctx = this.ctx;
    if (!ctx) return;
    const W = this.width;
    const H = this.height;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Brushed Obsidian Reactor Deck Backdrop (Zero grid lines!)
    const bg = ctx.createRadialGradient(W * 0.48, H * 0.48, 50, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    bg.addColorStop(0, sim.telemetry.trappedInMetastable ? '#1a0e16' : '#0f1829');
    bg.addColorStop(0.58, '#080d17');
    bg.addColorStop(1, '#05080f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const maxTier = Math.max(1, ...sim.nodes.map((n) => n.tier));
    const nodeAnchors = {};
    for (const n of sim.nodes) {
      nodeAnchors[n.id] = this.projectIso(n.tier, n.lane, 0, maxTier);
    }

    // 2. Render 3D Pressurized Isometric Fluid Conduits & Particle Streams
    for (const edge of sim.edges) {
      const src = sim.nodeMap[edge.from];
      const dst = sim.nodeMap[edge.to];
      const p1 = nodeAnchors[edge.from];
      const p2 = nodeAnchors[edge.to];
      if (!src || !dst || !p1 || !p2) continue;

      this._drawPressurizedPipe(ctx, p1, p2, edge, dst, nowSec);
    }

    // 3. Render Water-Hammer & Fault Shockwave Rings on the Isometric Floor
    for (const sw of sim.shockwaves) {
      const anchor = nodeAnchors[sw.nodeId];
      if (!anchor) continue;
      const prog = sw.age / sw.maxAge;
      const rx = (28 + prog * 180) * this.zoom;
      const ry = rx * 0.52;
      ctx.save();
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = Math.max(0, (1 - prog) * 0.85);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(anchor.sx, anchor.sy + 14 * this.zoom, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Depth-sort and render 2.5D Isometric Glass-and-Titanium Pressure Vessels
    this.screenVessels = [];
    const sortedNodes = [...sim.nodes].sort(
      (a, b) => nodeAnchors[a.id].sortKey - nodeAnchors[b.id].sortKey
    );

    for (const node of sortedNodes) {
      const anchor = nodeAnchors[node.id];
      const bounds = this._drawPressureVessel(ctx, node, anchor, uiState, nowSec);
      this.screenVessels.push({ id: node.id, node, ...bounds });
    }

    ctx.restore();

    // 5. Render Cusp-Catastrophe Hysteresis Phase-Space Scope
    if (this.hCtx && manifold) {
      this._renderHysteresisScope(sim, manifold);
    }
  }

  _drawPressurizedPipe(ctx, p1, p2, edge, dstNode, nowSec) {
    const zPipe = 22 * this.zoom;
    const x1 = p1.sx;
    const y1 = p1.sy - zPipe;
    const x2 = p2.sx;
    const y2 = p2.sy - zPipe;
    const midX = (x1 + x2) * 0.5;
    const ctrlY = Math.min(y1, y2) - 10 * this.zoom;

    const retryRatio = edge.flowRps > 1 ? edge.retryFlowRps / edge.flowRps : 0;
    const isBlocked = dstNode.breakerOpenFraction > 0.4;

    // Floor drop shadow of conduit
    ctx.strokeStyle = 'rgba(2, 5, 11, 0.55)';
    ctx.lineWidth = 13 * this.zoom;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(p1.sx, p1.sy + 8 * this.zoom);
    ctx.quadraticCurveTo(midX, (p1.sy + p2.sy) * 0.5, p2.sx, p2.sy + 8 * this.zoom);
    ctx.stroke();

    // Outer titanium pipe casing
    ctx.strokeStyle = isBlocked
      ? 'rgba(251, 146, 60, 0.45)'
      : retryRatio > 0.28
        ? 'rgba(244, 63, 94, 0.5)'
        : 'rgba(56, 189, 248, 0.34)';
    ctx.lineWidth = 11 * this.zoom;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(midX, ctrlY, x2, y2);
    ctx.stroke();

    // Inner dark glass channel
    ctx.strokeStyle = '#070d19';
    ctx.lineWidth = 7.2 * this.zoom;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(midX, ctrlY, x2, y2);
    ctx.stroke();

    if (edge.flowRps < 2) return;

    // Animated fluid droplets inside the conduit
    const speed = Math.min(1.6, 0.28 + (edge.flowRps / 3800) * 0.85);
    const count = Math.min(this.particles.length, Math.max(8, Math.round(edge.flowRps / 140)));

    for (let i = 0; i < count; i++) {
      const pt = this.particles[i];
      const t = ((pt.offset + nowSec * speed) % 1 + 1) % 1;
      const omt = 1 - t;
      const px = omt * omt * x1 + 2 * omt * t * midX + t * t * x2;
      const py =
        omt * omt * y1 + 2 * omt * t * ctrlY + t * t * y2 + pt.jitter * 2.2 * this.zoom;

      const isRetryDrop = i % 10 < Math.round(retryRatio * 10);
      ctx.fillStyle = isRetryDrop ? '#fb7185' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(px, py, (isRetryDrop ? 2.6 : 2.1) * this.zoom, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawPressureVessel(ctx, node, anchor, uiState, nowSec) {
    const z = this.zoom;
    const rx = 44 * z;
    const ry = 21 * z;
    const cylH = 88 * z;
    const baseX = anchor.sx;
    const baseY = anchor.sy + 12 * z;
    const topY = baseY - cylH;

    const isSelected = uiState.selectedNodeId === node.id;
    const isHovered = uiState.hoveredNodeId === node.id;

    const qRatio = Math.max(0.06, Math.min(1.0, node.queueDepth / Math.max(1, node.maxQueueDepth)));
    const liquidColor =
      node.utilization > 1.02 || qRatio > 0.76
        ? '#f43f5e'
        : node.utilization > 0.78 || qRatio > 0.45
          ? '#f59e0b'
          : '#10b981';

    // 1. Ambient Thermal Floor Plinth Glow
    const plinth = ctx.createRadialGradient(baseX, baseY + 4 * z, 4, baseX, baseY + 4 * z, rx * 1.55);
    plinth.addColorStop(
      0,
      node.utilization > 1.0
        ? 'rgba(244, 63, 94, 0.34)'
        : isSelected
          ? 'rgba(56, 189, 248, 0.32)'
          : 'rgba(16, 185, 129, 0.16)'
    );
    plinth.addColorStop(1, 'rgba(5, 8, 15, 0)');
    ctx.fillStyle = plinth;
    ctx.beginPath();
    ctx.ellipse(baseX, baseY + 4 * z, rx * 1.55, ry * 1.55, 0, 0, Math.PI * 2);
    ctx.fill();

    // 2. Titanium Bottom Pedestal Flange
    ctx.fillStyle = '#141e33';
    ctx.strokeStyle = isSelected ? '#7dd3fc' : isHovered ? '#cbd5e1' : node.kindMeta.vesselColor;
    ctx.lineWidth = isSelected ? 2.2 : 1.4;
    ctx.beginPath();
    ctx.ellipse(baseX, baseY, rx * 1.06, ry * 1.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 3. Back Glass Cylinder Body
    const glassGrad = ctx.createLinearGradient(baseX - rx, topY, baseX + rx, topY);
    glassGrad.addColorStop(0, 'rgba(15, 23, 42, 0.86)');
    glassGrad.addColorStop(0.35, 'rgba(30, 41, 59, 0.62)');
    glassGrad.addColorStop(1, 'rgba(10, 15, 29, 0.88)');

    ctx.fillStyle = glassGrad;
    ctx.beginPath();
    ctx.ellipse(baseX, topY, rx, ry, 0, Math.PI, 0, false);
    ctx.lineTo(baseX + rx, baseY);
    ctx.ellipse(baseX, baseY, rx, ry, 0, 0, Math.PI, false);
    ctx.closePath();
    ctx.fill();

    // 4. Rising Internal Pressurized Fluid Column!
    const waveWobble =
      node.utilization > 0.8 ? Math.sin(nowSec * 9 + node.tier * 2) * 2.5 * z : 0;
    const liqH = Math.max(8 * z, Math.min(cylH - 4 * z, qRatio * (cylH - 6 * z) + waveWobble));
    const liqTopY = baseY - liqH;

    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = liquidColor;
    ctx.beginPath();
    ctx.ellipse(baseX, liqTopY, rx * 0.94, ry * 0.9, 0, Math.PI, 0, false);
    ctx.lineTo(baseX + rx * 0.94, baseY);
    ctx.ellipse(baseX, baseY, rx * 0.94, ry * 0.9, 0, 0, Math.PI, false);
    ctx.closePath();
    ctx.fill();

    // Glowing meniscus surface ellipse on top of the fluid
    ctx.globalAlpha = 0.92;
    ctx.fillStyle =
      liquidColor === '#f43f5e' ? '#fda4af' : liquidColor === '#f59e0b' ? '#fde047' : '#6ee7b7';
    ctx.beginPath();
    ctx.ellipse(baseX, liqTopY, rx * 0.93, ry * 0.88, 0, 0, Math.PI * 2);
    ctx.fill();

    // Boiling cavitation bubbles when overloaded!
    if (node.utilization > 0.88) {
      ctx.fillStyle = '#ffffff';
      for (let b = 0; b < 5; b++) {
        const bProg = ((nowSec * 1.9 + b * 0.21) % 1);
        const bx = baseX + Math.sin(b * 2.4 + nowSec * 4) * rx * 0.55;
        const by = baseY - bProg * liqH;
        ctx.beginPath();
        ctx.arc(bx, by, 1.9 * z, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // 5. Specular Glass Cylinder Walls & Top Cap Ring
    ctx.strokeStyle = isSelected
      ? '#7dd3fc'
      : node.faultSlowdown > 1.5
        ? '#f43f5e'
        : 'rgba(148, 163, 184, 0.42)';
    ctx.lineWidth = isSelected ? 2.0 : 1.2;
    ctx.beginPath();
    ctx.moveTo(baseX - rx, topY);
    ctx.lineTo(baseX - rx, baseY);
    ctx.moveTo(baseX + rx, topY);
    ctx.lineTo(baseX + rx, baseY);
    ctx.stroke();

    // Specular vertical highlight streak on glass
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.17)';
    ctx.lineWidth = 3 * z;
    ctx.beginPath();
    ctx.moveTo(baseX - rx * 0.58, topY + 10 * z);
    ctx.lineTo(baseX - rx * 0.58, baseY - 8 * z);
    ctx.stroke();

    // Top titanium cap dome
    ctx.fillStyle = '#17233b';
    ctx.strokeStyle = node.kindMeta.vesselColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(baseX, topY, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Archetype + Replica Stamp on Top Cap
    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(9.5 * z)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`${node.kindMeta.shortLabel} ×${node.replicas}`, baseX, topY + 3.5 * z);

    // 6. Floating Service Nameplate & Telemetry HUD Pill above Vessel
    const labelY = topY - 30 * z;
    ctx.font = `700 ${Math.round(11.5 * z)}px ui-monospace, monospace`;
    const titleStr = node.faultSlowdown > 1.5 ? `⚠ ${node.name}` : node.name;
    const subStr =
      node.kind === 'CACHE'
        ? `Hit ${Math.round(node.hitRate * 100)}% · ${Math.round(node.inflowRps)} rps`
        : node.kind === 'GPU_BATCHER'
          ? `KV ${node.kvCachePct}% · P99 ${Math.round(node.latencyP99Ms)}ms`
          : `${Math.round(node.inflowRps)} rps · P99 ${Math.round(node.latencyP99Ms)}ms`;

    const boxW = Math.max(122 * z, (Math.max(titleStr.length, subStr.length) * 6.8 + 16) * z);
    const boxH = 34 * z;
    ctx.fillStyle = 'rgba(8, 13, 24, 0.9)';
    ctx.fillRect(baseX - boxW * 0.5, labelY - boxH * 0.5, boxW, boxH);
    ctx.strokeStyle = isSelected ? '#38bdf8' : 'rgba(148, 163, 184, 0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(baseX - boxW * 0.5, labelY - boxH * 0.5, boxW, boxH);

    ctx.fillStyle = node.faultSlowdown > 1.5 ? '#fda4af' : '#f8fafc';
    ctx.fillText(titleStr, baseX, labelY - 3 * z);
    ctx.font = `600 ${Math.round(10 * z)}px ui-monospace, monospace`;
    ctx.fillStyle = liquidColor === '#f43f5e' ? '#fda4af' : '#94a3b8';
    ctx.fillText(subStr, baseX, labelY + 11 * z);

    // 7. Mounted Resilience Valve Badges below Pedestal
    const valves = Array.from(node.valves);
    if (valves.length > 0) {
      const chipW = 24 * z;
      const startX = baseX - ((valves.length - 1) * (chipW + 3 * z)) * 0.5;
      valves.forEach((vId, idx) => {
        const meta = RESILIENCE_VALVES[vId];
        if (!meta) return;
        const vx = startX + idx * (chipW + 3 * z);
        const vy = baseY + 28 * z;
        ctx.fillStyle = 'rgba(11, 18, 32, 0.94)';
        ctx.strokeStyle = meta.color;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.roundRect(vx - chipW * 0.5, vy - 9 * z, chipW, 18 * z, 4 * z);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = meta.color;
        ctx.font = `700 ${Math.round(11 * z)}px ui-monospace, monospace`;
        ctx.fillText(meta.icon, vx, vy + 4 * z);
      });
    }

    ctx.textAlign = 'left';

    return {
      left: baseX - rx * 1.2,
      right: baseX + rx * 1.2,
      top: labelY - boxH * 0.5,
      bottom: baseY + 34 * z,
    };
  }

  _renderHysteresisScope(sim, manifold) {
    const canvas = this.hCanvas;
    const ctx = this.hCtx;
    const W = canvas.width / this.dpr;
    const H = canvas.height / this.dpr;
    if (W < 40 || H < 40) return;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, W, H);

    const padL = 36;
    const padR = 14;
    const padT = 18;
    const padB = 24;
    const pw = W - padL - padR;
    const ph = H - padT - padB;

    const xOfLoad = (m) => padL + ((Math.max(0.4, Math.min(3.2, m)) - 0.4) / 2.8) * pw;
    const yOfGoodput = (g) => padT + ph - (Math.max(0, Math.min(100, g)) / 100) * ph;

    // Shaded Bistable Hysteresis Trap Polygon between Upward & Downward sweeps
    ctx.fillStyle = 'rgba(244, 63, 94, 0.14)';
    ctx.beginPath();
    manifold.upCurve.forEach((pt, idx) => {
      const x = xOfLoad(pt.load);
      const y = yOfGoodput(pt.goodputPct);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = manifold.downCurve.length - 1; i >= 0; i--) {
      const pt = manifold.downCurve[i];
      ctx.lineTo(xOfLoad(pt.load), yOfGoodput(pt.goodputPct));
    }
    ctx.closePath();
    ctx.fill();

    // Axes ticks
    ctx.font = '9.5px ui-monospace, monospace';
    ctx.fillStyle = '#64748b';
    for (const g of [0, 50, 100]) {
      const y = yOfGoodput(g);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(`${g}%`, 4, y + 3);
    }
    for (const m of [0.5, 1.0, 2.0, 3.0]) {
      const x = xOfLoad(m);
      ctx.fillText(`${m.toFixed(1)}×`, x - 10, padT + ph + 15);
    }

    // Upward Sweep Curve (Healthy Laminar Branch)
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    manifold.upCurve.forEach((pt, idx) => {
      const x = xOfLoad(pt.load);
      const y = yOfGoodput(pt.goodputPct);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Downward Sweep Curve (Metastable Retry-Trapped Branch)
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    manifold.downCurve.forEach((pt, idx) => {
      const x = xOfLoad(pt.load);
      const y = yOfGoodput(pt.goodputPct);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Live Operating State Dot!
    const liveX = xOfLoad(sim.loadMultiplier);
    const liveY = yOfGoodput(sim.telemetry.goodputPct);
    const dotCol = sim.telemetry.trappedInMetastable
      ? '#f43f5e'
      : sim.telemetry.goodputPct > 92
        ? '#38bdf8'
        : '#f59e0b';

    ctx.fillStyle =
      dotCol === '#f43f5e' ? 'rgba(244, 63, 94, 0.32)' : 'rgba(56, 189, 248, 0.28)';
    ctx.beginPath();
    ctx.arc(liveX, liveY, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = dotCol;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(liveX, liveY, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  hitTest(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // Check front-most drawn vessels first (reverse order)
    for (let i = this.screenVessels.length - 1; i >= 0; i--) {
      const v = this.screenVessels[i];
      if (x >= v.left && x <= v.right && y >= v.top && y <= v.bottom) {
        return v;
      }
    }
    return null;
  }
}
