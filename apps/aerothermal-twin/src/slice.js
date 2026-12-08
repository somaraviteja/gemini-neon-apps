/**
 * 2D Vertical Cross-Section Canyon Slice Engine (M15).
 *
 * Samples an interactive East-West (X-Slice) or North-South (Y-Slice) transect
 * across the 3D urban microclimate grid and reconstructs the full vertical
 * street-canyon profile (s x z, 0m street level up to 75m urban boundary layer):
 *   - Exact building silhouette heights, living green roofs, street materials,
 *     mature oak canopy domes, and tensile shade sails
 *   - Continuous 2D vertical thermal air-temperature & buoyancy heat-plume field T(s, z)
 *     with wind-sheared downwind heat domes and cool shaded canyon pockets
 *   - 2D vertical wind velocity field (u_||(s, z), w(s, z)) capturing logarithmic
 *     rooftop skimming flow, Oke street-canyon vortex recirculation rolls,
 *     windward facade downwash, buoyant thermal updrafts, and strict zero velocity
 *     inside all solid building interior cells
 *   - 3D ray-marched solar shadow wedge & projected slice sun-ray angle
 *   - Deterministic RK2 2D vertical recirculation & skimming-flow streamlines
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, CANOPY_PROPS, CELL_SIZE_M, ROOF } from './constants.js';
import { clamp } from './solar.js';
import {
  computeLogWindSpeed,
  computeStratifiedWindProfile,
  computeUrbanRoughness,
} from './plumes.js';

export const SLICE_MAX_ALTITUDE_M = 75.0;
export const SLICE_DEFAULT_NZ = 30;

/**
 * Identify contiguous open street/courtyard canyons along a 1D building height profile.
 */
function _sliceIdentifyCanyons(buildingHeight, cellSizeM) {
  const ns = buildingHeight.length;
  const canyons = [];
  let s = 0;

  while (s < ns) {
    if (buildingHeight[s] > 0) {
      s++;
      continue;
    }
    const sStart = s;
    while (s < ns && buildingHeight[s] <= 0) s++;
    const sEnd = s - 1;

    const hLeft = sStart > 0 ? buildingHeight[sStart - 1] : 0;
    const hRight = sEnd < ns - 1 ? buildingHeight[sEnd + 1] : 0;
    const widthCells = sEnd - sStart + 1;
    const widthM = widthCells * cellSizeM;
    const flanked = hLeft > 0 && hRight > 0;
    const hMean = flanked ? 0.5 * (hLeft + hRight) : Math.max(hLeft, hRight);
    const aspectRatio = widthM > 0 ? hMean / widthM : 0;

    let regime = 'open';
    if (flanked && aspectRatio >= 0.65) regime = 'skimming';
    else if (flanked && aspectRatio >= 0.28) regime = 'wake';
    else if (hLeft > 0 || hRight > 0) regime = 'isolated';

    canyons.push({
      sStart,
      sEnd,
      widthCells,
      widthM,
      hLeft,
      hRight,
      hMean,
      aspectRatio,
      flanked,
      regime,
    });
  }

  return canyons;
}

/**
 * Sample bilinear 2D velocity (uPar, wVel) inside the vertical slice grid (sCoord in [0, ns-1], zM in [0, zMaxM]).
 */
export function sampleSliceField(slice, sCoord, zM) {
  const { ns, nz, zMaxM, buildingHeight, uPar, wVel, airTemp, shade } = slice;
  if (sCoord < 0 || sCoord > ns - 1 || zM < 0 || zM > zMaxM) {
    return { solid: true, uPar: 0, wVel: 0, speed: 0, airTemp: slice.ambientTempC, shade: 0 };
  }

  const sNear = clamp(Math.round(sCoord), 0, ns - 1);
  if (buildingHeight[sNear] > 0 && zM < buildingHeight[sNear]) {
    return { solid: true, uPar: 0, wVel: 0, speed: 0, airTemp: slice.ambientTempC, shade: 1 };
  }

  const s0 = clamp(Math.floor(sCoord), 0, ns - 1);
  const s1 = Math.min(s0 + 1, ns - 1);
  const fs = clamp(sCoord - s0, 0, 1);

  const zIdxF = (zM / zMaxM) * (nz - 1);
  const z0 = clamp(Math.floor(zIdxF), 0, nz - 1);
  const z1 = Math.min(z0 + 1, nz - 1);
  const fz = clamp(zIdxF - z0, 0, 1);

  const i00 = z0 * ns + s0;
  const i10 = z0 * ns + s1;
  const i01 = z1 * ns + s0;
  const i11 = z1 * ns + s1;

  // Exclude solid interior cells from bilinear interpolation to keep wall boundaries sharp
  const solid = slice.solid;
  const w00 = solid[i00] ? 0 : (1 - fs) * (1 - fz);
  const w10 = solid[i10] ? 0 : fs * (1 - fz);
  const w01 = solid[i01] ? 0 : (1 - fs) * fz;
  const w11 = solid[i11] ? 0 : fs * fz;
  const wSum = w00 + w10 + w01 + w11;

  if (wSum <= 1e-6) {
    return { solid: true, uPar: 0, wVel: 0, speed: 0, airTemp: slice.ambientTempC, shade: 1 };
  }

  const invW = 1.0 / wSum;
  const u = (uPar[i00] * w00 + uPar[i10] * w10 + uPar[i01] * w01 + uPar[i11] * w11) * invW;
  const w = (wVel[i00] * w00 + wVel[i10] * w10 + wVel[i01] * w01 + wVel[i11] * w11) * invW;
  const t = (airTemp[i00] * w00 + airTemp[i10] * w10 + airTemp[i01] * w01 + airTemp[i11] * w11) * invW;
  const sh = (shade[i00] * w00 + shade[i10] * w10 + shade[i01] * w01 + shade[i11] * w11) * invW;

  return {
    solid: false,
    uPar: u,
    wVel: w,
    speed: Math.hypot(u, w),
    airTemp: t,
    shade: sh,
  };
}

/**
 * Integrate deterministic 2D RK2 vertical streamlines through (uPar(s,z), wVel(s,z))
 * to reveal skimming rooftop flow, swirling street-canyon vortex rolls, and rising thermal plumes.
 */
export function computeSliceStreamlines(slice) {
  const { ns, zMaxM, cellSizeM, buildingHeight, canyons, inletUPar } = slice;
  const streamlines = [];
  const dt = 0.65;

  const trace = (seedS, seedZ, dirSign, maxSteps, kind) => {
    const pts = [];
    let s = seedS;
    let z = seedZ;
    const init = sampleSliceField(slice, s, z);
    if (init.solid || init.speed < 0.08) return null;
    pts.push({ s, z, speed: init.speed, w: init.wVel });

    for (let step = 0; step < maxSteps; step++) {
      const k1 = sampleSliceField(slice, s, z);
      if (k1.solid || k1.speed < 0.06) break;

      // Convert physical m/s into slice coordinates (ds in cells, dz in meters)
      const ds1 = (k1.uPar / cellSizeM) * dt * dirSign;
      const dz1 = k1.wVel * dt * dirSign * 1.15;

      const midS = s + ds1 * 0.5;
      const midZ = z + dz1 * 0.5;
      const k2 = sampleSliceField(slice, midS, midZ);
      const uEff = k2.solid ? k1.uPar : k2.uPar;
      const wEff = k2.solid ? k1.wVel : k2.wVel;

      const nextS = s + (uEff / cellSizeM) * dt * dirSign;
      const nextZ = z + wEff * dt * dirSign * 1.15;

      if (nextS < 0.1 || nextS > ns - 1.1 || nextZ < 0.6 || nextZ > zMaxM - 0.8) break;
      const probe = sampleSliceField(slice, nextS, nextZ);
      if (probe.solid) break;

      s = nextS;
      z = nextZ;
      pts.push({ s, z, speed: probe.speed, w: probe.wVel });

      // Prevent infinite tight loops inside strong canyon vortices
      if (kind === 'vortex' && step > 10) {
        const dStart = Math.hypot((s - seedS) * cellSizeM, z - seedZ);
        if (dStart < 2.4) break;
      }
    }

    if (pts.length < 4) return null;
    if (dirSign < 0) pts.reverse();
    return { kind, points: pts };
  };

  // 1. Upper-air skimming flow ribbons entering from upwind edge (and mid-domain refills)
  const upwindS = inletUPar >= -0.05 ? 0.6 : ns - 1.6;
  const altSeeds = [14, 24, 34, 46, 58, 68];
  for (const zSeed of altSeeds) {
    if (zSeed >= zMaxM - 2) continue;
    const line = trace(upwindS, zSeed, 1, 78, 'skimming');
    if (line) streamlines.push(line);
  }
  // Mid-transect skimming seeds so long districts stay evenly populated
  const midFracs = [0.28, 0.54, 0.78];
  for (const frac of midFracs) {
    const sSeed = clamp(frac * (ns - 1), 1, ns - 2);
    const bh = buildingHeight[Math.round(sSeed)];
    for (const dz of [8, 22]) {
      const zSeed = bh + dz;
      if (zSeed > 4 && zSeed < zMaxM - 3) {
        const line = trace(sSeed, zSeed, 1, 44, 'skimming');
        if (line) streamlines.push(line);
      }
    }
  }

  // 2. Street-canyon leeward vortex recirculation loops inside flanked canyons
  for (const c of canyons) {
    if (!c.flanked || c.widthCells < 2 || c.hMean < 8.0) continue;
    const cCenterS = 0.5 * (c.sStart + c.sEnd);
    const cTopZ = Math.min(c.hMean * 0.92, zMaxM - 6);
    if (cTopZ < 7.0) continue;

    // Seed upper-core, lower-core, and lateral vortex arcs inside the canyon cavity
    const seeds = [
      [cCenterS, cTopZ * 0.72],
      [cCenterS, cTopZ * 0.28],
      [c.sStart + Math.max(0.45, c.widthCells * 0.22), cTopZ * 0.50],
      [c.sEnd - Math.max(0.45, c.widthCells * 0.22), cTopZ * 0.50],
    ];
    for (const [ss, zz] of seeds) {
      const fwd = trace(ss, zz, 1, 36, 'vortex');
      if (fwd) streamlines.push(fwd);
    }
  }

  // 3. Buoyant thermal updraft plumes rising off hot unshaded streets & roofs
  const plumeStep = Math.max(5, Math.floor(ns / 11));
  for (let is = 3; is < ns - 3; is += plumeStep) {
    const bh = buildingHeight[is];
    const zStart = bh + 2.2;
    if (zStart >= zMaxM - 8) continue;
    const probe = sampleSliceField(slice, is, zStart);
    if (!probe.solid && probe.wVel > 0.22) {
      const line = trace(is, zStart, 1, 30, 'plume');
      if (line) streamlines.push(line);
    }
  }

  return streamlines;
}

/**
 * Sample a full 2D Vertical Cross-Section Canyon Slice across the MicroclimateSolver.
 *
 * @param {import('./lbm.js').MicroclimateSolver} solver
 * @param {{ axis?: 'x' | 'y', index?: number, zMaxM?: number, nz?: number }} options
 */
export function computeVerticalCanyonSlice(solver, options = {}) {
  const axis = options.axis === 'y' ? 'y' : 'x';
  const nx = solver.nx;
  const ny = solver.ny;
  const cellSizeM = solver.cellSizeM || CELL_SIZE_M;

  const ns = axis === 'x' ? nx : ny;
  const maxIndex = axis === 'x' ? ny - 1 : nx - 1;
  const defaultIdx = Math.floor((maxIndex + 1) * 0.5);
  const index = clamp(
    options.index !== undefined && Number.isFinite(options.index) ? Math.round(options.index) : defaultIdx,
    0,
    maxIndex
  );

  const zMaxM = clamp(options.zMaxM ?? SLICE_MAX_ALTITUDE_M, 35.0, 120.0);
  const nz = clamp(Math.round(options.nz ?? SLICE_DEFAULT_NZ), 16, 48);
  const dz = zMaxM / (nz - 1);

  const zLevels = new Float32Array(nz);
  for (let iz = 0; iz < nz; iz++) {
    zLevels[iz] = iz * dz;
  }

  // 1D transect geometry & surface profiles
  const buildingHeight = new Float32Array(ns);
  const roofType = new Uint8Array(ns);
  const groundType = new Uint8Array(ns);
  const canopyType = new Uint8Array(ns);
  const surfaceTemp = new Float32Array(ns);
  const airTempGround = new Float32Array(ns);
  const utciGround = new Float32Array(ns);
  const mrtGround = new Float32Array(ns);
  const shadowGround = new Float32Array(ns);
  const svfGround = new Float32Array(ns);
  const wGround = new Float32Array(ns);
  const downGround = new Float32Array(ns);

  const uStreet1D = new Float32Array(ns);
  const uMid1D = new Float32Array(ns);
  const uRoof1D = new Float32Array(ns);

  const cellIdxOf = (is) => (axis === 'x' ? index * nx + is : is * nx + index);

  let maxBuildingHeightM = 0;
  let globalMaxBldH = 12;
  for (let i = 0; i < solver.n; i++) {
    if (solver.buildingHeight[i] > globalMaxBldH) globalMaxBldH = solver.buildingHeight[i];
  }

  for (let is = 0; is < ns; is++) {
    const idx = cellIdxOf(is);
    const bh = solver.buildingHeight[idx];
    buildingHeight[is] = bh;
    if (bh > maxBuildingHeightM) maxBuildingHeightM = bh;

    roofType[is] = solver.roofType[idx];
    groundType[is] = solver.groundType[idx];
    canopyType[is] = solver.canopyType[idx];
    surfaceTemp[is] = solver.surfaceTemp[idx];
    airTempGround[is] = solver.airTemp[idx];
    utciGround[is] = solver.utci[idx];
    mrtGround[is] = solver.mrt[idx];
    shadowGround[is] = solver.shadow[idx];
    svfGround[is] = solver.svf[idx];
    wGround[is] = solver.wVel[idx];
    downGround[is] = solver.downdraft[idx];

    uStreet1D[is] = axis === 'x' ? solver.uPhys[idx] : solver.vPhys[idx];
    uMid1D[is] = axis === 'x' ? solver.uMid[idx] : solver.vMid[idx];
    uRoof1D[is] = axis === 'x' ? solver.uRoof[idx] : solver.vRoof[idx];
  }

  // Logarithmic ABL profile & along-transect wind projection
  const { dirX, dirY } = solver.getInletWind();
  const dirPar = axis === 'x' ? dirX : dirY;
  const profile =
    solver.windProfile ||
    computeStratifiedWindProfile(
      solver.windSpeedMs,
      computeUrbanRoughness(solver.buildingHeight, solver.canopyType, solver.n)
    );
  const inletUPar = dirPar * profile.u35;

  const canyons = _sliceIdentifyCanyons(buildingHeight, cellSizeM);

  // 2D fields (row-major: iz * ns + is)
  const total2D = ns * nz;
  const solid = new Uint8Array(total2D);
  const uPar = new Float32Array(total2D);
  const wVel = new Float32Array(total2D);
  const speed = new Float32Array(total2D);
  const airTemp = new Float32Array(total2D);
  const tempAnomaly = new Float32Array(total2D);
  const shade = new Float32Array(total2D);
  const vortexMask = new Float32Array(total2D);

  const amb = solver.ambientTempC;

  // 1. Solid mask + base stratified logarithmic horizontal wind & buoyancy/mechanical vertical velocity
  for (let iz = 0; iz < nz; iz++) {
    const z = zLevels[iz];
    const rowOff = iz * ns;
    const uLogZ = computeLogWindSpeed(Math.max(z, 0.8), profile.uStar, profile.z0, profile.d);
    const uFreeZ = dirPar * uLogZ;

    for (let is = 0; is < ns; is++) {
      const k = rowOff + is;
      const bh = buildingHeight[is];

      // Strictly solid inside buildings (z < buildingHeight)
      if (bh > 0 && z < bh) {
        solid[k] = 1;
        uPar[k] = 0;
        wVel[k] = 0;
        speed[k] = 0;
        airTemp[k] = amb;
        tempAnomaly[k] = 0;
        shade[k] = 1;
        continue;
      }

      // Open air above street (bh === 0) or above building roof (z >= bh)
      let uVal;
      if (bh > 0) {
        // Above a building roof: skimming rooftop boundary layer + parapet crest Venturi speedup
        const dzRoof = Math.max(0, z - bh);
        const roofBL = 0.52 + 0.48 * (1.0 - Math.exp(-dzRoof / 5.5));
        const crestBoost = 1.0 + 0.14 * Math.exp(-dzRoof / 11.0) * clamp(bh / 36.0, 0.25, 1.0);
        if (bh <= 15.0 && z <= 15.0) {
          const blendM = clamp(dzRoof / Math.max(15.0 - bh, 3.0), 0, 1);
          const uLow = uFreeZ * roofBL * crestBoost;
          uVal = uLow * (1 - blendM) + uMid1D[is] * blendM;
        } else if (bh <= 35.0 && z <= 35.0) {
          const t = clamp((z - Math.max(15.0, bh)) / Math.max(35.0 - Math.max(15.0, bh), 4.0), 0, 1);
          const uBot = bh <= 15.0 ? uMid1D[is] : uFreeZ * roofBL * crestBoost;
          uVal = uBot * (1 - t) + uRoof1D[is] * t;
        } else {
          // Above 35m or above supertall parapet: logarithmic ABL continuation blended with solver rooftop flow
          const highBlend = clamp((z - Math.max(35.0, bh)) / 24.0, 0, 1);
          const uRef = bh <= 35.0 ? uRoof1D[is] : uFreeZ * roofBL * crestBoost;
          uVal = (uRef * (1 - highBlend) + uFreeZ * highBlend) * (bh > 35.0 ? 1.0 : crestBoost * 0.98 + 0.02);
        }
      } else {
        // Open street column: interpolate smoothly across 1.5m LBM -> 15m Mid -> 35m Roof -> 75m ABL
        if (z <= 1.5) {
          const floorFactor = 0.62 + 0.38 * (z / 1.5);
          uVal = uStreet1D[is] * floorFactor;
        } else if (z <= 15.0) {
          const t = (z - 1.5) / (15.0 - 1.5);
          // Smooth log-like vertical curve between street and mid-canyon
          const ease = Math.pow(t, 0.78);
          uVal = uStreet1D[is] * (1 - ease) + uMid1D[is] * ease;
        } else if (z <= 35.0) {
          const t = (z - 15.0) / (35.0 - 15.0);
          uVal = uMid1D[is] * (1 - t) + uRoof1D[is] * t;
        } else {
          const t = clamp((z - 35.0) / (zMaxM - 35.0), 0, 1);
          const extraLog = uLogZ / Math.max(profile.u35, 0.25);
          const uRoofExtrap = uRoof1D[is] * extraLog;
          uVal = uRoofExtrap * (1 - t * 0.55) + uFreeZ * (t * 0.55);
        }

        // Oak tree crown aerodynamic drag band (z in 3m..11.5m)
        if (canopyType[is] === CANOPY.OAK_TREE && z >= 2.5 && z <= 12.0) {
          uVal *= 0.84;
        }
      }

      // Buoyant vertical plume velocity w_buoy(s, z)
      const dzSurf = Math.max(0, z - bh);
      // Slight downwind tilt of rising thermal columns from upper shear
      const wBase = wGround[is];
      const tiltShift = wBase > 0.08
        ? clamp((dirPar * profile.u15 * dzSurf) / (Math.max(wBase + 0.8, 1.0) * cellSizeM * 4.2), -3.5, 3.5)
        : 0;
      const sSrc = clamp(Math.round(is - tiltShift), 0, ns - 1);
      const srcBh = buildingHeight[sSrc];
      const useShifted = Math.abs(srcBh - bh) <= 8.0 && wGround[sSrc] > 0.08;
      const wSrc = useShifted ? 0.45 * wBase + 0.55 * wGround[sSrc] : wBase;

      let wVal = 0;
      if (wSrc >= 0) {
        // Rising buoyant thermal plume: ramps rapidly off hot surface, peaks 8..26m, decays aloft
        const ramp = 0.28 + 0.72 * (1.0 - Math.exp(-dzSurf / 2.8));
        const aloftDecay = Math.exp(-Math.max(0, dzSurf - 18.0) / 46.0);
        wVal = wSrc * ramp * aloftDecay;
      } else {
        // Cool sinking downdraft (trees, mist plazas, green roofs): strongest within 0..22m
        const ramp = 0.25 + 0.75 * (1.0 - Math.exp(-dzSurf / 2.2));
        const sinkDecay = Math.exp(-dzSurf / 20.0);
        wVal = wSrc * ramp * sinkDecay;
      }

      // Add mechanical tall-building downwash from solver near street level
      if (bh <= 0 && Math.abs(downGround[is]) > 0.02 && z < 36.0) {
        const mechEnv = Math.sin(clamp(z / 36.0, 0, 1) * Math.PI);
        wVal += downGround[is] * 0.55 * mechEnv;
      }

      uPar[k] = clamp(uVal, -28, 28);
      wVel[k] = clamp(wVal, -3.8, 4.2);
    }
  }

  // 2. Superpose Authentic Street-Canyon Vortex Recirculation Rolls & Single-Wall Windward Downwash
  for (const c of canyons) {
    if (c.widthCells < 1) continue;
    const hMaxWall = Math.max(c.hLeft, c.hRight);
    if (hMaxWall < 6.0) continue;

    // Sample roof-level cross-canyon driving flow U_roof above the canyon
    const zRefRoof = clamp(Math.max(c.hMean + 6.0, 18.0), 15.0, zMaxM - 2.0);
    const izRoof = clamp(Math.round(zRefRoof / dz), 0, nz - 1);
    let sumURoof = 0;
    let cntURoof = 0;
    for (let is = c.sStart; is <= c.sEnd; is++) {
      const k = izRoof * ns + is;
      if (!solid[k]) {
        sumURoof += uPar[k];
        cntURoof++;
      }
    }
    const uDriving = cntURoof > 0 ? sumURoof / cntURoof : inletUPar;
    const absDrive = Math.abs(uDriving);

    // Flanked street-canyon vortex roll (Oke skimming / wake-interference cavity circulation)
    if (c.flanked && absDrive > 0.28 && c.widthM <= 112.0) {
      const hCanyon = clamp(Math.min(c.hLeft, c.hRight) * 0.78 + hMaxWall * 0.22, 8.0, zMaxM - 4.0);
      const vortexGain = clamp((c.aspectRatio - 0.14) / 0.72, 0.12, 1.0);
      // Scale cavity recirculation smoothly with cross-canyon roof speed
      const uAmp = uDriving * 0.44 * vortexGain;
      const wAmp = uDriving * 0.34 * vortexGain * clamp(c.aspectRatio, 0.45, 1.25);

      for (let iz = 0; iz < nz; iz++) {
        const z = zLevels[iz];
        if (z > hCanyon * 1.12) break;
        const eta = clamp(z / hCanyon, 0, 1);
        const sinEta = Math.sin(Math.PI * eta);
        const cosEta = Math.cos(Math.PI * eta);
        const envTop = z <= hCanyon ? 1.0 : clamp(1.0 - (z - hCanyon) / (hCanyon * 0.12), 0, 1);

        for (let is = c.sStart; is <= c.sEnd; is++) {
          const k = iz * ns + is;
          if (solid[k]) continue;

          const xi = (is - c.sStart + 0.5) / c.widthCells; // 0 = left wall, 1 = right wall
          const sinXi = Math.sin(Math.PI * xi);
          const cosXi = Math.cos(Math.PI * xi);

          // Shelter lower canyon horizontal through-flow so skimming roof wind dominates over canyon bottom
          const shelterMul = 1.0 - 0.46 * vortexGain * (1.0 - eta) * sinXi;
          // Divergence-free cavity roll: forward at top (eta->1), reverse return at floor (eta->0)
          const uVort = -uAmp * cosEta * sinXi * envTop;
          // Downwash on windward wall, upward return on leeward wall
          const wVort = wAmp * cosXi * sinEta * envTop;

          uPar[k] = clamp(uPar[k] * shelterMul + uVort, -28, 28);
          wVel[k] = clamp(wVel[k] + wVort, -3.8, 4.2);
          vortexMask[k] = clamp(Math.sign(uDriving) * vortexGain * sinXi * sinEta * envTop, -1, 1);
        }
      }
    } else if (absDrive > 0.35) {
      // Single-wall windward downwash / leeward upward shear cavity beside tall plaza buildings
      const applyWallEffect = (wallSide, wallH) => {
        if (wallH < 12.0) return;
        const isWindwardWall = (wallSide === 'right' && uDriving > 0) || (wallSide === 'left' && uDriving < 0);
        const reachCells = Math.min(c.widthCells, Math.max(2, Math.round(wallH / (cellSizeM * 2.4))));
        const hEff = Math.min(wallH, zMaxM - 4.0);

        for (let iz = 0; iz < nz; iz++) {
          const z = zLevels[iz];
          if (z > hEff) break;
          const envZ = Math.sin((z / hEff) * Math.PI);
          for (let d = 0; d < reachCells; d++) {
            const is = wallSide === 'left' ? c.sStart + d : c.sEnd - d;
            if (is < c.sStart || is > c.sEnd) continue;
            const k = iz * ns + is;
            if (solid[k]) continue;
            const decay = Math.exp(-d / Math.max(1.2, reachCells * 0.5));
            const tallScale = clamp(wallH / 42.0, 0.3, 1.3);
            if (isWindwardWall) {
              // Air hits tall windward facade and plunges downward into plaza!
              wVel[k] = clamp(wVel[k] - absDrive * 0.24 * tallScale * envZ * decay, -3.8, 4.2);
              uPar[k] *= 1.0 - 0.28 * decay * envZ;
            } else {
              // Leeward recirculation behind upwind building
              wVel[k] = clamp(wVel[k] + absDrive * 0.14 * tallScale * envZ * decay, -3.8, 4.2);
              uPar[k] *= 1.0 - 0.36 * decay * (1.0 - z / hEff);
            }
          }
        }
      };
      applyWallEffect('left', c.hLeft);
      applyWallEffect('right', c.hRight);
    }
  }

  // Finalize speed magnitude & enforce strict zero velocity inside solid buildings
  for (let k = 0; k < total2D; k++) {
    if (solid[k]) {
      uPar[k] = 0;
      wVel[k] = 0;
      speed[k] = 0;
    } else {
      speed[k] = Math.hypot(uPar[k], wVel[k]);
    }
  }

  // 3. Reconstruct Continuous 2D Vertical Thermal Air-Temperature & Buoyancy Heat-Plume Field T(s, z)
  const airTempRaw = new Float32Array(total2D);
  for (let iz = 0; iz < nz; iz++) {
    const z = zLevels[iz];
    const rowOff = iz * ns;

    for (let is = 0; is < ns; is++) {
      const k = rowOff + is;
      const bh = buildingHeight[is];
      if (solid[k]) {
        airTempRaw[k] = amb;
        continue;
      }

      const dzSurf = Math.max(0, z - bh);
      // Upwind back-trace along horizontal shear so rising urban heat domes visibly tilt downwind!
      const localU = uPar[k];
      const wRef = Math.max(0.55, wGround[is] + 0.75);
      const backShift = clamp((localU * dzSurf) / (wRef * cellSizeM * 4.8), -5.0, 5.0);
      const sF = clamp(is - backShift, 0, ns - 1);
      const s0 = Math.floor(sF);
      const s1 = Math.min(s0 + 1, ns - 1);
      const f = sF - s0;

      // Only blend shifted source if it doesn't cross a tall facade taller than current altitude z
      const canShift = buildingHeight[s0] <= z + 1.5 && buildingHeight[s1] <= z + 1.5;
      const srcAir = canShift
        ? airTempGround[s0] * (1 - f) + airTempGround[s1] * f
        : airTempGround[is];
      const srcSurf = canShift
        ? surfaceTemp[s0] * (1 - f) + surfaceTemp[s1] * f
        : surfaceTemp[is];
      const srcW = canShift ? wGround[s0] * (1 - f) + wGround[s1] * f : wGround[is];
      const srcCanopy = canShift ? canopyType[Math.round(sF)] : canopyType[is];
      const srcRoof = canShift ? roofType[Math.round(sF)] : roofType[is];

      // Surface thermal boundary layer excess right above asphalt/roofs (decays quickly above 4m)
      const surfExcess = (srcSurf - amb) * (bh > 0 && srcRoof === ROOF.GREEN_ROOF ? 0.14 : 0.28);
      const nearSurfBoost = surfExcess * Math.exp(-dzSurf / 4.2);

      // Convective heat plume depth: warm buoyant plumes rise deep (28-40m); cool shaded pools stay concentrated in canyon (14-20m)
      const baseAnom = (srcAir - amb) + nearSurfBoost;
      const plumeDepthM = baseAnom >= 0
        ? 22.0 + clamp(Math.max(0, srcW) * 18.0, 0, 22.0)
        : 13.0 + (srcCanopy === CANOPY.OAK_TREE ? 5.0 : 0.0);

      // Extra canopy evapotranspiration cooling band inside oak crowns (z = 2..11.5m)
      let canopyCool = 0;
      if (bh <= 0 && canopyType[is] === CANOPY.OAK_TREE && z <= 12.5) {
        const crownEnv = Math.sin(clamp(z / 12.5, 0, 1) * Math.PI);
        canopyCool = -1.35 * crownEnv * clamp(amb / 16.0, 0.1, 1.0);
      }

      // Mild adiabatic atmospheric lapse rate aloft (-0.0098 °C/m)
      const lapseC = -0.0098 * z;
      const tEst = amb + baseAnom * Math.exp(-dzSurf / plumeDepthM) + canopyCool + lapseC;
      airTempRaw[k] = Number.isFinite(tEst) ? tEst : amb;
    }
  }

  // Two gentle 2D diffusion passes across non-solid air cells for smooth, natural plume isotherms
  let tSrc = airTempRaw;
  let tDst = airTemp;
  for (let pass = 0; pass < 2; pass++) {
    for (let iz = 0; iz < nz; iz++) {
      const rowOff = iz * ns;
      for (let is = 0; is < ns; is++) {
        const k = rowOff + is;
        if (solid[k]) {
          tDst[k] = amb;
          continue;
        }
        let sum = tSrc[k] * 4.0;
        let wTot = 4.0;
        if (is > 0 && !solid[k - 1]) { sum += tSrc[k - 1] * 1.2; wTot += 1.2; }
        if (is < ns - 1 && !solid[k + 1]) { sum += tSrc[k + 1] * 1.2; wTot += 1.2; }
        if (iz > 0 && !solid[k - ns]) { sum += tSrc[k - ns] * 0.7; wTot += 0.7; }
        if (iz < nz - 1 && !solid[k + ns]) { sum += tSrc[k + ns] * 0.7; wTot += 0.7; }
        tDst[k] = sum / wTot;
      }
    }
    if (pass === 0) {
      tSrc = airTemp;
      tDst = airTempRaw;
    }
  }
  // Copy back from airTempRaw (after 2nd pass) into airTemp
  for (let k = 0; k < total2D; k++) {
    airTemp[k] = airTempRaw[k];
    tempAnomaly[k] = solid[k] ? 0 : airTemp[k] - amb;
  }

  // 4. 3D Ray-Marched Solar Shadow Wedge in the Vertical Slice
  const sp = solver.solarPos;
  const sunS = axis === 'x' ? sp.sunX : sp.sunY;
  const sunZ = sp.sunZ;
  const isDay = Boolean(sp.isDay && sp.elevationDeg > 0.5);
  const horizLen = Math.hypot(sp.sunX, sp.sunY);
  const stepX = horizLen > 1e-5 ? sp.sunX / horizLen : 0;
  const stepY = horizLen > 1e-5 ? sp.sunY / horizLen : 0;
  const tanEl = isDay ? Math.tan(Math.max(sp.elevationRad, 0.03)) : 0;
  const maxRaySteps = isDay ? Math.min(48, Math.ceil((globalMaxBldH + 4) / (cellSizeM * tanEl)) + 2) : 0;

  for (let iz = 0; iz < nz; iz++) {
    const z = zLevels[iz];
    const rowOff = iz * ns;
    for (let is = 0; is < ns; is++) {
      const k = rowOff + is;
      if (solid[k]) {
        shade[k] = 1.0;
        continue;
      }
      if (!isDay) {
        shade[k] = 1.0;
        continue;
      }

      let sh = 0.0;
      // Overhead tree canopy / shade sail shading beneath canopy height
      const cType = canopyType[is];
      if (buildingHeight[is] <= 0 && cType !== CANOPY.NONE) {
        const cProps = CANOPY_PROPS[cType];
        if (z < cProps.heightM) {
          sh = Math.max(sh, cProps.shadeFraction * 0.92);
        }
      }

      if (sh < 0.98 && horizLen > 1e-4 && z < globalMaxBldH) {
        const gx0 = axis === 'x' ? is : index;
        const gy0 = axis === 'x' ? index : is;
        for (let step = 0.8; step <= maxRaySteps; step += 0.85) {
          const rx = Math.round(gx0 + stepX * step);
          const ry = Math.round(gy0 + stepY * step);
          if (rx < 0 || rx >= nx || ry < 0 || ry >= ny) break;
          const rayZ = z + step * cellSizeM * tanEl;
          if (rayZ > globalMaxBldH + 1.0) break;
          const rIdx = ry * nx + rx;
          const bH = solver.buildingHeight[rIdx];
          if (bH > rayZ) {
            sh = Math.max(sh, clamp((bH - rayZ) / 1.5, 0.45, 1.0));
            if (sh >= 0.98) break;
          }
        }
      }
      shade[k] = clamp(sh, 0, 1);
    }
  }

  // Projected 2D sun ray direction in slice coordinates (pointing DOWN from sky toward ground)
  const sliceRayNorm = Math.hypot(sunS, Math.max(sunZ, 0.05)) || 1;
  const solar = {
    isDay,
    elevationDeg: sp.elevationDeg,
    azimuthDeg: sp.azimuthDeg,
    sunS,
    sunZ,
    sliceAngleDeg: isDay ? (Math.atan2(Math.max(sunZ, 0.01), Math.abs(sunS)) * 180) / Math.PI : 0,
    rayDirS: -sunS / sliceRayNorm,  // direction photons travel horizontally along +s
    rayDirZ: -Math.max(sunZ, 0.05) / sliceRayNorm, // direction photons travel vertically (-z downward)
  };

  // 5. Compute Summary KPIs across the Vertical Slice
  let sumStreetSpd = 0;
  let cntStreet = 0;
  let sumRoofSpd = 0;
  let cntRoof = 0;
  let maxSpeed = 0;
  let maxUpdraft = -Infinity;
  let minDowndraft = Infinity;
  let minAirTemp = Infinity;
  let maxAirTemp = -Infinity;
  let minUtci = Infinity;
  let maxUtci = -Infinity;
  let shadedFloorCnt = 0;
  let openFloorCnt = 0;

  const izStreet = clamp(Math.round(1.5 / dz), 0, nz - 1);
  const izRoofRef = clamp(Math.round(Math.min(45.0, zMaxM - 4) / dz), 0, nz - 1);

  for (let is = 0; is < ns; is++) {
    if (buildingHeight[is] <= 0) {
      openFloorCnt++;
      if (shadowGround[is] > 0.45) shadedFloorCnt++;
      const uVal = utciGround[is];
      if (uVal < minUtci) minUtci = uVal;
      if (uVal > maxUtci) maxUtci = uVal;

      const kSt = izStreet * ns + is;
      if (!solid[kSt]) {
        sumStreetSpd += Math.abs(uPar[kSt]);
        cntStreet++;
      }
    }
    const kRf = izRoofRef * ns + is;
    if (!solid[kRf]) {
      sumRoofSpd += Math.abs(uPar[kRf]);
      cntRoof++;
    }
  }

  for (let k = 0; k < total2D; k++) {
    if (solid[k]) continue;
    const sp2 = speed[k];
    const w2 = wVel[k];
    const t2 = airTemp[k];
    if (sp2 > maxSpeed) maxSpeed = sp2;
    if (w2 > maxUpdraft) maxUpdraft = w2;
    if (w2 < minDowndraft) minDowndraft = w2;
    if (t2 < minAirTemp) minAirTemp = t2;
    if (t2 > maxAirTemp) maxAirTemp = t2;
  }

  const slice = {
    axis,
    index,
    maxIndex,
    positionM: (index + 0.5) * cellSizeM,
    ns,
    nz,
    dz,
    cellSizeM,
    lengthM: ns * cellSizeM,
    zMaxM,
    zLevels,
    buildingHeight,
    roofType,
    groundType,
    canopyType,
    surfaceTemp,
    airTempGround,
    utciGround,
    mrtGround,
    shadowGround,
    svfGround,
    wGround,
    solid,
    uPar,
    wVel,
    speed,
    airTemp,
    tempAnomaly,
    shade,
    vortexMask,
    canyons,
    solar,
    ambientTempC: amb,
    inletUPar,
    streamlines: [],
    summary: {
      maxBuildingHeightM,
      canyonCount: canyons.filter((c) => c.flanked).length,
      meanStreetSpeed: cntStreet > 0 ? sumStreetSpd / cntStreet : 0,
      meanRoofSpeed: cntRoof > 0 ? sumRoofSpd / cntRoof : 0,
      maxSpeed,
      maxUpdraft: Number.isFinite(maxUpdraft) ? maxUpdraft : 0,
      minDowndraft: Number.isFinite(minDowndraft) ? minDowndraft : 0,
      minAirTemp: Number.isFinite(minAirTemp) ? minAirTemp : amb,
      maxAirTemp: Number.isFinite(maxAirTemp) ? maxAirTemp : amb,
      minUtci: Number.isFinite(minUtci) ? minUtci : amb,
      maxUtci: Number.isFinite(maxUtci) ? maxUtci : amb,
      shadedFloorPct: openFloorCnt > 0 ? (shadedFloorCnt / openFloorCnt) * 100 : 0,
    },
  };

  slice.streamlines = computeSliceStreamlines(slice);
  return slice;
}
