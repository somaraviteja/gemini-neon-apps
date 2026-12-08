import { MaterialId, NoiseCriterionId, SurfaceId } from './materials';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type CeilingStyle = 'flat' | 'sloped' | 'vaulted' | 'dome';

export interface AcousticTreatmentsConfig {
  /** 4x floor-to-ceiling tri-corner superchunk porous bass traps (125–250 Hz modal damping) */
  cornerBassTraps: boolean;
  /** Suspended broadband mineral-wool acoustic ceiling cloud panel */
  ceilingCloud: boolean;
  /** 7-well Schroeder Quadratic-Residue Diffuser (QRD N=7) on the rear (+Z) wall */
  qrdDiffuser: boolean;
}

export const DEFAULT_TREATMENTS: AcousticTreatmentsConfig = {
  cornerBassTraps: false,
  ceilingCloud: false,
  qrdDiffuser: false,
};

export function getTreatments(config: RoomConfig): AcousticTreatmentsConfig {
  return {
    cornerBassTraps: config.treatments?.cornerBassTraps ?? false,
    ceilingCloud: config.treatments?.ceilingCloud ?? false,
    qrdDiffuser: config.treatments?.qrdDiffuser ?? false,
  };
}

export function getNoiseCriterion(config: RoomConfig): NoiseCriterionId {
  return config.noiseCriterion ?? 'nc25';
}

/** M24: Clamped outward side-wall splay angle in degrees (0 = shoebox, up to 24° fan-shaped hall) */
export function getWallSplayDeg(config: RoomConfig): number {
  const raw = config.wallSplayDeg ?? 0;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(24, raw));
}

/** M24: Whether the acoustically coupled stone reverberation chamber is active */
export function isCoupledChamberEnabled(config: RoomConfig): boolean {
  return Boolean(config.coupledChamber);
}

/** M24: Compute front-stage (-Z) and rear-audience (+Z) half-widths for Fan-Shaped Hall */
export function getFanHalfWidths(config: RoomConfig): {
  hwFront: number;
  hwBack: number;
  deltaHW: number;
} {
  const W = Math.max(2, config.width);
  const L = Math.max(2, config.length);
  const hw = W * 0.5;
  const splayDeg = getWallSplayDeg(config);
  if (splayDeg <= 0.01) {
    return { hwFront: hw, hwBack: hw, deltaHW: 0 };
  }
  const rawDelta = 0.5 * L * Math.tan((splayDeg * Math.PI) / 180);
  // Preserve realistic concert-hall stage width (at least 48% of nominal half-width)
  const deltaHW = Math.min(rawDelta, hw * 0.52);
  return {
    hwFront: hw - deltaHW,
    hwBack: hw + deltaHW,
    deltaHW,
  };
}

/** M24: Half-width of the room envelope along X at longitudinal coordinate z */
export function getHalfWidthAtZ(config: RoomConfig, z: number): number {
  const hl = Math.max(1, config.length * 0.5);
  const { hwFront, hwBack, deltaHW } = getFanHalfWidths(config);
  if (deltaHW <= 1e-6) return hwFront;
  const u = Math.max(0, Math.min(1, (z + hl) / (2 * hl)));
  return hwFront + (hwBack - hwFront) * u;
}

export interface BaffleConfig {
  enabled: boolean;
  /** Normalized X position across room width (-0.42 to +0.42) */
  xNorm: number;
  /** Normalized Z position along room length (-0.42 to +0.42) */
  zNorm: number;
  /** Width of baffle panel as fraction of room width (0.15 to 0.7) */
  widthFrac: number;
  /** Height of baffle panel as fraction of room wall height (0.3 to 0.92) */
  heightFrac: number;
  /** Yaw rotation in degrees (-80 to +80) */
  angleDeg: number;
  material: MaterialId;
}

export interface SoundSourceNode {
  id: string;
  name: string;
  position: Vec3;
  colorHex: string;
  enabled: boolean;
  /** Relative source acoustic gain (0..1) */
  gain: number;
}

export const SOURCE_PALETTE: ReadonlyArray<{ name: string; colorHex: string }> = [
  { name: 'Lead · Stage C', colorHex: '#ffb84d' },
  { name: 'Ensemble L', colorHex: '#34d399' },
  { name: 'Ensemble R', colorHex: '#fb7185' },
  { name: 'Balcony · Rear', colorHex: '#a78bfa' },
];

export interface RoomConfig {
  /** Room width along X (meters) */
  width: number;
  /** Room wall/springline height along Y (meters) */
  height: number;
  /** Room length along Z (meters) */
  length: number;
  /** Ceiling architectural geometry */
  ceilingStyle: CeilingStyle;
  /** Additional ceiling rise/pitch in meters for sloped, vaulted, or parabolic dome ceilings (0..8) */
  ceilingRise: number;
  /** M24: Optional outward side-wall splay angle (0..24 deg) for Fan-Shaped Concert Hall */
  wallSplayDeg?: number;
  /** M24: Optional acoustically coupled reverberation chamber behind rear aperture */
  coupledChamber?: boolean;
  /** Surface material assignment */
  materials: Record<Exclude<SurfaceId, 'baffle'>, MaterialId>;
  /** Movable acoustic baffle / diffuser wall inside the room */
  baffle: BaffleConfig;
  /** Optional M13 modular architectural acoustic treatments */
  treatments?: AcousticTreatmentsConfig;
  /** Optional M15 ambient HVAC Noise Criterion curve (NC-15..NC-45) */
  noiseCriterion?: NoiseCriterionId;
  /** Primary sound source position (synced with sources[0] when multi-source is active) */
  source: Vec3;
  /** Optional multi-source ensemble (1..4 independent spatial sound sources) */
  sources?: SoundSourceNode[];
  /** Listener head position in room coordinates */
  listener: Vec3;
  /** Listener yaw facing direction in degrees (0 = facing -Z toward front stage, 0..360) */
  listenerYawDeg: number;
}

/**
 * Returns the normalized list of active spatial sound sources (1..4).
 * Falls back cleanly to single primary `config.source` if `config.sources` is absent.
 */
export function getActiveSources(config: RoomConfig): SoundSourceNode[] {
  if (config.sources && config.sources.length > 0) {
    const enabled = config.sources.filter((s) => s.enabled && s.gain > 0);
    if (enabled.length > 0) return enabled.slice(0, 4);
    // Guarantee at least primary source stays active for valid acoustic evaluation
    return [{ ...config.sources[0], enabled: true, gain: Math.max(0.25, config.sources[0].gain) }];
  }
  return [
    {
      id: 'src-0',
      name: SOURCE_PALETTE[0].name,
      position: { ...config.source },
      colorHex: SOURCE_PALETTE[0].colorHex,
      enabled: true,
      gain: 1.0,
    },
  ];
}

export interface AcousticPlane {
  id: string;
  surfaceId: SurfaceId;
  material: MaterialId;
  /** Ordered polygon vertices (CCW viewed from inside the room) */
  vertices: Vec3[];
  /** Unit inward-pointing normal */
  normal: Vec3;
  /** Representative point on the plane */
  center: Vec3;
  /** Surface area in m^2 */
  area: number;
  /** Whether the surface is double-sided (true for interior baffle) */
  doubleSided: boolean;
  /** Basis vectors in the plane for point-in-polygon tests */
  tangentU: Vec3;
  tangentV: Vec3;
  /** 2D projected polygon vertices in (tangentU, tangentV) centered at `center` */
  poly2D: Array<{ u: number; v: number }>;
}

export interface RoomGeometry {
  planes: AcousticPlane[];
  volume: number;
  totalSurfaceArea: number;
  meanFreePath: number;
  effectiveHeight: number;
  maxHeight: number;
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
}

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function length(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function normalize(a: Vec3): Vec3 {
  const len = length(a);
  if (len < 1e-12) return { x: 0, y: 1, z: 0 };
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

export function reflectDir(dir: Vec3, normal: Vec3): Vec3 {
  const d = dot(dir, normal);
  return {
    x: dir.x - 2 * d * normal.x,
    y: dir.y - 2 * d * normal.y,
    z: dir.z - 2 * d * normal.z,
  };
}

export function mirrorPointAcrossPlane(pt: Vec3, planePoint: Vec3, planeNormal: Vec3): Vec3 {
  const dist = dot(sub(pt, planePoint), planeNormal);
  return sub(pt, scale(planeNormal, 2 * dist));
}

function makePlane(
  id: string,
  surfaceId: SurfaceId,
  material: MaterialId,
  vertices: Vec3[],
  inwardHint: Vec3,
  doubleSided = false
): AcousticPlane {
  const center = vertices.reduce(
    (acc, v) => ({ x: acc.x + v.x / vertices.length, y: acc.y + v.y / vertices.length, z: acc.z + v.z / vertices.length }),
    vec3(0, 0, 0)
  );

  // Compute area and normal using fan triangulation from v0
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 1; i < vertices.length - 1; i++) {
    const e1 = sub(vertices[i], vertices[0]);
    const e2 = sub(vertices[i + 1], vertices[0]);
    const c = cross(e1, e2);
    nx += c.x;
    ny += c.y;
    nz += c.z;
  }
  const mag = Math.hypot(nx, ny, nz);
  const area = 0.5 * mag;
  let normal = mag > 1e-12 ? { x: nx / mag, y: ny / mag, z: nz / mag } : vec3(0, 1, 0);

  if (!doubleSided && dot(normal, inwardHint) < 0) {
    normal = scale(normal, -1);
  }

  // Orthonormal tangent basis
  const refAxis = Math.abs(normal.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  const tangentU = normalize(cross(refAxis, normal));
  const tangentV = normalize(cross(normal, tangentU));

  const poly2D = vertices.map((v) => {
    const d = sub(v, center);
    return { u: dot(d, tangentU), v: dot(d, tangentV) };
  });

  return {
    id,
    surfaceId,
    material,
    vertices,
    normal,
    center,
    area,
    doubleSided,
    tangentU,
    tangentV,
    poly2D,
  };
}

/**
 * Evaluate the ceiling Y coordinate at a given (x, z) inside the room.
 */
export function getCeilingHeightAt(config: RoomConfig, x: number, z: number): number {
  const { height, length: len, ceilingStyle, ceilingRise } = config;
  const rise = Math.max(0, ceilingRise);
  if (ceilingStyle === 'flat' || rise < 1e-4) {
    return height;
  }
  if (ceilingStyle === 'sloped') {
    // Slopes higher toward front stage (-Z) for acoustic projection
    const t = Math.max(0, Math.min(1, (0.5 * len - z) / len));
    return height + rise * t;
  }
  if (ceilingStyle === 'dome') {
    // Concave elliptic paraboloid dome rising above springline H inside inscribed ellipse
    const { hwFront } = getFanHalfWidths(config);
    const hw = Math.max(0.5, hwFront);
    const hl = Math.max(0.5, len * 0.5);
    const r2 = (x / hw) ** 2 + (z / hl) ** 2;
    return height + rise * Math.max(0, 1 - r2);
  }
  // Vaulted arch across X (parabolic/barrel vault peak at x=0)
  const hwAtZ = Math.max(0.5, getHalfWidthAtZ(config, z));
  const xn = Math.max(-1, Math.min(1, x / hwAtZ));
  // Match 4-segment faceted barrel vault profile
  const absX = Math.abs(xn);
  if (absX <= 0.5) {
    // Interpolate between apex (absX=0 -> 1.0) and shoulder (absX=0.5 -> 0.72)
    const u = absX / 0.5;
    return height + rise * (1.0 - 0.28 * u);
  }
  const u = (absX - 0.5) / 0.5;
  return height + rise * (0.72 * (1 - u));
}

/**
 * Evaluate analytical elliptic paraboloid dome point and inward unit normal at (x, z).
 * Surface: y(x, z) = H + R * (1 - (x/hw)^2 - (z/hl)^2) for (x/hw)^2 + (z/hl)^2 <= 1.
 * Inward normal points downward & toward the dome axis: normalize(-2*R*x/hw^2, -1, -2*R*z/hl^2).
 */
export function getDomeSurfacePointAndNormal(
  config: RoomConfig,
  x: number,
  z: number
): { point: Vec3; normal: Vec3; insideDome: boolean } {
  const { hwFront } = getFanHalfWidths(config);
  const hw = Math.max(0.5, hwFront);
  const hl = Math.max(0.5, config.length * 0.5);
  const rise = Math.max(0, config.ceilingRise);
  const r2 = (x / hw) ** 2 + (z / hl) ** 2;
  if (r2 >= 1 || rise < 1e-4) {
    return {
      point: vec3(x, config.height, z),
      normal: vec3(0, -1, 0),
      insideDome: false,
    };
  }
  const y = config.height + rise * (1 - r2);
  // ∂y/∂x = -2*rise*x / hw^2, ∂y/∂z = -2*rise*z / hl^2
  // Outward normal is (-∂y/∂x, 1, -∂y/∂z), so inward normal is (∂y/∂x, -1, ∂y/∂z) = (-2*rise*x/hw^2, -1, -2*rise*z/hl^2)
  const nx = (-2 * rise * x) / (hw * hw);
  const nz = (-2 * rise * z) / (hl * hl);
  return {
    point: vec3(x, y, z),
    normal: normalize(vec3(nx, -1, nz)),
    insideDome: true,
  };
}

export interface TreatmentGeometrySpec {
  bassTraps: {
    enabled: boolean;
    /** Leg length along each wall from corner (m) */
    legWidth: number;
    /** Exposed diagonal face width (m) */
    faceWidth: number;
    /** Vertical column height (m) */
    height: number;
    /** Total exposed acoustic face area across all 4 corner columns (m^2) */
    totalFaceArea: number;
  };
  ceilingCloud: {
    enabled: boolean;
    centerX: number;
    centerZ: number;
    y: number;
    width: number;
    length: number;
    /** Single-side panel footprint area (m^2); double-sided area is 2 * singleArea */
    singleArea: number;
  };
  qrdDiffuser: {
    enabled: boolean;
    centerX: number;
    centerY: number;
    zWall: number;
    width: number;
    height: number;
    maxDepth: number;
    area: number;
  };
}

/**
 * Compute consistent physical dimensions & room coordinates for all M13 modular acoustic treatments.
 */
export function getTreatmentGeometrySpec(config: RoomConfig): TreatmentGeometrySpec {
  const t = getTreatments(config);
  const W = Math.max(2, config.width);
  const H = Math.max(2, config.height);
  const L = Math.max(2, config.length);
  const { hwBack } = getFanHalfWidths(config);

  // 4x tri-corner superchunk porous bass traps
  const legWidth = Math.max(0.42, Math.min(1.05, Math.min(W, L) * 0.11));
  const faceWidth = legWidth * Math.SQRT2;
  const trapHeight = Math.max(1.8, Math.min(H - 0.08, H * 0.96));
  const totalFaceArea = 4 * faceWidth * trapHeight;

  // Suspended broadband acoustic ceiling cloud centered over source-listener corridor
  const cloudW = Math.max(1.6, Math.min(W * 0.65, W * 0.44));
  const cloudL = Math.max(1.8, Math.min(L * 0.55, L * 0.36));
  const cloudY = Math.max(2.15, Math.min(H - 0.48, H * 0.8));
  const cloudZ = Math.max(-L * 0.18, Math.min(L * 0.18, 0.5 * (config.source.z + config.listener.z)));

  // 7-well Schroeder QRD N=7 diffuser centered on rear (+Z) wall
  const qrdW = Math.max(1.8, Math.min(hwBack * 2 * 0.65, 8.4));
  const qrdH = Math.max(1.2, Math.min(H * 0.56, 4.0));
  const qrdY = Math.max(qrdH * 0.5 + 0.35, Math.min(H - qrdH * 0.5 - 0.25, H * 0.44));
  const qrdDepth = 0.26;

  return {
    bassTraps: {
      enabled: t.cornerBassTraps,
      legWidth,
      faceWidth,
      height: trapHeight,
      totalFaceArea,
    },
    ceilingCloud: {
      enabled: t.ceilingCloud,
      centerX: 0,
      centerZ: cloudZ,
      y: cloudY,
      width: cloudW,
      length: cloudL,
      singleArea: cloudW * cloudL,
    },
    qrdDiffuser: {
      enabled: t.qrdDiffuser,
      centerX: 0,
      centerY: qrdY,
      zWall: L * 0.5,
      width: qrdW,
      height: qrdH,
      maxDepth: qrdDepth,
      area: qrdW * qrdH,
    },
  };
}

/**
 * Clamp a point cleanly inside the interior bounds of the room (supporting fan-shaped splayed side walls).
 */
export function clampPointInsideRoom(config: RoomConfig, p: Vec3, margin = 0.45): Vec3 {
  const hl = Math.max(0.5, config.length * 0.5 - margin);
  const z = Math.max(-hl, Math.min(hl, p.z));
  const hwAtZ = Math.max(0.5, getHalfWidthAtZ(config, z) - margin);
  const x = Math.max(-hwAtZ, Math.min(hwAtZ, p.x));
  const ceilY = getCeilingHeightAt(config, x, z);
  const maxY = Math.max(margin + 0.2, ceilY - margin);
  const y = Math.max(margin, Math.min(maxY, p.y));
  return { x, y, z };
}

/**
 * Build the complete parametric 3D acoustic room polygon mesh, volume, and surface areas.
 * Coordinate convention:
 *   X in [-W/2, +W/2]  (left = -W/2, right = +W/2)
 *   Y in [0, H + rise] (floor = 0, ceiling = H + ...)
 *   Z in [-L/2, +L/2]  (front stage = -L/2, back = +L/2)
 */
export function buildRoomGeometry(config: RoomConfig): RoomGeometry {
  const W = Math.max(2, config.width);
  const H = Math.max(2, config.height);
  const L = Math.max(2, config.length);
  const hl = L * 0.5;
  const { hwFront, hwBack, deltaHW } = getFanHalfWidths(config);
  const isSplayed = deltaHW > 1e-4;
  const rise = config.ceilingStyle === 'flat' ? 0 : Math.max(0, config.ceilingRise);
  const mats = config.materials;

  const planes: AcousticPlane[] = [];

  // Floor (y = 0, inward normal +Y; trapezoid when fan-shaped)
  planes.push(
    makePlane(
      'floor',
      'floor',
      mats.floor,
      [vec3(-hwFront, 0, -hl), vec3(hwFront, 0, -hl), vec3(hwBack, 0, hl), vec3(-hwBack, 0, hl)],
      vec3(0, 1, 0)
    )
  );

  // Floor area = 0.5 * (2*hwFront + 2*hwBack) * L = W * L
  let volume = W * H * L;
  let maxHeight = H;

  if (config.ceilingStyle === 'flat' || rise < 1e-4) {
    // Flat ceiling
    planes.push(
      makePlane(
        'ceiling',
        'ceiling',
        mats.ceiling,
        [vec3(-hwFront, H, -hl), vec3(-hwBack, H, hl), vec3(hwBack, H, hl), vec3(hwFront, H, -hl)],
        vec3(0, -1, 0)
      )
    );
    // Front (-Z)
    planes.push(
      makePlane(
        'front',
        'front',
        mats.front,
        [vec3(-hwFront, 0, -hl), vec3(-hwFront, H, -hl), vec3(hwFront, H, -hl), vec3(hwFront, 0, -hl)],
        vec3(0, 0, 1)
      )
    );
    // Back (+Z)
    planes.push(
      makePlane(
        'back',
        'back',
        mats.back,
        [vec3(-hwBack, 0, hl), vec3(hwBack, 0, hl), vec3(hwBack, H, hl), vec3(-hwBack, H, hl)],
        vec3(0, 0, -1)
      )
    );
    // Left (-X, splayed outward from front stage toward rear)
    planes.push(
      makePlane(
        'left',
        'left',
        mats.left,
        [vec3(-hwFront, 0, -hl), vec3(-hwBack, 0, hl), vec3(-hwBack, H, hl), vec3(-hwFront, H, -hl)],
        vec3(1, 0, 0)
      )
    );
    // Right (+X, splayed outward from front stage toward rear)
    planes.push(
      makePlane(
        'right',
        'right',
        mats.right,
        [vec3(hwFront, 0, -hl), vec3(hwFront, H, -hl), vec3(hwBack, H, hl), vec3(hwBack, 0, hl)],
        vec3(-1, 0, 0)
      )
    );
  } else if (config.ceilingStyle === 'sloped') {
    const hFront = H + rise;
    const hBack = H;
    maxHeight = hFront;
    // Exact integral of w(z) * h(z) over [-hl, hl]
    volume = W * L * (H + 0.5 * rise) - (1 / 3) * deltaHW * L * rise;

    // Sloped ceiling (all 4 vertices satisfy linear y(z) -> strictly planar!)
    planes.push(
      makePlane(
        'ceiling',
        'ceiling',
        mats.ceiling,
        [vec3(-hwFront, hFront, -hl), vec3(-hwBack, hBack, hl), vec3(hwBack, hBack, hl), vec3(hwFront, hFront, -hl)],
        vec3(0, -1, 0)
      )
    );
    // Front (-Z) taller stage wall
    planes.push(
      makePlane(
        'front',
        'front',
        mats.front,
        [vec3(-hwFront, 0, -hl), vec3(-hwFront, hFront, -hl), vec3(hwFront, hFront, -hl), vec3(hwFront, 0, -hl)],
        vec3(0, 0, 1)
      )
    );
    // Back (+Z)
    planes.push(
      makePlane(
        'back',
        'back',
        mats.back,
        [vec3(-hwBack, 0, hl), vec3(hwBack, 0, hl), vec3(hwBack, hBack, hl), vec3(-hwBack, hBack, hl)],
        vec3(0, 0, -1)
      )
    );
    // Left (-X) splayed trapezoid
    planes.push(
      makePlane(
        'left',
        'left',
        mats.left,
        [vec3(-hwFront, 0, -hl), vec3(-hwBack, 0, hl), vec3(-hwBack, hBack, hl), vec3(-hwFront, hFront, -hl)],
        vec3(1, 0, 0)
      )
    );
    // Right (+X) splayed trapezoid
    planes.push(
      makePlane(
        'right',
        'right',
        mats.right,
        [vec3(hwFront, 0, -hl), vec3(hwFront, hFront, -hl), vec3(hwBack, hBack, hl), vec3(hwBack, 0, hl)],
        vec3(-1, 0, 0)
      )
    );
  } else if (config.ceilingStyle === 'dome') {
    // Parabolic Whispering-Gallery Dome ceiling:
    // Elliptic paraboloid y(x, z) = H + rise * (1 - (x/hwDome)^2 - (z/hl)^2) inside inscribed ellipse,
    // surrounded by flat corner pendentives at y = H for 100% watertight enclosure.
    const hwDome = hwFront;
    maxHeight = H + rise;
    // Exact integral of elliptic paraboloid above springline H: (pi/8) * (2*hwDome) * L * rise
    volume = W * L * H + (Math.PI / 8) * (2 * hwDome) * L * rise;

    // Add 4 vertical walls first so primaryPlanes (depth-3 image source cap) always covers all walls
    planes.push(
      makePlane(
        'front',
        'front',
        mats.front,
        [vec3(-hwFront, 0, -hl), vec3(-hwFront, H, -hl), vec3(hwFront, H, -hl), vec3(hwFront, 0, -hl)],
        vec3(0, 0, 1)
      )
    );
    planes.push(
      makePlane(
        'back',
        'back',
        mats.back,
        [vec3(-hwBack, 0, hl), vec3(hwBack, 0, hl), vec3(hwBack, H, hl), vec3(-hwBack, H, hl)],
        vec3(0, 0, -1)
      )
    );
    planes.push(
      makePlane(
        'left',
        'left',
        mats.left,
        [vec3(-hwFront, 0, -hl), vec3(-hwBack, 0, hl), vec3(-hwBack, H, hl), vec3(-hwFront, H, -hl)],
        vec3(1, 0, 0)
      )
    );
    planes.push(
      makePlane(
        'right',
        'right',
        mats.right,
        [vec3(hwFront, 0, -hl), vec3(hwFront, H, -hl), vec3(hwBack, H, hl), vec3(hwBack, 0, hl)],
        vec3(-1, 0, 0)
      )
    );

    // 8 azimuthal sectors x 2 concentric rings (r=0.5 inner ring at H+0.75*rise, r=1.0 outer ring at H)
    const apex = vec3(0, H + rise, 0);
    const numSeg = 8;
    const innerRing: Vec3[] = [];
    const outerRing: Vec3[] = [];
    for (let k = 0; k < numSeg; k++) {
      const theta = (k * 2 * Math.PI) / numSeg;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      innerRing.push(vec3(hwDome * 0.5 * c, H + 0.75 * rise, hl * 0.5 * s));
      outerRing.push(vec3(hwDome * c, H, hl * s));
    }

    for (let k = 0; k < numSeg; k++) {
      const next = (k + 1) % numSeg;
      const inA = innerRing[k];
      const inB = innerRing[next];
      const outA = outerRing[k];
      const outB = outerRing[next];

      // Inner paraboloid cap triangle (apex -> innerRing[k] -> innerRing[k+1])
      const inMidX = (inA.x + inB.x) * 0.33;
      const inMidZ = (inA.z + inB.z) * 0.33;
      planes.push(
        makePlane(
          `ceiling_dome_in_${k}`,
          'ceiling',
          mats.ceiling,
          [apex, inA, inB],
          vec3(-inMidX * 0.25, -1, -inMidZ * 0.25)
        )
      );

      // Outer paraboloid planar trapezoid (innerRing[k] -> outerRing[k] -> outerRing[k+1] -> innerRing[k+1])
      const outMidX = (outA.x + outB.x) * 0.5;
      const outMidZ = (outA.z + outB.z) * 0.5;
      planes.push(
        makePlane(
          `ceiling_dome_out_${k}`,
          'ceiling',
          mats.ceiling,
          [inA, outA, outB, inB],
          vec3(-outMidX * 0.3, -1, -outMidZ * 0.3)
        )
      );
    }

    // 4 flat corner pendentive spandrels at y = H (2 triangles per corner)
    const corners: Array<{ corner: Vec3; idxA: number; idxDiag: number; idxB: number }> = [
      { corner: vec3(hwBack, H, hl), idxA: 0, idxDiag: 1, idxB: 2 },
      { corner: vec3(-hwBack, H, hl), idxA: 2, idxDiag: 3, idxB: 4 },
      { corner: vec3(-hwFront, H, -hl), idxA: 4, idxDiag: 5, idxB: 6 },
      { corner: vec3(hwFront, H, -hl), idxA: 6, idxDiag: 7, idxB: 0 },
    ];
    corners.forEach((cSpec, ci) => {
      planes.push(
        makePlane(
          `ceiling_spandrel_${ci}_a`,
          'ceiling',
          mats.ceiling,
          [outerRing[cSpec.idxA], cSpec.corner, outerRing[cSpec.idxDiag]],
          vec3(0, -1, 0)
        )
      );
      planes.push(
        makePlane(
          `ceiling_spandrel_${ci}_b`,
          'ceiling',
          mats.ceiling,
          [outerRing[cSpec.idxDiag], cSpec.corner, outerRing[cSpec.idxB]],
          vec3(0, -1, 0)
        )
      );
    });
  } else {
    // Vaulted barrel-arch ceiling: 4 facets across X: [-1, -0.5, 0, +0.5, +1] * hw(z)
    const h0 = H;
    const h1 = H + rise * 0.72;
    const h2 = H + rise;
    maxHeight = h2;

    // Exact integral: cross-section scales linearly with w(z), so mean width W holds exactly
    volume = W * L * (H + 0.61 * rise);

    const vaultFracs = [-1, -0.5, 0, 0.5, 1];
    const vaultPtsY = [h0, h1, h2, h1, h0];

    for (let i = 0; i < 4; i++) {
      const fA = vaultFracs[i];
      const fB = vaultFracs[i + 1];
      const yA = vaultPtsY[i];
      const yB = vaultPtsY[i + 1];
      const v0 = vec3(fA * hwFront, yA, -hl);
      const v1 = vec3(fA * hwBack, yA, hl);
      const v2 = vec3(fB * hwBack, yB, hl);
      const v3 = vec3(fB * hwFront, yB, -hl);
      const hint = vec3(-(fA + fB) * hwFront * 0.25, -1, 0);

      if (isSplayed) {
        // Triangulate tapered vault strips so every facet is strictly planar
        planes.push(makePlane(`ceiling_${i}_a`, 'ceiling', mats.ceiling, [v0, v1, v2], hint));
        planes.push(makePlane(`ceiling_${i}_b`, 'ceiling', mats.ceiling, [v0, v2, v3], hint));
      } else {
        planes.push(makePlane(`ceiling_${i}`, 'ceiling', mats.ceiling, [v0, v1, v2, v3], hint));
      }
    }

    // Front gable polygon (-Z)
    planes.push(
      makePlane(
        'front',
        'front',
        mats.front,
        [
          vec3(-hwFront, 0, -hl),
          vec3(-hwFront, h0, -hl),
          vec3(-hwFront * 0.5, h1, -hl),
          vec3(0, h2, -hl),
          vec3(hwFront * 0.5, h1, -hl),
          vec3(hwFront, h0, -hl),
          vec3(hwFront, 0, -hl),
        ],
        vec3(0, 0, 1)
      )
    );

    // Back gable polygon (+Z)
    planes.push(
      makePlane(
        'back',
        'back',
        mats.back,
        [
          vec3(-hwBack, 0, hl),
          vec3(hwBack, 0, hl),
          vec3(hwBack, h0, hl),
          vec3(hwBack * 0.5, h1, hl),
          vec3(0, h2, hl),
          vec3(-hwBack * 0.5, h1, hl),
          vec3(-hwBack, h0, hl),
        ],
        vec3(0, 0, -1)
      )
    );

    // Left (-X)
    planes.push(
      makePlane(
        'left',
        'left',
        mats.left,
        [vec3(-hwFront, 0, -hl), vec3(-hwBack, 0, hl), vec3(-hwBack, h0, hl), vec3(-hwFront, h0, -hl)],
        vec3(1, 0, 0)
      )
    );

    // Right (+X)
    planes.push(
      makePlane(
        'right',
        'right',
        mats.right,
        [vec3(hwFront, 0, -hl), vec3(hwFront, h0, -hl), vec3(hwBack, h0, hl), vec3(hwBack, 0, hl)],
        vec3(-1, 0, 0)
      )
    );
  }

  // Optional interior movable acoustic baffle / diffuser wall (double-sided!)
  if (config.baffle.enabled) {
    const cz = Math.max(-hl + 0.6, Math.min(hl - 0.6, config.baffle.zNorm * L));
    const localHw = getHalfWidthAtZ(config, cz);
    const localW = localHw * 2;
    const bw = Math.max(0.8, Math.min(localW * 0.72, W * config.baffle.widthFrac));
    const bh = Math.max(1.0, Math.min(H * 0.92, H * config.baffle.heightFrac));
    const cx = Math.max(-localHw + 0.6, Math.min(localHw - 0.6, config.baffle.xNorm * localW));
    const rad = (config.baffle.angleDeg * Math.PI) / 180;
    const dx = Math.cos(rad) * (bw * 0.5);
    const dz = Math.sin(rad) * (bw * 0.5);

    planes.push(
      makePlane(
        'baffle',
        'baffle',
        config.baffle.material,
        [
          vec3(cx - dx, 0, cz - dz),
          vec3(cx + dx, 0, cz + dz),
          vec3(cx + dx, bh, cz + dz),
          vec3(cx - dx, bh, cz - dz),
        ],
        vec3(-Math.sin(rad), 0, Math.cos(rad)),
        true
      )
    );
  }

  // Compute total surface area (double-sided baffles count both faces for absorption)
  let totalSurfaceArea = 0;
  for (const p of planes) {
    totalSurfaceArea += p.doubleSided ? p.area * 2 : p.area;
  }

  const meanFreePath = (4 * volume) / Math.max(1e-6, totalSurfaceArea);
  const effectiveHeight = volume / (W * L);

  return {
    planes,
    volume,
    totalSurfaceArea,
    meanFreePath,
    effectiveHeight,
    maxHeight,
    bounds: {
      minX: -hwBack,
      maxX: hwBack,
      minY: 0,
      maxY: maxHeight,
      minZ: -hl,
      maxZ: hl,
    },
  };
}

/**
 * Ray-polygon intersection against an AcousticPlane.
 * Returns distance `t > eps` if hit, else null.
 */
export function intersectRayPlane(
  origin: Vec3,
  dir: Vec3,
  plane: AcousticPlane,
  eps = 1e-4
): { t: number; point: Vec3; effectiveNormal: Vec3 } | null {
  const denom = dot(dir, plane.normal);
  if (Math.abs(denom) < 1e-8) return null;
  // For single-sided boundary walls, only hit from the inside (dir opposing inward normal)
  if (!plane.doubleSided && denom >= 0) return null;

  const t = dot(sub(plane.center, origin), plane.normal) / denom;
  if (t <= eps) return null;

  const hitPt = add(origin, scale(dir, t));
  if (!pointInPlanePolygon(hitPt, plane)) return null;

  const effectiveNormal = denom < 0 ? plane.normal : scale(plane.normal, -1);
  return { t, point: hitPt, effectiveNormal };
}

/**
 * 2D point-in-polygon check (ray casting) in the plane's local tangent coordinates.
 */
export function pointInPlanePolygon(point: Vec3, plane: AcousticPlane, pad = 1e-3): boolean {
  const rel = sub(point, plane.center);
  const u = dot(rel, plane.tangentU);
  const v = dot(rel, plane.tangentV);

  const poly = plane.poly2D;
  const n = poly.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].u;
    const yi = poly[i].v;
    const xj = poly[j].u;
    const yj = poly[j].v;

    // Edge distance tolerance check for vertices/edges
    const dx = xj - xi;
    const dy = yj - yi;
    const segLenSq = dx * dx + dy * dy;
    if (segLenSq > 1e-12) {
      const proj = Math.max(0, Math.min(1, ((u - xi) * dx + (v - yi) * dy) / segLenSq));
      const distSq = (u - (xi + proj * dx)) ** 2 + (v - (yi + proj * dy)) ** 2;
      if (distSq <= pad * pad) return true;
    }

    const intersect =
      yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Check if line segment A -> B is occluded by any plane (excluding optional plane IDs).
 */
export function isSegmentOccluded(
  a: Vec3,
  b: Vec3,
  planes: AcousticPlane[],
  ignorePlaneIds?: Set<string>
): boolean {
  const delta = sub(b, a);
  const segLen = length(delta);
  if (segLen < 1e-5) return false;
  const dir = scale(delta, 1 / segLen);
  const maxT = segLen - 1e-3;

  for (const plane of planes) {
    if (ignorePlaneIds && ignorePlaneIds.has(plane.id)) continue;
    const hit = intersectRayPlane(a, dir, plane, 1e-3);
    if (hit && hit.t < maxT) {
      return true;
    }
  }
  return false;
}
