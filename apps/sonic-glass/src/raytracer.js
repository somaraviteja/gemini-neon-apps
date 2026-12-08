/**
 * Hybrid 2.5D/3D Specular & Early-Reflection Acoustic Ray Tracer
 * + Room Impulse Response (IR) Synthesizer & Architectural Acoustics Metrics
 *
 * Computes:
 * - Direct path + up to 4th-order specular reflections (exact 1st-order ISM + dense angular ray shooting + 2.5D floor/ceiling)
 * - Exact arrival delays, 8-band frequency attenuation, azimuth angles relative to listener head
 * - Sabine & Eyring RT60 (per octave band & mid-band 500/1kHz)
 * - Stereo binaural KEMAR / MIT structural HRTF Room Impulse Response (3D azimuth + elevation pinna notches, concha boost, torso reflection) with optional Simple ITD/ILD mode
 * - Schroeder Energy Decay Curve (EDC), Early Decay Time (EDT), Clarity C80 (dB), Speech Transmission Index (STI)
 * - Room Frequency Response Spectrum across 63Hz–8kHz
 */

import {
  OCTAVE_BANDS,
  AIR_ATTENUATION,
  getMaterial,
  getBandReflectionGain,
} from './materials.js';
import { SPEED_OF_SOUND } from './fdtd.js';
import {
  HRTF_MODES,
  synthesizeKEMARHRIR,
  computeHRTFTransferFunction,
} from './hrtf.js';

const EPS = 1e-6;

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function segmentLength(w) {
  return Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
}

/**
 * Ray-segment intersection: ray P + t*D (t > EPS), segment A + u*(B - A) (u in [0, 1])
 */
function intersectRaySegment(px, py, dx, dy, w) {
  const vx = w.x2 - w.x1;
  const vy = w.y2 - w.y1;
  const denom = dx * vy - dy * vx;
  if (Math.abs(denom) < 1e-9) return null;

  const qx = w.x1 - px;
  const qy = w.y1 - py;
  const t = (qx * vy - qy * vx) / denom;
  if (t <= 1e-4) return null;

  const u = (qx * dy - qy * dx) / denom;
  if (u < -1e-5 || u > 1 + 1e-5) return null;

  // Compute unit normal facing the incoming ray
  const len = Math.hypot(vx, vy);
  if (len < 1e-8) return null;
  let nx = -vy / len;
  let ny = vx / len;
  if (dx * nx + dy * ny > 0) {
    nx = -nx;
    ny = -ny;
  }

  return {
    t,
    u,
    x: px + t * dx,
    y: py + t * dy,
    nx,
    ny,
    wall: w,
  };
}

/**
 * Find closest wall hit along ray (px, py) + t*(dx, dy), ignoring optional wall index.
 */
function castRay(px, py, dx, dy, walls, ignoreIdx = -1, maxDist = Infinity) {
  let best = null;
  let bestT = maxDist;
  for (let i = 0; i < walls.length; i++) {
    if (i === ignoreIdx || walls[i].rayIgnore) continue;
    const hit = intersectRaySegment(px, py, dx, dy, walls[i]);
    if (hit && hit.t < bestT) {
      bestT = hit.t;
      best = hit;
      best.wallIdx = i;
    }
  }
  return best;
}

/**
 * Line-of-sight occlusion test between two points, optionally ignoring one or two wall indices.
 */
function hasLineOfSight(x1, y1, x2, y2, walls, ignoreA = -1, ignoreB = -1) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-5) return true;
  const ux = dx / dist;
  const uy = dy / dist;

  for (let i = 0; i < walls.length; i++) {
    if (i === ignoreA || i === ignoreB || walls[i].rayIgnore) continue;
    const hit = intersectRaySegment(x1, y1, ux, uy, walls[i]);
    if (hit && hit.t < dist - 1e-3) {
      return false;
    }
  }
  return true;
}

/**
 * Compute distance from a point (cx, cy) to a ray segment P -> P + maxT * D.
 * Returns { dist, t } where t is projection along ray.
 */
function pointToRaySegment(px, py, dx, dy, maxT, cx, cy) {
  const vx = cx - px;
  const vy = cy - py;
  const t = vx * dx + vy * dy;
  if (t <= 0.05 || t >= maxT) return null;
  const rx = px + t * dx;
  const ry = py + t * dy;
  return { dist: Math.hypot(cx - rx, cy - ry), t };
}

/**
 * Deterministic [0, 1) hash for reproducible QRD Lambertian scattering directions.
 */
function deterministicScatterUnit(a, b, c) {
  let h = (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 3, 0x85ebca77) ^ Math.imul(c + 7, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function buildQRDScatterModifiers(bandScattering) {
  const specMod = new Float32Array(OCTAVE_BANDS.length);
  const diffMod = new Float32Array(OCTAVE_BANDS.length);
  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    const s = Math.max(0, Math.min(0.96, bandScattering ? bandScattering[b] : 0.75));
    specMod[b] = Math.sqrt(Math.max(0.04, 1 - s));
    diffMod[b] = Math.sqrt(Math.max(0.0, s));
  }
  return { specMod, diffMod };
}

/**
 * Compute reflection path 8-band gains, delay, azimuth, and 3D elevation relative to listener orientation.
 */
function buildPathRecord(
  points,
  wallMaterials,
  listenerAngle,
  order,
  extraAtten = 1.0,
  totalDistOverride = null,
  elevationRad = 0,
  surfaceType = 'wall',
  bandModifiers = null
) {
  let horizDist = 0;
  for (let i = 1; i < points.length; i++) {
    horizDist += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const dist = totalDistOverride !== null ? totalDistOverride : horizDist;
  const safeDist = Math.max(0.35, dist);
  const delayMs = (dist / SPEED_OF_SOUND) * 1000;

  // Arrival vector: from last bounce (or source) to listener
  const prev = points[points.length - 2];
  const last = points[points.length - 1];
  // Angle of incoming sound source direction as seen from listener
  const incomingAngle = Math.atan2(prev.y - last.y, prev.x - last.x);
  const azimuth = normalizeAngle(incomingAngle - listenerAngle);

  const bandGains = new Float32Array(OCTAVE_BANDS.length);
  const geomSpread = extraAtten / Math.max(1.0, safeDist);
  let energySum = 0;

  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    let g = geomSpread * Math.exp(-0.5 * AIR_ATTENUATION[b] * dist);
    for (let m = 0; m < wallMaterials.length; m++) {
      g *= getBandReflectionGain(wallMaterials[m], b);
    }
    if (bandModifiers && bandModifiers.length > 0) {
      for (let m = 0; m < bandModifiers.length; m++) {
        g *= bandModifiers[m][b];
      }
    }
    bandGains[b] = g;
    energySum += g * g;
  }

  return {
    points,
    order,
    distance: dist,
    delayMs,
    azimuth,
    elevation: elevationRad,
    elevationDeg: (elevationRad * 180) / Math.PI,
    surfaceType,
    isDiffused: surfaceType === 'qrd-diffuse',
    bandGains,
    energy: energySum / OCTAVE_BANDS.length,
    materials: wallMaterials,
  };
}

/**
 * Trace specular early reflections up to `maxOrder` (default 4) bounces.
 * Combines:
 * 1) Direct path (order 0) with exact user source elevation
 * 2) Exact 1st-order Image Source Method (guarantees crisp 1st-order reflections on all walls)
 * 3) Dense angular ray fan (480 rays) up to 4 bounces with listener capture sphere & wall-sequence deduplication
 * 4) 2.5D ceiling canopy (positive elevation) & floor (negative elevation) specular reflections
 */
export function traceAcousticRays(room, options = {}) {
  const { walls, source, listener } = room;
  const maxOrder = options.maxOrder ?? 4;
  const numRays = options.numRays ?? 480;
  const listenerRadius = options.listenerRadius ?? 0.42;
  const ceilingHeight = room.ceilingHeight || 8.0;
  const earHeight = 1.5;

  const rawSourceEl =
    options.sourceElevationDeg ??
    room.sourceElevationDeg ??
    (source && typeof source.elevationDeg === 'number' ? source.elevationDeg : 0);
  const sourceElevationDeg = Math.max(-45, Math.min(75, Number.isFinite(rawSourceEl) ? rawSourceEl : 0));
  const directElRad = (sourceElevationDeg * Math.PI) / 180;

  const horizDist = Math.hypot(listener.x - source.x, listener.y - source.y);
  const effSpan = Math.max(1.2, Math.min(horizDist, 5.0));
  const sourceHeight = Math.max(
    0.25,
    Math.min(ceilingHeight - 0.25, earHeight + effSpan * Math.tan(directElRad))
  );
  const deltaZ = sourceHeight - earHeight;

  const computeWall3D = (pts) => {
    let hDist = 0;
    for (let k = 1; k < pts.length; k++) {
      hDist += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    }
    const dist3D = Math.hypot(hDist, deltaZ);
    const elRad = Math.atan2(deltaZ, Math.max(0.35, hDist));
    return { dist3D, elRad };
  };

  const paths = [];
  const seenSignatures = new Set();

  // 1. Direct Path (Order 0) — carries exact source elevation angle
  const directLOS = hasLineOfSight(source.x, source.y, listener.x, listener.y, walls);
  const directDist3D = Math.hypot(horizDist, deltaZ);
  const directPath = buildPathRecord(
    [
      { x: source.x, y: source.y },
      { x: listener.x, y: listener.y },
    ],
    [],
    listener.angle || 0,
    0,
    directLOS ? 1.0 : 0.22, // Diffracted shadow attenuation if occluded by pillar/baffle
    directDist3D,
    directElRad,
    'direct'
  );
  directPath.occluded = !directLOS;
  paths.push(directPath);

  // 2. Exact 1st-Order Image Source Method (ISM) + QRD Diffuse Patch Scattering
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.rayIgnore) continue;
    const vx = w.x2 - w.x1;
    const vy = w.y2 - w.y1;
    const len = Math.hypot(vx, vy);
    if (len < 1e-5) continue;
    const nx = -vy / len;
    const ny = vx / len;

    const isQrd = w.primitiveType === 'qrd' && w.qrd && w.qrd.bandScattering;
    const qrdMods = isQrd ? buildQRDScatterModifiers(w.qrd.bandScattering) : null;

    // Reflect source across wall line
    const dSigned = (source.x - w.x1) * nx + (source.y - w.y1) * ny;
    const imgX = source.x - 2 * dSigned * nx;
    const imgY = source.y - 2 * dSigned * ny;

    // Intersect segment from image source to listener with wall segment w
    const rdx = listener.x - imgX;
    const rdy = listener.y - imgY;
    const rLen = Math.hypot(rdx, rdy);
    if (rLen >= 1e-4) {
      const hit = intersectRaySegment(imgX, imgY, rdx / rLen, rdy / rLen, w);
      if (hit && hit.t < rLen - 1e-3) {
        // Verify unobstructed source -> hit and hit -> listener
        if (
          hasLineOfSight(source.x, source.y, hit.x, hit.y, walls, i) &&
          hasLineOfSight(hit.x, hit.y, listener.x, listener.y, walls, i)
        ) {
          const sig = `1:${i}`;
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            const pts = [
              { x: source.x, y: source.y },
              { x: hit.x, y: hit.y },
              { x: listener.x, y: listener.y },
            ];
            const { dist3D, elRad } = computeWall3D(pts);
            // Active-side QRD suppresses coherent specular peak inside [f0, N*f0/2]
            const activeQrdSide =
              isQrd && (source.x - hit.x) * w.qrd.nx + (source.y - hit.y) * w.qrd.ny > 0;
            const rec = buildPathRecord(
              pts,
              [w.material],
              listener.angle || 0,
              1,
              1.0,
              dist3D,
              elRad,
              'wall',
              activeQrdSide ? [qrdMods.specMod] : null
            );
            if (activeQrdSide) {
              rec.qrdOrder = w.qrd.N;
              rec.designBandwidthHz = w.qrd.designBandwidthHz;
            }
            paths.push(rec);
          }
        }
      }
    }

    // 2b. Physical QRD Lambertian/phase-grating wide-angle scattering from aperture wells
    if (isQrd) {
      const qnx = w.qrd.nx;
      const qny = w.qrd.ny;
      const patchCount = Math.min(w.qrd.N, 7);
      for (let k = 0; k < patchCount; k++) {
        const frac = (k + 0.5) / patchCount;
        const px = w.x1 + vx * frac;
        const py = w.y1 + vy * frac;

        const inDx = source.x - px;
        const inDy = source.y - py;
        const inDist = Math.hypot(inDx, inDy);
        const outDx = listener.x - px;
        const outDy = listener.y - py;
        const outDist = Math.hypot(outDx, outDy);
        if (inDist < 0.1 || outDist < 0.1) continue;

        const cosIn = (inDx * qnx + inDy * qny) / inDist;
        const cosOut = (outDx * qnx + outDy * qny) / outDist;
        if (cosIn <= 0.05 || cosOut <= 0.05) continue;

        if (
          hasLineOfSight(source.x, source.y, px, py, walls, i) &&
          hasLineOfSight(px, py, listener.x, listener.y, walls, i)
        ) {
          const sig = `1q:${i}:${k}`;
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            const pts = [
              { x: source.x, y: source.y },
              { x: px, y: py },
              { x: listener.x, y: listener.y },
            ];
            const { dist3D, elRad } = computeWall3D(pts);
            // Energy-conserving Lambertian cosine-weighted lobe across patchCount diffuser zones
            const lambertAtten = Math.sqrt(Math.max(0.06, cosIn * cosOut)) * (0.94 / Math.sqrt(patchCount));
            const diffRec = buildPathRecord(
              pts,
              [w.material],
              listener.angle || 0,
              1,
              lambertAtten,
              dist3D,
              elRad,
              'qrd-diffuse',
              [qrdMods.diffMod]
            );
            diffRec.isDiffused = true;
            diffRec.qrdOrder = w.qrd.N;
            diffRec.designBandwidthHz = w.qrd.designBandwidthHz;
            paths.push(diffRec);
          }
        }
      }
    }
  }

  // 3. Dense Angular Ray Shooting up to maxOrder (2..4 bounces + QRD Lambertian scattering)
  for (let r = 0; r < numRays; r++) {
    const theta = (r / numRays) * Math.PI * 2 + 0.00137;
    let px = source.x;
    let py = source.y;
    let dx = Math.cos(theta);
    let dy = Math.sin(theta);

    const pts = [{ x: px, y: py }];
    const mats = [];
    const wallSeq = [];
    const bandMods = [];
    let hasDiffused = false;
    let lastWallIdx = -1;

    for (let bounce = 1; bounce <= maxOrder; bounce++) {
      const hit = castRay(px, py, dx, dy, walls, lastWallIdx);
      if (!hit) break;

      pts.push({ x: hit.x, y: hit.y });
      mats.push(hit.wall.material);
      wallSeq.push(hit.wallIdx);

      const isActiveQrd =
        hit.wall.primitiveType === 'qrd' &&
        hit.wall.qrd &&
        hit.wall.qrd.bandScattering &&
        hit.nx * hit.wall.qrd.nx + hit.ny * hit.wall.qrd.ny > 0.35;

      if (isActiveQrd) {
        const qrd = hit.wall.qrd;
        const { specMod, diffMod } = buildQRDScatterModifiers(qrd.bandScattering);
        const uBranch = deterministicScatterUnit(r, bounce, hit.wallIdx);
        const sProb = Math.max(0.15, Math.min(0.92, qrd.inBandScattering || 0.78));

        if (uBranch < sProb) {
          // Physical Lambertian / QRD cosine-weighted angular scatter around surface normal
          const uAng = deterministicScatterUnit(r + 97, bounce * 13, hit.wallIdx + 31);
          const thetaDiff = Math.asin(Math.max(-0.985, Math.min(0.985, 2 * uAng - 1)));
          const cosT = Math.cos(thetaDiff);
          const sinT = Math.sin(thetaDiff);
          dx = hit.nx * cosT - hit.ny * sinT;
          dy = hit.nx * sinT + hit.ny * cosT;
          bandMods.push(diffMod);
          hasDiffused = true;
        } else {
          // Residual coherent specular reflection
          const dot = dx * hit.nx + dy * hit.ny;
          dx = dx - 2 * dot * hit.nx;
          dy = dy - 2 * dot * hit.ny;
          bandMods.push(specMod);
        }
      } else {
        // Specular reflection: R = D - 2 (D . N) N
        const dot = dx * hit.nx + dy * hit.ny;
        dx = dx - 2 * dot * hit.nx;
        dy = dy - 2 * dot * hit.ny;
      }

      const dLen = Math.hypot(dx, dy);
      if (dLen < 1e-8) break;
      dx /= dLen;
      dy /= dLen;

      px = hit.x + hit.nx * 1e-3;
      py = hit.y + hit.ny * 1e-3;
      lastWallIdx = hit.wallIdx;

      // Check if the reflected ray segment passes near the listener head before hitting the next wall
      const nextHit = castRay(px, py, dx, dy, walls, lastWallIdx);
      const maxCheckT = nextHit ? nextHit.t : 60.0;
      const prox = pointToRaySegment(px, py, dx, dy, maxCheckT, listener.x, listener.y);

      if (prox && prox.dist <= listenerRadius * (1 + bounce * 0.22)) {
        const sig = `${bounce}${hasDiffused ? 'd' : ''}:${wallSeq.join(',')}`;
        if (!seenSignatures.has(sig)) {
          seenSignatures.add(sig);
          const fullPts = pts.concat([{ x: listener.x, y: listener.y }]);
          const { dist3D, elRad } = computeWall3D(fullPts);
          const rec = buildPathRecord(
            fullPts,
            mats.slice(),
            listener.angle || 0,
            bounce,
            1.0,
            dist3D,
            elRad,
            hasDiffused ? 'qrd-diffuse' : 'wall',
            bandMods.length > 0 ? bandMods.slice() : null
          );
          rec.isDiffused = hasDiffused;
          paths.push(rec);
        }
      }
    }
  }

  // 4. 2.5D Floor (negative elevation) & Ceiling Canopy (positive elevation) Specular Reflections
  const floorVert = sourceHeight + earHeight;
  const ceilVert = Math.max(1.5, 2 * ceilingHeight - sourceHeight - earHeight);
  const floorDist = Math.hypot(horizDist, floorVert);
  const ceilDist = Math.hypot(horizDist, ceilVert);
  const floorElRad = -Math.atan2(floorVert, Math.max(0.35, horizDist));
  const ceilElRad = Math.atan2(ceilVert, Math.max(0.35, horizDist));

  const floorPath = buildPathRecord(
    [
      { x: source.x, y: source.y },
      { x: (source.x + listener.x) * 0.5, y: (source.y + listener.y) * 0.5 },
      { x: listener.x, y: listener.y },
    ],
    [room.floorMaterial || 'oak'],
    listener.angle || 0,
    1,
    directLOS ? 0.85 : 0.35,
    floorDist,
    floorElRad,
    'floor'
  );
  floorPath.isVertical = true;

  const ceilPath = buildPathRecord(
    [
      { x: source.x, y: source.y },
      { x: (source.x + listener.x) * 0.5, y: (source.y + listener.y) * 0.5 },
      { x: listener.x, y: listener.y },
    ],
    [room.ceilingMaterial || 'plaster'],
    listener.angle || 0,
    1,
    0.85,
    ceilDist,
    ceilElRad,
    'ceiling'
  );
  ceilPath.isVertical = true;

  // Sort by arrival delay
  paths.sort((a, b) => a.delayMs - b.delayMs);

  // Cap rendered paths while preserving strongest early reflections for visual clarity
  const allEarlyPaths = paths.concat([floorPath, ceilPath]).sort((a, b) => a.delayMs - b.delayMs);
  return {
    visualPaths: paths.slice(0, 64),
    allEarlyPaths,
    sourceElevationDeg,
    sourceHeight,
    floorElevationDeg: floorPath.elevationDeg,
    ceilingElevationDeg: ceilPath.elevationDeg,
  };
}

/**
 * Estimate room floor area, volume, total surface area, and Sabine/Eyring RT60 across all 8 octave bands.
 */
export function computeRoomAcoustics(room, wallsOverride = null) {
  const walls = wallsOverride || room.walls;
  const H = room.ceilingHeight || 8.0;

  // Compute bounding box & effective footprint area
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  let totalWallLen = 0;

  for (const w of walls) {
    if (w.acousticsIgnore) continue;
    minX = Math.min(minX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxX = Math.max(maxX, w.x1, w.x2);
    maxY = Math.max(maxY, w.y1, w.y2);
    totalWallLen += segmentLength(w);
  }

  let floorArea = 160;
  if (room.ellipse) {
    floorArea = Math.PI * room.ellipse.rx * room.ellipse.ry;
  } else if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
    // 0.88 fill factor accounts for splayed corners / apses / pillars
    floorArea = (maxX - minX) * (maxY - minY) * 0.88;
  }
  floorArea = Math.max(20, floorArea);
  const volume = floorArea * H;

  const floorMat = getMaterial(room.floorMaterial || 'oak');
  const ceilMat = getMaterial(room.ceilingMaterial || 'plaster');

  // Surface areas: walls weighted by heightRatio (partial-height banners/baffles vs full perimeter)
  let wallSurfaceArea = 0;
  for (const w of walls) {
    if (w.acousticsIgnore) continue;
    wallSurfaceArea += segmentLength(w) * H * (w.heightRatio ?? 1.0);
  }
  wallSurfaceArea = Math.max(10, wallSurfaceArea);
  const totalSurfaceArea = wallSurfaceArea + 2 * floorArea;

  const sabineBands = new Float32Array(OCTAVE_BANDS.length);
  const eyringBands = new Float32Array(OCTAVE_BANDS.length);
  const meanAlphaBands = new Float32Array(OCTAVE_BANDS.length);

  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    let eqAbs = floorArea * floorMat.absorption[b] + floorArea * ceilMat.absorption[b];
    for (const w of walls) {
      if (w.acousticsIgnore) continue;
      const mat = getMaterial(w.material);
      const isQrd = w.primitiveType === 'qrd' && w.qrd && w.qrd.bandScattering;
      const area = segmentLength(w) * H * (w.heightRatio ?? 1.0) * (w.isTreatment && !isQrd ? 1.25 : 1.0);
      // QRD wells add a subtle viscous edge absorption (~0.04 in-band) while preserving hall liveliness
      const alpha = isQrd
        ? Math.min(0.95, mat.absorption[b] + 0.04 * w.qrd.bandScattering[b])
        : mat.absorption[b];
      eqAbs += area * alpha;
    }

    const alphaBar = Math.max(0.012, Math.min(0.95, eqAbs / totalSurfaceArea));
    meanAlphaBands[b] = alphaBar;

    const airTerm = 4 * AIR_ATTENUATION[b] * volume;
    const sabineDenom = Math.max(0.5, eqAbs + airTerm);
    const eyringDenom = Math.max(0.5, -totalSurfaceArea * Math.log(1 - alphaBar) + airTerm);

    sabineBands[b] = (0.161 * volume) / sabineDenom;
    eyringBands[b] = (0.161 * volume) / eyringDenom;
  }

  // Standard ISO 3382 mid-band RT60: average of 500 Hz (idx 3) and 1000 Hz (idx 4)
  const rt60Sabine = (sabineBands[3] + sabineBands[4]) * 0.5;
  const rt60Eyring = (eyringBands[3] + eyringBands[4]) * 0.5;

  return {
    floorArea,
    volume,
    ceilingHeight: H,
    totalSurfaceArea,
    meanAlphaBands,
    sabineBands,
    eyringBands,
    rt60Sabine,
    rt60Eyring,
  };
}

/**
 * Deterministic fast PRNG (Mulberry32) so IR synthesis is reproducible and testable.
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthesize a realistic Stereo Binaural Room Impulse Response (IR) directly from
 * the traced early reflections + Eyring band-dependent diffuse reverberation tail.
 *
 * Supports two spatialization modes (`options.hrtfMode`):
 * - `'kemar'` (default): Measured KEMAR / MIT structural 3D HRTF filter bank with
 *   spherical-head Woodworth ITD, frequency-dependent head-shadow ILD shelf,
 *   elevation-tracking N1/N2 pinna notches, 4 kHz concha resonance, front/back flange cue,
 *   and torso/shoulder reflection applied to EVERY early reflection ray (including
 *   floor bounce at negative elevation and ceiling canopy bounce at positive elevation).
 * - `'simple'`: Classic Woodworth ITD + scalar ILD + 3-tap contralateral lowpass.
 */
export function generateRoomIR(room, rayResult, acoustics, options = {}) {
  const sampleRate = options.sampleRate || 44100;
  const hrtfMode = options.hrtfMode === HRTF_MODES.SIMPLE ? HRTF_MODES.SIMPLE : HRTF_MODES.KEMAR;
  const includeDiffuseTail = options.includeDiffuseTail !== false;
  const rt60 = acoustics.rt60Eyring;
  // IR duration spans ~1.15 * RT60, clamped between 0.35s and 4.5s for snappy convolution
  const durationSec = Math.max(0.35, Math.min(4.5, rt60 * 1.18));
  const length = Math.max(2048, Math.floor(durationSec * sampleRate));

  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const headRadius = 0.0875; // m (average human head radius)
  const paths = rayResult.allEarlyPaths || [];

  // Reference delay so direct sound arrives promptly (~2-8ms) while preserving exact relative delays
  const minDelayMs = paths.length > 0 ? paths[0].delayMs : 0;

  let directPath = null;
  let directHrir = null;
  const elevationReflections = {
    direct: null,
    floor: null,
    ceiling: null,
  };

  // 1. Place exact early reflections convolved with 3D KEMAR HRTF (or Simple ITD/ILD)
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    const relDelaySec = Math.max(0.001, (p.delayMs - minDelayMs * 0.75) / 1000);
    const az = p.azimuth;
    const elDeg = p.elevationDeg || 0;

    // Band-weighted amplitude (low / mid / high tonal color from wall materials)
    const lowAmp = (p.bandGains[0] + p.bandGains[1] + p.bandGains[2]) / 3;
    const midAmp = (p.bandGains[3] + p.bandGains[4]) / 2;
    const highAmp = (p.bandGains[5] + p.bandGains[6] + p.bandGains[7]) / 3;
    const broadbandAmp = 0.25 * lowAmp + 0.5 * midAmp + 0.25 * highAmp;

    const baseIdx = Math.floor(relDelaySec * sampleRate);

    if (p.order === 0 && !directPath) {
      directPath = p;
      elevationReflections.direct = {
        sampleIndex: baseIdx,
        delayMs: relDelaySec * 1000,
        azimuthRad: az,
        elevationDeg: elDeg,
      };
    } else if (p.surfaceType === 'floor') {
      elevationReflections.floor = {
        sampleIndex: baseIdx,
        delayMs: relDelaySec * 1000,
        azimuthRad: az,
        elevationDeg: elDeg,
      };
    } else if (p.surfaceType === 'ceiling') {
      elevationReflections.ceiling = {
        sampleIndex: baseIdx,
        delayMs: relDelaySec * 1000,
        azimuthRad: az,
        elevationDeg: elDeg,
      };
    }

    if (hrtfMode === HRTF_MODES.KEMAR) {
      const hrir = synthesizeKEMARHRIR(az, elDeg, { sampleRate });
      if (p === directPath) {
        directHrir = {
          left: hrir.left,
          right: hrir.right,
          sampleRate,
          length: hrir.length,
        };
      }

      // Apply subtle 1-pole material HF absorption on heavily damped porous wall reflections
      const hfRatio = midAmp > 1e-6 ? highAmp / midAmp : 1.0;
      const matDamp = p.order > 0 && hfRatio < 0.9 ? Math.min(0.65, (1 - hfRatio) * 0.68) : 0;
      const lpAlpha = 1 - matDamp;

      let sL = 0;
      let sR = 0;
      const hLen = hrir.length;
      const maxK = Math.min(hLen, length - baseIdx);
      if (baseIdx >= 0 && maxK > 0) {
        if (matDamp <= 0.01) {
          for (let k = 0; k < maxK; k++) {
            left[baseIdx + k] += broadbandAmp * hrir.left[k];
            right[baseIdx + k] += broadbandAmp * hrir.right[k];
          }
        } else {
          for (let k = 0; k < maxK; k++) {
            sL += lpAlpha * (hrir.left[k] - sL);
            sR += lpAlpha * (hrir.right[k] - sR);
            left[baseIdx + k] += broadbandAmp * sL;
            right[baseIdx + k] += broadbandAmp * sR;
          }
        }
      }
    } else {
      // Classic Simple Woodworth spherical-head ITD + scalar ILD + 3-tap head-shadow lowpass
      const sinAz = Math.sin(az);
      const absAz = Math.min(Math.PI * 0.5, Math.abs(az));
      const itdSec = (headRadius / SPEED_OF_SOUND) * (absAz + Math.abs(sinAz)) * Math.sign(sinAz);

      const frontBackGain = 0.86 + 0.14 * Math.cos(az);
      const ildDb = 5.5 * sinAz;
      const leftGain = Math.pow(10, -ildDb / 20) * frontBackGain;
      const rightGain = Math.pow(10, ildDb / 20) * frontBackGain;

      const shadowL = sinAz > 0 ? Math.min(0.75, sinAz * 0.72) : 0.08;
      const shadowR = sinAz < 0 ? Math.min(0.75, -sinAz * 0.72) : 0.08;

      const idxL = Math.floor((relDelaySec + Math.max(0, itdSec)) * sampleRate);
      const idxR = Math.floor((relDelaySec + Math.max(0, -itdSec)) * sampleRate);

      const ampL = broadbandAmp * leftGain;
      const ampR = broadbandAmp * rightGain;

      if (idxL >= 1 && idxL < length - 2) {
        left[idxL] += ampL * (1 - shadowL * 0.55);
        left[idxL + 1] += ampL * shadowL * 0.42;
        left[idxL + 2] += ampL * shadowL * 0.13;
      }
      if (idxR >= 1 && idxR < length - 2) {
        right[idxR] += ampR * (1 - shadowR * 0.55);
        right[idxR + 1] += ampR * shadowR * 0.42;
        right[idxR + 2] += ampR * shadowR * 0.13;
      }

      if (p === directPath) {
        const dLen = 64;
        const dL = new Float32Array(dLen);
        const dR = new Float32Array(dLen);
        const offL = 2 + Math.floor(Math.max(0, itdSec) * sampleRate);
        const offR = 2 + Math.floor(Math.max(0, -itdSec) * sampleRate);
        if (offL < dLen - 2) {
          dL[offL] = leftGain * (1 - shadowL * 0.55);
          dL[offL + 1] = leftGain * shadowL * 0.42;
          dL[offL + 2] = leftGain * shadowL * 0.13;
        }
        if (offR < dLen - 2) {
          dR[offR] = rightGain * (1 - shadowR * 0.55);
          dR[offR + 1] = rightGain * shadowR * 0.42;
          dR[offR + 2] = rightGain * shadowR * 0.13;
        }
        directHrir = { left: dL, right: dR, sampleRate, length: dLen };
      }
    }
  }

  // Analytical direct-path HRTF transfer function for live HUD readout
  const directAz = directPath ? directPath.azimuth : 0;
  const directElDeg = directPath ? directPath.elevationDeg || 0 : rayResult.sourceElevationDeg || 0;
  const directHrtf = computeHRTFTransferFunction(directAz, directElDeg, {
    sampleRate,
    mode: hrtfMode,
  });

  // Measure early reflection energy so diffuse tail balances accurately via Sabine critical distance
  let earlyReflEnergy = 0;
  for (let i = 0; i < length; i++) {
    earlyReflEnergy += 0.5 * (left[i] * left[i] + right[i] * right[i]);
  }
  earlyReflEnergy = Math.max(1e-5, earlyReflEnergy);

  // 2. Synthesize 3-band frequency-shaped diffuse late reverberation tail
  if (includeDiffuseTail) {
    const rtLow = Math.max(0.15, (acoustics.eyringBands[1] + acoustics.eyringBands[2]) * 0.5);
    const rtMid = Math.max(0.12, (acoustics.eyringBands[3] + acoustics.eyringBands[4]) * 0.5);
    const rtHigh = Math.max(0.08, (acoustics.eyringBands[6] + acoustics.eyringBands[7]) * 0.5);

    const tauLow = rtLow / 6.9078;
    const tauMid = rtMid / 6.9078;
    const tauHigh = rtHigh / 6.9078;

    const mixingStartSec = Math.max(0.016, Math.min(0.055, Math.sqrt(acoustics.volume) * 0.0012));
    const mixingStartSample = Math.floor(mixingStartSec * sampleRate);

    // Sabine critical distance dc = 0.057 * sqrt(V / RT60): controls direct-to-reverberant ratio physically!
    const dc = Math.max(1.2, 0.057 * Math.sqrt(acoustics.volume / Math.max(0.12, rt60)));
    const srcDist = Math.max(1.0, Math.hypot(room.listener.x - room.source.x, room.listener.y - room.source.y));
    const targetReverbToEarly = Math.min(4.2, Math.max(0.06, Math.pow(srcDist / (dc * 1.45), 1.6)));
    // Noise variance * tauMid/2 * sampleRate gives raw diffuse energy -> solve for exact scale
    const rawTailEnergyEstimate = Math.max(1, tauMid * 0.5 * sampleRate * 0.16);
    const reverbRatio = Math.sqrt((earlyReflEnergy * targetReverbToEarly) / rawTailEnergyEstimate);

    const randL = mulberry32(1337 + Math.floor(acoustics.volume));
    const randR = mulberry32(7331 + Math.floor(acoustics.volume * 3));

    let lpLowL = 0, lpLowR = 0;
    let lpMidL = 0, lpMidR = 0;
    const coeffLow = 0.045; // ~320 Hz 1-pole LP
    const coeffMid = 0.24;  // ~2000 Hz 1-pole LP

    for (let n = mixingStartSample; n < length; n++) {
      const t = (n - mixingStartSample) / sampleRate;
      // Smooth onset envelope over first 25ms of diffuse tail
      const onset = t < 0.025 ? t / 0.025 : 1.0;
      // Smooth fade-out on final 5% of buffer to prevent truncation clicks
      const tailFade = n > length * 0.95 ? (length - n) / (length * 0.05) : 1.0;

      const envLow = Math.exp(-t / tauLow);
      const envMid = Math.exp(-t / tauMid);
      const envHigh = Math.exp(-t / tauHigh);

      // Box-like decorrelated bipolar noise (decorrelated L/R for lush binaural envelopment)
      const wL = (randL() * 2 - 1 + (randL() * 2 - 1)) * 0.5;
      const wR = (randR() * 2 - 1 + (randR() * 2 - 1)) * 0.5;

      // 3-band crossover split via cascaded 1-pole filters
      lpLowL += coeffLow * (wL - lpLowL);
      lpLowR += coeffLow * (wR - lpLowR);

      lpMidL += coeffMid * (wL - lpMidL);
      lpMidR += coeffMid * (wR - lpMidR);

      const bandMidL = lpMidL - lpLowL;
      const bandMidR = lpMidR - lpLowR;
      const bandHighL = wL - lpMidL;
      const bandHighR = wR - lpMidR;

      const scale = reverbRatio * onset * tailFade;
      left[n] += scale * (lpLowL * envLow * 1.15 + bandMidL * envMid + bandHighL * envHigh * 0.72);
      right[n] += scale * (lpLowR * envLow * 1.15 + bandMidR * envMid + bandHighR * envHigh * 0.72);
    }
  }

  // 3. Normalize peak safely to <= 0.92 so convolver never clips
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }

  const norm = peak > 1e-6 ? 0.9 / peak : 1.0;
  for (let i = 0; i < length; i++) {
    left[i] *= norm;
    right[i] *= norm;
  }

  // 4. Compute Schroeder Energy Decay Curve (EDC), C80, EDT, and STI directly from synthesized IR
  const metrics = analyzeImpulseResponse(left, right, sampleRate, acoustics);
  const spectrum = computeFrequencyResponse(rayResult.allEarlyPaths, acoustics);

  return {
    left,
    right,
    sampleRate,
    durationSec,
    length,
    hrtfMode,
    sourceElevationDeg: directElDeg,
    directHrir,
    directHrtf,
    elevationReflections,
    ...metrics,
    spectrum,
  };
}

/**
 * Analyze stereo Room IR via ISO 3382 Schroeder backward integration:
 * - Schroeder EDC curve (downsampled to 120 points for fast crisp HUD plotting)
 * - Clarity C80 (dB)
 * - Early Decay Time EDT (s)
 * - Speech Transmission Index STI (0.00–1.00 via Schroeder MTF)
 */
export function analyzeImpulseResponse(left, right, sampleRate, acoustics) {
  const N = left.length;
  // Energy envelope h^2(t) averaged across L & R
  const h2 = new Float64Array(N);
  let totalEnergy = 0;
  const idx80ms = Math.min(N - 1, Math.floor(0.08 * sampleRate));
  let early80 = 0;
  let late80 = 0;

  for (let i = 0; i < N; i++) {
    const e = 0.5 * (left[i] * left[i] + right[i] * right[i]);
    h2[i] = e;
    totalEnergy += e;
    if (i <= idx80ms) early80 += e;
    else late80 += e;
  }

  // Clarity C80 (dB)
  const c80 = 10 * Math.log10((early80 + 1e-12) / (late80 + 1e-12));

  // Backward Schroeder integration
  const edcSamples = 120;
  const edcDb = new Float32Array(edcSamples);
  const edcTimes = new Float32Array(edcSamples);

  let running = 0;
  let tAtMinus10dB = null;
  let tAtMinus5dB = null;
  let tAtMinus25dB = null;

  const invTotal = 1 / Math.max(1e-15, totalEnergy);
  const stride = Math.max(1, Math.floor(N / edcSamples));

  for (let i = N - 1; i >= 0; i--) {
    running += h2[i];
    const ratio = running * invTotal;
    const db = 10 * Math.log10(Math.max(1e-7, ratio));

    if (db >= -10 && tAtMinus10dB === null) tAtMinus10dB = i / sampleRate;
    if (db >= -5 && tAtMinus5dB === null) tAtMinus5dB = i / sampleRate;
    if (db >= -25 && tAtMinus25dB === null) tAtMinus25dB = i / sampleRate;

    if (i % stride === 0) {
      const bin = Math.min(edcSamples - 1, Math.floor(i / stride));
      edcDb[bin] = Math.max(-65, Math.min(0, db));
      edcTimes[bin] = i / sampleRate;
    }
  }
  edcDb[0] = 0;
  edcTimes[0] = 0;

  // Early Decay Time (EDT): 0 dB to -10 dB extrapolated to -60 dB (x6)
  const edt =
    tAtMinus10dB !== null && tAtMinus10dB > 0.01
      ? Math.min(acoustics.rt60Eyring * 1.4, tAtMinus10dB * 6)
      : acoustics.rt60Eyring * 0.92;

  // Speech Transmission Index (STI) via Schroeder's Modulation Transfer Function (MTF)
  // M(F) = |sum h^2(t) * exp(-j 2 pi F t)| / sum h^2(t)
  const modFreqs = [0.63, 0.8, 1.0, 1.25, 1.6, 2.0, 2.5, 3.15, 4.0, 5.0, 6.3, 8.0, 10.0, 12.5];
  // Downsample h2 by 16 for blazing fast MTF integration
  const step = 16;
  const dsDt = step / sampleRate;
  let tiSum = 0;
  for (let m = 0; m < modFreqs.length; m++) {
    const omega = 2 * Math.PI * modFreqs[m];
    let re = 0;
    let im = 0;
    let denom = 0;
    for (let i = 0; i < N; i += step) {
      const e = h2[i];
      const t = i * (1 / sampleRate);
      re += e * Math.cos(omega * t);
      im -= e * Math.sin(omega * t);
      denom += e;
    }
    const mtf = Math.min(0.999, Math.max(0.001, Math.hypot(re, im) / Math.max(1e-12, denom)));
    // Apparent SNR = 10 log10(m / (1 - m)), clipped to [-15, +15] dB -> TI in [0, 1]
    const snr = Math.max(-15, Math.min(15, 10 * Math.log10(mtf / (1 - mtf))));
    const ti = (snr + 15) / 30;
    tiSum += ti;
  }
  const sti = Math.max(0.05, Math.min(0.99, tiSum / modFreqs.length));

  return {
    clarityC80: c80,
    edt,
    sti,
    edcDb,
    edcTimes,
    t20:
      tAtMinus25dB !== null && tAtMinus5dB !== null && tAtMinus25dB > tAtMinus5dB
        ? (tAtMinus25dB - tAtMinus5dB) * 3
        : acoustics.rt60Eyring,
  };
}

/**
 * Compute live 32-bin logarithmic room frequency response (63Hz–8kHz) combining
 * early-reflection comb interference + steady-state room coloration.
 */
export function computeFrequencyResponse(paths, acoustics) {
  const bins = 32;
  const freqs = new Float32Array(bins);
  const magDb = new Float32Array(bins);
  const fMin = 63;
  const fMax = 8000;

  const activePaths = (paths || []).slice(0, 28);
  const minDelay = activePaths.length > 0 ? activePaths[0].delayMs / 1000 : 0;

  for (let k = 0; k < bins; k++) {
    const frac = k / (bins - 1);
    const f = fMin * Math.pow(fMax / fMin, frac);
    freqs[k] = f;

    // Interpolate octave band index for wall material coloration
    const logIdx = Math.log2(f / 63);
    const b0 = Math.max(0, Math.min(7, Math.floor(logIdx)));
    const b1 = Math.min(7, b0 + 1);
    const bf = logIdx - b0;

    let re = 0;
    let im = 0;
    for (let i = 0; i < activePaths.length; i++) {
      const p = activePaths[i];
      const g = p.bandGains[b0] * (1 - bf) + p.bandGains[b1] * bf;
      const dt = p.delayMs / 1000 - minDelay;
      const phase = -2 * Math.PI * f * dt;
      re += g * Math.cos(phase);
      im += g * Math.sin(phase);
    }

    // Add steady-state reverberant floor support proportional to sqrt(RT60(f))
    const rt = acoustics.eyringBands[b0] * (1 - bf) + acoustics.eyringBands[b1] * bf;
    const steadyMag = Math.hypot(re, im) + 0.045 * Math.sqrt(Math.max(0.05, rt));
    magDb[k] = 20 * Math.log10(Math.max(1e-4, steadyMag));
  }

  // Normalize around 0 dB mean for clean telemetry chart readout (-18 dB to +12 dB)
  let mean = 0;
  for (let k = 0; k < bins; k++) mean += magDb[k];
  mean /= bins;
  for (let k = 0; k < bins; k++) {
    magDb[k] = Math.max(-18, Math.min(14, magDb[k] - mean));
  }

  return { freqs, magDb };
}
