import { clamp } from './noise';
import { PRESETS } from './presets';
import {
  createEmptySketch,
  createStarterSketch,
  DEFAULT_SKETCH_RESOLUTION,
  paintSketchBrush,
  randomizeSketch,
  type SketchBrushType,
  type TectonicSketch,
} from './sketchEditor';
import {
  EUSTATIC_MAX_M,
  EUSTATIC_MIN_M,
  type PresetId,
  type SliceConfig,
  type SliceMode,
  type ViewMode,
  type WorldSharePayload,
  type WorldSketchBase,
  type WorldSketchStroke,
} from './types';

export const WORLD_SHARE_VERSION = 1;
export const WORLD_HASH_PREFIX = '#world=';
export const MAX_HASH_STROKES = 180;
export const MAX_JSON_STROKES = 2000;

const VALID_PRESETS = new Set<PresetId>([
  'himalayan-collision',
  'pacific-subduction',
  'east-african-rift',
  'supercontinent-breakup',
  'custom-sketch',
]);

const VALID_SLICE_MODES = new Set<SliceMode>(['x', 'z', 'azimuth', 'corner', 'fence', 'none']);
const VALID_VIEW_MODES = new Set<ViewMode>(['biomes', 'hypsometric', 'tectonics', 'climate', 'xray']);
const VALID_BRUSHES = new Set<SketchBrushType>(['craton', 'trench', 'hotspot', 'rift', 'wind']);
const VALID_SKETCH_BASES = new Set<WorldSketchBase>(['empty', 'starter', 'random']);

const PRESET_TO_CODE: Record<PresetId, string> = {
  'himalayan-collision': 'hc',
  'pacific-subduction': 'ps',
  'east-african-rift': 'er',
  'supercontinent-breakup': 'sb',
  'custom-sketch': 'cs',
};
const CODE_TO_PRESET: Record<string, PresetId> = {
  hc: 'himalayan-collision',
  ps: 'pacific-subduction',
  er: 'east-african-rift',
  sb: 'supercontinent-breakup',
  cs: 'custom-sketch',
};

const SLICE_TO_CODE: Record<SliceMode, string> = {
  x: 'x',
  z: 'z',
  azimuth: 'a',
  corner: 'c',
  fence: 'f',
  none: 'n',
};
const CODE_TO_SLICE: Record<string, SliceMode> = {
  x: 'x',
  z: 'z',
  a: 'azimuth',
  c: 'corner',
  f: 'fence',
  n: 'none',
};

const VIEW_TO_CODE: Record<ViewMode, string> = {
  biomes: 'b',
  hypsometric: 'h',
  tectonics: 't',
  climate: 'c',
  xray: 'x',
};
const CODE_TO_VIEW: Record<string, ViewMode> = {
  b: 'biomes',
  h: 'hypsometric',
  t: 'tectonics',
  c: 'climate',
  x: 'xray',
};

const BRUSH_TO_CODE: Record<SketchBrushType, string> = {
  craton: 'c',
  trench: 't',
  hotspot: 'h',
  rift: 'r',
  wind: 'w',
};
const CODE_TO_BRUSH: Record<string, SketchBrushType> = {
  c: 'craton',
  t: 'trench',
  h: 'hotspot',
  r: 'rift',
  w: 'wind',
};

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

function roundN(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Pure UTF-8 Base64URL encoder (zero runtime/Node/DOM globals required).
 */
export function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (has1) out += B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (has2) out += B64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

/**
 * Hardened UTF-8 Base64URL decoder — returns null on invalid alphabet or malformed UTF-8.
 */
export function decodeBase64UrlUtf8(encoded: string): string | null {
  const clean = encoded.replace(/=+$/g, '').trim();
  if (clean.length === 0 || clean.length % 4 === 1) return null;

  const byteLen = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(byteLen);
  let p = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : -1;

    if (c0 >= 128 || c1 >= 128 || (c2 >= 128) || (c3 >= 128)) return null;
    const v0 = B64_LOOKUP[c0];
    const v1 = B64_LOOKUP[c1];
    const v2 = c2 >= 0 ? B64_LOOKUP[c2] : 0;
    const v3 = c3 >= 0 ? B64_LOOKUP[c3] : 0;
    if (v0 < 0 || v1 < 0 || (c2 >= 0 && v2 < 0) || (c3 >= 0 && v3 < 0)) return null;

    bytes[p++] = (v0 << 2) | (v1 >> 4);
    if (c2 >= 0 && p < byteLen) bytes[p++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    if (c3 >= 0 && p < byteLen) bytes[p++] = ((v2 & 0x03) << 6) | v3;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function sanitizeStroke(raw: unknown): WorldSketchStroke | null {
  if (Array.isArray(raw)) {
    if (raw.length < 4) return null;
    const brush = CODE_TO_BRUSH[String(raw[0])] ?? (VALID_BRUSHES.has(raw[0] as SketchBrushType) ? (raw[0] as SketchBrushType) : null);
    if (!brush) return null;
    const x = finiteOr(raw[1], Number.NaN);
    const z = finiteOr(raw[2], Number.NaN);
    const r = finiteOr(raw[3], Number.NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(r)) return null;
    const stroke: WorldSketchStroke = {
      b: brush,
      x: roundN(clamp(x, -1, 1), 3),
      z: roundN(clamp(z, -1, 1), 3),
      r: roundN(clamp(r, 0.06, 0.55), 3),
    };
    if (raw.length >= 5 && typeof raw[4] === 'number' && Number.isFinite(raw[4])) {
      stroke.s = roundN(clamp(raw[4], 0.08, 1.0), 3);
    }
    if (raw.length >= 7 && typeof raw[5] === 'number' && typeof raw[6] === 'number' && Number.isFinite(raw[5]) && Number.isFinite(raw[6])) {
      stroke.dx = roundN(clamp(raw[5], -2, 2), 3);
      stroke.dz = roundN(clamp(raw[6], -2, 2), 3);
    }
    return stroke;
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const brush = typeof obj.b === 'string' && VALID_BRUSHES.has(obj.b as SketchBrushType)
      ? (obj.b as SketchBrushType)
      : null;
    if (!brush) return null;
    const x = finiteOr(obj.x, Number.NaN);
    const z = finiteOr(obj.z, Number.NaN);
    const r = finiteOr(obj.r, Number.NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(r)) return null;
    const stroke: WorldSketchStroke = {
      b: brush,
      x: roundN(clamp(x, -1, 1), 3),
      z: roundN(clamp(z, -1, 1), 3),
      r: roundN(clamp(r, 0.06, 0.55), 3),
    };
    if (typeof obj.s === 'number' && Number.isFinite(obj.s)) {
      stroke.s = roundN(clamp(obj.s, 0.08, 1.0), 3);
    }
    if (typeof obj.dx === 'number' && typeof obj.dz === 'number' && Number.isFinite(obj.dx) && Number.isFinite(obj.dz)) {
      stroke.dx = roundN(clamp(obj.dx, -2, 2), 3);
      stroke.dz = roundN(clamp(obj.dz, -2, 2), 3);
    }
    return stroke;
  }

  return null;
}

/**
 * Normalizes and strictly validates a WorldSharePayload so every field stays in safe simulation bounds.
 */
export function normalizeWorldPayload(raw: unknown, maxStrokes = MAX_JSON_STROKES): WorldSharePayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const version = finiteOr(obj.version ?? obj.v, WORLD_SHARE_VERSION);
  if (version !== WORLD_SHARE_VERSION) return null;

  const rawPreset = obj.presetId ?? obj.p;
  let presetId: PresetId | null = null;
  if (typeof rawPreset === 'string') {
    if (VALID_PRESETS.has(rawPreset as PresetId)) {
      presetId = rawPreset as PresetId;
    } else if (rawPreset in CODE_TO_PRESET) {
      presetId = CODE_TO_PRESET[rawPreset];
    }
  }
  if (!presetId) return null;

  const presetDef = PRESETS[presetId];
  const seedRaw = finiteOr(obj.seed ?? obj.s, presetDef.defaultSeed);
  const seed = Math.round(clamp(Math.abs(seedRaw), 1, 999999));

  const ageMa = roundN(clamp(finiteOr(obj.ageMa ?? obj.a, presetDef.defaultAgeMa), 0, 500), 1);

  // Slice config (supports either full object `slice` or compact tuple `sl: [mode, pos, az, cx, cz]`)
  let slice: SliceConfig = { ...presetDef.defaultSlice };
  if (Array.isArray(obj.sl) && obj.sl.length >= 5) {
    const sm = CODE_TO_SLICE[String(obj.sl[0])] ?? (VALID_SLICE_MODES.has(obj.sl[0] as SliceMode) ? (obj.sl[0] as SliceMode) : null);
    if (!sm) return null;
    slice = {
      mode: sm,
      position: roundN(clamp(finiteOr(obj.sl[1], presetDef.defaultSlice.position), -0.95, 0.95), 3),
      azimuthDeg: Math.round(((finiteOr(obj.sl[2], presetDef.defaultSlice.azimuthDeg) % 360) + 360) % 360),
      cornerX: roundN(clamp(finiteOr(obj.sl[3], presetDef.defaultSlice.cornerX), -0.85, 0.85), 3),
      cornerZ: roundN(clamp(finiteOr(obj.sl[4], presetDef.defaultSlice.cornerZ), -0.85, 0.85), 3),
    };
  } else if (obj.slice && typeof obj.slice === 'object' && !Array.isArray(obj.slice)) {
    const sl = obj.slice as Record<string, unknown>;
    const rawMode = sl.mode;
    const sm =
      typeof rawMode === 'string' && VALID_SLICE_MODES.has(rawMode as SliceMode)
        ? (rawMode as SliceMode)
        : typeof rawMode === 'string' && rawMode in CODE_TO_SLICE
          ? CODE_TO_SLICE[rawMode]
          : null;
    if (!sm) return null;
    slice = {
      mode: sm,
      position: roundN(clamp(finiteOr(sl.position, presetDef.defaultSlice.position), -0.95, 0.95), 3),
      azimuthDeg: Math.round(((finiteOr(sl.azimuthDeg, presetDef.defaultSlice.azimuthDeg) % 360) + 360) % 360),
      cornerX: roundN(clamp(finiteOr(sl.cornerX, presetDef.defaultSlice.cornerX), -0.85, 0.85), 3),
      cornerZ: roundN(clamp(finiteOr(sl.cornerZ, presetDef.defaultSlice.cornerZ), -0.85, 0.85), 3),
    };
  }

  const rawView = obj.viewMode ?? obj.vm;
  let viewMode: ViewMode = 'biomes';
  if (typeof rawView === 'string') {
    if (VALID_VIEW_MODES.has(rawView as ViewMode)) {
      viewMode = rawView as ViewMode;
    } else if (rawView in CODE_TO_VIEW) {
      viewMode = CODE_TO_VIEW[rawView];
    }
  }

  const verticalExaggeration = roundN(
    clamp(finiteOr(obj.verticalExaggeration ?? obj.ex, 1.35), 0.8, 2.4),
    2
  );
  const planetaryCurvature = roundN(
    clamp(finiteOr(obj.planetaryCurvature ?? obj.cu, 0), 0, 1),
    3
  );
  const seaLevelMeters = Math.round(
    clamp(finiteOr(obj.seaLevelMeters ?? obj.se, 0), EUSTATIC_MIN_M, EUSTATIC_MAX_M)
  );

  const payload: WorldSharePayload = {
    version: WORLD_SHARE_VERSION,
    presetId,
    seed,
    ageMa,
    slice,
    viewMode,
    verticalExaggeration,
    planetaryCurvature,
    seaLevelMeters,
  };

  if (presetId === 'custom-sketch' || obj.sketchStrokes || obj.sk) {
    const rawBase = obj.sketchBase ?? obj.sb;
    if (typeof rawBase === 'string' && VALID_SKETCH_BASES.has(rawBase as WorldSketchBase)) {
      payload.sketchBase = rawBase as WorldSketchBase;
    } else if (rawBase === 'e') {
      payload.sketchBase = 'empty';
    } else if (rawBase === 'r') {
      payload.sketchBase = 'random';
    } else {
      payload.sketchBase = 'starter';
    }

    payload.sketchSeed = Math.round(clamp(Math.abs(finiteOr(obj.sketchSeed ?? obj.ss, seed)), 1, 999999));

    const rawWind = obj.sketchWind ?? obj.sw;
    if (Array.isArray(rawWind) && rawWind.length >= 2) {
      const wx = finiteOr(rawWind[0], 0.85);
      const wz = finiteOr(rawWind[1], -0.52);
      const len = Math.hypot(wx, wz);
      if (len > 1e-4) {
        payload.sketchWind = [roundN(wx / len, 3), roundN(wz / len, 3)];
      }
    }

    const rawStrokes = obj.sketchStrokes ?? obj.sk;
    if (Array.isArray(rawStrokes)) {
      const parsed: WorldSketchStroke[] = [];
      const limit = Math.min(rawStrokes.length, maxStrokes);
      for (let i = 0; i < limit; i++) {
        const st = sanitizeStroke(rawStrokes[i]);
        if (st) parsed.push(st);
      }
      payload.sketchStrokes = parsed;
    } else {
      payload.sketchStrokes = [];
    }
  }

  return payload;
}

/**
 * Encodes the current planet configuration (including optional custom sketch strokes)
 * into a compact Base64URL `#world=...` URL hash.
 */
export function encodeWorldHash(input: WorldSharePayload): string {
  const norm = normalizeWorldPayload(input, MAX_HASH_STROKES);
  if (!norm) {
    throw new Error('Cannot encode invalid WorldSharePayload');
  }

  const wire: Record<string, unknown> = {
    v: WORLD_SHARE_VERSION,
    p: PRESET_TO_CODE[norm.presetId],
    s: norm.seed,
    a: norm.ageMa,
    sl: [
      SLICE_TO_CODE[norm.slice.mode],
      roundN(norm.slice.position, 2),
      Math.round(norm.slice.azimuthDeg),
      roundN(norm.slice.cornerX, 2),
      roundN(norm.slice.cornerZ, 2),
    ],
    vm: VIEW_TO_CODE[norm.viewMode],
    ex: norm.verticalExaggeration,
    cu: norm.planetaryCurvature,
    se: norm.seaLevelMeters,
  };

  if (norm.presetId === 'custom-sketch') {
    wire.sb = norm.sketchBase === 'empty' ? 'e' : norm.sketchBase === 'random' ? 'r' : 's';
    wire.ss = norm.sketchSeed ?? norm.seed;
    if (norm.sketchWind) {
      wire.sw = norm.sketchWind;
    }
    if (norm.sketchStrokes && norm.sketchStrokes.length > 0) {
      wire.sk = norm.sketchStrokes.slice(0, MAX_HASH_STROKES).map((st) => {
        const code = BRUSH_TO_CODE[st.b];
        if (st.dx !== undefined && st.dz !== undefined) {
          return [code, st.x, st.z, st.r, st.s ?? 0.8, st.dx, st.dz];
        }
        if (st.s !== undefined && Math.abs(st.s - 0.8) > 0.01) {
          return [code, st.x, st.z, st.r, st.s];
        }
        return [code, st.x, st.z, st.r];
      });
    }
  }

  const json = JSON.stringify(wire);
  return `${WORLD_HASH_PREFIX}${encodeBase64UrlUtf8(json)}`;
}

/**
 * Decodes a `#world=...` hash or full URL containing `#world=...` into a validated WorldSharePayload.
 * Returns `null` cleanly for missing, corrupt, malformed, or unsupported hashes (never throws).
 */
export function decodeWorldHash(hashOrUrl: string): WorldSharePayload | null {
  if (typeof hashOrUrl !== 'string' || hashOrUrl.length === 0) return null;
  const idx = hashOrUrl.indexOf('#world=');
  let encoded = '';
  if (idx >= 0) {
    encoded = hashOrUrl.slice(idx + WORLD_HASH_PREFIX.length);
  } else if (hashOrUrl.startsWith('world=')) {
    encoded = hashOrUrl.slice('world='.length);
  } else {
    return null;
  }

  // Strip any trailing query or fragment parameters
  const ampIdx = encoded.indexOf('&');
  if (ampIdx >= 0) encoded = encoded.slice(0, ampIdx);
  if (encoded.length === 0 || encoded.length > 32768) return null;

  const decodedJson = decodeBase64UrlUtf8(encoded);
  if (!decodedJson) return null;

  try {
    const parsed: unknown = JSON.parse(decodedJson);
    return normalizeWorldPayload(parsed, MAX_HASH_STROKES);
  } catch {
    return null;
  }
}

/**
 * Serializes a WorldSharePayload into a human-readable JSON file format for download/archival.
 */
export function serializeWorldJson(input: WorldSharePayload): string {
  const norm = normalizeWorldPayload(input, MAX_JSON_STROKES);
  if (!norm) {
    throw new Error('Cannot serialize invalid WorldSharePayload');
  }
  const envelope = {
    app: 'strata-4d',
    schemaVersion: WORLD_SHARE_VERSION,
    ...norm,
  };
  return JSON.stringify(envelope, null, 2);
}

/**
 * Parses an imported JSON world file into a validated WorldSharePayload.
 * Returns `null` cleanly on malformed JSON or invalid schema (never throws).
 */
export function parseWorldJson(jsonText: string): WorldSharePayload | null {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0 || jsonText.length > 512_000) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return normalizeWorldPayload(parsed, MAX_JSON_STROKES);
  } catch {
    return null;
  }
}

/**
 * Deterministically reconstructs a full `TectonicSketch` by replaying its base layout & recorded strokes.
 */
export function reconstructSketchFromPayload(
  payload: WorldSharePayload,
  resolution = DEFAULT_SKETCH_RESOLUTION
): TectonicSketch {
  const seed = payload.sketchSeed ?? payload.seed;
  const base = payload.sketchBase ?? 'starter';
  const sketch =
    base === 'empty'
      ? createEmptySketch(resolution, seed)
      : base === 'random'
        ? randomizeSketch(seed, resolution)
        : createStarterSketch(resolution, seed);

  if (payload.sketchWind) {
    const [wx, wz] = payload.sketchWind;
    const len = Math.hypot(wx, wz);
    if (len > 1e-4) {
      sketch.windX = wx / len;
      sketch.windZ = wz / len;
    }
  }

  if (payload.sketchStrokes) {
    for (const st of payload.sketchStrokes) {
      paintSketchBrush(
        sketch,
        st.b,
        st.x,
        st.z,
        st.r,
        st.s ?? 0.8,
        st.dx ?? 0,
        st.dz ?? 0
      );
    }
  }

  return sketch;
}

/**
 * Triggers a client-side JSON file download in the browser.
 */
export function downloadWorldJson(jsonText: string, filename: string): void {
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
