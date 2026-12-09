/**
 * LightCone Cloud — 3D Planet Subsea Fiber, Relativistic Wavefront & Minkowski Spacetime Renderer
 */

import { CLOUD_REGIONS, LANDMASS_POLYGONS, REGION_MAP, SUBSEA_CABLES } from './world-network.js';
import { computeCablePolylinePoints } from './relativity-solver.js';

const RENDER_DEG2RAD = Math.PI / 180;

/**
 * Converts spherical (latDeg, lonDeg, radiusScale) to 3D Cartesian (x, y, z)
 */
export function latLonToVec3(latDeg, lonDeg, rScale = 1.0) {
  const lat = latDeg * RENDER_DEG2RAD;
  const lon = lonDeg * RENDER_DEG2RAD;
  const cosLat = Math.cos(lat);
  return {
    x: rScale * cosLat * Math.sin(lon),
    y: rScale * Math.sin(lat),
    z: rScale * cosLat * Math.cos(lon),
  };
}

/**
 * Rotates a 3D point by camera yaw (-camLon) and pitch (-camLat) and projects orthographically + subtle perspective.
 */
export function projectPoint3D(pt, camLatDeg, camLonDeg, cx, cy, globeRadiusPx) {
  const yaw = -camLonDeg * RENDER_DEG2RAD;
  const pitch = camLatDeg * RENDER_DEG2RAD;

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = pt.x * cosY + pt.z * sinY;
  const z1 = -pt.x * sinY + pt.z * cosY;
  const y1 = pt.y;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const y2 = y1 * cosP - z1 * sinP;
  const z2 = y1 * sinP + z1 * cosP;

  // Subtle perspective enhancement while preserving clean spherical silhouette
  const persp = 1 / (1 - z2 * 0.14);
  return {
    sx: cx + x1 * globeRadiusPx * persp,
    sy: cy - y2 * globeRadiusPx * persp,
    depth: z2,
    visible: z2 >= -0.06,
  };
}

/**
 * Densifies a polyline of [lat, lon] waypoints via spherical linear interpolation (SLERP)
 * so cables hug the 3D sphere smoothly without chord clipping through Earth's crust.
 */
function densifyCableArc(waypoints, maxStepDeg = 4.0, rScale = 1.004) {
  const pts3d = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [lat1, lon1] = waypoints[i];
    const [lat2, lon2] = waypoints[i + 1];
    const v1 = latLonToVec3(lat1, lon1, 1);
    const v2 = latLonToVec3(lat2, lon2, 1);
    const dot = Math.max(-1, Math.min(1, v1.x * v2.x + v1.y * v2.y + v1.z * v2.z));
    const omega = Math.acos(dot);
    const steps = Math.max(2, Math.ceil((omega / RENDER_DEG2RAD) / maxStepDeg));
    const sinOmega = Math.sin(omega);

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      let x;
      let y;
      let z;
      if (sinOmega < 1e-5) {
        x = v1.x + (v2.x - v1.x) * t;
        y = v1.y + (v2.y - v1.y) * t;
        z = v1.z + (v2.z - v1.z) * t;
      } else {
        const a = Math.sin((1 - t) * omega) / sinOmega;
        const b = Math.sin(t * omega) / sinOmega;
        x = a * v1.x + b * v2.x;
        y = a * v1.y + b * v2.y;
        z = a * v1.z + b * v2.z;
      }
      const len = Math.hypot(x, y, z) || 1;
      pts3d.push({ x: (x / len) * rScale, y: (y / len) * rScale, z: (z / len) * rScale });
    }
  }
  const last = waypoints[waypoints.length - 1];
  pts3d.push(latLonToVec3(last[0], last[1], rScale));
  return pts3d;
}

export class LightConeGlobeRenderer {
  constructor(canvas, minkowskiCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minkowskiCanvas = minkowskiCanvas;
    this.mCtx = minkowskiCanvas ? minkowskiCanvas.getContext('2d') : null;

    this.width = 1280;
    this.height = 800;
    this.dpr = 1;

    // Precompute densified 3D cable splines
    this.cableSplines = new Map();
    for (const cable of SUBSEA_CABLES) {
      const raw = computeCablePolylinePoints(cable);
      this.cableSplines.set(cable.id, densifyCableArc(raw, 3.5, cable.isSubsea ? 1.004 : 1.006));
    }

    // Precompute deterministic starfield
    this.stars = [];
    let seed = 42197;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 160; i++) {
      this.stars.push({
        nx: rand(),
        ny: rand(),
        r: 0.5 + rand() * 1.25,
        alpha: 0.14 + rand() * 0.45,
      });
    }

    // Hit-test cache updated each frame
    this.screenRegions = [];
    this.screenCables = [];
  }

  resize() {
    if (typeof window === 'undefined') return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(320, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);

    if (this.minkowskiCanvas) {
      const mRect = this.minkowskiCanvas.getBoundingClientRect();
      if (mRect.width > 10 && mRect.height > 10) {
        this.minkowskiCanvas.width = Math.floor(mRect.width * this.dpr);
        this.minkowskiCanvas.height = Math.floor(mRect.height * this.dpr);
      }
    }
  }

  render(state, spacetime, nowSec) {
    const ctx = this.ctx;
    if (!ctx) return;
    const W = this.width;
    const H = this.height;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Deep Obsidian Space Backdrop
    const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.48, 40, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    bgGrad.addColorStop(0, '#0c1527');
    bgGrad.addColorStop(0.55, '#070b14');
    bgGrad.addColorStop(1, '#04060c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    for (const st of this.stars) {
      const twinkle = 0.78 + 0.22 * Math.sin(nowSec * 1.4 + st.nx * 30);
      ctx.fillStyle = `rgba(203, 213, 225, ${(st.alpha * twinkle).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(st.nx * W, st.ny * H, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    const cx = W * (W > 1100 ? 0.49 : 0.5);
    const cy = H * 0.50;
    const baseR = Math.min(W, H) * 0.36 * state.cameraZoom;
    const camLat = state.cameraLat;
    const camLon = state.cameraLon;

    // 2. Atmospheric Limb Halo
    const halo = ctx.createRadialGradient(cx, cy, baseR * 0.88, cx, cy, baseR * 1.18);
    halo.addColorStop(0, 'rgba(16, 185, 129, 0.0)');
    halo.addColorStop(0.55, 'rgba(56, 189, 248, 0.13)');
    halo.addColorStop(0.82, 'rgba(16, 185, 129, 0.06)');
    halo.addColorStop(1, 'rgba(7, 11, 20, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR * 1.18, 0, Math.PI * 2);
    ctx.fill();

    // 3. Planetary Ocean Sphere
    const sphereGrad = ctx.createRadialGradient(
      cx - baseR * 0.28,
      cy - baseR * 0.3,
      baseR * 0.08,
      cx,
      cy,
      baseR
    );
    sphereGrad.addColorStop(0, '#132038');
    sphereGrad.addColorStop(0.62, '#0a1222');
    sphereGrad.addColorStop(1, '#050913');
    ctx.fillStyle = sphereGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Clip inner spherical surface features cleanly to planet silhouette
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
    ctx.clip();

    // 4. Subtle Spherical Lat/Lon Graticules (Front Hemisphere)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
    ctx.lineWidth = 0.8;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      let started = false;
      for (let lon = -180; lon <= 180; lon += 6) {
        const p = projectPoint3D(latLonToVec3(lat, lon, 1), camLat, camLon, cx, cy, baseR);
        if (p.depth > 0) {
          if (!started) {
            ctx.moveTo(p.sx, p.sy);
            started = true;
          } else {
            ctx.lineTo(p.sx, p.sy);
          }
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }
    for (let lon = -150; lon <= 180; lon += 30) {
      ctx.beginPath();
      let started = false;
      for (let lat = -80; lat <= 80; lat += 6) {
        const p = projectPoint3D(latLonToVec3(lat, lon, 1), camLat, camLon, cx, cy, baseR);
        if (p.depth > 0) {
          if (!started) {
            ctx.moveTo(p.sx, p.sy);
            started = true;
          } else {
            ctx.lineTo(p.sx, p.sy);
          }
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }

    // 5. Vector Continents
    for (const poly of LANDMASS_POLYGONS) {
      const projected = poly.map(([lat, lon]) =>
        projectPoint3D(latLonToVec3(lat, lon, 1.001), camLat, camLon, cx, cy, baseR)
      );
      const anyFront = projected.some((p) => p.depth > -0.1);
      if (!anyFront) continue;

      ctx.beginPath();
      let penDown = false;
      for (const p of projected) {
        if (p.depth > -0.18) {
          if (!penDown) {
            ctx.moveTo(p.sx, p.sy);
            penDown = true;
          } else {
            ctx.lineTo(p.sx, p.sy);
          }
        }
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(22, 34, 56, 0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(71, 102, 145, 0.52)';
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }

    // 6. Expanding Relativistic Spherical Light-Cone Wavefronts!
    this._renderSphericalWavefronts(ctx, state, spacetime, nowSec, camLat, camLon, cx, cy, baseR);

    ctx.restore(); // release sphere clip so LEO orbital lasers at 1.086 R can arc above Earth's limb!

    // 7. Subsea & Terrestrial Optical Fiber Cables + Animated Relativistic Photon Pulses
    this.screenCables = [];
    const activeCableSet = new Set(spacetime.activeCableIds);
    const mediumSpeedFactor = spacetime.medium.velocityKmPerMs / 204.19;

    for (const cable of SUBSEA_CABLES) {
      const spline = this.cableSplines.get(cable.id) || [];
      const isSevered = state.severedCableIds.has(cable.id);
      const isHot = activeCableSet.has(cable.id);
      const isHovered = state.hoveredCableId === cable.id;

      const projPts = spline.map((v) => projectPoint3D(v, camLat, camLon, cx, cy, baseR));

      // Draw faint ghost on back hemisphere + crisp luminous arc on front hemisphere
      ctx.beginPath();
      let started = false;
      const hitSegments = [];
      for (let i = 0; i < projPts.length; i++) {
        const p = projPts[i];
        if (p.depth >= -0.03) {
          if (!started) {
            ctx.moveTo(p.sx, p.sy);
            started = true;
          } else {
            ctx.lineTo(p.sx, p.sy);
            hitSegments.push([projPts[i - 1].sx, projPts[i - 1].sy, p.sx, p.sy]);
          }
        } else {
          started = false;
        }
      }

      if (hitSegments.length > 0) {
        this.screenCables.push({ id: cable.id, cable, segments: hitSegments });
      }

      if (isSevered) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = isHovered ? '#fda4af' : '#f43f5e';
        ctx.lineWidth = isHovered ? 3.2 : 2.3;
        ctx.stroke();
        ctx.restore();

        // Draw animated crimson fault spark at cable midpoint!
        const mid = projPts[Math.floor(projPts.length / 2)];
        if (mid && mid.depth > 0) {
          const sparkR = 5 + 2.2 * Math.sin(nowSec * 9);
          ctx.fillStyle = 'rgba(244, 63, 94, 0.28)';
          ctx.beginPath();
          ctx.arc(mid.sx, mid.sy, sparkR + 4, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = '#fda4af';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(mid.sx - 4.5, mid.sy - 4.5);
          ctx.lineTo(mid.sx + 4.5, mid.sy + 4.5);
          ctx.moveTo(mid.sx + 4.5, mid.sy - 4.5);
          ctx.lineTo(mid.sx - 4.5, mid.sy + 4.5);
          ctx.stroke();
        }
      } else {
        const color = isHovered
          ? '#f8fafc'
          : isHot
            ? spacetime.medium.color
            : 'rgba(100, 116, 139, 0.36)';
        ctx.strokeStyle = color;
        ctx.lineWidth = isHovered ? 3.2 : isHot ? 2.2 : 1.15;
        ctx.stroke();

        // Travelling photon packets on active quorum/client cables!
        if (isHot && projPts.length > 3) {
          for (let k = 0; k < 2; k++) {
            const phase = ((nowSec * 0.55 * mediumSpeedFactor + k * 0.5) % 1 + 1) % 1;
            const idx = Math.min(projPts.length - 1, Math.floor(phase * projPts.length));
            const pt = projPts[idx];
            if (pt && pt.depth > 0) {
              ctx.fillStyle = '#ffffff';
              ctx.beginPath();
              ctx.arc(pt.sx, pt.sy, 2.7, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = isHot ? 'rgba(56, 189, 248, 0.36)' : 'rgba(16, 185, 129, 0.3)';
              ctx.beginPath();
              ctx.arc(pt.sx, pt.sy, 6.5, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    }

    // 8. LEO Orbital Laser Mesh Arcs (550 km altitude = 1.086 R above Earth's surface!)
    if (spacetime.medium.id === 'LEO_LASER_ISL' || state.leoFallbackEnabled) {
      this._renderLeoOrbitalArcs(ctx, spacetime, nowSec, camLat, camLon, cx, cy, baseR);
    }

    // 9. Cloud Datacenter Nodes, Quorum Badges & Leader Crown
    this.screenRegions = [];
    const activeSet = new Set(spacetime.activeRegionIds);
    const quorumReplicas = new Set(
      spacetime.replicaWavefronts
        .slice(0, spacetime.requiredAcks)
        .filter((w) => w.reachable)
        .map((w) => w.regionId)
    );

    for (const reg of CLOUD_REGIONS) {
      const p = projectPoint3D(latLonToVec3(reg.lat, reg.lon, 1.008), camLat, camLon, cx, cy, baseR);
      if (p.depth < -0.02) continue;

      const isActive = activeSet.has(reg.id);
      const isLeader = reg.id === spacetime.leaderRegionId;
      const inQuorum = quorumReplicas.has(reg.id);
      const isHovered = state.hoveredRegionId === reg.id;

      this.screenRegions.push({ id: reg.id, region: reg, sx: p.sx, sy: p.sy, depth: p.depth });

      if (isActive) {
        const pulse = 1 + 0.18 * Math.sin(nowSec * 4.2 + reg.lon);
        const haloColor = isLeader
          ? 'rgba(250, 204, 21, 0.28)'
          : inQuorum
            ? 'rgba(16, 185, 129, 0.26)'
            : 'rgba(56, 189, 248, 0.22)';
        ctx.fillStyle = haloColor;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, (isLeader ? 15 : 11) * pulse, 0, Math.PI * 2);
        ctx.fill();
      }

      const nodeR = isLeader ? 7.2 : isActive ? 5.6 : isHovered ? 4.8 : 3.4;
      ctx.fillStyle = isLeader
        ? '#facc15'
        : isActive
          ? inQuorum
            ? '#10b981'
            : '#38bdf8'
          : isHovered
            ? '#e2e8f0'
            : '#64748b';
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, nodeR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#050811';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (isActive || isHovered) {
        ctx.font = isLeader
          ? '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace'
          : '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const label = isLeader ? `★ ${reg.city}` : reg.city;
        const tw = ctx.measureText(label).width;
        const lx = p.sx + 10;
        const ly = p.sy - 8;

        ctx.fillStyle = 'rgba(7, 11, 20, 0.82)';
        ctx.fillRect(lx - 4, ly - 10, tw + 8, 15);
        ctx.strokeStyle = isLeader ? 'rgba(250, 204, 21, 0.55)' : 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(lx - 4, ly - 10, tw + 8, 15);

        ctx.fillStyle = isLeader ? '#fef08a' : '#f1f5f9';
        ctx.fillText(label, lx, ly + 1);
      }
    }

    ctx.restore();

    // 10. Render Minkowski Spacetime Light-Cone Drawer if visible
    if (state.showMinkowski && this.mCtx) {
      this._renderMinkowskiCanvas(spacetime, state, nowSec);
    }
  }

  _renderSphericalWavefronts(ctx, state, spacetime, nowSec, camLat, camLon, cx, cy, baseR) {
    const leader = REGION_MAP[spacetime.leaderRegionId];
    if (!leader) return;

    // Continuous subtle periodic pulse + user-triggered burst pulse
    const elapsedMs = state.pulseStartTimeSec
      ? (nowSec - state.pulseStartTimeSec) * 95 // 95 simulated ms per wall-clock sec for dramatic speed-of-light inspection!
      : ((nowSec * 72) % 240);

    if (elapsedMs > 280) return;

    const radiusKm = elapsedMs * spacetime.medium.velocityKmPerMs;
    const angularRad = radiusKm / 6371.0;
    if (angularRad <= 0.01 || angularRad >= Math.PI) return;

    // Build orthonormal tangent basis around leader unit vector on sphere
    const n = latLonToVec3(leader.lat, leader.lon, 1);
    let ux = -n.z;
    let uy = 0;
    let uz = n.x;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen;
    uy /= uLen;
    uz /= uLen;
    const vx = n.y * uz - n.z * uy;
    const vy = n.z * ux - n.x * uz;
    const vz = n.x * uy - n.y * ux;

    const cosA = Math.cos(angularRad);
    const sinA = Math.sin(angularRad);
    const isCommitted =
      spacetime.hasQuorum && elapsedMs >= spacetime.coordinatorCommitMs * 0.5;

    ctx.beginPath();
    let started = false;
    for (let deg = 0; deg <= 360; deg += 5) {
      const th = deg * RENDER_DEG2RAD;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const pt = {
        x: cosA * n.x + sinA * (c * ux + s * vx),
        y: cosA * n.y + sinA * (c * uy + s * vy),
        z: cosA * n.z + sinA * (c * uz + s * vz),
      };
      const proj = projectPoint3D(pt, camLat, camLon, cx, cy, baseR);
      if (proj.depth > 0) {
        if (!started) {
          ctx.moveTo(proj.sx, proj.sy);
          started = true;
        } else {
          ctx.lineTo(proj.sx, proj.sy);
        }
      } else {
        started = false;
      }
    }

    const fade = Math.max(0, 1 - elapsedMs / 280);
    ctx.strokeStyle = isCommitted
      ? `rgba(250, 204, 21, ${(0.75 * fade).toFixed(3)})`
      : `rgba(16, 185, 129, ${(0.72 * fade).toFixed(3)})`;
    ctx.lineWidth = isCommitted ? 2.4 : 1.9;
    ctx.stroke();
  }

  _renderLeoOrbitalArcs(ctx, spacetime, nowSec, camLat, camLon, cx, cy, baseR) {
    const leaderId = spacetime.leaderRegionId;
    for (const wf of spacetime.replicaWavefronts) {
      if (wf.isLeader || (!wf.usesLeo && spacetime.medium.id !== 'LEO_LASER_ISL')) continue;
      const fromReg = REGION_MAP[leaderId];
      const toReg = REGION_MAP[wf.regionId];
      if (!fromReg || !toReg) continue;

      const leoSpline = densifyCableArc(
        [[fromReg.lat, fromReg.lon], [toReg.lat, toReg.lon]],
        4.0,
        1.086 // 550 km orbital shell!
      );
      const proj = leoSpline.map((v) => projectPoint3D(v, camLat, camLon, cx, cy, baseR));
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.78)';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      let down = false;
      for (const p of proj) {
        if (p.depth > -0.12) {
          if (!down) {
            ctx.moveTo(p.sx, p.sy);
            down = true;
          } else {
            ctx.lineTo(p.sx, p.sy);
          }
        } else {
          down = false;
        }
      }
      ctx.stroke();
      ctx.restore();

      const idx = Math.floor(((nowSec * 0.85) % 1) * proj.length);
      const sat = proj[idx];
      if (sat && sat.depth > -0.05) {
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(sat.sx, sat.sy, 3.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _renderMinkowskiCanvas(spacetime, state, nowSec) {
    const canvas = this.minkowskiCanvas;
    const ctx = this.mCtx;
    const W = canvas.width / this.dpr;
    const H = canvas.height / this.dpr;
    if (W < 40 || H < 40) return;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, W, H);

    const mk = spacetime.minkowskiEvents;
    const padL = 48;
    const padR = 20;
    const padT = 22;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const cx = padL + plotW * 0.5;
    const botY = padT + plotH;

    const xScale = (plotW * 0.46) / Math.max(1, mk.maxAbsXKm);
    const yOfT = (t) => botY - Math.min(1, Math.max(0, t / mk.maxTimeMs)) * plotH;

    // Light-cone causal region
    const coneDx = Math.min(plotW * 0.48, spacetime.medium.velocityKmPerMs * mk.maxTimeMs * xScale);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.09)';
    ctx.beginPath();
    ctx.moveTo(cx, botY);
    ctx.lineTo(cx - coneDx, padT);
    ctx.lineTo(cx + coneDx, padT);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // TrueTime 2ε Uncertainty Band
    if (mk.epsilonMs > 0) {
      const bandTop = yOfT(mk.epsilonMs * 2);
      ctx.fillStyle = mk.hasTrueTimeShield
        ? 'rgba(56, 189, 248, 0.14)'
        : 'rgba(244, 63, 94, 0.14)';
      ctx.fillRect(padL, bandTop, plotW, botY - bandTop);
      ctx.font = '600 9.5px ui-monospace, monospace';
      ctx.fillStyle = mk.hasTrueTimeShield ? '#7dd3fc' : '#fda4af';
      ctx.fillText(
        mk.hasTrueTimeShield
          ? `TrueTime 2ε Shield (${(mk.epsilonMs * 2).toFixed(1)} ms)`
          : `Unshielded Clock Skew ±${mk.epsilonMs.toFixed(1)} ms`,
        padL + 6,
        bandTop - 4
      );
    }

    // Time ticks
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = '#64748b';
    for (const frac of [0, 0.5, 1]) {
      const tVal = mk.maxTimeMs * frac;
      const y = yOfT(tVal);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(tVal)}ms`, 6, y + 3);
    }

    // Worldlines & photon rays
    const sortedByX = [...mk.worldlines].sort((a, b) => a.xKm - b.xKm);
    let lastLabelRight = -999;
    for (const wl of sortedByX) {
      const wx = cx + wl.xKm * xScale;
      const col = wl.isLeader ? '#facc15' : wl.inQuorum ? '#38bdf8' : '#64748b';
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(wx, botY);
      ctx.lineTo(wx, padT);
      ctx.stroke();
      ctx.restore();

      const shortCode = wl.regionId.split('-').slice(0, 2).join('-');
      ctx.font = '600 9.5px ui-monospace, monospace';
      const tw = ctx.measureText(shortCode).width;
      if (wx - tw * 0.5 > lastLabelRight + 6) {
        ctx.fillStyle = col;
        ctx.fillText(shortCode, wx - tw * 0.5, botY + 15);
        lastLabelRight = wx + tw * 0.5;
      }

      if (wl.reachable && !wl.isLeader && Number.isFinite(wl.tArriveMs)) {
        const ya = yOfT(wl.tArriveMs);
        const yr = yOfT(wl.tAckLeaderMs);
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx, botY);
        ctx.lineTo(wx, ya);
        ctx.stroke();

        ctx.strokeStyle = wl.inQuorum ? '#38bdf8' : 'rgba(100, 116, 139, 0.55)';
        ctx.lineWidth = wl.inQuorum ? 1.6 : 1.0;
        ctx.beginPath();
        ctx.moveTo(wx, ya);
        ctx.lineTo(cx, yr);
        ctx.stroke();
      }
    }

    // Quorum Commit Horizon
    if (Number.isFinite(mk.commitTimeMs)) {
      const yc = yOfT(mk.commitTimeMs);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(padL, yc);
      ctx.lineTo(padL + plotW, yc);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#fef08a';
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.fillText(`COMMIT HORIZON ${mk.commitTimeMs.toFixed(1)} ms`, padL + 6, Math.max(padT + 10, yc - 5));
    }

    // Animated time sweep bar
    const animT = ((nowSec * 65) % mk.maxTimeMs);
    const yaSweep = yOfT(animT);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yaSweep);
    ctx.lineTo(padL + plotW, yaSweep);
    ctx.stroke();

    ctx.restore();
  }

  hitTest(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // Check regions first (14px radius)
    let bestReg = null;
    let bestRegDist = 16;
    for (const r of this.screenRegions) {
      const d = Math.hypot(x - r.sx, y - r.sy);
      if (d < bestRegDist) {
        bestRegDist = d;
        bestReg = r;
      }
    }
    if (bestReg) return { type: 'region', id: bestReg.id, region: bestReg.region, x, y };

    // Check subsea cables (9px distance to polyline segment)
    let bestCable = null;
    let bestCableDist = 9.5;
    for (const c of this.screenCables) {
      for (const [x1, y1, x2, y2] of c.segments) {
        const d = pointToSegmentDist(x, y, x1, y1, x2, y2);
        if (d < bestCableDist) {
          bestCableDist = d;
          bestCable = c;
        }
      }
    }
    if (bestCable) return { type: 'cable', id: bestCable.id, cable: bestCable.cable, x, y };

    return null;
  }
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
