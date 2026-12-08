/**
 * Multi-Layer 2.5D Stratified Vertical Wind Profile & Boussinesq Buoyancy Thermal Plumes.
 *
 * Implements:
 *  - Logarithmic Atmospheric Boundary Layer (ABL): U(z) = (u_* / kappa) * ln((z - d) / z_0)
 *    across 3 coupled vertical layers:
 *      Layer 0: Pedestrian / Street (z = 1.5 m)  — D2Q9 Smagorinsky-LES LBM
 *      Layer 1: Mid-Canyon         (z = 15.0 m)  — Coupled shear & tall-building deflection
 *      Layer 2: Rooftop Canopy     (z = 35.0 m+) — Upper boundary-layer shear & supertall deflection
 *  - Vertical momentum exchange & windward tall-building downdraft entrainment
 *  - Coupled Boussinesq vertical buoyancy velocity w(x, y) driven by excess surface/air heating
 *    (strong rising updrafts over dark asphalt & bitumen roofs; cool sinking downdrafts over
 *    oak canopies & evaporative water plazas).
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, GROUND, ROOF } from './constants.js';
import { clamp } from './solar.js';

export const VON_KARMAN = 0.40;
export const GRAVITY_MS2 = 9.81;

export const ALTITUDE_LAYERS = {
  street: {
    id: 'street',
    label: '1.5m Street',
    short: '1.5m',
    zM: 1.5,
    obstacleCutoffM: 0.0,
    ribbonZMin: 3.5,
    ribbonZMax: 9.5,
  },
  mid: {
    id: 'mid',
    label: '15m Mid',
    short: '15m',
    zM: 15.0,
    obstacleCutoffM: 15.0,
    ribbonZMin: 14.0,
    ribbonZMax: 19.0,
  },
  roof: {
    id: 'roof',
    label: '35m Roof',
    short: '35m',
    zM: 35.0,
    obstacleCutoffM: 35.0,
    ribbonZMin: 35.0,
    ribbonZMax: 44.0,
  },
};

/**
 * Derive effective street-canyon aerodynamic roughness length z_0 (m) and
 * zero-plane micro-displacement height d (m) from district morphology.
 * Bounds guarantee (z - d) / z_0 > 2.5 even at pedestrian height z = 1.5 m.
 */
export function computeUrbanRoughness(buildingHeight, canopyType, n) {
  let bldCells = 0;
  let canopyCells = 0;
  let sumH = 0;

  for (let i = 0; i < n; i++) {
    const h = buildingHeight[i];
    if (h > 0) {
      bldCells++;
      sumH += h;
    } else if (canopyType[i] !== CANOPY.NONE) {
      canopyCells++;
    }
  }

  const denom = Math.max(n, 1);
  const planFrac = bldCells / denom;
  const canopyFrac = canopyCells / denom;
  const meanBldH = bldCells > 0 ? sumH / bldCells : 0;

  // Higher density and taller districts increase aerodynamic roughness & displacement
  const densityIndex = clamp(planFrac * 1.45 + canopyFrac * 0.45 + (meanBldH / 120) * 0.35, 0, 1);
  const z0 = 0.11 + densityIndex * 0.12; // 0.11 m .. 0.23 m
  const d = 0.22 + densityIndex * 0.26;  // 0.22 m .. 0.48 m (1.5 - d >= 1.02 m > 4*z0)

  return { z0, d, planFrac, canopyFrac, meanBldH };
}

/**
 * Friction velocity u_* (m/s) from reference speed uRefMs at height zRefM
 * using the logarithmic atmospheric boundary layer law.
 */
export function computeFrictionVelocity(uRefMs, zRefM = 10.0, z0 = 0.16, d = 0.32) {
  const effZ = Math.max(zRefM - d, z0 * 1.5);
  const lnTerm = Math.log(effZ / z0);
  return (VON_KARMAN * Math.max(uRefMs, 0.05)) / Math.max(lnTerm, 0.25);
}

/**
 * Logarithmic atmospheric boundary layer wind speed U(z) = (u_* / kappa) * ln((z - d) / z_0).
 */
export function computeLogWindSpeed(zM, uStar, z0 = 0.16, d = 0.32) {
  const effZ = Math.max(zM - d, z0 * 1.05);
  return (uStar / VON_KARMAN) * Math.log(effZ / z0);
}

/**
 * Compute full 3-layer reference logarithmic wind profile for a given inlet wind speed.
 * Calibrated so the 10m meteorological gradient speed corresponds to ~1.42x the street-canyon
 * inlet parameter, ensuring U(1.5m) aligns with street-level LBM flow while U(35m) > U(15m) > U(1.5m).
 */
export function computeStratifiedWindProfile(windSpeedMs, roughness = { z0: 0.16, d: 0.32 }) {
  const z0 = roughness.z0;
  const d = roughness.d;
  const uRef10 = Math.max(windSpeedMs, 0.25) * 1.42;
  const uStar = computeFrictionVelocity(uRef10, 10.0, z0, d);

  const u1_5 = computeLogWindSpeed(ALTITUDE_LAYERS.street.zM, uStar, z0, d);
  const u15 = computeLogWindSpeed(ALTITUDE_LAYERS.mid.zM, uStar, z0, d);
  const u35 = computeLogWindSpeed(ALTITUDE_LAYERS.roof.zM, uStar, z0, d);

  return {
    uStar,
    z0,
    d,
    uRef10,
    u1_5,
    u15,
    u35,
  };
}

/**
 * Initialize multi-layer stratified horizontal wind & vertical buoyancy fields to clean equilibrium.
 */
export function initStratifiedFields(solver) {
  const n = solver.n;
  const bh = solver.buildingHeight;
  const { dirX, dirY } = solver.getInletWind();

  const roughness = computeUrbanRoughness(bh, solver.canopyType, n);
  const profile = computeStratifiedWindProfile(solver.windSpeedMs, roughness);
  solver.windProfile = profile;

  for (let i = 0; i < n; i++) {
    const h = bh[i];

    // Layer 1: 15m Mid-Canyon (solid where buildingHeight > 15m)
    if (h > ALTITUDE_LAYERS.mid.obstacleCutoffM) {
      solver.uMid[i] = 0;
      solver.vMid[i] = 0;
      solver.speedMid[i] = 0;
    } else {
      const roofDrag = h > 0 ? 0.88 : 0.96;
      const um = dirX * profile.u15 * roofDrag;
      const vm = dirY * profile.u15 * roofDrag;
      solver.uMid[i] = um;
      solver.vMid[i] = vm;
      solver.speedMid[i] = Math.hypot(um, vm);
    }

    // Layer 2: 35m+ Rooftop Canopy (solid only where supertall buildingHeight > 35m)
    if (h > ALTITUDE_LAYERS.roof.obstacleCutoffM) {
      solver.uRoof[i] = 0;
      solver.vRoof[i] = 0;
      solver.speedRoof[i] = 0;
    } else {
      const roofDrag = h > 18 ? 0.93 : 1.0;
      const ur = dirX * profile.u35 * roofDrag;
      const vr = dirY * profile.u35 * roofDrag;
      solver.uRoof[i] = ur;
      solver.vRoof[i] = vr;
      solver.speedRoof[i] = Math.hypot(ur, vr);
    }

    solver.wVel[i] = 0;
    solver.wVelNext[i] = 0;
    solver.buoyancy[i] = 0;
    solver.downdraft[i] = 0;
  }
}

/**
 * Advance the coupled 2.5D vertical wind stratification (15m Mid & 35m Roof),
 * tall-building vertical momentum exchange / downdraft entrainment,
 * and Boussinesq buoyancy thermal plume velocity w(x, y).
 */
export function stepStratifiedWindAndPlumes(solver, relaxRate = 0.24) {
  const nx = solver.nx;
  const ny = solver.ny;
  const n = solver.n;
  const bh = solver.buildingHeight;
  const ground = solver.groundType;
  const canopy = solver.canopyType;
  const roof = solver.roofType;

  const { dirX, dirY } = solver.getInletWind();
  const roughness = computeUrbanRoughness(bh, canopy, n);
  const profile = computeStratifiedWindProfile(solver.windSpeedMs, roughness);
  solver.windProfile = profile;

  const uFreeMid = dirX * profile.u15;
  const vFreeMid = dirY * profile.u15;
  const uFreeRoof = dirX * profile.u35;
  const vFreeRoof = dirY * profile.u35;

  // Shear ratio mapping street LBM flow deflections onto mid-canyon layer
  const shearRatioMid = clamp(profile.u15 / Math.max(profile.u1_5, 0.25), 1.35, 2.8);

  const uMid = solver.uMid;
  const vMid = solver.vMid;
  const speedMid = solver.speedMid;
  const uRoof = solver.uRoof;
  const vRoof = solver.vRoof;
  const speedRoof = solver.speedRoof;

  const uMidNext = solver._uMidNext;
  const vMidNext = solver._vMidNext;
  const uRoofNext = solver._uRoofNext;
  const vRoofNext = solver._vRoofNext;

  const stepDx = Math.abs(dirX) >= 0.35 ? Math.sign(dirX) : 0;
  const stepDy = Math.abs(dirY) >= 0.35 ? Math.sign(dirY) : 0;

  // 1. Update Layer 2 (35m+ Rooftop Canopy) & Layer 1 (15m Mid-Canyon)
  //    with obstacle deflection, wake shelter, and vertical momentum exchange
  const alphaLayer = clamp(relaxRate * 0.95, 0.12, 0.42);
  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      const h = bh[idx];

      // --- Layer 2: 35m+ Rooftop Canopy ---
      if (h > ALTITUDE_LAYERS.roof.obstacleCutoffM) {
        uRoofNext[idx] = 0;
        vRoofNext[idx] = 0;
      } else {
        // Check immediate upwind/downwind/lateral supertall neighbors (> 35m) for flow deflection & wake
        let supertallUpwind = false;
        let supertallDownwind = false;
        let flankBoost = 1.0;

        if (x > 0 && x < nx - 1 && y > 0 && y < ny - 1) {
          const uxCell = clamp(x - stepDx, 0, nx - 1);
          const uyCell = clamp(y - stepDy, 0, ny - 1);
          const dxCell = clamp(x + stepDx, 0, nx - 1);
          const dyCell = clamp(y + stepDy, 0, ny - 1);

          if (bh[uyCell * nx + uxCell] > 35.0) supertallUpwind = true;
          if (bh[dyCell * nx + dxCell] > 35.0) supertallDownwind = true;

          // Check 2-3 cells upwind for supertall wake extension
          const ux2 = clamp(x - stepDx * 2, 0, nx - 1);
          const uy2 = clamp(y - stepDy * 2, 0, ny - 1);
          if (bh[uy2 * nx + ux2] > 42.0) supertallUpwind = true;

          // Lateral acceleration past supertall corners
          const sideL = bh[y * nx + Math.max(0, x - 1)] > 35.0 || bh[Math.max(0, y - 1) * nx + x] > 35.0;
          const sideR = bh[y * nx + Math.min(nx - 1, x + 1)] > 35.0 || bh[Math.min(ny - 1, y + 1) * nx + x] > 35.0;
          if (sideL || sideR) flankBoost = 1.14;
        }

        // Local building rooftop boundary-layer drag (tall roofs near 35m slow flow mildly)
        const roofClearanceDrag = h > 22 ? 0.92 : h > 0 ? 0.97 : 1.0;
        const wakeScale = supertallUpwind ? 0.62 : supertallDownwind ? 0.72 : flankBoost;

        let targetUr = uFreeRoof * roofClearanceDrag * wakeScale;
        let targetVr = vFreeRoof * roofClearanceDrag * wakeScale;

        // Tangential deflection when directly facing a supertall tower wall
        if (supertallDownwind) {
          const perpX = -dirY;
          const perpY = dirX;
          const sideSign = ((x + y) & 1) === 0 ? 1 : -1;
          // Prefer whichever lateral side is open at 35m
          const lx = clamp(x + Math.round(perpX), 0, nx - 1);
          const ly = clamp(y + Math.round(perpY), 0, ny - 1);
          const rx = clamp(x - Math.round(perpX), 0, nx - 1);
          const ry = clamp(y - Math.round(perpY), 0, ny - 1);
          const leftOpen = bh[ly * nx + lx] <= 35.0;
          const rightOpen = bh[ry * nx + rx] <= 35.0;
          const steer = leftOpen && !rightOpen ? 1 : !leftOpen && rightOpen ? -1 : sideSign * 0.4;
          targetUr += perpX * profile.u35 * 0.35 * steer;
          targetVr += perpY * profile.u35 * 0.35 * steer;
        }

        // Smooth horizontal diffusion across open 35m neighbors
        let sumUr = 0;
        let sumVr = 0;
        let cntR = 0;
        if (x > 0 && bh[idx - 1] <= 35.0) { sumUr += uRoof[idx - 1]; sumVr += vRoof[idx - 1]; cntR++; }
        if (x < nx - 1 && bh[idx + 1] <= 35.0) { sumUr += uRoof[idx + 1]; sumVr += vRoof[idx + 1]; cntR++; }
        if (y > 0 && bh[idx - nx] <= 35.0) { sumUr += uRoof[idx - nx]; sumVr += vRoof[idx - nx]; cntR++; }
        if (y < ny - 1 && bh[idx + nx] <= 35.0) { sumUr += uRoof[idx + nx]; sumVr += vRoof[idx + nx]; cntR++; }

        const lapUr = cntR > 0 ? sumUr / cntR - uRoof[idx] : 0;
        const lapVr = cntR > 0 ? sumVr / cntR - vRoof[idx] : 0;

        uRoofNext[idx] = clamp(uRoof[idx] + alphaLayer * (targetUr - uRoof[idx]) + 0.16 * lapUr, -30, 30);
        vRoofNext[idx] = clamp(vRoof[idx] + alphaLayer * (targetVr - vRoof[idx]) + 0.16 * lapVr, -30, 30);
      }

      // --- Layer 1: 15m Mid-Canyon ---
      if (h > ALTITUDE_LAYERS.mid.obstacleCutoffM) {
        uMidNext[idx] = 0;
        vMidNext[idx] = 0;
      } else {
        // Couple vertical momentum from 35m rooftop layer above & 1.5m LBM canyon flow below
        const svf = solver.svf[idx];
        const tallUpwind =
          x > 0 && x < nx - 1 && y > 0 && y < ny - 1 &&
          bh[clamp(y - stepDy, 0, ny - 1) * nx + clamp(x - stepDx, 0, nx - 1)] > 15.0;
        const tallDownwind =
          x > 0 && x < nx - 1 && y > 0 && y < ny - 1 &&
          bh[clamp(y + stepDy, 0, ny - 1) * nx + clamp(x + stepDx, 0, nx - 1)] > 15.0;

        // Vertical exchange weight: wide open avenues (high SVF) entrain more rooftop momentum
        const upperWeight = h > 0 ? 0.72 : clamp(0.48 + 0.32 * svf, 0.45, 0.80);
        const streetWeight = h > 0 ? 0.0 : (1.0 - upperWeight);

        // Downward-scaled rooftop contribution + upward-scaled street canyon LBM contribution
        const roofScaleToMid = profile.u15 / Math.max(profile.u35, 0.25);
        const uFromAbove = (bh[idx] <= 35.0 ? uRoof[idx] : uFreeRoof) * roofScaleToMid;
        const vFromAbove = (bh[idx] <= 35.0 ? vRoof[idx] : vFreeRoof) * roofScaleToMid;

        // Street flow scaled up by logarithmic shear ratio
        const uFromBelow = solver.uPhys[idx] * shearRatioMid;
        const vFromBelow = solver.vPhys[idx] * shearRatioMid;

        let targetUm = upperWeight * (0.55 * uFreeMid + 0.45 * uFromAbove) + streetWeight * uFromBelow;
        let targetVm = upperWeight * (0.55 * vFreeMid + 0.45 * vFromAbove) + streetWeight * vFromBelow;

        // Low-roof boundary drag or tall-building wake attenuation at 15m
        if (h > 0) {
          targetUm *= 0.90;
          targetVm *= 0.90;
        } else if (tallUpwind) {
          targetUm *= 0.74;
          targetVm *= 0.74;
        } else if (tallDownwind) {
          targetUm *= 0.78;
          targetVm *= 0.78;
        }

        // Smooth horizontal diffusion across open 15m cells
        let sumUm = 0;
        let sumVm = 0;
        let cntM = 0;
        if (x > 0 && bh[idx - 1] <= 15.0) { sumUm += uMid[idx - 1]; sumVm += vMid[idx - 1]; cntM++; }
        if (x < nx - 1 && bh[idx + 1] <= 15.0) { sumUm += uMid[idx + 1]; sumVm += vMid[idx + 1]; cntM++; }
        if (y > 0 && bh[idx - nx] <= 15.0) { sumUm += uMid[idx - nx]; sumVm += vMid[idx - nx]; cntM++; }
        if (y < ny - 1 && bh[idx + nx] <= 15.0) { sumUm += uMid[idx + nx]; sumVm += vMid[idx + nx]; cntM++; }

        const lapUm = cntM > 0 ? sumUm / cntM - uMid[idx] : 0;
        const lapVm = cntM > 0 ? sumVm / cntM - vMid[idx] : 0;

        uMidNext[idx] = clamp(uMid[idx] + alphaLayer * (targetUm - uMid[idx]) + 0.14 * lapUm, -24, 24);
        vMidNext[idx] = clamp(vMid[idx] + alphaLayer * (targetVm - vMid[idx]) + 0.14 * lapVm, -24, 24);
      }
    }
  }

  // Commit updated mid-canyon & rooftop wind fields
  for (let i = 0; i < n; i++) {
    uMid[i] = uMidNext[i];
    vMid[i] = vMidNext[i];
    speedMid[i] = Math.hypot(uMid[i], vMid[i]);

    uRoof[i] = uRoofNext[i];
    vRoof[i] = vRoofNext[i];
    speedRoof[i] = Math.hypot(uRoof[i], vRoof[i]);
  }

  // 2. Boussinesq Buoyancy Thermal Plumes & Mechanical Tall-Building Downdraft Entrainment
  const amb = solver.ambientTempC;
  const beta = 1.0 / Math.max(amb + 273.15, 220.0); // ideal gas thermal expansion coefficient (1/K)
  const hMixEff = 8.0; // effective convective plume acceleration depth (m)
  const wPrev = solver.wVel;
  const wNext = solver.wVelNext;
  const buoyancyArr = solver.buoyancy;
  const downdraftArr = solver.downdraft;

  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      const h = bh[idx];
      const dTsurf = solver.surfaceTemp[idx] - amb;
      const dTair = solver.airTemp[idx] - amb;

      // Excess buoyancy-driving temperature delta (K)
      let deltaT;
      if (h > 0) {
        // Rooftop plumes: dark bitumen roofs drive strong rising plumes; green roofs stay cool
        const rType = roof[idx];
        const roofBias = rType === ROOF.GREEN_ROOF ? -1.45 : 0.0;
        deltaT = 0.52 * dTsurf + 0.48 * dTair + roofBias;
      } else {
        const gType = ground[idx];
        const cType = canopy[idx];
        let coolBias = 0;
        if (gType === GROUND.WATER_PLAZA) coolBias -= 2.3;
        else if (gType === GROUND.GRASS_PARK) coolBias -= 0.45;
        if (cType === CANOPY.OAK_TREE) coolBias -= 1.65;
        else if (cType === CANOPY.SHADE_SAIL) coolBias -= 0.40;
        deltaT = 0.48 * dTsurf + 0.52 * dTair + coolBias;
      }

      // Boussinesq buoyancy acceleration B = g * beta * deltaT (m/s^2)
      const B = GRAVITY_MS2 * beta * deltaT;
      buoyancyArr[idx] = B;

      // Convective vertical velocity scale w_* = sign(B) * sqrt(|B| * H_mix),
      // gently sheared/tilted by strong horizontal crosswind
      const localWind = h > 0 ? Math.max(speedRoof[idx], profile.u35 * 0.5) : solver.speed[idx];
      const shearAtten = 1.0 / (1.0 + 0.055 * localWind);
      const wBuoy = Math.sign(B) * Math.sqrt(Math.abs(B) * hMixEff) * 0.86 * shearAtten;

      // Mechanical vertical velocity from tall-building windward downwash & leeward upwash
      let wMech = 0;
      if (h <= 0 && x > 0 && x < nx - 1 && y > 0 && y < ny - 1) {
        // Check downwind cell (windward facade of a tall building -> plunges rooftop momentum downward!)
        const dx1 = clamp(x + stepDx, 0, nx - 1);
        const dy1 = clamp(y + stepDy, 0, ny - 1);
        const dx2 = clamp(x + stepDx * 2, 0, nx - 1);
        const dy2 = clamp(y + stepDy * 2, 0, ny - 1);
        const hDown = Math.max(bh[dy1 * nx + dx1], bh[dy2 * nx + dx2] * 0.72);

        if (hDown >= 16.0) {
          const tallFactor = clamp((hDown - 12.0) / 48.0, 0, 1.35);
          const upperSpd = Math.max(speedRoof[idx], speedMid[idx], profile.u15 * 0.6);
          wMech -= 0.095 * tallFactor * upperSpd;
        }

        // Check upwind cell (leeward cavity behind tall building -> mild upward return circulation)
        const ux1 = clamp(x - stepDx, 0, nx - 1);
        const uy1 = clamp(y - stepDy, 0, ny - 1);
        const hUp = bh[uy1 * nx + ux1];
        if (hUp >= 18.0) {
          const leeFactor = clamp((hUp - 14.0) / 55.0, 0, 1.0);
          const upperSpd = Math.max(speedRoof[idx], profile.u15 * 0.5);
          wMech += 0.038 * leeFactor * upperSpd;
        }
      }
      downdraftArr[idx] = wMech;

      // Horizontal Laplacian smoothing of wVel for coherent volumetric plume columns
      let sumW = 0;
      let cntW = 0;
      if (x > 0) { sumW += wPrev[idx - 1]; cntW++; }
      if (x < nx - 1) { sumW += wPrev[idx + 1]; cntW++; }
      if (y > 0) { sumW += wPrev[idx - nx]; cntW++; }
      if (y < ny - 1) { sumW += wPrev[idx + nx]; cntW++; }
      const lapW = cntW > 0 ? sumW / cntW - wPrev[idx] : 0;

      const wTarget = clamp(wBuoy + wMech, -3.0, 3.5);
      const wVal = wPrev[idx] + clamp(relaxRate, 0.14, 0.45) * (wTarget - wPrev[idx]) + 0.10 * lapW;
      wNext[idx] = Number.isFinite(wVal) ? clamp(wVal, -3.0, 3.5) : 0;
    }
  }

  // Swap vertical velocity buffer
  solver.wVel = wNext;
  solver.wVelNext = wPrev;
}
