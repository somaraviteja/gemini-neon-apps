import {
  BASE_DEPTH_KM,
  MAX_ELEVATION_KM,
  SEA_LEVEL_KM,
  STACKED_LAYER_COUNT,
  STRATA_META,
  type CrossSectionCompareOverlay,
  type CrossSectionProfile,
  type FoldStructureType,
  type IsostaticProfile,
  type StructuralReading,
} from '../sim/types';

export interface CrossSectionHoverOverlay {
  /** Normalized horizontal coordinate along cross-section [0..1] */
  t: number;
  reading: StructuralReading;
}

/**
 * M26 — Computes cumulative topographic peak uplift & pointwise relief delta between
 * the current cross-section profile and an earlier baseline epoch profile (e.g. 500 Ma).
 */
export function computeCrossSectionCompare(
  currentProfile: CrossSectionProfile,
  baselineProfile: CrossSectionProfile,
  currentAgeMa: number,
  baselineAgeMa: number
): CrossSectionCompareOverlay {
  const curSamples = currentProfile.samples;
  const baseSamples = baselineProfile.samples;
  const n = Math.min(curSamples.length, baseSamples.length);

  let curPeak = -Infinity;
  let basePeak = -Infinity;
  let maxLocalUplift = -Infinity;
  let deltaSum = 0;

  for (let i = 0; i < n; i++) {
    const ce = curSamples[i].elevation;
    const be = baseSamples[i].elevation;
    if (ce > curPeak) curPeak = ce;
    if (be > basePeak) basePeak = be;
    const diff = ce - be;
    if (diff > maxLocalUplift) maxLocalUplift = diff;
    deltaSum += diff;
  }

  return {
    baselineAgeMa,
    currentAgeMa,
    baselineProfile,
    deltaPeakKm: n > 0 ? curPeak - basePeak : 0,
    maxLocalUpliftKm: n > 0 ? maxLocalUplift : 0,
    meanDeltaKm: n > 0 ? deltaSum / n : 0,
  };
}

export function foldClassAccentColor(foldClass: FoldStructureType): string {
  switch (foldClass) {
    case 'Anticline Crest':
      return '#fbbf24';
    case 'Syncline Trough':
      return '#38bdf8';
    case 'Monocline Limb':
      return '#34d399';
    case 'Horizontal Strata':
      return '#94a3b8';
  }
}

/**
 * M19 — Renders a crisp, museum-grade Structural Geology Dip/Strike Compass Rosette SVG
 * displaying strike azimuth (right-hand rule), down-dip tick vector, dip-angle gauge, and fold class accent.
 */
export function renderDipStrikeCompassSvg(reading: StructuralReading, size = 48): string {
  const accent = foldClassAccentColor(reading.foldClass);
  const cx = 24;
  const cy = 24;
  const r = 19;
  const isFlat = reading.dipAngleDeg < 2.0;

  // Compass angles: 0° = North (up, -Y), 90° = East (right, +X)
  const strikeRad = (reading.strikeAzimuthDeg * Math.PI) / 180;
  const dipRad = (reading.dipDirectionDeg * Math.PI) / 180;

  const sx = Math.sin(strikeRad);
  const sy = -Math.cos(strikeRad);
  const dx = Math.sin(dipRad);
  const dy = -Math.cos(dipRad);

  // Strike line endpoints across dial
  const sLen = 13.5;
  const x1 = (cx - sx * sLen).toFixed(2);
  const y1 = (cy - sy * sLen).toFixed(2);
  const x2 = (cx + sx * sLen).toFixed(2);
  const y2 = (cy + sy * sLen).toFixed(2);

  // Dip tick length scales softly with dip angle (4.5..10.5 px) so steep vs shallow dips read instantly
  const dipLen = 4.5 + (Math.min(90, reading.dipAngleDeg) / 90) * 6.5;
  const dtx = (cx + dx * dipLen).toFixed(2);
  const dty = (cy + dy * dipLen).toFixed(2);

  // Outer dip-angle radial arc gauge (0..90° mapped onto bottom-right rim or full circle progress)
  const dipArcFrac = Math.min(1, reading.dipAngleDeg / 90);
  const circ = 2 * Math.PI * r;
  const dashLen = (circ * dipArcFrac).toFixed(2);

  const symbolSvg = isFlat
    ? `<circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="${accent}" stroke-width="1.5"/>
       <line x1="${cx - 9}" y1="${cy}" x2="${cx + 9}" y2="${cy}" stroke="${accent}" stroke-width="1.4" stroke-linecap="round"/>
       <line x1="${cx}" y1="${cy - 9}" x2="${cx}" y2="${cy + 9}" stroke="${accent}" stroke-width="1.4" stroke-linecap="round"/>`
    : `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#f8fafc" stroke-width="1.8" stroke-linecap="round"/>
       <line x1="${cx}" y1="${cy}" x2="${dtx}" y2="${dty}" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"/>
       <circle cx="${dtx}" cy="${dty}" r="2.1" fill="${accent}"/>
       <circle cx="${cx}" cy="${cy}" r="2.2" fill="#0f172a" stroke="${accent}" stroke-width="1.4"/>`;

  return `<svg viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" aria-label="Dip and Strike Compass Rosette">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="#0a1120" stroke="#334155" stroke-width="1.2"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${accent}" stroke-opacity="0.6" stroke-width="1.8" stroke-dasharray="${dashLen} ${circ.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>
    <line x1="24" y1="3.5" x2="24" y2="6.8" stroke="#fbbf24" stroke-width="1.4"/>
    <line x1="44.5" y1="24" x2="41.5" y2="24" stroke="#64748b" stroke-width="1"/>
    <line x1="24" y1="44.5" x2="24" y2="41.5" stroke="#64748b" stroke-width="1"/>
    <line x1="3.5" y1="24" x2="6.5" y2="24" stroke="#64748b" stroke-width="1"/>
    <text x="24" y="12.5" text-anchor="middle" fill="#fbbf24" font-size="6.4" font-weight="700" font-family="ui-monospace, monospace">N</text>
    ${symbolSvg}
  </svg>`;
}

/**
 * Renders a crisp, museum-grade 2D synchronized Cross-Section Stratigraphic Profile
 * & Orographic Precipitation Curve matching the active 3D Cake-Slicer cut in real time.
 */
export function renderCrossSectionCanvas(
  canvas: HTMLCanvasElement,
  profile: CrossSectionProfile,
  showOcean: boolean,
  seaLevelKm = SEA_LEVEL_KM,
  fenceIntersectT: number | null = null,
  hoverOverlay: CrossSectionHoverOverlay | null = null,
  isostasyOverlay: IsostaticProfile | null = null,
  compareOverlay: CrossSectionCompareOverlay | null = null
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 280;
  const cssH = canvas.clientHeight || 122;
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

  // Dark slate backdrop
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 28;
  const padR = 8;
  const padT = 12;
  const padB = 16;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;

  const samples = profile.samples;
  if (samples.length < 2) {
    ctx.restore();
    return;
  }

  const yToPx = (km: number): number => {
    const t = (km - BASE_DEPTH_KM) / (MAX_ELEVATION_KM - BASE_DEPTH_KM);
    return padT + plotH * (1 - Math.max(0, Math.min(1, t)));
  };
  const iToPx = (idx: number): number => padL + (idx / (samples.length - 1)) * plotW;

  // Faint horizontal depth guide lines (+6, 0 Sea Level, -6, -12 km)
  ctx.lineWidth = 0.75;
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const km of [6, 0, -6, -12]) {
    const py = yToPx(km);
    ctx.strokeStyle = km === 0 ? 'rgba(56, 189, 248, 0.35)' : 'rgba(148, 163, 184, 0.12)';
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();

    ctx.fillStyle = km === 0 ? 'rgba(125, 211, 252, 0.85)' : 'rgba(148, 163, 184, 0.55)';
    ctx.fillText(km === 0 ? '0km' : `${km > 0 ? '+' : ''}${km}`, padL - 4, py);
  }

  // Draw ocean water body first (behind/above seafloor up to dynamic seaLevelKm)
  if (showOcean) {
    const seaY = yToPx(seaLevelKm);
    const waterGrad = ctx.createLinearGradient(0, seaY, 0, yToPx(-6));
    waterGrad.addColorStop(0, 'rgba(34, 197, 220, 0.52)');
    waterGrad.addColorStop(1, 'rgba(12, 46, 102, 0.74)');
    ctx.fillStyle = waterGrad;
    ctx.beginPath();
    ctx.moveTo(iToPx(0), seaY);
    for (let i = 0; i < samples.length; i++) {
      const e = Math.min(seaLevelKm, samples[i].elevation);
      ctx.lineTo(iToPx(i), yToPx(e));
    }
    ctx.lineTo(iToPx(samples.length - 1), seaY);
    ctx.closePath();
    ctx.fill();

    if (Math.abs(seaLevelKm) > 0.005) {
      ctx.strokeStyle = seaLevelKm > 0 ? 'rgba(56, 189, 248, 0.85)' : 'rgba(186, 230, 253, 0.85)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(padL, seaY);
      ctx.lineTo(padL + plotW, seaY);
      ctx.stroke();
    }
  }

  // Draw each of the 7 stacked stratigraphic layers bottom -> top
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    ctx.fillStyle = STRATA_META[k].color;
    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const px = iToPx(i);
      const py = yToPx(samples[i].layerTops[k]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    for (let i = samples.length - 1; i >= 0; i--) {
      const px = iToPx(i);
      const bottomKm = k === 0 ? BASE_DEPTH_KM : samples[i].layerTops[k - 1];
      ctx.lineTo(px, yToPx(bottomKm));
    }
    ctx.closePath();
    ctx.fill();
  }

  // Draw subducting cold basalt slab overlay
  ctx.fillStyle = 'rgba(44, 88, 138, 0.92)';
  ctx.beginPath();
  let inSlab = false;
  let slabStart = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.slabThickness > 0.25) {
      if (!inSlab) {
        inSlab = true;
        slabStart = i;
        ctx.moveTo(iToPx(i), yToPx(s.slabTop));
      } else {
        ctx.lineTo(iToPx(i), yToPx(s.slabTop));
      }
    } else if (inSlab) {
      for (let j = i - 1; j >= slabStart; j--) {
        ctx.lineTo(iToPx(j), yToPx(samples[j].slabTop - samples[j].slabThickness));
      }
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      inSlab = false;
    }
  }
  if (inSlab) {
    for (let j = samples.length - 1; j >= slabStart; j--) {
      ctx.lineTo(iToPx(j), yToPx(samples[j].slabTop - samples[j].slabThickness));
    }
    ctx.closePath();
    ctx.fill();
  }

  // Draw glowing magma plumes intruding from mantle
  const magmaGrad = ctx.createLinearGradient(0, yToPx(3), 0, yToPx(BASE_DEPTH_KM));
  magmaGrad.addColorStop(0, 'rgba(255, 224, 102, 0.96)');
  magmaGrad.addColorStop(0.45, 'rgba(255, 106, 26, 0.92)');
  magmaGrad.addColorStop(1, 'rgba(185, 28, 28, 0.88)');
  ctx.fillStyle = magmaGrad;
  ctx.beginPath();
  let inMagma = false;
  let mStart = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.magmaTemp > 0.16 && s.magmaHeight > BASE_DEPTH_KM + 0.5) {
      const topKm = Math.min(s.elevation, s.magmaHeight);
      if (!inMagma) {
        inMagma = true;
        mStart = i;
        ctx.moveTo(iToPx(i), yToPx(topKm));
      } else {
        ctx.lineTo(iToPx(i), yToPx(topKm));
      }
    } else if (inMagma) {
      ctx.lineTo(iToPx(i - 1), yToPx(BASE_DEPTH_KM));
      ctx.lineTo(iToPx(mStart), yToPx(BASE_DEPTH_KM));
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      inMagma = false;
    }
  }
  if (inMagma) {
    ctx.lineTo(iToPx(samples.length - 1), yToPx(BASE_DEPTH_KM));
    ctx.lineTo(iToPx(mStart), yToPx(BASE_DEPTH_KM));
    ctx.closePath();
    ctx.fill();
  }

  // M24 — Airy Isostatic Moho Root & Glacial Flexure Visualizer
  if (isostasyOverlay && isostasyOverlay.samples.length === samples.length) {
    const iso = isostasyOverlay.samples;

    // 1. Subtle translucent root-keel shading between unloaded baseline Moho and Airy root curve
    ctx.fillStyle =
      isostasyOverlay.seaLevelMeters < -20
        ? 'rgba(232, 121, 249, 0.20)'
        : 'rgba(34, 211, 238, 0.16)';
    ctx.beginPath();
    for (let i = 0; i < iso.length; i++) {
      const px = iToPx(i);
      const py = yToPx(iso[i].mohoPlotKm);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    for (let i = iso.length - 1; i >= 0; i--) {
      ctx.lineTo(iToPx(i), yToPx(iso[i].baselineMohoPlotKm));
    }
    ctx.closePath();
    ctx.fill();

    // 2. Crisp dashed cyan-to-magenta Airy Isostatic Moho Root curve
    //    Magenta highlights deep mountain roots & glacial lithospheric depression;
    //    Cyan highlights buoyant oceanic crust, forebulge uplift & post-glacial rebound.
    ctx.lineWidth = 1.85;
    ctx.setLineDash([5, 3]);
    for (let i = 0; i < iso.length - 1; i++) {
      const a = iso[i];
      const b = iso[i + 1];
      const depressed = a.airyRootKm > 10 || a.reboundMeters < -120;
      const rebounding = a.reboundMeters > 35;
      ctx.strokeStyle = depressed
        ? '#e879f9'
        : rebounding
          ? '#67e8f9'
          : '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(iToPx(i), yToPx(a.mohoPlotKm));
      ctx.lineTo(iToPx(i + 1), yToPx(b.mohoPlotKm));
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // Crisp surface topographic silhouette stroke
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let i = 0; i < samples.length; i++) {
    const px = iToPx(i);
    const py = yToPx(samples[i].elevation);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // M26 — Multi-Epoch Deep-Time Split Cross-Section Comparator Overlay (500 Ma or pinned baseline)
  if (compareOverlay && compareOverlay.baselineProfile.samples.length >= 2) {
    const baseSamples = compareOverlay.baselineProfile.samples;
    const baseIToPx = (idx: number): number =>
      padL + (idx / (baseSamples.length - 1)) * plotW;

    // 1. Subtle luminous amber fill between primordial paleo-topography and modern folded terrain
    const nMin = Math.min(samples.length, baseSamples.length);
    if (nMin >= 2) {
      ctx.fillStyle = 'rgba(251, 191, 36, 0.13)';
      ctx.beginPath();
      for (let i = 0; i < nMin; i++) {
        const px = iToPx(i);
        const py = yToPx(samples[i].elevation);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = nMin - 1; i >= 0; i--) {
        ctx.lineTo(baseIToPx(i), yToPx(baseSamples[i].elevation));
      }
      ctx.closePath();
      ctx.fill();
    }

    // 2. Reference primordial sedimentary bedding horizon (Sandstone–Limestone contact layerTops[3])
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.68)';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    for (let i = 0; i < baseSamples.length; i++) {
      const px = baseIToPx(i);
      const py = yToPx(baseSamples[i].layerTops[3]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 3. Primordial paleo-topography luminous dashed amber curve
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.75;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    for (let i = 0; i < baseSamples.length; i++) {
      const px = baseIToPx(i);
      const py = yToPx(baseSamples[i].elevation);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // M11 Dual-Slice Fence Mode: mark perpendicular N–S fence intersection axis
  if (fenceIntersectT !== null) {
    const fxPx = padL + Math.max(0, Math.min(1, fenceIntersectT)) * plotW;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.88)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(fxPx, padT);
    ctx.lineTo(fxPx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#fbbf24';
    ctx.textAlign = 'center';
    ctx.fillText('B-Wall', fxPx, padT + 5);
  }

  // Overlay subtle Precipitation Rain-Shadow Curve across top sky band
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
  ctx.lineWidth = 1.25;
  ctx.setLineDash([3, 2]);
  ctx.beginPath();
  for (let i = 0; i < samples.length; i++) {
    const px = iToPx(i);
    const pFrac = Math.min(1, samples[i].precipitation / 3200);
    const py = padT + (1 - pFrac) * 24;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // M26 Compact Cumulative Uplift Pill (top-left inside plot area)
  if (compareOverlay) {
    const sign = compareOverlay.deltaPeakKm >= 0 ? '+' : '';
    const baseMa = Math.round(compareOverlay.baselineAgeMa);
    const cmpText = `ΔPeak ${sign}${compareOverlay.deltaPeakKm.toFixed(1)} km since ${baseMa} Ma`;
    ctx.font = 'bold 8.4px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(cmpText).width + 8;
    const bx = padL + 3;
    const by = padT + 2;
    ctx.fillStyle = 'rgba(10, 15, 25, 0.86)';
    ctx.fillRect(bx, by, tw, 13);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
    ctx.lineWidth = 0.85;
    ctx.strokeRect(bx, by, tw, 13);
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'left';
    ctx.fillText(cmpText, bx + 4, by + 6.8);
  }

  // M24 Compact Airy Root Pill (bottom-right above axis, non-overlapping with top-left ΔPeak)
  if (isostasyOverlay) {
    const hasGlac = Math.abs(isostasyOverlay.minReboundMeters) > 60 || isostasyOverlay.maxReboundMeters > 50;
    const rebVal =
      isostasyOverlay.seaLevelMeters < -10
        ? `${Math.round(isostasyOverlay.minReboundMeters)}m`
        : `+${Math.round(isostasyOverlay.maxReboundMeters)}m`;
    const isoText = hasGlac
      ? `Root ${isostasyOverlay.maxAiryRootKm.toFixed(0)}km · Flex ${rebVal}`
      : `Airy Root ${isostasyOverlay.maxAiryRootKm.toFixed(1)} km`;
    ctx.font = 'bold 8.3px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(isoText).width + 8;
    const bx = padL + plotW - tw - 2;
    const by = padT + plotH - 15;
    ctx.fillStyle = 'rgba(10, 15, 25, 0.86)';
    ctx.fillRect(bx, by, tw, 13);
    ctx.strokeStyle =
      isostasyOverlay.seaLevelMeters < -20
        ? 'rgba(232, 121, 249, 0.78)'
        : 'rgba(34, 211, 238, 0.75)';
    ctx.lineWidth = 0.85;
    ctx.strokeRect(bx, by, tw, 13);
    ctx.fillStyle = isostasyOverlay.seaLevelMeters < -20 ? '#f5d0fe' : '#a5f3fc';
    ctx.textAlign = 'left';
    ctx.fillText(isoText, bx + 4, by + 6.8);
  }

  // M19 Live Structural Dip/Strike Hover Crosshair & Bedding Tangent Indicator
  if (hoverOverlay) {
    const ht = Math.max(0, Math.min(1, hoverOverlay.t));
    const hx = padL + ht * plotW;
    const hy = yToPx(hoverOverlay.reading.horizonElevationKm);
    const accent = foldClassAccentColor(hoverOverlay.reading.foldClass);

    ctx.strokeStyle = 'rgba(248, 250, 252, 0.42)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw local apparent dip tangent glyph on the bedding horizon
    const sIdx = Math.min(samples.length - 1, Math.max(0, Math.round(ht * (samples.length - 1))));
    const iL = Math.max(0, sIdx - 3);
    const iR = Math.min(samples.length - 1, sIdx + 3);
    const dxPx = iToPx(iR) - iToPx(iL) || 1;
    const dyPx = yToPx(samples[iR].layerTops[3]) - yToPx(samples[iL].layerTops[3]);
    const slopeAng = Math.atan2(dyPx, dxPx);
    const segLen = 11;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(hx - Math.cos(slopeAng) * segLen, hy - Math.sin(slopeAng) * segLen);
    ctx.lineTo(hx + Math.cos(slopeAng) * segLen, hy + Math.sin(slopeAng) * segLen);
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
    ctx.fill();

    // Compact dip badge at top of crosshair
    const badgeText = `${Math.round(hoverOverlay.reading.dipAngleDeg)}° dip`;
    ctx.font = 'bold 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(badgeText).width + 8;
    const bx = Math.max(padL + 2, Math.min(padL + plotW - tw - 2, hx - tw * 0.5));
    const by = compareOverlay ? padT + 17 : padT + 1;
    ctx.fillStyle = 'rgba(10, 15, 25, 0.88)';
    ctx.fillRect(bx, by, tw, 13);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(bx, by, tw, 13);
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, bx + tw * 0.5, by + 7);
  }

  // Footer caption & legend tag
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
  ctx.textAlign = 'left';
  ctx.fillText('A', padL, cssH - 6);
  ctx.textAlign = 'right';
  ctx.fillText("A'", padL + plotW, cssH - 6);
  ctx.textAlign = 'center';
  if (isostasyOverlay && compareOverlay) {
    ctx.fillStyle = '#fde68a';
    ctx.fillText('--- 500Ma  ·  --- Airy Moho', padL + plotW * 0.5, cssH - 6);
  } else if (compareOverlay) {
    ctx.fillStyle = '#fde68a';
    ctx.fillText(`--- ${Math.round(compareOverlay.baselineAgeMa)} Ma Paleo-Topo`, padL + plotW * 0.5, cssH - 6);
  } else if (isostasyOverlay) {
    ctx.fillStyle = '#67e8f9';
    ctx.fillText('--- Airy Isostatic Moho Root', padL + plotW * 0.5, cssH - 6);
  } else {
    ctx.fillStyle = 'rgba(125, 211, 252, 0.85)';
    ctx.fillText('--- Rainfall (mm/yr)', padL + plotW * 0.5, cssH - 6);
  }

  ctx.restore();
}

