import {
  BASE_DEPTH_KM,
  MAGMA_LEGEND_META,
  MAX_ELEVATION_KM,
  STACKED_LAYER_COUNT,
  STRATA_META,
  type CrossSectionProfile,
  type FossilSite,
  type GeologicalEpoch,
  type PresetConfig,
  type SliceConfig,
} from '../sim/types';

export interface SvgPlateOptions {
  preset: PresetConfig;
  epoch: GeologicalEpoch;
  ageMa: number;
  seed: number;
  profile: CrossSectionProfile;
  slice: SliceConfig;
  showOcean: boolean;
  seaLevelMeters: number;
  verticalExaggeration: number;
  fossilSites?: FossilSite[];
  domainWidthKm?: number;
}

export interface SnapshotWatermarkOptions {
  presetName: string;
  presetSubtitle: string;
  epochName: string;
  ageMa: number;
  seed: number;
  seaLevelMeters: number;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function describeSliceLabel(slice: SliceConfig): string {
  if (slice.mode === 'x') return `X-Cut (${Math.round(slice.position * 100)}%)`;
  if (slice.mode === 'z') return `Z-Cut (${Math.round(slice.position * 100)}%)`;
  if (slice.mode === 'azimuth') return `Azimuth ${Math.round(slice.azimuthDeg)}° (${Math.round(slice.position * 100)}%)`;
  if (slice.mode === 'corner') {
    return `Corner Wedge (${Math.round(slice.cornerX * 100)}%, ${Math.round(slice.cornerZ * 100)}%)`;
  }
  if (slice.mode === 'fence') {
    return `Fence E–W Wall (Z ${Math.round(slice.cornerZ * 100)}%)`;
  }
  return 'Full Regional Section';
}

/**
 * M17 — Generates a publication-ready, museum-grade standalone Vector SVG Geological Cross-Section Plate
 * complete with title, epoch (Ma), elevation/depth axis ticks, folded stratigraphic layers, magma/slab
 * contours, dashed rainfall curve, sea-level datum, fossil markers, and full lithology legend.
 */
export function generateCrossSectionSvgPlate(opts: SvgPlateOptions): string {
  const {
    preset,
    epoch,
    ageMa,
    seed,
    profile,
    slice,
    showOcean,
    seaLevelMeters,
    verticalExaggeration,
    fossilSites = [],
    domainWidthKm = 400,
  } = opts;

  const W = 1200;
  const H = 740;
  const padL = 82;
  const padR = 76;
  const padT = 116;
  const plotH = 420;
  const plotW = W - padL - padR;
  const plotBottom = padT + plotH;

  const seaLevelKm = seaLevelMeters / 1000;
  const samples = profile.samples;
  const n = samples.length;

  const yToPx = (km: number): number => {
    const frac = (km - BASE_DEPTH_KM) / (MAX_ELEVATION_KM - BASE_DEPTH_KM);
    return padT + plotH * (1 - Math.max(0, Math.min(1, frac)));
  };
  const iToPx = (idx: number): number =>
    n <= 1 ? padL : padL + (idx / (n - 1)) * plotW;

  const ageRounded = Math.round(ageMa);
  const ageLabel = ageRounded === 0 ? '0 Ma (Present)' : `${ageRounded} Ma`;
  const sliceDesc = describeSliceLabel(slice);
  const sectionLenKm = Math.round(profile.lengthNorm * (domainWidthKm * 0.5));

  const parts: string[] = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeXml(`Strata 4D Geological Cross-Section Plate — ${preset.name}`)}">`
  );

  // Definitions: gradients, lithology patterns, and plot clip-path
  parts.push(`<defs>`);
  parts.push(
    `<linearGradient id="plateBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0a101d"/><stop offset="100%" stop-color="#060a13"/></linearGradient>`
  );
  parts.push(
    `<linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0e1a30"/><stop offset="100%" stop-color="#09101f"/></linearGradient>`
  );
  parts.push(
    `<linearGradient id="oceanGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#22d3ee" stop-opacity="0.56"/><stop offset="100%" stop-color="#0c3a7a" stop-opacity="0.84"/></linearGradient>`
  );
  parts.push(
    `<linearGradient id="magmaGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fde047" stop-opacity="0.96"/><stop offset="45%" stop-color="#ff6a1a" stop-opacity="0.94"/><stop offset="100%" stop-color="#b91c1c" stop-opacity="0.92"/></linearGradient>`
  );
  // Geological lithology patterns (USGS-inspired subtle overlays)
  parts.push(
    `<pattern id="pat-limestone" width="18" height="10" patternUnits="userSpaceOnUse"><path d="M0 5H18M9 0V5M0 5V10M18 5V10" stroke="#1e293b" stroke-opacity="0.24" stroke-width="0.8" fill="none"/></pattern>`
  );
  parts.push(
    `<pattern id="pat-sandstone" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="0.8" fill="#1e293b" fill-opacity="0.28"/><circle cx="9" cy="8" r="0.8" fill="#1e293b" fill-opacity="0.28"/><circle cx="7" cy="2" r="0.6" fill="#fef3c7" fill-opacity="0.22"/></pattern>`
  );
  parts.push(
    `<pattern id="pat-granite" width="14" height="14" patternUnits="userSpaceOnUse"><path d="M3 5h4M5 3v4M10 11h3M11.5 9.5v3" stroke="#0f172a" stroke-opacity="0.26" stroke-width="0.9" fill="none"/></pattern>`
  );
  parts.push(
    `<pattern id="pat-shale" width="16" height="8" patternUnits="userSpaceOnUse"><path d="M2 3h5M10 6h5" stroke="#0f172a" stroke-opacity="0.28" stroke-width="0.9" fill="none"/></pattern>`
  );
  parts.push(
    `<clipPath id="plotClip"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}"/></clipPath>`
  );
  parts.push(`</defs>`);

  // Outer museum plate background & cartographic double frame
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#plateBg)"/>`);
  parts.push(
    `<rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="8" fill="none" stroke="#334155" stroke-width="1.2"/>`
  );
  parts.push(
    `<rect x="19" y="19" width="${W - 38}" height="${H - 38}" rx="6" fill="none" stroke="#1e293b" stroke-width="0.8"/>`
  );

  // Header block: Title, Subtitle, Epoch & Metadata
  parts.push(`<g id="plate-header" font-family="Inter, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">`);
  parts.push(
    `<text x="38" y="48" fill="#fbbf24" font-size="11" font-weight="700" letter-spacing="2.2">STRATA 4D · GEOLOGICAL CROSS-SECTION PLATE</text>`
  );
  parts.push(
    `<text x="38" y="75" fill="#f8fafc" font-size="22" font-weight="700">${escapeXml(preset.name)}</text>`
  );
  parts.push(
    `<text x="38" y="96" fill="#94a3b8" font-size="12">${escapeXml(preset.subtitle)}  ·  ${escapeXml(sliceDesc)}  ·  Span ${sectionLenKm} km</text>`
  );

  // Right metadata pill
  parts.push(
    `<rect x="${W - 368}" y="34" width="330" height="64" rx="8" fill="#0f172a" stroke="#334155" stroke-width="1"/>`
  );
  parts.push(
    `<text x="${W - 352}" y="57" fill="#fbbf24" font-size="14" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(ageLabel)}</text>`
  );
  parts.push(
    `<text x="${W - 352}" y="74" fill="#e2e8f0" font-size="11.5" font-weight="600">${escapeXml(epoch.name)}</text>`
  );
  parts.push(
    `<text x="${W - 352}" y="90" fill="#94a3b8" font-size="10.2" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">Seed #${seed} · Sea ${seaLevelMeters >= 0 ? '+' : ''}${Math.round(seaLevelMeters)}m · V.E. ${verticalExaggeration.toFixed(2)}×</text>`
  );
  parts.push(`</g>`);

  // Plot Viewport backdrop
  parts.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="url(#skyGrad)"/>`);

  // Elevation / Depth Axis Ticks & Gridlines
  parts.push(`<g id="elevation-axis" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5">`);
  const elevTicks = [8, 6, 4, 2, 0, -2, -6, -10, -14];
  for (const km of elevTicks) {
    const py = yToPx(km);
    const isDatum = km === 0;
    parts.push(
      `<line x1="${padL}" y1="${fmt(py)}" x2="${padL + plotW}" y2="${fmt(py)}" stroke="${isDatum ? '#38bdf8' : '#475569'}" stroke-opacity="${isDatum ? '0.45' : '0.26'}" stroke-width="${isDatum ? '1.1' : '0.75'}" ${isDatum ? 'stroke-dasharray="5 3"' : ''}/>`
    );
    parts.push(
      `<line x1="${padL - 5}" y1="${fmt(py)}" x2="${padL}" y2="${fmt(py)}" stroke="#94a3b8" stroke-width="1"/>`
    );
    const label = km === 0 ? '0 km' : `${km > 0 ? '+' : ''}${km} km`;
    parts.push(
      `<text x="${padL - 9}" y="${fmt(py + 3.5)}" text-anchor="end" fill="${isDatum ? '#7dd3fc' : '#94a3b8'}">${label}</text>`
    );
  }
  parts.push(
    `<text x="26" y="${fmt(padT + plotH * 0.5)}" transform="rotate(-90 26 ${fmt(padT + plotH * 0.5)})" text-anchor="middle" fill="#cbd5e1" font-size="11" font-family="Inter, sans-serif" letter-spacing="0.8">ELEVATION / DEPTH (km)</text>`
  );
  parts.push(`</g>`);

  // Clipped Geological Cross-Section Content
  parts.push(`<g id="cross-section-body" clip-path="url(#plotClip)">`);

  if (n >= 2) {
    // 1. Dynamic Ocean Water Fill & Sea-Level Datum
    if (showOcean) {
      const seaY = yToPx(seaLevelKm);
      const waterPts: string[] = [`M ${fmt(iToPx(0))} ${fmt(seaY)}`];
      for (let i = 0; i < n; i++) {
        const e = Math.min(seaLevelKm, samples[i].elevation);
        waterPts.push(`L ${fmt(iToPx(i))} ${fmt(yToPx(e))}`);
      }
      waterPts.push(`L ${fmt(iToPx(n - 1))} ${fmt(seaY)} Z`);
      parts.push(`<path id="ocean-water" d="${waterPts.join(' ')}" fill="url(#oceanGrad)"/>`);
      parts.push(
        `<line id="sea-level-datum" x1="${padL}" y1="${fmt(seaY)}" x2="${padL + plotW}" y2="${fmt(seaY)}" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="6 4"/>`
      );
      parts.push(
        `<text x="${padL + 10}" y="${fmt(seaY - 5)}" fill="#7dd3fc" font-size="9.5" font-family="ui-monospace, monospace">SEA LEVEL DATUM (${seaLevelMeters >= 0 ? '+' : ''}${Math.round(seaLevelMeters)} m)</text>`
      );
    }

    // 2. Folded Stratigraphic Layers (bottom -> top)
    parts.push(`<g id="stratigraphic-layers">`);
    const patternByKey: Partial<Record<string, string>> = {
      limestone: 'url(#pat-limestone)',
      sandstone: 'url(#pat-sandstone)',
      granite: 'url(#pat-granite)',
      shale: 'url(#pat-shale)',
    };

    for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
      const meta = STRATA_META[k];
      const d: string[] = [];
      for (let i = 0; i < n; i++) {
        const px = iToPx(i);
        const py = yToPx(samples[i].layerTops[k]);
        d.push(`${i === 0 ? 'M' : 'L'} ${fmt(px)} ${fmt(py)}`);
      }
      for (let i = n - 1; i >= 0; i--) {
        const px = iToPx(i);
        const botKm = k === 0 ? BASE_DEPTH_KM : samples[i].layerTops[k - 1];
        d.push(`L ${fmt(px)} ${fmt(yToPx(botKm))}`);
      }
      d.push('Z');
      const pathData = d.join(' ');
      parts.push(
        `<path id="layer-${meta.key}" data-stratum="${meta.key}" d="${pathData}" fill="${meta.color}" stroke="#0f172a" stroke-opacity="0.35" stroke-width="0.7"/>`
      );
      const pat = patternByKey[meta.key];
      if (pat) {
        parts.push(`<path d="${pathData}" fill="${pat}" stroke="none"/>`);
      }
    }
    parts.push(`</g>`);

    // 3. Subducting Cold Basalt Slab Contours
    const slabPaths: string[] = [];
    let inSlab = false;
    let sStart = 0;
    const flushSlab = (endExclusive: number): void => {
      if (endExclusive - sStart < 2) return;
      const d: string[] = [];
      for (let j = sStart; j < endExclusive; j++) {
        d.push(`${j === sStart ? 'M' : 'L'} ${fmt(iToPx(j))} ${fmt(yToPx(samples[j].slabTop))}`);
      }
      for (let j = endExclusive - 1; j >= sStart; j--) {
        d.push(`L ${fmt(iToPx(j))} ${fmt(yToPx(samples[j].slabTop - samples[j].slabThickness))}`);
      }
      d.push('Z');
      slabPaths.push(d.join(' '));
    };
    for (let i = 0; i < n; i++) {
      if (samples[i].slabThickness > 0.25) {
        if (!inSlab) {
          inSlab = true;
          sStart = i;
        }
      } else if (inSlab) {
        flushSlab(i);
        inSlab = false;
      }
    }
    if (inSlab) flushSlab(n);

    if (slabPaths.length > 0) {
      parts.push(`<g id="subducting-slab-contours">`);
      for (const d of slabPaths) {
        parts.push(
          `<path d="${d}" fill="#2c588a" fill-opacity="0.88" stroke="#7dd3fc" stroke-width="1.3" stroke-dasharray="5 3"/>`
        );
      }
      parts.push(`</g>`);
    }

    // 4. Incandescent Magma Plume & Intrusion Contours
    const magmaPaths: string[] = [];
    let inMagma = false;
    let mStart = 0;
    const flushMagma = (endExclusive: number): void => {
      if (endExclusive - mStart < 2) return;
      const d: string[] = [];
      for (let j = mStart; j < endExclusive; j++) {
        const topKm = Math.min(samples[j].elevation, samples[j].magmaHeight);
        d.push(`${j === mStart ? 'M' : 'L'} ${fmt(iToPx(j))} ${fmt(yToPx(topKm))}`);
      }
      d.push(`L ${fmt(iToPx(endExclusive - 1))} ${fmt(yToPx(BASE_DEPTH_KM))}`);
      d.push(`L ${fmt(iToPx(mStart))} ${fmt(yToPx(BASE_DEPTH_KM))} Z`);
      magmaPaths.push(d.join(' '));
    };
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      if (s.magmaTemp > 0.16 && s.magmaHeight > BASE_DEPTH_KM + 0.5) {
        if (!inMagma) {
          inMagma = true;
          mStart = i;
        }
      } else if (inMagma) {
        flushMagma(i);
        inMagma = false;
      }
    }
    if (inMagma) flushMagma(n);

    if (magmaPaths.length > 0) {
      parts.push(`<g id="magma-plume-contours">`);
      for (const d of magmaPaths) {
        parts.push(
          `<path d="${d}" fill="url(#magmaGrad)" stroke="#fde047" stroke-width="1.2" stroke-opacity="0.85"/>`
        );
      }
      parts.push(`</g>`);
    }

    // 5. Fault Trace Indicators (local peaks in |faultSlip|)
    parts.push(`<g id="fault-traces">`);
    let lastFaultIdx = -14;
    for (let i = 4; i < n - 4; i++) {
      const f = Math.abs(samples[i].faultSlip);
      if (
        f > 0.35 &&
        i - lastFaultIdx >= 14 &&
        f >= Math.abs(samples[i - 1].faultSlip) &&
        f >= Math.abs(samples[i + 1].faultSlip)
      ) {
        lastFaultIdx = i;
        const px = iToPx(i);
        const topY = yToPx(samples[i].elevation);
        const botY = yToPx(Math.max(BASE_DEPTH_KM + 1.5, samples[i].layerTops[1]));
        const tilt = samples[i].faultSlip >= 0 ? -18 : 14;
        parts.push(
          `<line x1="${fmt(px)}" y1="${fmt(topY)}" x2="${fmt(px + tilt)}" y2="${fmt(botY)}" stroke="#f8fafc" stroke-opacity="0.72" stroke-width="1.15" stroke-dasharray="4 3"/>`
        );
      }
    }
    parts.push(`</g>`);

    // 6. Topographic Surface Profile Silhouette
    const surfPts = samples
      .map((s, i) => `${i === 0 ? 'M' : 'L'} ${fmt(iToPx(i))} ${fmt(yToPx(s.elevation))}`)
      .join(' ');
    parts.push(
      `<path id="surface-profile" d="${surfPts}" fill="none" stroke="#f8fafc" stroke-width="2.1" stroke-linejoin="round"/>`
    );

    // 7. Dashed Orographic Rainfall Curve across upper sky band
    const rainBandTop = padT + 14;
    const rainBandH = 82;
    const rainPts = samples
      .map((s, i) => {
        const frac = Math.min(1, s.precipitation / 3600);
        const py = rainBandTop + (1 - frac) * rainBandH;
        return `${i === 0 ? 'M' : 'L'} ${fmt(iToPx(i))} ${fmt(py)}`;
      })
      .join(' ');
    parts.push(
      `<path id="rainfall-curve" d="${rainPts}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="6 4"/>`
    );

    // 8. Paleontological Fossil Horizon Markers projected onto the cross-section
    parts.push(`<g id="fossil-markers">`);
    const segDx = profile.endX - profile.startX;
    const segDz = profile.endZ - profile.startZ;
    const segLenSq = segDx * segDx + segDz * segDz || 1;
    const projectedFossils: { t: number; elevKm: number; site: FossilSite; perpDist: number }[] = [];

    for (const site of fossilSites) {
      const tProj = ((site.x - profile.startX) * segDx + (site.z - profile.startZ) * segDz) / segLenSq;
      if (tProj < 0.04 || tProj > 0.96) continue;
      const projX = profile.startX + segDx * tProj;
      const projZ = profile.startZ + segDz * tProj;
      const perpDist = Math.hypot(site.x - projX, site.z - projZ);
      if (perpDist <= 0.42) {
        const sIdx = Math.min(n - 1, Math.max(0, Math.round(tProj * (n - 1))));
        const s = samples[sIdx];
        const limeMid = (s.layerTops[3] + s.layerTops[4]) * 0.5;
        projectedFossils.push({ t: tProj, elevKm: limeMid, site, perpDist });
      }
    }

    projectedFossils.sort((a, b) => a.perpDist - b.perpDist);
    const placedT: number[] = [];
    for (const pf of projectedFossils.slice(0, 4)) {
      if (placedT.some((t0) => Math.abs(t0 - pf.t) < 0.14)) continue;
      placedT.push(pf.t);
      const fx = padL + pf.t * plotW;
      const fy = yToPx(pf.elevKm);
      const labelY = Math.max(padT + 26, fy - 24);
      parts.push(
        `<line x1="${fmt(fx)}" y1="${fmt(fy - 6)}" x2="${fmt(fx)}" y2="${fmt(labelY + 5)}" stroke="#fbbf24" stroke-width="1" stroke-dasharray="2 2"/>`
      );
      parts.push(
        `<polygon points="${fmt(fx)},${fmt(fy - 6)} ${fmt(fx + 6)},${fmt(fy)} ${fmt(fx)},${fmt(fy + 6)} ${fmt(fx - 6)},${fmt(fy)}" fill="#fde047" stroke="#0f172a" stroke-width="1.2"/>`
      );
      parts.push(
        `<rect x="${fmt(fx - 52)}" y="${fmt(labelY - 12)}" width="104" height="17" rx="4" fill="#0f172a" fill-opacity="0.88" stroke="#fbbf24" stroke-width="0.9"/>`
      );
      parts.push(
        `<text x="${fmt(fx)}" y="${fmt(labelY)}" text-anchor="middle" fill="#fef3c7" font-size="9.5" font-weight="600" font-family="Inter, sans-serif">${escapeXml(pf.site.commonName.slice(0, 18))}</text>`
      );
    }
    parts.push(`</g>`);
  }

  parts.push(`</g>`);

  // Plot Border Frame
  parts.push(
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#475569" stroke-width="1.3"/>`
  );

  // Right-side Rainfall Scale Axis (mm/yr)
  parts.push(`<g id="rainfall-axis" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5">`);
  const rainBandTop = padT + 14;
  const rainBandH = 82;
  for (const mm of [3600, 1800, 0]) {
    const py = rainBandTop + (1 - mm / 3600) * rainBandH;
    parts.push(
      `<line x1="${padL + plotW}" y1="${fmt(py)}" x2="${padL + plotW + 5}" y2="${fmt(py)}" stroke="#38bdf8" stroke-width="1"/>`
    );
    parts.push(
      `<text x="${padL + plotW + 8}" y="${fmt(py + 3)}" fill="#7dd3fc">${mm} mm</text>`
    );
  }
  parts.push(
    `<text x="${W - 22}" y="${fmt(rainBandTop + rainBandH * 0.5)}" transform="rotate(90 ${W - 22} ${fmt(rainBandTop + rainBandH * 0.5)})" text-anchor="middle" fill="#38bdf8" font-size="9.5" font-family="Inter, sans-serif">RAINFALL</text>`
  );
  parts.push(`</g>`);

  // Horizontal Distance Axis (A -> A')
  parts.push(`<g id="distance-axis" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5">`);
  const distSteps = 5;
  for (let s = 0; s <= distSteps; s++) {
    const frac = s / distSteps;
    const px = padL + frac * plotW;
    const kmVal = Math.round(frac * sectionLenKm);
    parts.push(
      `<line x1="${fmt(px)}" y1="${plotBottom}" x2="${fmt(px)}" y2="${plotBottom + 5}" stroke="#94a3b8" stroke-width="1"/>`
    );
    parts.push(
      `<text x="${fmt(px)}" y="${plotBottom + 18}" text-anchor="middle" fill="#94a3b8">${kmVal} km</text>`
    );
  }
  parts.push(
    `<text x="${padL}" y="${padT - 8}" fill="#fbbf24" font-size="12" font-weight="700">A</text>`
  );
  parts.push(
    `<text x="${padL + plotW}" y="${padT - 8}" text-anchor="end" fill="#fbbf24" font-size="12" font-weight="700">A&apos;</text>`
  );
  parts.push(`</g>`);

  // Full Lithology & Overlay Legend Panel
  const legendTop = plotBottom + 34;
  parts.push(`<g id="lithology-legend" font-family="Inter, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">`);
  parts.push(
    `<rect x="38" y="${legendTop}" width="${W - 76}" height="140" rx="8" fill="#0d1526" stroke="#334155" stroke-width="1"/>`
  );
  parts.push(
    `<text x="54" y="${legendTop + 21}" fill="#fbbf24" font-size="10.5" font-weight="700" letter-spacing="1.4">STRATIGRAPHIC LITHOLOGY &amp; STRUCTURAL LEGEND</text>`
  );

  interface LegendEntry {
    label: string;
    detail: string;
    swatchSvg: string;
  }
  const legendEntries: LegendEntry[] = [];
  const shortStrataNotes: Record<string, string> = {
    alluvium: 'Fluvial gravel, deltas & valley fill',
    shale: 'Fine-grained sheared basin mudstone',
    limestone: 'Uplifted carbonate marine fossil beds',
    sandstone: 'Cross-bedded folded clastic strata',
    granite: 'Buoyant crystalline continental craton',
    basalt: 'Dense mafic oceanic lithosphere',
    mantle: 'Hot ductile convecting asthenosphere',
  };
  for (let k = STACKED_LAYER_COUNT - 1; k >= 0; k--) {
    const s = STRATA_META[k];
    legendEntries.push({
      label: s.name,
      detail: shortStrataNotes[s.key] ?? s.description,
      swatchSvg: `<rect x="0" y="0" width="18" height="12" rx="2" fill="${s.color}" stroke="#cbd5e1" stroke-opacity="0.4" stroke-width="0.8"/>`,
    });
  }
  legendEntries.push({
    label: MAGMA_LEGEND_META.name,
    detail: 'Partial-melt diapirs & volcanic conduits',
    swatchSvg: `<rect x="0" y="0" width="18" height="12" rx="2" fill="url(#magmaGrad)" stroke="#fde047" stroke-width="0.8"/>`,
  });
  legendEntries.push({
    label: 'Subducting Cold Basalt Slab',
    detail: 'Dense oceanic lithosphere descending into mantle',
    swatchSvg: `<rect x="0" y="0" width="18" height="12" rx="2" fill="#2c588a" stroke="#7dd3fc" stroke-width="1" stroke-dasharray="3 2"/>`,
  });
  legendEntries.push({
    label: 'Orographic Rainfall Curve',
    detail: 'Windward precipitation peak & leeward rain shadow',
    swatchSvg: `<line x1="0" y1="6" x2="18" y2="6" stroke="#38bdf8" stroke-width="2" stroke-dasharray="4 2"/>`,
  });
  legendEntries.push({
    label: 'Sea-Level Datum (Eustatic)',
    detail: `Global ocean surface (${seaLevelMeters >= 0 ? '+' : ''}${Math.round(seaLevelMeters)} m)`,
    swatchSvg: `<line x1="0" y1="6" x2="18" y2="6" stroke="#7dd3fc" stroke-width="1.5" stroke-dasharray="5 3"/>`,
  });
  legendEntries.push({
    label: 'Marine Fossil Horizon Marker',
    detail: 'Uplifted marine limestone fossil specimen locality',
    swatchSvg: `<polygon points="9,1 14,6 9,11 4,6" fill="#fde047" stroke="#0f172a" stroke-width="1"/>`,
  });

  const cols = 4;
  const colW = (W - 108) / cols;
  for (let idx = 0; idx < legendEntries.length; idx++) {
    const entry = legendEntries[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const gx = 54 + col * colW;
    const gy = legendTop + 34 + row * 33;
    parts.push(`<g transform="translate(${fmt(gx)}, ${fmt(gy)})">`);
    parts.push(entry.swatchSvg);
    parts.push(
      `<text x="25" y="9" fill="#f1f5f9" font-size="10.5" font-weight="600">${escapeXml(entry.label)}</text>`
    );
    parts.push(
      `<text x="25" y="21" fill="#94a3b8" font-size="8.8">${escapeXml(entry.detail)}</text>`
    );
    parts.push(`</g>`);
  }
  parts.push(`</g>`);

  // Cartographic Footer Credit
  parts.push(
    `<text x="${W - 38}" y="${H - 25}" text-anchor="end" fill="#64748b" font-size="9.5" font-family="ui-monospace, monospace">Strata 4D Planetary Tectonics Atlas · Vector Cross-Section Plate</text>`
  );

  parts.push(`</svg>`);
  return parts.join('\n');
}

/**
 * M17 — Composites a sleek museum title & epoch watermark onto a 2x HiDPI 3D diorama snapshot canvas.
 */
export function stampSnapshotWatermark(
  canvas: HTMLCanvasElement,
  meta: SnapshotWatermarkOptions
): HTMLCanvasElement {
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const w = canvas.width;
  const h = canvas.height;
  const scale = Math.max(1, w / 1280);

  ctx.save();

  // Subtle bottom vignette for crisp legibility
  const vig = ctx.createLinearGradient(0, h - 120 * scale, 0, h);
  vig.addColorStop(0, 'rgba(6, 9, 17, 0)');
  vig.addColorStop(1, 'rgba(6, 9, 17, 0.72)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, h - 120 * scale, w, 120 * scale);

  // Bottom-left museum placard pill
  const pad = 22 * scale;
  const boxH = 66 * scale;
  const boxW = Math.min(w - pad * 2, 540 * scale);
  const bx = pad;
  const by = h - pad - boxH;

  ctx.fillStyle = 'rgba(10, 15, 25, 0.84)';
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
  ctx.lineWidth = 1.4 * scale;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 10 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fbbf24';
  ctx.font = `700 ${Math.round(11 * scale)}px Inter, -apple-system, Segoe UI, sans-serif`;
  ctx.fillText('STRATA 4D · 3D PLANETARY DIORAMA', bx + 16 * scale, by + 20 * scale);

  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 ${Math.round(17 * scale)}px Inter, -apple-system, Segoe UI, sans-serif`;
  ctx.fillText(meta.presetName, bx + 16 * scale, by + 42 * scale);

  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 ${Math.round(10.5 * scale)}px Inter, -apple-system, Segoe UI, sans-serif`;
  ctx.fillText(meta.presetSubtitle, bx + 16 * scale, by + 58 * scale);

  // Bottom-right epoch & seed badge
  const ageRounded = Math.round(meta.ageMa);
  const ageStr = ageRounded === 0 ? '0 Ma · Present' : `${ageRounded} Ma`;
  const badgeW = 240 * scale;
  const badgeH = 50 * scale;
  const rx = w - pad - badgeW;
  const ry = h - pad - badgeH;

  ctx.fillStyle = 'rgba(10, 15, 25, 0.84)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
  ctx.beginPath();
  ctx.roundRect(rx, ry, badgeW, badgeH, 10 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fbbf24';
  ctx.font = `700 ${Math.round(14 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillText(ageStr, rx + 14 * scale, ry + 22 * scale);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = `500 ${Math.round(10.5 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const sl = Math.round(meta.seaLevelMeters);
  ctx.fillText(
    `${meta.epochName} · #${meta.seed} · SL ${sl >= 0 ? '+' : ''}${sl}m`,
    rx + 14 * scale,
    ry + 39 * scale
  );

  ctx.restore();
  return canvas;
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadSvgPlate(svgXml: string, filename: string): void {
  const blob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
  triggerFileDownload(blob, filename);
}

export function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (blob) {
      triggerFileDownload(blob, filename);
    }
  }, 'image/png');
}
