/**
 * Photonic Bench — Interactive 3D Cutaway Cinema Lens Barrel Renderer (M14)
 *
 * Pure zero-dependency 3D perspective projection & depth-sorted cutaway CAD renderer:
 * - Orbitable 3D camera (drag yaw/pitch, scroll zoom) with exact orthonormal basis
 * - 270° machined anodized cinema barrel housing with exposed chamfered cutaway walls
 * - Animated focus helicoid gear ring (0.8 MOD follow-focus teeth) & brass internal threads
 * - 270° translucent cutaway 3D glass elements (spherical, conic, anamorphic, GRIN, DOE, prism)
 * - Animated 3D multi-blade aperture iris diaphragm responding live to radius & blade count
 * - 3D CMOS sensor package with glowing live optical focus spot
 * - True 3D volumetric spectral ray bundles traveling through the glass to the sensor
 */

import { GLASS_CATALOG } from '../sim/glass';
import { computeDoeZoneRadii } from '../sim/grinDoe';
import {
  getPrismVertices,
  LensElement,
  OpticalMetrics,
  OpticalSystem,
  surfaceSag,
  TracedRayResult,
  traceRayNonSequential,
  Vec3,
} from '../sim/optics';
import { sampleWavelengths } from '../sim/glass';

export interface Camera3DState {
  /** Azimuthal orbit angle in radians (0 = side view matching 2D bench, negative = front 3/4 view) */
  yaw: number;
  /** Elevation angle in radians (positive = elevated looking down into cutaway) */
  pitch: number;
  /** Zoom scale factor [0.5 .. 2.8] */
  zoom: number;
}

export const DEFAULT_CAMERA_3D: Camera3DState = {
  yaw: -0.6,
  pitch: 0.34,
  zoom: 1.0,
};

export interface Camera3DBasis {
  pos: Vec3;
  target: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  focalPx: number;
  cx: number;
  cy: number;
  distance: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
  scale: number;
  visible: boolean;
}

export interface BarrelEnvelope {
  zStart: number;
  zEnd: number;
  innerR: number;
  outerR: number;
  focusRingZ: number;
  irisRingZ: number;
  centerZ: number;
}

/** Cutaway removes upper-front 90° octant theta in [pi/2, pi], rendering solid 270° from pi to 2.5*pi. */
export const CUTAWAY_THETA_START = Math.PI;
export const CUTAWAY_THETA_END = Math.PI * 2.5;
export const CUTAWAY_ARC_RAD = CUTAWAY_THETA_END - CUTAWAY_THETA_START; // exact 1.5 * pi = 270 deg

interface Poly3D {
  pts: Array<[number, number]>;
  depth: number;
  fill: string;
  stroke?: string;
  lineWidth?: number;
  layer: 'back' | 'front';
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v.x, v.y, v.z);
  return l > 1e-12 ? { x: v.x / l, y: v.y / l, z: v.z / l } : { x: 1, y: 0, z: 0 };
}

/**
 * Computes the mechanical cinema barrel envelope surrounding the active optical elements and sensor.
 */
export function computeBarrelEnvelope(system: OpticalSystem): BarrelEnvelope {
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxAp = 16;

  for (const el of system.elements) {
    if (el.kind === 'lens') {
      minZ = Math.min(minZ, el.z - 4);
      maxZ = Math.max(maxZ, el.z + el.thickness + 4);
      maxAp = Math.max(maxAp, el.apertureRadius);
    } else if (el.kind === 'grin') {
      minZ = Math.min(minZ, el.z - 3);
      maxZ = Math.max(maxZ, el.z + el.length + 3);
      maxAp = Math.max(maxAp, el.apertureRadius);
    } else if (el.kind === 'doe') {
      minZ = Math.min(minZ, el.z - 3);
      maxZ = Math.max(maxZ, el.z + el.thickness + 3);
      maxAp = Math.max(maxAp, el.apertureRadius);
    } else {
      minZ = Math.min(minZ, el.z - el.radius * 0.9);
      maxZ = Math.max(maxZ, el.z + el.radius * 0.9);
      maxAp = Math.max(maxAp, el.radius * 0.95);
    }
  }

  if (!Number.isFinite(minZ)) {
    minZ = -30;
    maxZ = 30;
  }

  const zStart = Math.min(minZ - 9, system.aperture.enabled ? system.aperture.z - 12 : minZ - 9);
  const zEnd = Math.max(maxZ + 12, system.sensorZ - 8);
  const innerR = Math.min(34, Math.max(18, maxAp + 2.2));
  const outerR = innerR + 6.4;
  const focusRingZ = zStart + (zEnd - zStart) * 0.34;
  const irisRingZ = system.aperture.enabled
    ? Math.max(zStart + 8, Math.min(zEnd - 8, system.aperture.z))
    : zStart + (zEnd - zStart) * 0.62;
  const centerZ = 0.5 * (Math.min(zStart, -42) + Math.max(zEnd, system.sensorZ + 4));

  return { zStart, zEnd, innerR, outerR, focusRingZ, irisRingZ, centerZ };
}

/**
 * Builds an orthonormal 3D perspective orbit camera centered on the optical train.
 * At yaw = 0, pitch = 0, the camera looks from -X toward +X so +Z runs left-to-right
 * and +Y runs vertically upward (matching the 2D optical bench orientation).
 */
export function buildCamera3D(
  system: OpticalSystem,
  camState: Camera3DState,
  width: number,
  height: number
): Camera3DBasis {
  const env = computeBarrelEnvelope(system);
  const spanZ = Math.max(95, system.sensorZ - env.zStart + 42);
  const distance = spanZ * 1.95;

  const pitch = Math.max(-1.28, Math.min(1.28, camState.pitch));
  const yaw = camState.yaw;

  const target: Vec3 = { x: 0, y: 0, z: env.centerZ };
  const pos: Vec3 = {
    x: -distance * Math.cos(pitch) * Math.cos(yaw),
    y: distance * Math.sin(pitch),
    z: env.centerZ + distance * Math.cos(pitch) * Math.sin(yaw),
  };

  const forward = norm3(sub3(target, pos));
  const worldUp: Vec3 = { x: 0, y: 1, z: 0 };
  const right = norm3(cross3(forward, worldUp));
  const up = norm3(cross3(right, forward));

  const minDim = Math.min(width, height);
  const focalPx = minDim * 1.48 * Math.max(0.45, Math.min(3.2, camState.zoom));

  return {
    pos,
    target,
    right,
    up,
    forward,
    focalPx,
    cx: width * 0.5,
    cy: height * 0.52,
    distance,
  };
}

/**
 * Projects a 3D world point (mm) into 2D canvas pixels with perspective foreshortening.
 */
export function projectPoint3D(p: Vec3, cam: Camera3DBasis): ProjectedPoint {
  const rel = sub3(p, cam.pos);
  const depth = dot(rel, cam.forward);
  if (depth <= 1.0) {
    return { x: cam.cx, y: cam.cy, depth, scale: 0, visible: false };
  }
  const scale = cam.focalPx / depth;
  const rx = dot(rel, cam.right);
  const ry = dot(rel, cam.up);
  return {
    x: cam.cx + rx * scale,
    y: cam.cy - ry * scale,
    depth,
    scale,
    visible: true,
  };
}

/**
 * Traces a true 3D multi-ring + meridional/sagittal spectral ray bundle through the optical system
 * for volumetric rendering inside the 3D cutaway cinema barrel.
 */
export function trace3DBundle(system: OpticalSystem): TracedRayResult[] {
  const rays: TracedRayResult[] = [];
  const wlCount = Math.min(7, Math.max(3, system.wavelengthCount >= 5 ? 5 : system.wavelengthCount));
  const wls = sampleWavelengths(wlCount);
  const tiltRad = (system.sourceAngleDeg * Math.PI) / 180;
  const maxR = Math.min(system.beamHalfHeight, system.aperture.enabled ? system.aperture.radius * 1.25 : system.beamHalfHeight);
  const zStart = Math.max(system.sourceZ, computeBarrelEnvelope(system).zStart - 22);

  // Build crisp 3D entrance pupil constellation: center + inner ring (6) + outer ring (10)
  const pupilPts: Array<[number, number]> = [[0, 0]];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    pupilPts.push([maxR * 0.48 * Math.cos(a), maxR * 0.48 * Math.sin(a)]);
  }
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.15;
    pupilPts.push([maxR * 0.94 * Math.cos(a), maxR * 0.94 * Math.sin(a)]);
  }

  for (let wi = 0; wi < wls.length; wi++) {
    const wl = wls[wi];
    for (let pi = 0; pi < pupilPts.length; pi++) {
      const [px, py] = pupilPts[pi];
      const yStart = py - Math.tan(tiltRad) * (0 - zStart);
      const origin: Vec3 = { x: px, y: yStart, z: zStart };
      const dir: Vec3 = { x: 0, y: Math.sin(tiltRad), z: Math.cos(tiltRad) };
      const traced = traceRayNonSequential(system, origin, dir, wl, {
        maxSteps: 22,
        traceGhosts: false,
        stopAtSensor: true,
      });
      rays.push(traced);
    }
  }
  return rays;
}

/**
 * Generates 3D surface vertices for a 270° cutaway lens mesh (also exported for invariant tests).
 */
export function generateLensCutawayVertices(
  lens: LensElement,
  radialSteps = 5,
  angularSteps = 20
): { front: Vec3[][]; back: Vec3[][] } {
  const front: Vec3[][] = [];
  const back: Vec3[][] = [];
  for (let ai = 0; ai <= angularSteps; ai++) {
    const theta = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * ai) / angularSteps;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const fRow: Vec3[] = [];
    const bRow: Vec3[] = [];
    for (let ri = 0; ri <= radialSteps; ri++) {
      const r = (lens.apertureRadius * ri) / radialSteps;
      const x = r * ct;
      const y = r * st;
      const sF = surfaceSag(lens.front, x, y);
      const sB = surfaceSag(lens.back, x, y);
      fRow.push({ x, y, z: lens.z + (Number.isFinite(sF) ? sF : 0) });
      bRow.push({ x, y, z: lens.z + lens.thickness + (Number.isFinite(sB) ? sB : 0) });
    }
    front.push(fRow);
    back.push(bRow);
  }
  return { front, back };
}

function coatingTintRgb(
  preset: string | undefined,
  defaultRgb: [number, number, number]
): [number, number, number] {
  if (preset === 'bbar-3layer') return [92, 238, 198];
  if (preset === 'dichroic-mirror') return [255, 196, 98];
  if (preset === 'mgf2-single') return [132, 185, 255];
  if (preset === 'uncoated') return [215, 232, 248];
  return defaultRgb;
}

function shadeBarrelColor(
  nx: number,
  ny: number,
  nz: number,
  baseR: number,
  baseG: number,
  baseB: number,
  specBoost = 1.0
): string {
  // Key studio rim light from upper-front-left + cool fill light from right
  const lx = -0.58;
  const ly = 0.68;
  const lz = -0.45;
  const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz);
  const fill = Math.max(0, nx * 0.4 + ny * -0.25 + nz * 0.88) * 0.25;
  const spec = Math.pow(ndotl, 9) * 58 * specBoost;
  const diff = 0.26 + ndotl * 0.72 + fill;
  const r = Math.min(255, Math.round(baseR * diff + spec));
  const g = Math.min(255, Math.round(baseG * diff + spec * 1.04));
  const b = Math.min(255, Math.round(baseB * diff + spec * 1.12));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Renders the full interactive 3D Cutaway Cinema Lens Barrel onto a HiDPI 2D Canvas.
 */
export function render3DCutawayBarrel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  system: OpticalSystem,
  bundle3D: TracedRayResult[],
  metrics: OpticalMetrics,
  camState: Camera3DState,
  selectedId: string | null
): Camera3DBasis {
  const cam = buildCamera3D(system, camState, width, height);
  const env = computeBarrelEnvelope(system);

  // 1. Studio obsidian backdrop with subtle radial spotlight
  const bg = ctx.createRadialGradient(
    width * 0.5,
    height * 0.5,
    12,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.74
  );
  bg.addColorStop(0, '#0f1624');
  bg.addColorStop(0.55, '#070b12');
  bg.addColorStop(1, '#04060a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2. Subtle perspective optical-table studio floor grid beneath barrel
  drawStudioFloorGrid(ctx, cam, env);

  // Reference depth at optical axis center to split back-shell / rays / front-cutaway cleanly
  const axisRefDepth = projectPoint3D({ x: 0, y: 0, z: env.centerZ }, cam).depth;

  const polys: Poly3D[] = [];

  const pushQuad = (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth = 0.65,
    forceLayer?: 'back' | 'front'
  ) => {
    const q0 = projectPoint3D(p0, cam);
    const q1 = projectPoint3D(p1, cam);
    const q2 = projectPoint3D(p2, cam);
    const q3 = projectPoint3D(p3, cam);
    if (!q0.visible || !q1.visible || !q2.visible || !q3.visible) return;
    const depth = 0.25 * (q0.depth + q1.depth + q2.depth + q3.depth);
    const midZ = 0.25 * (p0.z + p1.z + p2.z + p3.z);
    const axisAtZ = projectPoint3D({ x: 0, y: 0, z: midZ }, cam).depth;
    const layer = forceLayer ?? (depth >= axisAtZ ? 'back' : 'front');
    polys.push({
      pts: [
        [q0.x, q0.y],
        [q1.x, q1.y],
        [q2.x, q2.y],
        [q3.x, q3.y],
      ],
      depth,
      fill,
      stroke,
      lineWidth,
      layer,
    });
  };

  // 3. Build 270° Machined Cinema Barrel Shell + Focus Helicoid Gear Ring + Cutaway Wall Caps
  buildBarrelGeometry(polys, pushQuad, env, system);

  // 4. Build 270° Translucent Cutaway Glass Optical Elements (Lens, GRIN, DOE, Prism)
  for (const el of system.elements) {
    const isSel = selectedId === el.id;
    if (el.kind === 'lens') {
      buildLens3D(pushQuad, el, metrics.coatingSheenRgb, isSel);
    } else if (el.kind === 'grin') {
      buildGrin3D(pushQuad, el.z, el.length, el.apertureRadius, isSel);
    } else if (el.kind === 'doe') {
      buildDoe3D(pushQuad, el, isSel);
    } else {
      buildPrism3D(pushQuad, el, isSel);
    }
  }

  // 5. Build Animated 3D Multi-Blade Aperture Iris
  if (system.aperture.enabled) {
    buildIris3D(polys, cam, system, axisRefDepth);
  }

  // 6. Build 3D CMOS Sensor Package
  buildSensorPackage3D(pushQuad, system);

  // Sort back-layer polygons farthest first and draw
  const backPolys = polys.filter((p) => p.layer === 'back').sort((a, b) => b.depth - a.depth);
  drawPolyList(ctx, backPolys);

  // 7. Draw 3D Optical Axis hairline
  drawOpticalAxis3D(ctx, cam, env, system);

  // 8. Draw Glowing 3D Volumetric Spectral Ray Bundles!
  drawVolumetricRays3D(ctx, cam, bundle3D);

  // 9. Draw Live Glowing Focus Spot on CMOS Sensor Die
  drawSensorGlowSpot3D(ctx, cam, system, bundle3D);

  // 10. Draw front-layer cutaway cross-section walls, front glass bevels & focus scale ticks
  const frontPolys = polys.filter((p) => p.layer === 'front').sort((a, b) => b.depth - a.depth);
  drawPolyList(ctx, frontPolys);

  // 11. Draw crisp 3D engraved cinema barrel telemetry annotations (Focus Ring, Iris f/#, Sensor)
  drawBarrelAnnotations3D(ctx, cam, env, system, metrics);

  return cam;
}

function drawPolyList(ctx: CanvasRenderingContext2D, list: Poly3D[]): void {
  for (const poly of list) {
    const pts = poly.pts;
    if (pts.length < 3) continue;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = poly.fill;
    ctx.fill();
    if (poly.stroke) {
      ctx.strokeStyle = poly.stroke;
      ctx.lineWidth = poly.lineWidth ?? 0.7;
      ctx.stroke();
    }
  }
}

function drawStudioFloorGrid(
  ctx: CanvasRenderingContext2D,
  cam: Camera3DBasis,
  env: BarrelEnvelope
): void {
  const floorY = -(env.outerR + 10);
  ctx.save();
  ctx.strokeStyle = 'rgba(115, 165, 225, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let z = env.zStart - 30; z <= env.zEnd + 45; z += 15) {
    const a = projectPoint3D({ x: -45, y: floorY, z }, cam);
    const b = projectPoint3D({ x: 45, y: floorY, z }, cam);
    if (a.visible && b.visible) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
  for (let x = -45; x <= 45; x += 15) {
    const a = projectPoint3D({ x, y: floorY, z: env.zStart - 30 }, cam);
    const b = projectPoint3D({ x, y: floorY, z: env.zEnd + 45 }, cam);
    if (a.visible && b.visible) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function buildBarrelGeometry(
  _polys: Poly3D[],
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  env: BarrelEnvelope,
  system: OpticalSystem
): void {
  const angSteps = 26;
  const focusShift = (system.sensorZ - 50) * 0.04;

  // Axial mechanical barrel sections: hood, main barrel, focus gear ring, mid tube, iris ring, rear PL mount
  const len = Math.max(30, env.zEnd - env.zStart);
  const sections: Array<{
    z0: number;
    z1: number;
    rOut: number;
    rIn: number;
    rgb: [number, number, number];
    geared?: boolean;
    brass?: boolean;
  }> = [
    { z0: env.zStart - 5, z1: env.zStart, rOut: env.outerR + 2.2, rIn: env.innerR + 0.5, rgb: [30, 38, 52] },
    { z0: env.zStart, z1: env.zStart + len * 0.24, rOut: env.outerR, rIn: env.innerR, rgb: [36, 46, 62] },
    {
      z0: env.zStart + len * 0.24,
      z1: env.zStart + len * 0.44,
      rOut: env.outerR + 2.4,
      rIn: env.innerR,
      rgb: [46, 58, 76],
      geared: true,
    },
    { z0: env.zStart + len * 0.44, z1: env.zStart + len * 0.62, rOut: env.outerR - 0.5, rIn: env.innerR, rgb: [32, 41, 56] },
    {
      z0: env.zStart + len * 0.62,
      z1: env.zStart + len * 0.78,
      rOut: env.outerR + 1.4,
      rIn: env.innerR,
      rgb: [44, 53, 68],
      brass: true,
    },
    { z0: env.zStart + len * 0.78, z1: env.zEnd, rOut: env.outerR - 1.2, rIn: env.innerR - 0.6, rgb: [38, 47, 62] },
  ];

  for (const sec of sections) {
    for (let i = 0; i < angSteps; i++) {
      const t0 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * i) / angSteps;
      const t1 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * (i + 1)) / angSteps;
      const tm = 0.5 * (t0 + t1);
      const nx = Math.cos(tm);
      const ny = Math.sin(tm);

      // Modulate radius slightly for 0.8 MOD follow-focus cinema gear teeth!
      const toothWave = sec.geared
        ? 0.9 * Math.sin(tm * 24 + focusShift * 4)
        : 0;
      const rO = sec.rOut + toothWave;

      // Outer anodized cylinder strip
      const o00: Vec3 = { x: rO * Math.cos(t0), y: rO * Math.sin(t0), z: sec.z0 };
      const o10: Vec3 = { x: rO * Math.cos(t1), y: rO * Math.sin(t1), z: sec.z0 };
      const o11: Vec3 = { x: rO * Math.cos(t1), y: rO * Math.sin(t1), z: sec.z1 };
      const o01: Vec3 = { x: rO * Math.cos(t0), y: rO * Math.sin(t0), z: sec.z1 };

      const [br, bg, bb] = sec.rgb;
      const outerFill = shadeBarrelColor(nx, ny, 0, br, bg, bb, sec.geared ? 1.35 : 0.95);
      const strokeCol = sec.geared
        ? 'rgba(130, 175, 225, 0.2)'
        : 'rgba(110, 145, 190, 0.1)';
      pushQuad(o00, o10, o11, o01, outerFill, strokeCol, 0.55);

      // Inner dark matte baffle bore (absorbs stray light inside barrel!)
      const i00: Vec3 = { x: sec.rIn * Math.cos(t0), y: sec.rIn * Math.sin(t0), z: sec.z0 };
      const i10: Vec3 = { x: sec.rIn * Math.cos(t1), y: sec.rIn * Math.sin(t1), z: sec.z0 };
      const i11: Vec3 = { x: sec.rIn * Math.cos(t1), y: sec.rIn * Math.sin(t1), z: sec.z1 };
      const i01: Vec3 = { x: sec.rIn * Math.cos(t0), y: sec.rIn * Math.sin(t0), z: sec.z1 };
      const innerFill = sec.brass
        ? shadeBarrelColor(-nx, -ny, 0, 108, 86, 46, 0.6)
        : shadeBarrelColor(-nx, -ny, 0, 18, 24, 34, 0.3);
      pushQuad(i00, i10, i11, i01, innerFill, undefined, 0);
    }

    // Exposed Machined Cutaway Cross-Section Wall Caps at theta = CUTAWAY_THETA_START (horizontal -X)
    // and theta = CUTAWAY_THETA_END (vertical +Y)! These make the 3D cutaway immediately readable!
    for (const cutAngle of [CUTAWAY_THETA_START, CUTAWAY_THETA_END]) {
      const ca = Math.cos(cutAngle);
      const sa = Math.sin(cutAngle);
      const c0: Vec3 = { x: sec.rIn * ca, y: sec.rIn * sa, z: sec.z0 };
      const c1: Vec3 = { x: sec.rOut * ca, y: sec.rOut * sa, z: sec.z0 };
      const c2: Vec3 = { x: sec.rOut * ca, y: sec.rOut * sa, z: sec.z1 };
      const c3: Vec3 = { x: sec.rIn * ca, y: sec.rIn * sa, z: sec.z1 };
      const wallFill = sec.brass
        ? 'rgba(196, 152, 74, 0.88)'
        : sec.geared
          ? 'rgba(128, 152, 182, 0.88)'
          : 'rgba(104, 126, 154, 0.84)';
      pushQuad(c0, c1, c2, c3, wallFill, 'rgba(215, 236, 255, 0.52)', 0.9, 'front');
    }
  }

  // Front hood bezel ring cap (z = env.zStart - 5)
  const zFrontHood = env.zStart - 5;
  for (let i = 0; i < angSteps; i++) {
    const t0 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * i) / angSteps;
    const t1 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * (i + 1)) / angSteps;
    const rO = env.outerR + 2.2;
    const rI = env.innerR + 0.5;
    pushQuad(
      { x: rI * Math.cos(t0), y: rI * Math.sin(t0), z: zFrontHood },
      { x: rO * Math.cos(t0), y: rO * Math.sin(t0), z: zFrontHood },
      { x: rO * Math.cos(t1), y: rO * Math.sin(t1), z: zFrontHood },
      { x: rI * Math.cos(t1), y: rI * Math.sin(t1), z: zFrontHood },
      'rgba(62, 78, 102, 0.9)',
      'rgba(155, 200, 245, 0.25)',
      0.6
    );
  }
}

function buildLens3D(
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  lens: LensElement,
  defaultSheen: [number, number, number],
  isSelected: boolean
): void {
  const mat = GLASS_CATALOG[lens.glass];
  const [tr, tg, tb] = mat.tintRgba;
  const [sr, sg, sb] = coatingTintRgb(lens.coatingPreset, defaultSheen);
  const { front, back } = generateLensCutawayVertices(lens, 4, 18);
  const angSteps = front.length - 1;
  const radSteps = front[0].length - 1;

  // Translucent curved front & back optical surfaces
  for (let ai = 0; ai < angSteps; ai++) {
    const tMid = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * (ai + 0.5)) / angSteps;
    const rimSpec = 0.5 + 0.5 * Math.max(0, Math.sin(tMid));
    for (let ri = 0; ri < radSteps; ri++) {
      const alpha = 0.14 + (ri / radSteps) * 0.14 + rimSpec * 0.06;
      const fCol = `rgba(${Math.round(tr * 0.55 + sr * 0.45)}, ${Math.round(tg * 0.55 + sg * 0.45)}, ${Math.round(tb * 0.55 + sb * 0.45)}, ${alpha.toFixed(3)})`;
      const stroke =
        ri === radSteps - 1
          ? isSelected
            ? 'rgba(92, 236, 255, 0.9)'
            : `rgba(${sr}, ${sg}, ${sb}, 0.48)`
          : undefined;
      pushQuad(
        front[ai][ri],
        front[ai + 1][ri],
        front[ai + 1][ri + 1],
        front[ai][ri + 1],
        fCol,
        stroke,
        isSelected ? 1.15 : 0.65
      );
      pushQuad(
        back[ai][ri],
        back[ai + 1][ri],
        back[ai + 1][ri + 1],
        back[ai][ri + 1],
        fCol,
        stroke,
        isSelected ? 1.15 : 0.65
      );
    }

    // Outer ground glass cylinder edge
    pushQuad(
      front[ai][radSteps],
      front[ai + 1][radSteps],
      back[ai + 1][radSteps],
      back[ai][radSteps],
      `rgba(${tr}, ${tg}, ${tb}, 0.36)`,
      `rgba(${sr}, ${sg}, ${sb}, 0.35)`,
      0.6
    );
  }

  // Crisp Cutaway Glass Cross-Section Meridian Faces at theta = pi and theta = 2.5*pi
  for (const edgeIdx of [0, angSteps]) {
    for (let ri = 0; ri < radSteps; ri++) {
      pushQuad(
        front[edgeIdx][ri],
        front[edgeIdx][ri + 1],
        back[edgeIdx][ri + 1],
        back[edgeIdx][ri],
        isSelected
          ? 'rgba(92, 236, 255, 0.34)'
          : `rgba(${Math.round(tr * 0.6 + sr * 0.4)}, ${Math.round(tg * 0.6 + sg * 0.4)}, ${Math.round(tb * 0.6 + sb * 0.4)}, 0.30)`,
        isSelected ? 'rgba(130, 245, 255, 0.95)' : `rgba(${sr}, ${sg}, ${sb}, 0.78)`,
        isSelected ? 1.3 : 0.9,
        'front'
      );
    }
  }
}

function buildGrin3D(
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  z: number,
  length: number,
  radius: number,
  isSelected: boolean
): void {
  const angSteps = 18;
  const z0 = z;
  const z1 = z + length;

  // Outer 270° GRIN glass cylinder + internal high-index core cylinder
  for (const [rCyl, alpha, col] of [
    [radius, 0.2, [78, 224, 198]],
    [radius * 0.52, 0.14, [120, 252, 226]],
  ] as const) {
    for (let i = 0; i < angSteps; i++) {
      const t0 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * i) / angSteps;
      const t1 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * (i + 1)) / angSteps;
      pushQuad(
        { x: rCyl * Math.cos(t0), y: rCyl * Math.sin(t0), z: z0 },
        { x: rCyl * Math.cos(t1), y: rCyl * Math.sin(t1), z: z0 },
        { x: rCyl * Math.cos(t1), y: rCyl * Math.sin(t1), z: z1 },
        { x: rCyl * Math.cos(t0), y: rCyl * Math.sin(t0), z: z1 },
        `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${alpha})`,
        isSelected ? 'rgba(115, 255, 225, 0.72)' : 'rgba(115, 240, 203, 0.25)',
        0.7
      );
    }
  }

  // Cutaway gradient cross-section faces showing radial index variation!
  for (const cutAngle of [CUTAWAY_THETA_START, CUTAWAY_THETA_END]) {
    const ca = Math.cos(cutAngle);
    const sa = Math.sin(cutAngle);
    for (let ri = 0; ri < 4; ri++) {
      const r0 = (radius * ri) / 4;
      const r1 = (radius * (ri + 1)) / 4;
      const coreGlow = 1 - ri / 4;
      pushQuad(
        { x: r0 * ca, y: r0 * sa, z: z0 },
        { x: r1 * ca, y: r1 * sa, z: z0 },
        { x: r1 * ca, y: r1 * sa, z: z1 },
        { x: r0 * ca, y: r0 * sa, z: z1 },
        `rgba(95, 240, 210, ${(0.12 + coreGlow * 0.22).toFixed(3)})`,
        ri === 3 ? (isSelected ? '#73f0cb' : 'rgba(115, 240, 203, 0.72)') : undefined,
        0.9,
        'front'
      );
    }
  }
}

function buildDoe3D(
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  doe: Extract<OpticalSystem['elements'][number], { kind: 'doe' }>,
  isSelected: boolean
): void {
  const angSteps = 18;
  const radii = [0, ...computeDoeZoneRadii(doe, 6)];
  const z0 = doe.z;
  const z1 = doe.z + doe.thickness;

  for (let ai = 0; ai < angSteps; ai++) {
    const t0 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * ai) / angSteps;
    const t1 = CUTAWAY_THETA_START + (CUTAWAY_ARC_RAD * (ai + 1)) / angSteps;
    for (let ri = 0; ri < radii.length - 1; ri++) {
      const rA = radii[ri];
      const rB = radii[ri + 1];
      const alt = ri % 2 === 0 ? 0.26 : 0.14;
      pushQuad(
        { x: rA * Math.cos(t0), y: rA * Math.sin(t0), z: z1 },
        { x: rB * Math.cos(t0), y: rB * Math.sin(t0), z: z1 },
        { x: rB * Math.cos(t1), y: rB * Math.sin(t1), z: z1 },
        { x: rA * Math.cos(t1), y: rA * Math.sin(t1), z: z1 },
        `rgba(204, 150, 255, ${alt})`,
        isSelected ? 'rgba(232, 196, 255, 0.9)' : 'rgba(216, 168, 255, 0.55)',
        0.75
      );
    }
    // Wafer rim
    const R = doe.apertureRadius;
    pushQuad(
      { x: R * Math.cos(t0), y: R * Math.sin(t0), z: z0 },
      { x: R * Math.cos(t1), y: R * Math.sin(t1), z: z0 },
      { x: R * Math.cos(t1), y: R * Math.sin(t1), z: z1 },
      { x: R * Math.cos(t0), y: R * Math.sin(t0), z: z1 },
      'rgba(186, 134, 245, 0.34)',
      'rgba(225, 190, 255, 0.65)',
      0.7
    );
  }
}

function buildPrism3D(
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  prism: Extract<OpticalSystem['elements'][number], { kind: 'prism' }>,
  isSelected: boolean
): void {
  const verts = getPrismVertices(prism);
  const halfX = prism.radius * 0.62;
  const mat = GLASS_CATALOG[prism.glass];
  const [tr, tg, tb] = mat.tintRgba;
  const stroke = isSelected ? 'rgba(92, 236, 255, 0.95)' : 'rgba(210, 234, 255, 0.65)';

  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    pushQuad(
      { x: -halfX, y: a.y, z: a.z },
      { x: halfX, y: a.y, z: a.z },
      { x: halfX, y: b.y, z: b.z },
      { x: -halfX, y: b.y, z: b.z },
      `rgba(${tr}, ${tg}, ${tb}, 0.24)`,
      stroke,
      isSelected ? 1.4 : 0.9
    );
  }
}

function buildIris3D(
  polys: Poly3D[],
  cam: Camera3DBasis,
  system: OpticalSystem,
  axisRefDepth: number
): void {
  const ap = system.aperture;
  const nBlades = Math.max(5, Math.min(12, ap.blades));
  const rIn = ap.radius;
  const rOut = Math.max(ap.outerRadius, rIn + 4);
  const z = ap.z;
  const sector = (2 * Math.PI) / nBlades;

  for (let i = 0; i < nBlades; i++) {
    const a0 = i * sector;
    const a1 = (i + 1) * sector;
    const aMid = 0.5 * (a0 + a1);
    // Keep upper-front cutaway quadrant slightly open so rays entering iris are clearly visible!
    const normA = ((aMid % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const inCutaway = normA > Math.PI * 0.55 && normA < Math.PI * 0.98;

    const p0: Vec3 = { x: rIn * Math.cos(a0), y: rIn * Math.sin(a0), z };
    const p1: Vec3 = { x: rIn * Math.cos(a1), y: rIn * Math.sin(a1), z };
    const p2: Vec3 = { x: rOut * Math.cos(a1 + 0.14), y: rOut * Math.sin(a1 + 0.14), z };
    const p3: Vec3 = { x: rOut * Math.cos(a0 + 0.14), y: rOut * Math.sin(a0 + 0.14), z };

    const q0 = projectPoint3D(p0, cam);
    const q1 = projectPoint3D(p1, cam);
    const q2 = projectPoint3D(p2, cam);
    const q3 = projectPoint3D(p3, cam);
    if (!q0.visible || !q1.visible || !q2.visible || !q3.visible) continue;

    const depth = 0.25 * (q0.depth + q1.depth + q2.depth + q3.depth);
    const shade = 26 + (i % 2) * 9;
    polys.push({
      pts: [
        [q0.x, q0.y],
        [q1.x, q1.y],
        [q2.x, q2.y],
        [q3.x, q3.y],
      ],
      depth,
      fill: inCutaway
        ? `rgba(${shade + 12}, ${shade + 22}, ${shade + 34}, 0.28)`
        : `rgba(${shade}, ${shade + 8}, ${shade + 18}, 0.88)`,
      stroke: inCutaway ? 'rgba(120, 185, 240, 0.42)' : 'rgba(165, 200, 235, 0.55)',
      lineWidth: 0.9,
      layer: depth >= axisRefDepth ? 'back' : 'front',
    });
  }
}

function buildSensorPackage3D(
  pushQuad: (
    p0: Vec3,
    p1: Vec3,
    p2: Vec3,
    p3: Vec3,
    fill: string,
    stroke?: string,
    lineWidth?: number,
    forceLayer?: 'back' | 'front'
  ) => void,
  system: OpticalSystem
): void {
  const z = system.sensorZ;
  const h = Math.min(20, system.sensorHalfHeight * 0.72);
  const w = h * 1.42;

  // Ceramic carrier housing
  pushQuad(
    { x: -w - 3, y: -h - 3, z: z + 0.8 },
    { x: w + 3, y: -h - 3, z: z + 0.8 },
    { x: w + 3, y: h + 3, z: z + 0.8 },
    { x: -w - 3, y: h + 3, z: z + 0.8 },
    'rgba(24, 34, 48, 0.92)',
    'rgba(105, 165, 225, 0.55)',
    1.1,
    'back'
  );

  // Iridescent CMOS silicon sensor active die
  pushQuad(
    { x: -w, y: -h, z },
    { x: w, y: -h, z },
    { x: w, y: h, z },
    { x: -w, y: h, z },
    'rgba(26, 72, 96, 0.62)',
    'rgba(92, 230, 255, 0.85)',
    1.2,
    'back'
  );
}

function drawOpticalAxis3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera3DBasis,
  env: BarrelEnvelope,
  system: OpticalSystem
): void {
  const a = projectPoint3D({ x: 0, y: 0, z: env.zStart - 22 }, cam);
  const b = projectPoint3D({ x: 0, y: 0, z: system.sensorZ + 12 }, cam);
  if (!a.visible || !b.visible) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(130, 185, 240, 0.24)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.restore();
}

function drawVolumetricRays3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera3DBasis,
  bundle3D: TracedRayResult[]
): void {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  const segItems: Array<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    depth: number;
    rgb: [number, number, number];
    intensity: number;
  }> = [];

  for (const ray of bundle3D) {
    for (const seg of ray.segments) {
      if (seg.isGhost) continue;
      const a = projectPoint3D(seg.p0, cam);
      const b = projectPoint3D(seg.p1, cam);
      if (!a.visible || !b.visible) continue;
      segItems.push({
        x0: a.x,
        y0: a.y,
        x1: b.x,
        y1: b.y,
        depth: 0.5 * (a.depth + b.depth),
        rgb: seg.rgb,
        intensity: seg.intensity,
      });
    }
  }

  segItems.sort((a, b) => b.depth - a.depth);

  // Soft volumetric glow halo
  for (const s of segItems) {
    const [r, g, b] = s.rgb;
    const alpha = Math.min(0.18, s.intensity * 0.085);
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(4)})`;
    ctx.lineWidth = 5.0;
    ctx.beginPath();
    ctx.moveTo(s.x0, s.y0);
    ctx.lineTo(s.x1, s.y1);
    ctx.stroke();
  }

  // Crisp incandescent spectral core
  for (const s of segItems) {
    const [r, g, b] = s.rgb;
    const alpha = Math.min(0.75, s.intensity * 0.44);
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(4)})`;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(s.x0, s.y0);
    ctx.lineTo(s.x1, s.y1);
    ctx.stroke();
  }

  ctx.restore();
}

function drawSensorGlowSpot3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera3DBasis,
  system: OpticalSystem,
  bundle3D: TracedRayResult[]
): void {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const ray of bundle3D) {
    const hit = ray.sensorHit;
    if (!hit) continue;
    const p = projectPoint3D({ x: hit.x, y: hit.y, z: system.sensorZ }, cam);
    if (!p.visible) continue;
    const [r, g, b] = hit.rgb;
    const rad = Math.max(2.5, Math.min(10, 3.8 * p.scale * 0.35));
    const grad = ctx.createRadialGradient(p.x, p.y, 0.2, p.x, p.y, rad);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.45 * hit.intensity).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawBarrelAnnotations3D(
  ctx: CanvasRenderingContext2D,
  cam: Camera3DBasis,
  env: BarrelEnvelope,
  system: OpticalSystem,
  metrics: OpticalMetrics
): void {
  ctx.save();
  ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';

  const drawCallout = (anchor: Vec3, label: string, color: string, dy = -16) => {
    const p = projectPoint3D(anchor, cam);
    if (!p.visible) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, p.y + dy + 4);
    ctx.stroke();

    ctx.fillStyle = 'rgba(6, 10, 18, 0.8)';
    const tw = ctx.measureText(label).width;
    ctx.fillRect(p.x - tw * 0.5 - 4, p.y + dy - 8, tw + 8, 13);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(label, p.x, p.y + dy + 1);
  };

  drawCallout(
    { x: 0, y: env.outerR + 2.5, z: env.focusRingZ },
    `FOCUS HELICOID`,
    '#ffbe5c',
    -18
  );

  if (system.aperture.enabled) {
    drawCallout(
      { x: 0, y: -(env.outerR + 1), z: system.aperture.z },
      `IRIS f/${metrics.fNumber.toFixed(1)} · ${system.aperture.blades}b`,
      '#73f0cb',
      18
    );
  }

  drawCallout(
    { x: 0, y: Math.min(20, system.sensorHalfHeight * 0.72) + 3, z: system.sensorZ },
    `CMOS SENSOR`,
    '#5ce6ff',
    -16
  );

  ctx.restore();
}
