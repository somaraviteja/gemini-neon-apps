/**
 * AeroThermal Twin — Tiltable 2.5D Isometric & Plan-View Architectural Renderer
 * Pure Canvas2D (zero external CDN / zero WebGL driver fragilities).
 *
 * Features:
 *  - Continuous orthographic camera (smooth yaw 0..360°, tilt Isometric <-> Plan View, zoom, pan)
 *  - High-resolution bilinear thermal/wind/vorticity ground plane with animated water caustics & cast shadows
 *  - Yaw-aware exact O(N) back-to-front extruded 3D buildings with shared-wall culling,
 *    solar directional facade shading, architectural mullions, dusk/night lit windows, & living green roofs
 *  - Volumetric wind-swaying oak tree canopies, tensile plaza shade sails, & drifting evaporative mist puffs
 *  - 420+ silky glowing advected wind streamline ribbons (RK2 integration) highlighting Venturi jets & wake eddies
 *  - Seamless Split-Screen "Baseline vs. Sculpted City" wipe compositor
 */

import { CANOPY, CELL_SIZE_M, GROUND, GROUND_PROPS, ROOF } from './constants.js';
import { clamp } from './solar.js';
import { ALTITUDE_LAYERS } from './plumes.js';

// Full-range Thermal UTCI colormap stops (°C -> [r, g, b])
// Spans Arctic cold-stress (<-10°C glacial indigo/ice-blue) through emerald comfort (9..26°C)
// up to extreme Heat Dome stress (>46°C crimson/white-hot).
const UTCI_STOPS = [
  [-28, [72, 46, 176]],   // Deep glacial violet-indigo (Extreme Cold Stress)
  [-18, [56, 82, 224]],   // Crisp glacial indigo (Strong Cold / Venturi wind-chill)
  [-10, [48, 138, 245]],  // Arctic cobalt ice-blue (<-10°C cold-stress zone)
  [-2,  [88, 202, 252]],  // Frosted ice-cyan (Sub-zero freezing)
  [8,   [30, 162, 194]],  // Cool brisk teal (Slight Cold boundary)
  [18,  [16, 174, 152]],  // Pleasant turquoise-emerald (No Thermal Stress)
  [26,  [20, 190, 118]],  // Comfortable emerald (Upper neutral boundary)
  [32,  [168, 214, 48]],  // Warm lime-yellow (Strong Heat threshold)
  [38,  [245, 162, 24]],  // Amber-orange (Very Strong Heat)
  [43,  [248, 86, 36]],   // Scorching vermilion
  [47,  [228, 26, 62]],   // Deep crimson (Extreme Heat Stress >46°C)
  [54,  [255, 152, 182]], // Incandescent rose-crimson (50°C+ Heat Dome)
  [60,  [255, 242, 246]], // White-hot extreme heat core
];

// Full-range Surface IR Temp colormap stops (°C -> [r, g, b])
const SURF_STOPS = [
  [-16, [66, 56, 188]],   // Glacial indigo frozen pavement
  [-6,  [52, 134, 240]],  // Ice-blue sub-zero surface
  [4,   [78, 198, 244]],  // Cold frosty cyan
  [16,  [24, 160, 174]],  // Cool teal
  [26,  [32, 188, 128]],  // Mild emerald
  [36,  [192, 214, 48]],  // Warm sun-lit concrete
  [46,  [246, 154, 28]],  // Hot pavement
  [56,  [236, 48, 56]],   // Scorching asphalt
  [66,  [255, 144, 176]], // Extreme heat-dome asphalt
  [76,  [255, 242, 246]], // White-hot thermal peak
];

// Wind Speed colormap stops (m/s -> [r, g, b])
const WIND_STOPS = [
  [0.0, [20, 32, 68]],
  [2.0, [28, 92, 166]],
  [4.5, [22, 174, 212]],
  [7.0, [52, 232, 198]],
  [10.0, [250, 224, 92]],
  [13.5, [255, 132, 76]],
];

// US EPA AQI Smog Haze colormap stops (0..360+ -> [r, g, b])
// Crisp emerald (Good) -> amber (Moderate/USG) -> crimson (Unhealthy) -> toxic-violet (Very Unhealthy/Hazardous)
const AQI_STOPS = [
  [0,   [14, 158, 114]],   // Clean Emerald (Good)
  [45,  [34, 204, 138]],   // Bright Emerald-Mint (Good upper)
  [75,  [222, 196, 42]],   // Warm Yellow-Gold (Moderate)
  [105, [245, 148, 24]],   // Amber-Orange (USG threshold)
  [145, [246, 84, 40]],    // Deep Smog Orange-Vermilion (USG upper)
  [185, [226, 28, 72]],    // Vivid Crimson (Unhealthy)
  [235, [168, 52, 232]],   // Toxic Violet (Very Unhealthy)
  [305, [202, 36, 218]],   // Radioactive Magenta-Violet (Hazardous)
  [380, [242, 128, 255]],  // Luminous Toxic Haze Core
];

// Relative Humidity Plume colormap stops (5%..100% -> [r, g, b])
// Crisp arid-ochre (desert dry) -> warm sage -> misty-teal (evaporative plume) -> deep-azure (humid/saturated)
const RH_STOPS = [
  [5,   [194, 118, 48]],   // Parched Arid Desert Ochre
  [18,  [216, 156, 72]],   // Warm Arid Ochre Sand (Phoenix 18% RH)
  [32,  [186, 184, 112]],  // Dry Ochre-Sage Transition
  [48,  [72, 188, 174]],   // Crisp Misty-Teal Plume
  [65,  [34, 182, 212]],   // Luminous Cool Vapor Cyan-Teal
  [80,  [32, 128, 228]],   // Humid Cobalt Azure
  [92,  [40, 82, 216]],    // Deep Saturated Azure-Blue
  [100, [68, 62, 228]],    // Saturated Tropical Dew Core
];

function sampleColormap(stops, val) {
  if (val <= stops[0][0]) return stops[0][1];
  const last = stops.length - 1;
  if (val >= stops[last][0]) return stops[last][1];
  for (let i = 0; i < last; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (val >= a[0] && val <= b[0]) {
      const t = (val - a[0]) / (b[0] - a[0]);
      return [
        a[1][0] + (b[1][0] - a[1][0]) * t,
        a[1][1] + (b[1][1] - a[1][1]) * t,
        a[1][2] + (b[1][2] - a[1][2]) * t,
      ];
    }
  }
  return stops[last][1];
}

export function sampleUtciRGB(val) {
  return sampleColormap(UTCI_STOPS, val);
}

export function sampleAqiRGB(val) {
  return sampleColormap(AQI_STOPS, val);
}

export function sampleRhRGB(val) {
  return sampleColormap(RH_STOPS, val);
}

/**
 * Build dynamic CSS linear-gradient & ticks for the Relative Humidity (RH%) plume legend.
 */
export function buildRhLegendSpec() {
  const lo = 5;
  const hi = 100;
  const gradSamples = 14;
  const cssStops = [];
  for (let i = 0; i <= gradSamples; i++) {
    const frac = i / gradSamples;
    const v = lo + (hi - lo) * frac;
    const rgb = sampleColormap(RH_STOPS, v);
    cssStops.push(`rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}) ${(frac * 100).toFixed(0)}%`);
  }
  return {
    lo,
    hi,
    ticks: ['10%', '30%', '55%', '78%', '100%'],
    gradient: `linear-gradient(90deg, ${cssStops.join(', ')})`,
  };
}

/**
 * Build dynamic CSS linear-gradient & EPA breakpoint ticks for the AQI / PM2.5 legend.
 */
export function buildAqiLegendSpec(maxAqi = 180) {
  const hi = maxAqi > 220 ? 320 : maxAqi > 155 ? 240 : 180;
  const lo = 0;
  const gradSamples = 12;
  const cssStops = [];
  for (let i = 0; i <= gradSamples; i++) {
    const frac = i / gradSamples;
    const v = lo + (hi - lo) * frac;
    const rgb = sampleColormap(AQI_STOPS, v);
    cssStops.push(`rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}) ${(frac * 100).toFixed(0)}%`);
  }
  const ticks = hi === 320
    ? ['0', '80', '160', '240', '320+']
    : hi === 240
    ? ['0', '60', '120', '180', '240+']
    : ['0', '45', '90', '135', '180+'];
  return {
    lo,
    hi,
    ticks,
    gradient: `linear-gradient(90deg, ${cssStops.join(', ')})`,
  };
}

/**
 * Build a dynamic, pixel-exact CSS linear-gradient & tick array for the UTCI or Surface legend
 * centered cleanly on the active scene's thermal regime (Winter Cold / Equinox / Summer / Heat Dome).
 */
export function buildThermalLegendSpec(layer, minVal, maxVal) {
  const isSurf = layer === 'surface';
  const stops = isSurf ? SURF_STOPS : UTCI_STOPS;
  const absMin = stops[0][0];
  const absMax = stops[stops.length - 1][0];

  let lo;
  let hi;
  if (isSurf) {
    if (maxVal < 12) {
      lo = -16; hi = 12;
    } else if (minVal < 6 && maxVal < 36) {
      lo = -8; hi = 36;
    } else if (maxVal > 60) {
      lo = 26; hi = 76;
    } else {
      lo = 16; hi = 64;
    }
  } else {
    if (maxVal < 6) {
      // Winter Wind-Chill regime (glacial indigo -> ice-blue -> cyan)
      lo = -28; hi = 8;
    } else if (minVal < 2 && maxVal < 28) {
      // Cool transition / shoulder season
      lo = -12; hi = 28;
    } else if (minVal >= 4 && maxVal < 35) {
      // Equinox mild regime
      lo = 4; hi = 36;
    } else if (maxVal >= 51) {
      // Extreme Heat Dome regime (crimson -> white-hot 60°C)
      lo = 24; hi = 60;
    } else {
      // Standard Summer UHI regime
      lo = 14; hi = 52;
    }
  }

  lo = clamp(lo, absMin, absMax - 12);
  hi = clamp(hi, lo + 12, absMax);

  const gradSamples = 12;
  const cssStops = [];
  for (let i = 0; i <= gradSamples; i++) {
    const frac = i / gradSamples;
    const v = lo + (hi - lo) * frac;
    const rgb = sampleColormap(stops, v);
    cssStops.push(`rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}) ${(frac * 100).toFixed(0)}%`);
  }

  const ticks = [];
  for (let i = 0; i < 5; i++) {
    ticks.push(lo + ((hi - lo) * i) / 4);
  }

  return {
    lo,
    hi,
    ticks,
    gradient: `linear-gradient(90deg, ${cssStops.join(', ')})`,
  };
}

function sampleVorticityColor(vort) {
  // Centered on dark slate; positive curl = electric cyan, negative curl = vivid magenta-coral
  const mag = clamp(Math.abs(vort) / 0.45, 0, 1);
  if (vort >= 0) {
    return [
      22 + mag * 34,
      30 + mag * 204,
      46 + mag * 208,
    ];
  }
  return [
    22 + mag * 228,
    30 + mag * 46,
    46 + mag * 144,
  ];
}

class StreamlineField {
  constructor(count = 420) {
    this.count = count;
    this.trailLen = 18;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        z: 3.5 + (i % 5) * 1.4,
        age: Math.floor(Math.random() * 90),
        maxAge: 65 + Math.floor(Math.random() * 65),
        trail: [],
        speed: 0,
        utci: 30,
      });
    }
    this.initialized = false;
    this.altitude = 'street';
  }

  reset(solver, altitude = 'street') {
    this.altitude = altitude;
    for (let i = 0; i < this.count; i++) {
      this._respawn(this.particles[i], solver, true, altitude);
      // Stagger initial ages so ribbons don't expire simultaneously
      this.particles[i].age = Math.floor((i * 17) % 42);
    }
    this.initialized = true;
    // Pre-advect 18 steps so Frame 1 immediately displays lush curved wind ribbons & wake eddies!
    for (let w = 0; w < 18; w++) {
      this.update(solver, 1.0, altitude);
    }
  }

  _respawn(p, solver, anywhere = false, altitude = 'street') {
    const { nx, ny, buildingHeight } = solver;
    const { dirX, dirY } = solver.getInletWind();
    const spec = ALTITUDE_LAYERS[altitude] || ALTITUDE_LAYERS.street;
    const cutoff = spec.obstacleCutoffM;

    // 35% spawn near upwind perimeter so steady stream enters district; 65% anywhere open at this altitude
    for (let tries = 0; tries < 24; tries++) {
      let x;
      let y;
      if (!anywhere && Math.random() < 0.35) {
        if (Math.abs(dirX) >= Math.abs(dirY)) {
          x = dirX >= 0 ? 0.6 + Math.random() * 3.5 : nx - 1.6 - Math.random() * 3.5;
          y = 1.0 + Math.random() * (ny - 2.0);
        } else {
          x = 1.0 + Math.random() * (nx - 2.0);
          y = dirY >= 0 ? 0.6 + Math.random() * 3.5 : ny - 1.6 - Math.random() * 3.5;
        }
      } else {
        x = 0.8 + Math.random() * (nx - 1.6);
        y = 0.8 + Math.random() * (ny - 1.6);
      }
      const idx = Math.floor(y) * nx + Math.floor(x);
      if (buildingHeight[idx] <= cutoff) {
        p.x = x;
        p.y = y;
        p.z = spec.ribbonZMin + Math.random() * (spec.ribbonZMax - spec.ribbonZMin);
        p.age = 0;
        p.maxAge = 72 + Math.floor(Math.random() * 78);
        p.trail.length = 0;
        p.trail.push([x, y, 0, 30]);
        return;
      }
    }
    p.x = 1.5;
    p.y = 1.5;
    p.z = spec.ribbonZMin + 1.0;
    p.age = 0;
    p.trail.length = 0;
  }

  update(solver, dtScale = 1.0, altitude = 'street') {
    if (!this.initialized || this.altitude !== altitude) {
      this.reset(solver, altitude);
      return;
    }
    const { nx, ny } = solver;
    // Slightly tighter step factor on high-speed rooftop shear slice so ribbons stay sleek & curved
    const altStepMul = altitude === 'roof' ? 0.052 : altitude === 'mid' ? 0.060 : 0.072;
    const stepFactor = altStepMul * dtScale;

    for (let i = 0; i < this.count; i++) {
      const p = this.particles[i];
      p.age++;
      if (p.age > p.maxAge) {
        this._respawn(p, solver, false, altitude);
        continue;
      }

      const s1 = solver.sampleVelocityAtAltitude(p.x, p.y, altitude);
      if (s1.solid || s1.speed < 0.08) {
        this._respawn(p, solver, false, altitude);
        continue;
      }

      // RK2 midpoint integration for smooth curved streamlines around tower corners & eddies
      const midX = p.x + s1.u * stepFactor * 0.5;
      const midY = p.y + s1.v * stepFactor * 0.5;
      const s2 = solver.sampleVelocityAtAltitude(midX, midY, altitude);
      const u = s2.solid ? s1.u : s2.u;
      const v = s2.solid ? s1.v : s2.v;

      const nxPos = p.x + u * stepFactor;
      const nyPos = p.y + v * stepFactor;

      if (nxPos < 0.4 || nxPos > nx - 1.4 || nyPos < 0.4 || nyPos > ny - 1.4) {
        this._respawn(p, solver, false, altitude);
        continue;
      }
      const checkSolid = solver.sampleVelocityAtAltitude(nxPos, nyPos, altitude);
      if (checkSolid.solid) {
        this._respawn(p, solver, false, altitude);
        continue;
      }

      p.x = nxPos;
      p.y = nyPos;
      p.speed = checkSolid.speed;
      p.utci = checkSolid.utci;
      p.trail.push([p.x, p.y, p.speed, p.utci]);
      if (p.trail.length > this.trailLen) {
        p.trail.shift();
      }
    }
  }
}

/**
 * 3D Volumetric Buoyancy Thermal Plume & Cool Downdraft Wisp Field.
 * Spawns luminous crimson/amber rising thermal filaments off sun-baked streets & bitumen roofs
 * that visibly bend downwind as they climb into the 15m/35m+ rooftop wind shear layers, plus
 * cool cyan/emerald sinking downdraft wisps over oak tree groves & evaporative mist plazas.
 */
class ThermalPlumeField {
  constructor(count = 230) {
    this.count = count;
    this.trailLen = 14;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        z: 1.0,
        zStart: 1.0,
        age: 0,
        maxAge: 60,
        kind: 1, // 1 = warm rising updraft, -1 = cool sinking downdraft
        strength: 0,
        phase: Math.random() * Math.PI * 2,
        active: false,
        trail: [],
      });
    }
    this.initialized = false;
    this._warmSources = [];
    this._coolSources = [];
    this._sourceRefreshTick = 0;
  }

  _refreshSources(solver) {
    const { nx, ny, wVel } = solver;
    const warm = [];
    const cool = [];
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        const w = wVel[idx];
        if (w > 0.14) {
          warm.push(idx);
        } else if (w < -0.10) {
          cool.push(idx);
        }
      }
    }
    this._warmSources = warm;
    this._coolSources = cool;
    this._sourceRefreshTick = 0;
  }

  reset(solver) {
    this._refreshSources(solver);
    for (let i = 0; i < this.count; i++) {
      this._respawn(this.particles[i], solver, i);
      this.particles[i].age = Math.floor((i * 13) % Math.max(12, this.particles[i].maxAge * 0.7));
    }
    this.initialized = true;
    for (let s = 0; s < 14; s++) {
      this.update(solver, 1.0);
    }
  }

  _respawn(p, solver, slotIdx = 0) {
    const { nx, buildingHeight, wVel } = solver;
    const hasWarm = this._warmSources.length > 0;
    const hasCool = this._coolSources.length > 0;

    if (!hasWarm && !hasCool) {
      p.active = false;
      p.trail.length = 0;
      return;
    }

    // Reserve ~24% of slots for cool sinking downdraft wisps when cool zones exist
    const wantCool = hasCool && (!hasWarm || slotIdx % 4 === 0);
    const pool = wantCool ? this._coolSources : this._warmSources;
    const cellIdx = pool[Math.floor(Math.random() * pool.length)];
    const cx = cellIdx % nx;
    const cy = Math.floor(cellIdx / nx);
    const h = buildingHeight[cellIdx];
    const w = wVel[cellIdx];

    p.x = cx + 0.15 + Math.random() * 0.7;
    p.y = cy + 0.15 + Math.random() * 0.7;
    p.kind = wantCool ? -1 : 1;
    p.strength = clamp(Math.abs(w) / 1.15, 0.18, 1.45);
    p.phase = Math.random() * Math.PI * 2;

    if (p.kind > 0) {
      // Rising thermal plume lifts straight off dark asphalt or unshaded rooftop
      p.zStart = (h > 0 ? h : 0) + 0.7;
      p.z = p.zStart;
      p.maxAge = 46 + Math.floor(Math.random() * 34);
    } else {
      // Cool sinking downdraft descends from canopy/canyon top toward shaded plaza or grove
      p.zStart = (h > 0 ? h : 0) + 12.0 + Math.random() * 7.5;
      p.z = p.zStart;
      p.maxAge = 38 + Math.floor(Math.random() * 26);
    }

    p.age = 0;
    p.active = true;
    p.trail.length = 0;
    p.trail.push([p.x, p.y, p.z, p.strength]);
  }

  update(solver, dtScale = 1.0) {
    if (!this.initialized) {
      this.reset(solver);
      return;
    }
    this._sourceRefreshTick++;
    if (this._sourceRefreshTick >= 22) {
      this._refreshSources(solver);
    }

    const { nx, ny } = solver;
    const horizStep = 0.044 * dtScale;
    const vertStep = 0.62 * dtScale;

    for (let i = 0; i < this.count; i++) {
      const p = this.particles[i];
      if (!p.active) {
        if ((this._sourceRefreshTick & 3) === 0) this._respawn(p, solver, i);
        continue;
      }

      p.age++;
      if (p.age > p.maxAge) {
        this._respawn(p, solver, i);
        continue;
      }

      const v3 = solver.sampleVelocity3D(p.x, p.y, p.z);
      if (v3.solid) {
        this._respawn(p, solver, i);
        continue;
      }

      // Gentle buoyant helical shimmer in the rising filament
      const shimmer = Math.sin(p.age * 0.28 + p.phase) * 0.035 * dtScale;
      const nxPos = p.x + v3.u * horizStep + shimmer;
      const nyPos = p.y + v3.v * horizStep - shimmer * 0.6;

      // Vertical buoyancy ascent (rising plumes) or cool subsidence (downdraft wisps)
      const wEff = p.kind > 0
        ? Math.max(0.32 * p.strength, v3.w)
        : Math.min(-0.24 * p.strength, v3.w);
      const nzPos = p.z + wEff * vertStep;

      if (
        nxPos < 0.5 ||
        nxPos > nx - 1.5 ||
        nyPos < 0.5 ||
        nyPos > ny - 1.5 ||
        nzPos < 1.0 ||
        nzPos > 78.0
      ) {
        this._respawn(p, solver, i);
        continue;
      }

      p.x = nxPos;
      p.y = nyPos;
      p.z = nzPos;
      p.trail.push([p.x, p.y, p.z, p.strength]);
      if (p.trail.length > this.trailLen) {
        p.trail.shift();
      }
    }
  }
}

/**
 * Glowing Drifting Particulate / Smog Haze Wisp Field (M17).
 * Spawns suspended PM2.5/NOx aerosol wisps along active arterial traffic corridors & high-AQI
 * street-canyon pockets, advects them along the live LBM wind field (u, v) with turbulent curl
 * drift, and shades them via the emerald -> amber -> crimson -> toxic-violet AQI spectrum.
 */
class ParticulateWispField {
  constructor(count = 220) {
    this.count = count;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        px: 0,
        py: 0,
        z: 2.5,
        age: 0,
        maxAge: 70,
        aqi: 40,
        size: 1.0,
        phase: Math.random() * Math.PI * 2,
        active: false,
      });
    }
    this.initialized = false;
    this._sources = [];
    this._refreshTick = 0;
  }

  _refreshSources(solver) {
    const { nx, ny, buildingHeight, trafficEmission, aqi } = solver;
    const src = [];
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (buildingHeight[idx] > 0) continue;
        const em = trafficEmission ? trafficEmission[idx] : 0;
        const aq = aqi ? aqi[idx] : 0;
        if (em > 0.28 || aq > 52) {
          src.push(idx);
          // Weight hotter smog pockets & busy intersections higher for realistic plume density
          if (aq > 105) src.push(idx);
          if (aq > 165) src.push(idx);
        }
      }
    }
    this._sources = src;
    this._refreshTick = 0;
  }

  reset(solver) {
    this._refreshSources(solver);
    for (let i = 0; i < this.count; i++) {
      this._respawn(this.particles[i], solver);
      this.particles[i].age = Math.floor((i * 19) % Math.max(12, this.particles[i].maxAge * 0.75));
    }
    this.initialized = true;
    for (let w = 0; w < 12; w++) {
      this.update(solver, 1.0);
    }
  }

  _respawn(p, solver) {
    const { nx, aqi } = solver;
    if (!this._sources.length) {
      p.active = false;
      return;
    }
    const idx = this._sources[Math.floor(Math.random() * this._sources.length)];
    const cx = idx % nx;
    const cy = Math.floor(idx / nx);
    p.x = cx + 0.1 + Math.random() * 0.8;
    p.y = cy + 0.1 + Math.random() * 0.8;
    p.px = p.x;
    p.py = p.y;
    p.z = 1.6 + Math.random() * 5.2;
    p.age = 0;
    p.maxAge = 52 + Math.floor(Math.random() * 56);
    p.aqi = aqi ? aqi[idx] : 45;
    p.size = 0.75 + Math.random() * 0.85;
    p.phase = Math.random() * Math.PI * 2;
    p.active = true;
  }

  update(solver, dtScale = 1.0) {
    if (!this.initialized) {
      this.reset(solver);
      return;
    }
    this._refreshTick++;
    if (this._refreshTick >= 24) {
      this._refreshSources(solver);
    }

    const { nx, ny, buildingHeight, aqi } = solver;
    const stepMul = 0.056 * dtScale;

    for (let i = 0; i < this.count; i++) {
      const p = this.particles[i];
      if (!p.active) {
        if ((this._refreshTick & 3) === 0) this._respawn(p, solver);
        continue;
      }
      p.age++;
      if (p.age > p.maxAge) {
        this._respawn(p, solver);
        continue;
      }

      const s = solver.sampleVelocityAtAltitude(p.x, p.y, 'street');
      if (s.solid) {
        this._respawn(p, solver);
        continue;
      }

      p.px = p.x;
      p.py = p.y;
      const swirl = Math.sin(p.age * 0.22 + p.phase) * 0.032 * dtScale;
      const nxPos = p.x + s.u * stepMul + swirl;
      const nyPos = p.y + s.v * stepMul - swirl * 0.75;
      const nzPos = clamp(p.z + (0.045 + Math.max(0, s.w) * 0.08) * dtScale, 1.2, 16.5);

      if (nxPos < 0.5 || nxPos > nx - 1.5 || nyPos < 0.5 || nyPos > ny - 1.5) {
        this._respawn(p, solver);
        continue;
      }
      const cIdx = Math.floor(nyPos) * nx + Math.floor(nxPos);
      if (buildingHeight[cIdx] > 0) {
        this._respawn(p, solver);
        continue;
      }

      p.x = nxPos;
      p.y = nyPos;
      p.z = nzPos;
      p.aqi = aqi ? aqi[cIdx] : p.aqi;
    }
  }
}

/**
 * Glowing Drifting Translucent Mist-Vapor Wisp Field (M18).
 * Spawns cool misty vapor puffs from Evaporative Mist Plazas, Mature Oak Canopies,
 * Park Turf, and elevated downwind humidity plumes, advecting them downwind along
 * the live LBM wind velocity field (u, v) with soft billowy dispersion.
 */
class MistVaporWispField {
  constructor(count = 220) {
    this.count = count;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: 0,
        y: 0,
        px: 0,
        py: 0,
        z: 2.0,
        age: 0,
        maxAge: 75,
        rh: 45,
        size: 1.0,
        phase: Math.random() * Math.PI * 2,
        isMistSource: false,
        active: false,
      });
    }
    this.initialized = false;
    this._sources = [];
    this._refreshTick = 0;
  }

  _refreshSources(solver) {
    const { nx, ny, buildingHeight, groundType, canopyType, relHumidity, humidityPct } = solver;
    const src = [];
    const ambRh = Number.isFinite(humidityPct) ? humidityPct : 35;
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (buildingHeight[idx] > 0) continue;
        const gType = groundType[idx];
        const cType = canopyType[idx];
        const rh = relHumidity ? relHumidity[idx] : ambRh;
        if (gType === GROUND.WATER_PLAZA) {
          // Dense glowing mist wisps over water plazas & fountains
          src.push(idx, idx, idx, idx);
        } else if (cType === CANOPY.OAK_TREE) {
          // Transpiring tree canopy vapor plumes
          src.push(idx, idx);
        } else if (gType === GROUND.GRASS_PARK) {
          src.push(idx);
        } else if (rh > ambRh + 4.0) {
          src.push(idx);
        }
      }
    }
    this._sources = src;
    this._refreshTick = 0;
  }

  reset(solver) {
    this._refreshSources(solver);
    for (let i = 0; i < this.count; i++) {
      this._respawn(this.particles[i], solver);
      this.particles[i].age = Math.floor((i * 17) % Math.max(12, this.particles[i].maxAge * 0.78));
    }
    this.initialized = true;
    for (let w = 0; w < 14; w++) {
      this.update(solver, 1.0);
    }
  }

  _respawn(p, solver) {
    const { nx, groundType, canopyType, relHumidity, humidityPct } = solver;
    if (!this._sources.length) {
      p.active = false;
      return;
    }
    const idx = this._sources[Math.floor(Math.random() * this._sources.length)];
    const cx = idx % nx;
    const cy = Math.floor(idx / nx);
    const isWater = groundType[idx] === GROUND.WATER_PLAZA;
    const isTree = canopyType[idx] === CANOPY.OAK_TREE;
    p.x = cx + 0.1 + Math.random() * 0.8;
    p.y = cy + 0.1 + Math.random() * 0.8;
    p.px = p.x;
    p.py = p.y;
    p.z = isTree ? 4.2 + Math.random() * 6.5 : 1.3 + Math.random() * 4.2;
    p.age = 0;
    p.maxAge = 58 + Math.floor(Math.random() * 58);
    p.rh = relHumidity ? relHumidity[idx] : (humidityPct || 40);
    p.size = isWater ? 1.05 + Math.random() * 0.85 : 0.78 + Math.random() * 0.72;
    p.phase = Math.random() * Math.PI * 2;
    p.isMistSource = isWater;
    p.active = true;
  }

  update(solver, dtScale = 1.0) {
    if (!this.initialized) {
      this.reset(solver);
      return;
    }
    this._refreshTick++;
    if (this._refreshTick >= 24) {
      this._refreshSources(solver);
    }

    const { nx, ny, buildingHeight, relHumidity } = solver;
    const stepMul = 0.054 * dtScale;

    for (let i = 0; i < this.count; i++) {
      const p = this.particles[i];
      if (!p.active) {
        if ((this._refreshTick & 3) === 0) this._respawn(p, solver);
        continue;
      }
      p.age++;
      if (p.age > p.maxAge) {
        this._respawn(p, solver);
        continue;
      }

      const s = solver.sampleVelocityAtAltitude(p.x, p.y, 'street');
      if (s.solid) {
        this._respawn(p, solver);
        continue;
      }

      p.px = p.x;
      p.py = p.y;
      const billow = Math.sin(p.age * 0.19 + p.phase) * 0.036 * dtScale;
      const nxPos = p.x + s.u * stepMul + billow;
      const nyPos = p.y + s.v * stepMul - billow * 0.72;
      const nzPos = clamp(p.z + (0.032 + Math.max(-0.02, s.w * 0.04)) * dtScale, 1.0, 14.0);

      if (nxPos < 0.5 || nxPos > nx - 1.5 || nyPos < 0.5 || nyPos > ny - 1.5) {
        this._respawn(p, solver);
        continue;
      }
      const cIdx = Math.floor(nyPos) * nx + Math.floor(nxPos);
      if (buildingHeight[cIdx] > 0) {
        this._respawn(p, solver);
        continue;
      }

      p.x = nxPos;
      p.y = nyPos;
      p.z = nzPos;
      p.rh = relHumidity ? relHumidity[cIdx] : p.rh;
    }
  }
}

export class AeroThermalRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    // Camera state (orthographic tiltable 2.5D Isometric <-> Plan View)
    this.camera = {
      yaw: 0.64,       // ~37° architectural isometric angle
      tilt: 0.54,      // 0.36 (dramatic low iso) .. 1.0 (pure top-down plan view)
      zoom: 1.0,
      panX: 0,
      panY: 0,
      targetYaw: 0.64,
      targetTilt: 0.54,
      targetZoom: 1.0,
    };

    // Visualization options
    this.options = {
      layer: 'utci',       // 'utci' | 'surface' | 'wind' | 'vorticity' | 'aqi' | 'humidity'
      altitude: 'street',  // 'street' (1.5m) | 'mid' (15m) | 'roof' (35m+)
      showRibbons: true,
      showPlumes: true,
      showShadows: true,
      showEddies: false,
      showIsotherms: true,
      showRoutes: false,
      showSlice: false,
      splitMode: false,
      splitRatio: 0.5,
      unit: 'C',
    };

    // Vertical Canyon Slice 3D cutting-plane config (M15)
    this.sliceConfig = {
      axis: 'x',
      index: 28,
      zMaxM: 75.0,
    };

    // Active Guided Mission target plaza highlight zone (M19)
    this.missionZone = null;

    // Offscreen ground surface canvas (bilinear-interpolated 3x grid resolution for crisp thermal + high FPS)
    this._groundRes = 3;
    this._groundCanvas = document.createElement('canvas');
    this._groundCtx = this._groundCanvas.getContext('2d');
    this._groundImg = null;

    this._baseGroundCanvas = document.createElement('canvas');
    this._baseGroundCtx = this._baseGroundCanvas.getContext('2d');
    this._baseGroundImg = null;

    // Separate streamline, thermal plume, AQI particulate & mist-vapor wisp fields for Sculpted & Baseline
    this.streamlines = new StreamlineField(460);
    this.baselineStreamlines = new StreamlineField(380);
    this.plumes = new ThermalPlumeField(230);
    this.baselinePlumes = new ThermalPlumeField(190);
    this.aqiWisps = new ParticulateWispField(230);
    this.baselineAqiWisps = new ParticulateWispField(180);
    this.mistWisps = new MistVaporWispField(230);
    this.baselineMistWisps = new MistVaporWispField(180);

    // Zero-allocation per-cell linked-list buckets for exact 3D occlusion of wind ribbons behind buildings
    this._segHead = new Int32Array(0);
    this._segNext = new Int32Array(12000);
    this._segX0 = new Float32Array(12000);
    this._segY0 = new Float32Array(12000);
    this._segX1 = new Float32Array(12000);
    this._segY1 = new Float32Array(12000);
    this._segZ = new Float32Array(12000);
    this._segSpeed = new Float32Array(12000);
    this._segAlpha = new Float32Array(12000);
    this._segWidth = new Float32Array(12000);
    this._segIsHead = new Uint8Array(12000);

    // Zero-allocation per-cell linked-list buckets for 3D depth-interleaved volumetric thermal plumes
    this._plumeHead = new Int32Array(0);
    this._plumeNext = new Int32Array(5000);
    this._plumeX0 = new Float32Array(5000);
    this._plumeY0 = new Float32Array(5000);
    this._plumeZ0 = new Float32Array(5000);
    this._plumeX1 = new Float32Array(5000);
    this._plumeY1 = new Float32Array(5000);
    this._plumeZ1 = new Float32Array(5000);
    this._plumeKind = new Int8Array(5000);
    this._plumeStr = new Float32Array(5000);
    this._plumeT = new Float32Array(5000);
    this._plumeAlpha = new Float32Array(5000);
    this._plumeIsTip = new Uint8Array(5000);

    // Zero-allocation per-cell linked-list buckets for glowing drifting AQI particulate wisps (M17)
    this._wispHead = new Int32Array(0);
    this._wispNext = new Int32Array(320);
    this._wispX0 = new Float32Array(320);
    this._wispY0 = new Float32Array(320);
    this._wispX1 = new Float32Array(320);
    this._wispY1 = new Float32Array(320);
    this._wispZ = new Float32Array(320);
    this._wispAqi = new Float32Array(320);
    this._wispAlpha = new Float32Array(320);
    this._wispSize = new Float32Array(320);

    // Zero-allocation per-cell linked-list buckets for glowing drifting mist-vapor wisps (M18)
    this._mistHead = new Int32Array(0);
    this._mistNext = new Int32Array(320);
    this._mistX0 = new Float32Array(320);
    this._mistY0 = new Float32Array(320);
    this._mistX1 = new Float32Array(320);
    this._mistY1 = new Float32Array(320);
    this._mistZ = new Float32Array(320);
    this._mistRh = new Float32Array(320);
    this._mistAlpha = new Float32Array(320);
    this._mistSize = new Float32Array(320);
    this._mistIsWater = new Uint8Array(320);

    // Subtle mist particles drifting downwind from water plazas
    this._mistSeeds = [];
    for (let i = 0; i < 64; i++) {
      this._mistSeeds.push({
        phase: Math.random() * Math.PI * 2,
        offsetX: (Math.random() - 0.5) * 0.8,
        offsetY: (Math.random() - 0.5) * 0.8,
        speed: 0.6 + Math.random() * 0.8,
      });
    }

    this.hoverCell = null;
    this.brushRadius = 1;
    this.activeBrush = 'tree';
    this.routeData = null;
    this.baselineRouteData = null;
    this.hoveredPin = null;      // 'a' | 'b' | null
    this.draggingPin = null;     // 'a' | 'b' | null
    this.routePlaceTarget = null; // 'a' | 'b' | null (when user clicked Place A / Place B)
    this.routeScreenPins = { a: null, b: null };
    this.palette = {
      facadeLit: [216, 186, 156],
      facadeMid: [176, 142, 114],
      facadeShade: [112, 92, 82],
      roofBase: [138, 122, 108],
      windowTint: [78, 106, 128],
    };

    this.timeSec = 0;
    this.width = 1280;
    this.height = 720;
    this.dpr = 1;
  }

  setPalette(palette) {
    if (palette) this.palette = palette;
  }

  resize(width, height, dpr = window.devicePixelRatio || 1) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.dpr = Math.min(dpr, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  resetCamera() {
    this.camera.targetYaw = 0.64;
    this.camera.targetTilt = 0.54;
    this.camera.targetZoom = 1.0;
    this.camera.panX = 0;
    this.camera.panY = 0;
  }

  /**
   * Compute projection metrics for current canvas & grid size.
   */
  _getProjection(nx, ny) {
    const cam = this.camera;
    const cosY = Math.cos(cam.yaw);
    const sinY = Math.sin(cam.yaw);
    const tilt = clamp(cam.tilt, 0.34, 1.0);
    const zScale = Math.sqrt(Math.max(0, 1.0 - tilt * tilt));

    // Fit diagonal comfortably inside viewport with room for floating HUD
    const diag = Math.hypot(nx, ny);
    const baseScale = Math.min(this.width * 0.80, this.height * 0.88 / Math.max(tilt, 0.48)) / diag;
    const scale = baseScale * cam.zoom * 1.12;

    const screenCx = this.width * 0.5 + cam.panX;
    const screenCy = this.height * 0.52 + cam.panY;
    const cx = nx * 0.5;
    const cy = ny * 0.5;

    return { cosY, sinY, tilt, zScale, scale, screenCx, screenCy, cx, cy };
  }

  /**
   * Project 3D world point (x, y in grid units; zMeters in meters) to 2D screen coordinates.
   */
  project(x, y, zMeters, proj) {
    const dx = x - proj.cx;
    const dy = y - proj.cy;
    const rx = dx * proj.cosY - dy * proj.sinY;
    const ry = dx * proj.sinY + dy * proj.cosY;
    const zUnits = zMeters / CELL_SIZE_M;
    return [
      proj.screenCx + rx * proj.scale,
      proj.screenCy + ry * proj.scale * proj.tilt - zUnits * proj.scale * proj.zScale * 0.62,
    ];
  }

  /**
   * Exact inverse projection from screen pixel (mx, my) onto the ground plane (z = 0).
   */
  screenToGrid(mx, my, nx, ny) {
    const proj = this._getProjection(nx, ny);
    const rx = (mx - proj.screenCx) / proj.scale;
    const ry = (my - proj.screenCy) / (proj.scale * proj.tilt);
    const dx = rx * proj.cosY + ry * proj.sinY;
    const dy = -rx * proj.sinY + ry * proj.cosY;
    const gx = dx + proj.cx;
    const gy = dy + proj.cy;
    return {
      gx,
      gy,
      ix: Math.floor(gx),
      iy: Math.floor(gy),
      inBounds: gx >= 0 && gx < nx && gy >= 0 && gy < ny,
    };
  }

  /**
   * Smoothly interpolate camera & advance wind streamline ribbons + 3D thermal plumes + AQI particulate wisps.
   */
  tick(solver, baselineSolver, dtSec) {
    this.timeSec += dtSec;
    const lerp = Math.min(1, dtSec * 10);
    this.camera.yaw += (this.camera.targetYaw - this.camera.yaw) * lerp;
    this.camera.tilt += (this.camera.targetTilt - this.camera.tilt) * lerp;
    this.camera.zoom += (this.camera.targetZoom - this.camera.zoom) * lerp;

    const dtScale = clamp(dtSec * 60, 0.4, 2.2);
    const altitude = this.options.altitude || 'street';
    if (this.options.showRibbons) {
      this.streamlines.update(solver, dtScale, altitude);
      if (this.options.splitMode && baselineSolver) {
        this.baselineStreamlines.update(baselineSolver, dtScale, altitude);
      }
    }
    if (this.options.showPlumes) {
      this.plumes.update(solver, dtScale);
      if (this.options.splitMode && baselineSolver) {
        this.baselinePlumes.update(baselineSolver, dtScale);
      }
    }
    if (this.options.layer === 'aqi') {
      this.aqiWisps.update(solver, dtScale);
      if (this.options.splitMode && baselineSolver) {
        this.baselineAqiWisps.update(baselineSolver, dtScale);
      }
    } else if (this.options.layer === 'humidity') {
      this.mistWisps.update(solver, dtScale);
      if (this.options.splitMode && baselineSolver) {
        this.baselineMistWisps.update(baselineSolver, dtScale);
      }
    }
  }

  /**
   * Hit-test screen pointer (mx, my) against 3D Origin A / Destination B floating pins & bases.
   */
  hitTestRoutePin(mx, my, radiusPx = 22) {
    if (!this.options.showRoutes || !this.routeData) return null;
    let bestKey = null;
    let bestDist = radiusPx;
    for (const key of ['a', 'b']) {
      const pin = this.routeScreenPins[key];
      if (!pin) continue;
      const dHead = Math.hypot(mx - pin.head[0], my - pin.head[1]);
      const dBase = Math.hypot(mx - pin.base[0], my - pin.base[1]);
      const d = Math.min(dHead, dBase);
      if (d < bestDist) {
        bestDist = d;
        bestKey = key;
      }
    }
    return bestKey;
  }

  /**
   * Render complete frame (single view or split-screen Baseline vs. Sculpted).
   */
  render(solver, baselineSolver = null) {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    this._drawStudioBackdrop(ctx, solver);

    const proj = this._getProjection(solver.nx, solver.ny);
    this._drawCompassRing(ctx, solver, proj);

    if (this.options.splitMode && baselineSolver) {
      const splitX = Math.round(this.width * clamp(this.options.splitRatio, 0.12, 0.88));

      // LEFT: Baseline City
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, this.height);
      ctx.clip();
      this._renderCityScene(
        ctx,
        baselineSolver,
        proj,
        this._baseGroundCanvas,
        this._baseGroundCtx,
        '_baseGroundImg',
        this.baselineStreamlines,
        this.baselinePlumes,
        this.baselineAqiWisps,
        this.baselineMistWisps,
        this.baselineRouteData || this.routeData,
        false
      );
      ctx.restore();

      // RIGHT: Sculpted / Cooled City
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, this.width - splitX, this.height);
      ctx.clip();
      this._renderCityScene(
        ctx,
        solver,
        proj,
        this._groundCanvas,
        this._groundCtx,
        '_groundImg',
        this.streamlines,
        this.plumes,
        this.aqiWisps,
        this.mistWisps,
        this.routeData,
        true
      );
      ctx.restore();

      this._drawSplitDivider(ctx, splitX);
    } else {
      this._renderCityScene(
        ctx,
        solver,
        proj,
        this._groundCanvas,
        this._groundCtx,
        '_groundImg',
        this.streamlines,
        this.plumes,
        this.aqiWisps,
        this.mistWisps,
        this.routeData,
        true
      );
    }

    // Hover brush cursor footprint (hidden while grabbing A/B pins)
    if (this.hoverCell && this.hoverCell.inBounds && !this.hoveredPin && !this.draggingPin) {
      this._drawBrushReticle(ctx, proj, this.hoverCell.ix, this.hoverCell.iy, solver);
    }

    ctx.restore();
  }

  /**
   * Diurnal atmospheric backdrop that transitions smoothly from cobalt night -> golden dusk -> dark architectural studio.
   */
  _drawStudioBackdrop(ctx, solver) {
    const el = solver.solarPos.elevationDeg;
    const dayT = clamp((el + 6) / 36, 0, 1);
    const goldenT = el > -4 && el < 22 ? Math.sin(clamp((el + 4) / 26, 0, 1) * Math.PI) : 0;
    const winterT = clamp((4.0 - solver.ambientTempC) / 12.0, 0, 1);
    const domeT = clamp((solver.thermalStorageC || 0) / 6.5, 0, 1);

    const topR = Math.round(clamp(8 + dayT * 8 + goldenT * 18 + domeT * 18 - winterT * 4, 4, 64));
    const topG = Math.round(clamp(11 + dayT * 11 + goldenT * 8 + domeT * 2 + winterT * 4, 6, 60));
    const topB = Math.round(clamp(22 + dayT * 14 - goldenT * 4 - domeT * 8 + winterT * 18, 12, 78));

    const botR = Math.round(clamp(5 + dayT * 5 + goldenT * 10 + domeT * 10 - winterT * 2, 3, 46));
    const botG = Math.round(clamp(8 + dayT * 7 + goldenT * 5 + winterT * 2, 4, 42));
    const botB = Math.round(clamp(15 + dayT * 10 - domeT * 5 + winterT * 12, 10, 58));

    const grad = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.44,
      40,
      this.width * 0.5,
      this.height * 0.5,
      Math.max(this.width, this.height) * 0.78
    );
    grad.addColorStop(0, `rgb(${topR + 12}, ${topG + 14}, ${topB + 18})`);
    grad.addColorStop(0.65, `rgb(${topR}, ${topG}, ${topB})`);
    grad.addColorStop(1, `rgb(${botR}, ${botG}, ${botB})`);

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle architectural telemetry dot grid
    ctx.fillStyle = 'rgba(148, 178, 212, 0.055)';
    const spacing = 36;
    for (let y = 18; y < this.height; y += spacing) {
      for (let x = 18; x < this.width; x += spacing) {
        ctx.fillRect(x, y, 1.2, 1.2);
      }
    }
  }

  /**
   * Draw subtle architectural compass & live solar position indicator around the city slab.
   */
  _drawCompassRing(ctx, solver, proj) {
    const { nx, ny } = solver;
    const radiusX = Math.hypot(nx * 0.5, ny * 0.5) + 4.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(120, 165, 210, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const segs = 72;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const [sx, sy] = this.project(nx * 0.5 + Math.cos(a) * radiusX, ny * 0.5 + Math.sin(a) * radiusX, -1.2, proj);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();

    // Cardinal labels (N = -y, E = +x, S = +y, W = -x)
    const cardinals = [
      ['N', 0, -1, '#38bdf8'],
      ['E', 1, 0, 'rgba(180,200,224,0.55)'],
      ['S', 0, 1, 'rgba(180,200,224,0.55)'],
      ['W', -1, 0, 'rgba(180,200,224,0.55)'],
    ];
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [lbl, dx, dy, col] of cardinals) {
      const [sx, sy] = this.project(nx * 0.5 + dx * (radiusX + 2.2), ny * 0.5 + dy * (radiusX + 2.2), -1.2, proj);
      ctx.fillStyle = col;
      ctx.fillText(lbl, sx, sy);
    }

    // Live solar beacon on perimeter ring when sun is above horizon
    if (solver.solarPos.isDay) {
      const sLen = Math.hypot(solver.solarPos.sunX, solver.solarPos.sunY) || 1;
      const sxDir = solver.solarPos.sunX / sLen;
      const syDir = solver.solarPos.sunY / sLen;
      const sunElevH = Math.sin(solver.solarPos.elevationRad) * 24;
      const [bx, by] = this.project(
        nx * 0.5 + sxDir * (radiusX + 1.4),
        ny * 0.5 + syDir * (radiusX + 1.4),
        sunElevH,
        proj
      );
      const [gx, gy] = this.project(
        nx * 0.5 + sxDir * (radiusX + 1.4),
        ny * 0.5 + syDir * (radiusX + 1.4),
        -1.2,
        proj
      );

      // Sun drop line to compass ring
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Glowing sun orb
      const sunGlow = ctx.createRadialGradient(bx, by, 1, bx, by, 16);
      sunGlow.addColorStop(0, 'rgba(255, 245, 190, 0.98)');
      sunGlow.addColorStop(0.35, 'rgba(251, 191, 36, 0.65)');
      sunGlow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = sunGlow;
      ctx.beginPath();
      ctx.arc(bx, by, 16, 0, Math.PI * 2);
      ctx.fill();
    }

    // Wind inflow indicator chevron on upwind side
    const { dirX, dirY } = solver.getInletWind();
    const wx0 = nx * 0.5 - dirX * (radiusX + 4.8);
    const wy0 = ny * 0.5 - dirY * (radiusX + 4.8);
    const wx1 = nx * 0.5 - dirX * (radiusX + 0.5);
    const wy1 = ny * 0.5 - dirY * (radiusX + 0.5);
    const [p0x, p0y] = this.project(wx0, wy0, 1.0, proj);
    const [p1x, p1y] = this.project(wx1, wy1, 1.0, proj);

    ctx.strokeStyle = 'rgba(56, 224, 242, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(p0x, p0y);
    ctx.lineTo(p1x, p1y);
    ctx.stroke();
    const ang = Math.atan2(p1y - p0y, p1x - p0x);
    ctx.fillStyle = 'rgba(56, 224, 242, 0.85)';
    ctx.beginPath();
    ctx.moveTo(p1x, p1y);
    ctx.lineTo(p1x - Math.cos(ang - 0.5) * 8, p1y - Math.sin(ang - 0.5) * 8);
    ctx.lineTo(p1x - Math.cos(ang + 0.5) * 8, p1y - Math.sin(ang + 0.5) * 8);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  /**
   * Render one complete city diorama (plinth + thermal/AQI ground + shadows + 3D architecture + wind ribbons + plumes + AQI wisps).
   */
  _renderCityScene(
    ctx,
    solver,
    proj,
    groundCanvas,
    groundCtx,
    imgKey,
    streamField,
    plumeField,
    wispField = null,
    mistField = null,
    routeBundle = null,
    updateHitPins = true
  ) {
    // 1. Architectural diorama plinth / slab underneath the city block
    this._drawDioramaPlinth(ctx, solver.nx, solver.ny, proj);

    // 2. Smooth high-res ground thermal / material / cast-shadow texture blitted with exact affine transform
    this._updateGroundTexture(solver, groundCanvas, groundCtx, imgKey);
    this._drawAffineGroundPlane(ctx, solver, proj, groundCanvas);

    // 3. Depth-sorted 3D buildings, green roofs, oak trees, shade sails, mist puffs, occluded wind ribbons, plumes, AQI & mist wisps
    this._draw3DUrbanElements(
      ctx,
      solver,
      proj,
      this.options.showRibbons ? streamField : null,
      this.options.showPlumes && this.options.layer !== 'aqi' && this.options.layer !== 'humidity' ? plumeField : null,
      this.options.layer === 'aqi' ? wispField : null,
      this.options.layer === 'humidity' ? mistField : null
    );

    // 4. Subtle elevated slice guide frame when inspecting 15m Mid-Canyon or 35m Rooftop Canopy wind layers
    if (this.options.altitude && this.options.altitude !== 'street') {
      this._drawAltitudeSliceFrame(ctx, solver, proj, this.options.altitude);
    }

    // 4b. Glowing translucent cyan 3D vertical transect cutting plane (M15)
    if (this.options.showSlice) {
      this._drawVerticalSlicePlane(ctx, solver, proj);
    }

    // 4c. Subtle glowing gold architectural frame for active Guided Mission focus zone (M19)
    if (this.missionZone) {
      this._drawMissionFocusZone(ctx, proj);
    }

    // 5. Elevated 3D Pedestrian Walkability Routes (Shortest Hot Path vs. Coolest Shaded Path + A/B pins)
    if (this.options.showRoutes && routeBundle) {
      this._drawPedestrianRoutes(ctx, proj, routeBundle, updateHitPins);
    }
  }

  /**
   * Draw a crisp glowing architectural dashed gold perimeter frame around an active mission's target zone.
   */
  _drawMissionFocusZone(ctx, proj) {
    const z = this.missionZone;
    if (!z) return;
    const x0 = z.x0;
    const y0 = z.y0;
    const x1 = z.x1 + 1;
    const y1 = z.y1 + 1;
    const elev = 1.2;

    const p00 = this.project(x0, y0, elev, proj);
    const p10 = this.project(x1, y0, elev, proj);
    const p11 = this.project(x1, y1, elev, proj);
    const p01 = this.project(x0, y1, elev, proj);

    ctx.save();
    const pulse = 0.72 + 0.22 * Math.sin(this.animTime * 2.4);
    ctx.beginPath();
    ctx.moveTo(p00.x, p00.y);
    ctx.lineTo(p10.x, p10.y);
    ctx.lineTo(p11.x, p11.y);
    ctx.lineTo(p01.x, p01.y);
    ctx.closePath();

    ctx.fillStyle = 'rgba(251, 191, 36, 0.045)';
    ctx.fill();

    ctx.strokeStyle = `rgba(251, 191, 36, ${pulse.toFixed(2)})`;
    ctx.lineWidth = 1.9;
    ctx.setLineDash([7, 5]);
    ctx.shadowColor = 'rgba(251, 191, 36, 0.55)';
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.setLineDash([]);

    // Compact floating zone tag near top-most projected corner
    const corners = [p00, p10, p11, p01];
    let topPt = corners[0];
    for (let i = 1; i < corners.length; i++) {
      if (corners[i].y < topPt.y) topPt = corners[i];
    }
    const label = `★ ${(z.label || 'TARGET PLAZA').toUpperCase()}`;
    ctx.shadowBlur = 0;
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(label).width + 12;
    const bx = topPt.x - tw * 0.5;
    const by = topPt.y - 20;
    ctx.fillStyle = 'rgba(11, 17, 29, 0.86)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, tw, 16, 4);
    else ctx.rect(bx, by, tw, 16);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + tw * 0.5, by + 8.5);
    ctx.restore();
  }

  /**
   * Draw an architectural dashed cyan elevation slice frame at z = 15m or z = 35m.
   */
  _drawAltitudeSliceFrame(ctx, solver, proj, altitude) {
    const spec = ALTITUDE_LAYERS[altitude];
    if (!spec || proj.tilt > 0.96) return;
    const zM = spec.zM;
    const { nx, ny } = solver;

    const c00 = this.project(0, 0, zM, proj);
    const c10 = this.project(nx, 0, zM, proj);
    const c11 = this.project(nx, ny, zM, proj);
    const c01 = this.project(0, ny, zM, proj);

    const g00 = this.project(0, 0, 0, proj);
    const g10 = this.project(nx, 0, 0, proj);
    const g11 = this.project(nx, ny, 0, proj);
    const g01 = this.project(0, ny, 0, proj);

    ctx.save();
    // Vertical corner elevation ticks
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(g00[0], g00[1]); ctx.lineTo(c00[0], c00[1]);
    ctx.moveTo(g10[0], g10[1]); ctx.lineTo(c10[0], c10[1]);
    ctx.moveTo(g11[0], g11[1]); ctx.lineTo(c11[0], c11[1]);
    ctx.moveTo(g01[0], g01[1]); ctx.lineTo(c01[0], c01[1]);
    ctx.stroke();

    // Dashed horizontal slice perimeter at z = 15m or 35m
    ctx.strokeStyle = 'rgba(56, 224, 242, 0.52)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(c00[0], c00[1]);
    ctx.lineTo(c10[0], c10[1]);
    ctx.lineTo(c11[0], c11[1]);
    ctx.lineTo(c01[0], c01[1]);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);

    // Crisp altitude badge at front-most corner
    const corners = [c00, c10, c11, c01];
    let front = corners[0];
    for (let i = 1; i < corners.length; i++) {
      if (corners[i][1] > front[1]) front = corners[i];
    }
    const tag = `${spec.short} SLICE`;
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(tag).width + 12;
    const bx = front[0] - tw * 0.5;
    const by = front[1] + 6;
    ctx.fillStyle = 'rgba(9, 15, 28, 0.84)';
    ctx.strokeStyle = 'rgba(56, 224, 242, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, tw, 17, 5) : ctx.rect(bx, by, tw, 17);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, front[0], by + 8.8);
    ctx.restore();
  }

  /**
   * Draw a glowing translucent cyan 3D vertical cutting plane across the isometric city
   * for the Cross-Section Vertical Canyon Slice Inspector (M15).
   */
  _drawVerticalSlicePlane(ctx, solver, proj) {
    const cfg = this.sliceConfig || { axis: 'x', index: 28, zMaxM: 75.0 };
    const axis = cfg.axis === 'y' ? 'y' : 'x';
    const { nx, ny, buildingHeight } = solver;
    const ns = axis === 'x' ? nx : ny;
    const maxIdx = axis === 'x' ? ny - 1 : nx - 1;
    const idxClamped = clamp(Math.round(cfg.index ?? Math.floor(maxIdx * 0.5)), 0, maxIdx);
    const zPlane = clamp(cfg.zMaxM || 75.0, 40.0, 90.0);
    const pos = idxClamped + 0.5;

    const ptOnSlice = (s, z) => (axis === 'x' ? this.project(s, pos, z, proj) : this.project(pos, s, z, proj));

    const b0 = ptOnSlice(0, 0.2);
    const b1 = ptOnSlice(ns, 0.2);
    const t0 = ptOnSlice(0, zPlane);
    const t1 = ptOnSlice(ns, zPlane);

    const pulse = 0.82 + 0.18 * Math.sin(this.timeSec * 3.0);
    const isPlan = proj.tilt > 0.96;

    ctx.save();

    if (!isPlan) {
      // 1. Translucent glowing cyan glass curtain rising 0..75m
      const midBotX = (b0[0] + b1[0]) * 0.5;
      const midBotY = (b0[1] + b1[1]) * 0.5;
      const midTopX = (t0[0] + t1[0]) * 0.5;
      const midTopY = (t0[1] + t1[1]) * 0.5;
      const planeGrad = ctx.createLinearGradient(midBotX, midBotY, midTopX, midTopY);
      planeGrad.addColorStop(0, `rgba(34, 211, 238, ${(0.22 * pulse).toFixed(3)})`);
      planeGrad.addColorStop(0.45, `rgba(56, 189, 248, ${(0.11 * pulse).toFixed(3)})`);
      planeGrad.addColorStop(1, 'rgba(56, 189, 248, 0.03)');

      ctx.fillStyle = planeGrad;
      ctx.beginPath();
      ctx.moveTo(b0[0], b0[1]);
      ctx.lineTo(b1[0], b1[1]);
      ctx.lineTo(t1[0], t1[1]);
      ctx.lineTo(t0[0], t0[1]);
      ctx.closePath();
      ctx.fill();

      // 2. Subtle architectural elevation guide lines at 15m, 35m, 55m
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.24)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([4, 5]);
      for (const zTick of [15, 35, 55]) {
        if (zTick >= zPlane - 4) continue;
        const a = ptOnSlice(0, zTick);
        const b = ptOnSlice(ns, zTick);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // 3. Outer glowing laser-cyan frame of the cutting plane
      ctx.strokeStyle = `rgba(34, 211, 238, ${(0.76 * pulse).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(b0[0], b0[1]);
      ctx.lineTo(b1[0], b1[1]);
      ctx.lineTo(t1[0], t1[1]);
      ctx.lineTo(t0[0], t0[1]);
      ctx.closePath();
      ctx.stroke();
    }

    // 4. Crisp glowing cyan intersection silhouette climbing up & over sliced building roofs
    const traceCutLine = () => {
      ctx.beginPath();
      let prevH = -1;
      for (let s = 0; s < ns; s++) {
        const cIdx = axis === 'x' ? idxClamped * nx + s : s * nx + idxClamped;
        const h = Math.min(buildingHeight[cIdx], zPlane);
        const pStart = ptOnSlice(s, h + 0.35);
        const pEnd = ptOnSlice(s + 1, h + 0.35);
        if (s === 0) {
          ctx.moveTo(pStart[0], pStart[1]);
        } else if (Math.abs(h - prevH) > 0.2) {
          ctx.lineTo(pStart[0], pStart[1]);
        }
        ctx.lineTo(pEnd[0], pEnd[1]);
        prevH = h;
      }
    };

    // Soft volumetric outer glow along transect cut
    traceCutLine();
    ctx.strokeStyle = `rgba(34, 211, 238, ${(0.34 * pulse).toFixed(3)})`;
    ctx.lineWidth = isPlan ? 7.5 : 5.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Luminous laser core
    traceCutLine();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = isPlan ? 2.6 : 2.1;
    ctx.stroke();

    // Inner incandescent highlight
    traceCutLine();
    ctx.strokeStyle = 'rgba(224, 252, 255, 0.88)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // 5. Crisp end-cap cardinal badges (W / E or N / S) and floating slice position pill
    const startLbl = axis === 'x' ? 'W' : 'N';
    const endLbl = axis === 'x' ? 'E' : 'S';
    const anchorA = isPlan ? b0 : t0;
    const anchorB = isPlan ? b1 : t1;

    const drawEndBadge = (pt, text) => {
      ctx.fillStyle = 'rgba(7, 15, 28, 0.9)';
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#cffafe';
      ctx.font = '800 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, pt[0], pt[1] + 0.5);
    };
    drawEndBadge(anchorA, startLbl);
    drawEndBadge(anchorB, endLbl);

    const posM = Math.round((idxClamped + 0.5) * (solver.cellSizeM || CELL_SIZE_M));
    const tag = axis === 'x' ? `X-SLICE · Y=${posM}m` : `Y-SLICE · X=${posM}m`;
    const midPt = isPlan
      ? [(b0[0] + b1[0]) * 0.5, (b0[1] + b1[1]) * 0.5 - 16]
      : [(t0[0] + t1[0]) * 0.5, (t0[1] + t1[1]) * 0.5 - 11];
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(tag).width + 12;
    const bx = midPt[0] - tw * 0.5;
    const by = midPt[1] - 8.5;
    ctx.fillStyle = 'rgba(7, 15, 28, 0.88)';
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, tw, 17, 5) : ctx.rect(bx, by, tw, 17);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#a5f3fc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, midPt[0], midPt[1] + 0.3);

    ctx.restore();
  }

  /**
   * Draw dark-slate 3D architectural scale-model slab beneath the city.
   */
  _drawDioramaPlinth(ctx, nx, ny, proj) {
    const thicknessM = 7.5;
    const c00 = this.project(0, 0, 0, proj);
    const c10 = this.project(nx, 0, 0, proj);
    const c11 = this.project(nx, ny, 0, proj);
    const c01 = this.project(0, ny, 0, proj);

    const b00 = this.project(0, 0, -thicknessM, proj);
    const b10 = this.project(nx, 0, -thicknessM, proj);
    const b11 = this.project(nx, ny, -thicknessM, proj);
    const b01 = this.project(0, ny, -thicknessM, proj);

    // Soft ambient drop shadow beneath plinth
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.moveTo(b00[0], b00[1] + 12);
    ctx.lineTo(b10[0], b10[1] + 12);
    ctx.lineTo(b11[0], b11[1] + 12);
    ctx.lineTo(b01[0], b01[1] + 12);
    ctx.closePath();
    ctx.fill();

    // Draw only front-facing plinth sides based on yaw
    const drawSide = (tA, tB, botB, botA, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(tA[0], tA[1]);
      ctx.lineTo(tB[0], tB[1]);
      ctx.lineTo(botB[0], botB[1]);
      ctx.lineTo(botA[0], botA[1]);
      ctx.closePath();
      ctx.fill();
    };

    if (proj.sinY >= 0) {
      // +x face (East edge) is front
      drawSide(c10, c11, b11, b10, '#162030');
    } else {
      // -x face (West edge) is front
      drawSide(c00, c01, b01, b00, '#162030');
    }

    if (proj.cosY >= 0) {
      // +y face (South edge) is front
      drawSide(c01, c11, b11, b01, '#1e2b3e');
    } else {
      // -y face (North edge) is front
      drawSide(c00, c10, b10, b00, '#1e2b3e');
    }

    // Top subtle border glow
    ctx.strokeStyle = 'rgba(110, 170, 220, 0.28)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(c00[0], c00[1]);
    ctx.lineTo(c10[0], c10[1]);
    ctx.lineTo(c11[0], c11[1]);
    ctx.lineTo(c01[0], c01[1]);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Build bilinear-interpolated ground heatmap + material + cast-shadow + water caustics ImageData.
   */
  _updateGroundTexture(solver, canvas, gCtx, imgKey) {
    const hiRes = solver.isGpuActive && solver.isGpuActive() && solver.hiResField && solver.hiResField.valid
      ? solver.hiResField
      : null;
    const layer = this.options.layer;
    const altitude = this.options.altitude || 'street';
    const useHiResPrimary = Boolean(
      hiRes && (layer === 'vorticity' || (layer === 'wind' && altitude === 'street'))
    );
    const useHiResEddy = Boolean(hiRes && this.options.showEddies && layer !== 'vorticity');

    const res = useHiResPrimary ? 4 : this._groundRes;
    const nx = solver.nx;
    const ny = solver.ny;
    const w = nx * res;
    const h = ny * res;

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      this[imgKey] = gCtx.createImageData(w, h);
    }

    const img = this[imgKey];
    const data = img.data;
    const altSpec = ALTITUDE_LAYERS[altitude] || ALTITUDE_LAYERS.street;
    const showShadows = this.options.showShadows;
    const showEddies = this.options.showEddies;
    const showIsotherms = this.options.showIsotherms && (layer === 'utci' || layer === 'surface');
    const showAqiContours = this.options.showIsotherms && layer === 'aqi';
    const showRhContours = this.options.showIsotherms && layer === 'humidity';
    const isDay = solver.solarPos.isDay;
    const sunBoost = isDay ? clamp(solver.solarPos.elevationDeg / 45, 0.25, 1.0) : 0.18;
    const tAnim = this.timeSec;

    const windField =
      altitude === 'roof'
        ? solver.speedRoof
        : altitude === 'mid'
        ? solver.speedMid
        : solver.speed;

    const field =
      layer === 'surface'
        ? solver.surfaceTemp
        : layer === 'wind'
        ? windField
        : layer === 'vorticity'
        ? solver.vorticity
        : layer === 'aqi'
        ? solver.aqi
        : layer === 'humidity'
        ? solver.relHumidity
        : solver.utci;
    const cutoff = layer === 'wind' ? altSpec.obstacleCutoffM : 0.0;

    const hiW = hiRes ? hiRes.width : 0;
    const hiH = hiRes ? hiRes.height : 0;
    const hiPrimaryArr = useHiResPrimary
      ? layer === 'vorticity'
        ? hiRes.vorticity
        : hiRes.speed
      : null;

    for (let py = 0; py < h; py++) {
      const gy = (py + 0.5) / res - 0.5;
      const y0 = clamp(Math.floor(gy), 0, ny - 1);
      const y1 = Math.min(y0 + 1, ny - 1);
      const fy = clamp(gy - y0, 0, 1);
      const iy = clamp(Math.floor(py / res), 0, ny - 1);

      let hy0 = 0;
      let hy1 = 0;
      let hfy = 0;
      if (useHiResPrimary || useHiResEddy) {
        const hy = clamp(((py + 0.5) / h) * hiH - 0.5, 0, hiH - 1.001);
        hy0 = Math.floor(hy);
        hy1 = Math.min(hy0 + 1, hiH - 1);
        hfy = hy - hy0;
      }

      for (let px = 0; px < w; px++) {
        const gx = (px + 0.5) / res - 0.5;
        const x0 = clamp(Math.floor(gx), 0, nx - 1);
        const x1 = Math.min(x0 + 1, nx - 1);
        const fx = clamp(gx - x0, 0, 1);
        const ix = clamp(Math.floor(px / res), 0, nx - 1);

        const idx = iy * nx + ix;
        const i00 = y0 * nx + x0;
        const i10 = y0 * nx + x1;
        const i01 = y1 * nx + x0;
        const i11 = y1 * nx + x1;

        let val;
        if (useHiResPrimary && solver.buildingHeight[idx] <= 0) {
          const hx = clamp(((px + 0.5) / w) * hiW - 0.5, 0, hiW - 1.001);
          const hx0 = Math.floor(hx);
          const hx1 = Math.min(hx0 + 1, hiW - 1);
          const hfx = hx - hx0;
          const h00 = hy0 * hiW + hx0;
          const h10 = hy0 * hiW + hx1;
          const h01 = hy1 * hiW + hx0;
          const h11 = hy1 * hiW + hx1;
          val =
            (hiPrimaryArr[h00] * (1 - hfx) + hiPrimaryArr[h10] * hfx) * (1 - hfy) +
            (hiPrimaryArr[h01] * (1 - hfx) + hiPrimaryArr[h11] * hfx) * hfy;
        } else {
          // Bilinear scalar field interpolation (skip obstacle footprints for crisp street/slice edges)
          const v00 = solver.buildingHeight[i00] > cutoff ? field[idx] : field[i00];
          const v10 = solver.buildingHeight[i10] > cutoff ? field[idx] : field[i10];
          const v01 = solver.buildingHeight[i01] > cutoff ? field[idx] : field[i01];
          const v11 = solver.buildingHeight[i11] > cutoff ? field[idx] : field[i11];
          val =
            (v00 * (1 - fx) + v10 * fx) * (1 - fy) +
            (v01 * (1 - fx) + v11 * fx) * fy;
        }

        // Bilinear shadow interpolation for smooth penumbra edges
        const shVal = showShadows
          ? (solver.shadow[i00] * (1 - fx) + solver.shadow[i10] * fx) * (1 - fy) +
            (solver.shadow[i01] * (1 - fx) + solver.shadow[i11] * fx) * fy
          : 0;

        const gType = solver.groundType[idx];
        const base = GROUND_PROPS[gType].baseColor;

        let heatRGB;
        if (layer === 'surface') heatRGB = sampleColormap(SURF_STOPS, val);
        else if (layer === 'wind') heatRGB = sampleColormap(WIND_STOPS, val);
        else if (layer === 'vorticity') heatRGB = sampleVorticityColor(val);
        else if (layer === 'aqi') heatRGB = sampleColormap(AQI_STOPS, val);
        else if (layer === 'humidity') heatRGB = sampleColormap(RH_STOPS, val);
        else heatRGB = sampleColormap(UTCI_STOPS, val);

        // Blend physical surface material texture with vibrant thermal/flow/AQI/RH layer
        let blend =
          layer === 'vorticity'
            ? 0.84
            : layer === 'aqi' || layer === 'humidity'
            ? 0.79
            : layer === 'wind'
            ? 0.78
            : 0.68;
        let r = base[0] * (1 - blend) + heatRGB[0] * blend;
        let g = base[1] * (1 - blend) + heatRGB[1] * blend;
        let b = base[2] * (1 - blend) + heatRGB[2] * blend;

        // Material-specific subtle architectural textures
        if (gType === GROUND.WATER_PLAZA) {
          // Shimmering animated water caustics & ripples
          const ripple = Math.sin(px * 0.55 + tAnim * 2.8) * Math.cos(py * 0.55 - tAnim * 2.1);
          const caust = ripple > 0.35 ? (ripple - 0.35) * 75 : 0;
          r = r * 0.48 + 18 + caust * 0.7;
          g = g * 0.55 + 94 + caust;
          b = b * 0.62 + 122 + caust * 1.1;
        } else if (gType === GROUND.COOL_LIMESTONE) {
          // Subtle warm ivory limestone paver grid lines
          const isGrout = px % res === 0 || py % res === 0;
          if (isGrout) {
            r *= 0.90;
            g *= 0.90;
            b *= 0.89;
          } else {
            r = Math.min(255, r + 14);
            g = Math.min(255, g + 13);
            b = Math.min(255, b + 10);
          }
        } else if (gType === GROUND.ASPHALT) {
          // Fine asphalt grain
          const grain = ((px * 37 + py * 17) & 7) - 3.5;
          r += grain * 1.4;
          g += grain * 1.4;
          b += grain * 1.5;
        } else if (gType === GROUND.GRASS_PARK) {
          r = r * 0.75 + 24;
          g = g * 0.78 + 46;
          b = b * 0.75 + 22;
        }

        // Subtle arterial traffic lane dashes in AQI mode so vehicle corridors read immediately
        if (layer === 'aqi' && solver.buildingHeight[idx] <= 0 && solver.trafficEmission) {
          const em = solver.trafficEmission[idx];
          if (em > 0.35) {
            const subX = px % res;
            const subY = py % res;
            const dashPulse = ((ix + iy + Math.floor(tAnim * 2.5)) & 3) === 0;
            if (subX === 1 && subY === 1 && dashPulse) {
              const glow = clamp((em - 0.3) * 0.42, 0.08, 0.32);
              r = r * (1 - glow) + 255 * glow;
              g = g * (1 - glow) + 215 * glow;
              b = b * (1 - glow) + 120 * glow;
            }
          }
        }

        // Crisp isotherm contour bands (every 3°C), EPA AQI iso-bands (every 50 AQI), or RH iso-hygro contours (every 10%)
        if (showIsotherms && solver.buildingHeight[idx] <= 0) {
          const band = Math.abs(((val % 3.0) + 3.0) % 3.0);
          if (band < 0.14) {
            r = r * 0.76 + 255 * 0.24;
            g = g * 0.76 + 255 * 0.24;
            b = b * 0.76 + 255 * 0.24;
          }
        } else if (showAqiContours && solver.buildingHeight[idx] <= 0) {
          const band = Math.abs(((val % 50.0) + 50.0) % 50.0);
          if (band < 2.2) {
            r = r * 0.78 + 255 * 0.22;
            g = g * 0.78 + 245 * 0.22;
            b = b * 0.78 + 255 * 0.22;
          }
        } else if (showRhContours && solver.buildingHeight[idx] <= 0) {
          const band = Math.abs(((val % 10.0) + 10.0) % 10.0);
          if (band < 0.55) {
            r = r * 0.76 + 225 * 0.24;
            g = g * 0.76 + 252 * 0.24;
            b = b * 0.76 + 255 * 0.24;
          }
        }

        // Optional additive vorticity curl overlay on top of UTCI/Wind maps
        if (showEddies && layer !== 'vorticity' && solver.buildingHeight[idx] <= 0) {
          let vort = solver.vorticity[idx];
          if (useHiResEddy) {
            const hx = clamp(Math.floor(((px + 0.5) / w) * hiW), 0, hiW - 1);
            vort = hiRes.vorticity[hy0 * hiW + hx];
          }
          const vMag = clamp((Math.abs(vort) - 0.08) / 0.42, 0, 0.75);
          if (vMag > 0.02) {
            if (vort > 0) {
              r = r * (1 - vMag) + 45 * vMag;
              g = g * (1 - vMag) + 235 * vMag;
              b = b * (1 - vMag) + 255 * vMag;
            } else {
              r = r * (1 - vMag) + 245 * vMag;
              g = g * (1 - vMag) + 78 * vMag;
              b = b * (1 - vMag) + 195 * vMag;
            }
          }
        }

        // Dynamic cast shadow shading (cool blue-indigo shadow tint)
        if (showShadows && shVal > 0.02) {
          const shadeAmt = shVal * (isDay ? 0.44 : 0.26);
          r *= 1.0 - shadeAmt * 1.08;
          g *= 1.0 - shadeAmt * 0.96;
          b *= 1.0 - shadeAmt * 0.72;
        }

        // Nighttime dimming while keeping thermal map legible
        if (!isDay) {
          r *= 0.68;
          g *= 0.72;
          b *= 0.84;
        } else {
          const s = 0.86 + 0.16 * sunBoost;
          r *= s;
          g *= s;
          b *= s;
        }

        const pOff = (py * w + px) * 4;
        data[pOff] = clamp(r, 0, 255);
        data[pOff + 1] = clamp(g, 0, 255);
        data[pOff + 2] = clamp(b, 0, 255);
        data[pOff + 3] = 255;
      }
    }

    gCtx.putImageData(img, 0, 0);
  }

  /**
   * Blit the offscreen ground canvas onto the exact orthographic 2.5D ground plane using a single 2D affine matrix.
   */
  _drawAffineGroundPlane(ctx, solver, proj, groundCanvas) {
    const nx = solver.nx;
    const ny = solver.ny;
    const [oX, oY] = this.project(0, 0, 0, proj);
    const [uX, uY] = this.project(nx, 0, 0, proj);
    const [vX, vY] = this.project(0, ny, 0, proj);

    const a = (uX - oX) / groundCanvas.width;
    const b = (uY - oY) / groundCanvas.width;
    const c = (vX - oX) / groundCanvas.height;
    const d = (vY - oY) / groundCanvas.height;

    ctx.save();
    ctx.transform(a, b, c, d, oX, oY);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(groundCanvas, 0, 0);
    ctx.restore();
  }

  /**
   * Populate per-cell linked-list buckets of streamline segments for exact 3D building occlusion.
   */
  _bucketStreamlines(solver, streamField) {
    const { nx, ny, n } = solver;
    if (this._segHead.length !== n) {
      this._segHead = new Int32Array(n);
    }
    this._segHead.fill(-1);

    const maxSegs = this._segNext.length;
    const refWind = Math.max(solver.windSpeedMs, 1.8);
    let segIdx = 0;

    for (let i = 0; i < streamField.particles.length; i++) {
      const p = streamField.particles[i];
      const tr = p.trail;
      const len = tr.length;
      if (len < 3) continue;

      const lifeFade = 0.25 + 0.75 * Math.sin(clamp(p.age / p.maxAge, 0, 1) * Math.PI);
      const speedNorm = clamp(p.speed / (refWind * 1.15), 0, 1.45);

      for (let k = 1; k < len; k++) {
        if (segIdx >= maxSegs) return;
        const a = tr[k - 1];
        const b = tr[k];
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        const ix = clamp(Math.floor(mx), 0, nx - 1);
        const iy = clamp(Math.floor(my), 0, ny - 1);
        const cellIdx = iy * nx + ix;

        const tFrac = k / (len - 1); // 0 = tail, 1 = head
        this._segX0[segIdx] = a[0];
        this._segY0[segIdx] = a[1];
        this._segX1[segIdx] = b[0];
        this._segY1[segIdx] = b[1];
        this._segZ[segIdx] = p.z;
        this._segSpeed[segIdx] = speedNorm;
        this._segAlpha[segIdx] = clamp((0.20 + 0.78 * Math.pow(tFrac, 1.45)) * lifeFade * (0.68 + 0.32 * Math.min(speedNorm, 1)), 0.08, 0.98);
        this._segWidth[segIdx] = 1.15 + 1.75 * tFrac + (speedNorm > 0.95 ? 0.55 : 0);
        // Mark arrowheads on leading head of mature streamlines (staggered slightly for clean density)
        this._segIsHead[segIdx] = k === len - 1 && len >= 6 ? ((i % 2 === 0 || speedNorm > 0.95) ? 2 : 1) : 0;

        this._segNext[segIdx] = this._segHead[cellIdx];
        this._segHead[cellIdx] = segIdx;
        segIdx++;
      }
    }
  }

  _drawCellStreamlines(ctx, cellIdx, proj, minZ = 0) {
    let s = this._segHead[cellIdx];
    if (s < 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    while (s >= 0) {
      if (this._segZ[s] < minZ - 0.5) {
        s = this._segNext[s];
        continue;
      }
      const venturi = this._segSpeed[s];
      let r;
      let g;
      let b;
      if (venturi > 0.96) {
        // Venturi canyon jet: blazing solar-gold -> incandescent white-gold!
        const k = clamp((venturi - 0.96) / 0.48, 0, 1);
        r = 255;
        g = Math.round(236 + k * 16);
        b = Math.round(135 + k * 90);
      } else if (venturi > 0.52) {
        // Brisk canyon stream: electric aqua -> luminous ice-white
        const k = clamp((venturi - 0.52) / 0.44, 0, 1);
        r = Math.round(92 + k * 145);
        g = Math.round(232 + k * 21);
        b = 255;
      } else {
        // Wake / gentle eddy: vibrant sky-cyan
        const k = clamp(venturi / 0.52, 0, 1);
        r = Math.round(38 + k * 54);
        g = Math.round(192 + k * 40);
        b = 255;
      }

      const [x0, y0] = this.project(this._segX0[s], this._segY0[s], this._segZ[s], proj);
      const [x1, y1] = this.project(this._segX1[s], this._segY1[s], this._segZ[s], proj);
      const alpha = this._segAlpha[s];
      const sScale = clamp(proj.scale / 9.5, 0.48, 1.0);
      const width = this._segWidth[s] * sScale;

      // Soft outer luminous halo on brighter head/mid segments
      if (alpha > 0.42) {
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.26).toFixed(3)})`;
        ctx.lineWidth = width * 2.4;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // Crisp luminous core ribbon
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      const headMode = this._segIsHead[s];
      if (headMode === 2) {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 1.0) {
          const ang = Math.atan2(dy, dx);
          const sz = (venturi > 0.96 ? 6.2 : 5.0) * sScale;
          ctx.fillStyle = `rgba(${Math.min(255, r + 24)}, ${Math.min(255, g + 18)}, ${Math.min(255, b + 20)}, ${Math.min(1, alpha * 1.15).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(x1 + Math.cos(ang) * 2.0 * sScale, y1 + Math.sin(ang) * 2.0 * sScale);
          ctx.lineTo(x1 - Math.cos(ang - 0.52) * sz, y1 - Math.sin(ang - 0.52) * sz);
          ctx.lineTo(x1 - Math.cos(ang + 0.52) * sz, y1 - Math.sin(ang + 0.52) * sz);
          ctx.closePath();
          ctx.fill();
        }
      } else if (headMode === 1) {
        ctx.fillStyle = `rgba(248, 254, 255, ${Math.min(1, alpha * 1.15).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x1, y1, 1.65 * sScale, 0, Math.PI * 2);
        ctx.fill();
      }
      s = this._segNext[s];
    }
    ctx.restore();
  }

  /**
   * Populate per-cell linked-list buckets of 3D thermal plume segments for exact painter's occlusion.
   */
  _bucketPlumes(solver, plumeField) {
    const { nx, ny, n } = solver;
    if (this._plumeHead.length !== n) {
      this._plumeHead = new Int32Array(n);
    }
    this._plumeHead.fill(-1);

    const maxSegs = this._plumeNext.length;
    let pIdx = 0;

    for (let i = 0; i < plumeField.particles.length; i++) {
      const p = plumeField.particles[i];
      if (!p.active) continue;
      const tr = p.trail;
      const len = tr.length;
      if (len < 2) continue;

      const lifeT = clamp(p.age / Math.max(p.maxAge, 1), 0, 1);
      const lifeFade = Math.sin(lifeT * Math.PI);

      for (let k = 1; k < len; k++) {
        if (pIdx >= maxSegs) return;
        const a = tr[k - 1];
        const b = tr[k];
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        const ix = clamp(Math.floor(mx), 0, nx - 1);
        const iy = clamp(Math.floor(my), 0, ny - 1);
        const cellIdx = iy * nx + ix;

        const tFrac = k / (len - 1); // 0 = base/tail, 1 = rising/sinking leading tip
        this._plumeX0[pIdx] = a[0];
        this._plumeY0[pIdx] = a[1];
        this._plumeZ0[pIdx] = a[2];
        this._plumeX1[pIdx] = b[0];
        this._plumeY1[pIdx] = b[1];
        this._plumeZ1[pIdx] = b[2];
        this._plumeKind[pIdx] = p.kind;
        this._plumeStr[pIdx] = p.strength;
        this._plumeT[pIdx] = tFrac;
        this._plumeAlpha[pIdx] = clamp(
          (0.16 + 0.62 * Math.sin(tFrac * Math.PI * 0.85)) * lifeFade * (0.55 + 0.45 * Math.min(p.strength, 1.2)),
          0.04,
          0.88
        );
        this._plumeIsTip[pIdx] = k === len - 1 && len >= 4 ? 1 : 0;

        this._plumeNext[pIdx] = this._plumeHead[cellIdx];
        this._plumeHead[cellIdx] = pIdx;
        pIdx++;
      }
    }
  }

  /**
   * Draw luminous volumetric rising thermal heat-plume filaments (crimson/amber)
   * and cool sinking downdraft wisps (sky-cyan/mint) bucketed in cellIdx.
   */
  _drawCellPlumes(ctx, cellIdx, proj, minZ = 0) {
    let s = this._plumeHead[cellIdx];
    if (s < 0) return;

    const sScale = clamp(proj.scale / 9.5, 0.5, 1.1);
    ctx.save();
    ctx.lineCap = 'round';

    while (s >= 0) {
      const z0 = this._plumeZ0[s];
      const z1 = this._plumeZ1[s];
      if (z1 < minZ - 0.5 && z0 < minZ - 0.5) {
        s = this._plumeNext[s];
        continue;
      }

      const [x0, y0] = this.project(this._plumeX0[s], this._plumeY0[s], z0, proj);
      const [x1, y1] = this.project(this._plumeX1[s], this._plumeY1[s], z1, proj);
      const kind = this._plumeKind[s];
      const str = this._plumeStr[s];
      const tFrac = this._plumeT[s];
      const alpha = this._plumeAlpha[s];

      let r;
      let g;
      let b;
      if (kind > 0) {
        // Warm rising thermal plume: incandescent amber-gold at base -> solar orange -> vivid crimson aloft
        const hotK = clamp((str - 0.4) * 0.85, 0, 1);
        r = 255;
        g = Math.round(192 - tFrac * 102 - hotK * 36);
        b = Math.round(74 - tFrac * 14 + hotK * 28);
      } else {
        // Cool sinking downdraft over oak groves & evaporative water plazas: mint-cyan
        r = Math.round(52 + tFrac * 68);
        g = Math.round(214 + tFrac * 24);
        b = Math.round(218 + tFrac * 34);
      }

      const baseW = (1.3 + 2.1 * tFrac) * (0.75 + 0.35 * Math.min(str, 1.2)) * sScale;

      // Soft volumetric outer thermal glow halo
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.24).toFixed(3)})`;
      ctx.lineWidth = baseW * 3.1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Luminous inner thermal filament core
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.78).toFixed(3)})`;
      ctx.lineWidth = baseW;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Soft volumetric heat wisp puff at the rising/sinking plume head
      if (this._plumeIsTip[s] === 1) {
        const wispR = (3.8 + 2.6 * Math.min(str, 1.2)) * sScale;
        const grad = ctx.createRadialGradient(x1, y1, 0.4, x1, y1, wispR);
        grad.addColorStop(0, `rgba(${Math.min(255, r + 20)}, ${Math.min(255, g + 35)}, ${Math.min(255, b + 35)}, ${(alpha * 0.52).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.20).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x1, y1, wispR, 0, Math.PI * 2);
        ctx.fill();
      }

      s = this._plumeNext[s];
    }

    ctx.restore();
  }

  /**
   * Populate per-cell linked-list buckets of glowing drifting AQI particulate wisps for exact 3D occlusion.
   */
  _bucketWisps(solver, wispField) {
    const { nx, ny, n } = solver;
    if (this._wispHead.length !== n) {
      this._wispHead = new Int32Array(n);
    }
    this._wispHead.fill(-1);

    const maxW = this._wispNext.length;
    let wIdx = 0;

    for (let i = 0; i < wispField.particles.length; i++) {
      if (wIdx >= maxW) return;
      const p = wispField.particles[i];
      if (!p.active) continue;

      const ix = clamp(Math.floor(p.x), 0, nx - 1);
      const iy = clamp(Math.floor(p.y), 0, ny - 1);
      const cellIdx = iy * nx + ix;

      const lifeT = clamp(p.age / Math.max(p.maxAge, 1), 0, 1);
      const lifeFade = Math.sin(lifeT * Math.PI);
      const sev = clamp(p.aqi / 190, 0.22, 1.25);

      this._wispX0[wIdx] = p.px;
      this._wispY0[wIdx] = p.py;
      this._wispX1[wIdx] = p.x;
      this._wispY1[wIdx] = p.y;
      this._wispZ[wIdx] = p.z;
      this._wispAqi[wIdx] = p.aqi;
      this._wispAlpha[wIdx] = clamp(lifeFade * (0.28 + 0.44 * sev), 0.08, 0.78);
      this._wispSize[wIdx] = p.size * (0.75 + 0.55 * sev);

      this._wispNext[wIdx] = this._wispHead[cellIdx];
      this._wispHead[cellIdx] = wIdx;
      wIdx++;
    }
  }

  /**
   * Draw glowing drifting smog/PM2.5 particulate wisps & soft aerosol haze puffs in cellIdx.
   */
  _drawCellWisps(ctx, cellIdx, proj) {
    let s = this._wispHead[cellIdx];
    if (s < 0) return;

    const sScale = clamp(proj.scale / 9.5, 0.52, 1.15);
    ctx.save();
    ctx.lineCap = 'round';

    while (s >= 0) {
      const aqiVal = this._wispAqi[s];
      const rgb = sampleColormap(AQI_STOPS, aqiVal);
      const r = Math.min(255, Math.round(rgb[0] + 24));
      const g = Math.min(255, Math.round(rgb[1] + 18));
      const b = Math.min(255, Math.round(rgb[2] + 24));

      const [x0, y0] = this.project(this._wispX0[s], this._wispY0[s], this._wispZ[s], proj);
      const [x1, y1] = this.project(this._wispX1[s], this._wispY1[s], this._wispZ[s], proj);
      const alpha = this._wispAlpha[s];
      const sz = this._wispSize[s];

      // Luminous drifting aerosol puff halo
      const puffR = (4.6 + 3.2 * sz) * sScale;
      const grad = ctx.createRadialGradient(x1, y1, 0.5, x1, y1, puffR);
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.62).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.24).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x1, y1, puffR, 0, Math.PI * 2);
      ctx.fill();

      // Subtle drifting particulate streak tail
      const dx = x1 - x0;
      const dy = y1 - y0;
      if (dx * dx + dy * dy > 0.35) {
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.55).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.0, 1.65 * sScale);
        ctx.beginPath();
        ctx.moveTo(x0 - dx * 2.2, y0 - dy * 2.2);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // Crisp suspended particulate mote core
      ctx.fillStyle = `rgba(255, 246, 255, ${(alpha * 0.72).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x1, y1, Math.max(1.0, 1.35 * sScale), 0, Math.PI * 2);
      ctx.fill();

      s = this._wispNext[s];
    }

    ctx.restore();
  }

  /**
   * Populate per-cell linked-list buckets of glowing drifting translucent mist-vapor wisps (M18).
   */
  _bucketMistWisps(solver, mistField) {
    const { nx, ny, n } = solver;
    if (this._mistHead.length !== n) {
      this._mistHead = new Int32Array(n);
    }
    this._mistHead.fill(-1);

    const maxM = this._mistNext.length;
    let mIdx = 0;

    for (let i = 0; i < mistField.particles.length; i++) {
      if (mIdx >= maxM) return;
      const p = mistField.particles[i];
      if (!p.active) continue;

      const ix = clamp(Math.floor(p.x), 0, nx - 1);
      const iy = clamp(Math.floor(p.y), 0, ny - 1);
      const cellIdx = iy * nx + ix;

      const lifeT = clamp(p.age / Math.max(p.maxAge, 1), 0, 1);
      const lifeFade = Math.sin(lifeT * Math.PI);
      const rhBoost = clamp((p.rh - 15) / 75, 0.25, 1.15);

      this._mistX0[mIdx] = p.px;
      this._mistY0[mIdx] = p.py;
      this._mistX1[mIdx] = p.x;
      this._mistY1[mIdx] = p.y;
      this._mistZ[mIdx] = p.z;
      this._mistRh[mIdx] = p.rh;
      this._mistAlpha[mIdx] = clamp(lifeFade * (p.isMistSource ? 0.56 : 0.42) * (0.65 + 0.45 * rhBoost), 0.08, 0.72);
      this._mistSize[mIdx] = p.size * (0.85 + 0.55 * lifeT);
      this._mistIsWater[mIdx] = p.isMistSource ? 1 : 0;

      this._mistNext[mIdx] = this._mistHead[cellIdx];
      this._mistHead[cellIdx] = mIdx;
      mIdx++;
    }
  }

  /**
   * Draw glowing drifting translucent mist-vapor wisps downwind of fountains & transpiring canopies in cellIdx.
   */
  _drawCellMistWisps(ctx, cellIdx, proj) {
    let s = this._mistHead[cellIdx];
    if (s < 0) return;

    const sScale = clamp(proj.scale / 9.5, 0.54, 1.18);
    ctx.save();
    ctx.lineCap = 'round';

    while (s >= 0) {
      const rhVal = this._mistRh[s];
      const isWater = this._mistIsWater[s] === 1;
      const rgb = sampleColormap(RH_STOPS, Math.max(rhVal, isWater ? 52 : 42));
      // Blend toward luminous frosty pearl-cyan vapor highlight
      const r = Math.min(255, Math.round(rgb[0] * 0.45 + 128));
      const g = Math.min(255, Math.round(rgb[1] * 0.52 + 122));
      const b = Math.min(255, Math.round(rgb[2] * 0.50 + 132));

      const [x0, y0] = this.project(this._mistX0[s], this._mistY0[s], this._mistZ[s], proj);
      const [x1, y1] = this.project(this._mistX1[s], this._mistY1[s], this._mistZ[s], proj);
      const alpha = this._mistAlpha[s];
      const sz = this._mistSize[s];

      // Translucent billowing vapor puff halo
      const puffR = (5.8 + 4.2 * sz) * sScale;
      const grad = ctx.createRadialGradient(x1, y1, 0.6, x1, y1, puffR);
      grad.addColorStop(0, `rgba(224, 252, 255, ${(alpha * 0.58).toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.34).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x1, y1, puffR, 0, Math.PI * 2);
      ctx.fill();

      // Airy drifting mist-ribbon veil tail
      const dx = x1 - x0;
      const dy = y1 - y0;
      if (dx * dx + dy * dy > 0.3) {
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.44).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.2, 2.2 * sScale);
        ctx.beginPath();
        ctx.moveTo(x0 - dx * 2.6, y0 - dy * 2.6);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      s = this._mistNext[s];
    }

    ctx.restore();
  }

  /**
   * Exact O(N) back-to-front 3D painter's pass for buildings, green roofs, oak trees, shade sails, mist,
   * occluded streamlines, 3D buoyancy thermal plumes, AQI particulate wisps, and mist-vapor wisps.
   */
  _draw3DUrbanElements(ctx, solver, proj, streamField, plumeField, wispField = null, mistField = null) {
    const { nx, ny, buildingHeight, roofType, canopyType, groundType } = solver;
    if (streamField) {
      this._bucketStreamlines(solver, streamField);
    }
    if (plumeField) {
      this._bucketPlumes(solver, plumeField);
    }
    if (wispField) {
      this._bucketWisps(solver, wispField);
    }
    if (mistField) {
      this._bucketMistWisps(solver, mistField);
    }

    const xStart = proj.sinY >= 0 ? 0 : nx - 1;
    const xEnd = proj.sinY >= 0 ? nx : -1;
    const xStep = proj.sinY >= 0 ? 1 : -1;

    const yStart = proj.cosY >= 0 ? 0 : ny - 1;
    const yEnd = proj.cosY >= 0 ? ny : -1;
    const yStep = proj.cosY >= 0 ? 1 : -1;

    // Front-facing side directions in grid space
    const frontDx = proj.sinY >= 0 ? 1 : -1;
    const frontDy = proj.cosY >= 0 ? 1 : -1;

    // Solar lighting vectors
    const sunX = solver.solarPos.sunX;
    const sunY = solver.solarPos.sunY;
    const sunZ = Math.max(solver.solarPos.sunZ, 0);
    const isDay = solver.solarPos.isDay;
    const nightLit = clamp((14 - solver.solarPos.elevationDeg) / 18, 0, 1);
    const goldenWarmth = solver.solarPos.elevationDeg > -2 && solver.solarPos.elevationDeg < 24
      ? Math.sin(clamp((solver.solarPos.elevationDeg + 2) / 26, 0, 1) * Math.PI)
      : 0;

    // Precompute facade directional lighting intensities
    const xFaceDot = Math.max(0, frontDx * sunX) * (isDay ? 1 : 0);
    const yFaceDot = Math.max(0, frontDy * sunY) * (isDay ? 1 : 0);
    const roofDot = clamp(sunZ, 0.15, 1.0) * (isDay ? 1 : 0.25);

    const pal = this.palette;
    const shadeColor = (dot, isXFace) => {
      const baseMix = isDay ? clamp(0.18 + dot * 0.82, 0, 1) : 0.14;
      const r0 = pal.facadeShade[0] + (pal.facadeLit[0] - pal.facadeShade[0]) * baseMix + goldenWarmth * dot * 28;
      const g0 = pal.facadeShade[1] + (pal.facadeLit[1] - pal.facadeShade[1]) * baseMix + goldenWarmth * dot * 12;
      const b0 = pal.facadeShade[2] + (pal.facadeLit[2] - pal.facadeShade[2]) * baseMix - goldenWarmth * dot * 8;
      const sideBias = isXFace ? 0.94 : 1.0;
      const nightTint = isDay ? 1.0 : 0.52;
      return `rgb(${clamp(Math.round(r0 * sideBias * nightTint), 18, 255)},${clamp(Math.round(g0 * sideBias * nightTint), 22, 255)},${clamp(Math.round(b0 * sideBias * (isDay ? 1 : 0.7)), 30, 255)})`;
    };

    const xWallFill = shadeColor(xFaceDot, true);
    const yWallFill = shadeColor(yFaceDot, false);
    const isPlanView = proj.tilt > 0.96;

    for (let y = yStart; y !== yEnd; y += yStep) {
      for (let x = xStart; x !== xEnd; x += xStep) {
        const idx = y * nx + x;
        const h = buildingHeight[idx];

        if (h > 0) {
          this._drawBuildingCell(
            ctx,
            solver,
            proj,
            x,
            y,
            h,
            roofType[idx],
            frontDx,
            frontDy,
            xWallFill,
            yWallFill,
            roofDot,
            nightLit,
            isPlanView
          );
          // Render elevated wind ribbons (15m/35m slices) & rooftop rising thermal plumes above this roof
          if (streamField) {
            this._drawCellStreamlines(ctx, idx, proj, h);
          }
          if (plumeField) {
            this._drawCellPlumes(ctx, idx, proj, h);
          }
          continue;
        }

        // Open street elements: evaporative mist puffs, oak trees, shade sails, streamlines, plumes, AQI & mist wisps
        if (groundType[idx] === GROUND.WATER_PLAZA && (x + y) % 3 === 0) {
          this._drawWaterMist(ctx, solver, proj, x + 0.5, y + 0.5, idx);
        }

        const cType = canopyType[idx];
        if (cType === CANOPY.OAK_TREE) {
          this._drawOakTree(ctx, solver, proj, x + 0.5, y + 0.5, idx, isDay, goldenWarmth);
        } else if (cType === CANOPY.SHADE_SAIL) {
          this._drawShadeSail(ctx, solver, proj, x, y, isDay, goldenWarmth);
        }

        if (streamField) {
          this._drawCellStreamlines(ctx, idx, proj);
        }
        if (plumeField) {
          this._drawCellPlumes(ctx, idx, proj, 0);
        }
        if (wispField) {
          this._drawCellWisps(ctx, idx, proj);
        }
        if (mistField) {
          this._drawCellMistWisps(ctx, idx, proj);
        }
      }
    }
  }

  _drawBuildingCell(
    ctx,
    solver,
    proj,
    x,
    y,
    h,
    rType,
    frontDx,
    frontDy,
    xWallFill,
    yWallFill,
    roofDot,
    nightLit,
    isPlanView
  ) {
    const { nx, ny, buildingHeight } = solver;
    const idx = y * nx + x;

    // Neighbor heights on front-facing edges for seamless setback & shared-wall culling
    const nxIdx = x + frontDx >= 0 && x + frontDx < nx ? y * nx + (x + frontDx) : -1;
    const nyIdx = y + frontDy >= 0 && y + frontDy < ny ? (y + frontDy) * nx + x : -1;
    const hNeighborX = nxIdx >= 0 ? buildingHeight[nxIdx] : 0;
    const hNeighborY = nyIdx >= 0 ? buildingHeight[nyIdx] : 0;

    // 4 rooftop corners
    const t00 = this.project(x, y, h, proj);
    const t10 = this.project(x + 1, y, h, proj);
    const t11 = this.project(x + 1, y + 1, h, proj);
    const t01 = this.project(x, y + 1, h, proj);

    if (!isPlanView) {
      // Visible X-facing vertical facade
      if (h > hNeighborX) {
        const xEdge = frontDx > 0 ? x + 1 : x;
        const topA = frontDx > 0 ? t10 : t00;
        const topB = frontDx > 0 ? t11 : t01;
        const botA = this.project(xEdge, y, hNeighborX, proj);
        const botB = this.project(xEdge, y + 1, hNeighborX, proj);

        ctx.fillStyle = xWallFill;
        ctx.beginPath();
        ctx.moveTo(topA[0], topA[1]);
        ctx.lineTo(topB[0], topB[1]);
        ctx.lineTo(botB[0], botB[1]);
        ctx.lineTo(botA[0], botA[1]);
        ctx.closePath();
        ctx.fill();

        this._drawFacadeWindows(ctx, xEdge, y, xEdge, y + 1, hNeighborX, h, proj, nightLit, (x * 13 + y * 7) & 31);
      }

      // Visible Y-facing vertical facade
      if (h > hNeighborY) {
        const yEdge = frontDy > 0 ? y + 1 : y;
        const topA = frontDy > 0 ? t01 : t00;
        const topB = frontDy > 0 ? t11 : t10;
        const botA = this.project(x, yEdge, hNeighborY, proj);
        const botB = this.project(x + 1, yEdge, hNeighborY, proj);

        ctx.fillStyle = yWallFill;
        ctx.beginPath();
        ctx.moveTo(topA[0], topA[1]);
        ctx.lineTo(topB[0], topB[1]);
        ctx.lineTo(botB[0], botB[1]);
        ctx.lineTo(botA[0], botA[1]);
        ctx.closePath();
        ctx.fill();

        this._drawFacadeWindows(ctx, x, yEdge, x + 1, yEdge, hNeighborY, h, proj, nightLit, (x * 19 + y * 11) & 31);
      }
    }

    // Rooftop surface (Living Green Roof vs Architectural Roof with subtle thermal/wind signature)
    if (rType === ROOF.GREEN_ROOF) {
      const shade = 1.0 - solver.shadow[idx] * 0.3;
      const gR = Math.round((46 + 26 * roofDot) * shade);
      const gG = Math.round((132 + 54 * roofDot) * shade);
      const gB = Math.round((66 + 24 * roofDot) * shade);
      ctx.fillStyle = `rgb(${gR},${gG},${gB})`;
    } else {
      const base = this.palette.roofBase;
      const shade = 1.0 - solver.shadow[idx] * 0.34;
      let r = base[0] * (0.48 + 0.58 * roofDot) * shade;
      let g = base[1] * (0.48 + 0.58 * roofDot) * shade;
      let b = base[2] * (0.50 + 0.54 * roofDot) * shade;

      // In Surface Temp mode, show rooftop thermal heat clearly!
      if (this.options.layer === 'surface') {
        const heat = sampleColormap(SURF_STOPS, solver.surfaceTemp[idx]);
        r = r * 0.42 + heat[0] * 0.58;
        g = g * 0.42 + heat[1] * 0.58;
        b = b * 0.42 + heat[2] * 0.58;
      } else if (this.options.layer === 'wind' && this.options.altitude !== 'street') {
        const altSpec = ALTITUDE_LAYERS[this.options.altitude];
        if (altSpec && h <= altSpec.obstacleCutoffM) {
          const wSpd = this.options.altitude === 'roof' ? solver.speedRoof[idx] : solver.speedMid[idx];
          const wCol = sampleColormap(WIND_STOPS, wSpd);
          r = r * 0.35 + wCol[0] * 0.65;
          g = g * 0.35 + wCol[1] * 0.65;
          b = b * 0.35 + wCol[2] * 0.65;
        }
      }
      ctx.fillStyle = `rgb(${clamp(Math.round(r), 20, 255)},${clamp(Math.round(g), 24, 255)},${clamp(Math.round(b), 30, 255)})`;
    }

    ctx.beginPath();
    ctx.moveTo(t00[0], t00[1]);
    ctx.lineTo(t10[0], t10[1]);
    ctx.lineTo(t11[0], t11[1]);
    ctx.lineTo(t01[0], t01[1]);
    ctx.closePath();
    ctx.fill();

    // Subtle green roof organic shrub dapples
    if (rType === ROOF.GREEN_ROOF && proj.scale > 5) {
      const cx = (t00[0] + t11[0]) * 0.5;
      const cy = (t00[1] + t11[1]) * 0.5;
      ctx.fillStyle = 'rgba(134, 239, 172, 0.36)';
      ctx.beginPath();
      ctx.arc(cx - proj.scale * 0.14, cy - proj.scale * 0.08, Math.max(1.5, proj.scale * 0.24), 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp outer parapet rim highlight only on exposed roof edges
    const drawRim = (a, b, cond, color) => {
      if (!cond) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    };
    const rimCol = rType === ROOF.GREEN_ROOF ? 'rgba(167, 243, 208, 0.48)' : 'rgba(226, 238, 255, 0.24)';
    drawRim(t00, t10, y === 0 || buildingHeight[idx - nx] < h, rimCol);
    drawRim(t10, t11, x === nx - 1 || buildingHeight[idx + 1] < h, rimCol);
    drawRim(t11, t01, y === ny - 1 || buildingHeight[idx + nx] < h, rimCol);
    drawRim(t01, t00, x === 0 || buildingHeight[idx - 1] < h, rimCol);
  }

  /**
   * Subtle architectural floor bands & warm dusk/night glowing skyscraper windows.
   */
  _drawFacadeWindows(ctx, x0, y0, x1, y1, zBot, zTop, proj, nightLit, seed) {
    if (proj.scale < 5.2 || zTop - zBot < 8) return;
    const floorStep = 6.0;
    const startZ = Math.ceil((zBot + 2.5) / floorStep) * floorStep;

    ctx.lineWidth = Math.max(0.8, proj.scale * 0.11);
    let fIdx = 0;
    for (let z = startZ; z < zTop - 2.0; z += floorStep) {
      fIdx++;
      const a = this.project(x0 + (x1 - x0) * 0.14, y0 + (y1 - y0) * 0.14, z, proj);
      const b = this.project(x0 + (x1 - x0) * 0.86, y0 + (y1 - y0) * 0.86, z, proj);

      const litHash = ((seed + fIdx * 17) * 29) & 7;
      if (nightLit > 0.18 && litHash < 4) {
        ctx.strokeStyle = `rgba(255, 214, 128, ${(0.35 + nightLit * 0.55).toFixed(2)})`;
      } else {
        ctx.strokeStyle = `rgba(${this.palette.windowTint[0]}, ${this.palette.windowTint[1]}, ${this.palette.windowTint[2]}, 0.32)`;
      }
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
  }

  /**
   * Volumetric wind-swaying Mature Oak Tree canopy with trunk, soft contact shadow, and sunlit crown.
   */
  _drawOakTree(ctx, solver, proj, gx, gy, idx, isDay, goldenWarmth) {
    const u = solver.uPhys[idx];
    const v = solver.vPhys[idx];
    const swayAmt = clamp(Math.hypot(u, v) * 0.035, 0.02, 0.22);
    const swayPhase = Math.sin(this.timeSec * 2.6 + gx * 0.9 + gy * 1.1);
    const dxSway = swayPhase * swayAmt * (u >= 0 ? 1 : -1) * 0.6;
    const dySway = swayPhase * swayAmt * 0.4;

    const base = this.project(gx, gy, 0, proj);
    const crownBase = this.project(gx + dxSway * 0.5, gy + dySway * 0.5, 4.6, proj);
    const crownCenter = this.project(gx + dxSway, gy + dySway, 8.8, proj);
    const rPx = Math.max(3.2, proj.scale * 0.72);

    // Ground contact shadow
    ctx.fillStyle = 'rgba(4, 14, 18, 0.34)';
    ctx.beginPath();
    ctx.ellipse(base[0], base[1], rPx * 0.88, rPx * 0.55 * proj.tilt + 1.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Trunk (visible in isometric view)
    if (proj.tilt < 0.92) {
      ctx.strokeStyle = '#5c4033';
      ctx.lineWidth = Math.max(1.4, proj.scale * 0.18);
      ctx.beginPath();
      ctx.moveTo(base[0], base[1]);
      ctx.lineTo(crownBase[0], crownBase[1]);
      ctx.stroke();
    }

    // Multi-lobe oak foliage crown
    const shadeMul = isDay ? 1.0 : 0.56;
    // Deep shadow underside lobe
    ctx.fillStyle = `rgb(${Math.round(18 * shadeMul)}, ${Math.round(92 * shadeMul)}, ${Math.round(62 * shadeMul)})`;
    ctx.beginPath();
    ctx.arc(crownCenter[0], crownCenter[1] + rPx * 0.16, rPx * 0.96, 0, Math.PI * 2);
    ctx.fill();

    // Mid-canopy vibrant emerald foliage
    ctx.fillStyle = `rgb(${Math.round(34 * shadeMul)}, ${Math.round(148 * shadeMul)}, ${Math.round(92 * shadeMul)})`;
    ctx.beginPath();
    ctx.arc(crownCenter[0] - rPx * 0.12, crownCenter[1] - rPx * 0.06, rPx * 0.84, 0, Math.PI * 2);
    ctx.fill();

    // Sunlit crown highlight
    if (isDay) {
      const sunOffX = solver.solarPos.sunX * rPx * 0.25;
      const sunOffY = -rPx * 0.22;
      ctx.fillStyle = `rgba(${Math.round(118 + goldenWarmth * 60)}, ${Math.round(218 + goldenWarmth * 16)}, 118, 0.75)`;
      ctx.beginPath();
      ctx.arc(crownCenter[0] + sunOffX, crownCenter[1] + sunOffY, rPx * 0.46, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Architectural tensile Plaza Shade Sail with slender masts & glowing cream fabric canopy.
   */
  _drawShadeSail(ctx, solver, proj, x, y, isDay, goldenWarmth) {
    const h = 6.2;
    const p00 = this.project(x + 0.08, y + 0.08, h, proj);
    const p10 = this.project(x + 0.92, y + 0.08, h + 0.9, proj);
    const p11 = this.project(x + 0.92, y + 0.92, h, proj);
    const p01 = this.project(x + 0.08, y + 0.92, h + 0.9, proj);

    if (proj.tilt < 0.92) {
      const b00 = this.project(x + 0.08, y + 0.08, 0, proj);
      const b11 = this.project(x + 0.92, y + 0.92, 0, proj);
      ctx.strokeStyle = 'rgba(186, 198, 214, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(b00[0], b00[1]);
      ctx.lineTo(p00[0], p00[1]);
      ctx.moveTo(b11[0], b11[1]);
      ctx.lineTo(p11[0], p11[1]);
      ctx.stroke();
    }

    const r = isDay ? Math.round(244 + goldenWarmth * 10) : 112;
    const g = isDay ? Math.round(234 - goldenWarmth * 10) : 122;
    const b = isDay ? Math.round(210 - goldenWarmth * 22) : 142;

    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.88)`;
    ctx.beginPath();
    ctx.moveTo(p00[0], p00[1]);
    ctx.lineTo(p10[0], p10[1]);
    ctx.lineTo(p11[0], p11[1]);
    ctx.lineTo(p01[0], p01[1]);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.52)';
    ctx.lineWidth = 0.85;
    ctx.stroke();
  }

  /**
   * Soft downwind-drifting evaporative mist plume puffs above Water Plazas.
   */
  _drawWaterMist(ctx, solver, proj, gx, gy, idx) {
    const seed = this._mistSeeds[idx % this._mistSeeds.length];
    const cycle = (this.timeSec * 0.55 * seed.speed + seed.phase) % 1.0;
    const driftX = solver.uPhys[idx] * 0.22 * cycle;
    const driftY = solver.vPhys[idx] * 0.22 * cycle;
    const zH = 1.2 + cycle * 4.5;
    const [sx, sy] = this.project(gx + seed.offsetX + driftX, gy + seed.offsetY + driftY, zH, proj);
    const alpha = Math.sin(cycle * Math.PI) * 0.28;
    const r = Math.max(2.5, proj.scale * (0.42 + cycle * 0.55));

    const grad = ctx.createRadialGradient(sx, sy, 0.5, sx, sy, r);
    grad.addColorStop(0, `rgba(186, 246, 255, ${alpha.toFixed(3)})`);
    grad.addColorStop(1, 'rgba(56, 210, 245, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * Draw hundreds of silky glowing advected wind streamline ribbons curving around towers & eddies.
   */
  _drawStreamlines(ctx, solver, proj, streamField) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'lighter';

    const refWind = Math.max(solver.windSpeedMs, 2.0);

    for (let i = 0; i < streamField.particles.length; i++) {
      const p = streamField.particles[i];
      const tr = p.trail;
      const len = tr.length;
      if (len < 3) continue;

      const lifeFade = Math.sin(clamp(p.age / p.maxAge, 0, 1) * Math.PI);
      const venturiBoost = clamp(p.speed / (refWind * 1.32), 0, 1.35);

      // Color shifts from cool aqua breeze -> luminous cyan -> electric pale-gold in Venturi jets!
      let r;
      let g;
      let b;
      if (venturiBoost > 0.92) {
        const k = clamp((venturiBoost - 0.92) / 0.43, 0, 1);
        r = Math.round(92 + k * 163);
        g = Math.round(238 + k * 10);
        b = Math.round(252 - k * 82);
      } else {
        const k = clamp(venturiBoost / 0.92, 0, 1);
        r = Math.round(48 + k * 54);
        g = Math.round(186 + k * 56);
        b = Math.round(248);
      }

      // Draw ribbon in 3 tapered segments for buttery glowing head-to-tail fade
      const split1 = Math.floor(len * 0.38);
      const split2 = Math.floor(len * 0.72);
      const ranges = [
        [0, split1, 0.14, 1.0],
        [split1, split2, 0.34, 1.45],
        [split2, len - 1, 0.68, 2.0],
      ];

      for (const [aIdx, bIdx, alphaBase, widthPx] of ranges) {
        if (bIdx <= aIdx) continue;
        const alpha = alphaBase * lifeFade * (0.55 + 0.45 * Math.min(venturiBoost, 1));
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = widthPx;
        ctx.beginPath();
        for (let k = aIdx; k <= bIdx; k++) {
          const pt = tr[k];
          const [sx, sy] = this.project(pt[0], pt[1], p.z, proj);
          if (k === aIdx) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }

      // Bright leading spark head
      const head = tr[len - 1];
      const [hx, hy] = this.project(head[0], head[1], p.z, proj);
      ctx.fillStyle = `rgba(240, 252, 255, ${(0.65 * lifeFade).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(hx, hy, 1.35, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Draw sleek vertical divider line & grab handle for Split-Screen Comparison.
   */
  _drawSplitDivider(ctx, splitX) {
    ctx.save();
    ctx.strokeStyle = 'rgba(240, 248, 255, 0.85)';
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.7)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(splitX, 0);
    ctx.lineTo(splitX, this.height);
    ctx.stroke();

    // Circular drag handle at vertical center
    const cy = this.height * 0.5;
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(splitX, cy, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Left / right arrows inside handle
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.moveTo(splitX - 9, cy);
    ctx.lineTo(splitX - 4, cy - 5);
    ctx.lineTo(splitX - 4, cy + 5);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(splitX + 9, cy);
    ctx.lineTo(splitX + 4, cy - 5);
    ctx.lineTo(splitX + 4, cy + 5);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  /**
   * Render glowing elevated 3D pedestrian walkability ribbons:
   *  - Dashed amber/coral ribbon for Shortest (Hot) Path
   *  - Pulsing luminous emerald/cyan ribbon with gliding light pulses for Coolest (Shaded) Path
   *  - Floating 3D architectural Origin A & Destination B pins
   */
  _drawPedestrianRoutes(ctx, proj, routeBundle, updateHitPins = true) {
    const sScale = clamp(proj.scale / 9.5, 0.58, 1.2);
    const tracePolyline = (pts, zMeters) => {
      if (!pts || pts.length < 2) return null;
      const screenPts = new Array(pts.length);
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const sp = this.project(pts[i].x, pts[i].y, zMeters, proj);
        screenPts[i] = sp;
        if (i === 0) ctx.moveTo(sp[0], sp[1]);
        else ctx.lineTo(sp[0], sp[1]);
      }
      return screenPts;
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (routeBundle.reachable) {
      const shortPts = routeBundle.shortest?.smoothPoints;
      const coolPts = routeBundle.coolest?.smoothPoints;

      // 1. Subtle dark ground shadow traces so elevated ribbons pop clearly in 2.5D iso
      if (shortPts && shortPts.length >= 2) {
        tracePolyline(shortPts, 0.25);
        ctx.strokeStyle = 'rgba(4, 9, 18, 0.36)';
        ctx.lineWidth = 4.2 * sScale;
        ctx.setLineDash([7 * sScale, 6 * sScale]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (coolPts && coolPts.length >= 2) {
        tracePolyline(coolPts, 0.25);
        ctx.strokeStyle = 'rgba(4, 14, 22, 0.44)';
        ctx.lineWidth = 6.2 * sScale;
        ctx.stroke();
      }

      // 2. Shortest (Hot) Path — elevated dashed amber/coral ribbon (z = 2.6m)
      if (shortPts && shortPts.length >= 2) {
        const dashLen = 8.5 * sScale;
        const gapLen = 6.0 * sScale;
        const dashOffset = -(this.timeSec * 22 * sScale);

        // Soft warm amber outer glow
        tracePolyline(shortPts, 2.6);
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.28)';
        ctx.lineWidth = 6.6 * sScale;
        ctx.setLineDash([dashLen, gapLen]);
        ctx.lineDashOffset = dashOffset;
        ctx.stroke();

        // Crisp dashed amber-red core
        tracePolyline(shortPts, 2.6);
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.94)';
        ctx.lineWidth = 2.7 * sScale;
        ctx.setLineDash([dashLen, gapLen]);
        ctx.lineDashOffset = dashOffset;
        ctx.stroke();

        // Warm gold leading highlight
        tracePolyline(shortPts, 2.6);
        ctx.strokeStyle = 'rgba(253, 186, 116, 0.85)';
        ctx.lineWidth = 1.2 * sScale;
        ctx.setLineDash([dashLen * 0.48, gapLen + dashLen * 0.52]);
        ctx.lineDashOffset = dashOffset;
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }

      // 3. Coolest (Shaded) Path — luminous pulsing emerald/cyan ribbon (z = 3.6m)
      if (coolPts && coolPts.length >= 2) {
        const pulse = 0.76 + 0.24 * Math.sin(this.timeSec * 3.4);
        const startSp = this.project(coolPts[0].x, coolPts[0].y, 3.6, proj);
        const endSp = this.project(coolPts[coolPts.length - 1].x, coolPts[coolPts.length - 1].y, 3.6, proj);
        const ribbonGrad = ctx.createLinearGradient(startSp[0], startSp[1], endSp[0], endSp[1]);
        ribbonGrad.addColorStop(0, '#10b981');
        ribbonGrad.addColorStop(0.5, '#34d399');
        ribbonGrad.addColorStop(1, '#22d3ee');

        // Wide breathing volumetric emerald aura
        const coolScreen = tracePolyline(coolPts, 3.6);
        ctx.strokeStyle = `rgba(16, 185, 129, ${(0.24 * pulse).toFixed(3)})`;
        ctx.lineWidth = 11.0 * sScale;
        ctx.stroke();

        // Mid cyan-emerald neon halo
        tracePolyline(coolPts, 3.6);
        ctx.strokeStyle = `rgba(34, 211, 238, ${(0.40 * pulse).toFixed(3)})`;
        ctx.lineWidth = 6.0 * sScale;
        ctx.stroke();

        // Solid luminous gradient core
        tracePolyline(coolPts, 3.6);
        ctx.strokeStyle = ribbonGrad;
        ctx.lineWidth = 3.3 * sScale;
        ctx.stroke();

        // Bright mint-white center filament
        tracePolyline(coolPts, 3.6);
        ctx.strokeStyle = `rgba(236, 253, 245, ${(0.82 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.25 * sScale;
        ctx.stroke();

        // Animated gliding energy pulses + chevrons traveling A -> B
        if (coolScreen && coolScreen.length >= 2) {
          const cumLen = new Float64Array(coolScreen.length);
          let totalPx = 0;
          for (let i = 1; i < coolScreen.length; i++) {
            totalPx += Math.hypot(
              coolScreen[i][0] - coolScreen[i - 1][0],
              coolScreen[i][1] - coolScreen[i - 1][1]
            );
            cumLen[i] = totalPx;
          }
          if (totalPx > 14) {
            const numPulses = clamp(Math.round(totalPx / 72), 3, 7);
            for (let p = 0; p < numPulses; p++) {
              const t = (this.timeSec * 0.24 + p / numPulses) % 1.0;
              const targetD = t * totalPx;
              let seg = 1;
              while (seg < cumLen.length - 1 && cumLen[seg] < targetD) seg++;
              const prevD = cumLen[seg - 1];
              const segD = Math.max(cumLen[seg] - prevD, 1e-4);
              const frac = clamp((targetD - prevD) / segD, 0, 1);
              const a = coolScreen[seg - 1];
              const b = coolScreen[seg];
              const px = a[0] + (b[0] - a[0]) * frac;
              const py = a[1] + (b[1] - a[1]) * frac;
              const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);

              // Luminous spark halo
              const g = ctx.createRadialGradient(px, py, 0.5, px, py, 8.0 * sScale);
              g.addColorStop(0, 'rgba(240, 255, 250, 0.96)');
              g.addColorStop(0.42, 'rgba(52, 211, 153, 0.65)');
              g.addColorStop(1, 'rgba(34, 211, 238, 0)');
              ctx.fillStyle = g;
              ctx.beginPath();
              ctx.arc(px, py, 8.0 * sScale, 0, Math.PI * 2);
              ctx.fill();

              // Crisp forward chevron arrowhead
              const cSz = 4.6 * sScale;
              ctx.fillStyle = '#f0fdfa';
              ctx.beginPath();
              ctx.moveTo(px + Math.cos(ang) * cSz * 0.85, py + Math.sin(ang) * cSz * 0.85);
              ctx.lineTo(px - Math.cos(ang - 0.62) * cSz, py - Math.sin(ang - 0.62) * cSz);
              ctx.lineTo(px - Math.cos(ang + 0.62) * cSz, py - Math.sin(ang + 0.62) * cSz);
              ctx.closePath();
              ctx.fill();
            }
          }
        }
      }
    }

    // 4. Floating 3D Architectural Origin A & Destination B Markers
    if (routeBundle.start) {
      this._drawRoutePin(
        ctx,
        proj,
        routeBundle.start,
        'A',
        { ring: '#10b981', glow: 'rgba(16, 185, 129, 0.55)', core: '#a7f3d0' },
        this.hoveredPin === 'a' || this.draggingPin === 'a',
        updateHitPins ? 'a' : null
      );
    }
    if (routeBundle.end) {
      this._drawRoutePin(
        ctx,
        proj,
        routeBundle.end,
        'B',
        { ring: '#38bdf8', glow: 'rgba(56, 189, 248, 0.55)', core: '#bae6fd' },
        this.hoveredPin === 'b' || this.draggingPin === 'b',
        updateHitPins ? 'b' : null
      );
    }

    ctx.restore();
  }

  /**
   * Draw an elevated 3D architectural beacon marker (Origin A or Destination B) with ground pulse ring.
   */
  _drawRoutePin(ctx, proj, pt, label, colors, highlighted, storeKey) {
    const wx = pt.x + 0.5;
    const wy = pt.y + 0.5;
    const base = this.project(wx, wy, 0.35, proj);
    const pinZ = proj.tilt > 0.94 ? 1.5 : 15.5;
    const head = this.project(wx, wy, pinZ, proj);

    if (storeKey) {
      this.routeScreenPins[storeKey] = { base, head };
    }

    // Expanding ground beacon pulse ripple
    const rippleT = (this.timeSec * 0.7 + (label === 'B' ? 0.5 : 0)) % 1.0;
    const rippleRad = 0.55 + rippleT * 1.45;
    ctx.strokeStyle = colors.ring;
    ctx.globalAlpha = (1.0 - rippleT) * 0.65;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const [rx, ry] = this.project(wx + Math.cos(a) * rippleRad, wy + Math.sin(a) * rippleRad, 0.3, proj);
      if (i === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.stroke();
    ctx.globalAlpha = 1.0;

    // Ground contact anchor disc
    ctx.fillStyle = colors.ring;
    ctx.beginPath();
    ctx.arc(base[0], base[1], 3.4, 0, Math.PI * 2);
    ctx.fill();

    // Glowing vertical pylon stem (in 2.5D iso)
    if (proj.tilt <= 0.94) {
      const stemGrad = ctx.createLinearGradient(base[0], base[1], head[0], head[1]);
      stemGrad.addColorStop(0, colors.glow);
      stemGrad.addColorStop(1, colors.ring);
      ctx.strokeStyle = stemGrad;
      ctx.lineWidth = highlighted ? 2.6 : 2.0;
      ctx.beginPath();
      ctx.moveTo(base[0], base[1]);
      ctx.lineTo(head[0], head[1]);
      ctx.stroke();
    }

    // Floating circular marker badge
    const r = highlighted ? 13.5 : 11.5;
    const halo = ctx.createRadialGradient(head[0], head[1], r * 0.35, head[0], head[1], r * 2.1);
    halo.addColorStop(0, colors.glow);
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(head[0], head[1], r * 2.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#071120';
    ctx.beginPath();
    ctx.arc(head[0], head[1], r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = highlighted ? '#ffffff' : colors.ring;
    ctx.lineWidth = highlighted ? 2.6 : 2.2;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = `800 ${highlighted ? 12.5 : 11.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, head[0], head[1] + 0.5);
  }

  /**
   * Draw crisp projected brush / probe / pin-placement reticle on the ground or rooftop.
   */
  _drawBrushReticle(ctx, proj, ix, iy, solver) {
    const idx = iy * solver.nx + ix;
    const placingPin = this.routePlaceTarget;
    const zH = solver.buildingHeight[idx] > 0 ? solver.buildingHeight[idx] + 0.5 : 0.4;
    const rad = placingPin ? 0.85 : this.activeBrush === 'probe' ? 0.55 : this.brushRadius + 0.5;

    ctx.save();
    ctx.strokeStyle =
      placingPin === 'a'
        ? '#10b981'
        : placingPin === 'b'
        ? '#38bdf8'
        : this.activeBrush === 'probe'
        ? '#c084fc'
        : '#38bdf8';
    ctx.lineWidth = placingPin ? 2.2 : 1.8;
    ctx.beginPath();
    const segs = 28;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const [sx, sy] = this.project(ix + 0.5 + Math.cos(a) * rad, iy + 0.5 + Math.sin(a) * rad, zH, proj);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();

    // Inner center crosshair or A/B placement label
    const [cx, cy] = this.project(ix + 0.5, iy + 0.5, zH, proj);
    if (placingPin) {
      ctx.fillStyle = placingPin === 'a' ? '#34d399' : '#38bdf8';
      ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(placingPin.toUpperCase(), cx, cy);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
