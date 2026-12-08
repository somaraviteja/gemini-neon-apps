import type { BoreholeCore, StratumKey } from '../sim/types';

function drawLithologyPattern(
  ctx: CanvasRenderingContext2D,
  key: StratumKey,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  if (h < 3) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  if (key === 'granite') {
    // Crystalline mineral speckle
    for (let sy = y + 2; sy < y + h; sy += 4) {
      for (let sx = x + 3; sx < x + w - 2; sx += 5) {
        const hash = Math.sin(sx * 12.9898 + sy * 78.233) * 43758.5453;
        const frac = hash - Math.floor(hash);
        ctx.fillStyle = frac > 0.55 ? 'rgba(255,245,240,0.28)' : 'rgba(25,18,22,0.28)';
        ctx.fillRect(sx, sy, 2, 2);
      }
    }
  } else if (key === 'sandstone') {
    // Cross-bedded undulating sedimentary bands
    ctx.strokeStyle = 'rgba(72, 28, 8, 0.35)';
    ctx.lineWidth = 1;
    for (let sy = y + 3; sy < y + h; sy += 4.5) {
      ctx.beginPath();
      ctx.moveTo(x, sy);
      ctx.quadraticCurveTo(x + w * 0.5, sy + 2.2, x + w, sy - 0.5);
      ctx.stroke();
    }
  } else if (key === 'limestone') {
    // Brick-like carbonate bedding + golden fossil horizon band
    ctx.strokeStyle = 'rgba(110, 96, 70, 0.35)';
    ctx.lineWidth = 0.85;
    for (let sy = y + 4; sy < y + h; sy += 5) {
      ctx.beginPath();
      ctx.moveTo(x, sy);
      ctx.lineTo(x + w, sy);
      ctx.stroke();
    }
    if (h >= 10) {
      const fy = y + h * 0.5;
      ctx.fillStyle = 'rgba(217, 150, 42, 0.42)';
      ctx.fillRect(x, fy - 2.5, w, 5);
      // Tiny spiral ammonite glyph
      ctx.strokeStyle = 'rgba(255, 248, 220, 0.85)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x + w * 0.5, fy, 2.6, 0, Math.PI * 1.75);
      ctx.stroke();
    }
  } else if (key === 'shale') {
    // Fine horizontal fissile laminations
    ctx.strokeStyle = 'rgba(20, 28, 26, 0.4)';
    ctx.lineWidth = 0.8;
    for (let sy = y + 2; sy < y + h; sy += 2.6) {
      ctx.beginPath();
      ctx.moveTo(x, sy);
      ctx.lineTo(x + w, sy);
      ctx.stroke();
    }
  } else if (key === 'basalt') {
    // Subtle vertical columnar cooling joints
    ctx.strokeStyle = 'rgba(140, 185, 235, 0.2)';
    ctx.lineWidth = 1;
    for (let sx = x + 6; sx < x + w; sx += 7) {
      ctx.beginPath();
      ctx.moveTo(sx, y);
      ctx.lineTo(sx, y + h);
      ctx.stroke();
    }
  } else if (key === 'alluvium') {
    // Rounded fluvial pebbles
    ctx.fillStyle = 'rgba(255, 242, 200, 0.25)';
    for (let sy = y + 2; sy < y + h; sy += 4) {
      for (let sx = x + 4; sx < x + w - 3; sx += 7) {
        ctx.beginPath();
        ctx.arc(sx, sy, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

/**
 * M08 — Renders a vertical 3D-shaded cylindrical borehole geological core sample log
 * with depth ticks, textured lithology bands, fossil horizon markers, radiometric Ma ages,
 * and glowing magma / plunging-slab intercept overlays.
 */
export function renderBoreholeCoreCanvas(canvas: HTMLCanvasElement, core: BoreholeCore): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 288;
  const cssH = canvas.clientHeight || 240;
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);

  // Dark obsidian slate background
  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, cssW, cssH);

  const padT = 18;
  const padB = 12;
  const coreX = 42;
  const coreW = 46;
  const coreH = cssH - padT - padB;
  const totalDepth = Math.max(2, core.totalCoreDepthKm);
  const depthToY = (dKm: number): number => padT + (dKm / totalDepth) * coreH;

  // Depth ruler ticks along left edge
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const tickStep = totalDepth > 14 ? 4 : 3;
  for (let d = 0; d <= totalDepth + 0.1; d += tickStep) {
    const py = depthToY(Math.min(totalDepth, d));
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(coreX - 6, py);
    ctx.lineTo(coreX - 1, py);
    ctx.stroke();

    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.fillText(`${d.toFixed(0)}km`, coreX - 8, py);
  }

  // Optional submarine water column cap header
  if (core.isSubmarine) {
    ctx.fillStyle = 'rgba(14, 165, 233, 0.24)';
    ctx.fillRect(coreX, 2, coreW, padT - 3);
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'center';
    ctx.fillText(`SEA ${core.waterDepthKm.toFixed(1)}km`, coreX + coreW * 0.5, 9);
  } else {
    ctx.fillStyle = 'rgba(251, 191, 36, 0.85)';
    ctx.textAlign = 'center';
    ctx.fillText(`+${core.surfaceElevationKm.toFixed(1)}km`, coreX + coreW * 0.5, 9);
  }

  // Draw rock formation intervals inside the cylindrical core column
  for (const iv of core.intervals) {
    const y0 = depthToY(iv.depthTopKm);
    const y1 = depthToY(iv.depthBottomKm);
    const segH = Math.max(1.5, y1 - y0);

    ctx.fillStyle = iv.color;
    ctx.fillRect(coreX, y0, coreW, segH);
    drawLithologyPattern(ctx, iv.key, coreX, y0, coreW, segH);

    // Contact seam line
    ctx.strokeStyle = 'rgba(8, 10, 16, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(coreX, y1);
    ctx.lineTo(coreX + coreW, y1);
    ctx.stroke();
  }

  // Subducting cold basalt slab intercept highlight inside the core cylinder
  if (core.slabInterceptRangeKm) {
    const [d0, d1] = core.slabInterceptRangeKm;
    const sy0 = depthToY(d0);
    const sy1 = depthToY(d1);
    ctx.fillStyle = 'rgba(37, 99, 235, 0.75)';
    ctx.fillRect(coreX + 1, sy0, coreW - 2, Math.max(3, sy1 - sy0));
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(coreX + 1, sy0, coreW - 2, Math.max(3, sy1 - sy0));
  }

  // Magma chamber intercept thermal glow inside the core cylinder
  if (core.magmaInterceptDepthKm !== null) {
    const my0 = depthToY(core.magmaInterceptDepthKm);
    const my1 = padT + coreH;
    const mGrad = ctx.createLinearGradient(0, my0, 0, my1);
    mGrad.addColorStop(0, 'rgba(253, 224, 71, 0.92)');
    mGrad.addColorStop(0.3, 'rgba(255, 106, 26, 0.88)');
    mGrad.addColorStop(1, 'rgba(185, 28, 28, 0.85)');
    ctx.fillStyle = mGrad;
    ctx.fillRect(coreX + 2, my0, coreW - 4, Math.max(4, my1 - my0));
  }

  // 3D cylindrical specular & edge shading over the entire core sample column!
  const cylGrad = ctx.createLinearGradient(coreX, 0, coreX + coreW, 0);
  cylGrad.addColorStop(0, 'rgba(0, 0, 0, 0.52)');
  cylGrad.addColorStop(0.24, 'rgba(255, 255, 255, 0.16)');
  cylGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.04)');
  cylGrad.addColorStop(0.82, 'rgba(0, 0, 0, 0.25)');
  cylGrad.addColorStop(1, 'rgba(0, 0, 0, 0.58)');
  ctx.fillStyle = cylGrad;
  ctx.fillRect(coreX, padT, coreW, coreH);

  // Outer machined core tube border
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
  ctx.lineWidth = 1;
  ctx.strokeRect(coreX, padT, coreW, coreH);

  // Right-side formation annotations (non-overlapping vertical layout)
  const labelX = coreX + coreW + 10;
  let lastLabelY = padT - 12;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  for (const iv of core.intervals) {
    const midY = (depthToY(iv.depthTopKm) + depthToY(iv.depthBottomKm)) * 0.5;
    const drawY = Math.max(midY, lastLabelY + 25);
    if (drawY > cssH - 12) continue;
    lastLabelY = drawY;

    // Leader tick line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(coreX + coreW + 1, midY);
    ctx.lineTo(labelX - 2, drawY);
    ctx.stroke();

    // Formation title & radiometric age
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = '#f1f5f9';
    const shortName = iv.name.replace(' Continental Basement', '').replace(' Oceanic Crust', '');
    ctx.fillText(shortName, labelX, drawY - 4);

    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#fbbf24';
    const ageStr = `${iv.radiometricAgeMa} Ma · ${iv.thicknessKm.toFixed(1)}km`;
    ctx.fillText(ageStr, labelX, drawY + 7);
  }

  ctx.restore();
}
