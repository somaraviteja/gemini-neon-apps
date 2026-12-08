/**
 * LumenForge — Museum-Grade Dark-Lab Optical Bench Renderer
 *
 * Features:
 * - Calibrated millimeter optical rail with vernier ticks & element position markers
 * - Analytical physical rendering of spherical/aspheric lenses, doublets, prisms, mirrors, irises
 * - Iridescent thin-film coating edge sheen (MgF2 emerald/magenta, BBAR, Anamorphic cyan/amber)
 * - Dual-pass HDR additive-blended spectral light rays & glowing focal caustics
 * - Live Split-Compare overlay (top half vs bottom half along optical axis) for instant
 *   Uncoated vs. MgF2 AR Coating or Achromat vs. Single Lens comparison
 * - Interactive hit-testing for dragging elements, sensor plane, and beam emitter
 */

import { GLASS_CATALOG } from './sellmeier.js';
import { computeCoatingSheenColor } from './coatings.js';
import { surfaceSag, safeHalfAperture, getPrismVertices } from './raytracer.js';
import { normalizeGrinSurface, grinPitch, grinQuarterPitch } from './grin.js';
import { WebGLCausticAccumulator } from './caustics-webgl.js';

export class OpticalBenchRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.view = { minX: -26, maxX: 145, centerY: 0, halfY: 46 };
    this.width = 900;
    this.height = 560;
    this.dpr = 1;
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.caustics = new WebGLCausticAccumulator();
    this.lastCausticMode = this.caustics.isAvailable() ? 'webgl2-hdr' : 'canvas2d-fallback';
  }

  getCausticsStatus() {
    return {
      ...this.caustics.getStatus(),
      activeMode: this.lastCausticMode,
    };
  }

  setViewBounds(bounds) {
    if (!bounds) return;
    this.view = {
      minX: bounds.minX ?? -26,
      maxX: bounds.maxX ?? 150,
      centerY: bounds.centerY ?? 0,
      halfY: bounds.halfY ?? 48,
    };
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth || 900;
    const h = this.canvas.clientHeight || 560;
    this.dpr = dpr;
    this.width = w;
    this.height = h;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this._updateProjection();
  }

  _updateProjection() {
    const padX = 28;
    const padTop = 34;
    const padBottom = 46; // Room for calibrated mm optical rail
    const availW = Math.max(100, this.width - padX * 2);
    const availH = Math.max(100, this.height - padTop - padBottom);
    const spanX = Math.max(20, this.view.maxX - this.view.minX);
    const spanY = Math.max(20, this.view.halfY * 2);

    this.scale = Math.min(availW / spanX, availH / spanY);
    const midWorldX = (this.view.minX + this.view.maxX) * 0.5;
    this.offsetX = this.width * 0.5 - midWorldX * this.scale;
    this.offsetY = padTop + availH * 0.5 + this.view.centerY * this.scale;
  }

  worldToScreen(wx, wy) {
    return {
      x: this.offsetX + wx * this.scale,
      y: this.offsetY - wy * this.scale, // +y is UP in world optical coordinates
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (this.offsetY - sy) / this.scale,
    };
  }

  zoomAt(sx, sy, factor) {
    const before = this.screenToWorld(sx, sy);
    const spanX = this.view.maxX - this.view.minX;
    const newSpanX = Math.max(40, Math.min(480, spanX * factor));
    const ratio = newSpanX / spanX;
    this.view.minX = before.x + (this.view.minX - before.x) * ratio;
    this.view.maxX = before.x + (this.view.maxX - before.x) * ratio;
    this.view.halfY = Math.max(14, Math.min(180, this.view.halfY * ratio));
    this.view.centerY = before.y + (this.view.centerY - before.y) * ratio;
    this._updateProjection();
  }

  panByPixels(dx, dy) {
    const wx = dx / this.scale;
    const wy = dy / this.scale;
    this.view.minX -= wx;
    this.view.maxX -= wx;
    this.view.centerY += wy;
    this._updateProjection();
  }

  /**
   * Hit-test screen point against sensor plane, beam source, and optical elements.
   */
  hitTest(sx, sy, state) {
    const wpt = this.screenToWorld(sx, sy);

    // 1. Sensor plane handle (within 10px horizontally)
    const sensorSc = this.worldToScreen(state.sensorX, 0);
    if (Math.abs(sx - sensorSc.x) < 12 && Math.abs(sy - sensorSc.y) < this.height * 0.44) {
      return { kind: 'sensor' };
    }

    // 2. Optical elements (check nearest within bounding geometry)
    let bestEl = null;
    let bestDist = Infinity;
    for (const el of state.elements) {
      if (el.enabled === false) continue;
      if (el.type === 'lens' || el.type === 'doublet') {
        const halfT = el.type === 'lens'
          ? Math.max(5, (el.thickness || 6) * 0.65)
          : Math.max(6, ((el.t1 || 6) + (el.t2 || 3.5)) * 0.65);
        const halfH = (el.diameter || 36) * 0.52;
        const dy = Math.abs(wpt.y - (el.y || 0));
        const dx = Math.abs(wpt.x - el.x);
        if (dx <= halfT + 5 / this.scale && dy <= halfH) {
          if (dx < bestDist) {
            bestDist = dx;
            bestEl = el;
          }
        }
      } else if (el.type === 'aperture') {
        const dx = Math.abs(wpt.x - el.x);
        const halfH = (el.outerDiameter || 54) * 0.52;
        if (dx <= 6 / this.scale && Math.abs(wpt.y - (el.y || 0)) <= halfH) {
          if (dx < bestDist) {
            bestDist = dx;
            bestEl = el;
          }
        }
      } else if (el.type === 'mirror') {
        const dist = Math.hypot(wpt.x - el.x, wpt.y - (el.y || 0));
        if (dist <= (el.diameter || 34) * 0.55) {
          if (dist < bestDist) {
            bestDist = dist;
            bestEl = el;
          }
        }
      } else if (el.type === 'grating') {
        const rot = ((el.rotation || 0) * Math.PI) / 180;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const rx = wpt.x - el.x;
        const ry = wpt.y - (el.y || 0);
        const lx = rx * cosR + ry * sinR;
        const ly = -rx * sinR + ry * cosR;
        const halfH = (el.diameter || 38) * 0.52;
        if (Math.abs(lx) <= 7 / this.scale && Math.abs(ly) <= halfH) {
          const dist = Math.abs(lx);
          if (dist < bestDist) {
            bestDist = dist;
            bestEl = el;
          }
        }
      } else if (el.type === 'zoneplate') {
        const dx = Math.abs(wpt.x - el.x);
        const halfH = (el.diameter || 40) * 0.52;
        if (dx <= 7 / this.scale && Math.abs(wpt.y - (el.y || 0)) <= halfH) {
          if (dx < bestDist) {
            bestDist = dx;
            bestEl = el;
          }
        }
      } else if (el.type === 'grin') {
        const halfL = Math.max(2, (el.length || 78) * 0.5);
        const halfH = Math.max(3, (el.diameter || 30) * 0.5);
        const dx = Math.abs(wpt.x - el.x);
        const dy = Math.abs(wpt.y - (el.y || 0));
        if (dx <= halfL + 4 / this.scale && dy <= halfH + 4 / this.scale) {
          const dist = Math.hypot(dx * 0.25, dy);
          if (dist < bestDist) {
            bestDist = dist;
            bestEl = el;
          }
        }
      } else if (el.type === 'prism') {
        const verts = getPrismVertices(el);
        if (pointInPolygon(wpt.x, wpt.y, verts)) {
          const dist = Math.hypot(wpt.x - el.x, wpt.y - (el.y || 0));
          if (dist < bestDist) {
            bestDist = dist;
            bestEl = el;
          }
        }
      }
    }

    if (bestEl) return { kind: 'element', element: bestEl };

    // 3. Light source emitter node
    const srcSc = this.worldToScreen(state.source.x, state.source.y);
    if (Math.hypot(sx - srcSc.x, sy - srcSc.y) < 18) {
      return { kind: 'source' };
    }

    return null;
  }

  /**
   * Main frame render.
   */
  render(state, traceResult, diagnostics, compareBundle = null) {
    this.resize();
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    this._drawLabBackground(ctx);
    this._drawGridAndAxis(ctx);

    if (compareBundle && state.splitCompare) {
      const axisY = this.worldToScreen(0, 0).y;

      // TOP HALF: Primary (e.g., MgF2 AR Coated or Achromat Doublet)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.width, axisY);
      ctx.clip();
      this._drawElements(ctx, state.elements, state, state.primaryCoatingOverride);
      this._drawRaysHDR(ctx, traceResult, state, diagnostics, false);
      ctx.restore();

      // BOTTOM HALF: Comparison (e.g., Uncoated Glass or Single Lens)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, axisY, this.width, this.height - axisY);
      ctx.clip();
      this._drawElements(ctx, compareBundle.elements, state, compareBundle.coatingOverride);
      this._drawRaysHDR(ctx, compareBundle.traceResult, state, compareBundle.diagnostics, true);
      ctx.restore();

      // Crisp Split-Compare optical axis divider & badges
      this._drawSplitCompareOverlay(ctx, axisY, compareBundle.topLabel, compareBundle.bottomLabel, diagnostics, compareBundle.diagnostics);
    } else {
      this._drawElements(ctx, state.elements, state, state.primaryCoatingOverride);
      this._drawRaysHDR(ctx, traceResult, state, diagnostics, false);
    }

    if (state.showSkewFan && diagnostics && diagnostics.skew3d) {
      this._drawSkewRayFan(ctx, diagnostics.skew3d, state);
    }

    this._drawSourceEmitter(ctx, state.source);
    this._drawFocalAndSensorPlane(ctx, state, diagnostics);
    this._drawOpticalRail(ctx, state, diagnostics);

    ctx.restore();
  }

  _drawLabBackground(ctx) {
    const w = this.width, h = this.height;
    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, w, h);

    // Subtle deep cobalt optical-table atmospheric glow centered on bench
    const rad = ctx.createRadialGradient(w * 0.48, h * 0.47, 20, w * 0.48, h * 0.47, Math.max(w, h) * 0.72);
    rad.addColorStop(0, 'rgba(20, 34, 58, 0.34)');
    rad.addColorStop(0.55, 'rgba(9, 14, 26, 0.16)');
    rad.addColorStop(1, 'rgba(3, 5, 10, 0.0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, w, h);
  }

  _drawGridAndAxis(ctx) {
    const w = this.width, h = this.height;
    const leftW = this.screenToWorld(0, 0).x;
    const rightW = this.screenToWorld(w, 0).x;
    const topW = this.screenToWorld(0, 0).y;
    const botW = this.screenToWorld(0, h - 38).y;

    // Adaptive grid spacing
    const minorStep = this.scale > 6 ? 5 : 10;
    const majorStep = minorStep * 4;

    ctx.lineWidth = 1;
    const startX = Math.floor(leftW / minorStep) * minorStep;
    for (let x = startX; x <= rightW; x += minorStep) {
      const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
      const isMajor = Math.abs(x % majorStep) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(120, 155, 205, 0.095)' : 'rgba(110, 145, 195, 0.036)';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h - 38);
      ctx.stroke();
    }

    const startY = Math.floor(botW / minorStep) * minorStep;
    for (let y = startY; y <= topW; y += minorStep) {
      if (Math.abs(y) < 1e-6) continue;
      const sy = Math.round(this.worldToScreen(0, y).y) + 0.5;
      const isMajor = Math.abs(y % majorStep) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(120, 155, 205, 0.095)' : 'rgba(110, 145, 195, 0.036)';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }

    // Optical Axis (y = 0)
    const axisY = Math.round(this.worldToScreen(0, 0).y) + 0.5;
    ctx.save();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(130, 175, 230, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, axisY);
    ctx.lineTo(w, axisY);
    ctx.stroke();
    ctx.restore();
  }

  _drawElements(ctx, elements, state, coatingOverride = null) {
    this._pendingLabels = [];
    for (const el of elements) {
      if (el.enabled === false) continue;
      const isSelected = el.id === state.selectedElementId;
      const isHovered = el.id === state.hoveredElementId;
      const effCoating = coatingOverride !== null ? coatingOverride : (el.coating || 'none');
      const effStack = coatingOverride !== null ? null : (Array.isArray(el.coatingStack) ? el.coatingStack : null);
      const effLambda0 = el.coatingLambdaNm || 550;

      if (el.type === 'lens') {
        this._drawLens(ctx, el, effCoating, effStack, effLambda0, isSelected, isHovered);
      } else if (el.type === 'doublet') {
        this._drawDoublet(ctx, el, effCoating, effStack, effLambda0, isSelected, isHovered);
      } else if (el.type === 'prism') {
        this._drawPrism(ctx, el, effCoating, effStack, effLambda0, isSelected, isHovered);
      } else if (el.type === 'mirror') {
        this._drawMirror(ctx, el, isSelected, isHovered);
      } else if (el.type === 'aperture') {
        this._drawAperture(ctx, el, isSelected, isHovered);
      } else if (el.type === 'grating') {
        this._drawGrating(ctx, el, isSelected, isHovered);
      } else if (el.type === 'zoneplate') {
        this._drawZonePlate(ctx, el, isSelected, isHovered);
      } else if (el.type === 'grin') {
        this._drawGrin(ctx, el, effCoating, effStack, effLambda0, isSelected, isHovered);
      }
    }
    this._flushElementLabels(ctx);
  }

  _getCoatingStroke(coating, isSelected, isHovered, glassId = 'N-BK7', customStack = null, coatingLambdaNm = 550) {
    if (isSelected) return { color: '#6fffe9', width: 2.2, glow: 'rgba(111, 255, 233, 0.55)', sheen: null };
    if (isHovered) return { color: '#9cd8ff', width: 2.0, glow: 'rgba(156, 216, 255, 0.45)', sheen: null };
    if (!coating || coating === 'none') {
      return { color: 'rgba(215, 232, 252, 0.72)', width: 1.45, glow: 'rgba(180, 210, 250, 0.22)', sheen: null };
    }
    const sheen = computeCoatingSheenColor(coating, glassId || 'N-BK7', customStack, coatingLambdaNm, 0);
    const [r, g, b] = sheen.rgb255;
    if (sheen.isHighReflector) {
      // Luminous dichroic / Bragg cold-mirror metallic-dielectric edge highlight
      return {
        color: `rgba(${Math.min(255, r + 25)}, ${Math.min(255, g + 25)}, ${Math.min(255, b + 25)}, 0.96)`,
        width: 2.25,
        glow: `rgba(${r}, ${g}, ${b}, 0.65)`,
        sheen,
      };
    }
    return {
      color: `rgba(${Math.max(70, r)}, ${Math.max(85, g)}, ${Math.max(95, b)}, 0.9)`,
      width: 1.75,
      glow: `rgba(${r}, ${g}, ${b}, 0.44)`,
      sheen,
    };
  }

  _buildLensPolygon(xv1, xv2, y0, r1, r2, k1, k2, halfH, steps = 44, asph1 = null, asph2 = null) {
    const nSteps = (asph1 || asph2) ? Math.max(steps, 64) : steps;
    const pts = [];
    // Front surface: top (+h) -> bottom (-h)
    for (let i = 0; i <= nSteps; i++) {
      const y = halfH - (i / nSteps) * (2 * halfH);
      const x = xv1 + surfaceSag(r1, y, k1, asph1);
      pts.push(this.worldToScreen(x, y0 + y));
    }
    // Back surface: bottom (-h) -> top (+h)
    for (let i = 0; i <= nSteps; i++) {
      const y = -halfH + (i / nSteps) * (2 * halfH);
      const x = xv2 + surfaceSag(r2, y, k2, asph2);
      pts.push(this.worldToScreen(x, y0 + y));
    }
    return pts;
  }

  _fillGlassShape(ctx, pts, glassId, coating, isSelected, isHovered, customStack = null, coatingLambdaNm = 550) {
    if (pts.length < 3) return;
    const gInfo = GLASS_CATALOG[glassId] || GLASS_CATALOG['N-BK7'];
    const [tr, tg, tb] = gInfo.tint || [145, 215, 255];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();

    // Physical translucent optical glass gradient
    const grad = ctx.createLinearGradient(minX, minY, maxX, maxY);
    grad.addColorStop(0, `rgba(${tr}, ${tg}, ${tb}, 0.24)`);
    grad.addColorStop(0.35, `rgba(${tr}, ${tg}, ${tb}, 0.11)`);
    grad.addColorStop(0.7, `rgba(${tr}, ${tg}, ${tb}, 0.08)`);
    grad.addColorStop(1, `rgba(${tr}, ${tg}, ${tb}, 0.22)`);
    ctx.fillStyle = grad;
    ctx.fill();

    // True reflected CIE chromaticity thin-film sheen overlay when coated
    if (coating && coating !== 'none') {
      const sheen = computeCoatingSheenColor(coating, glassId || 'N-BK7', customStack, coatingLambdaNm, 0);
      const obliqueSheen = computeCoatingSheenColor(coating, glassId || 'N-BK7', customStack, coatingLambdaNm, 30);
      const [r0, g0, b0] = sheen.rgb255;
      const [r1, g1, b1] = obliqueSheen.rgb255;
      const alphaEdge = sheen.isHighReflector ? 0.26 : 0.17;
      const alphaMid = sheen.isHighReflector ? 0.14 : 0.07;

      const filmGrad = ctx.createLinearGradient(minX, minY, minX, maxY);
      filmGrad.addColorStop(0, `rgba(${r1}, ${g1}, ${b1}, ${alphaEdge})`);
      filmGrad.addColorStop(0.5, `rgba(${r0}, ${g0}, ${b0}, ${alphaMid})`);
      filmGrad.addColorStop(1, `rgba(${r1}, ${g1}, ${b1}, ${alphaEdge})`);
      ctx.fillStyle = filmGrad;
      ctx.fill();
    }

    const stroke = this._getCoatingStroke(coating, isSelected, isHovered, glassId, customStack, coatingLambdaNm);
    ctx.shadowColor = stroke.glow;
    ctx.shadowBlur = isSelected ? 12 : (stroke.sheen?.isHighReflector ? 11 : 7);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.stroke();

    ctx.restore();
    return { minX, maxX, minY, maxY };
  }

  _drawLens(ctx, el, coating, customStack, coatingLambdaNm, isSelected, isHovered) {
    const t = Math.max(0.8, el.thickness ?? 6);
    const xv1 = el.x - t * 0.5;
    const xv2 = el.x + t * 0.5;
    const y0 = el.y || 0;
    const k1 = el.k1 || 0;
    const k2 = el.k2 || 0;
    const reqH = (el.diameter || 30) * 0.5;
    const h = Math.min(safeHalfAperture(el.r1, reqH, k1), safeHalfAperture(el.r2, reqH, k2));

    const pts = this._buildLensPolygon(xv1, xv2, y0, el.r1, el.r2, k1, k2, h, 44, el.asph1, el.asph2);
    const bbox = this._fillGlassShape(ctx, pts, el.glass, coating, isSelected, isHovered, customStack, coatingLambdaNm);

    // Subtle glass material micro-tag above element
    if (bbox) {
      this._drawElementLabel(ctx, (bbox.minX + bbox.maxX) * 0.5, bbox.minY - 8, el.glass, isSelected, isHovered);
    }
  }

  _drawDoublet(ctx, el, coating, customStack, coatingLambdaNm, isSelected, isHovered) {
    const t1 = Math.max(0.8, el.t1 ?? 6);
    const t2 = Math.max(0.8, el.t2 ?? 3.5);
    const xv1 = el.x - (t1 + t2) * 0.5;
    const xv2 = xv1 + t1;
    const xv3 = xv2 + t2;
    const y0 = el.y || 0;
    const reqH = (el.diameter || 30) * 0.5;
    const h = Math.min(
      safeHalfAperture(el.r1, reqH, el.k1 || 0),
      safeHalfAperture(el.r2, reqH, el.k2 || 0),
      safeHalfAperture(el.r3, reqH, el.k3 || 0)
    );

    const pts1 = this._buildLensPolygon(xv1, xv2, y0, el.r1, el.r2, el.k1 || 0, el.k2 || 0, h, 44, el.asph1, el.asph2);
    const pts2 = this._buildLensPolygon(xv2, xv3, y0, el.r2, el.r3, el.k2 || 0, el.k3 || 0, h, 44, el.asph2, el.asph3);
    const b1 = this._fillGlassShape(ctx, pts1, el.glass1, coating, isSelected, isHovered, customStack, coatingLambdaNm);
    const b2 = this._fillGlassShape(ctx, pts2, el.glass2, coating, isSelected, isHovered, customStack, coatingLambdaNm);

    if (b1 && b2) {
      const cx = (Math.min(b1.minX, b2.minX) + Math.max(b1.maxX, b2.maxX)) * 0.5;
      const topY = Math.min(b1.minY, b2.minY);
      this._drawElementLabel(ctx, cx, topY - 8, `${el.glass1}+${el.glass2}`, isSelected, isHovered);
    }
  }

  _drawPrism(ctx, el, coating, customStack, coatingLambdaNm, isSelected, isHovered) {
    const verts = getPrismVertices(el);
    const pts = verts.map((v) => this.worldToScreen(v.x, v.y));
    const bbox = this._fillGlassShape(ctx, pts, el.glass, coating, isSelected, isHovered, customStack, coatingLambdaNm);

    // Subtle internal crystal facet shimmer lines for Diamond / Jewel
    if (el.shape === 'jewel' || el.glass === 'DIAMOND') {
      const c = this.worldToScreen(el.x, el.y || 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(200, 240, 255, 0.14)';
      ctx.lineWidth = 0.8;
      for (const p of pts) {
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (bbox) {
      this._drawElementLabel(ctx, (bbox.minX + bbox.maxX) * 0.5, bbox.minY - 8, el.glass, isSelected, isHovered);
    }
  }

  _drawMirror(ctx, el, isSelected, isHovered) {
    const rot = ((el.rotation || 0) * Math.PI) / 180;
    const cosR = Math.cos(rot), sinR = Math.sin(rot);
    const h = safeHalfAperture(el.r, (el.diameter || 34) * 0.5, el.k || 0);
    const steps = el.asph ? 48 : 32;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const ly = -h + (i / steps) * (2 * h);
      const lx = surfaceSag(el.r, ly, el.k || 0, el.asph);
      const wx = el.x + lx * cosR - ly * sinR;
      const wy = (el.y || 0) + lx * sinR + ly * cosR;
      pts.push(this.worldToScreen(wx, wy));
    }

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = isSelected ? '#6fffe9' : isHovered ? '#b0e0ff' : '#e6f1ff';
    ctx.lineWidth = 3.2;
    ctx.shadowColor = 'rgba(180, 225, 255, 0.55)';
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.restore();
  }

  _drawAperture(ctx, el, isSelected, isHovered) {
    const y0 = el.y || 0;
    const innerH = Math.max(0.5, (el.diameter ?? 22) * 0.5);
    const outerH = Math.max(innerH + 4, (el.outerDiameter ?? 52) * 0.5);
    const pTopIn = this.worldToScreen(el.x, y0 + innerH);
    const pTopOut = this.worldToScreen(el.x, y0 + outerH);
    const pBotIn = this.worldToScreen(el.x, y0 - innerH);
    const pBotOut = this.worldToScreen(el.x, y0 - outerH);

    ctx.save();
    const col = isSelected ? '#6fffe9' : isHovered ? '#9cd8ff' : '#7b8fa8';
    ctx.strokeStyle = col;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'butt';

    ctx.beginPath();
    ctx.moveTo(pTopOut.x, pTopOut.y);
    ctx.lineTo(pTopIn.x, pTopIn.y);
    ctx.moveTo(pBotIn.x, pBotIn.y);
    ctx.lineTo(pBotOut.x, pBotOut.y);
    ctx.stroke();

    // Precision iris knife-edge ticks
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pTopIn.x - 5, pTopIn.y); ctx.lineTo(pTopIn.x + 5, pTopIn.y);
    ctx.moveTo(pBotIn.x - 5, pBotIn.y); ctx.lineTo(pBotIn.x + 5, pBotIn.y);
    ctx.stroke();

    this._drawElementLabel(ctx, pTopOut.x, pTopOut.y - 8, `IRIS Ø${(el.diameter || 22).toFixed(0)}`, isSelected, isHovered);
    ctx.restore();
  }

  _drawGrating(ctx, el, isSelected, isHovered) {
    const y0 = el.y || 0;
    const h = Math.max(2, (el.diameter || 38) * 0.5);
    const rot = ((el.rotation || 0) * Math.PI) / 180;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const isRefl = el.mode === 'reflection';
    const halfThick = isRefl ? 1.8 : 1.3;

    const toSc = (lx, ly) => this.worldToScreen(
      el.x + lx * cosR - ly * sinR,
      y0 + lx * sinR + ly * cosR
    );

    const pTL = toSc(-halfThick, h);
    const pTR = toSc(halfThick, h);
    const pBR = toSc(halfThick, -h);
    const pBL = toSc(-halfThick, -h);
    const pTop = toSc(0, h);
    const pBot = toSc(0, -h);

    ctx.save();
    // Substrate body with subtle iridescent rainbow sheen
    const grad = ctx.createLinearGradient(pTop.x, pTop.y, pBot.x, pBot.y);
    if (isRefl) {
      grad.addColorStop(0.0, 'rgba(130, 185, 255, 0.42)');
      grad.addColorStop(0.28, 'rgba(94, 242, 200, 0.34)');
      grad.addColorStop(0.55, 'rgba(255, 214, 102, 0.34)');
      grad.addColorStop(0.82, 'rgba(255, 110, 165, 0.38)');
      grad.addColorStop(1.0, 'rgba(155, 125, 255, 0.42)');
    } else {
      grad.addColorStop(0.0, 'rgba(120, 175, 255, 0.28)');
      grad.addColorStop(0.25, 'rgba(94, 242, 200, 0.24)');
      grad.addColorStop(0.55, 'rgba(255, 215, 105, 0.22)');
      grad.addColorStop(0.8, 'rgba(255, 115, 145, 0.26)');
      grad.addColorStop(1.0, 'rgba(155, 115, 255, 0.28)');
    }

    ctx.beginPath();
    ctx.moveTo(pTL.x, pTL.y);
    ctx.lineTo(pTR.x, pTR.y);
    ctx.lineTo(pBR.x, pBR.y);
    ctx.lineTo(pBL.x, pBL.y);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Iridescent diffraction rim stroke
    const rimCol = isSelected ? '#6fffe9' : isHovered ? '#b0e0ff' : (isRefl ? '#e8f3ff' : 'rgba(162, 232, 255, 0.88)');
    ctx.strokeStyle = rimCol;
    ctx.lineWidth = isSelected ? 2.2 : 1.6;
    ctx.shadowColor = isSelected ? 'rgba(111, 255, 233, 0.6)' : 'rgba(125, 215, 255, 0.45)';
    ctx.shadowBlur = isSelected ? 11 : 7;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Precision sawtooth blazed micro-groove rulings along active grating face
    const lpmm = Math.max(50, Number(el.linesPerMm) || 600);
    const grooveTicks = Math.max(12, Math.min(34, Math.round(10 + lpmm / 55)));
    const blazeSign = (el.blazeAngleDeg ?? 18) >= 0 ? 1 : -1;
    const faceX = isRefl ? -halfThick : halfThick;
    const toothDepth = isRefl ? -1.4 : 1.4;

    ctx.strokeStyle = isSelected ? 'rgba(111, 255, 233, 0.92)' : 'rgba(225, 245, 255, 0.72)';
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    for (let i = 0; i < grooveTicks; i++) {
      const yA = -h + (i / grooveTicks) * (2 * h);
      const yB = -h + ((i + 1) / grooveTicks) * (2 * h);
      const yPeak = blazeSign >= 0 ? yB : yA;
      const a = toSc(faceX, yA);
      const peak = toSc(faceX + toothDepth, yPeak);
      const b = toSc(faceX, yB);
      if (i === 0) ctx.moveTo(a.x, a.y);
      ctx.lineTo(peak.x, peak.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Metallic mirror backing indicator for reflection gratings
    if (isRefl) {
      const bTop = toSc(halfThick, h);
      const bBot = toSc(halfThick, -h);
      ctx.strokeStyle = 'rgba(220, 235, 255, 0.85)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(bTop.x, bTop.y);
      ctx.lineTo(bBot.x, bBot.y);
      ctx.stroke();
    }

    const labelY = Math.min(pTL.y, pTR.y, pBL.y, pBR.y) - 8;
    const labelX = (pTop.x + pBot.x) * 0.5;
    const modeTag = isRefl ? 'REFL ' : '';
    this._drawElementLabel(ctx, labelX, labelY, `${modeTag}${Math.round(lpmm)} l/mm`, isSelected, isHovered);
    ctx.restore();
  }

  _drawZonePlate(ctx, el, isSelected, isHovered) {
    const y0 = el.y || 0;
    const h = Math.max(2, (el.diameter || 40) * 0.5);
    const halfThick = 1.1;
    const pTL = this.worldToScreen(el.x - halfThick, y0 + h);
    const pTR = this.worldToScreen(el.x + halfThick, y0 + h);
    const pBR = this.worldToScreen(el.x + halfThick, y0 - h);
    const pBL = this.worldToScreen(el.x - halfThick, y0 - h);
    const pMid = this.worldToScreen(el.x, y0);

    ctx.save();
    // Translucent holographic DOE plate with emerald-violet negative-dispersion gradient
    const grad = ctx.createLinearGradient(pTL.x, pTL.y, pBL.x, pBL.y);
    grad.addColorStop(0.0, 'rgba(170, 120, 255, 0.34)');
    grad.addColorStop(0.28, 'rgba(94, 242, 200, 0.22)');
    grad.addColorStop(0.5, 'rgba(140, 225, 255, 0.14)');
    grad.addColorStop(0.72, 'rgba(94, 242, 200, 0.22)');
    grad.addColorStop(1.0, 'rgba(170, 120, 255, 0.34)');

    ctx.beginPath();
    ctx.moveTo(pTL.x, pTL.y);
    ctx.lineTo(pTR.x, pTR.y);
    ctx.lineTo(pBR.x, pBR.y);
    ctx.lineTo(pBL.x, pBL.y);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.strokeStyle = isSelected ? '#6fffe9' : isHovered ? '#b0e0ff' : 'rgba(145, 235, 225, 0.9)';
    ctx.lineWidth = isSelected ? 2.2 : 1.5;
    ctx.shadowColor = isSelected ? 'rgba(111, 255, 233, 0.6)' : 'rgba(145, 195, 255, 0.45)';
    ctx.shadowBlur = isSelected ? 11 : 7;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Authentic quadratically spaced Fresnel Zone ring ticks (r_k = h * sqrt(k / N_zones))
    const zoneCount = 9;
    for (let k = 1; k <= zoneCount; k++) {
      const rFrac = Math.sqrt(k / zoneCount);
      const wy = rFrac * h;
      const tickHalfPx = 3.2 + (1 - rFrac) * 2.2;
      const isAlt = k % 2 === 1;
      ctx.strokeStyle = isAlt
        ? 'rgba(94, 242, 200, 0.82)'
        : 'rgba(180, 140, 255, 0.72)';
      ctx.lineWidth = isAlt ? 1.35 : 1.05;

      const pUp = this.worldToScreen(el.x, y0 + wy);
      const pDn = this.worldToScreen(el.x, y0 - wy);
      ctx.beginPath();
      ctx.moveTo(pUp.x - tickHalfPx, pUp.y);
      ctx.lineTo(pUp.x + tickHalfPx, pUp.y);
      ctx.moveTo(pDn.x - tickHalfPx, pDn.y);
      ctx.lineTo(pDn.x + tickHalfPx, pDn.y);
      ctx.stroke();
    }

    // Optical center kinoform diamond glyph
    ctx.fillStyle = '#5ef2c8';
    ctx.beginPath();
    ctx.moveTo(pMid.x, pMid.y - 3);
    ctx.lineTo(pMid.x + 3, pMid.y);
    ctx.lineTo(pMid.x, pMid.y + 3);
    ctx.lineTo(pMid.x - 3, pMid.y);
    ctx.closePath();
    ctx.fill();

    const f0 = Number.isFinite(el.focalLength0) ? el.focalLength0 : 120;
    const fStr = Math.abs(f0) >= 1000 ? `${(f0 / 1000).toFixed(2)}m` : `${Math.round(f0)}mm`;
    this._drawElementLabel(ctx, pMid.x, pTL.y - 8, `DOE f₀=${fStr}`, isSelected, isHovered);
    ctx.restore();
  }

  _drawGrin(ctx, el, coating, customStack, coatingLambdaNm, isSelected, isHovered) {
    const s = normalizeGrinSurface(el);
    const pTL = this.worldToScreen(s.x1, s.y0 + s.halfAperture);
    const pBR = this.worldToScreen(s.x2, s.y0 - s.halfAperture);
    const rectX = Math.min(pTL.x, pBR.x);
    const rectY = Math.min(pTL.y, pBR.y);
    const rectW = Math.max(4, Math.abs(pBR.x - pTL.x));
    const rectH = Math.max(4, Math.abs(pBR.y - pTL.y));
    const midX = rectX + rectW * 0.5;
    const midY = rectY + rectH * 0.5;

    ctx.save();

    if (s.profile === 'radial') {
      // Radial Parabolic SELFOC GRIN Rod: dense high-index cyan-ice core tapering to sapphire cladding
      const grad = ctx.createLinearGradient(rectX, rectY, rectX, rectY + rectH);
      grad.addColorStop(0.0, 'rgba(62, 110, 210, 0.16)');
      grad.addColorStop(0.22, 'rgba(84, 178, 250, 0.20)');
      grad.addColorStop(0.5, 'rgba(116, 248, 232, 0.30)');
      grad.addColorStop(0.78, 'rgba(84, 178, 250, 0.20)');
      grad.addColorStop(1.0, 'rgba(62, 110, 210, 0.16)');

      ctx.fillStyle = grad;
      ctx.fillRect(rectX, rectY, rectW, rectH);

      // Subtle parabolic iso-index refractive contour bands (symmetric around optical core)
      const bandFracs = [0.22, 0.42, 0.62, 0.80];
      for (let i = 0; i < bandFracs.length; i++) {
        const f = bandFracs[i];
        const alpha = 0.22 - i * 0.036;
        const yUp = this.worldToScreen(s.x, s.y0 + f * s.halfAperture).y;
        const yDn = this.worldToScreen(s.x, s.y0 - f * s.halfAperture).y;
        ctx.strokeStyle = `rgba(120, 240, 238, ${alpha.toFixed(3)})`;
        ctx.lineWidth = i === 0 ? 1.0 : 0.85;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(rectX + 2, yUp);
        ctx.lineTo(rectX + rectW - 2, yUp);
        ctx.moveTo(rectX + 2, yDn);
        ctx.lineTo(rectX + rectW - 2, yDn);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Core optical axis index-peak glow line
      ctx.strokeStyle = 'rgba(130, 255, 238, 0.34)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(rectX + 2, midY);
      ctx.lineTo(rectX + rectW - 2, midY);
      ctx.stroke();

      // Subtle periodic quarter-pitch focus ticks (P/4, P/2, 3P/4, P...) along top rim
      const qPitch = grinQuarterPitch(s.g);
      if (Number.isFinite(qPitch) && qPitch > 2) {
        const labels = ['¼P', '½P', '¾P', 'P', '1¼P', '1½P'];
        ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        for (let k = 1; k <= labels.length; k++) {
          const xTick = s.x1 + k * qPitch;
          if (xTick > s.x2 - 1.5) break;
          const sx = this.worldToScreen(xTick, s.y0).x;
          const isFocus = k % 2 === 1;
          ctx.strokeStyle = isFocus ? 'rgba(94, 242, 200, 0.38)' : 'rgba(140, 185, 240, 0.24)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(sx, rectY + 2);
          ctx.lineTo(sx, rectY + rectH - 2);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = isFocus ? 'rgba(116, 252, 218, 0.85)' : 'rgba(150, 188, 235, 0.65)';
          ctx.fillText(labels[k - 1], sx, rectY + 11);
        }
      }

      // Cladding jacket bars (top & bottom)
      ctx.strokeStyle = isSelected ? '#6fffe9' : isHovered ? '#9cd8ff' : 'rgba(128, 172, 224, 0.62)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(rectX, rectY);
      ctx.lineTo(rectX + rectW, rectY);
      ctx.moveTo(rectX, rectY + rectH);
      ctx.lineTo(rectX + rectW, rectY + rectH);
      ctx.stroke();

      // Polished optical end faces with true thin-film coating edge sheen
      const stroke = this._getCoatingStroke(coating, isSelected, isHovered, s.glass || 'F2', customStack, coatingLambdaNm);
      ctx.shadowColor = stroke.glow;
      ctx.shadowBlur = isSelected ? 12 : 7;
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = Math.max(1.8, stroke.width);
      ctx.beginPath();
      ctx.moveTo(rectX, rectY);
      ctx.lineTo(rectX, rectY + rectH);
      ctx.moveTo(rectX + rectW, rectY);
      ctx.lineTo(rectX + rectW, rectY + rectH);
      ctx.stroke();
      ctx.shadowBlur = 0;

      const pitchMm = grinPitch(s.g);
      const pTag = Number.isFinite(pitchMm) ? ` · P=${pitchMm.toFixed(0)}mm` : '';
      this._drawElementLabel(ctx, midX, rectY - 8, `SELFOC GRIN g=${s.g.toFixed(3)}${pTag}`, isSelected, isHovered);
    } else {
      // Thermal Atmospheric Mirage Slab (Desert Inferior Δn < 0 vs Arctic Superior Fata Morgana Δn > 0)
      const isInferior = s.deltaN < 0;
      const grad = ctx.createLinearGradient(rectX, rectY, rectX, rectY + rectH);
      if (isInferior) {
        // Cool upper sky -> warm shimmering amber boundary layer at hot desert pavement
        grad.addColorStop(0.0, 'rgba(32, 68, 132, 0.08)');
        grad.addColorStop(0.45, 'rgba(72, 118, 178, 0.11)');
        grad.addColorStop(0.76, 'rgba(255, 168, 72, 0.19)');
        grad.addColorStop(0.92, 'rgba(255, 118, 52, 0.30)');
        grad.addColorStop(1.0, 'rgba(255, 92, 38, 0.40)');
      } else {
        // Warm upper inversion sky -> crisp dense glacial-cyan air hugging frozen Arctic ice
        grad.addColorStop(0.0, 'rgba(150, 118, 224, 0.12)');
        grad.addColorStop(0.45, 'rgba(84, 150, 228, 0.14)');
        grad.addColorStop(0.78, 'rgba(84, 224, 245, 0.24)');
        grad.addColorStop(0.94, 'rgba(128, 248, 255, 0.34)');
        grad.addColorStop(1.0, 'rgba(176, 255, 255, 0.44)');
      }

      ctx.fillStyle = grad;
      ctx.fillRect(rectX, rectY, rectW, rectH);

      // Exponentially spaced isothermal / iso-index contour bands reflecting exp(-|y - yGround|/H)
      const yBotW = s.y0 - s.halfAperture;
      const yTopW = s.y0 + s.halfAperture;
      const H = Math.max(1, s.scaleHeight || 11);
      const isoFracs = [0.82, 0.62, 0.44, 0.28, 0.16, 0.08];
      for (let i = 0; i < isoFracs.length; i++) {
        const dy = -H * Math.log(isoFracs[i]);
        const wy = s.yGround + dy;
        if (wy <= yBotW + 0.5 || wy >= yTopW - 0.5) continue;
        const sy = this.worldToScreen(s.x, wy).y;
        const alpha = 0.30 - i * 0.036;
        ctx.strokeStyle = isInferior
          ? `rgba(255, 184, 96, ${alpha.toFixed(3)})`
          : `rgba(126, 242, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = i < 2 ? 1.05 : 0.8;
        ctx.setLineDash([8, 5]);
        ctx.beginPath();
        ctx.moveTo(rectX + 3, sy);
        ctx.lineTo(rectX + rectW - 3, sy);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Subtle dashed open-atmosphere boundary box
      const borderCol = isSelected
        ? '#6fffe9'
        : isHovered
        ? '#9cd8ff'
        : isInferior
        ? 'rgba(255, 182, 102, 0.42)'
        : 'rgba(126, 232, 255, 0.46)';
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = isSelected ? 1.8 : 1.1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(rectX, rectY, rectW, rectH);
      ctx.setLineDash([]);

      // Glowing ground / horizon line (hot desert road vs frozen Arctic ice)
      const gndY = this.worldToScreen(s.x, Math.max(yBotW, Math.min(yTopW, s.yGround))).y;
      ctx.strokeStyle = isInferior ? '#ff9648' : '#7ef2ff';
      ctx.shadowColor = isInferior ? 'rgba(255, 136, 56, 0.7)' : 'rgba(110, 238, 255, 0.7)';
      ctx.shadowBlur = 9;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(rectX, gndY);
      ctx.lineTo(rectX + rectW, gndY);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Subtle horizon caption inside slab footer
      ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = isInferior ? 'rgba(255, 206, 148, 0.88)' : 'rgba(176, 246, 255, 0.88)';
      ctx.textAlign = 'right';
      ctx.fillText(
        isInferior ? 'HOT PAVEMENT · LOW n (INFERIOR MIRAGE)' : 'COLD ICE HORIZON · HIGH n (FATA MORGANA)',
        rectX + rectW - 6,
        gndY - 5
      );

      const dSign = s.deltaN >= 0 ? '+' : '−';
      const tag = isInferior
        ? `DESERT MIRAGE Δn=${dSign}${Math.abs(s.deltaN).toFixed(3)}`
        : `ARCTIC SUPERIOR Δn=${dSign}${Math.abs(s.deltaN).toFixed(3)}`;
      this._drawElementLabel(ctx, midX, rectY - 8, tag, isSelected, isHovered);
    }

    ctx.restore();
  }

  _drawElementLabel(ctx, x, y, text, isSelected, isHovered) {
    if (!this._pendingLabels) this._pendingLabels = [];
    this._pendingLabels.push({ x, y: Math.max(18, y), anchorY: y + 4, text, isSelected, isHovered });
  }

  _flushElementLabels(ctx) {
    if (!this._pendingLabels || !this._pendingLabels.length) return;
    ctx.save();
    const compact = this.width < 540;
    ctx.font = compact
      ? '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';

    const items = [...this._pendingLabels].sort((a, b) => a.x - b.x);
    const placed = [];
    const tierStep = compact ? 12 : 13;

    for (const item of items) {
      const w = ctx.measureText(item.text).width + 8;
      // Keep label cleanly inside canvas horizontal bounds
      const cx = Math.max(w * 0.5 + 4, Math.min(this.width - w * 0.5 - 4, item.x));
      let ly = item.y;

      for (let attempt = 0; attempt < 5; attempt++) {
        const collides = placed.some(
          (p) => Math.abs(cx - p.cx) < (w + p.w) * 0.5 && Math.abs(ly - p.y) < tierStep - 1
        );
        if (!collides) break;
        ly -= tierStep;
      }
      ly = Math.max(14, ly);

      // Subtle leader line if label was lifted cleanly above its glass edge
      if (item.y - ly >= 8) {
        ctx.strokeStyle = item.isSelected
          ? 'rgba(115, 255, 234, 0.4)'
          : 'rgba(148, 178, 214, 0.22)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(item.x, item.anchorY - 2);
        ctx.lineTo(cx, ly + 3);
        ctx.stroke();
      }

      ctx.fillStyle = item.isSelected
        ? '#73ffea'
        : item.isHovered ? '#c4e4ff' : 'rgba(156, 188, 224, 0.78)';
      ctx.fillText(item.text, cx, ly);
      placed.push({ cx, y: ly, w });
    }

    ctx.restore();
    this._pendingLabels = [];
  }

  /**
   * Dual-mode HDR Spectral Ray & Caustic Renderer:
   * - WebGL2 floating-point HDR photon density accumulator + bloom + ACES/Reinhard tone mapper
   * - Automatic zero-error Canvas2D additive HDR fallback when toggled off or unsupported
   */
  _drawRaysHDR(ctx, traceResult, state, diagnostics, isCompareHalf) {
    if (!traceResult || !traceResult.segments.length) return;

    const viewParams = {
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      offsetX: this.offsetX,
      offsetY: this.offsetY,
      scale: this.scale,
      minX: this.view.minX,
      maxX: this.view.maxX,
    };

    const hdrOptions = {
      exposure: state.hdrExposure ?? 1.0,
      toneMapMode: state.toneMapMode || 'aces',
      rayCount: state.source.rayCount || 21,
      showGhosts: state.showGhosts !== false,
      boostGhosts: Boolean(state.boostGhosts),
      isCompareHalf: Boolean(isCompareHalf),
      diagnostics,
    };

    if (state.hdrCaustics !== false && this.caustics && this.caustics.isAvailable()) {
      const rendered = this.caustics.render(traceResult, viewParams, hdrOptions);
      if (rendered) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.drawImage(this.caustics.canvas, 0, 0, this.width, this.height);
        ctx.restore();
        this.lastCausticMode = 'webgl2-hdr';
        return;
      }
    }

    this.caustics.renderFallbackCanvas2D(ctx, traceResult, viewParams, hdrOptions);
    this.lastCausticMode = state.hdrCaustics === false ? 'canvas2d-manual' : 'canvas2d-fallback';
  }

  /**
   * Project 3D out-of-plane sagittal & oblique skew-ray segments onto the bench
   * with subtle oblique depth cue (y_proj = y + z * 0.18) and T'/S' focus markers.
   */
  _drawSkewRayFan(ctx, skew3d, state) {
    const fan = skew3d.skewFan;
    if (!fan || !fan.segments || fan.segments.length === 0) return;

    const depthLift = 0.18;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.setLineDash([4, 3]);

    for (let i = 0; i < fan.segments.length; i++) {
      const seg = fan.segments[i];
      const p1 = this.worldToScreen(seg.x1, seg.y1 + seg.z1 * depthLift);
      const p2 = this.worldToScreen(seg.x2, seg.y2 + seg.z2 * depthLift);
      const zMid = 0.5 * (seg.z1 + seg.z2);
      const alpha = Math.max(0.14, Math.min(0.46, seg.intensity * (seg.isSagittal ? 0.42 : 0.26)));

      // Color-encode sagittal depth: +z cool violet-cyan, -z warm amber-rose
      ctx.strokeStyle = zMid >= 0
        ? `rgba(155, 130, 255, ${alpha.toFixed(3)})`
        : `rgba(255, 172, 102, ${alpha.toFixed(3)})`;
      ctx.lineWidth = seg.isSagittal ? 1.35 : 0.95;

      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.globalCompositeOperation = 'source-over';

    // Draw T' (Tangential) and S' (Sagittal) focus markers when off-axis astigmatism is active
    const fc = skew3d.fieldCurvature;
    if (fc && fc.valid && fc.points.length > 0) {
      const refAngle = Math.abs(state.source?.angleDeg || 0) >= 0.5
        ? Math.abs(state.source.angleDeg)
        : (skew3d.activeFieldDeg || 0);
      if (refAngle >= 1.0) {
        let bestPt = fc.points[fc.points.length - 1];
        let bestDiff = Infinity;
        for (const pt of fc.points) {
          const d = Math.abs(pt.fieldAngleDeg - refAngle);
          if (d < bestDiff) { bestDiff = d; bestPt = pt; }
        }

        const drawFocusTick = (wx, wy, label, color, yOff) => {
          const p = this.worldToScreen(wx, wy);
          if (p.x < 16 || p.x > this.width - 16) return;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - 12);
          ctx.lineTo(p.x, p.y + 12);
          ctx.stroke();

          ctx.fillStyle = color;
          ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(label, p.x, p.y + yOff);
        };

        const imgY = Math.max(-28, Math.min(28, bestPt.imageHeightMm || 0));
        drawFocusTick(bestPt.xT, imgY, `T'`, '#5ef2c8', -16);
        drawFocusTick(bestPt.xS, imgY, `S'`, '#ffbe66', 22);
      }
    }

    ctx.restore();
  }

  _drawSplitCompareOverlay(ctx, axisY, topLabel, bottomLabel, topDiag, botDiag) {
    ctx.save();
    // Crisp glowing cyan/amber split divider right along optical axis
    ctx.strokeStyle = 'rgba(120, 235, 255, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(0, axisY);
    ctx.lineTo(this.width, axisY);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawBadge = (y, text, accent, subtext) => {
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const full = `${text}  ·  ${subtext}`;
      const tw = ctx.measureText(full).width;
      const bx = 14, bw = tw + 18, bh = 22;
      ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, y, bw, bh, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillText(full, bx + 9, y + 14.5);
    };

    const topMeta = `T ${topDiag.transmissionPct.toFixed(1)}% · ΔFC ${topDiag.lcaSpanMm.toFixed(2)}mm`;
    const botMeta = `T ${botDiag.transmissionPct.toFixed(1)}% · ΔFC ${botDiag.lcaSpanMm.toFixed(2)}mm`;
    drawBadge(72, `▲ ${topLabel}`, '#5ef2c8', topMeta);
    drawBadge(this.height - 70, `▼ ${bottomLabel}`, '#ffb86b', botMeta);

    ctx.restore();
  }

  _drawSourceEmitter(ctx, source) {
    const p = this.worldToScreen(source.x, source.y);
    ctx.save();

    // Glowing collimator/emitter aperture module
    const glow = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, 20);
    glow.addColorStop(0, 'rgba(255, 252, 238, 0.92)');
    glow.addColorStop(0.4, 'rgba(130, 210, 255, 0.4)');
    glow.addColorStop(1, 'rgba(70, 140, 255, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f1726';
    ctx.strokeStyle = '#9cd8ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(p.x - 10, p.y - 12, 16, 24, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(p.x + 4, p.y, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(180, 215, 250, 0.85)';
    ctx.textAlign = 'center';
    ctx.fillText(source.type.toUpperCase(), p.x - 2, p.y - 18);
    ctx.restore();
  }

  _drawFocalAndSensorPlane(ctx, state, diagnostics) {
    const sTop = this.worldToScreen(state.sensorX, 34);
    const sBot = this.worldToScreen(state.sensorX, -34);

    ctx.save();
    // Paraxial / Best Focus indicator marker
    if (diagnostics && Number.isFinite(diagnostics.bestFocusX)) {
      const fp = this.worldToScreen(diagnostics.bestFocusX, 0);
      if (fp.x > 16 && fp.x < this.width - 16) {
        ctx.strokeStyle = 'rgba(255, 208, 102, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(fp.x, fp.y - 26);
        ctx.lineTo(fp.x, fp.y + 26);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#ffd066';
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.fillText("F'", fp.x, fp.y - 30);
      }
    }

    // Sensor CMOS plane (glowing emerald-gold vertical detector with drag tabs)
    const inFocus = diagnostics && Math.abs(diagnostics.defocusMm) < 0.8;
    const sensorCol = state.draggingKind === 'sensor'
      ? '#73ffea'
      : inFocus ? '#5ef2b6' : '#58b4ff';

    ctx.shadowColor = sensorCol;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = sensorCol;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(sTop.x, sTop.y);
    ctx.lineTo(sBot.x, sBot.y);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Machined sensor housing backing
    ctx.fillStyle = 'rgba(15, 24, 38, 0.92)';
    ctx.strokeStyle = sensorCol;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(sTop.x + 2, sTop.y, 7, sBot.y - sTop.y, 2);
    ctx.fill();
    ctx.stroke();

    // Sensor drag pill at top
    ctx.fillStyle = 'rgba(8, 13, 24, 0.9)';
    ctx.strokeStyle = sensorCol;
    ctx.beginPath();
    ctx.roundRect(sTop.x - 36, sTop.y - 24, 72, 18, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = sensorCol;
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`CMOS ${state.sensorX.toFixed(1)}`, sTop.x, sTop.y - 12);
    ctx.restore();
  }

  _drawOpticalRail(ctx, state, diagnostics) {
    const w = this.width, h = this.height;
    const railY = h - 38;

    ctx.save();
    // Dark anodized optical rail bar
    const railGrad = ctx.createLinearGradient(0, railY, 0, h);
    railGrad.addColorStop(0, '#0d1422');
    railGrad.addColorStop(1, '#070b13');
    ctx.fillStyle = railGrad;
    ctx.fillRect(0, railY, w, 38);

    ctx.strokeStyle = 'rgba(130, 175, 230, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, railY + 0.5);
    ctx.lineTo(w, railY + 0.5);
    ctx.stroke();

    // Calibrated millimeter vernier ticks
    const leftW = this.screenToWorld(0, 0).x;
    const rightW = this.screenToWorld(w, 0).x;
    const step = this.scale > 5.5 ? 2 : 5;
    const startX = Math.floor(leftW / step) * step;

    ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';

    for (let x = startX; x <= rightW; x += step) {
      const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
      if (sx < 8 || sx > w - 8) continue;
      const is20 = Math.abs(x % 20) < 1e-6;
      const is10 = Math.abs(x % 10) < 1e-6;
      const tickH = is20 ? 12 : is10 ? 8 : 4.5;

      ctx.strokeStyle = is20 ? 'rgba(165, 200, 245, 0.52)' : 'rgba(125, 160, 205, 0.25)';
      ctx.beginPath();
      ctx.moveTo(sx, railY + 1);
      ctx.lineTo(sx, railY + 1 + tickH);
      ctx.stroke();

      if (is20) {
        ctx.fillStyle = 'rgba(155, 185, 222, 0.72)';
        ctx.fillText(`${x}mm`, sx, railY + 25);
      }
    }

    // Vernier element carrier markers on rail
    for (const el of state.elements) {
      if (el.enabled === false) continue;
      const sx = this.worldToScreen(el.x, 0).x;
      if (sx < 4 || sx > w - 4) continue;
      const sel = el.id === state.selectedElementId;
      ctx.fillStyle = sel ? '#6fffe9' : 'rgba(120, 195, 255, 0.65)';
      ctx.beginPath();
      ctx.moveTo(sx, railY + 1);
      ctx.lineTo(sx - 4, railY - 5);
      ctx.lineTo(sx + 4, railY - 5);
      ctx.closePath();
      ctx.fill();
    }

    // Sensor carrier marker
    const sensorSx = this.worldToScreen(state.sensorX, 0).x;
    ctx.fillStyle = '#5ef2b6';
    ctx.beginPath();
    ctx.moveTo(sensorSx, railY + 1);
    ctx.lineTo(sensorSx - 5, railY - 6);
    ctx.lineTo(sensorSx + 5, railY - 6);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }
}

function pointInPolygon(px, py, verts) {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const xi = verts[i].x, yi = verts[i].y;
    const xj = verts[j].x, yj = verts[j].y;
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}
