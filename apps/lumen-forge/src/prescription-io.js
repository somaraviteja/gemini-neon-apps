/**
 * LumenForge — Optical Prescription JSON & Zemax (.zmx) Import/Export Engine (M15)
 *
 * Provides:
 * - Lossless Native LumenForge Prescription JSON serialization & restoration
 *   (spherical/aspheric R, k, A4..A10, Schott glasses, doublets, prisms, mirrors,
 *   iris stops, Abeles thin-film coating stacks, sensor plane, beam & HUD framing)
 * - Standards-compliant Zemax OpticStudio ASCII (.zmx) Sequential Parser & Exporter
 *   (NAME, NOTE, UNIT, ENPD, WAVL, FLDA, SURF, TYPE STANDARD|EVENASPH, COMM, CURV,
 *   DISZ, GLAS, STOP, DIAM, CONI, PARM 2..5, COAT) with automatic grouping of adjacent
 *   glass surfaces into singlet lenses, cemented doublets, mirrors, iris stops & image plane
 * - Built-in verified classic .zmx prescriptions for 1-click offline loading
 */

import { GLASS_CATALOG, FRAUNHOFER } from './sellmeier.js';
import {
  COATING_MATERIALS,
  COATING_RECIPES,
  normalizeCoatingId,
  cloneCoatingLayers,
} from './coatings.js';
import { normalizeAsphere } from './raytracer.js';
import { computeParaxialABCD } from './sensor.js';

export const PRESCRIPTION_SCHEMA_VERSION = '1.0';
const PIO_PLANO_CURV_EPS = 1e-11;
const PIO_PLANO_R_LIMIT = 1e5;

/**
 * Mapping of common Zemax / Schott / Ohara / Corning optical glass tokens
 * to LumenForge's Sellmeier GLASS_CATALOG keys.
 */
export const ZEMAX_GLASS_MAP = {
  // Exact catalog matches & standard Zemax aliases
  'N-BK7': { id: 'N-BK7', exact: true },
  'BK7': { id: 'N-BK7', exact: true },
  'NBK7': { id: 'N-BK7', exact: true },
  'N-SF11': { id: 'N-SF11', exact: true },
  'SF11': { id: 'N-SF11', exact: true },
  'NSF11': { id: 'N-SF11', exact: true },
  'N-LASF9': { id: 'N-LASF9', exact: true },
  'LASF9': { id: 'N-LASF9', exact: true },
  'NLASF9': { id: 'N-LASF9', exact: true },
  'F_SILICA': { id: 'FUSED-SILICA', exact: true },
  'FUSED_SILICA': { id: 'FUSED-SILICA', exact: true },
  'FUSED-SILICA': { id: 'FUSED-SILICA', exact: true },
  'FUSEDSILICA': { id: 'FUSED-SILICA', exact: true },
  'SILICA': { id: 'FUSED-SILICA', exact: true },
  'SIO2': { id: 'FUSED-SILICA', exact: true },
  'SUPRASIL': { id: 'FUSED-SILICA', exact: true },
  'CAF2': { id: 'CAF2', exact: true },
  'CA_F2': { id: 'CAF2', exact: true },
  'FLUORITE': { id: 'CAF2', exact: true },
  'K5': { id: 'K5', exact: true },
  'N-K5': { id: 'K5', exact: true },
  'NK5': { id: 'K5', exact: true },
  'F2': { id: 'F2', exact: true },
  'N-F2': { id: 'F2', exact: true },
  'NF2': { id: 'F2', exact: true },
  'DIAMOND': { id: 'DIAMOND', exact: true },
  'C_DIAMOND': { id: 'DIAMOND', exact: true },

  // Common nearby Schott / Ohara patent glass equivalents (mapped with diagnostic note)
  'S-BSL7': { id: 'N-BK7', exact: false },
  'H-K9L': { id: 'N-BK7', exact: false },
  'BSC7': { id: 'N-BK7', exact: false },
  'SK16': { id: 'N-LASF9', exact: false },
  'N-SK16': { id: 'N-LASF9', exact: false },
  'SK4': { id: 'N-LASF9', exact: false },
  'N-SK4': { id: 'N-LASF9', exact: false },
  'SK2': { id: 'K5', exact: false },
  'N-SK2': { id: 'K5', exact: false },
  'LAF2': { id: 'N-LASF9', exact: false },
  'N-LAF2': { id: 'N-LASF9', exact: false },
  'N-LAK8': { id: 'N-LASF9', exact: false },
  'N-LAK9': { id: 'N-LASF9', exact: false },
  'LAK9': { id: 'N-LASF9', exact: false },
  'N-SF10': { id: 'N-SF11', exact: false },
  'SF10': { id: 'N-SF11', exact: false },
  'N-SF6': { id: 'N-SF11', exact: false },
  'SF6': { id: 'N-SF11', exact: false },
  'S-TIH11': { id: 'N-SF11', exact: false },
  'LF5': { id: 'F2', exact: false },
  'N-LF5': { id: 'F2', exact: false },
  'F4': { id: 'F2', exact: false },
  'SF2': { id: 'F2', exact: false },
  'N-SF2': { id: 'F2', exact: false },
  'SF5': { id: 'F2', exact: false },
  'N-SF5': { id: 'F2', exact: false },
};

const PIO_TO_ZEMAX_GLASS = {
  'N-BK7': 'N-BK7',
  'N-SF11': 'N-SF11',
  'N-LASF9': 'N-LASF9',
  'FUSED-SILICA': 'F_SILICA',
  'CAF2': 'CAF2',
  'K5': 'K5',
  'F2': 'F2',
  'DIAMOND': 'DIAMOND',
};

const PIO_ZEMAX_COAT_MAP = {
  'NONE': 'none',
  'UNCOATED': 'none',
  'BARE': 'none',
  'MGF2': 'mgf2',
  'SLAR': 'mgf2',
  'AR_MGF2': 'mgf2',
  'SINGLE_MGF2': 'mgf2',
  'VCOAT': 'vcoat',
  'V-COAT': 'vcoat',
  'VCOAT550': 'vcoat',
  'BBAR': 'bbar4',
  'BBAR4': 'bbar4',
  'BBAR-4': 'bbar4',
  'TSTAR': 'bbar4',
  'AR': 'bbar4',
  'HEAR': 'bbar4',
  'MULTILAYER': 'bbar4',
  'BRAGG': 'bragg',
  'COLDMIRROR': 'bragg',
  'COLD_MIRROR': 'bragg',
  'DICHROIC': 'bragg',
  'HR550': 'bragg',
  'ANAMORPHIC_CYAN': 'anamorphic_cyan',
  'CYAN': 'anamorphic_cyan',
  'ANAMORPHIC_AMBER': 'anamorphic_amber',
  'AMBER': 'anamorphic_amber',
  'CUSTOM': 'custom',
};

const PIO_TO_ZEMAX_COAT = {
  none: '',
  mgf2: 'MGF2',
  vcoat: 'VCOAT550',
  bbar4: 'BBAR4',
  bragg: 'BRAGG',
  anamorphic_cyan: 'ANAMORPHIC_CYAN',
  anamorphic_amber: 'ANAMORPHIC_AMBER',
  custom: 'CUSTOM',
};

const PIO_UNIT_SCALE_MM = {
  MM: 1.0,
  CM: 10.0,
  IN: 25.4,
  M: 1000.0,
};

function pioClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function pioFinite(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function pioRound(val, digits = 8) {
  if (!Number.isFinite(val)) return 0;
  const p = Math.pow(10, digits);
  const r = Math.round(val * p) / p;
  return Object.is(r, -0) ? 0 : r;
}

function pioSanitizeAsph(asph) {
  const norm = normalizeAsphere(asph);
  if (!norm) return null;
  return {
    a4: norm.a4,
    a6: norm.a6,
    a8: norm.a8,
    a10: norm.a10,
  };
}

/**
 * Map a Zemax GLAS token to a LumenForge Sellmeier glass key, mirror, or air.
 */
export function mapZemaxGlass(rawGlass) {
  if (rawGlass === null || rawGlass === undefined) {
    return { glassId: null, isMirror: false, isAir: true, matchedExact: true, warning: null };
  }
  const token = String(rawGlass).trim().toUpperCase().replace(/^["']|["']$/g, '');
  if (!token || token === 'AIR' || token === '___BLANK' || token === 'VACUUM') {
    return { glassId: null, isMirror: false, isAir: true, matchedExact: true, warning: null };
  }
  if (token === 'MIRROR') {
    return { glassId: null, isMirror: true, isAir: false, matchedExact: true, warning: null };
  }
  if (GLASS_CATALOG[token]) {
    return { glassId: token, isMirror: false, isAir: false, matchedExact: true, warning: null };
  }
  const mapped = ZEMAX_GLASS_MAP[token];
  if (mapped) {
    return {
      glassId: mapped.id,
      isMirror: false,
      isAir: false,
      matchedExact: mapped.exact,
      warning: mapped.exact ? null : `Mapped Zemax glass "${token}" -> closest catalog glass "${mapped.id}".`,
    };
  }
  // Try stripping manufacturer prefix (e.g. SCHOTT_N-BK7) or whitespace
  const stripped = token.replace(/^(SCHOTT|OHARA|HOYA|CDGM|CORNING)[_:\-]/, '');
  if (GLASS_CATALOG[stripped]) {
    return { glassId: stripped, isMirror: false, isAir: false, matchedExact: true, warning: null };
  }
  if (ZEMAX_GLASS_MAP[stripped]) {
    const m2 = ZEMAX_GLASS_MAP[stripped];
    return {
      glassId: m2.id,
      isMirror: false,
      isAir: false,
      matchedExact: m2.exact,
      warning: m2.exact ? null : `Mapped Zemax glass "${token}" -> closest catalog glass "${m2.id}".`,
    };
  }
  return {
    glassId: 'N-BK7',
    isMirror: false,
    isAir: false,
    matchedExact: false,
    warning: `Unknown Zemax glass "${token}" defaulted to "N-BK7".`,
  };
}

export function toZemaxGlassName(glassId) {
  if (!glassId || glassId === 'AIR') return '';
  return PIO_TO_ZEMAX_GLASS[glassId] || String(glassId).toUpperCase();
}

export function mapZemaxCoating(rawCoat) {
  if (!rawCoat) return { coatingId: 'none', warning: null };
  const token = String(rawCoat).trim().toUpperCase().replace(/^["']|["']$/g, '');
  if (!token) return { coatingId: 'none', warning: null };
  if (PIO_ZEMAX_COAT_MAP[token]) {
    return { coatingId: PIO_ZEMAX_COAT_MAP[token], warning: null };
  }
  // Heuristic for common Zemax ideal coatings like I.99 / AR550 / MGF2_550
  if (token.startsWith('MGF')) return { coatingId: 'mgf2', warning: null };
  if (token.startsWith('VCOAT') || token.startsWith('V-COAT')) return { coatingId: 'vcoat', warning: null };
  if (token.startsWith('BBAR') || token.startsWith('AR') || token.startsWith('I.')) {
    return { coatingId: 'bbar4', warning: null };
  }
  if (token.startsWith('BRAGG') || token.startsWith('HR') || token.startsWith('DICHRO')) {
    return { coatingId: 'bragg', warning: null };
  }
  return {
    coatingId: 'mgf2',
    warning: `Mapped custom Zemax coating "${token}" -> "mgf2".`,
  };
}

export function toZemaxCoatingName(coatingId) {
  const norm = normalizeCoatingId(coatingId);
  return PIO_TO_ZEMAX_COAT[norm] ?? '';
}

function pioComputeAutoViewBounds(elements, sensorX, source) {
  let minX = Number.isFinite(source?.x) ? source.x - 6 : -26;
  let maxX = Number.isFinite(sensorX) ? sensorX + 26 : 140;
  let maxHalfY = Math.max(24, ((source?.beamHeight || 28) * 0.5) + 14);

  for (const el of elements) {
    if (!el) continue;
    const x = pioFinite(el.x, 20);
    const halfT = el.type === 'doublet'
      ? (pioFinite(el.t1, 6) + pioFinite(el.t2, 3.5)) * 0.5
      : el.type === 'lens'
        ? pioFinite(el.thickness, 6) * 0.5
        : el.type === 'grin'
          ? pioFinite(el.length, 78) * 0.5
          : pioFinite(el.size, 20) * 0.5;
    minX = Math.min(minX, x - halfT - 26);
    maxX = Math.max(maxX, x + halfT + 28);
    const halfD = (pioFinite(el.outerDiameter || el.diameter || el.size, 32) * 0.5) + Math.abs(pioFinite(el.y, 0)) + 12;
    maxHalfY = Math.max(maxHalfY, halfD);
  }

  return {
    minX: pioRound(minX, 2),
    maxX: pioRound(maxX, 2),
    centerY: 0,
    halfY: pioRound(Math.min(140, Math.max(28, maxHalfY)), 2),
  };
}

function pioSerializeElement(el, idx) {
  const base = {
    id: String(el.id || `el-${idx + 1}`),
    type: String(el.type || 'lens'),
    name: String(el.name || `Element ${idx + 1}`),
    x: pioRound(pioFinite(el.x, 20), 6),
    ...(el.y ? { y: pioRound(pioFinite(el.y, 0), 6) } : {}),
    ...(el.enabled === false ? { enabled: false } : {}),
  };

  const attachCoating = (target) => {
    const coatId = normalizeCoatingId(el.coating || 'none');
    target.coating = coatId;
    target.coatingLambdaNm = pioRound(pioFinite(el.coatingLambdaNm, COATING_RECIPES[coatId]?.lambda0 || 550), 3);
    if (Array.isArray(el.coatingStack) && el.coatingStack.length > 0) {
      target.coatingStack = cloneCoatingLayers(el.coatingStack);
    }
  };

  if (base.type === 'lens') {
    const out = {
      ...base,
      r1: pioRound(pioFinite(el.r1, 0), 6),
      r2: pioRound(pioFinite(el.r2, 0), 6),
      k1: pioRound(pioFinite(el.k1, 0), 8),
      k2: pioRound(pioFinite(el.k2, 0), 8),
      thickness: pioRound(Math.max(0.5, pioFinite(el.thickness, 6)), 6),
      diameter: pioRound(Math.max(2, pioFinite(el.diameter, 32)), 6),
      glass: GLASS_CATALOG[el.glass] ? el.glass : 'N-BK7',
    };
    const asph1 = pioSanitizeAsph(el.asph1);
    const asph2 = pioSanitizeAsph(el.asph2);
    if (asph1) out.asph1 = asph1;
    if (asph2) out.asph2 = asph2;
    if (el.cylindrical === 'y' || el.cylindrical === 'z') out.cylindrical = el.cylindrical;
    attachCoating(out);
    return out;
  }

  if (base.type === 'doublet') {
    const out = {
      ...base,
      r1: pioRound(pioFinite(el.r1, 0), 6),
      r2: pioRound(pioFinite(el.r2, 0), 6),
      r3: pioRound(pioFinite(el.r3, 0), 6),
      k1: pioRound(pioFinite(el.k1, 0), 8),
      k2: pioRound(pioFinite(el.k2, 0), 8),
      k3: pioRound(pioFinite(el.k3, 0), 8),
      t1: pioRound(Math.max(0.5, pioFinite(el.t1, 6)), 6),
      t2: pioRound(Math.max(0.5, pioFinite(el.t2, 3.5)), 6),
      diameter: pioRound(Math.max(2, pioFinite(el.diameter, 34)), 6),
      glass1: GLASS_CATALOG[el.glass1] ? el.glass1 : 'N-BK7',
      glass2: GLASS_CATALOG[el.glass2] ? el.glass2 : 'N-SF11',
    };
    const asph1 = pioSanitizeAsph(el.asph1);
    const asph2 = pioSanitizeAsph(el.asph2);
    const asph3 = pioSanitizeAsph(el.asph3);
    if (asph1) out.asph1 = asph1;
    if (asph2) out.asph2 = asph2;
    if (asph3) out.asph3 = asph3;
    attachCoating(out);
    return out;
  }

  if (base.type === 'prism') {
    const out = {
      ...base,
      y: pioRound(pioFinite(el.y, 0), 6),
      rotation: pioRound(pioFinite(el.rotation, 0), 4),
      glass: GLASS_CATALOG[el.glass] ? el.glass : 'N-SF11',
    };
    if (Array.isArray(el.vertices) && el.vertices.length >= 3) {
      out.vertices = el.vertices.map(([vx, vy]) => [pioRound(pioFinite(vx, 0), 6), pioRound(pioFinite(vy, 0), 6)]);
    } else {
      out.size = pioRound(Math.max(6, pioFinite(el.size, 38)), 6);
      out.shape = String(el.shape || 'equilateral');
    }
    attachCoating(out);
    return out;
  }

  if (base.type === 'mirror') {
    const out = {
      ...base,
      y: pioRound(pioFinite(el.y, 0), 6),
      r: pioRound(pioFinite(el.r, 0), 6),
      k: pioRound(pioFinite(el.k, 0), 8),
      rotation: pioRound(pioFinite(el.rotation, 0), 4),
      diameter: pioRound(Math.max(4, pioFinite(el.diameter, 36)), 6),
      reflectivity: pioRound(Math.max(0.05, Math.min(1.0, pioFinite(el.reflectivity, 0.96))), 6),
    };
    const asph = pioSanitizeAsph(el.asph);
    if (asph) out.asph = asph;
    return out;
  }

  if (base.type === 'aperture') {
    return {
      ...base,
      diameter: pioRound(Math.max(1, pioFinite(el.diameter, 26)), 6),
      outerDiameter: pioRound(Math.max(pioFinite(el.diameter, 26) + 6, pioFinite(el.outerDiameter, 52)), 6),
      blades: Math.max(3, Math.min(15, Math.round(pioFinite(el.blades, 9)))),
    };
  }

  if (base.type === 'grating') {
    return {
      ...base,
      y: pioRound(pioFinite(el.y, 0), 6),
      rotation: pioRound(pioFinite(el.rotation, 0), 4),
      diameter: pioRound(Math.max(4, pioFinite(el.diameter, 38)), 6),
      mode: el.mode === 'reflection' ? 'reflection' : 'transmission',
      linesPerMm: pioRound(Math.max(10, pioFinite(el.linesPerMm, 600)), 4),
      orders: Array.isArray(el.orders) && el.orders.length > 0 ? el.orders.map((m) => Math.round(Number(m) || 0)) : [-1, 0, 1, 2],
      blazeAngleDeg: pioRound(pioFinite(el.blazeAngleDeg, 20), 4),
      blazeIndex: pioRound(pioFinite(el.blazeIndex, 1.52), 5),
      efficiency: pioRound(Math.max(0.05, Math.min(1.0, pioFinite(el.efficiency, 0.96))), 6),
    };
  }

  if (base.type === 'zoneplate') {
    const out = {
      ...base,
      y: pioRound(pioFinite(el.y, 0), 6),
      diameter: pioRound(Math.max(4, pioFinite(el.diameter, 40)), 6),
      focalLength0: pioRound(pioFinite(el.focalLength0, 120), 6),
      designWavelengthNm: pioRound(pioFinite(el.designWavelengthNm, FRAUNHOFER.d), 4),
      order: Math.round(pioFinite(el.order, 1)),
      doeProfile: el.doeProfile === 'binary' ? 'binary' : 'kinoform',
      efficiency: pioRound(Math.max(0.05, Math.min(1.0, pioFinite(el.efficiency, 0.98))), 6),
    };
    if (Array.isArray(el.orders) && el.orders.length > 0) {
      out.orders = el.orders.map((m) => Math.round(Number(m) || 0));
    }
    return out;
  }

  if (base.type === 'grin') {
    const profile = el.profile === 'mirage' ? 'mirage' : 'radial';
    const out = {
      ...base,
      y: pioRound(pioFinite(el.y, 0), 6),
      profile,
      length: pioRound(Math.max(4, pioFinite(el.length, profile === 'mirage' ? 116 : 78)), 6),
      diameter: pioRound(Math.max(6, pioFinite(el.diameter, profile === 'mirage' ? 46 : 30)), 6),
      n0: pioRound(pioFinite(el.n0, profile === 'mirage' ? 1.000277 : 1.62), 6),
    };
    if (profile === 'mirage') {
      out.mirageMode = el.mirageMode === 'superior' ? 'superior' : 'inferior';
      out.deltaN = pioRound(pioFinite(el.deltaN, out.mirageMode === 'superior' ? 0.055 : -0.055), 6);
      out.scaleHeight = pioRound(Math.max(0.8, pioFinite(el.scaleHeight, 11.5)), 6);
      if (Number.isFinite(el.yGround)) out.yGround = pioRound(el.yGround, 6);
    } else {
      out.g = pioRound(Math.max(1e-4, Math.abs(pioFinite(el.g, 0.042))), 6);
      out.glass = GLASS_CATALOG[el.glass] ? el.glass : 'F2';
      attachCoating(out);
    }
    return out;
  }

  return pioClone(el);
}

/**
 * Lossless export of a LumenForge optical bench state into native Prescription JSON.
 *
 * @param {object} state - LumenForgeApp state (or compatible object with elements, sensorX, source, etc.)
 * @param {object} options - { name, subtitle, viewBounds, pretty, asObject }
 * @returns {string|object}
 */
export function exportPrescriptionJSON(state, options = {}) {
  const st = state || {};
  const elements = Array.isArray(st.elements) ? st.elements : [];
  const src = st.source || {};
  const hints = st.opticsHints || {};
  const cam = options.viewBounds || st.viewBounds || st.camera || pioComputeAutoViewBounds(elements, st.sensorX, src);

  const payload = {
    format: 'lumenforge-prescription',
    schemaVersion: PRESCRIPTION_SCHEMA_VERSION,
    exportedAt: options.exportedAt || new Date().toISOString(),
    meta: {
      name: String(options.name || st.name || st.presetName || st.presetId || 'LumenForge Optical System'),
      subtitle: String(options.subtitle || st.subtitle || 'Native LumenForge optical prescription'),
      presetId: String(st.presetId || 'custom-import'),
    },
    sensorX: pioRound(pioFinite(st.sensorX, 100), 6),
    source: {
      type: src.type === 'point' || src.type === 'off-axis' ? src.type : 'collimated',
      x: pioRound(pioFinite(src.x, -22), 6),
      y: pioRound(pioFinite(src.y, 0), 6),
      angleDeg: pioRound(pioFinite(src.angleDeg, 0), 4),
      beamHeight: pioRound(Math.max(2, pioFinite(src.beamHeight, 30)), 6),
      spreadDeg: pioRound(Math.max(2, pioFinite(src.spreadDeg, 18)), 4),
      rayCount: Math.max(3, Math.min(81, Math.round(pioFinite(src.rayCount, 25)))),
      wavelengthCount: Math.max(3, Math.min(31, Math.round(pioFinite(src.wavelengthCount, 11)))),
      aimX: pioRound(pioFinite(src.aimX, 28), 6),
    },
    opticsHints: {
      apertureBlades: Math.max(5, Math.min(13, Math.round(pioFinite(hints.apertureBlades, 9)))),
      anamorphicSqueeze: pioRound(Math.max(0.5, Math.min(3.0, pioFinite(hints.anamorphicSqueeze, 1.0))), 4),
      petzvalSwirl: pioRound(Math.max(0, Math.min(1.5, pioFinite(hints.petzvalSwirl, 0.2))), 4),
      bokehScene: ['night-city', 'starfield', 'res-chart'].includes(hints.bokehScene)
        ? hints.bokehScene
        : 'night-city',
    },
    camera: {
      minX: pioRound(pioFinite(cam.minX, -26), 4),
      maxX: pioRound(pioFinite(cam.maxX, 150), 4),
      centerY: pioRound(pioFinite(cam.centerY, 0), 4),
      halfY: pioRound(Math.max(10, pioFinite(cam.halfY, 48)), 4),
    },
    rendering: {
      hdrCaustics: st.hdrCaustics !== false,
      hdrExposure: pioRound(Math.max(0.1, Math.min(5.0, pioFinite(st.hdrExposure, 1.0))), 4),
      toneMapMode: st.toneMapMode === 'reinhard' ? 'reinhard' : 'aces',
      showGhosts: st.showGhosts !== false,
      boostGhosts: Boolean(st.boostGhosts),
      showSkewFan: Boolean(st.showSkewFan),
    },
    elements: elements.map((el, idx) => pioSerializeElement(el, idx)),
  };

  if (options.asObject) return payload;
  const indent = options.pretty === false ? 0 : 2;
  return JSON.stringify(payload, null, indent);
}

/**
 * Lossless import & validation of a native LumenForge Prescription JSON string or object.
 * Never throws uncaught exceptions — always returns a structured { ok, prescription | error }.
 */
export function importPrescriptionJSON(input) {
  const warnings = [];
  let data = null;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      return { ok: false, format: 'json', code: 'EMPTY_INPUT', error: 'Prescription JSON input is empty.' };
    }
    try {
      data = JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        format: 'json',
        code: 'JSON_PARSE_ERROR',
        error: `Malformed JSON syntax: ${err?.message || 'Unable to parse JSON.'}`,
      };
    }
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    data = input;
  } else {
    return {
      ok: false,
      format: 'json',
      code: 'INVALID_TYPE',
      error: 'Expected a JSON string or prescription object.',
    };
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, format: 'json', code: 'INVALID_ROOT', error: 'Prescription root must be a JSON object.' };
  }

  if (data.format && data.format !== 'lumenforge-prescription') {
    return {
      ok: false,
      format: 'json',
      code: 'UNSUPPORTED_FORMAT',
      error: `Unsupported JSON format "${String(data.format)}". Expected "lumenforge-prescription".`,
    };
  }

  if (!Array.isArray(data.elements) || data.elements.length === 0) {
    return {
      ok: false,
      format: 'json',
      code: 'EMPTY_ELEMENTS',
      error: 'Prescription JSON must contain a non-empty "elements" array.',
    };
  }

  const validTypes = new Set(['lens', 'doublet', 'prism', 'mirror', 'aperture', 'grating', 'zoneplate', 'grin']);
  const restoredElements = [];

  for (let i = 0; i < data.elements.length; i++) {
    const raw = data.elements[i];
    if (!raw || typeof raw !== 'object') {
      return {
        ok: false,
        format: 'json',
        code: 'INVALID_ELEMENT',
        error: `Element at index ${i} is not a valid object.`,
      };
    }
    const type = String(raw.type || '').toLowerCase();
    if (!validTypes.has(type)) {
      return {
        ok: false,
        format: 'json',
        code: 'UNKNOWN_ELEMENT_TYPE',
        error: `Element #${i + 1} has unsupported type "${String(raw.type)}".`,
      };
    }
    if (!Number.isFinite(Number(raw.x))) {
      return {
        ok: false,
        format: 'json',
        code: 'INVALID_COORDINATE',
        error: `Element #${i + 1} ("${raw.name || raw.id || type}") is missing a finite numeric x coordinate.`,
      };
    }

    const el = {
      id: String(raw.id || `imp-${type}-${i + 1}`),
      type,
      name: String(raw.name || `${type.toUpperCase()} #${i + 1}`),
      x: Number(raw.x),
      ...(Number.isFinite(Number(raw.y)) && Number(raw.y) !== 0 ? { y: Number(raw.y) } : {}),
      ...(raw.enabled === false ? { enabled: false } : {}),
    };

    const restoreCoating = () => {
      const cId = normalizeCoatingId(raw.coating || 'none');
      el.coating = cId;
      el.coatingLambdaNm = Number.isFinite(Number(raw.coatingLambdaNm)) && Number(raw.coatingLambdaNm) > 100
        ? Number(raw.coatingLambdaNm)
        : (COATING_RECIPES[cId]?.lambda0 || 550);
      if (Array.isArray(raw.coatingStack)) {
        const cleanStack = [];
        for (const lay of raw.coatingStack) {
          if (!lay || typeof lay !== 'object') continue;
          const mat = COATING_MATERIALS[lay.material] ? lay.material : 'MGF2';
          if (lay.material && !COATING_MATERIALS[lay.material]) {
            warnings.push(`Unknown coating material "${lay.material}" on ${el.name}; fell back to MgF2.`);
          }
          const item = {
            material: mat,
            qwot: Number.isFinite(Number(lay.qwot)) ? Math.max(0, Number(lay.qwot)) : 1.0,
          };
          if (Number.isFinite(Number(lay.thicknessNm)) && Number(lay.thicknessNm) >= 0) {
            item.thicknessNm = Number(lay.thicknessNm);
          }
          cleanStack.push(item);
        }
        if (cleanStack.length > 0 || cId === 'custom') {
          el.coatingStack = cleanStack;
        }
      }
    };

    const resolveGlass = (gRaw, fallback = 'N-BK7') => {
      if (GLASS_CATALOG[gRaw]) return gRaw;
      const mapped = mapZemaxGlass(gRaw);
      if (mapped.glassId) {
        if (mapped.warning) warnings.push(mapped.warning);
        return mapped.glassId;
      }
      warnings.push(`Glass "${String(gRaw)}" on ${el.name} defaulted to ${fallback}.`);
      return fallback;
    };

    if (type === 'lens') {
      el.r1 = pioFinite(raw.r1, 0);
      el.r2 = pioFinite(raw.r2, 0);
      el.k1 = pioFinite(raw.k1, 0);
      el.k2 = pioFinite(raw.k2, 0);
      const a1 = pioSanitizeAsph(raw.asph1);
      const a2 = pioSanitizeAsph(raw.asph2);
      if (a1) el.asph1 = a1;
      if (a2) el.asph2 = a2;
      el.thickness = Math.max(0.5, pioFinite(raw.thickness, 6));
      el.diameter = Math.max(2, pioFinite(raw.diameter, 32));
      if (raw.cylindrical === 'y' || raw.cylindrical === 'z') el.cylindrical = raw.cylindrical;
      el.glass = resolveGlass(raw.glass, 'N-BK7');
      restoreCoating();
    } else if (type === 'doublet') {
      el.r1 = pioFinite(raw.r1, 0);
      el.r2 = pioFinite(raw.r2, 0);
      el.r3 = pioFinite(raw.r3, 0);
      el.k1 = pioFinite(raw.k1, 0);
      el.k2 = pioFinite(raw.k2, 0);
      el.k3 = pioFinite(raw.k3, 0);
      const a1 = pioSanitizeAsph(raw.asph1);
      const a2 = pioSanitizeAsph(raw.asph2);
      const a3 = pioSanitizeAsph(raw.asph3);
      if (a1) el.asph1 = a1;
      if (a2) el.asph2 = a2;
      if (a3) el.asph3 = a3;
      el.t1 = Math.max(0.5, pioFinite(raw.t1, 6));
      el.t2 = Math.max(0.5, pioFinite(raw.t2, 3.5));
      el.diameter = Math.max(2, pioFinite(raw.diameter, 34));
      el.glass1 = resolveGlass(raw.glass1, 'N-BK7');
      el.glass2 = resolveGlass(raw.glass2, 'N-SF11');
      restoreCoating();
    } else if (type === 'prism') {
      el.y = pioFinite(raw.y, 0);
      el.rotation = pioFinite(raw.rotation, 0);
      if (Array.isArray(raw.vertices) && raw.vertices.length >= 3) {
        el.vertices = raw.vertices.map((pt) => [pioFinite(pt?.[0], 0), pioFinite(pt?.[1], 0)]);
      } else {
        el.size = Math.max(6, pioFinite(raw.size, 38));
        el.shape = String(raw.shape || 'equilateral');
      }
      el.glass = resolveGlass(raw.glass, 'N-SF11');
      restoreCoating();
    } else if (type === 'mirror') {
      el.y = pioFinite(raw.y, 0);
      el.r = pioFinite(raw.r, 0);
      el.k = pioFinite(raw.k, 0);
      const am = pioSanitizeAsph(raw.asph);
      if (am) el.asph = am;
      el.rotation = pioFinite(raw.rotation, 0);
      el.diameter = Math.max(4, pioFinite(raw.diameter, 36));
      el.reflectivity = Math.max(0.05, Math.min(1.0, pioFinite(raw.reflectivity, 0.96)));
    } else if (type === 'aperture') {
      el.diameter = Math.max(1, pioFinite(raw.diameter, 26));
      el.outerDiameter = Math.max(el.diameter + 6, pioFinite(raw.outerDiameter, 52));
      el.blades = Math.max(3, Math.min(15, Math.round(pioFinite(raw.blades, 9))));
    } else if (type === 'grating') {
      el.y = pioFinite(raw.y, 0);
      el.rotation = pioFinite(raw.rotation, 0);
      el.diameter = Math.max(4, pioFinite(raw.diameter, 38));
      el.mode = raw.mode === 'reflection' ? 'reflection' : 'transmission';
      el.linesPerMm = Math.max(10, pioFinite(raw.linesPerMm, 600));
      el.orders = Array.isArray(raw.orders) && raw.orders.length > 0 ? raw.orders.map((m) => Math.round(Number(m) || 0)) : [-1, 0, 1, 2];
      el.blazeAngleDeg = pioFinite(raw.blazeAngleDeg, 20);
      el.blazeIndex = pioFinite(raw.blazeIndex, 1.52);
      el.efficiency = Math.max(0.05, Math.min(1.0, pioFinite(raw.efficiency, 0.96)));
    } else if (type === 'zoneplate') {
      el.y = pioFinite(raw.y, 0);
      el.diameter = Math.max(4, pioFinite(raw.diameter, 40));
      el.focalLength0 = pioFinite(raw.focalLength0, 120);
      el.designWavelengthNm = pioFinite(raw.designWavelengthNm, FRAUNHOFER.d);
      el.order = Math.round(pioFinite(raw.order, 1));
      el.doeProfile = raw.doeProfile === 'binary' ? 'binary' : 'kinoform';
      el.efficiency = Math.max(0.05, Math.min(1.0, pioFinite(raw.efficiency, 0.98)));
      if (Array.isArray(raw.orders) && raw.orders.length > 0) {
        el.orders = raw.orders.map((m) => Math.round(Number(m) || 0));
      }
    } else if (type === 'grin') {
      const profile = raw.profile === 'mirage' ? 'mirage' : 'radial';
      el.y = pioFinite(raw.y, 0);
      el.profile = profile;
      el.length = Math.max(4, pioFinite(raw.length, profile === 'mirage' ? 116 : 78));
      el.diameter = Math.max(6, pioFinite(raw.diameter, profile === 'mirage' ? 46 : 30));
      el.n0 = pioFinite(raw.n0, profile === 'mirage' ? 1.000277 : 1.62);
      if (profile === 'mirage') {
        el.mirageMode = raw.mirageMode === 'superior' ? 'superior' : 'inferior';
        el.deltaN = pioFinite(raw.deltaN, el.mirageMode === 'superior' ? 0.055 : -0.055);
        el.scaleHeight = Math.max(0.8, pioFinite(raw.scaleHeight, 11.5));
        if (Number.isFinite(Number(raw.yGround))) el.yGround = Number(raw.yGround);
      } else {
        el.g = Math.max(1e-4, Math.abs(pioFinite(raw.g, 0.042)));
        el.glass = resolveGlass(raw.glass || 'F2', 'F2');
        restoreCoating();
      }
    }

    restoredElements.push(el);
  }

  const rawSrc = data.source && typeof data.source === 'object' ? data.source : {};
  const source = {
    type: rawSrc.type === 'point' || rawSrc.type === 'off-axis' ? rawSrc.type : 'collimated',
    x: pioFinite(rawSrc.x, -22),
    y: pioFinite(rawSrc.y, 0),
    angleDeg: pioFinite(rawSrc.angleDeg, 0),
    beamHeight: Math.max(2, pioFinite(rawSrc.beamHeight, 30)),
    spreadDeg: Math.max(2, pioFinite(rawSrc.spreadDeg, 18)),
    rayCount: Math.max(3, Math.min(81, Math.round(pioFinite(rawSrc.rayCount, 25)))),
    wavelengthCount: Math.max(3, Math.min(31, Math.round(pioFinite(rawSrc.wavelengthCount, 11)))),
    aimX: pioFinite(rawSrc.aimX, 28),
  };

  let sensorX = Number(data.sensorX);
  if (!Number.isFinite(sensorX)) {
    const p = computeParaxialABCD(restoredElements, FRAUNHOFER.d, source.beamHeight);
    sensorX = p.valid && Number.isFinite(p.focalX) ? p.focalX : 100;
    warnings.push('Missing sensorX; snapped to paraxial focal plane.');
  }

  const rawHints = data.opticsHints && typeof data.opticsHints === 'object' ? data.opticsHints : {};
  const irisEl = restoredElements.find((e) => e.type === 'aperture');
  const opticsHints = {
    apertureBlades: Math.max(5, Math.min(13, Math.round(pioFinite(rawHints.apertureBlades, irisEl?.blades ?? 9)))),
    anamorphicSqueeze: Math.max(0.5, Math.min(3.0, pioFinite(rawHints.anamorphicSqueeze, 1.0))),
    petzvalSwirl: Math.max(0, Math.min(1.5, pioFinite(rawHints.petzvalSwirl, 0.2))),
    bokehScene: ['night-city', 'starfield', 'res-chart'].includes(rawHints.bokehScene)
      ? rawHints.bokehScene
      : 'night-city',
  };

  const rawCam = data.camera || data.viewBounds;
  const viewBounds = rawCam && typeof rawCam === 'object' && Number.isFinite(Number(rawCam.minX)) && Number.isFinite(Number(rawCam.maxX))
    ? {
        minX: Number(rawCam.minX),
        maxX: Number(rawCam.maxX),
        centerY: pioFinite(rawCam.centerY, 0),
        halfY: Math.max(10, pioFinite(rawCam.halfY, 48)),
      }
    : pioComputeAutoViewBounds(restoredElements, sensorX, source);

  const rawRend = data.rendering && typeof data.rendering === 'object' ? data.rendering : null;
  const rendering = rawRend
    ? {
        hdrCaustics: rawRend.hdrCaustics !== false,
        hdrExposure: Math.max(0.1, Math.min(5.0, pioFinite(rawRend.hdrExposure, 1.0))),
        toneMapMode: rawRend.toneMapMode === 'reinhard' ? 'reinhard' : 'aces',
        showGhosts: rawRend.showGhosts !== false,
        boostGhosts: Boolean(rawRend.boostGhosts),
        showSkewFan: Boolean(rawRend.showSkewFan),
      }
    : null;

  const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};

  return {
    ok: true,
    format: 'json',
    warnings,
    prescription: {
      name: String(meta.name || data.name || 'Imported LumenForge Prescription'),
      subtitle: String(meta.subtitle || 'Loaded from LumenForge Prescription JSON'),
      presetId: String(meta.presetId || 'custom-json'),
      elements: restoredElements,
      sensorX,
      source,
      opticsHints,
      viewBounds,
      rendering,
    },
  };
}

/**
 * Normalize raw .zmx text (strips UTF-16LE null bytes / BOM if loaded from Windows OpticStudio).
 */
function pioNormalizeZmxText(raw) {
  let str = String(raw);
  // Strip UTF-8 / UTF-16 BOM
  if (str.charCodeAt(0) === 0xfeff) str = str.slice(1);
  // If file was UTF-16LE decoded as Latin1/UTF-8, strip interleaved \u0000 bytes
  if (str.includes('\u0000')) {
    str = str.replace(/\u0000/g, '');
  }
  return str;
}

/**
 * Parse a real Zemax OpticStudio ASCII Sequential (.zmx) file into a LumenForge prescription.
 * Automatically groups adjacent glass surfaces into singlet lenses, cemented doublets,
 * mirrors, iris aperture stops, and the image sensor plane.
 *
 * Never throws uncaught exceptions — returns { ok: false, error, code } on malformed input.
 */
export function parseZemaxZMX(zmxText, options = {}) {
  if (typeof zmxText !== 'string') {
    return { ok: false, format: 'zmx', code: 'INVALID_TYPE', error: 'Zemax .zmx input must be a text string.' };
  }
  const normalized = pioNormalizeZmxText(zmxText);
  const trimmed = normalized.trim();
  if (!trimmed) {
    return { ok: false, format: 'zmx', code: 'EMPTY_INPUT', error: 'Zemax .zmx input is empty.' };
  }

  const lines = normalized.split(/\r?\n/);
  const warnings = [];

  let title = '';
  let note0 = '';
  let unitCode = 'MM';
  let unitScale = 1.0;
  let enpdRaw = null;
  let explicitStartX = null;
  let maxFieldAngleDeg = 0;

  const surfaces = [];
  let curSurf = null;
  let tokenRecognizedCount = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const line = rawLine.trim();
    if (!line || line.startsWith('!') || line.startsWith('#')) continue;

    const match = line.match(/^([A-Za-z0-9_]+)(?:\s+(.*))?$/);
    if (!match) continue;

    const cmd = match[1].toUpperCase();
    const rest = (match[2] || '').trim();
    const parts = rest ? rest.split(/\s+/) : [];

    if (cmd === 'VERS' || cmd === 'MODE' || cmd === 'GCAT' || cmd === 'ENVD' || cmd === 'PWAV' || cmd === 'WWGT') {
      tokenRecognizedCount++;
      continue;
    }

    if (cmd === 'NAME') {
      tokenRecognizedCount++;
      if (rest) title = rest;
      continue;
    }

    if (cmd === 'NOTE') {
      tokenRecognizedCount++;
      const nIdx = parseInt(parts[0], 10);
      const noteText = rest.replace(/^\d+\s*/, '').trim();
      if (nIdx === 0 && noteText) note0 = noteText;
      if (noteText.startsWith('LF_START_X ')) {
        const sx = parseFloat(noteText.slice('LF_START_X '.length));
        if (Number.isFinite(sx)) explicitStartX = sx;
      }
      continue;
    }

    if (cmd === 'UNIT') {
      tokenRecognizedCount++;
      const u = (parts[0] || 'MM').toUpperCase();
      if (PIO_UNIT_SCALE_MM[u]) {
        unitCode = u;
        unitScale = PIO_UNIT_SCALE_MM[u];
      } else {
        warnings.push(`Unrecognized UNIT "${u}"; defaulting to MM.`);
      }
      continue;
    }

    if (cmd === 'ENPD') {
      tokenRecognizedCount++;
      const v = parseFloat(parts[0]);
      if (Number.isFinite(v) && v > 0) enpdRaw = v;
      continue;
    }

    if (cmd === 'FLDA' || cmd === 'YFLN') {
      tokenRecognizedCount++;
      for (const p of parts) {
        const ang = parseFloat(p);
        if (Number.isFinite(ang)) maxFieldAngleDeg = Math.max(maxFieldAngleDeg, Math.abs(ang));
      }
      continue;
    }

    if (cmd === 'SURF') {
      tokenRecognizedCount++;
      const idx = parseInt(parts[0], 10);
      if (!Number.isFinite(idx)) {
        return {
          ok: false,
          format: 'zmx',
          code: 'INVALID_SURF_INDEX',
          error: `Invalid SURF index on line ${lineIdx + 1}: "${line}".`,
        };
      }
      curSurf = {
        index: idx,
        type: 'STANDARD',
        comment: '',
        curv: 0,
        disz: 0,
        diszInfinity: false,
        glassRaw: null,
        glassId: null,
        isMirror: false,
        isStop: false,
        semiDiam: 0,
        conic: 0,
        parms: {},
        coatRaw: '',
        coatingId: 'none',
      };
      surfaces.push(curSurf);
      continue;
    }

    if (!curSurf) continue;

    if (cmd === 'TYPE') {
      tokenRecognizedCount++;
      curSurf.type = (parts[0] || 'STANDARD').toUpperCase();
      if (curSurf.type !== 'STANDARD' && curSurf.type !== 'EVENASPH') {
        warnings.push(`SURF ${curSurf.index}: TYPE "${curSurf.type}" treated as STANDARD spherical/conic.`);
      }
    } else if (cmd === 'COMM') {
      curSurf.comment = rest;
    } else if (cmd === 'CURV') {
      const c = parseFloat(parts[0]);
      if (!Number.isFinite(c)) {
        return {
          ok: false,
          format: 'zmx',
          code: 'INVALID_CURV',
          error: `Invalid numeric CURV value on SURF ${curSurf.index} (line ${lineIdx + 1}).`,
        };
      }
      curSurf.curv = c;
    } else if (cmd === 'DISZ') {
      const tok = (parts[0] || '').toUpperCase();
      if (tok === 'INFINITY' || tok === 'INF') {
        curSurf.disz = Infinity;
        curSurf.diszInfinity = true;
      } else {
        const d = parseFloat(parts[0]);
        if (!Number.isFinite(d)) {
          return {
            ok: false,
            format: 'zmx',
            code: 'INVALID_DISZ',
            error: `Invalid numeric DISZ value on SURF ${curSurf.index} (line ${lineIdx + 1}).`,
          };
        }
        curSurf.disz = d;
      }
    } else if (cmd === 'GLAS') {
      const gTok = parts[0] || '';
      const mapped = mapZemaxGlass(gTok);
      curSurf.glassRaw = gTok;
      curSurf.glassId = mapped.glassId;
      curSurf.isMirror = mapped.isMirror;
      if (mapped.warning) warnings.push(`SURF ${curSurf.index}: ${mapped.warning}`);
    } else if (cmd === 'STOP') {
      curSurf.isStop = true;
    } else if (cmd === 'DIAM') {
      const sd = parseFloat(parts[0]);
      if (Number.isFinite(sd) && sd >= 0) {
        curSurf.semiDiam = sd;
      }
    } else if (cmd === 'CONI') {
      const k = parseFloat(parts[0]);
      if (!Number.isFinite(k)) {
        return {
          ok: false,
          format: 'zmx',
          code: 'INVALID_CONI',
          error: `Invalid numeric CONI value on SURF ${curSurf.index} (line ${lineIdx + 1}).`,
        };
      }
      curSurf.conic = k;
    } else if (cmd === 'PARM') {
      const pIdx = parseInt(parts[0], 10);
      const pVal = parseFloat(parts[1]);
      if (Number.isFinite(pIdx) && Number.isFinite(pVal)) {
        curSurf.parms[pIdx] = pVal;
      }
    } else if (cmd === 'COAT') {
      curSurf.coatRaw = parts[0] || '';
      const cm = mapZemaxCoating(curSurf.coatRaw);
      curSurf.coatingId = cm.coatingId;
      if (cm.warning) warnings.push(`SURF ${curSurf.index}: ${cm.warning}`);
    }
  }

  if (surfaces.length < 2 || tokenRecognizedCount === 0) {
    return {
      ok: false,
      format: 'zmx',
      code: 'NO_SURFACES',
      error: 'No valid Zemax sequential SURF blocks found. Ensure file contains SURF 0..N blocks.',
    };
  }

  // Convert raw surface values into millimeters
  const toRadiusMm = (curvUnit) => {
    const cMm = curvUnit / unitScale;
    if (!Number.isFinite(cMm) || Math.abs(cMm) < PIO_PLANO_CURV_EPS) return 0;
    const r = 1 / cMm;
    return Math.abs(r) >= PIO_PLANO_R_LIMIT ? 0 : pioRound(r, 6);
  };

  const toAsphMm = (surf) => {
    if (surf.type !== 'EVENASPH' && !surf.parms[2] && !surf.parms[3] && !surf.parms[4] && !surf.parms[5]) {
      return null;
    }
    // A_(2m) scales as unitScale^(1 - 2m) when converting lens units -> mm
    const s = unitScale;
    const a4 = pioFinite(surf.parms[2], 0) / Math.pow(s, 3);
    const a6 = pioFinite(surf.parms[3], 0) / Math.pow(s, 5);
    const a8 = pioFinite(surf.parms[4], 0) / Math.pow(s, 7);
    const a10 = pioFinite(surf.parms[5], 0) / Math.pow(s, 9);
    return pioSanitizeAsph({ a4, a6, a8, a10 });
  };

  const toThickMm = (surf) => (surf.diszInfinity || !Number.isFinite(surf.disz) ? 0 : surf.disz * unitScale);
  const toDiamMm = (surf, fallback = 24) => (surf.semiDiam > 0 ? pioRound(surf.semiDiam * 2 * unitScale, 4) : fallback);

  // Determine start & end indices (SURF 0 is Object; last SURF is Image plane if air/plano or index === last)
  const startIdx = surfaces[0].index === 0 ? 1 : 0;
  const lastIdx = surfaces.length - 1;
  const hasDedicatedImageSurf = surfaces.length >= 3 && !surfaces[lastIdx].glassId && !surfaces[lastIdx].isMirror;
  const optEndIdx = hasDedicatedImageSurf ? lastIdx - 1 : lastIdx;

  // Estimate fallback clear diameter from ENPD or max surface semi-diameter
  const enpdMm = enpdRaw ? enpdRaw * unitScale : null;
  let maxSemiMm = 0;
  for (let i = startIdx; i <= optEndIdx; i++) {
    maxSemiMm = Math.max(maxSemiMm, surfaces[i].semiDiam * unitScale);
  }
  const defaultDiamMm = Math.max(12, maxSemiMm > 0 ? maxSemiMm * 2 : (enpdMm ? enpdMm * 1.3 : 28));

  const elements = [];
  let z = Number.isFinite(options.startX)
    ? options.startX
    : (Number.isFinite(explicitStartX) ? explicitStartX : 16.0);

  let lensCount = 0;
  let doubletCount = 0;
  let mirrorCount = 0;
  let stopCount = 0;
  let stopDiameterMm = null;
  let lastOpticalZ = z;

  const cleanSurfName = (surf, fallback) => {
    const raw = (surf?.comment || '').trim();
    if (!raw) return fallback;
    return raw.replace(/\s*\((Front|Rear|S1|S2|S3)\)\s*$/i, '').trim() || fallback;
  };

  let i = startIdx;
  while (i <= optEndIdx) {
    const s1 = surfaces[i];

    // 1. Reflective mirror surface
    if (s1.isMirror) {
      mirrorCount++;
      const diam = toDiamMm(s1, defaultDiamMm);
      const asph = toAsphMm(s1);
      elements.push({
        id: `zmx-mirror-${mirrorCount}`,
        type: 'mirror',
        name: cleanSurfName(s1, `Mirror M${mirrorCount}`),
        x: pioRound(z, 6),
        y: 0,
        r: toRadiusMm(s1.curv),
        k: pioRound(s1.conic, 8),
        ...(asph ? { asph } : {}),
        rotation: 0,
        diameter: diam,
        reflectivity: 0.97,
      });
      lastOpticalZ = z;
      z += Math.abs(toThickMm(s1));
      i += 1;
      continue;
    }

    // 2. Refractive glass run (singlet, cemented doublet, or cemented multi-element group)
    if (s1.glassId) {
      // Collect consecutive glass surfaces up to the exit-to-air surface
      let j = i;
      while (j < optEndIdx && surfaces[j].glassId) {
        j++;
      }
      // surfaces[i .. j-1] carry glass; surfaces[j] is the exit surface into air (if j <= optEndIdx and !surfaces[j].glassId)
      const glassLayers = j - i;
      const exitSurf = (j <= optEndIdx && !surfaces[j].glassId) ? surfaces[j] : null;

      if (glassLayers === 1 && exitSurf) {
        // Standard Singlet Lens (2 surfaces: s1 -> exitSurf)
        lensCount++;
        const t = Math.max(0.5, toThickMm(s1));
        const d1 = toDiamMm(s1, 0);
        const d2 = toDiamMm(exitSurf, 0);
        const diam = Math.max(d1, d2) || defaultDiamMm;
        const asph1 = toAsphMm(s1);
        const asph2 = toAsphMm(exitSurf);
        const coat = s1.coatingId !== 'none' ? s1.coatingId : exitSurf.coatingId;
        const xv1 = z;
        const xv2 = z + t;

        if (s1.isStop && d1 > 0) stopDiameterMm = d1;
        if (exitSurf.isStop && d2 > 0) stopDiameterMm = d2;

        elements.push({
          id: `zmx-lens-${lensCount}`,
          type: 'lens',
          name: cleanSurfName(s1, `L${lensCount} ${s1.glassId}`),
          x: pioRound(xv1 + t * 0.5, 6),
          r1: toRadiusMm(s1.curv),
          r2: toRadiusMm(exitSurf.curv),
          k1: pioRound(s1.conic, 8),
          k2: pioRound(exitSurf.conic, 8),
          ...(asph1 ? { asph1 } : {}),
          ...(asph2 ? { asph2 } : {}),
          thickness: pioRound(t, 6),
          diameter: diam,
          glass: s1.glassId,
          coating: coat,
          coatingLambdaNm: COATING_RECIPES[coat]?.lambda0 || 550,
        });

        lastOpticalZ = xv2;
        z = xv2 + toThickMm(exitSurf);
        i = j + 1;
        continue;
      }

      if (glassLayers === 2 && exitSurf) {
        // Cemented Doublet (3 surfaces: s1 [glass1] -> s2 [glass2] -> exitSurf [air])
        doubletCount++;
        const s2 = surfaces[i + 1];
        const t1 = Math.max(0.5, toThickMm(s1));
        const t2 = Math.max(0.5, toThickMm(s2));
        const d1 = toDiamMm(s1, 0);
        const d2 = toDiamMm(s2, 0);
        const d3 = toDiamMm(exitSurf, 0);
        const diam = Math.max(d1, d2, d3) || defaultDiamMm;
        const asph1 = toAsphMm(s1);
        const asph2 = toAsphMm(s2);
        const asph3 = toAsphMm(exitSurf);
        const coat = s1.coatingId !== 'none' ? s1.coatingId : exitSurf.coatingId;
        const xv1 = z;
        const xv3 = z + t1 + t2;

        if (s1.isStop && d1 > 0) stopDiameterMm = d1;
        if (exitSurf.isStop && d3 > 0) stopDiameterMm = d3;

        elements.push({
          id: `zmx-doublet-${doubletCount}`,
          type: 'doublet',
          name: cleanSurfName(s1, `G${doubletCount} ${s1.glassId}+${s2.glassId}`),
          x: pioRound(xv1 + (t1 + t2) * 0.5, 6),
          r1: toRadiusMm(s1.curv),
          r2: toRadiusMm(s2.curv),
          r3: toRadiusMm(exitSurf.curv),
          k1: pioRound(s1.conic, 8),
          k2: pioRound(s2.conic, 8),
          k3: pioRound(exitSurf.conic, 8),
          ...(asph1 ? { asph1 } : {}),
          ...(asph2 ? { asph2 } : {}),
          ...(asph3 ? { asph3 } : {}),
          t1: pioRound(t1, 6),
          t2: pioRound(t2, 6),
          diameter: diam,
          glass1: s1.glassId,
          glass2: s2.glassId,
          coating: coat,
          coatingLambdaNm: COATING_RECIPES[coat]?.lambda0 || 550,
        });

        lastOpticalZ = xv3;
        z = xv3 + toThickMm(exitSurf);
        i = j + 1;
        continue;
      }

      if (glassLayers >= 3 && exitSurf) {
        // Cemented Triplet (or higher): decompose into a cemented doublet + remaining layers cleanly
        doubletCount++;
        const s2 = surfaces[i + 1];
        const s3 = surfaces[i + 2];
        const t1 = Math.max(0.5, toThickMm(s1));
        const t2 = Math.max(0.5, toThickMm(s2));
        const diam = Math.max(toDiamMm(s1, 0), toDiamMm(s2, 0), toDiamMm(s3, 0)) || defaultDiamMm;
        const coat = s1.coatingId;
        elements.push({
          id: `zmx-doublet-${doubletCount}`,
          type: 'doublet',
          name: cleanSurfName(s1, `G${doubletCount} ${s1.glassId}+${s2.glassId}`),
          x: pioRound(z + (t1 + t2) * 0.5, 6),
          r1: toRadiusMm(s1.curv),
          r2: toRadiusMm(s2.curv),
          r3: toRadiusMm(s3.curv),
          k1: pioRound(s1.conic, 8),
          k2: pioRound(s2.conic, 8),
          k3: pioRound(s3.conic, 8),
          t1: pioRound(t1, 6),
          t2: pioRound(t2, 6),
          diameter: diam,
          glass1: s1.glassId,
          glass2: s2.glassId,
          coating: coat,
          coatingLambdaNm: COATING_RECIPES[coat]?.lambda0 || 550,
        });
        warnings.push(`SURF ${s1.index}: Cemented ${glassLayers}-glass group split into doublet + singlet with 0.02mm cement gap.`);
        lastOpticalZ = z + t1 + t2;
        z = lastOpticalZ + 0.02;
        i += 2;
        continue;
      }

      // Unclosed trailing glass surface
      return {
        ok: false,
        format: 'zmx',
        code: 'UNCLOSED_GLASS',
        error: `SURF ${s1.index} enters glass "${s1.glassId}" without a subsequent exit surface.`,
      };
    }

    // 3. Air-to-air Aperture Stop surface
    if (s1.isStop) {
      stopCount++;
      const diam = toDiamMm(s1, enpdMm || defaultDiamMm * 0.72);
      stopDiameterMm = diam;
      elements.push({
        id: `zmx-stop-${stopCount}`,
        type: 'aperture',
        name: cleanSurfName(s1, 'Aperture Stop'),
        x: pioRound(z, 6),
        diameter: diam,
        outerDiameter: pioRound(Math.max(diam + 18, defaultDiamMm + 12), 4),
        blades: 9,
      });
      lastOpticalZ = z;
      z += toThickMm(s1);
      i += 1;
      continue;
    }

    // 4. Dummy / air spacing surface
    z += toThickMm(s1);
    i += 1;
  }

  if (elements.length === 0) {
    return {
      ok: false,
      format: 'zmx',
      code: 'NO_OPTICAL_ELEMENTS',
      error: 'Zemax .zmx file contained no refractive lenses, mirrors, or aperture stops.',
    };
  }

  // Determine entrance beam height from ENPD, Stop diameter, or front lens clear aperture
  const frontLens = elements.find((e) => e.type === 'lens' || e.type === 'doublet');
  const beamHeight = pioRound(
    Math.max(
      4,
      Math.min(
        46,
        enpdMm || stopDiameterMm || (frontLens ? frontLens.diameter * 0.78 : 24)
      )
    ),
    3
  );

  // Determine Image Plane (sensorX) from accumulated Z thickness, falling back to paraxial focalX if needed
  let sensorX = pioRound(z, 6);
  const paraxial = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);
  if (!Number.isFinite(sensorX) || sensorX <= lastOpticalZ + 0.5) {
    if (paraxial.valid && Number.isFinite(paraxial.focalX) && paraxial.focalX > lastOpticalZ) {
      sensorX = pioRound(paraxial.focalX, 6);
      warnings.push('Image thickness was zero/missing; placed CMOS sensor at paraxial focus.');
    } else {
      sensorX = pioRound(lastOpticalZ + 45, 6);
    }
  }

  const firstElX = elements.reduce((m, e) => Math.min(m, e.x), 16);
  const source = {
    type: 'collimated',
    x: pioRound(Math.min(-18, firstElX - 30), 2),
    y: 0,
    angleDeg: 0,
    beamHeight,
    spreadDeg: 18,
    rayCount: 25,
    wavelengthCount: 11,
    aimX: pioRound(elements.find((e) => e.type === 'aperture')?.x ?? (firstElX + 12), 2),
  };

  const viewBounds = pioComputeAutoViewBounds(elements, sensorX, source);
  const eflBadge = paraxial.valid && Number.isFinite(paraxial.efl)
    ? `EFL ${paraxial.efl.toFixed(1)}mm · f/${paraxial.fNumber.toFixed(1)}`
    : `${elements.length} elements`;

  return {
    ok: true,
    format: 'zmx',
    warnings,
    meta: {
      unit: unitCode,
      surfaceCount: surfaces.length,
      enpdMm,
      maxFieldAngleDeg,
      paraxialEfl: paraxial.valid ? paraxial.efl : NaN,
      paraxialBfl: paraxial.valid ? paraxial.bfl : NaN,
      fNumber: paraxial.valid ? paraxial.fNumber : NaN,
    },
    prescription: {
      name: title || 'Imported Zemax .ZMX System',
      subtitle: note0 || `Zemax OpticStudio .zmx · ${eflBadge} (${elements.length} optical groups)`,
      presetId: 'custom-zmx',
      elements,
      sensorX,
      source,
      opticsHints: {
        apertureBlades: elements.find((e) => e.type === 'aperture')?.blades || 9,
        anamorphicSqueeze: 1.0,
        petzvalSwirl: 0.22,
        bokehScene: 'night-city',
      },
      viewBounds,
      rendering: null,
    },
  };
}

/**
 * Export a LumenForge optical bench state into standards-compliant Zemax OpticStudio ASCII (.zmx).
 * Round-trippable back into parseZemaxZMX with < 0.01% EFL drift.
 */
export function exportZemaxZMX(state, options = {}) {
  const st = state || {};
  const rawElements = Array.isArray(st.elements) ? st.elements : [];
  const active = rawElements.filter((e) => e && e.enabled !== false);
  const name = String(options.name || st.name || st.presetName || st.presetId || 'LumenForge Optical Bench')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  const beamHeight = pioFinite(st.source?.beamHeight, 30);
  const sensorX = pioFinite(st.sensorX, 100);

  // Order sequential elements left-to-right by front vertex coordinate
  const leadingVertexX = (el) => {
    if (el.type === 'lens') return pioFinite(el.x, 0) - Math.max(0.5, pioFinite(el.thickness, 6)) * 0.5;
    if (el.type === 'doublet') {
      return pioFinite(el.x, 0) - (Math.max(0.5, pioFinite(el.t1, 6)) + Math.max(0.5, pioFinite(el.t2, 3.5))) * 0.5;
    }
    return pioFinite(el.x, 0);
  };

  const sequentialEls = active
    .filter((e) => e.type === 'lens' || e.type === 'doublet' || e.type === 'aperture' || e.type === 'mirror')
    .sort((a, b) => leadingVertexX(a) - leadingVertexX(b));

  const skippedPrisms = active.filter((e) => e.type === 'prism');
  const hasExplicitStop = sequentialEls.some((e) => e.type === 'aperture');

  const seqSurfs = [];
  const curvFromR = (r) => {
    if (!r || !Number.isFinite(r) || Math.abs(r) >= PIO_PLANO_R_LIMIT) return 0;
    return 1 / r;
  };

  for (const el of sequentialEls) {
    if (el.type === 'lens') {
      const t = Math.max(0.5, pioFinite(el.thickness, 6));
      const xv1 = pioFinite(el.x, 0) - t * 0.5;
      const xv2 = xv1 + t;
      const semi = Math.max(1, pioFinite(el.diameter, 30) * 0.5);
      const coat = toZemaxCoatingName(el.coating);

      seqSurfs.push({
        x: xv1,
        comment: `${el.name || 'Lens'} (Front)`,
        curv: curvFromR(el.r1),
        conic: pioFinite(el.k1, 0),
        asph: pioSanitizeAsph(el.asph1),
        glass: toZemaxGlassName(el.glass || 'N-BK7'),
        semiDiam: semi,
        coat,
        isStop: false,
      });
      seqSurfs.push({
        x: xv2,
        comment: `${el.name || 'Lens'} (Rear)`,
        curv: curvFromR(el.r2),
        conic: pioFinite(el.k2, 0),
        asph: pioSanitizeAsph(el.asph2),
        glass: '',
        semiDiam: semi,
        coat,
        isStop: false,
      });
    } else if (el.type === 'doublet') {
      const t1 = Math.max(0.5, pioFinite(el.t1, 6));
      const t2 = Math.max(0.5, pioFinite(el.t2, 3.5));
      const xv1 = pioFinite(el.x, 0) - (t1 + t2) * 0.5;
      const xv2 = xv1 + t1;
      const xv3 = xv2 + t2;
      const semi = Math.max(1, pioFinite(el.diameter, 34) * 0.5);
      const coat = toZemaxCoatingName(el.coating);

      seqSurfs.push({
        x: xv1,
        comment: `${el.name || 'Doublet'} (S1)`,
        curv: curvFromR(el.r1),
        conic: pioFinite(el.k1, 0),
        asph: pioSanitizeAsph(el.asph1),
        glass: toZemaxGlassName(el.glass1 || 'N-BK7'),
        semiDiam: semi,
        coat,
        isStop: false,
      });
      seqSurfs.push({
        x: xv2,
        comment: `${el.name || 'Doublet'} (S2)`,
        curv: curvFromR(el.r2),
        conic: pioFinite(el.k2, 0),
        asph: pioSanitizeAsph(el.asph2),
        glass: toZemaxGlassName(el.glass2 || 'N-SF11'),
        semiDiam: semi,
        coat: '',
        isStop: false,
      });
      seqSurfs.push({
        x: xv3,
        comment: `${el.name || 'Doublet'} (S3)`,
        curv: curvFromR(el.r3),
        conic: pioFinite(el.k3, 0),
        asph: pioSanitizeAsph(el.asph3),
        glass: '',
        semiDiam: semi,
        coat,
        isStop: false,
      });
    } else if (el.type === 'aperture') {
      seqSurfs.push({
        x: pioFinite(el.x, 0),
        comment: el.name || 'Aperture Stop',
        curv: 0,
        conic: 0,
        asph: null,
        glass: '',
        semiDiam: Math.max(0.5, pioFinite(el.diameter, 24) * 0.5),
        coat: '',
        isStop: true,
      });
    } else if (el.type === 'mirror') {
      seqSurfs.push({
        x: pioFinite(el.x, 0),
        comment: el.name || 'Mirror',
        curv: curvFromR(el.r),
        conic: pioFinite(el.k, 0),
        asph: pioSanitizeAsph(el.asph),
        glass: 'MIRROR',
        semiDiam: Math.max(1, pioFinite(el.diameter, 34) * 0.5),
        coat: '',
        isStop: false,
      });
    }
  }

  // If no explicit iris stop exists, mark SURF 1 as STOP for standards-compliant OpticStudio loading
  if (!hasExplicitStop && seqSurfs.length > 0) {
    seqSurfs[0].isStop = true;
  }

  const fmtNum = (n) => {
    if (!Number.isFinite(n) || Math.abs(n) < 1e-18) return '0.0';
    if (Math.abs(n) < 1e-4 || Math.abs(n) >= 1e6) return n.toExponential(10).toUpperCase();
    return Number(n.toFixed(10)).toString();
  };

  const out = [];
  out.push('VERS 190513 80 36214 L100001');
  out.push('MODE SEQ');
  out.push(`NAME ${name}`);
  out.push(`NOTE 0 Exported by LumenForge Spectral Optical Bench (v1.7)`);
  if (skippedPrisms.length > 0) {
    out.push(`NOTE 1 Non-sequential polygon prism(s) omitted from SEQ table: ${skippedPrisms.map((p) => p.name || p.id).join(', ')}`);
  }
  if (seqSurfs.length > 0) {
    out.push(`NOTE 9 LF_START_X ${fmtNum(seqSurfs[0].x)}`);
  }
  out.push('UNIT MM X W X CM MR CPMM');
  out.push(`ENPD ${fmtNum(beamHeight)}`);
  out.push('ENVD 2.00000000E+01 1.00000000E+00 0');
  out.push('GCAT SCHOTT MISC');
  out.push('WAVL 0.48613270 0.58756180 0.65627250');
  out.push('PWAV 2');
  out.push('WWGT 1.00000000 1.00000000 1.00000000');
  out.push('FLDA 0.0 7.0 14.0');

  // SURF 0: Object at Infinity
  out.push('SURF 0');
  out.push('  TYPE STANDARD');
  out.push('  CURV 0.0 0 0 0 0');
  out.push('  DISZ INFINITY');
  out.push('  DIAM 0.0 1 0 0 1 ""');

  // SURF 1..N: Sequential Optical Surfaces
  for (let i = 0; i < seqSurfs.length; i++) {
    const s = seqSurfs[i];
    const nextX = i < seqSurfs.length - 1 ? seqSurfs[i + 1].x : sensorX;
    const disz = Math.max(0, nextX - s.x);
    const hasAsph = Boolean(s.asph);

    out.push(`SURF ${i + 1}`);
    if (s.isStop) out.push('  STOP');
    out.push(`  TYPE ${hasAsph ? 'EVENASPH' : 'STANDARD'}`);
    if (s.comment) out.push(`  COMM ${s.comment}`);
    out.push(`  CURV ${fmtNum(s.curv)} 0 0 0 0`);
    out.push(`  DISZ ${fmtNum(disz)}`);
    if (s.glass) out.push(`  GLAS ${s.glass} 0 0 0 0 0 0`);
    out.push(`  DIAM ${fmtNum(s.semiDiam)} 1 0 0 1 ""`);
    if (Math.abs(s.conic) > 1e-12) {
      out.push(`  CONI ${fmtNum(s.conic)}`);
    }
    if (hasAsph) {
      out.push(`  PARM 1 0.0`);
      out.push(`  PARM 2 ${fmtNum(s.asph.a4)}`);
      out.push(`  PARM 3 ${fmtNum(s.asph.a6)}`);
      out.push(`  PARM 4 ${fmtNum(s.asph.a8)}`);
      out.push(`  PARM 5 ${fmtNum(s.asph.a10)}`);
    }
    if (s.coat) {
      out.push(`  COAT ${s.coat}`);
    }
  }

  // Final Image Plane (CMOS Sensor)
  out.push(`SURF ${seqSurfs.length + 1}`);
  out.push('  TYPE STANDARD');
  out.push('  COMM CMOS Image Plane');
  out.push('  CURV 0.0 0 0 0 0');
  out.push('  DISZ 0.0');
  out.push('  DIAM 18.0 1 0 0 1 ""');

  return out.join('\n') + '\n';
}

/**
 * Auto-detect and import either native LumenForge Prescription JSON or Zemax (.zmx) ASCII text.
 */
export function importOpticalPrescription(rawText, options = {}) {
  if (typeof rawText !== 'string') {
    if (rawText && typeof rawText === 'object') {
      return importPrescriptionJSON(rawText);
    }
    return {
      ok: false,
      format: 'unknown',
      code: 'INVALID_TYPE',
      error: 'Prescription input must be a .zmx ASCII string or JSON document.',
    };
  }
  const clean = pioNormalizeZmxText(rawText).trim();
  if (!clean) {
    return {
      ok: false,
      format: 'unknown',
      code: 'EMPTY_INPUT',
      error: 'Prescription text is empty. Paste a Zemax .zmx file or LumenForge JSON.',
    };
  }
  if (clean.startsWith('{') || clean.startsWith('[')) {
    return importPrescriptionJSON(clean);
  }
  return parseZemaxZMX(clean, options);
}

/**
 * Built-in verified classic Zemax (.zmx) prescriptions for 1-click offline loading & testing.
 */
export const BUILTIN_ZMX_PRESCRIPTIONS = [
  {
    id: 'cooke-triplet-50mm',
    name: 'Cooke Triplet 50mm f/3.5',
    shortName: 'Cooke Triplet 50mm',
    badge: 'US Patent 540,122',
    filename: 'cooke-triplet-50mm-f3.5.zmx',
    description: 'Classic H. Dennis Taylor 3-element crown-flint-crown triplet (N-BK7 / F2 / N-BK7, MgF₂ AR).',
    zmx: [
      'VERS 190513 80 36214 L100001',
      'MODE SEQ',
      'NAME US Patent Cooke Triplet 50mm f/3.5',
      'NOTE 0 Classic 3-element Cooke Triplet (N-BK7 / F2 / N-BK7) · 50mm f/3.5',
      'UNIT MM X W X CM MR CPMM',
      'ENPD 14.3',
      'ENVD 2.00000000E+01 1.00000000E+00 0',
      'GCAT SCHOTT',
      'WAVL 0.48613270 0.58756180 0.65627250',
      'PWAV 2',
      'FLDA 0.0 7.0 14.0',
      'SURF 0',
      '  TYPE STANDARD',
      '  CURV 0.0',
      '  DISZ INFINITY',
      '  DIAM 0.0',
      'SURF 1',
      '  TYPE STANDARD',
      '  COMM L1 Front Crown',
      '  CURV 0.06659164',
      '  DISZ 3.9605',
      '  GLAS N-BK7',
      '  DIAM 11.0',
      '  COAT MGF2',
      'SURF 2',
      '  TYPE STANDARD',
      '  COMM L1 Front Crown',
      '  CURV -0.01009973',
      '  DISZ 4.7856',
      '  DIAM 11.0',
      '  COAT MGF2',
      'SURF 3',
      '  TYPE STANDARD',
      '  COMM L2 Center Flint',
      '  CURV -0.06312334',
      '  DISZ 1.6502',
      '  GLAS F2',
      '  DIAM 8.5',
      '  COAT MGF2',
      'SURF 4',
      '  TYPE STANDARD',
      '  COMM L2 Center Flint',
      '  CURV 0.06695950',
      '  DISZ 1.3202',
      '  DIAM 8.5',
      '  COAT MGF2',
      'SURF 5',
      '  STOP',
      '  TYPE STANDARD',
      '  COMM 7-Blade Iris Stop',
      '  CURV 0.0',
      '  DISZ 3.9605',
      '  DIAM 7.15',
      'SURF 6',
      '  TYPE STANDARD',
      '  COMM L3 Rear Crown',
      '  CURV 0.01594695',
      '  DISZ 3.4654',
      '  GLAS N-BK7',
      '  DIAM 10.5',
      '  COAT MGF2',
      'SURF 7',
      '  TYPE STANDARD',
      '  COMM L3 Rear Crown',
      '  CURV -0.07390054',
      '  DISZ 41.88',
      '  DIAM 10.5',
      '  COAT MGF2',
      'SURF 8',
      '  TYPE STANDARD',
      '  COMM Image Plane',
      '  CURV 0.0',
      '  DISZ 0.0',
      '  DIAM 18.0',
    ].join('\n') + '\n',
  },
  {
    id: 'zeiss-tessar-50mm',
    name: 'Carl Zeiss Tessar 50mm f/2.8',
    shortName: 'Zeiss Tessar 50mm',
    badge: '4-El / 3-Grp Doublet',
    filename: 'zeiss-tessar-50mm-f2.8.zmx',
    description: 'Paul Rudolph 4-element / 3-group Tessar with rear cemented K5+N-LASF9 doublet & BBAR-4 T*.',
    zmx: [
      'VERS 190513 80 36214 L100001',
      'MODE SEQ',
      'NAME Carl Zeiss Tessar 50mm f/2.8',
      'NOTE 0 Classic 4-element / 3-group Tessar with rear cemented K5+N-LASF9 doublet · 50mm f/2.8',
      'UNIT MM X W X CM MR CPMM',
      'ENPD 17.85',
      'ENVD 2.00000000E+01 1.00000000E+00 0',
      'GCAT SCHOTT',
      'WAVL 0.48613270 0.58756180 0.65627250',
      'PWAV 2',
      'FLDA 0.0 7.0 14.0',
      'SURF 0',
      '  TYPE STANDARD',
      '  CURV 0.0',
      '  DISZ INFINITY',
      '  DIAM 0.0',
      'SURF 1',
      '  TYPE STANDARD',
      '  COMM L1 Front Crown',
      '  CURV 0.04185397',
      '  DISZ 3.6000',
      '  GLAS N-BK7',
      '  DIAM 11.5',
      '  COAT BBAR4',
      'SURF 2',
      '  TYPE STANDARD',
      '  COMM L1 Front Crown',
      '  CURV -0.00275524',
      '  DISZ 2.4500',
      '  DIAM 11.5',
      '  COAT BBAR4',
      'SURF 3',
      '  TYPE STANDARD',
      '  COMM L2 Center Flint',
      '  CURV -0.00690859',
      '  DISZ 1.5000',
      '  GLAS F2',
      '  DIAM 9.5',
      '  COAT BBAR4',
      'SURF 4',
      '  TYPE STANDARD',
      '  COMM L2 Center Flint',
      '  CURV 0.01957639',
      '  DISZ 1.8500',
      '  DIAM 9.5',
      '  COAT BBAR4',
      'SURF 5',
      '  STOP',
      '  TYPE STANDARD',
      '  COMM 9-Blade Iris Stop',
      '  CURV 0.0',
      '  DISZ 2.5000',
      '  DIAM 8.925',
      'SURF 6',
      '  TYPE STANDARD',
      '  COMM G3 Rear Cemented Doublet',
      '  CURV 0.00410872',
      '  DISZ 1.8000',
      '  GLAS K5',
      '  DIAM 11.0',
      '  COAT BBAR4',
      'SURF 7',
      '  TYPE STANDARD',
      '  COMM G3 Cemented Interface',
      '  CURV -0.01650987',
      '  DISZ 4.4000',
      '  GLAS N-LASF9',
      '  DIAM 11.0',
      'SURF 8',
      '  TYPE STANDARD',
      '  COMM G3 Rear Cemented Doublet',
      '  CURV -0.02046839',
      '  DISZ 38.58',
      '  DIAM 11.0',
      '  COAT BBAR4',
      'SURF 9',
      '  TYPE STANDARD',
      '  COMM Image Plane',
      '  CURV 0.0',
      '  DISZ 0.0',
      '  DIAM 18.0',
    ].join('\n') + '\n',
  },
  {
    id: 'asph-prime-50mm',
    name: 'Even-Asphere Prime 50mm f/1.4',
    shortName: 'Even-Asphere f/1.4',
    badge: 'EVENASPH · F_SILICA',
    filename: 'even-asphere-50mm-f1.4.zmx',
    description: 'Fast N-LASF9 EVENASPH (CONI + A4/A6) + Fused Silica corrector showcasing Zemax PARM 2..5.',
    zmx: [
      'VERS 190513 80 36214 L100001',
      'MODE SEQ',
      'NAME Even-Asphere Fast Prime 50mm f/1.4',
      'NOTE 0 Fast f/1.4 N-LASF9 Even-Asphere (k, A4, A6) + F_SILICA Corrector · BBAR-4 & V-Coat',
      'UNIT MM X W X CM MR CPMM',
      'ENPD 35.7',
      'ENVD 2.00000000E+01 1.00000000E+00 0',
      'GCAT SCHOTT MISC',
      'WAVL 0.48613270 0.58756180 0.65627250',
      'PWAV 2',
      'FLDA 0.0 7.0 14.0',
      'SURF 0',
      '  TYPE STANDARD',
      '  CURV 0.0',
      '  DISZ INFINITY',
      '  DIAM 0.0',
      'SURF 1',
      '  TYPE EVENASPH',
      '  COMM L1 Aspheric Objective',
      '  CURV 0.02183406',
      '  DISZ 9.0000',
      '  GLAS N-LASF9',
      '  DIAM 19.0',
      '  CONI -0.98461847',
      '  PARM 1 0.0',
      '  PARM 2 -3.51931373E-08',
      '  PARM 3 -1.14495133E-10',
      '  PARM 4 0.0',
      '  PARM 5 0.0',
      '  COAT BBAR4',
      'SURF 2',
      '  TYPE STANDARD',
      '  COMM L1 Aspheric Objective',
      '  CURV -0.00476190',
      '  DISZ 5.0000',
      '  DIAM 19.0',
      '  COAT BBAR4',
      'SURF 3',
      '  STOP',
      '  TYPE STANDARD',
      '  COMM 9-Blade Cinema Stop',
      '  CURV 0.0',
      '  DISZ 6.0000',
      '  DIAM 17.85',
      'SURF 4',
      '  TYPE STANDARD',
      '  COMM L2 Silica Corrector',
      '  CURV -0.01282051',
      '  DISZ 4.0000',
      '  GLAS F_SILICA',
      '  DIAM 18.0',
      '  COAT VCOAT550',
      'SURF 5',
      '  TYPE STANDARD',
      '  COMM L2 Silica Corrector',
      '  CURV -0.00645161',
      '  DISZ 30.494',
      '  DIAM 18.0',
      '  COAT VCOAT550',
      'SURF 6',
      '  TYPE STANDARD',
      '  COMM Image Plane',
      '  CURV 0.0',
      '  DISZ 0.0',
      '  DIAM 18.0',
    ].join('\n') + '\n',
  },
];
