/**
 * Photonic Bench — Optical Prescription JSON Export/Import & Vector SVG Schematic (M12)
 */

import { COATING_PRESETS, CoatingPresetId } from './coatings';
import { GLASS_CATALOG, GlassId, sellmeierIndex } from './glass';
import {
  ApertureStop,
  BenchTraceOutput,
  getPrismVertices,
  LensElement,
  OpticalElement,
  OpticalMetrics,
  OpticalSurface,
  OpticalSystem,
  PrismElement,
  surfaceSag,
} from './optics';
import { DEFAULT_POLARIZATION_SETTINGS, PolarizationSettings } from './polarization';
import {
  BARREL_MATERIALS,
  BarrelMaterialId,
  DEFAULT_THERMAL_SETTINGS,
  MAX_TEMPERATURE_C,
  MIN_TEMPERATURE_C,
  ThermalSettings,
} from './thermal';

export const PRESCRIPTION_SCHEMA = 'photonic-bench/v1';

export interface OpticalPrescriptionEnvelope {
  schema: typeof PRESCRIPTION_SCHEMA;
  exportedAt: string;
  system: OpticalSystem;
}

function sanitizeFiniteRadius(r: number): number {
  if (!Number.isFinite(r) || Math.abs(r) > 1e6) return 1e7;
  return r;
}

function sanitizeSurface(s: OpticalSurface): OpticalSurface {
  const out: OpticalSurface = {
    radiusY: sanitizeFiniteRadius(s.radiusY),
  };
  if (s.radiusX !== undefined) out.radiusX = sanitizeFiniteRadius(s.radiusX);
  if (s.conic !== undefined && Number.isFinite(s.conic)) out.conic = s.conic;
  if (s.a4 !== undefined && Number.isFinite(s.a4)) out.a4 = s.a4;
  if (s.a6 !== undefined && Number.isFinite(s.a6)) out.a6 = s.a6;
  return out;
}

/**
 * Serializes an OpticalSystem into a versioned, human-readable JSON prescription string.
 */
export function exportPrescriptionJSON(system: OpticalSystem): string {
  const cleanSystem: OpticalSystem = {
    ...system,
    elements: system.elements.map((el): OpticalElement => {
      if (el.kind === 'lens') {
        return {
          ...el,
          front: sanitizeSurface(el.front),
          back: sanitizeSurface(el.back),
        };
      }
      return { ...el };
    }),
    aperture: { ...system.aperture },
    viewRangeZ: [system.viewRangeZ[0], system.viewRangeZ[1]],
    polarization: system.polarization ? { ...system.polarization } : undefined,
    thermal: system.thermal
      ? {
          temperatureC: system.thermal.temperatureC,
          barrelMaterial: system.thermal.barrelMaterial,
        }
      : undefined,
  };

  const payload: OpticalPrescriptionEnvelope = {
    schema: PRESCRIPTION_SCHEMA,
    exportedAt: new Date().toISOString(),
    system: cleanSystem,
  };

  return JSON.stringify(payload, null, 2);
}

function isGlassId(val: unknown): val is GlassId {
  return typeof val === 'string' && val in GLASS_CATALOG && val !== 'AIR';
}

function isCoatingPresetId(val: unknown): val is CoatingPresetId {
  return typeof val === 'string' && val in COATING_PRESETS;
}

function reqNumber(obj: Record<string, unknown>, key: string, ctx: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid or missing numeric field "${key}" in ${ctx}`);
  }
  return v;
}

function parseSurface(raw: unknown, ctx: string): OpticalSurface {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid surface definition in ${ctx}`);
  }
  const o = raw as Record<string, unknown>;
  const radiusY =
    o.radiusY === null || o.radiusY === 'Infinity'
      ? 1e7
      : reqNumber(o, 'radiusY', ctx);
  const surf: OpticalSurface = { radiusY: sanitizeFiniteRadius(radiusY) };
  if (o.radiusX !== undefined) {
    surf.radiusX =
      o.radiusX === null || o.radiusX === 'Infinity'
        ? 1e7
        : sanitizeFiniteRadius(reqNumber(o, 'radiusX', ctx));
  }
  if (typeof o.conic === 'number' && Number.isFinite(o.conic)) surf.conic = o.conic;
  if (typeof o.a4 === 'number' && Number.isFinite(o.a4)) surf.a4 = o.a4;
  if (typeof o.a6 === 'number' && Number.isFinite(o.a6)) surf.a6 = o.a6;
  return surf;
}

function parseElement(raw: unknown, idx: number): OpticalElement {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid optical element at index ${idx}`);
  }
  const o = raw as Record<string, unknown>;
  const ctx = `element[${idx}]`;
  const kind = o.kind;
  const id = typeof o.id === 'string' && o.id.trim() ? o.id : `el-${idx + 1}`;
  const name = typeof o.name === 'string' && o.name.trim() ? o.name : `Element ${idx + 1}`;
  const glass: GlassId = isGlassId(o.glass) ? o.glass : 'N-BK7';
  const coatingPreset: CoatingPresetId | undefined = isCoatingPresetId(o.coatingPreset)
    ? o.coatingPreset
    : undefined;
  const coatingIndex =
    typeof o.coatingIndex === 'number' && Number.isFinite(o.coatingIndex)
      ? Math.max(1.0, Math.min(3.0, o.coatingIndex))
      : 1.38;
  const coatingThicknessNm =
    typeof o.coatingThicknessNm === 'number' && Number.isFinite(o.coatingThicknessNm)
      ? Math.max(0, Math.min(500, o.coatingThicknessNm))
      : 0;

  if (kind === 'lens') {
    const lens: LensElement = {
      id,
      kind: 'lens',
      name,
      z: reqNumber(o, 'z', ctx),
      thickness: Math.max(0.5, Math.min(60, reqNumber(o, 'thickness', ctx))),
      apertureRadius: Math.max(2, Math.min(80, reqNumber(o, 'apertureRadius', ctx))),
      front: parseSurface(o.front, `${ctx}.front`),
      back: parseSurface(o.back, `${ctx}.back`),
      glass,
      coatingPreset,
      coatingIndex,
      coatingThicknessNm,
    };
    return lens;
  }

  if (kind === 'prism') {
    const prism: PrismElement = {
      id,
      kind: 'prism',
      name,
      z: reqNumber(o, 'z', ctx),
      y: typeof o.y === 'number' && Number.isFinite(o.y) ? o.y : 0,
      radius: Math.max(4, Math.min(80, reqNumber(o, 'radius', ctx))),
      sides:
        typeof o.sides === 'number' && Number.isFinite(o.sides)
          ? Math.max(3, Math.min(8, Math.round(o.sides)))
          : 3,
      angleDeg: reqNumber(o, 'angleDeg', ctx),
      glass,
      coatingPreset,
      coatingIndex,
      coatingThicknessNm,
    };
    return prism;
  }

  if (kind === 'grin') {
    return {
      id,
      kind: 'grin',
      name,
      z: reqNumber(o, 'z', ctx),
      length: Math.max(2, Math.min(120, reqNumber(o, 'length', ctx))),
      apertureRadius: Math.max(2, Math.min(60, reqNumber(o, 'apertureRadius', ctx))),
      gradientG: Math.max(0.001, Math.min(0.25, reqNumber(o, 'gradientG', ctx))),
      profile: o.profile === 'sech' ? 'sech' : 'parabolic',
      glass,
      coatingPreset,
      coatingIndex,
      coatingThicknessNm,
    };
  }

  if (kind === 'doe') {
    return {
      id,
      kind: 'doe',
      name,
      z: reqNumber(o, 'z', ctx),
      thickness:
        typeof o.thickness === 'number' && Number.isFinite(o.thickness)
          ? Math.max(0.5, Math.min(20, o.thickness))
          : 2.4,
      apertureRadius: Math.max(2, Math.min(60, reqNumber(o, 'apertureRadius', ctx))),
      designFocalLengthMm: reqNumber(o, 'designFocalLengthMm', ctx),
      designWavelengthNm:
        typeof o.designWavelengthNm === 'number' && Number.isFinite(o.designWavelengthNm)
          ? Math.max(380, Math.min(780, o.designWavelengthNm))
          : 550,
      diffractionOrder:
        typeof o.diffractionOrder === 'number' && Number.isFinite(o.diffractionOrder) && o.diffractionOrder !== 0
          ? Math.max(-2, Math.min(2, Math.round(o.diffractionOrder)))
          : 1,
      asphericPhaseC4:
        typeof o.asphericPhaseC4 === 'number' && Number.isFinite(o.asphericPhaseC4)
          ? o.asphericPhaseC4
          : undefined,
      glass,
      coatingPreset,
      coatingIndex,
      coatingThicknessNm,
    };
  }

  throw new Error(`Unsupported element kind "${String(kind)}" in ${ctx}`);
}

/**
 * Parses and validates an OpticalSystem from a Photonic Bench JSON prescription string.
 * Throws a descriptive Error if the JSON is malformed or missing required optical fields.
 */
export function importPrescriptionJSON(jsonText: string): OpticalSystem {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Prescription JSON must be an object');
  }

  const root = parsed as Record<string, unknown>;
  const rawSys =
    root.system && typeof root.system === 'object'
      ? (root.system as Record<string, unknown>)
      : root;

  if (root.schema !== undefined && root.schema !== PRESCRIPTION_SCHEMA) {
    throw new Error(`Unsupported prescription schema "${String(root.schema)}"`);
  }

  if (!Array.isArray(rawSys.elements) || rawSys.elements.length === 0) {
    throw new Error('Prescription must contain at least one optical element');
  }

  const elements = rawSys.elements.map((el, i) => parseElement(el, i));

  const rawAp =
    rawSys.aperture && typeof rawSys.aperture === 'object'
      ? (rawSys.aperture as Record<string, unknown>)
      : {};
  const aperture: ApertureStop = {
    enabled: typeof rawAp.enabled === 'boolean' ? rawAp.enabled : true,
    z: typeof rawAp.z === 'number' && Number.isFinite(rawAp.z) ? rawAp.z : 0,
    radius:
      typeof rawAp.radius === 'number' && Number.isFinite(rawAp.radius)
        ? Math.max(1, Math.min(40, rawAp.radius))
        : 10.5,
    outerRadius:
      typeof rawAp.outerRadius === 'number' && Number.isFinite(rawAp.outerRadius)
        ? Math.max(5, Math.min(60, rawAp.outerRadius))
        : 24,
    blades:
      typeof rawAp.blades === 'number' && Number.isFinite(rawAp.blades)
        ? Math.max(5, Math.min(12, Math.round(rawAp.blades)))
        : 8,
  };

  let polarization: PolarizationSettings | undefined;
  if (rawSys.polarization && typeof rawSys.polarization === 'object') {
    const p = rawSys.polarization as Record<string, unknown>;
    polarization = {
      enabled: typeof p.enabled === 'boolean' ? p.enabled : DEFAULT_POLARIZATION_SETTINGS.enabled,
      polarizerAngleDeg:
        typeof p.polarizerAngleDeg === 'number' && Number.isFinite(p.polarizerAngleDeg)
          ? p.polarizerAngleDeg
          : DEFAULT_POLARIZATION_SETTINGS.polarizerAngleDeg,
      quarterWavePlate:
        typeof p.quarterWavePlate === 'boolean'
          ? p.quarterWavePlate
          : DEFAULT_POLARIZATION_SETTINGS.quarterWavePlate,
      stressBirefringence:
        typeof p.stressBirefringence === 'number' && Number.isFinite(p.stressBirefringence)
          ? Math.max(0, Math.min(1, p.stressBirefringence))
          : DEFAULT_POLARIZATION_SETTINGS.stressBirefringence,
    };
  }

  let thermal: ThermalSettings | undefined;
  if (rawSys.thermal && typeof rawSys.thermal === 'object') {
    const t = rawSys.thermal as Record<string, unknown>;
    const bm =
      typeof t.barrelMaterial === 'string' && t.barrelMaterial in BARREL_MATERIALS
        ? (t.barrelMaterial as BarrelMaterialId)
        : DEFAULT_THERMAL_SETTINGS.barrelMaterial;
    const tempC =
      typeof t.temperatureC === 'number' && Number.isFinite(t.temperatureC)
        ? Math.max(MIN_TEMPERATURE_C, Math.min(MAX_TEMPERATURE_C, t.temperatureC))
        : DEFAULT_THERMAL_SETTINGS.temperatureC;
    thermal = { temperatureC: tempC, barrelMaterial: bm };
  }

  const sourceModeRaw = rawSys.sourceMode;
  const sourceMode: OpticalSystem['sourceMode'] =
    sourceModeRaw === 'point' || sourceModeRaw === 'dual-field' ? sourceModeRaw : 'collimated';

  const defaultSceneRaw = rawSys.defaultScene;
  const defaultScene: OpticalSystem['defaultScene'] =
    defaultSceneRaw === 'resolution-target' ||
    defaultSceneRaw === 'filament-stars' ||
    defaultSceneRaw === 'user-photo'
      ? defaultSceneRaw
      : 'city-bokeh';

  const viewRangeZ: [number, number] =
    Array.isArray(rawSys.viewRangeZ) &&
    rawSys.viewRangeZ.length === 2 &&
    typeof rawSys.viewRangeZ[0] === 'number' &&
    typeof rawSys.viewRangeZ[1] === 'number'
      ? [rawSys.viewRangeZ[0], rawSys.viewRangeZ[1]]
      : [-82, 82];

  return {
    id: typeof rawSys.id === 'string' && rawSys.id.trim() ? rawSys.id : 'imported-system',
    name:
      typeof rawSys.name === 'string' && rawSys.name.trim()
        ? rawSys.name
        : 'Imported Optical System',
    subtitle:
      typeof rawSys.subtitle === 'string' ? rawSys.subtitle : 'Imported JSON optical prescription',
    elements,
    aperture,
    sensorZ: reqNumber(rawSys, 'sensorZ', 'system'),
    sensorHalfHeight:
      typeof rawSys.sensorHalfHeight === 'number' && Number.isFinite(rawSys.sensorHalfHeight)
        ? Math.max(5, Math.min(80, rawSys.sensorHalfHeight))
        : 24,
    sourceZ:
      typeof rawSys.sourceZ === 'number' && Number.isFinite(rawSys.sourceZ) ? rawSys.sourceZ : -74,
    sourceMode,
    sourceAngleDeg:
      typeof rawSys.sourceAngleDeg === 'number' && Number.isFinite(rawSys.sourceAngleDeg)
        ? rawSys.sourceAngleDeg
        : 0,
    beamHalfHeight:
      typeof rawSys.beamHalfHeight === 'number' && Number.isFinite(rawSys.beamHalfHeight)
        ? Math.max(2, Math.min(35, rawSys.beamHalfHeight))
        : 13.5,
    rayCount:
      typeof rawSys.rayCount === 'number' && Number.isFinite(rawSys.rayCount)
        ? Math.max(3, Math.min(35, Math.round(rawSys.rayCount)))
        : 15,
    wavelengthCount:
      typeof rawSys.wavelengthCount === 'number' && Number.isFinite(rawSys.wavelengthCount)
        ? Math.max(1, Math.min(19, Math.round(rawSys.wavelengthCount)))
        : 7,
    showGhosts: typeof rawSys.showGhosts === 'boolean' ? rawSys.showGhosts : true,
    viewRangeZ,
    defaultScene,
    polarization,
    thermal,
  };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Exports a crisp, publication-grade vector SVG schematic of the optical bench,
 * including exact lens/prism geometry, spectral ray fan, aperture stop, sensor, and specs.
 */
export function exportBenchSVG(
  system: OpticalSystem,
  trace: BenchTraceOutput,
  metrics: OpticalMetrics,
  width = 1200,
  height = 680
): string {
  const [minZ, maxZ] = system.viewRangeZ;
  const spanZ = Math.max(80, maxZ - minZ);
  const scale = Math.min((width * 0.88) / spanZ, (height * 0.78) / 96);
  const centerZ = 0.5 * (minZ + maxZ);

  const toX = (z: number) => width * 0.5 + (z - centerZ) * scale;
  const toY = (y: number) => height * 0.5 - y * scale;
  const fmt = (v: number) => v.toFixed(2);

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  lines.push(`<defs>`);
  lines.push(
    `  <radialGradient id="bg" cx="48%" cy="50%" r="72%">` +
      `<stop offset="0%" stop-color="#0c121d"/>` +
      `<stop offset="55%" stop-color="#070a10"/>` +
      `<stop offset="100%" stop-color="#04060a"/>` +
      `</radialGradient>`
  );
  lines.push(`</defs>`);
  lines.push(`<rect width="${width}" height="${height}" fill="url(#bg)"/>`);

  // Optical axis
  lines.push(
    `<line x1="20" y1="${fmt(toY(0))}" x2="${width - 20}" y2="${fmt(toY(0))}" ` +
      `stroke="rgba(130,175,225,0.22)" stroke-width="1" stroke-dasharray="6 6"/>`
  );

  // Focal plane marker
  if (Math.abs(metrics.eflMm) > 1 && Number.isFinite(metrics.focalPlaneZ)) {
    const fx = toX(metrics.focalPlaneZ);
    const fy = toY(0);
    const hh = system.sensorHalfHeight * scale * 0.7;
    lines.push(
      `<line x1="${fmt(fx)}" y1="${fmt(fy - hh)}" x2="${fmt(fx)}" y2="${fmt(fy + hh)}" ` +
        `stroke="rgba(255,200,100,0.45)" stroke-width="1" stroke-dasharray="3 4"/>`
    );
  }

  // Spectral Ray Fan
  lines.push(`<g stroke-linecap="round" style="mix-blend-mode:screen">`);
  for (const ray of trace.rays) {
    for (const seg of ray.segments) {
      const [r, g, b] = seg.rgb;
      const alpha = seg.isGhost
        ? Math.min(0.55, seg.intensity * 0.45)
        : Math.min(0.85, seg.intensity * 0.55);
      const sw = seg.isGhost ? 0.9 : seg.isTir ? 1.8 : 1.25;
      lines.push(
        `  <line x1="${fmt(toX(seg.p0.z))}" y1="${fmt(toY(seg.p0.y))}" ` +
          `x2="${fmt(toX(seg.p1.z))}" y2="${fmt(toY(seg.p1.y))}" ` +
          `stroke="rgba(${r},${g},${b},${alpha.toFixed(3)})" stroke-width="${sw}"/>`
      );
    }
  }
  lines.push(`</g>`);

  // Optical Elements
  for (const el of system.elements) {
    const mat = GLASS_CATALOG[el.glass];
    const [tr, tg, tb, ta] = mat.tintRgba;
    const [er, eg, eb] = mat.edgeRgb;

    if (el.kind === 'lens') {
      const samples = 40;
      const h = el.apertureRadius;
      const pts: string[] = [];
      for (let i = 0; i <= samples; i++) {
        const y = -h + (2 * h * i) / samples;
        const sF = surfaceSag(el.front, 0, y);
        const zF = el.z + (Number.isFinite(sF) ? sF : 0);
        pts.push(`${fmt(toX(zF))},${fmt(toY(y))}`);
      }
      for (let i = samples; i >= 0; i--) {
        const y = -h + (2 * h * i) / samples;
        const sB = surfaceSag(el.back, 0, y);
        const zB = el.z + el.thickness + (Number.isFinite(sB) ? sB : 0);
        pts.push(`${fmt(toX(zB))},${fmt(toY(y))}`);
      }
      lines.push(
        `<polygon points="${pts.join(' ')}" fill="rgba(${tr},${tg},${tb},${(ta * 1.25).toFixed(3)})" ` +
          `stroke="rgba(${er},${eg},${eb},0.78)" stroke-width="1.4"/>`
      );
      const lx = toX(el.z + el.thickness * 0.5);
      const ly = toY(-h) + 16;
      const nd = sellmeierIndex(el.glass, 587.56).toFixed(2);
      lines.push(
        `<text x="${fmt(lx)}" y="${fmt(ly)}" fill="#b6d0eb" font-family="monospace" font-size="10" text-anchor="middle">` +
          `${escapeXml(mat.shortName)} (n=${nd})</text>`
      );
    } else if (el.kind === 'prism') {
      const verts = getPrismVertices(el);
      const pts = verts.map((v) => `${fmt(toX(v.z))},${fmt(toY(v.y))}`).join(' ');
      lines.push(
        `<polygon points="${pts}" fill="rgba(${tr},${tg},${tb},${(ta * 1.35).toFixed(3)})" ` +
          `stroke="rgba(${er},${eg},${eb},0.82)" stroke-width="1.6"/>`
      );
    } else if (el.kind === 'grin') {
      const gx0 = toX(el.z);
      const gx1 = toX(el.z + el.length);
      const gyTop = toY(el.apertureRadius);
      const gyBot = toY(-el.apertureRadius);
      lines.push(
        `<rect x="${fmt(gx0)}" y="${fmt(gyTop)}" width="${fmt(gx1 - gx0)}" height="${fmt(gyBot - gyTop)}" ` +
          `fill="rgba(78,220,196,0.18)" stroke="rgba(115,240,203,0.85)" stroke-width="1.5"/>`
      );
      lines.push(
        `<text x="${fmt(0.5 * (gx0 + gx1))}" y="${fmt(gyBot + 16)}" fill="#73f0cb" font-family="monospace" font-size="10" text-anchor="middle">` +
          `GRIN g=${el.gradientG.toFixed(3)}</text>`
      );
    } else if (el.kind === 'doe') {
      const dx0 = toX(el.z);
      const dx1 = toX(el.z + el.thickness);
      const dyTop = toY(el.apertureRadius);
      const dyBot = toY(-el.apertureRadius);
      lines.push(
        `<rect x="${fmt(dx0)}" y="${fmt(dyTop)}" width="${fmt(dx1 - dx0)}" height="${fmt(dyBot - dyTop)}" ` +
          `fill="rgba(210,165,255,0.22)" stroke="rgba(218,175,255,0.88)" stroke-width="1.4"/>`
      );
      lines.push(
        `<text x="${fmt(0.5 * (dx0 + dx1))}" y="${fmt(dyBot + 16)}" fill="#ddb3ff" font-family="monospace" font-size="10" text-anchor="middle">` +
          `DOE f0=${el.designFocalLengthMm.toFixed(0)}mm</text>`
      );
    }
  }

  // Aperture Stop
  if (system.aperture.enabled) {
    const ap = system.aperture;
    const ax = toX(ap.z);
    lines.push(
      `<line x1="${fmt(ax)}" y1="${fmt(toY(ap.outerRadius))}" x2="${fmt(ax)}" y2="${fmt(toY(ap.radius))}" stroke="#7e94ae" stroke-width="3"/>`
    );
    lines.push(
      `<line x1="${fmt(ax)}" y1="${fmt(toY(-ap.radius))}" x2="${fmt(ax)}" y2="${fmt(toY(-ap.outerRadius))}" stroke="#7e94ae" stroke-width="3"/>`
    );
  }

  // Sensor Plane
  const sx = toX(system.sensorZ);
  const syTop = toY(system.sensorHalfHeight);
  const syBot = toY(-system.sensorHalfHeight);
  lines.push(
    `<rect x="${fmt(sx)}" y="${fmt(syTop)}" width="5" height="${fmt(syBot - syTop)}" ` +
      `fill="rgba(30,45,66,0.9)" stroke="#66ecff" stroke-width="1.3"/>`
  );
  lines.push(
    `<text x="${fmt(sx + 2)}" y="${fmt(syTop - 8)}" fill="#9edbff" font-family="monospace" font-size="10" text-anchor="middle">` +
      `SENSOR z=${system.sensorZ.toFixed(1)}mm</text>`
  );

  // Header Spec Block
  const eflStr = Math.abs(metrics.eflMm) > 1 ? `${metrics.eflMm.toFixed(1)}mm` : 'Prism';
  const rmsStr =
    metrics.rmsSpotRadiusMm < 0.5
      ? `${(metrics.rmsSpotRadiusMm * 1000).toFixed(0)}µm`
      : `${metrics.rmsSpotRadiusMm.toFixed(2)}mm`;
  lines.push(
    `<text x="24" y="32" fill="#e6effa" font-family="sans-serif" font-size="16" font-weight="700">` +
      `${escapeXml(system.name)}</text>`
  );
  lines.push(
    `<text x="24" y="50" fill="#89a8c8" font-family="monospace" font-size="11">` +
      `PHOTONIC BENCH · EFL ${eflStr} · f/${metrics.fNumber.toFixed(2)} · RMS ${rmsStr} · ` +
      `T ${(metrics.avgTransmission * 100).toFixed(1)}%</text>`
  );

  lines.push(`</svg>`);
  return lines.join('\n');
}
