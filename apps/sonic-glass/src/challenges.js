/**
 * Interactive Guided Acoustics Masterclass & Scored Challenge Engine (Milestone M20)
 *
 * Curates 5 real-world architectural acoustics engineering challenges spanning every
 * subsystem built across M1–M19:
 *   1. Tame the Glass Atrium Flutter (Modern Glass Atrium · Auto-Treat / ISO 354 / STI)
 *   2. Whispering Gallery Caustic Discovery (Whispering Gallery Ellipse · Conjugate Foci F1/F2)
 *   3. Mastering Room Bass-Mode Surgery (Mastering Studio · Corner Bass Traps / 63-125Hz / C80 / STI)
 *   4. Diffuse Without Deadening (Vienna Shoebox Concert Hall · Schroeder QRD / C80 Coverage Scan)
 *   5. Chamber Quartet Spatial Balance (Vienna Hall or Cathedral · Multi-Source Ensemble / KEMAR 3D)
 *
 * Evaluates every challenge live against the actual room acoustics solver, hybrid raytracer,
 * 2D audience coverage scanner, parametric QRD CAD primitives, and multi-source ensemble state,
 * awarding bounded [0, 100] scores, S/A/B/C grades, 0–3 stars, contextual hints, and
 * physics masterclass lessons with safe memory + localStorage persistence.
 */

import { clonePreset } from './presets.js';
import { computeRoomAcoustics, traceAcousticRays, generateRoomIR } from './raytracer.js';
import { computeAudienceCoverageScan, sampleCoverageAt, COVERAGE_METRICS } from './coverage.js';
import { stripRoomToUntreated } from './treatment-optimizer.js';
import { buildEnsemblePreset } from './ensemble.js';

export const CHALLENGE_STORAGE_KEY = 'sonic-glass:m20-challenges:v1';

export const CHALLENGE_ORDER = [
  'atrium-flutter',
  'whispering-caustic',
  'mastering-bass',
  'vienna-qrd',
  'quartet-spatial',
];

const _CH_GRADE_RANK = { S: 4, A: 3, B: 2, C: 1 };

/* ── Internal Pure Helpers (uniquely prefixed `_ch*` for single-file bundler) ── */

function _chClamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function _chSafeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function _chNormalizeAngle(a) {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function _chGradeAndStars(score, completed) {
  const s = Math.round(_chClamp(score, 0, 100));
  if (!completed) {
    return {
      score: Math.min(67, s),
      grade: 'C',
      stars: s >= 42 ? 1 : 0,
    };
  }
  const passedScore = Math.max(72, s);
  if (passedScore >= 92) return { score: passedScore, grade: 'S', stars: 3 };
  if (passedScore >= 82) return { score: passedScore, grade: 'A', stars: 3 };
  return { score: passedScore, grade: 'B', stars: 2 };
}

function _chScoreObjectives(objectives, bonusPoints = 0, validRoom = true) {
  const total = objectives.length || 1;
  let sumProg = 0;
  let passedCount = 0;
  for (let i = 0; i < objectives.length; i++) {
    const obj = objectives[i];
    const p = _chClamp(obj.progress, 0, 1);
    obj.progress = p;
    sumProg += p;
    if (obj.passed) passedCount++;
  }
  const allPassed = Boolean(validRoom && passedCount === objectives.length && objectives.length > 0);
  if (!validRoom) {
    return {
      completed: false,
      passedCount: 0,
      totalObjectives: objectives.length,
      score: 0,
      grade: 'C',
      stars: 0,
    };
  }
  const avgProg = sumProg / total;
  const rawScore = allPassed
    ? 72 + _chClamp(bonusPoints, 0, 28)
    : Math.min(67, Math.round(avgProg * 67));
  const { score, grade, stars } = _chGradeAndStars(rawScore, allPassed);
  return {
    completed: allPassed,
    passedCount,
    totalObjectives: objectives.length,
    score,
    grade,
    stars,
  };
}

function _chEnsureAnalysis(state, opts = {}) {
  const room = state && state.room;
  if (!room) {
    return {
      room: null,
      acoustics: null,
      rayResult: null,
      irData: null,
      coverageScan: null,
      sources: [],
      hrtfMode: 'kemar',
    };
  }

  const hrtfMode = state.hrtfMode === 'simple' ? 'simple' : 'kemar';
  const sources =
    Array.isArray(state.sources) && state.sources.length > 0
      ? state.sources
      : room.source
        ? [{ ...room.source, id: 'S1', gain: 1, muted: false, stemId: room.defaultStem || 'cello' }]
        : [];

  const acoustics = state.acoustics || computeRoomAcoustics(room);
  const rayResult = state.rayResult || traceAcousticRays(room);
  const irData = state.irData || generateRoomIR(room, rayResult, acoustics, { hrtfMode });

  let coverageScan = state.coverageScan || null;
  if (opts.needCoverage && !coverageScan) {
    coverageScan = computeAudienceCoverageScan(room, acoustics, { sources });
  }

  return {
    room,
    acoustics,
    rayResult,
    irData,
    coverageScan,
    sources,
    hrtfMode,
  };
}

function _chCountAbsorberElements(room) {
  const walls = Array.isArray(room && room.walls) ? room.walls : [];
  let wallPanels = 0;
  let bassTraps = 0;
  let foamPanels = 0;
  let velvetPanels = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.acousticsIgnore || w.rayIgnore) continue;
    if (w.material === 'basstrap') {
      bassTraps++;
      wallPanels++;
    } else if (w.material === 'foam') {
      foamPanels++;
      wallPanels++;
    } else if (w.material === 'velvet') {
      velvetPanels++;
      wallPanels++;
    }
  }
  const hasAcousticCeiling = ['foam', 'velvet', 'basstrap'].includes(room && room.ceilingMaterial);
  return {
    wallPanels,
    bassTraps,
    foamPanels,
    velvetPanels,
    hasAcousticCeiling,
    totalElements: wallPanels + (hasAcousticCeiling ? 1 : 0),
  };
}

function _chFindQrdDiffusers(room) {
  const walls = Array.isArray(room && room.walls) ? room.walls : [];
  const seenGroups = new Set();
  const diffusers = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.primitiveType !== 'qrd' || w.acousticsIgnore || w.rayIgnore) continue;
    const key = w.groupId || w.id || `qrd_${i}`;
    if (seenGroups.has(key)) continue;
    seenGroups.add(key);
    const mx = 0.5 * (w.x1 + w.x2);
    const my = 0.5 * (w.y1 + w.y2);
    const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    diffusers.push({
      id: key,
      mx,
      my,
      length: len,
      order: (w.qrd && w.qrd.N) || 7,
      designFreqHz: (w.qrd && w.qrd.designFreqHz) || 500,
    });
  }
  return diffusers;
}

function _chComputeConcertC80CoveragePct(coverageScan, minDb = -3.0, maxDb = 4.0) {
  if (!coverageScan || !coverageScan.seatMask || !coverageScan.c80) return 0;
  let total = 0;
  let inBand = 0;
  const mask = coverageScan.seatMask;
  const vals = coverageScan.c80;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const v = vals[i];
    if (!Number.isFinite(v)) continue;
    total++;
    if (v >= minDb && v <= maxDb) inBand++;
  }
  return total > 0 ? (100 * inBand) / total : 0;
}

function _chComputeEffectiveSti(room, irData, coverageScan) {
  const irSti = _chSafeNum(irData && irData.sti, 0);
  if (!coverageScan || !room || !room.listener) return irSti;
  const seat = sampleCoverageAt(coverageScan, room.listener.x, room.listener.y);
  const seatSti =
    seat && Number.isFinite(seat.sti)
      ? seat.sti
      : _chSafeNum(coverageScan.summary && coverageScan.summary.meanSti, 0);
  return Math.max(irSti, seatSti);
}

/* ── 5 Curated Acoustic Engineering Challenges ────────────────────────────── */

export const CHALLENGE_CATALOG = {
  'atrium-flutter': {
    id: 'atrium-flutter',
    index: 1,
    title: 'Tame the Glass Atrium Flutter',
    shortTitle: 'Glass Atrium Flutter',
    difficulty: 'Beginner',
    presetId: 'atrium',
    allowedPresets: ['atrium'],
    subsystemTags: ['Auto-Treat', 'ISO 354', 'STI'],
    summary:
      'A bare glass atrium rings at 5.19 s with severe parallel flutter echo. Deploy Foam, Velvet, or Bass Traps (or run Auto-Treat for Speech) to slash Eyring RT60 ≤ 0.70 s and restore Speech STI ≥ 0.70.',
    recommendedTool: 'draw',
    optProfileId: 'speech',
    lessonTitle: 'Why Porous Absorption Kills Flutter Echo & Restores STI',
    physicsLesson:
      'Parallel glass curtain walls reflect >90% of mid/high vocal energy back and forth, smearing consonant modulation frequencies (0.63–12.5 Hz) and collapsing Speech Transmission Index (STI). Breaking parallel sightlines with Foam/Velvet panels, an overhead acoustic cloud, and corner Bass Traps cuts late reverberant energy so direct consonants stand out cleanly.',
    hints: [
      'Open the right HUD Auto-Treat RT60 panel, select "Speech (0.55 s)", and click "✦ Solve Treatment" — or draw Acoustic Foam, Velvet, and Bass Trap baffles along the glass walls.',
      'Aim for Eyring RT60 ≤ 0.70 s to eliminate the 5.19 s reverberant tail.',
      'Watch Speech STI climb above 0.70 as early reflections outshine the late reverberant floor.',
    ],
    buildLaunchState() {
      const bare = stripRoomToUntreated(clonePreset('atrium'));
      const sources = buildEnsemblePreset('solo', bare, {
        defaultStem: 'vocal',
        defaultFreq: 380,
        defaultEl: 0,
      });
      return {
        presetId: 'atrium',
        room: bare,
        sources,
        ensemblePreset: 'solo',
        hrtfMode: 'kemar',
        viewMode: '2d',
        showCoverage: false,
        coverageMetric: COVERAGE_METRICS.STI,
        splitCompare: false,
        optProfileId: 'speech',
        recommendedTool: 'draw',
      };
    },
    evaluate(state) {
      const ctx = _chEnsureAnalysis(state, { needCoverage: true });
      const { room, acoustics, irData, coverageScan } = ctx;
      const validRoom = Boolean(room && room.id === 'atrium');

      const rt60 = _chSafeNum(acoustics && acoustics.rt60Eyring, 9.9);
      const rt60Bass = acoustics
        ? 0.5 * (_chSafeNum(acoustics.eyringBands[0], rt60) + _chSafeNum(acoustics.eyringBands[1], rt60))
        : rt60;
      const sti = _chComputeEffectiveSti(room, irData, coverageScan);
      const abs = _chCountAbsorberElements(room);

      const rt60Pass = rt60 <= 0.70;
      const stiPass = sti >= 0.70;
      const treatPass = abs.totalElements >= 2;

      const rt60Prog = rt60Pass ? 1 : _chClamp((5.19 - rt60) / (5.19 - 0.70), 0, 0.99);
      const stiProg = stiPass ? 1 : _chClamp((sti - 0.25) / (0.70 - 0.25), 0, 0.99);
      const treatProg = _chClamp(abs.totalElements / 2, 0, 1);

      const objectives = [
        {
          id: 'rt60',
          label: 'Cut Eyring RT60 ≤ 0.70 s',
          targetText: '≤ 0.70 s',
          currentText: `${rt60.toFixed(2)} s`,
          passed: rt60Pass,
          progress: rt60Prog,
        },
        {
          id: 'sti',
          label: 'Raise Speech STI ≥ 0.70',
          targetText: '≥ 0.70',
          currentText: sti.toFixed(2),
          passed: stiPass,
          progress: stiProg,
        },
        {
          id: 'absorbers',
          label: 'Install Foam / Velvet / Bass Traps',
          targetText: '≥ 2 units',
          currentText: `${abs.totalElements} unit${abs.totalElements === 1 ? '' : 's'}`,
          passed: treatPass,
          progress: treatProg,
        },
      ];

      let bonus = 0;
      if (rt60 <= 0.58) bonus += 10;
      else if (rt60 <= 0.65) bonus += 5;
      if (sti >= 0.76) bonus += 10;
      else if (sti >= 0.72) bonus += 6;
      if (rt60Bass <= 1.08) bonus += 8;
      else if (rt60Bass <= 1.35) bonus += 4;

      const scored = _chScoreObjectives(objectives, bonus, validRoom);
      let activeHint = this.hints[0];
      if (!validRoom) {
        activeHint = 'Launch this challenge to load the Bare Modern Glass Atrium.';
      } else if (scored.completed) {
        activeHint = `Flutter echo eliminated (${rt60.toFixed(2)} s, STI ${sti.toFixed(2)}) — try Split A/B to audition Bare vs. Treated!`;
      } else if (!treatPass) {
        activeHint = this.hints[0];
      } else if (!rt60Pass) {
        activeHint = this.hints[1];
      } else {
        activeHint = this.hints[2];
      }

      return {
        ...scored,
        validRoom,
        objectives,
        activeHint,
        telemetry: {
          rt60Eyring: rt60,
          rt60Bass,
          sti,
          clarityC80: _chSafeNum(irData && irData.clarityC80, 0),
          absorberUnits: abs.totalElements,
        },
      };
    },
  },

  'whispering-caustic': {
    id: 'whispering-caustic',
    index: 2,
    title: 'Whispering Gallery Caustic Discovery',
    shortTitle: 'Whispering Caustic',
    difficulty: 'Beginner',
    presetId: 'whispering',
    allowedPresets: ['whispering'],
    subsystemTags: ['Raytracer', 'FDTD Caustics', 'Elliptic Optics'],
    summary:
      'Source and Listener have drifted off-focus in the marble Whispering Gallery Ellipse. Drag them onto the exact conjugate foci F1 & F2 to trigger a peak +12 dB coherent caustic convergence.',
    recommendedTool: 'interact',
    optProfileId: 'symphony',
    lessonTitle: 'Why Elliptic Conjugate Foci Produce Coherent Caustic Gain',
    physicsLesson:
      'For any point P on an ellipse, the sum of distances F1→P + P→F2 equals the constant major axis 2a, and the wall normal bisects the angle F1-P-F2. Every 1st-order marble reflection launched from F1 therefore converges onto F2 simultaneously (arrival dispersion <0.1 ms), generating a +14.8 dB acoustic whisper bridge across 14.6 meters.',
    hints: [
      'Select the Interact tool and drag Source (S1) and Listener onto the two glowing conjugate focal crosshairs F1 (x ≈ 4.7 m, y = 7.5 m) and F2 (x ≈ 19.3 m, y = 7.5 m).',
      'Fine-tune both markers within 0.55 m of the foci so all 52 elliptic marble boundary segments reflect directly onto the listener.',
      'Ensure the direct path between F1 and F2 is unobstructed so the caustic arrival dispersion drops below 2.2 ms.',
    ],
    buildLaunchState() {
      const room = clonePreset('whispering');
      const cx = room.ellipse ? room.ellipse.cx : 12.0;
      const cy = room.ellipse ? room.ellipse.cy : 7.5;
      // Displace well off-focus inside the ellipse so baseline starts uncompleted
      room.source.x = Number((cx - 3.6).toFixed(3));
      room.source.y = Number((cy + 2.4).toFixed(3));
      room.listener.x = Number((cx + 3.4).toFixed(3));
      room.listener.y = Number((cy - 2.3).toFixed(3));
      room.listener.angle = Math.PI;
      const sources = buildEnsemblePreset('solo', room, {
        defaultStem: 'vocal',
        defaultFreq: 380,
        defaultEl: 0,
      });
      return {
        presetId: 'whispering',
        room,
        sources,
        ensemblePreset: 'solo',
        hrtfMode: 'kemar',
        viewMode: '2d',
        showCoverage: false,
        coverageMetric: COVERAGE_METRICS.SPL,
        splitCompare: false,
        optProfileId: 'symphony',
        recommendedTool: 'interact',
      };
    },
    evaluate(state) {
      const ctx = _chEnsureAnalysis(state, { needCoverage: false });
      const { room, rayResult, irData } = ctx;
      const validRoom = Boolean(room && room.id === 'whispering' && room.ellipse);

      const cx = (room && room.ellipse && room.ellipse.cx) || 12.0;
      const cy = (room && room.ellipse && room.ellipse.cy) || 7.5;
      const focalDist = (room && room.ellipse && room.ellipse.focalDist) || 7.318;
      const f1x = cx - focalDist;
      const f2x = cx + focalDist;

      const sx = _chSafeNum(room && room.source && room.source.x, cx);
      const sy = _chSafeNum(room && room.source && room.source.y, cy);
      const lx = _chSafeNum(room && room.listener && room.listener.x, cx);
      const ly = _chSafeNum(room && room.listener && room.listener.y, cy);

      const errPairA = Math.max(Math.hypot(sx - f1x, sy - cy), Math.hypot(lx - f2x, ly - cy));
      const errPairB = Math.max(Math.hypot(sx - f2x, sy - cy), Math.hypot(lx - f1x, ly - cy));
      const focalErrorM = Math.min(errPairA, errPairB);

      const paths = (rayResult && rayResult.allEarlyPaths) || [];
      const direct = paths.find((p) => p.order === 0) || null;
      const wall1 = paths.filter((p) => p.order === 1 && p.surfaceType === 'wall');
      const focalRayCount = wall1.length;

      const eDirect = _chSafeNum(direct && direct.energy, 1e-9);
      let eWall1 = 0;
      let delaySum = 0;
      for (let i = 0; i < wall1.length; i++) {
        eWall1 += _chSafeNum(wall1[i].energy, 0);
        delaySum += _chSafeNum(wall1[i].delayMs, 0);
      }
      const focalGainDb = 10 * Math.log10((eWall1 + 1e-12) / (eDirect + 1e-12));
      const meanDelay = wall1.length > 0 ? delaySum / wall1.length : 0;
      let varSum = 0;
      for (let i = 0; i < wall1.length; i++) {
        const d = _chSafeNum(wall1[i].delayMs, meanDelay) - meanDelay;
        varSum += d * d;
      }
      const delayStdMs = wall1.length > 1 ? Math.sqrt(varSum / wall1.length) : 12.0;
      const directClear = Boolean(direct && !direct.occluded);

      const fociPass = focalErrorM <= 0.55;
      const gainPass = focalGainDb >= 12.0 && focalRayCount >= 36;
      const clarityPass = directClear && delayStdMs <= 2.2;

      const fociProg = fociPass ? 1 : _chClamp((4.6 - focalErrorM) / (4.6 - 0.55), 0, 0.99);
      const gainProg = gainPass
        ? 1
        : 0.5 * _chClamp((focalGainDb - 3.0) / 9.0, 0, 1) + 0.5 * _chClamp(focalRayCount / 36, 0, 1);
      const clarityProg = clarityPass
        ? 1
        : (directClear ? 0.45 : 0) + 0.55 * _chClamp((9.0 - delayStdMs) / (9.0 - 2.2), 0, 1);

      const objectives = [
        {
          id: 'foci',
          label: 'Lock Source & Listener on F1 / F2',
          targetText: '≤ 0.55 m',
          currentText: `±${focalErrorM.toFixed(2)} m`,
          passed: fociPass,
          progress: fociProg,
        },
        {
          id: 'convergence',
          label: 'Peak Focal Gain ≥ +12 dB (≥36 rays)',
          targetText: '≥ +12 dB',
          currentText: `${focalGainDb >= 0 ? '+' : ''}${focalGainDb.toFixed(1)} dB (${focalRayCount}r)`,
          passed: gainPass,
          progress: gainProg,
        },
        {
          id: 'clarity',
          label: 'Coherent Arrival Spread ≤ 2.2 ms',
          targetText: '≤ 2.2 ms · LOS',
          currentText: `${delayStdMs.toFixed(2)} ms · ${directClear ? 'LOS' : 'Blocked'}`,
          passed: clarityPass,
          progress: clarityProg,
        },
      ];

      let bonus = 0;
      if (focalErrorM <= 0.15) bonus += 12;
      else if (focalErrorM <= 0.30) bonus += 7;
      if (focalRayCount >= 50) bonus += 8;
      else if (focalRayCount >= 44) bonus += 5;
      if (delayStdMs <= 0.35 && focalGainDb >= 14.0) bonus += 8;
      else if (delayStdMs <= 1.0) bonus += 4;

      const scored = _chScoreObjectives(objectives, bonus, validRoom);
      let activeHint = this.hints[0];
      if (!validRoom) {
        activeHint = 'Launch this challenge to enter the Whispering Gallery Ellipse.';
      } else if (scored.completed) {
        activeHint = `Exact elliptic caustic achieved (+${focalGainDb.toFixed(1)} dB from ${focalRayCount} coherent marble reflections in ${delayStdMs.toFixed(2)} ms)!`;
      } else if (!fociPass) {
        activeHint = this.hints[0];
      } else if (!gainPass) {
        activeHint = this.hints[1];
      } else {
        activeHint = this.hints[2];
      }

      return {
        ...scored,
        validRoom,
        objectives,
        activeHint,
        telemetry: {
          focalErrorM,
          focalGainDb,
          focalRayCount,
          delayStdMs,
          directClear,
          clarityC80: _chSafeNum(irData && irData.clarityC80, 0),
        },
      };
    },
  },

  'mastering-bass': {
    id: 'mastering-bass',
    index: 3,
    title: 'Mastering Room Bass-Mode Surgery',
    shortTitle: 'Mastering Bass Surgery',
    difficulty: 'Intermediate',
    presetId: 'mastering',
    allowedPresets: ['mastering'],
    subsystemTags: ['Bass Traps', 'Eigenmodes', 'Auto-Treat'],
    summary:
      'This bare concrete mastering shell suffers a 15.3 s 63–125 Hz low-end bloom. Install corner Bass Traps and broadband absorption to lock RT60 in [0.22, 0.42] s, 63–125 Hz RT60 ≤ 0.50 s, C80 ≥ +8.0 dB, and STI ≥ 0.85.',
    recommendedTool: 'draw',
    optProfileId: 'studio',
    lessonTitle: 'Why Low Bass Requires Deep Corner Pressure Traps',
    physicsLesson:
      'Porous foam relies on air-particle velocity friction, which peaks a quarter wavelength (λ/4) from a wall — 1.35 m out for 63 Hz! Thin foam therefore absorbs treble while leaving booming 63–125 Hz room modes untouched. Trihedral room corners sit at pressure antinodes for every axial, tangential, and oblique mode simultaneously, making diagonal superchunk Bass Traps uniquely effective.',
    hints: [
      'Select "Studio (0.30 s)" in the Auto-Treat RT60 panel and click "✦ Solve Treatment", or place diagonal Bass Traps across all 4 corners plus Foam on side first-reflection zones.',
      'Check the 63–125 Hz bars on the Frequency Response / Band RT60 chart: add Bass Traps until low-end RT60 drops ≤ 0.50 s.',
      'Ensure broadband RT60 stays tight in [0.22, 0.42] s so Clarity C80 rises ≥ +8.0 dB and STI ≥ 0.85.',
    ],
    buildLaunchState() {
      const bare = stripRoomToUntreated(clonePreset('mastering'));
      const sources = buildEnsemblePreset('solo', bare, {
        defaultStem: 'percussion',
        defaultFreq: 380,
        defaultEl: 0,
      });
      return {
        presetId: 'mastering',
        room: bare,
        sources,
        ensemblePreset: 'solo',
        hrtfMode: 'kemar',
        viewMode: '2d',
        showCoverage: false,
        coverageMetric: COVERAGE_METRICS.C80,
        splitCompare: false,
        optProfileId: 'studio',
        recommendedTool: 'draw',
      };
    },
    evaluate(state) {
      const ctx = _chEnsureAnalysis(state, { needCoverage: true });
      const { room, acoustics, irData, coverageScan } = ctx;
      const validRoom = Boolean(room && room.id === 'mastering');

      const rt60 = _chSafeNum(acoustics && acoustics.rt60Eyring, 9.9);
      const rt60Bass = acoustics
        ? 0.5 * (_chSafeNum(acoustics.eyringBands[0], rt60) + _chSafeNum(acoustics.eyringBands[1], rt60))
        : rt60;
      const c80 = _chSafeNum(irData && irData.clarityC80, -10);
      const sti = _chComputeEffectiveSti(room, irData, coverageScan);
      const abs = _chCountAbsorberElements(room);

      const rt60Pass = rt60 >= 0.22 && rt60 <= 0.42;
      const bassPass = rt60Bass <= 0.50 && abs.bassTraps >= 2;
      const c80Pass = c80 >= 8.0;
      const stiPass = sti >= 0.85;

      let rt60Prog = 1;
      if (rt60 > 0.42) rt60Prog = _chClamp((5.15 - rt60) / (5.15 - 0.42), 0, 0.99);
      else if (rt60 < 0.22) rt60Prog = _chClamp(rt60 / 0.22, 0, 0.99);

      const bassRtProg = rt60Bass <= 0.50 ? 1 : _chClamp((6.0 - Math.min(6.0, rt60Bass)) / 5.5, 0, 0.98);
      const trapProg = _chClamp(abs.bassTraps / 2, 0, 1);
      const bassProg = bassPass ? 1 : 0.65 * bassRtProg + 0.35 * trapProg;

      const c80Prog = c80Pass ? 1 : _chClamp((c80 + 1.0) / 9.0, 0, 0.99);
      const stiProg = stiPass ? 1 : _chClamp((sti - 0.25) / (0.85 - 0.25), 0, 0.99);

      const objectives = [
        {
          id: 'rt60',
          label: 'Broadband RT60 in [0.22, 0.42] s',
          targetText: '0.22–0.42 s',
          currentText: `${rt60.toFixed(2)} s`,
          passed: rt60Pass,
          progress: rt60Prog,
        },
        {
          id: 'bass',
          label: '63–125 Hz RT60 ≤ 0.50 s + Bass Traps',
          targetText: '≤ 0.50 s · ≥2 Traps',
          currentText: `${rt60Bass.toFixed(2)} s · ${abs.bassTraps} trap${abs.bassTraps === 1 ? '' : 's'}`,
          passed: bassPass,
          progress: bassProg,
        },
        {
          id: 'c80',
          label: 'Achieve Clarity C80 ≥ +8.0 dB',
          targetText: '≥ +8.0 dB',
          currentText: `${c80 >= 0 ? '+' : ''}${c80.toFixed(1)} dB`,
          passed: c80Pass,
          progress: c80Prog,
        },
        {
          id: 'sti',
          label: 'Achieve Speech STI ≥ 0.85',
          targetText: '≥ 0.85',
          currentText: sti.toFixed(2),
          passed: stiPass,
          progress: stiProg,
        },
      ];

      let bonus = 0;
      if (Math.abs(rt60 - 0.30) <= 0.05) bonus += 8;
      else if (rt60 >= 0.22 && rt60 <= 0.38) bonus += 5;
      if (rt60Bass <= 0.44 && abs.bassTraps >= 4) bonus += 8;
      else if (rt60Bass <= 0.48) bonus += 4;
      if (c80 >= 12.0) bonus += 6;
      else if (c80 >= 10.0) bonus += 3;
      if (sti >= 0.87) bonus += 6;
      else if (sti >= 0.86) bonus += 3;

      const scored = _chScoreObjectives(objectives, bonus, validRoom);
      let activeHint = this.hints[0];
      if (!validRoom) {
        activeHint = 'Launch this challenge to load the Bare Mastering Control Room.';
      } else if (scored.completed) {
        activeHint = `Reference mastering translation locked (${rt60.toFixed(2)} s mid, ${rt60Bass.toFixed(2)} s bass, C80 +${c80.toFixed(1)} dB, STI ${sti.toFixed(2)})!`;
      } else if (!bassPass) {
        activeHint = this.hints[1];
      } else if (!rt60Pass) {
        activeHint = this.hints[0];
      } else {
        activeHint = this.hints[2];
      }

      return {
        ...scored,
        validRoom,
        objectives,
        activeHint,
        telemetry: {
          rt60Eyring: rt60,
          rt60Bass,
          bassTraps: abs.bassTraps,
          clarityC80: c80,
          sti,
        },
      };
    },
  },

  'vienna-qrd': {
    id: 'vienna-qrd',
    index: 4,
    title: 'Diffuse Without Deadening',
    shortTitle: 'Diffuse Without Deadening',
    difficulty: 'Intermediate',
    presetId: 'vienna',
    allowedPresets: ['vienna'],
    subsystemTags: ['QRD Diffuser', 'Coverage Scan', 'Concert RT60'],
    summary:
      'Enhance the Vienna Shoebox Concert Hall by installing a physical Schroeder QRD-N Diffuser on the rear or side walls without over-damping its lush 1.60–2.35 s symphonic reverb or losing ≥ 60% audience C80 sweet-spot coverage.',
    recommendedTool: 'qrd',
    optProfileId: 'symphony',
    lessonTitle: 'Why QRD Wells Scatter Sound Without Absorbing Energy',
    physicsLesson:
      'A Schroeder Quadratic Residue Diffuser calculates prime-order well depths d_n = (n² mod N)/N · λ₀/2. Sound entering each well reflects with a distinct phase shift, scattering harsh specular rear-wall slapback uniformly across ±75° while keeping >90% of acoustic energy alive in the hall — expanding audience C80 clarity without deadening symphonic bloom.',
    hints: [
      'Select the "QRD Diffuser" CAD tool in the left dock (Oak material, N=7/11/13) and drag a diffuser along the rear wall (x ≈ 21.4 m) or side balcony walls.',
      'Avoid adding heavy Acoustic Foam or Velvet that would pull Eyring RT60 below 1.60 s — concert halls need 1.60–2.35 s of enveloping reverberation.',
      'Toggle Coverage Scan (C80) to verify ≥ 60% of audience seats sit inside the ISO 3382 concert sweet spot (-3.0 to +4.0 dB).',
    ],
    buildLaunchState() {
      const room = clonePreset('vienna');
      const sources = buildEnsemblePreset('solo', room, {
        defaultStem: 'cello',
        defaultFreq: 380,
        defaultEl: 0,
      });
      return {
        presetId: 'vienna',
        room,
        sources,
        ensemblePreset: 'solo',
        hrtfMode: 'kemar',
        viewMode: '2d',
        showCoverage: true,
        coverageMetric: COVERAGE_METRICS.C80,
        splitCompare: false,
        optProfileId: 'symphony',
        recommendedTool: 'qrd',
      };
    },
    evaluate(state) {
      const ctx = _chEnsureAnalysis(state, { needCoverage: true });
      const { room, acoustics, irData, coverageScan } = ctx;
      const validRoom = Boolean(room && room.id === 'vienna');

      const qrds = _chFindQrdDiffusers(room);
      const qrdCount = qrds.length;
      const rt60 = _chSafeNum(acoustics && acoustics.rt60Eyring, 0);
      const sweetSpotPct = _chComputeConcertC80CoveragePct(coverageScan, -3.0, 4.0);

      // Check if at least one QRD sits cleanly near the rear or side reflection zone
      const boxMinX = (room && room.bounds && room.bounds.x) || 1.6;
      const boxMaxX = boxMinX + ((room && room.bounds && room.bounds.w) || 20.8);
      const boxMinY = (room && room.bounds && room.bounds.y) || 1.8;
      const boxMaxY = boxMinY + ((room && room.bounds && room.bounds.h) || 11.4);
      const hasPerimeterQrd = qrds.some(
        (q) =>
          q.mx >= boxMaxX - 4.0 ||
          q.my <= boxMinY + 2.6 ||
          q.my >= boxMaxY - 2.6
      );

      const qrdPass = qrdCount >= 1;
      const rt60Pass = rt60 >= 1.60 && rt60 <= 2.35;
      const covPass = sweetSpotPct >= 60.0;

      const qrdProg = qrdPass ? 1 : 0;
      let rt60Prog = 1;
      if (rt60 < 1.60) rt60Prog = _chClamp(rt60 / 1.60, 0, 0.99);
      else if (rt60 > 2.35) rt60Prog = _chClamp((6.76 - rt60) / (6.76 - 2.35), 0, 0.99);
      const covProg = covPass ? 1 : _chClamp(sweetSpotPct / 60.0, 0, 0.99);

      const objectives = [
        {
          id: 'qrd',
          label: 'Place ≥ 1 Schroeder QRD Diffuser',
          targetText: '≥ 1 QRD',
          currentText: `${qrdCount} QRD`,
          passed: qrdPass,
          progress: qrdProg,
        },
        {
          id: 'rt60',
          label: 'Preserve Concert RT60 [1.60, 2.35] s',
          targetText: '1.60–2.35 s',
          currentText: `${rt60.toFixed(2)} s`,
          passed: rt60Pass,
          progress: rt60Prog,
        },
        {
          id: 'coverage',
          label: 'Audience C80 Sweet-Spot ≥ 60%',
          targetText: '≥ 60% (-3..+4 dB)',
          currentText: `${Math.round(sweetSpotPct)}%`,
          passed: covPass,
          progress: covProg,
        },
      ];

      let bonus = 0;
      if (hasPerimeterQrd) bonus += 10;
      if (sweetSpotPct >= 85) bonus += 10;
      else if (sweetSpotPct >= 72) bonus += 6;
      if (rt60 >= 1.80 && rt60 <= 2.20) bonus += 8;
      else if (rt60 >= 1.65 && rt60 <= 2.30) bonus += 4;

      const scored = _chScoreObjectives(objectives, bonus, validRoom);
      let activeHint = this.hints[0];
      if (!validRoom) {
        activeHint = 'Launch this challenge to open the Vienna Shoebox Concert Hall.';
      } else if (scored.completed) {
        activeHint = `Luminous symphonic diffusion achieved (${qrdCount} QRD, RT60 ${rt60.toFixed(2)} s, ${Math.round(sweetSpotPct)}% audience sweet-spot coverage)!`;
      } else if (!qrdPass) {
        activeHint = this.hints[0];
      } else if (!rt60Pass) {
        activeHint = this.hints[1];
      } else {
        activeHint = this.hints[2];
      }

      return {
        ...scored,
        validRoom,
        objectives,
        activeHint,
        telemetry: {
          qrdCount,
          hasPerimeterQrd,
          rt60Eyring: rt60,
          sweetSpotCoveragePct: sweetSpotPct,
          clarityC80: _chSafeNum(irData && irData.clarityC80, 0),
        },
      };
    },
  },

  'quartet-spatial': {
    id: 'quartet-spatial',
    index: 5,
    title: 'Chamber Quartet Spatial Balance',
    shortTitle: 'Quartet Spatial Balance',
    difficulty: 'Advanced',
    presetId: 'vienna',
    allowedPresets: ['vienna', 'cathedral'],
    subsystemTags: ['Ensemble', 'KEMAR 3D HRTF', 'Spatial Stage'],
    summary:
      'Stage a live multi-source ensemble in Vienna Hall or the Gothic Cathedral: activate ≥ 3 musicians with balanced left/right stereo stage spread and enable Measured KEMAR 3D Pinna HRTF.',
    recommendedTool: 'interact',
    optProfileId: 'symphony',
    lessonTitle: 'Why Multi-Source Staging + KEMAR Pinna Cues Unlock 3D Realism',
    physicsLesson:
      'When multiple instruments radiate simultaneously from distinct stage coordinates, their wavefronts linearly superpose while reaching each ear with unique Woodworth ITD, frequency-dependent head shadow, and elevation-tracking N1/N2 pinna notches. Binaural unmasking lets the human auditory cortex separate every instrument cleanly even inside a 2–3 s concert hall.',
    hints: [
      'In the right HUD "Ensemble & Sources" panel, click "Quartet" (or "Chamber", or "+ Add" twice) to activate ≥ 3 musicians on stage.',
      'Position sources symmetrically across both Left and Right sides of the Listener head (angular span ≥ 14°, balanced L/R stage arc).',
      'In the "Binaural Convolution" panel, switch HRTF from "Simple ITD/ILD" to "KEMAR 3D Pinna" for full 3D elevation & pinna-notch localization.',
    ],
    buildLaunchState() {
      const room = clonePreset('vienna');
      const sources = buildEnsemblePreset('solo', room, {
        defaultStem: 'cello',
        defaultFreq: 380,
        defaultEl: 0,
      });
      return {
        presetId: 'vienna',
        room,
        sources,
        ensemblePreset: 'solo',
        hrtfMode: 'simple', // Intentionally start on Simple ITD/ILD so user activates KEMAR 3D Pinna
        viewMode: '2d',
        showCoverage: false,
        coverageMetric: COVERAGE_METRICS.SPL,
        splitCompare: false,
        optProfileId: 'symphony',
        recommendedTool: 'interact',
      };
    },
    evaluate(state) {
      const ctx = _chEnsureAnalysis(state, { needCoverage: false });
      const { room, sources, hrtfMode } = ctx;
      const validRoom = Boolean(room && (room.id === 'vienna' || room.id === 'cathedral'));

      const activeSources = (sources || []).filter(
        (s) => s && !s.muted && (typeof s.gain === 'number' ? s.gain : 1) > 0.05
      );
      const activeCount = activeSources.length;

      const lx = _chSafeNum(room && room.listener && room.listener.x, 15.2);
      const ly = _chSafeNum(room && room.listener && room.listener.y, 7.5);
      const lAng = _chSafeNum(room && room.listener && room.listener.angle, Math.PI);

      const azDegs = [];
      const uniqueStems = new Set();
      let leftCount = 0;
      let rightCount = 0;
      for (let i = 0; i < activeSources.length; i++) {
        const s = activeSources[i];
        const ang = Math.atan2(s.y - ly, s.x - lx);
        const relDeg = (_chNormalizeAngle(ang - lAng) * 180) / Math.PI;
        azDegs.push(relDeg);
        if (relDeg < -2.5) leftCount++;
        else if (relDeg > 2.5) rightCount++;
        if (s.stemId) uniqueStems.add(s.stemId);
      }

      const stereoSpanDeg =
        azDegs.length >= 2 ? Math.max(...azDegs) - Math.min(...azDegs) : 0;
      const meanAzDeg =
        azDegs.length > 0 ? azDegs.reduce((acc, v) => acc + v, 0) / azDegs.length : 0;
      const absMeanAzDeg = Math.abs(meanAzDeg);

      const ensemblePass = activeCount >= 3;
      const spreadPass =
        leftCount >= 1 &&
        rightCount >= 1 &&
        stereoSpanDeg >= 14.0 &&
        absMeanAzDeg <= 14.0;
      const hrtfPass = hrtfMode === 'kemar';

      const ensembleProg = _chClamp(activeCount / 3, 0, 1);
      const spanProg = _chClamp(stereoSpanDeg / 14.0, 0, 1);
      const lrProg = (leftCount >= 1 ? 0.5 : 0) + (rightCount >= 1 ? 0.5 : 0);
      const balProg = absMeanAzDeg <= 14.0 ? 1 : _chClamp(1 - (absMeanAzDeg - 14.0) / 36.0, 0, 1);
      const spreadProg = spreadPass ? 1 : 0.45 * spanProg + 0.35 * lrProg + 0.20 * balProg;
      const hrtfProg = hrtfPass ? 1 : 0;

      const objectives = [
        {
          id: 'ensemble',
          label: 'Activate Multi-Source Ensemble (≥ 3)',
          targetText: '≥ 3 active',
          currentText: `${activeCount} active`,
          passed: ensemblePass,
          progress: ensembleProg,
        },
        {
          id: 'spread',
          label: 'Balanced Stereo Spread (L/R ≥ 14°)',
          targetText: 'L & R · ≥ 14°',
          currentText: `${stereoSpanDeg.toFixed(0)}° (${leftCount}L/${rightCount}R)`,
          passed: spreadPass,
          progress: spreadProg,
        },
        {
          id: 'hrtf',
          label: 'Enable KEMAR 3D Pinna HRTF',
          targetText: 'KEMAR 3D',
          currentText: hrtfPass ? 'KEMAR 3D' : 'Simple ITD/ILD',
          passed: hrtfPass,
          progress: hrtfProg,
        },
      ];

      let bonus = 0;
      if (activeCount >= 4) bonus += 8;
      if (stereoSpanDeg >= 22.0) bonus += 8;
      else if (stereoSpanDeg >= 16.0) bonus += 5;
      if (absMeanAzDeg <= 4.0) bonus += 6;
      else if (absMeanAzDeg <= 8.0) bonus += 3;
      if (uniqueStems.size >= 3) bonus += 6;
      else if (uniqueStems.size >= 2) bonus += 3;

      const scored = _chScoreObjectives(objectives, bonus, validRoom);
      let activeHint = this.hints[0];
      if (!validRoom) {
        activeHint = 'Launch this challenge in Vienna Shoebox Concert Hall or Gothic Cathedral Nave.';
      } else if (scored.completed) {
        activeHint = `Balanced ${activeCount}-piece KEMAR 3D ensemble staged (${stereoSpanDeg.toFixed(0)}° stereo arc) — hit Listen Binaural to audition!`;
      } else if (!ensemblePass) {
        activeHint = this.hints[0];
      } else if (!spreadPass) {
        activeHint = this.hints[1];
      } else {
        activeHint = this.hints[2];
      }

      return {
        ...scored,
        validRoom,
        objectives,
        activeHint,
        telemetry: {
          activeSources: activeCount,
          leftCount,
          rightCount,
          stereoSpanDeg,
          meanAzDeg,
          uniqueStems: uniqueStems.size,
          hrtfMode,
        },
      };
    },
  },
};

export const CHALLENGES = CHALLENGE_ORDER.map((id) => CHALLENGE_CATALOG[id]);

export function getChallengeById(challengeId) {
  return CHALLENGE_CATALOG[challengeId] || null;
}

/**
 * Create a clean, deterministic launch state for the given challenge ID.
 */
export function launchChallengeSetup(challengeId) {
  const ch = getChallengeById(challengeId);
  if (!ch) return null;
  const setup = ch.buildLaunchState();
  return {
    challengeId: ch.id,
    challenge: ch,
    ...setup,
  };
}

/**
 * Evaluate a challenge live against the active Sonic Glass simulation state.
 */
export function evaluateChallenge(challengeId, state) {
  const ch = getChallengeById(challengeId);
  if (!ch) {
    return {
      challengeId: String(challengeId || ''),
      title: 'Unknown Challenge',
      presetId: null,
      validRoom: false,
      completed: false,
      score: 0,
      grade: 'C',
      stars: 0,
      passedCount: 0,
      totalObjectives: 0,
      objectives: [],
      activeHint: 'Select one of the 5 curated acoustic engineering challenges.',
      lessonTitle: '',
      physicsLesson: '',
      telemetry: {},
    };
  }

  const res = ch.evaluate(state || {});
  return {
    challengeId: ch.id,
    title: ch.title,
    shortTitle: ch.shortTitle,
    difficulty: ch.difficulty,
    presetId: ch.presetId,
    allowedPresets: ch.allowedPresets.slice(),
    subsystemTags: ch.subsystemTags.slice(),
    lessonTitle: ch.lessonTitle,
    physicsLesson: ch.physicsLesson,
    ...res,
  };
}

/**
 * Evaluate all 5 challenges against a state snapshot.
 */
export function evaluateAllChallenges(state) {
  return CHALLENGE_ORDER.map((id) => evaluateChallenge(id, state));
}

/* ── Safe In-Memory + localStorage Persistence ──────────────────────────── */

const _chMemoryFallback = new Map();

function _chResolveStorage(storageOverride) {
  if (storageOverride !== undefined) return storageOverride;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch (_) {
    // Sandboxed/private mode fallback to in-memory Map
  }
  return null;
}

export function loadChallengeProgress(storageOverride) {
  const storage = _chResolveStorage(storageOverride);
  let raw = null;
  if (storage && typeof storage.getItem === 'function') {
    try {
      raw = storage.getItem(CHALLENGE_STORAGE_KEY);
    } catch (_) {
      raw = null;
    }
  }
  if (!raw && _chMemoryFallback.has(CHALLENGE_STORAGE_KEY)) {
    raw = _chMemoryFallback.get(CHALLENGE_STORAGE_KEY);
  }
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean = {};
    for (const id of CHALLENGE_ORDER) {
      const rec = parsed[id];
      if (!rec || typeof rec !== 'object') continue;
      const grade = _CH_GRADE_RANK[rec.bestGrade] ? rec.bestGrade : 'C';
      clean[id] = {
        completed: Boolean(rec.completed),
        bestScore: Math.round(_chClamp(Number(rec.bestScore) || 0, 0, 100)),
        bestGrade: grade,
        bestStars: Math.round(_chClamp(Number(rec.bestStars) || 0, 0, 3)),
        completedAt: typeof rec.completedAt === 'number' ? rec.completedAt : null,
      };
    }
    return clean;
  } catch (_) {
    return {};
  }
}

export function saveChallengeProgress(progressMap, storageOverride) {
  const safeMap = progressMap && typeof progressMap === 'object' ? progressMap : {};
  const serialized = JSON.stringify(safeMap);
  _chMemoryFallback.set(CHALLENGE_STORAGE_KEY, serialized);
  const storage = _chResolveStorage(storageOverride);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(CHALLENGE_STORAGE_KEY, serialized);
    } catch (_) {
      // Ignore quota / sandbox errors — memory fallback already updated
    }
  }
  return safeMap;
}

export function recordChallengeAttempt(evaluation, storageOverride) {
  const progress = loadChallengeProgress(storageOverride);
  if (!evaluation || !getChallengeById(evaluation.challengeId)) {
    return progress;
  }
  const id = evaluation.challengeId;
  const prev = progress[id] || {
    completed: false,
    bestScore: 0,
    bestGrade: 'C',
    bestStars: 0,
    completedAt: null,
  };

  const nextScore = Math.round(_chClamp(evaluation.score, 0, 100));
  const nextGrade = _CH_GRADE_RANK[evaluation.grade] ? evaluation.grade : 'C';
  const nextStars = Math.round(_chClamp(evaluation.stars, 0, 3));
  const nowCompleted = Boolean(prev.completed || evaluation.completed);

  const prevRank = _CH_GRADE_RANK[prev.bestGrade] || 1;
  const nextRank = _CH_GRADE_RANK[nextGrade] || 1;

  progress[id] = {
    completed: nowCompleted,
    bestScore: Math.max(prev.bestScore, nextScore),
    bestGrade: nextRank > prevRank ? nextGrade : prev.bestGrade,
    bestStars: Math.max(prev.bestStars, nextStars),
    completedAt: nowCompleted ? prev.completedAt || Date.now() : null,
  };

  return saveChallengeProgress(progress, storageOverride);
}

export function resetChallengeProgress(challengeId = null, storageOverride) {
  if (!challengeId) {
    const empty = {};
    _chMemoryFallback.delete(CHALLENGE_STORAGE_KEY);
    const storage = _chResolveStorage(storageOverride);
    if (storage && typeof storage.removeItem === 'function') {
      try {
        storage.removeItem(CHALLENGE_STORAGE_KEY);
      } catch (_) {
        // Ignore storage errors
      }
    }
    return empty;
  }

  const progress = loadChallengeProgress(storageOverride);
  delete progress[challengeId];
  return saveChallengeProgress(progress, storageOverride);
}

export function summarizeChallengeProgress(progressMap) {
  const map = progressMap && typeof progressMap === 'object' ? progressMap : {};
  let completedCount = 0;
  let totalStars = 0;
  const bestGrades = {};
  for (const id of CHALLENGE_ORDER) {
    const rec = map[id];
    if (rec && rec.completed) completedCount++;
    if (rec && Number.isFinite(rec.bestStars)) totalStars += rec.bestStars;
    bestGrades[id] = rec && rec.completed ? rec.bestGrade : null;
  }
  return {
    completedCount,
    totalCount: CHALLENGE_ORDER.length,
    totalStars,
    maxStars: CHALLENGE_ORDER.length * 3,
    bestGrades,
  };
}
