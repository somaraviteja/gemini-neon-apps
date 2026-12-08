/**
 * Photonic Bench — Dark-Room Precision Optical Bench Renderer
 *
 * Renders:
 * - Anodized optical table M6 tapped-hole grid & precision mm axis ruler
 * - Glowing additive spectral caustic light field & sensor caustic irradiance bar
 * - Refractive glass cross-sections with internal sheen & AR coating tint
 * - Interactive draggable lens elements, prisms, iris stop, and sensor plane
 * - Polychromatic ray fan with Fresnel ghost reflections & TIR highlights
 */

import { GLASS_CATALOG, sellmeierIndex } from '../sim/glass';
import { computeDoeZoneRadii, doeAbbeNumber, grinPitchMm } from '../sim/grinDoe';
import {
  BenchTraceOutput,
  DoeElement,
  getPrismVertices,
  GrinElement,
  LensElement,
  OpticalElement,
  OpticalMetrics,
  OpticalSystem,
  PrismElement,
  surfaceSag,
} from '../sim/optics';
import {
  computeElementStressField,
  evaluateBirefringenceRGB,
  PolarizationSettings,
} from '../sim/polarization';

export interface BenchTransform {
  width: number;
  height: number;
  centerZ: number;
  centerY: number;
  scale: number; // pixels per mm
  worldToScreen: (z: number, y: number) => [number, number];
  screenToWorld: (sx: number, sy: number) => [number, number];
}

export interface BenchRenderOptions {
  selectedId: string | null;
  hoveredId: string | null;
  showCaustics: boolean;
  showNormals: boolean;
  showGrid: boolean;
  pulsePhase: number;
  /** M08 progressive HDR tone-mapped stochastic caustic canvas */
  causticCanvas?: HTMLCanvasElement | null;
}

// ============================================================================
// Cached Photoelastic Stress-Birefringence Texture Generator (M10)
// ============================================================================

const stressCache = new Map<string, HTMLCanvasElement>();

function getStressOverlayCanvas(
  glassScale: number,
  pol: PolarizationSettings
): HTMLCanvasElement {
  const key = `${glassScale.toFixed(2)}|${pol.polarizerAngleDeg.toFixed(1)}|${pol.quarterWavePlate ? 1 : 0}|${pol.stressBirefringence.toFixed(2)}`;
  const cached = stressCache.get(key);
  if (cached) return cached;

  // Keep cache bounded so slider scrubbing never leaks memory
  if (stressCache.size > 24) {
    stressCache.clear();
  }

  const w = 36;
  const h = 52;
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(w, h);
  const d = img.data;

  for (let iy = 0; iy < h; iy++) {
    const v = 1 - ((iy + 0.5) / h) * 2; // +1 top .. -1 bottom
    for (let ix = 0; ix < w; ix++) {
      const u = ((ix + 0.5) / w) * 2 - 1; // -1 front .. +1 back
      const { retardanceNm, principalAxisRad } = computeElementStressField(
        u,
        v,
        glassScale,
        pol.stressBirefringence
      );
      const [r, g, b] = evaluateBirefringenceRGB(retardanceNm, principalAxisRad, pol);
      const idx = (iy * w + ix) * 4;
      d[idx] = r;
      d[idx + 1] = g;
      d[idx + 2] = b;
      // Smooth photoelastic visibility proportional to fringe brightness & stress strength
      const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      d[idx + 3] = Math.round(Math.min(235, (0.25 + luma * 0.72) * 255 * Math.max(0.25, pol.stressBirefringence)));
    }
  }
  octx.putImageData(img, 0, 0);
  stressCache.set(key, off);
  return off;
}

export function computeBenchTransform(
  system: OpticalSystem,
  width: number,
  height: number,
  panOffset: { z: number; y: number },
  zoomFactor: number
): BenchTransform {
  const [minZ, maxZ] = system.viewRangeZ;
  const spanZ = Math.max(80, maxZ - minZ);
  const baseScale = Math.min((width * 0.9) / spanZ, (height * 0.82) / 96);
  const scale = baseScale * zoomFactor;
  const centerZ = 0.5 * (minZ + maxZ) + panOffset.z;
  const centerY = panOffset.y;

  return {
    width,
    height,
    centerZ,
    centerY,
    scale,
    worldToScreen(z: number, y: number): [number, number] {
      const sx = width * 0.5 + (z - centerZ) * scale;
      const sy = height * 0.5 - (y - centerY) * scale;
      return [sx, sy];
    },
    screenToWorld(sx: number, sy: number): [number, number] {
      const z = centerZ + (sx - width * 0.5) / scale;
      const y = centerY - (sy - height * 0.5) / scale;
      return [z, y];
    },
  };
}

/**
 * Hit-tests optical bench elements (lenses, prisms, aperture stop, sensor plane)
 * in world coordinates (mm) for direct click-and-drag manipulation.
 */
export function hitTestBench(
  system: OpticalSystem,
  worldZ: number,
  worldY: number
): string | null {
  // Check sensor plane first (grab bar)
  if (Math.abs(worldZ - system.sensorZ) < 3.6 && Math.abs(worldY) <= system.sensorHalfHeight + 8) {
    return '__sensor__';
  }
  // Check aperture stop
  if (
    system.aperture.enabled &&
    Math.abs(worldZ - system.aperture.z) < 3.2 &&
    Math.abs(worldY) <= system.aperture.outerRadius + 5
  ) {
    return '__aperture__';
  }
  // Check elements (reverse order so top-most wins)
  for (let i = system.elements.length - 1; i >= 0; i--) {
    const el = system.elements[i];
    if (el.kind === 'lens') {
      const zMin = el.z - 4;
      const zMax = el.z + el.thickness + 4;
      if (worldZ >= zMin && worldZ <= zMax && Math.abs(worldY) <= el.apertureRadius + 2) {
        return el.id;
      }
    } else if (el.kind === 'grin') {
      if (worldZ >= el.z - 2 && worldZ <= el.z + el.length + 2 && Math.abs(worldY) <= el.apertureRadius + 2) {
        return el.id;
      }
    } else if (el.kind === 'doe') {
      if (worldZ >= el.z - 3.5 && worldZ <= el.z + el.thickness + 3.5 && Math.abs(worldY) <= el.apertureRadius + 2) {
        return el.id;
      }
    } else {
      const dist = Math.hypot(worldZ - el.z, worldY - el.y);
      if (dist <= el.radius * 0.95) {
        return el.id;
      }
    }
  }
  return null;
}

export function renderOpticalBench(
  ctx: CanvasRenderingContext2D,
  system: OpticalSystem,
  trace: BenchTraceOutput,
  metrics: OpticalMetrics,
  xf: BenchTransform,
  opts: BenchRenderOptions
): void {
  const { width, height, scale } = xf;

  // 1. Deep anodized optical laboratory backdrop
  const bgGrad = ctx.createRadialGradient(
    width * 0.48,
    height * 0.5,
    10,
    width * 0.48,
    height * 0.5,
    Math.max(width, height) * 0.72
  );
  bgGrad.addColorStop(0, '#0c121d');
  bgGrad.addColorStop(0.55, '#070a10');
  bgGrad.addColorStop(1, '#04060a');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Precision anodized optical table grid & M6 tapped hole dots
  if (opts.showGrid) {
    drawOpticalTableGrid(ctx, xf);
  }

  // 3. Optical axis & paraxial focal plane marker
  drawOpticalAxisAndFocus(ctx, system, metrics, xf);

  // 4. M08 High-Density Progressive HDR Stochastic Spectral Caustic Accumulation + soft halo
  if (opts.showCaustics) {
    if (opts.causticCanvas) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.92;
      ctx.drawImage(opts.causticCanvas, 0, 0, width, height);
      ctx.restore();
    } else {
      drawRayFan(ctx, trace, xf, true);
    }
  }

  // 5. Crisp primary spectral ray beams + ghost reflections + TIR sparkles
  drawRayFan(ctx, trace, xf, false, opts.showCaustics && Boolean(opts.causticCanvas));

  const pol = system.polarization?.enabled ? system.polarization : undefined;
  const activeLabelIds = new Set<string>();
  if (opts.selectedId) activeLabelIds.add(opts.selectedId);
  if (opts.hoveredId) activeLabelIds.add(opts.hoveredId);
  const labelOffsets = computeElementLabelOffsets(system.elements, xf, activeLabelIds);

  // 6. Optical elements (lenses, prisms, GRIN rods, DOE gratings + M10 stress-birefringence)
  for (const el of system.elements) {
    const isSelected = opts.selectedId === el.id;
    const isHovered = opts.hoveredId === el.id;
    const labelOffsetPx = labelOffsets.get(el.id) ?? 16;
    if (el.kind === 'lens') {
      drawLensElement(ctx, el, xf, metrics.coatingSheenRgb, isSelected, isHovered, pol, labelOffsetPx);
    } else if (el.kind === 'grin') {
      drawGrinElement(ctx, el, xf, isSelected, isHovered, labelOffsetPx);
    } else if (el.kind === 'doe') {
      drawDoeElement(ctx, el, xf, isSelected, isHovered);
    } else {
      drawPrismElement(ctx, el, xf, metrics.coatingSheenRgb, isSelected, isHovered, pol);
    }
  }

  // 6b. M10 Brewster angle zero p-reflection surface markers when polarization overlay is active
  if (pol) {
    drawBrewsterMarkers(ctx, trace, xf, pol);
  }

  // 7. Aperture stop (machined blades + f-stop readout)
  if (system.aperture.enabled) {
    drawApertureStop(
      ctx,
      system,
      metrics,
      xf,
      opts.selectedId === '__aperture__',
      opts.hoveredId === '__aperture__'
    );
  }

  // 8. Sensor / Caustic Screen + Live Spectral Caustic Intensity Histogram
  drawSensorAndCausticProfile(
    ctx,
    system,
    metrics,
    xf,
    opts.selectedId === '__sensor__',
    opts.hoveredId === '__sensor__',
    opts.pulsePhase
  );

  // 9. Source emitter indicator + M10 polarizer/QWP state reticle on left edge
  drawSourceEmitter(ctx, system, xf, scale);
}

function drawOpticalTableGrid(ctx: CanvasRenderingContext2D, xf: BenchTransform): void {
  const { width, height, scale } = xf;
  const [zLeft, yTop] = xf.screenToWorld(0, 0);
  const [zRight, yBot] = xf.screenToWorld(width, height);

  const stepMm = scale > 6 ? 10 : scale > 3 ? 20 : 25;
  const minorStep = stepMm / 2;

  // Faint millimeter grid hairlines
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.045)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const startZ = Math.floor(zLeft / stepMm) * stepMm;
  for (let z = startZ; z <= zRight; z += stepMm) {
    const [sx] = xf.worldToScreen(z, 0);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  const startY = Math.floor(yBot / stepMm) * stepMm;
  for (let y = startY; y <= yTop; y += stepMm) {
    const [, sy] = xf.worldToScreen(0, y);
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  // Machined M6 optical-breadboard hole dots
  if (scale >= 2.2) {
    ctx.fillStyle = 'rgba(145, 185, 230, 0.14)';
    const dotStep = scale > 5 ? minorStep : stepMm;
    const dz0 = Math.floor(zLeft / dotStep) * dotStep;
    const dy0 = Math.floor(yBot / dotStep) * dotStep;
    for (let z = dz0; z <= zRight; z += dotStep) {
      for (let y = dy0; y <= yTop; y += dotStep) {
        const [sx, sy] = xf.worldToScreen(z, y);
        ctx.fillRect(sx - 0.75, sy - 0.75, 1.5, 1.5);
      }
    }
  }

  // Bottom precision ruler ticks (mm)
  ctx.fillStyle = 'rgba(148, 174, 206, 0.45)';
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  for (let z = startZ; z <= zRight; z += stepMm * 2) {
    const [sx] = xf.worldToScreen(z, 0);
    if (sx < 36 || sx > width - 36) continue;
    ctx.fillStyle = 'rgba(148, 174, 206, 0.25)';
    ctx.fillRect(sx, height - 18, 1, 6);
    ctx.fillStyle = 'rgba(148, 174, 206, 0.48)';
    ctx.fillText(`${Math.round(z)}mm`, sx, height - 5);
  }
}

function drawOpticalAxisAndFocus(
  ctx: CanvasRenderingContext2D,
  system: OpticalSystem,
  metrics: OpticalMetrics,
  xf: BenchTransform
): void {
  const [, axisY] = xf.worldToScreen(0, 0);

  // Center optical axis dashed hairline
  ctx.save();
  ctx.strokeStyle = 'rgba(120, 170, 225, 0.18)';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(0, axisY);
  ctx.lineTo(xf.width, axisY);
  ctx.stroke();
  ctx.restore();

  // Paraxial Focus F' reticle if valid and visible
  if (Math.abs(metrics.eflMm) > 1 && Number.isFinite(metrics.focalPlaneZ)) {
    const [fx, fy] = xf.worldToScreen(metrics.focalPlaneZ, 0);
    const [sensorX] = xf.worldToScreen(system.sensorZ, 0);
    if (fx > 16 && fx < xf.width - 16) {
      ctx.save();
      const halfLineH = system.sensorHalfHeight * xf.scale * 0.72;
      ctx.strokeStyle = 'rgba(255, 196, 92, 0.36)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(fx, fy - halfLineH);
      ctx.lineTo(fx, fy + halfLineH);
      ctx.stroke();
      ctx.setLineDash([]);

      const th = metrics.thermalDrift;
      const hasThermal = th && th.valid && Math.abs(th.deltaTC) >= 0.5;
      const reticleColor = hasThermal
        ? th.deltaTC > 0
          ? 'rgba(255, 152, 92, 0.92)'
          : 'rgba(104, 214, 255, 0.92)'
        : 'rgba(255, 206, 112, 0.85)';

      // Focus diamond reticle
      ctx.strokeStyle = reticleColor;
      ctx.beginPath();
      ctx.moveTo(fx, fy - 5);
      ctx.lineTo(fx + 5, fy);
      ctx.lineTo(fx, fy + 5);
      ctx.lineTo(fx - 5, fy);
      ctx.closePath();
      ctx.stroke();

      // QA Fix #3 + M18: Keep F' label cleanly away from vertical SENSOR line & right canvas edge
      const nearSensor = Math.abs(fx - sensorX) < 56;
      const thermalTag = hasThermal
        ? ` · ${th.netDefocusUm >= 0 ? '+' : ''}${th.netDefocusUm.toFixed(0)}µm`
        : '';
      const fLabel = `F' ${metrics.focalPlaneZ.toFixed(1)}mm${thermalTag}`;
      ctx.fillStyle = reticleColor;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const labelW = ctx.measureText(fLabel).width;
      if (nearSensor) {
        // Prefer side away from sensor, but flip to left if it would clip the right edge
        let alignRight = fx <= sensorX;
        if (!alignRight && fx + 7 + labelW > xf.width - 10) {
          alignRight = true;
        }
        ctx.textAlign = alignRight ? 'right' : 'left';
        const labelX = alignRight
          ? Math.min(fx, sensorX) - 7
          : Math.min(xf.width - labelW - 10, fx + 7);
        const labelY = Math.min(xf.height - 32, fy + halfLineH + 13);
        ctx.fillText(fLabel, labelX, labelY);
      } else {
        ctx.textAlign = 'center';
        const clampedX = Math.max(labelW * 0.5 + 8, Math.min(xf.width - labelW * 0.5 - 8, fx));
        ctx.fillText(fLabel, clampedX, fy - halfLineH - 6);
      }
      ctx.restore();
    }
  }
}

function drawRayFan(
  ctx: CanvasRenderingContext2D,
  trace: BenchTraceOutput,
  xf: BenchTransform,
  glowPass: boolean,
  hasHdrCaustics = false
): void {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const rayDensityNorm = Math.min(1.0, 9.0 / Math.max(4, trace.rays.length / 6));
  const hdrFactor = hasHdrCaustics ? 0.56 : 1.0;

  for (const ray of trace.rays) {
    for (const seg of ray.segments) {
      const [x0, y0] = xf.worldToScreen(seg.p0.z, seg.p0.y);
      const [x1, y1] = xf.worldToScreen(seg.p1.z, seg.p1.y);
      const [r, g, b] = seg.rgb;

      if (glowPass) {
        if (seg.isGhost) continue;
        // Soft luminous volumetric caustic halo — overlapping rays naturally brighten into white-hot caustic cusps!
        const alpha = Math.min(0.22, seg.intensity * 0.085 * (0.65 + rayDensityNorm * 0.5));
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(4)})`;
        ctx.lineWidth = seg.isTir ? 9.5 : 6.2;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      } else {
        if (seg.isGhost) {
          const isStrongReflect = seg.intensity > 0.25;
          const gAlpha = isStrongReflect
            ? Math.min(0.76, seg.intensity * 0.72)
            : Math.min(0.28, seg.intensity * 0.22);
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${gAlpha.toFixed(4)})`;
          ctx.lineWidth = isStrongReflect ? 1.55 : 0.85;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        } else {
          const alpha = Math.min(
            0.82,
            seg.intensity *
              (0.28 + rayDensityNorm * 0.34) *
              (seg.isTir ? 1.35 : 1.0) *
              hdrFactor
          );
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(4)})`;
          ctx.lineWidth = seg.isTir ? 1.85 : hasHdrCaustics ? 0.95 : 1.25;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();

          // Subtle incandescent core for TIR bounces
          if (seg.isTir) {
            ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.42).toFixed(3)})`;
            ctx.lineWidth = 0.7;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
          }
        }
      }
    }
  }

  ctx.restore();
}

/**
 * Computes per-element vertical label offsets (px below bottom rim) so closely spaced
 * glass material labels (e.g. L1 N-BK7 / L2 N-SF11 in Petzval Swirl or Achromat) stagger
 * cleanly vertically instead of colliding horizontally.
 */
export function computeElementLabelOffsets(
  elements: OpticalElement[],
  xf: BenchTransform,
  activeIds?: Set<string>
): Map<string, number> {
  const offsets = new Map<string, number>();
  const items: Array<{ id: string; sx: number; baseY: number; halfW: number; hasDetail: boolean }> = [];

  for (const el of elements) {
    const hasDetail = Boolean(activeIds && activeIds.has(el.id));
    if (el.kind === 'lens') {
      const mat = GLASS_CATALOG[el.glass];
      const isAnamorphic =
        (el.front.radiusX !== undefined && el.front.radiusX !== el.front.radiusY) ||
        (el.back.radiusX !== undefined && el.back.radiusX !== el.back.radiusY);
      const text = `${mat.shortName}${isAnamorphic ? ' [CYL]' : ''}`;
      const [sx, baseY] = xf.worldToScreen(el.z + el.thickness * 0.5, -el.apertureRadius);
      items.push({ id: el.id, sx, baseY, halfW: Math.max(20, text.length * 3.1 + 5), hasDetail });
    } else if (el.kind === 'grin') {
      const [sx, baseY] = xf.worldToScreen(el.z + el.length * 0.5, -el.apertureRadius);
      items.push({ id: el.id, sx, baseY, halfW: 54, hasDetail });
    }
  }

  items.sort((a, b) => a.sx - b.sx);
  const placed: Array<{ sx: number; y: number; halfW: number }> = [];
  const tiers = [16, 29, 41, 53];

  for (const it of items) {
    let chosenOffset = tiers[0];
    for (const offset of tiers) {
      const candY = it.baseY + offset;
      const candBoxes = it.hasDetail
        ? [
            { sx: it.sx, y: candY, halfW: it.halfW },
            { sx: it.sx, y: candY + 11, halfW: Math.max(it.halfW, 48) },
          ]
        : [{ sx: it.sx, y: candY, halfW: it.halfW }];

      const collides = candBoxes.some((b) =>
        placed.some(
          (p) => Math.abs(p.y - b.y) < 11.5 && Math.abs(p.sx - b.sx) < p.halfW + b.halfW
        )
      );
      if (!collides) {
        chosenOffset = offset;
        break;
      }
      chosenOffset = offset;
    }
    offsets.set(it.id, chosenOffset);
    placed.push({ sx: it.sx, y: it.baseY + chosenOffset, halfW: it.halfW });
    if (it.hasDetail) {
      placed.push({
        sx: it.sx,
        y: it.baseY + chosenOffset + 11,
        halfW: Math.max(it.halfW, 48),
      });
    }
  }

  return offsets;
}

function drawLensElement(
  ctx: CanvasRenderingContext2D,
  lens: LensElement,
  xf: BenchTransform,
  sheenRgb: [number, number, number],
  isSelected: boolean,
  isHovered: boolean,
  pol?: PolarizationSettings,
  labelOffsetPx = 16
): void {
  const mat = GLASS_CATALOG[lens.glass];
  const samples = 44;
  const h = lens.apertureRadius;

  const frontPts: Array<[number, number]> = [];
  const backPts: Array<[number, number]> = [];

  for (let i = 0; i <= samples; i++) {
    const y = -h + (2 * h * i) / samples;
    const sF = surfaceSag(lens.front, 0, y);
    const sB = surfaceSag(lens.back, 0, y);
    const zF = lens.z + (Number.isFinite(sF) ? sF : 0);
    const zB = lens.z + lens.thickness + (Number.isFinite(sB) ? sB : 0);
    frontPts.push(xf.worldToScreen(zF, y));
    backPts.push(xf.worldToScreen(zB, y));
  }

  ctx.save();

  // Closed refractive glass polygon path
  ctx.beginPath();
  ctx.moveTo(frontPts[0][0], frontPts[0][1]);
  for (let i = 1; i < frontPts.length; i++) {
    ctx.lineTo(frontPts[i][0], frontPts[i][1]);
  }
  for (let i = backPts.length - 1; i >= 0; i--) {
    ctx.lineTo(backPts[i][0], backPts[i][1]);
  }
  ctx.closePath();

  // Glass internal refractive gradient (with vertical specular glass band)
  const [gx0, gyTop] = xf.worldToScreen(lens.z, h);
  const [gx1, gyBot] = xf.worldToScreen(lens.z + lens.thickness, -h);
  const glassGrad = ctx.createLinearGradient(gx0, gyTop, gx1, gyBot);
  const [tr, tg, tb, ta] = mat.tintRgba;
  glassGrad.addColorStop(0, `rgba(${tr}, ${tg}, ${tb}, ${(ta * 1.45).toFixed(3)})`);
  glassGrad.addColorStop(0.28, `rgba(235, 248, 255, ${(ta * 1.2).toFixed(3)})`);
  glassGrad.addColorStop(0.55, `rgba(${tr}, ${tg}, ${tb}, ${(ta * 0.72).toFixed(3)})`);
  glassGrad.addColorStop(1, `rgba(${tr}, ${tg}, ${tb}, ${(ta * 1.55).toFixed(3)})`);

  ctx.fillStyle = glassGrad;
  ctx.fill();

  // M10 Photoelastic Stress-Birefringence Michel-Lévy Rainbow Fringes clipped to lens glass
  if (pol && pol.stressBirefringence > 0.02) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of frontPts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    for (const p of backPts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const nd = sellmeierIndex(lens.glass, 587.56);
    const glassScale = 0.7 + (nd - 1.4) * 0.65;
    const stressTex = getStressOverlayCanvas(glassScale, pol);
    ctx.save();
    ctx.clip();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.82;
    ctx.drawImage(stressTex, minX, minY, Math.max(2, maxX - minX), Math.max(2, maxY - minY));
    ctx.restore();
  }

  // Rim highlight & AR coating sheen along front/back optical surfaces
  const [er, eg, eb] = mat.edgeRgb;
  const [sr, sg, sb] = sheenRgb;
  const coatWeight = lens.coatingThicknessNm > 1 ? 0.52 : 0.0;
  const rimR = Math.round(er * (1 - coatWeight) + sr * coatWeight);
  const rimG = Math.round(eg * (1 - coatWeight) + sg * coatWeight);
  const rimB = Math.round(eb * (1 - coatWeight) + sb * coatWeight);

  ctx.strokeStyle = isSelected
    ? 'rgba(90, 232, 255, 0.96)'
    : isHovered
      ? 'rgba(175, 238, 255, 0.85)'
      : `rgba(${rimR}, ${rimG}, ${rimB}, 0.62)`;
  ctx.lineWidth = isSelected ? 2.1 : isHovered ? 1.75 : 1.25;
  ctx.stroke();

  // Subtle internal glossy reflection arc near top edge
  ctx.beginPath();
  const arcStart = Math.floor(samples * 0.66);
  const arcEnd = Math.floor(samples * 0.92);
  for (let i = arcStart; i <= arcEnd; i++) {
    const px = frontPts[i][0] * 0.72 + backPts[i][0] * 0.28;
    const py = frontPts[i][1] * 0.72 + backPts[i][1] * 0.28;
    if (i === arcStart) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = `rgba(255, 255, 255, ${isSelected ? 0.34 : 0.18})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Anamorphic cylindrical badge indicator if Rx != Ry
  const isAnamorphic =
    (lens.front.radiusX !== undefined && lens.front.radiusX !== lens.front.radiusY) ||
    (lens.back.radiusX !== undefined && lens.back.radiusX !== lens.back.radiusY);

  // Machined black mount flanges at top and bottom of lens barrel
  const topLeft = frontPts[samples];
  const topRight = backPts[samples];
  const botLeft = frontPts[0];
  const botRight = backPts[0];
  ctx.fillStyle = isSelected ? 'rgba(65, 195, 235, 0.55)' : 'rgba(95, 118, 148, 0.38)';
  ctx.fillRect(Math.min(topLeft[0], topRight[0]) - 2, topLeft[1] - 5, Math.abs(topRight[0] - topLeft[0]) + 4, 4);
  ctx.fillRect(Math.min(botLeft[0], botRight[0]) - 2, botLeft[1] + 1, Math.abs(botRight[0] - botLeft[0]) + 4, 4);

  // Label beneath lens (staggered vertically when adjacent lenses are closely spaced)
  const [labelX, labelY] = xf.worldToScreen(lens.z + lens.thickness * 0.5, -h);
  if (labelOffsetPx > 18) {
    ctx.strokeStyle = isSelected ? 'rgba(102, 236, 255, 0.45)' : 'rgba(145, 178, 212, 0.28)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(labelX, labelY + 5);
    ctx.lineTo(labelX, labelY + labelOffsetPx - 9);
    ctx.stroke();
  }
  ctx.fillStyle = isSelected ? '#66ecff' : 'rgba(175, 200, 228, 0.76)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  const nd = sellmeierIndex(lens.glass, 587.56).toFixed(2);
  ctx.fillText(
    `${mat.shortName}${isAnamorphic ? ' [CYL]' : ''}`,
    labelX,
    labelY + labelOffsetPx
  );
  if (isSelected || isHovered) {
    ctx.fillStyle = 'rgba(140, 175, 210, 0.68)';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`n=${nd} · z=${lens.z.toFixed(1)}`, labelX, labelY + labelOffsetPx + 11);
  }

  ctx.restore();
}

function drawPrismElement(
  ctx: CanvasRenderingContext2D,
  prism: PrismElement,
  xf: BenchTransform,
  sheenRgb: [number, number, number],
  isSelected: boolean,
  isHovered: boolean,
  pol?: PolarizationSettings
): void {
  const mat = GLASS_CATALOG[prism.glass];
  const verts = getPrismVertices(prism).map((v) => xf.worldToScreen(v.z, v.y));

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(verts[0][0], verts[0][1]);
  for (let i = 1; i < verts.length; i++) {
    ctx.lineTo(verts[i][0], verts[i][1]);
  }
  ctx.closePath();

  const [cx, cy] = xf.worldToScreen(prism.z, prism.y);
  const rPx = prism.radius * xf.scale;
  const grad = ctx.createLinearGradient(cx - rPx, cy - rPx, cx + rPx, cy + rPx);
  const [tr, tg, tb, ta] = mat.tintRgba;
  grad.addColorStop(0, `rgba(240, 250, 255, ${(ta * 1.45).toFixed(3)})`);
  grad.addColorStop(0.45, `rgba(${tr}, ${tg}, ${tb}, ${(ta * 0.95).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${tr}, ${tg}, ${tb}, ${(ta * 1.75).toFixed(3)})`);
  ctx.fillStyle = grad;
  ctx.fill();

  // M10 Photoelastic Stress-Birefringence rainbow fringes inside prism
  if (pol && pol.stressBirefringence > 0.02) {
    const nd = sellmeierIndex(prism.glass, 587.56);
    const glassScale = 0.78 + (nd - 1.4) * 0.72;
    const stressTex = getStressOverlayCanvas(glassScale, pol);
    ctx.save();
    ctx.clip();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.85;
    ctx.drawImage(stressTex, cx - rPx, cy - rPx, rPx * 2, rPx * 2);
    ctx.restore();
  }

  const [er, eg, eb] = mat.edgeRgb;
  const [sr, sg, sb] = sheenRgb;
  const coatW = prism.coatingThicknessNm > 1 ? 0.45 : 0;
  ctx.strokeStyle = isSelected
    ? 'rgba(90, 232, 255, 0.98)'
    : isHovered
      ? 'rgba(200, 240, 255, 0.88)'
      : `rgba(${Math.round(er * (1 - coatW) + sr * coatW)}, ${Math.round(eg * (1 - coatW) + sg * coatW)}, ${Math.round(eb * (1 - coatW) + sb * coatW)}, 0.72)`;
  ctx.lineWidth = isSelected ? 2.2 : 1.45;
  ctx.stroke();

  // Center pivot crosshair
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 4, cy);
  ctx.lineTo(cx + 4, cy);
  ctx.moveTo(cx, cy - 4);
  ctx.lineTo(cx, cy + 4);
  ctx.stroke();

  ctx.fillStyle = isSelected ? '#66ecff' : 'rgba(255, 218, 150, 0.82)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${mat.shortName} Prism · ${prism.angleDeg.toFixed(0)}°`, cx, cy + rPx * 0.65 + 18);

  ctx.restore();
}

function drawGrinElement(
  ctx: CanvasRenderingContext2D,
  grin: GrinElement,
  xf: BenchTransform,
  isSelected: boolean,
  isHovered: boolean,
  labelOffsetPx = 16
): void {
  const [x0, yTop] = xf.worldToScreen(grin.z, grin.apertureRadius);
  const [x1, yBot] = xf.worldToScreen(grin.z + grin.length, -grin.apertureRadius);
  const rectW = Math.max(4, x1 - x0);
  const rectH = Math.max(4, yBot - yTop);

  ctx.save();

  // Radial parabolic/sech refractive index gradient (highest density bright emerald-cyan along axis r=0)
  const grad = ctx.createLinearGradient(x0, yTop, x0, yBot);
  grad.addColorStop(0, 'rgba(32, 84, 98, 0.16)');
  grad.addColorStop(0.24, 'rgba(65, 196, 178, 0.24)');
  grad.addColorStop(0.5, 'rgba(135, 255, 232, 0.34)');
  grad.addColorStop(0.76, 'rgba(65, 196, 178, 0.24)');
  grad.addColorStop(1, 'rgba(32, 84, 98, 0.16)');

  ctx.fillStyle = grad;
  ctx.fillRect(x0, yTop, rectW, rectH);

  // Subtle horizontal iso-index contour lines illustrating radial n(r) profile
  ctx.strokeStyle = 'rgba(115, 240, 203, 0.2)';
  ctx.lineWidth = 0.85;
  ctx.setLineDash([4, 4]);
  for (const frac of [0.22, 0.36, 0.64, 0.78]) {
    const cy = yTop + rectH * frac;
    ctx.beginPath();
    ctx.moveTo(x0 + 2, cy);
    ctx.lineTo(x1 - 2, cy);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Outer rod frame
  ctx.strokeStyle = isSelected
    ? 'rgba(115, 255, 224, 0.98)'
    : isHovered
      ? 'rgba(155, 245, 228, 0.85)'
      : 'rgba(105, 226, 198, 0.68)';
  ctx.lineWidth = isSelected ? 2.1 : 1.35;
  ctx.strokeRect(x0, yTop, rectW, rectH);

  // Machined anodized sleeve clamps at top & bottom of GRIN rod
  ctx.fillStyle = isSelected ? 'rgba(95, 235, 205, 0.55)' : 'rgba(84, 114, 134, 0.42)';
  ctx.fillRect(x0 - 2, yTop - 4.5, rectW + 4, 3.5);
  ctx.fillRect(x0 - 2, yBot + 1, rectW + 4, 3.5);

  // Label below GRIN rod
  const pitch = grinPitchMm(grin.gradientG);
  const pitchFrac = Number.isFinite(pitch) ? grin.length / pitch : 0;
  ctx.fillStyle = isSelected ? '#73f0cb' : 'rgba(138, 234, 208, 0.85)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(
    `GRIN (${grin.profile}) · ${pitchFrac.toFixed(2)}P`,
    x0 + rectW * 0.5,
    yBot + labelOffsetPx
  );
  if (isSelected || isHovered) {
    ctx.fillStyle = 'rgba(140, 195, 205, 0.7)';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`g=${grin.gradientG.toFixed(3)}/mm · L=${grin.length.toFixed(1)}`, x0 + rectW * 0.5, yBot + labelOffsetPx + 11);
  }

  ctx.restore();
}

function drawDoeElement(
  ctx: CanvasRenderingContext2D,
  doe: DoeElement,
  xf: BenchTransform,
  isSelected: boolean,
  isHovered: boolean
): void {
  const [x0, yTop] = xf.worldToScreen(doe.z, doe.apertureRadius);
  const [x1, yBot] = xf.worldToScreen(doe.z + doe.thickness, -doe.apertureRadius);
  const rectW = Math.max(4, x1 - x0);
  const rectH = Math.max(4, yBot - yTop);

  ctx.save();

  // Translucent fused-silica wafer substrate with diffractive violet-amethyst sheen
  const grad = ctx.createLinearGradient(x0, yTop, x1, yBot);
  grad.addColorStop(0, 'rgba(182, 132, 255, 0.28)');
  grad.addColorStop(0.5, 'rgba(225, 205, 255, 0.16)');
  grad.addColorStop(1, 'rgba(165, 118, 245, 0.30)');
  ctx.fillStyle = grad;
  ctx.fillRect(x0, yTop, rectW, rectH);

  // Authentic Fresnel kinoform sawtooth micro-relief teeth along the diffractive back surface
  const zoneRadii = computeDoeZoneRadii(doe, 12);
  const toothDepthPx = Math.max(2.2, Math.min(5.2, xf.scale * 0.75));
  ctx.strokeStyle = isSelected ? '#e8ccff' : 'rgba(218, 172, 255, 0.92)';
  ctx.lineWidth = isSelected ? 1.55 : 1.15;
  ctx.beginPath();
  for (const sign of [-1, 1]) {
    let prevR = 0;
    for (const rk of zoneRadii) {
      const [, sy0] = xf.worldToScreen(doe.z + doe.thickness, sign * prevR);
      const [, sy1] = xf.worldToScreen(doe.z + doe.thickness, sign * rk);
      ctx.moveTo(x1, sy0);
      ctx.lineTo(x1 + toothDepthPx, sy1);
      ctx.lineTo(x1, sy1);
      prevR = rk;
    }
  }
  ctx.stroke();

  // Substrate border
  ctx.strokeStyle = isSelected
    ? 'rgba(224, 180, 255, 0.98)'
    : isHovered
      ? 'rgba(232, 202, 255, 0.88)'
      : 'rgba(196, 148, 255, 0.72)';
  ctx.lineWidth = isSelected ? 2.0 : 1.3;
  ctx.strokeRect(x0, yTop, rectW, rectH);

  // Mount rings
  ctx.fillStyle = isSelected ? 'rgba(205, 155, 255, 0.6)' : 'rgba(128, 108, 158, 0.45)';
  ctx.fillRect(x0 - 2, yTop - 4.5, rectW + 5, 3.5);
  ctx.fillRect(x0 - 2, yBot + 1, rectW + 5, 3.5);

  // Label cleanly above DOE top mount so it never collides with adjacent lens labels below
  ctx.fillStyle = isSelected ? '#e4c4ff' : 'rgba(212, 174, 255, 0.88)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(
    `DOE f₀=${doe.designFocalLengthMm.toFixed(0)}mm`,
    x0 + rectW * 0.5,
    yTop - 10
  );
  if (isSelected || isHovered) {
    ctx.fillStyle = 'rgba(186, 162, 224, 0.78)';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`m=${doe.diffractionOrder >= 0 ? '+' : ''}${doe.diffractionOrder} · Vd=${doeAbbeNumber().toFixed(2)}`, x0 + rectW * 0.5, yTop - 21);
  }

  ctx.restore();
}

/**
 * Draws crisp Brewster-angle markers (θ_B, Rp≈0) wherever rays strike dielectric surfaces
 * near Brewster's angle while Polarization Overlay is active (spatially deduplicated).
 */
function drawBrewsterMarkers(
  ctx: CanvasRenderingContext2D,
  trace: BenchTraceOutput,
  xf: BenchTransform,
  pol: PolarizationSettings
): void {
  const placed: Array<[number, number]> = [];
  const isPPol =
    !pol.quarterWavePlate &&
    Math.abs(Math.sin((pol.polarizerAngleDeg * Math.PI) / 180)) < 0.25;

  ctx.save();
  ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  for (const ray of trace.rays) {
    if (!ray.brewsterHits) continue;
    for (const hit of ray.brewsterHits) {
      const [sx, sy] = xf.worldToScreen(hit.z, hit.y);
      if (sx < 14 || sx > xf.width - 96 || sy < 14 || sy > xf.height - 14) continue;
      if (placed.some(([px, py]) => Math.hypot(px - sx, py - sy) < 68)) continue;
      placed.push([sx, sy]);
      if (placed.length > 2) break;

      ctx.strokeStyle = isPPol ? 'rgba(115, 240, 203, 0.96)' : 'rgba(255, 198, 98, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.stroke();

      const label = isPPol
        ? `θB ${hit.angleDeg.toFixed(0)}° (Rp=0)`
        : `θB ${hit.angleDeg.toFixed(0)}°`;
      const tw = ctx.measureText(label).width;
      const bx = sx + 9;
      const by = sy - 7;
      ctx.fillStyle = 'rgba(6, 10, 18, 0.84)';
      ctx.fillRect(bx - 3, by, tw + 6, 13);
      ctx.strokeStyle = isPPol ? 'rgba(115, 240, 203, 0.45)' : 'rgba(255, 198, 98, 0.45)';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(bx - 3, by, tw + 6, 13);

      ctx.fillStyle = isPPol ? '#73f0cb' : '#ffce70';
      ctx.textAlign = 'left';
      ctx.fillText(label, bx, sy + 2.5);
    }
    if (placed.length >= 2) break;
  }
  ctx.restore();
}

function drawApertureStop(
  ctx: CanvasRenderingContext2D,
  system: OpticalSystem,
  metrics: OpticalMetrics,
  xf: BenchTransform,
  isSelected: boolean,
  isHovered: boolean
): void {
  const ap = system.aperture;
  const [sx, yTopOut] = xf.worldToScreen(ap.z, ap.outerRadius);
  const [, yTopIn] = xf.worldToScreen(ap.z, ap.radius);
  const [, yBotIn] = xf.worldToScreen(ap.z, -ap.radius);
  const [, yBotOut] = xf.worldToScreen(ap.z, -ap.outerRadius);

  ctx.save();
  const bladeColor = isSelected
    ? '#66ecff'
    : isHovered
      ? '#b7d4ef'
      : '#6e8199';

  ctx.strokeStyle = bladeColor;
  ctx.lineWidth = isSelected ? 3.2 : 2.6;
  ctx.lineCap = 'butt';

  // Upper & lower iris blades
  ctx.beginPath();
  ctx.moveTo(sx, yTopOut);
  ctx.lineTo(sx, yTopIn);
  ctx.moveTo(sx, yBotIn);
  ctx.lineTo(sx, yBotOut);
  ctx.stroke();

  // Precision knife-edge inward ticks
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(sx - 4, yTopIn);
  ctx.lineTo(sx + 4, yTopIn);
  ctx.moveTo(sx - 4, yBotIn);
  ctx.lineTo(sx + 4, yBotIn);
  ctx.stroke();

  // Label above stop
  ctx.fillStyle = isSelected ? '#66ecff' : 'rgba(165, 192, 222, 0.78)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`f/${metrics.fNumber.toFixed(1)} (${ap.blades}b)`, sx, yTopOut - 7);
  ctx.restore();
}

function drawSensorAndCausticProfile(
  ctx: CanvasRenderingContext2D,
  system: OpticalSystem,
  metrics: OpticalMetrics,
  xf: BenchTransform,
  isSelected: boolean,
  isHovered: boolean,
  pulsePhase: number
): void {
  const [sx, syTop] = xf.worldToScreen(system.sensorZ, system.sensorHalfHeight);
  const [, syBot] = xf.worldToScreen(system.sensorZ, -system.sensorHalfHeight);

  ctx.save();

  // Machined CMOS sensor backplane housing
  ctx.fillStyle = isSelected ? 'rgba(60, 210, 255, 0.28)' : 'rgba(26, 38, 56, 0.9)';
  ctx.strokeStyle = isSelected
    ? '#66ecff'
    : isHovered
      ? '#9edbff'
      : 'rgba(130, 175, 220, 0.65)';
  ctx.lineWidth = isSelected ? 2 : 1.3;
  ctx.fillRect(sx, syTop, 5, syBot - syTop);
  ctx.strokeRect(sx, syTop, 5, syBot - syTop);

  // Real-Time Spectral Caustic Intensity Histogram right behind the sensor plane!
  const bins = metrics.sensorCausticBins;
  const buf = metrics.sensorCausticRGB;
  let peak = 1e-4;
  for (let i = 0; i < bins; i++) {
    const luma = buf[i * 3] + buf[i * 3 + 1] + buf[i * 3 + 2];
    if (luma > peak) peak = luma;
  }

  const maxBarW = Math.min(42, Math.max(18, xf.width - sx - 18));
  const stepPx = (syBot - syTop) / bins;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const shimmer = 0.94 + 0.06 * Math.sin(pulsePhase * 2.2);

  for (let i = 0; i < bins; i++) {
    const r = buf[i * 3];
    const g = buf[i * 3 + 1];
    const b = buf[i * 3 + 2];
    const mag = r + g + b;
    if (mag < peak * 0.008) continue;

    const normMag = Math.pow(mag / peak, 0.62) * shimmer;
    const barW = normMag * maxBarW;
    // Note: bin 0 corresponds to -sensorHalfHeight (bottom = syBot), bin N-1 to +sensorHalfHeight (top = syTop)
    const yCenter = syBot - (i + 0.5) * stepPx;

    const cPeak = Math.max(r, g, b, 1e-5);
    const cr = Math.min(255, Math.round((r / cPeak) * 255));
    const cg = Math.min(255, Math.round((g / cPeak) * 255));
    const cb = Math.min(255, Math.round((b / cPeak) * 255));

    // Glowing caustic hit strip on sensor face
    ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(0.3 + normMag * 0.7).toFixed(3)})`;
    ctx.fillRect(sx - 2, yCenter - stepPx * 0.6, 4, stepPx * 1.25);

    // Outward caustic intensity flare bar
    const barGrad = ctx.createLinearGradient(sx + 6, yCenter, sx + 6 + barW, yCenter);
    barGrad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${(0.72 * normMag).toFixed(3)})`);
    barGrad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    ctx.fillStyle = barGrad;
    ctx.fillRect(sx + 6, yCenter - stepPx * 0.65, barW, stepPx * 1.35);
  }
  ctx.restore();

  // Sensor readout label
  ctx.fillStyle = isSelected ? '#66ecff' : 'rgba(185, 215, 245, 0.85)';
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`SENSOR`, sx + 2, syTop - 16);
  ctx.fillStyle = 'rgba(145, 180, 215, 0.65)';
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`z=${system.sensorZ.toFixed(1)}mm`, sx + 2, syTop - 5);

  ctx.restore();
}

function drawSourceEmitter(
  ctx: CanvasRenderingContext2D,
  system: OpticalSystem,
  xf: BenchTransform,
  scale: number
): void {
  const [sx, sy] = xf.worldToScreen(system.sourceZ, 0);
  if (sx < -20 || sx > xf.width + 20) return;

  const hPx = Math.max(12, system.beamHalfHeight * scale);
  ctx.save();
  const grad = ctx.createLinearGradient(sx - 6, sy, sx + 8, sy);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.05)');
  grad.addColorStop(0.5, 'rgba(210, 238, 255, 0.65)');
  grad.addColorStop(1, 'rgba(210, 238, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(sx - 4, sy - hPx, 10, hPx * 2);

  ctx.fillStyle = 'rgba(165, 198, 230, 0.62)';
  ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(
    `${system.sourceMode === 'point' ? 'POINT' : system.sourceMode === 'dual-field' ? 'DUAL FIELD' : 'COLLIMATED'} · ${system.sourceAngleDeg.toFixed(1)}°`,
    Math.max(10, sx - 2),
    sy - hPx - 8
  );

  // M10 Polarizer + QWP orientation reticle below emitter when active
  const pol = system.polarization;
  if (pol?.enabled) {
    const px = Math.max(22, sx + 10);
    const py = Math.min(xf.height - 46, sy + hPx + 20);
    const r = 9;
    ctx.strokeStyle = pol.quarterWavePlate
      ? 'rgba(204, 150, 255, 0.9)'
      : 'rgba(115, 240, 203, 0.9)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.stroke();

    if (pol.quarterWavePlate) {
      // Circular polarization spiral arrow cue
      ctx.beginPath();
      ctx.arc(px, py, r * 0.52, -Math.PI * 0.75, Math.PI * 0.65);
      ctx.stroke();
    } else {
      const rad = (pol.polarizerAngleDeg * Math.PI) / 180;
      const dx = Math.sin(rad) * (r - 2);
      const dy = Math.cos(rad) * (r - 2);
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    }

    const modeTag = pol.quarterWavePlate
      ? 'QWP CIRC'
      : Math.abs(pol.polarizerAngleDeg % 180) < 5
        ? '0° p-POL'
        : Math.abs((pol.polarizerAngleDeg % 180) - 90) < 5
          ? '90° s-POL'
          : `${pol.polarizerAngleDeg.toFixed(0)}° LIN`;
    ctx.fillStyle = pol.quarterWavePlate ? '#d6a4ff' : '#73f0cb';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`POL ${modeTag}`, px + r + 5, py + 3);
  }
  ctx.restore();
}
