import { AcousticSimulationResult } from './acoustics';
import {
  CeilingStyle,
  RoomConfig,
  SoundSourceNode,
  clampPointInsideRoom,
  getActiveSources,
  getNoiseCriterion,
  getTreatmentGeometrySpec,
  getTreatments,
} from './geometry';
import {
  MATERIALS,
  MaterialId,
  NOISE_CRITERIA,
  NoiseCriterionId,
  OCTAVE_BANDS,
} from './materials';
import { buildEnsembleSources } from './presets';

const VALID_MATERIALS = new Set<string>(Object.keys(MATERIALS));
const VALID_CEILINGS = new Set<string>(['flat', 'sloped', 'vaulted', 'dome']);
const VALID_NC = new Set<string>(Object.keys(NOISE_CRITERIA));

export const ROOM_HASH_PREFIX = '#room=';

interface CompactBlueprintPayload {
  /** Schema version */
  v: 1;
  /** Optional preset slug */
  p?: string;
  /** [width, height, length] */
  d: [number, number, number];
  /** ceiling style + rise */
  cs: CeilingStyle;
  cr: number;
  /** [floor, ceiling, front, back, left, right] */
  m: [MaterialId, MaterialId, MaterialId, MaterialId, MaterialId, MaterialId];
  /** baffle [enabled(0/1), xNorm, zNorm, widthFrac, heightFrac, angleDeg, material] */
  b: [0 | 1, number, number, number, number, number, MaterialId];
  /** treatments [bassTraps(0/1), ceilingCloud(0/1), qrdDiffuser(0/1)] */
  t: [0 | 1, 0 | 1, 0 | 1];
  /** ambient HVAC noise criterion */
  nc: NoiseCriterionId;
  /** primary source [x, y, z] */
  s: [number, number, number];
  /** listener [x, y, z, yawDeg] */
  l: [number, number, number, number];
  /** optional multi-source ensemble tuples [x, y, z, enabled(0/1), gain] */
  es?: Array<[number, number, number, 0 | 1, number]>;
  /** optional M24 fan-shaped hall wall splay angle (deg) */
  ws?: number;
  /** optional M24 coupled reverberation chamber toggle (0/1) */
  cc?: 0 | 1;
}

function roundNum(v: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * M20: Serialize a full RoomConfig into a compact, URL-safe `#room=...` hash string.
 */
export function encodeRoomConfigToHash(config: RoomConfig, presetId?: string): string {
  const tr = getTreatments(config);
  const payload: CompactBlueprintPayload = {
    v: 1,
    ...(presetId ? { p: presetId } : {}),
    d: [roundNum(config.width, 2), roundNum(config.height, 2), roundNum(config.length, 2)],
    cs: config.ceilingStyle,
    cr: roundNum(config.ceilingRise, 2),
    m: [
      config.materials.floor,
      config.materials.ceiling,
      config.materials.front,
      config.materials.back,
      config.materials.left,
      config.materials.right,
    ],
    b: [
      config.baffle.enabled ? 1 : 0,
      roundNum(config.baffle.xNorm, 3),
      roundNum(config.baffle.zNorm, 3),
      roundNum(config.baffle.widthFrac, 3),
      roundNum(config.baffle.heightFrac, 3),
      roundNum(config.baffle.angleDeg, 1),
      config.baffle.material,
    ],
    t: [tr.cornerBassTraps ? 1 : 0, tr.ceilingCloud ? 1 : 0, tr.qrdDiffuser ? 1 : 0],
    nc: getNoiseCriterion(config),
    s: [roundNum(config.source.x, 3), roundNum(config.source.y, 3), roundNum(config.source.z, 3)],
    l: [
      roundNum(config.listener.x, 3),
      roundNum(config.listener.y, 3),
      roundNum(config.listener.z, 3),
      roundNum(((config.listenerYawDeg % 360) + 360) % 360, 1),
    ],
  };

  if (config.wallSplayDeg && config.wallSplayDeg > 0.01) {
    payload.ws = roundNum(clamp(config.wallSplayDeg, 0, 24), 1);
  }
  if (config.coupledChamber) {
    payload.cc = 1;
  }

  if (config.sources && config.sources.length > 0) {
    payload.es = config.sources.slice(0, 4).map((src) => [
      roundNum(src.position.x, 3),
      roundNum(src.position.y, 3),
      roundNum(src.position.z, 3),
      src.enabled ? 1 : 0,
      roundNum(src.gain, 2),
    ]);
  }

  return `${ROOM_HASH_PREFIX}${toBase64Url(JSON.stringify(payload))}`;
}

export interface DecodedBlueprintResult {
  config: RoomConfig;
  presetId?: string;
}

/**
 * M20: Decode and strictly validate a `#room=...` architectural blueprint URL hash.
 * Returns `null` cleanly if the hash is missing, malformed, or corrupted.
 */
export function decodeRoomConfigFromHash(hash: string): DecodedBlueprintResult | null {
  if (!hash || typeof hash !== 'string') return null;
  const trimmed = hash.trim();
  const idx = trimmed.indexOf(ROOM_HASH_PREFIX);
  if (idx === -1) return null;
  const token = trimmed.slice(idx + ROOM_HASH_PREFIX.length).split('&')[0];
  if (!token || token.length < 16 || token.length > 8192) return null;

  try {
    const raw = JSON.parse(fromBase64Url(token)) as Partial<CompactBlueprintPayload>;
    if (!raw || raw.v !== 1) return null;
    if (!Array.isArray(raw.d) || raw.d.length !== 3) return null;
    if (!Array.isArray(raw.m) || raw.m.length !== 6) return null;
    if (!Array.isArray(raw.b) || raw.b.length !== 7) return null;
    if (!Array.isArray(raw.s) || raw.s.length !== 3) return null;
    if (!Array.isArray(raw.l) || raw.l.length !== 4) return null;

    const pickMat = (v: unknown, fallback: MaterialId): MaterialId =>
      typeof v === 'string' && VALID_MATERIALS.has(v) ? (v as MaterialId) : fallback;

    const ceilingStyle: CeilingStyle =
      typeof raw.cs === 'string' && VALID_CEILINGS.has(raw.cs)
        ? (raw.cs as CeilingStyle)
        : 'flat';

    const noiseCriterion: NoiseCriterionId =
      typeof raw.nc === 'string' && VALID_NC.has(raw.nc)
        ? (raw.nc as NoiseCriterionId)
        : 'nc25';

    const width = clamp(Number(raw.d[0]), 4, 24);
    const height = clamp(Number(raw.d[1]), 2.6, 16);
    const length = clamp(Number(raw.d[2]), 5, 34);
    const ceilingRise = ceilingStyle === 'flat' ? 0 : clamp(Number(raw.cr), 0, 8);

    const config: RoomConfig = {
      width,
      height,
      length,
      ceilingStyle,
      ceilingRise,
      wallSplayDeg: typeof raw.ws === 'number' ? clamp(raw.ws, 0, 24) : 0,
      coupledChamber: Boolean(raw.cc),
      materials: {
        floor: pickMat(raw.m[0], 'oak'),
        ceiling: pickMat(raw.m[1], 'concrete'),
        front: pickMat(raw.m[2], 'concrete'),
        back: pickMat(raw.m[3], 'velvet'),
        left: pickMat(raw.m[4], 'oak'),
        right: pickMat(raw.m[5], 'oak'),
      },
      baffle: {
        enabled: Boolean(raw.b[0]),
        xNorm: clamp(Number(raw.b[1]), -0.42, 0.42),
        zNorm: clamp(Number(raw.b[2]), -0.42, 0.42),
        widthFrac: clamp(Number(raw.b[3]), 0.15, 0.7),
        heightFrac: clamp(Number(raw.b[4]), 0.3, 0.92),
        angleDeg: clamp(Number(raw.b[5]), -80, 80),
        material: pickMat(raw.b[6], 'oak'),
      },
      treatments: {
        cornerBassTraps: Array.isArray(raw.t) ? Boolean(raw.t[0]) : false,
        ceilingCloud: Array.isArray(raw.t) ? Boolean(raw.t[1]) : false,
        qrdDiffuser: Array.isArray(raw.t) ? Boolean(raw.t[2]) : false,
      },
      noiseCriterion,
      source: { x: Number(raw.s[0]) || 0, y: Number(raw.s[1]) || 1.6, z: Number(raw.s[2]) || -2 },
      listener: { x: Number(raw.l[0]) || 0, y: Number(raw.l[1]) || 1.6, z: Number(raw.l[2]) || 2 },
      listenerYawDeg: ((Number(raw.l[3]) || 0) % 360 + 360) % 360,
    };

    config.source = clampPointInsideRoom(config, config.source, 0.45);
    config.listener = clampPointInsideRoom(config, config.listener, 0.45);

    const baseEnsemble = buildEnsembleSources(config, 1);
    if (Array.isArray(raw.es) && raw.es.length > 0) {
      const sources: SoundSourceNode[] = baseEnsemble.map((baseSrc, idx) => {
        const tuple = raw.es![idx];
        if (!Array.isArray(tuple) || tuple.length < 5) return baseSrc;
        return {
          ...baseSrc,
          position: clampPointInsideRoom(
            config,
            {
              x: Number(tuple[0]) || baseSrc.position.x,
              y: Number(tuple[1]) || baseSrc.position.y,
              z: Number(tuple[2]) || baseSrc.position.z,
            },
            0.45
          ),
          enabled: Boolean(tuple[3]),
          gain: clamp(Number(tuple[4]), 0.1, 1.0),
        };
      });
      if (sources.every((s) => !s.enabled)) {
        sources[0].enabled = true;
      }
      config.sources = sources;
      config.source = { ...sources[0].position };
    } else {
      config.sources = baseEnsemble;
    }

    return {
      config,
      presetId: typeof raw.p === 'string' && raw.p.length <= 64 ? raw.p : undefined,
    };
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildFloorplanSvg(config: RoomConfig, sim: AcousticSimulationResult): string {
  const svgW = 420;
  const svgH = 260;
  const pad = 34;
  const availW = svgW - pad * 2;
  const availH = svgH - pad * 2;

  const scale = Math.min(availW / config.width, availH / config.length);
  const roomPxW = config.width * scale;
  const roomPxH = config.length * scale;
  const ox = (svgW - roomPxW) * 0.5;
  const oy = (svgH - roomPxH) * 0.5;

  const mapX = (wx: number) => ox + (wx + config.width * 0.5) * scale;
  const mapZ = (wz: number) => oy + (wz + config.length * 0.5) * scale;

  const treatments = getTreatments(config);
  const spec = getTreatmentGeometrySpec(config);
  const parts: string[] = [];

  // Room footprint fill & grid
  parts.push(
    `<rect x="${ox.toFixed(1)}" y="${oy.toFixed(1)}" width="${roomPxW.toFixed(1)}" height="${roomPxH.toFixed(1)}" fill="#0e1726" stroke="#38bdf8" stroke-width="2" rx="2"/>`
  );

  // Subtle 2m grid inside floorplan
  for (let x = -Math.floor(config.width / 2); x <= Math.floor(config.width / 2); x += 2) {
    const px = mapX(x);
    parts.push(
      `<line x1="${px.toFixed(1)}" y1="${oy.toFixed(1)}" x2="${px.toFixed(1)}" y2="${(oy + roomPxH).toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-width="1"/>`
    );
  }
  for (let z = -Math.floor(config.length / 2); z <= Math.floor(config.length / 2); z += 2) {
    const pz = mapZ(z);
    parts.push(
      `<line x1="${ox.toFixed(1)}" y1="${pz.toFixed(1)}" x2="${(ox + roomPxW).toFixed(1)}" y2="${pz.toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-width="1"/>`
    );
  }

  // Modular treatments on floorplan
  if (treatments.ceilingCloud) {
    const cc = spec.ceilingCloud;
    const cx = mapX(cc.centerX - cc.width * 0.5);
    const cz = mapZ(cc.centerZ - cc.length * 0.5);
    parts.push(
      `<rect x="${cx.toFixed(1)}" y="${cz.toFixed(1)}" width="${(cc.width * scale).toFixed(1)}" height="${(cc.length * scale).toFixed(1)}" fill="rgba(56,232,255,0.08)" stroke="#38e8ff" stroke-dasharray="4 3" stroke-width="1"/>`
    );
  }

  if (treatments.cornerBassTraps) {
    const legPx = spec.bassTraps.legWidth * scale;
    const corners = [
      `${ox},${oy} ${ox + legPx},${oy} ${ox},${oy + legPx}`,
      `${ox + roomPxW},${oy} ${ox + roomPxW - legPx},${oy} ${ox + roomPxW},${oy + legPx}`,
      `${ox},${oy + roomPxH} ${ox + legPx},${oy + roomPxH} ${ox},${oy + roomPxH - legPx}`,
      `${ox + roomPxW},${oy + roomPxH} ${ox + roomPxW - legPx},${oy + roomPxH} ${ox + roomPxW},${oy + roomPxH - legPx}`,
    ];
    for (const pts of corners) {
      parts.push(`<polygon points="${pts}" fill="rgba(230,181,102,0.35)" stroke="#e6b566" stroke-width="1"/>`);
    }
  }

  if (treatments.qrdDiffuser) {
    const q = spec.qrdDiffuser;
    const qx = mapX(q.centerX - q.width * 0.5);
    const qw = q.width * scale;
    parts.push(
      `<rect x="${qx.toFixed(1)}" y="${(oy + roomPxH - 5).toFixed(1)}" width="${qw.toFixed(1)}" height="5" fill="#d99a5b" stroke="#ffd280" stroke-width="0.8"/>`
    );
  }

  // 1st-order & direct specular reflection paths
  const firstOrder = sim.reflections.filter((r) => r.order === 1).slice(0, 8);
  for (const r of firstOrder) {
    const pts = r.points.map((p) => `${mapX(p.x).toFixed(1)},${mapZ(p.z).toFixed(1)}`).join(' ');
    parts.push(`<polyline points="${pts}" fill="none" stroke="rgba(56,232,255,0.35)" stroke-width="1.2"/>`);
  }

  const direct = sim.reflections.filter((r) => r.order === 0);
  for (const d of direct) {
    const a = d.points[0];
    const b = d.points[d.points.length - 1];
    const col = sim.metrics.directOccluded ? '#f87171' : '#fde68a';
    parts.push(
      `<line x1="${mapX(a.x).toFixed(1)}" y1="${mapZ(a.z).toFixed(1)}" x2="${mapX(b.x).toFixed(1)}" y2="${mapZ(b.z).toFixed(1)}" stroke="${col}" stroke-width="1.6" stroke-dasharray="${sim.metrics.directOccluded ? '4 3' : 'none'}"/>`
    );
  }

  // Interior acoustic baffle
  if (config.baffle.enabled) {
    const bw = Math.max(0.8, Math.min(config.width * 0.72, config.width * config.baffle.widthFrac));
    const cx = Math.max(-config.width * 0.5 + 0.6, Math.min(config.width * 0.5 - 0.6, config.baffle.xNorm * config.width));
    const cz = Math.max(-config.length * 0.5 + 0.6, Math.min(config.length * 0.5 - 0.6, config.baffle.zNorm * config.length));
    const rad = (config.baffle.angleDeg * Math.PI) / 180;
    const dx = Math.cos(rad) * bw * 0.5;
    const dz = Math.sin(rad) * bw * 0.5;
    parts.push(
      `<line x1="${mapX(cx - dx).toFixed(1)}" y1="${mapZ(cz - dz).toFixed(1)}" x2="${mapX(cx + dx).toFixed(1)}" y2="${mapZ(cz + dz).toFixed(1)}" stroke="#ffb84d" stroke-width="4.5" stroke-linecap="round"/>`
    );
  }

  // Active sound sources
  const activeSources = getActiveSources(config);
  activeSources.forEach((src, idx) => {
    const sx = mapX(src.position.x);
    const sz = mapZ(src.position.z);
    parts.push(
      `<circle cx="${sx.toFixed(1)}" cy="${sz.toFixed(1)}" r="6" fill="${src.colorHex}" stroke="#0f172a" stroke-width="1.5"/>` +
        `<text x="${(sx + 8).toFixed(1)}" y="${(sz + 3).toFixed(1)}" fill="#e2e8f0" font-size="9" font-family="monospace">S${idx + 1}</text>`
    );
  });

  // Listener marker + yaw orientation arrow
  const lx = mapX(config.listener.x);
  const lz = mapZ(config.listener.z);
  const yawRad = (config.listenerYawDeg * Math.PI) / 180;
  const ax = lx + Math.sin(yawRad) * 14;
  const az = lz - Math.cos(yawRad) * 14;
  parts.push(
    `<line x1="${lx.toFixed(1)}" y1="${lz.toFixed(1)}" x2="${ax.toFixed(1)}" y2="${az.toFixed(1)}" stroke="#38e8ff" stroke-width="2"/>` +
      `<circle cx="${lx.toFixed(1)}" cy="${lz.toFixed(1)}" r="5.5" fill="#38e8ff" stroke="#0f172a" stroke-width="1.5"/>` +
      `<text x="${(lx + 8).toFixed(1)}" y="${(lz + 3).toFixed(1)}" fill="#7dd3fc" font-size="9" font-family="monospace">L (${Math.round(config.listenerYawDeg)}°)</text>`
  );

  // Dimension callouts
  parts.push(
    `<text x="${(svgW * 0.5).toFixed(1)}" y="${(oy - 10).toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="monospace">Front Stage (-Z) · Width ${config.width.toFixed(1)} m</text>` +
      `<text x="${(svgW * 0.5).toFixed(1)}" y="${(oy + roomPxH + 18).toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="monospace">Rear Wall (+Z) · Length ${config.length.toFixed(1)} m</text>`
  );

  return `<svg viewBox="0 0 ${svgW} ${svgH}" width="100%" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Room Floorplan Blueprint">${parts.join('')}</svg>`;
}

function buildSchroederEdcSvg(sim: AcousticSimulationResult): string {
  const w = 420;
  const h = 190;
  const padL = 38;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const edc = sim.edc;
  const maxT = Math.max(0.5, (edc[edc.length - 1]?.timeMs ?? 2000) / 1000);
  const mapX = (t: number) => padL + (t / maxT) * plotW;
  const mapY = (db: number) => padT + (Math.max(0, Math.min(60, -db)) / 60) * plotH;

  const grid: string[] = [];
  for (const db of [0, -15, -30, -45, -60]) {
    const y = mapY(db);
    grid.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="#cbd5e1" stroke-opacity="0.35" stroke-dasharray="${db === -60 ? 'none' : '3 3'}"/>` +
        `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="9" font-family="monospace">${db}dB</text>`
    );
  }
  for (let k = 0; k <= 4; k++) {
    const t = (k / 4) * maxT;
    const x = mapX(t);
    grid.push(
      `<text x="${x.toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#64748b" font-size="9" font-family="monospace">${t.toFixed(2)}s</text>`
    );
  }

  const makePath = (pick: (pt: (typeof edc)[number]) => number, color: string, widthPx: number) => {
    const pts = edc
      .map((pt) => `${mapX(pt.timeMs / 1000).toFixed(1)},${mapY(pick(pt)).toFixed(1)}`)
      .join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${widthPx}"/>`;
  };

  const curves = [
    makePath((p) => p.lowDb, '#ef4444', 1.6),
    makePath((p) => p.highDb, '#a855f7', 1.6),
    makePath((p) => p.midDb, '#0ea5e9', 2.2),
  ].join('');

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Schroeder Energy Decay Curve"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#cbd5e1"/>${grid.join('')}${curves}</svg>`;
}

function buildRt60BarsSvg(sim: AcousticSimulationResult): string {
  const w = 420;
  const h = 150;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxRt = Math.max(1.0, ...sim.metrics.eyringRT60, ...sim.metrics.sabineRT60) * 1.12;
  const slotW = plotW / OCTAVE_BANDS.length;
  const barW = slotW * 0.48;

  const items: string[] = [];
  OCTAVE_BANDS.forEach((hz, i) => {
    const ey = sim.metrics.eyringRT60[i];
    const sb = sim.metrics.sabineRT60[i];
    const cx = padL + (i + 0.5) * slotW;
    const bh = (ey / maxRt) * plotH;
    const by = padT + plotH - bh;
    const sy = padT + plotH - (sb / maxRt) * plotH;

    items.push(
      `<rect x="${(cx - barW * 0.5).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="#0ea5e9" rx="2"/>` +
        `<polygon points="${cx.toFixed(1)},${(sy - 4).toFixed(1)} ${(cx + 4).toFixed(1)},${sy.toFixed(1)} ${cx.toFixed(1)},${(sy + 4).toFixed(1)} ${(cx - 4).toFixed(1)},${sy.toFixed(1)}" fill="#f59e0b"/>` +
        `<text x="${cx.toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle" fill="#0f172a" font-size="9" font-family="monospace">${ey.toFixed(2)}s</text>` +
        `<text x="${cx.toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#475569" font-size="9" font-family="monospace">${hz >= 1000 ? `${hz / 1000}k` : hz}</text>`
    );
  });

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Octave-Band RT60 Chart"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#cbd5e1"/>${items.join('')}</svg>`;
}

/**
 * M20: Generate a self-contained, zero-CDN printable HTML5 + inline SVG Architectural Acoustic Spec Report.
 */
export function generateAcousticSpecReportHtml(
  config: RoomConfig,
  sim: AcousticSimulationResult,
  title = 'Resonance Architect — Room Specification'
): string {
  const m = sim.metrics;
  const tr = getTreatments(config);
  const ncSpec = NOISE_CRITERIA[getNoiseCriterion(config)];
  const floorplanSvg = buildFloorplanSvg(config, sim);
  const edcSvg = buildSchroederEdcSvg(sim);
  const rt60Svg = buildRt60BarsSvg(sim);

  const surfaceRows: Array<{ label: string; matId: MaterialId }> = [
    { label: 'Floor', matId: config.materials.floor },
    { label: 'Ceiling', matId: config.materials.ceiling },
    { label: 'Front Stage (-Z)', matId: config.materials.front },
    { label: 'Rear Wall (+Z)', matId: config.materials.back },
    { label: 'Left Wall (-X)', matId: config.materials.left },
    { label: 'Right Wall (+X)', matId: config.materials.right },
    ...(config.baffle.enabled
      ? [{ label: `Interior Baffle (${Math.round(config.baffle.angleDeg)}°)`, matId: config.baffle.material }]
      : []),
  ];

  const matTableRows = surfaceRows
    .map((r) => {
      const mat = MATERIALS[r.matId];
      const cells = mat.absorption.map((a) => `<td>${a.toFixed(2)}</td>`).join('');
      return `<tr><td><strong>${escapeHtml(r.label)}</strong></td><td>${escapeHtml(mat.name)}</td>${cells}<td>${Math.round(mat.scattering * 100)}%</td></tr>`;
    })
    .join('');

  const modeRows = sim.eigenmodes
    .slice(0, 10)
    .map(
      (mode) =>
        `<tr><td><code>${escapeHtml(mode.label)}</code></td><td>${mode.frequency.toFixed(1)} Hz</td><td>${escapeHtml(mode.type)}</td><td>${Math.round(mode.coupling * 100)}%</td></tr>`
    )
    .join('');

  const activeTreatmentsList = [
    tr.cornerBassTraps ? '4× Corner Bass Traps' : null,
    tr.ceilingCloud ? 'Acoustic Ceiling Cloud' : null,
    tr.qrdDiffuser ? 'QRD N=7 Rear Diffuser' : null,
  ].filter(Boolean);

  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)} — Architectural Acoustic Spec Report</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; background: #f1f5f9; font-size: 12.5px; line-height: 1.45; }
    .sheet { max-width: 960px; margin: 0 auto; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 28px 32px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08); }
    header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 14px; margin-bottom: 18px; gap: 16px; }
    h1 { margin: 0 0 4px; font-size: 20px; letter-spacing: 0.03em; }
    .subtitle { color: #475569; font-size: 12px; margin: 0; }
    .meta { text-align: right; font-family: ui-monospace, monospace; font-size: 11px; color: #475569; }
    .print-btn { margin-top: 8px; padding: 6px 12px; border: 1px solid #0284c7; background: #0284c7; color: #fff; border-radius: 6px; font-size: 11px; font-weight: 600; cursor: pointer; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
    .kpi-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; }
    .kpi-val { font-family: ui-monospace, monospace; font-size: 18px; font-weight: 700; color: #0f172a; margin-top: 2px; }
    .kpi-sub { font-family: ui-monospace, monospace; font-size: 10.5px; color: #475569; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 18px; }
    .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px 14px; }
    h2 { margin: 0 0 10px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 5px; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    th, td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    th { background: #f8fafc; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; }
    td code { font-family: ui-monospace, monospace; font-weight: 600; }
    .legend { font-size: 10.5px; color: #475569; margin-top: 6px; font-family: ui-monospace, monospace; }
    footer { margin-top: 18px; padding-top: 10px; border-top: 1px solid #e2e8f0; display: flex; justify-content: space-between; font-size: 10.5px; color: #64748b; }
    @media print {
      body { background: #fff; padding: 0; }
      .sheet { border: none; box-shadow: none; padding: 10px; }
      .print-btn { display: none; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    <header>
      <div>
        <h1>${escapeHtml(title)}</h1>
        <p class="subtitle">Resonance Architect · Architectural Acoustics Specification Sheet · ${config.width.toFixed(1)} × ${config.height.toFixed(1)} × ${config.length.toFixed(1)} m (${escapeHtml(config.ceilingStyle)} ceiling, rise ${config.ceilingRise.toFixed(1)} m)</p>
      </div>
      <div class="meta">
        <div>Generated: ${escapeHtml(timestamp)}</div>
        <div>HVAC Floor: ${escapeHtml(ncSpec.label)} (${ncSpec.approxDba} dBA)</div>
        <div>Sources: ${m.activeSourceCount}× · Treatments: ${activeTreatmentsList.length ? escapeHtml(activeTreatmentsList.join(', ')) : 'None'}</div>
        <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
      </div>
    </header>

    <section class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">Eyring RT60 (Mid)</div>
        <div class="kpi-val">${m.eyringMid.toFixed(2)} s</div>
        <div class="kpi-sub">Sabine ${m.sabineMid.toFixed(2)} s · EDT ${m.edt.toFixed(2)} s</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Speech Intelligibility</div>
        <div class="kpi-val">${m.sti.toFixed(2)} (${escapeHtml(m.stiRating)})</div>
        <div class="kpi-sub">RASTI ${m.rasti.toFixed(2)} · SNR ${m.speechSnrDb.toFixed(1)} dB</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Clarity &amp; Definition</div>
        <div class="kpi-val">${m.clarityC80 >= 0 ? '+' : ''}${m.clarityC80.toFixed(1)} dB</div>
        <div class="kpi-sub">C80 · D50 ${Math.round(m.definitionD50)}% · Ripple ${sim.transferFunction.rippleDb.toFixed(1)} dB</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Envelope &amp; Direct Path</div>
        <div class="kpi-val">${Math.round(m.volume).toLocaleString()} m³</div>
        <div class="kpi-sub">MFP ${m.meanFreePath.toFixed(1)} m · f_s ${Math.round(m.schroederFreq)} Hz · ${m.directDistance.toFixed(1)} m</div>
      </div>
    </section>

    <section class="two-col">
      <div class="card">
        <h2>Architectural Floorplan &amp; Early Reflections</h2>
        ${floorplanSvg}
        <div class="legend">Direct LOS: ${m.directOccluded ? 'Baffle occluded' : 'Clear'} · Effective Scattering: ${Math.round(m.midHighScattering * 100)}%</div>
      </div>
      <div class="card">
        <h2>Schroeder Energy Decay Curve (EDC)</h2>
        ${edcSvg}
        <div class="legend">Red: Low (125–250 Hz) · Cyan: Mid (500–1k Hz) · Violet: High (2k–4k Hz)</div>
      </div>
    </section>

    <section class="two-col">
      <div class="card">
        <h2>Octave-Band RT60 (125 Hz – 4 kHz)</h2>
        ${rt60Svg}
        <div class="legend">Blue Bars: Eyring RT60 · Amber Diamonds: Sabine RT60</div>
      </div>
      <div class="card">
        <h2>Dominant 3D Standing-Wave Eigenmodes</h2>
        <table>
          <thead><tr><th>Mode</th><th>Freq</th><th>Type</th><th>Coupling</th></tr></thead>
          <tbody>${modeRows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2>Surface Acoustic Materials (6-Band Absorption α)</h2>
      <table>
        <thead>
          <tr>
            <th>Surface</th>
            <th>Material</th>
            ${OCTAVE_BANDS.map((b) => `<th>${b >= 1000 ? `${b / 1000}k` : b} Hz</th>`).join('')}
            <th>Scat</th>
          </tr>
        </thead>
        <tbody>${matTableRows}</tbody>
      </table>
    </section>

    <footer>
      <span>Resonance Architect · 3D Architectural Acoustics &amp; Live Convolution Studio</span>
      <span>IEC 60268-16 STI · Sabine/Eyring RT60 · ISO 9613-1 Air Attenuation</span>
    </footer>
  </main>
</body>
</html>`;
}

/**
 * Trigger browser download of a self-contained printable HTML/SVG Acoustic Spec Report.
 */
export function downloadAcousticSpecReport(
  config: RoomConfig,
  sim: AcousticSimulationResult,
  presetSlug = 'custom-room',
  title = 'Resonance Architect — Room Specification'
): void {
  const html = generateAcousticSpecReportHtml(config, sim, title);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeSlug = presetSlug.replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
  a.href = url;
  a.download = `resonance-spec-${safeSlug}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
