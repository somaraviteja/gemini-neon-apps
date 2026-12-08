/**
 * Photonic Bench — Interactive Schott Glass Map (V_d vs. n_d) Visual Selector (M23)
 *
 * Plots the catalog optical glasses on a standard inverted-Abbe-number Schott diagram
 * (high V_d crowns on the left, low V_d dense flints on the right; low n_d bottom to
 * high n_d top), highlighting the Normal Glass Line and anomalous partial-dispersion
 * CaF2 Fluorite. Clicking any plotted glass live-assigns it to the selected element.
 */

import {
  abbeNumber,
  GLASS_CATALOG,
  GlassId,
  SELECTABLE_GLASSES,
  sellmeierIndex,
} from '../sim/glass';

export interface GlassMapPoint {
  id: GlassId;
  name: string;
  shortName: string;
  category: string;
  nd: number;
  vd: number;
  isAnomalous: boolean;
  edgeRgb: [number, number, number];
}

export interface GlassMapBounds {
  vdMin: number;
  vdMax: number;
  ndMin: number;
  ndMax: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
}

export const GLASS_MAP_BOUNDS: GlassMapBounds = {
  vdMin: 18,
  vdMax: 102,
  ndMin: 1.36,
  ndMax: 2.52,
  padL: 26,
  padR: 9,
  padT: 16,
  padB: 17,
};

/** Classic Schott Normal Glass Line locus (V_d, n_d) from Borosilicate Crown to Dense Flint */
export const NORMAL_GLASS_LINE: ReadonlyArray<[number, number]> = [
  [70, 1.48],
  [64.2, 1.517],
  [55, 1.585],
  [44, 1.66],
  [34, 1.74],
  [25.5, 1.81],
];

let cachedPoints: GlassMapPoint[] | null = null;

/**
 * Returns the physical (n_d, V_d) catalog coordinates for all selectable optical glasses.
 */
export function getGlassMapPoints(): GlassMapPoint[] {
  if (cachedPoints) return cachedPoints;
  cachedPoints = SELECTABLE_GLASSES.map((id) => {
    const mat = GLASS_CATALOG[id];
    const nd = sellmeierIndex(id, 587.56);
    const vd = abbeNumber(id);
    return {
      id,
      name: mat.name,
      shortName: mat.shortName,
      category: mat.category,
      nd,
      vd,
      isAnomalous: id === 'CaF2',
      edgeRgb: mat.edgeRgb,
    };
  });
  return cachedPoints;
}

/**
 * Projects a glass's optical coordinates (n_d, V_d) into canvas pixel space.
 * Standard Schott convention: X decreases with V_d (inverted Abbe axis), Y increases upward with n_d.
 */
export function projectGlassToCanvas(
  nd: number,
  vd: number,
  width: number,
  height: number
): { x: number; y: number } {
  const b = GLASS_MAP_BOUNDS;
  const pw = Math.max(10, width - b.padL - b.padR);
  const ph = Math.max(10, height - b.padT - b.padB);
  const xFrac = (b.vdMax - vd) / (b.vdMax - b.vdMin);
  const yFrac = (nd - b.ndMin) / (b.ndMax - b.ndMin);
  return {
    x: b.padL + xFrac * pw,
    y: b.padT + (1 - yFrac) * ph,
  };
}

/**
 * Hit-tests a pointer position (sx, sy) against all glass dots on the Schott Glass Map,
 * returning the nearest GlassId within `maxDistPx` (default 15 px) or null.
 */
export function hitTestGlassMap(
  sx: number,
  sy: number,
  width: number,
  height: number,
  maxDistPx = 15
): GlassId | null {
  const pts = getGlassMapPoints();
  let bestId: GlassId | null = null;
  let bestDistSq = maxDistPx * maxDistPx;
  for (const pt of pts) {
    const pos = projectGlassToCanvas(pt.nd, pt.vd, width, height);
    const dx = sx - pos.x;
    const dy = sy - pos.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      bestId = pt.id;
    }
  }
  return bestId;
}

// Per-glass label offsets to ensure zero label collisions across the compact inspector canvas
const LABEL_OFFSETS: Record<string, { dx: number; dy: number; align: CanvasTextAlign }> = {
  CaF2: { dx: 6, dy: -6, align: 'left' },
  FUSED_SILICA: { dx: -6, dy: -6, align: 'right' },
  'N-BK7': { dx: 6, dy: -5, align: 'left' },
  'N-LASF9': { dx: -7, dy: -5, align: 'right' },
  'N-SF11': { dx: -7, dy: 8, align: 'right' },
  DIAMOND: { dx: 7, dy: 3, align: 'left' },
};

/**
 * Renders the interactive Schott Glass Map (inverted V_d vs. n_d) into a HiDPI canvas.
 */
export function renderGlassMap(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  selectedGlass: GlassId,
  hoveredGlass: GlassId | null = null
): void {
  const b = GLASS_MAP_BOUNDS;
  const pw = Math.max(10, w - b.padL - b.padR);
  const ph = Math.max(10, h - b.padT - b.padB);

  ctx.clearRect(0, 0, w, h);

  // Deep obsidian instrument plate background
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  // Subtle Crown (Vd >= 50) vs Flint (Vd < 50) zone tint
  const crownFlintX = projectGlassToCanvas(1.5, 50, w, h).x;
  ctx.fillStyle = 'rgba(92, 230, 255, 0.035)';
  ctx.fillRect(b.padL, b.padT, Math.max(0, crownFlintX - b.padL), ph);
  ctx.fillStyle = 'rgba(255, 190, 92, 0.035)';
  ctx.fillRect(crownFlintX, b.padT, Math.max(0, b.padL + pw - crownFlintX), ph);

  // Horizontal refractive index grid lines (1.5, 1.8, 2.1, 2.4)
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.12)';
  ctx.lineWidth = 1;
  ctx.font = '7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(138, 168, 200, 0.62)';
  ctx.textAlign = 'right';
  for (const ndTick of [1.5, 1.8, 2.1, 2.4]) {
    const py = projectGlassToCanvas(ndTick, 50, w, h).y;
    ctx.beginPath();
    ctx.moveTo(b.padL, py);
    ctx.lineTo(b.padL + pw, py);
    ctx.stroke();
    ctx.fillText(ndTick.toFixed(1), b.padL - 3, py + 2.5);
  }

  // Vertical inverted Abbe number grid lines (90, 70, 50, 30)
  ctx.textAlign = 'center';
  for (const vdTick of [90, 70, 50, 30]) {
    const px = projectGlassToCanvas(1.5, vdTick, w, h).x;
    ctx.strokeStyle =
      vdTick === 50 ? 'rgba(130, 185, 240, 0.24)' : 'rgba(130, 175, 225, 0.11)';
    ctx.beginPath();
    ctx.moveTo(px, b.padT);
    ctx.lineTo(px, b.padT + ph);
    ctx.stroke();
    ctx.fillStyle = 'rgba(138, 168, 200, 0.62)';
    ctx.fillText(`${vdTick}`, px, h - 4);
  }

  // Subtle Crown / Flint region tags inside plot
  ctx.font = '600 7px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(92, 230, 255, 0.34)';
  ctx.textAlign = 'left';
  ctx.fillText('CROWN', b.padL + 3, b.padT + 9);
  ctx.fillStyle = 'rgba(255, 190, 92, 0.36)';
  ctx.textAlign = 'right';
  ctx.fillText('FLINT', b.padL + pw - 3, b.padT + 9);

  // Normal Glass Line (dashed reference curve)
  ctx.save();
  ctx.beginPath();
  NORMAL_GLASS_LINE.forEach(([vd, nd], idx) => {
    const p = projectGlassToCanvas(nd, vd, w, h);
    if (idx === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.strokeStyle = 'rgba(170, 204, 240, 0.42)';
  ctx.lineWidth = 1.15;
  ctx.setLineDash([3, 3]);
  ctx.stroke();
  ctx.restore();

  // Subtle Normal Line caption
  const nlMid = projectGlassToCanvas(1.62, 50, w, h);
  ctx.save();
  ctx.font = '7px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(155, 188, 220, 0.5)';
  ctx.textAlign = 'center';
  ctx.fillText('Normal Line', nlMid.x - 4, nlMid.y - 7);
  ctx.restore();

  // Plot all catalog glass nodes
  const pts = getGlassMapPoints();
  for (const pt of pts) {
    const pos = projectGlassToCanvas(pt.nd, pt.vd, w, h);
    const isSel = pt.id === selectedGlass;
    const isHov = pt.id === hoveredGlass;
    const [r, g, bl] = pt.edgeRgb;

    // Highlight Anomalous Partial Dispersion Fluorite (CaF2) with a subtle mint aura
    if (pt.isAnomalous) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(115, 240, 203, 0.13)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(115, 240, 203, 0.48)';
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2, 2]);
      ctx.stroke();
      ctx.restore();
    }

    // Active selection crosshair guides
    if (isSel) {
      ctx.save();
      ctx.strokeStyle = 'rgba(92, 230, 255, 0.28)';
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(b.padL, pos.y);
      ctx.lineTo(pos.x, pos.y);
      ctx.moveTo(pos.x, pos.y);
      ctx.lineTo(pos.x, b.padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    // Outer glow ring for selected or hovered dot
    if (isSel || isHov) {
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isSel ? 7.2 : 6.2, 0, Math.PI * 2);
      ctx.strokeStyle = isSel ? '#5ce6ff' : 'rgba(255, 224, 140, 0.85)';
      ctx.lineWidth = isSel ? 1.5 : 1.1;
      ctx.stroke();
    }

    // Glass node dot
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, isSel ? 4.2 : isHov ? 3.8 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgb(${r}, ${g}, ${bl})`;
    ctx.fill();
    ctx.strokeStyle = '#05080f';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Non-overlapping glass label
    const off = LABEL_OFFSETS[pt.id] ?? { dx: 6, dy: -4, align: 'left' as CanvasTextAlign };
    ctx.font = isSel
      ? '700 8px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '500 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = isSel
      ? '#e8fbff'
      : pt.isAnomalous
        ? '#8ff7d8'
        : 'rgba(182, 208, 236, 0.82)';
    ctx.textAlign = off.align;
    ctx.fillText(pt.shortName, pos.x + off.dx, pos.y + off.dy);
  }

  // Border frame around plot region
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.18)';
  ctx.lineWidth = 1;
  ctx.strokeRect(b.padL, b.padT, pw, ph);

  // Compact header: left = SCHOTT MAP (n_d vs V_d), right = hovered or selected glass readout
  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(165, 198, 232, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText('SCHOTT MAP (nd·Vd)', 6, 10.5);

  const activeId = hoveredGlass ?? selectedGlass;
  const activePt = pts.find((p) => p.id === activeId);
  if (activePt) {
    ctx.textAlign = 'right';
    ctx.fillStyle = hoveredGlass ? '#ffcf70' : '#5ce6ff';
    ctx.fillText(
      `${activePt.shortName} ${activePt.nd.toFixed(2)}/${activePt.vd.toFixed(0)}`,
      w - 6,
      10.5
    );
  }

  // Axis captions
  ctx.font = '7px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(130, 164, 198, 0.54)';
  ctx.textAlign = 'left';
  ctx.fillText('← Vd', b.padL + 1, h - 4);
}
