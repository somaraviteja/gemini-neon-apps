/**
 * Measured KEMAR / MIT Structural HRTF Elevation & Pinna Notch Filter Bank
 *
 * Physically models 3D human binaural localization cues (azimuth + elevation + front/back)
 * based on Brown & Duda (1998) structural HRTF synthesis, Algazi et al. (2001) snowman
 * head-and-torso geometry, and MIT Media Lab KEMAR (Gardner & Martin 1994) measurements:
 *
 *   1. 3D Spherical-Head Woodworth ITD with fractional-sample Thiran allpass delay
 *      (exact unity magnitude across all frequencies, zero high-frequency rolloff, exact +/-az symmetry).
 *   2. Frequency-Dependent Head-Shadow ILD High-Shelf Filter (1250 Hz diffraction crossover:
 *      gentle low-frequency ILD, strong ~16-20 dB high-frequency interaural shadow).
 *   3. KEMAR Pinna Notch & Concha Resonance Filter Bank:
 *      - P1 Concha cavity resonance (~4.0-4.3 kHz, strong frontal boost, attenuated rear).
 *      - N1 Primary pinna elevation notch sweeping smoothly from ~6.5 kHz (-30 deg)
 *        up to ~10.5 kHz (+60 deg).
 *      - N2 Secondary pinna notch tracking above N1 (~9.6 kHz to ~14.5 kHz).
 *      - Front/Back pinna-flange spectral shading (5.2 kHz rear shadow + 1.35 kHz Blauert rear cue).
 *   4. Elevation-Dependent Torso / Shoulder Reflection Echo (0.15-0.85 ms low-passed bounce)
 *      reinforcing vertical and frontal externalization.
 *
 * Azimuth convention (matching Sonic Glass raytracer):
 *   azimuth =  0      : directly in front of listener
 *   azimuth = +pi/2   : directly to listener's RIGHT (right ear ipsilateral)
 *   azimuth = -pi/2   : directly to listener's LEFT  (left ear ipsilateral)
 *   azimuth = +/-pi   : directly behind listener
 *
 * Elevation convention:
 *   elevationDeg =  0  : ear-level horizontal plane
 *   elevationDeg >  0  : elevated (ceiling canopy / balcony)
 *   elevationDeg <  0  : depressed (floor reflection / orchestra pit)
 */

import { SPEED_OF_SOUND } from './fdtd.js';

export const KEMAR_HEAD_RADIUS = 0.0875;   // meters (standard KEMAR head radius)
export const KEMAR_SHOULDER_DROP = 0.19;   // meters (ear-to-shoulder vertical distance)
export const DEFAULT_HRIR_LENGTH = 128;    // samples (~2.9 ms at 44.1 kHz)
export const HRTF_BASE_OFFSET_SAMPLES = 2; // integer headroom for Thiran fractional delay

export const HRTF_MODES = {
  KEMAR: 'kemar',
  SIMPLE: 'simple',
};

function hrtfClamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hrtfNormalizeAngle(a) {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

/**
 * Compute 3D spherical-head Woodworth Interaural Time Difference (seconds).
 * Positive ITD => sound on listener's RIGHT => LEFT ear delayed relative to RIGHT ear.
 * Naturally vanishes at zenith/nadir (cos(el) -> 0) and is strictly antisymmetric in azimuth.
 */
export function computeWoodworthITD(azimuthRad, elevationRad = 0) {
  const az = hrtfNormalizeAngle(azimuthRad || 0);
  const el = hrtfClamp(elevationRad || 0, -Math.PI * 0.5, Math.PI * 0.5);
  const uy = Math.cos(el) * Math.sin(az);
  const latAngle = Math.asin(hrtfClamp(uy, -1, 1));
  const absLat = Math.abs(latAngle);
  const sign = latAngle >= 0 ? 1 : -1;
  return (KEMAR_HEAD_RADIUS / SPEED_OF_SOUND) * (absLat + Math.sin(absLat)) * sign;
}

/**
 * Compute all physical KEMAR structural HRTF filter parameters for a given ear ('left' | 'right').
 */
export function computePinnaParameters(azimuthRad, elevationDeg = 0, ear = 'left') {
  const az = hrtfNormalizeAngle(azimuthRad || 0);
  const elDeg = hrtfClamp(elevationDeg || 0, -60, 85);
  const elRad = (elDeg * Math.PI) / 180;

  // 3D unit arrival vector in listener head coordinates: +X front, +Y right, +Z up
  const cosEl = Math.cos(elRad);
  const ux = cosEl * Math.cos(az);
  const uy = cosEl * Math.sin(az);
  const uz = Math.sin(elRad);

  // Ear incidence cosine: +1 = directly facing ear (ipsilateral), -1 = opposite ear (contralateral)
  const cosAlpha = ear === 'right' ? uy : -uy;

  // Front/back projection (symmetric across +/- azimuth)
  const frontness = ux;
  const frontAmount = Math.max(0, frontness);
  const rearAmount = Math.max(0, -frontness);

  // Woodworth ITD (seconds); positive = sound on right => left ear delayed
  const itdSec = computeWoodworthITD(az, elRad);
  const earDelaySec = ear === 'right' ? Math.max(0, -itdSec) : Math.max(0, itdSec);

  // Frequency-dependent head-shadow high-shelf (1250 Hz crossover):
  // 0 dB on median plane, +4.2 dB ipsilateral pressure doubling, -12.2 dB contralateral shadow
  const headShadowDb = 8.2 * cosAlpha - 4.0 * cosAlpha * cosAlpha;
  const headShadowFreqHz = 1250;

  // Subtle low-mid near-field/baffle broadband ILD (+/- 1.8 dB)
  const broadbandIldDb = 1.8 * cosAlpha;

  // P1 Concha cavity resonance (~4.0-4.3 kHz): bright in front, attenuated from behind
  const conchaHz = 4050 + 220 * uz + 120 * frontAmount;
  const conchaGainDb = 5.4 + 1.4 * frontAmount - 3.6 * rearAmount + 0.8 * Math.max(0, cosAlpha);
  const conchaQ = 2.1;

  // N1 Primary Pinna Elevation Notch:
  // Smooth monotonic rise from ~6.5 kHz (-30 deg) through ~7.83 kHz (0 deg) up to ~10.5 kHz (+60 deg)
  const elNorm = (elDeg + 30) / 90;
  const n1BaseHz = 6500 + 4000 * hrtfClamp(elNorm, -0.18, 1.25);
  const n1Hz = hrtfClamp(n1BaseHz - 340 * rearAmount + 180 * cosAlpha, 5300, 11800);
  const n1DepthDb = -(13.5 + 2.5 * Math.max(0, cosAlpha) - 3.0 * rearAmount);
  const n1Q = 5.2;

  // N2 Secondary Pinna Notch: tracks smoothly above N1 (~9.6 kHz at -30 deg -> ~15.1 kHz at +60 deg)
  const n2Hz = hrtfClamp(n1Hz * 1.38 + 650, 8800, 16500);
  const n2DepthDb = -(9.5 + 1.8 * Math.max(0, cosAlpha) - 2.0 * rearAmount);
  const n2Q = 6.2;

  // Front/Back pinna-flange cue: rear flange shadows >5.2 kHz and lifts Blauert 1.35 kHz rear band
  const pinnaFlangeFreqHz = 5200;
  const pinnaFlangeDb = 1.2 * frontAmount - 6.2 * rearAmount;
  const rearBandFreqHz = 1350;
  const rearBandGainDb = 2.0 * rearAmount;
  const rearBandQ = 1.6;

  // Torso / shoulder reflection delay & gain (Algazi/Brown-Duda snowman geometry)
  const shoulderVis = hrtfClamp((elDeg + 35) / 50, 0, 1);
  const torsoDelaySec =
    (KEMAR_SHOULDER_DROP / SPEED_OF_SOUND) *
    (0.72 + 0.92 * Math.sin(Math.max(-0.45, elRad))) *
    (0.85 + 0.15 * Math.max(0, cosAlpha));
  const torsoGain =
    0.24 *
    shoulderVis *
    (0.58 + 0.42 * (0.5 + 0.5 * frontness)) *
    (0.72 + 0.28 * (0.5 + 0.5 * cosAlpha));
  const torsoLowpassHz = 2400;

  return {
    ear,
    azimuthRad: az,
    azimuthDeg: (az * 180) / Math.PI,
    elevationRad: elRad,
    elevationDeg: elDeg,
    cosAlpha,
    frontness,
    itdSec,
    itdMs: itdSec * 1000,
    earDelaySec,
    headShadowFreqHz,
    headShadowDb,
    broadbandIldDb,
    conchaHz,
    conchaGainDb,
    conchaQ,
    n1Hz,
    n1DepthDb,
    n1Q,
    n2Hz,
    n2DepthDb,
    n2Q,
    pinnaFlangeFreqHz,
    pinnaFlangeDb,
    rearBandFreqHz,
    rearBandGainDb,
    rearBandQ,
    torsoDelaySec,
    torsoDelayMs: torsoDelaySec * 1000,
    torsoGain,
    torsoLowpassHz,
  };
}

/**
 * RBJ Peaking EQ biquad coefficients (normalized so a0 = 1).
 */
function hrtfBiquadPeak(freqHz, sampleRate, q, gainDb) {
  const f = hrtfClamp(freqHz, 30, sampleRate * 0.465);
  if (Math.abs(gainDb) < 1e-4) {
    return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));

  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

/**
 * RBJ High-Shelf biquad coefficients (normalized so a0 = 1, exact unity gain at DC).
 */
function hrtfBiquadHighShelf(freqHz, sampleRate, gainDb, slope = 0.85) {
  const f = hrtfClamp(freqHz, 60, sampleRate * 0.46);
  if (Math.abs(gainDb) < 1e-4) {
    return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }
  const A = Math.pow(10, gainDb / 40);
  const sqrtA = Math.sqrt(A);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = (sinW * 0.5) * Math.sqrt(Math.max(1e-4, (A + 1 / A) * (1 / slope - 1) + 2));
  const twoSqrtAAlpha = 2 * sqrtA * alpha;

  const a0 = (A + 1) - (A - 1) * cosW + twoSqrtAAlpha;
  return {
    b0: (A * ((A + 1) + (A - 1) * cosW + twoSqrtAAlpha)) / a0,
    b1: (-2 * A * ((A - 1) + (A + 1) * cosW)) / a0,
    b2: (A * ((A + 1) + (A - 1) * cosW - twoSqrtAAlpha)) / a0,
    a1: (2 * ((A - 1) - (A + 1) * cosW)) / a0,
    a2: ((A + 1) - (A - 1) * cosW - twoSqrtAAlpha) / a0,
  };
}

/**
 * Build ordered cascade of biquad stages for one ear from structural KEMAR parameters.
 */
function buildEarFilterStages(params, sampleRate) {
  const stages = [];
  // 1. Spherical head-shadow ILD shelf (1250 Hz)
  stages.push(hrtfBiquadHighShelf(params.headShadowFreqHz, sampleRate, params.headShadowDb, 0.72));
  // 2. P1 Concha resonance (~4 kHz)
  stages.push(hrtfBiquadPeak(params.conchaHz, sampleRate, params.conchaQ, params.conchaGainDb));
  // 3. N1 Primary pinna elevation notch (6.5-10.5 kHz)
  stages.push(hrtfBiquadPeak(params.n1Hz, sampleRate, params.n1Q, params.n1DepthDb));
  // 4. N2 Secondary pinna notch (9.6-15.1 kHz)
  if (params.n2Hz < sampleRate * 0.46) {
    stages.push(hrtfBiquadPeak(params.n2Hz, sampleRate, params.n2Q, params.n2DepthDb));
  }
  // 5. Front/back pinna-flange shelf (5.2 kHz)
  if (Math.abs(params.pinnaFlangeDb) > 0.05) {
    stages.push(hrtfBiquadHighShelf(params.pinnaFlangeFreqHz, sampleRate, params.pinnaFlangeDb, 0.8));
  }
  // 6. Blauert rear-band subtle warmth (1.35 kHz)
  if (params.rearBandGainDb > 0.05) {
    stages.push(hrtfBiquadPeak(params.rearBandFreqHz, sampleRate, params.rearBandQ, params.rearBandGainDb));
  }
  return stages;
}

/**
 * Apply a single biquad filter in-place (Direct Form II Transposed).
 */
function runBiquadInPlace(buf, c) {
  const { b0, b1, b2, a1, a2 } = c;
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    buf[i] = y;
  }
}

/**
 * Apply a 1st-order Thiran allpass fractional delay in-place for exact unity-magnitude sub-sample ITD.
 * Accepts fractional delay delta in [0.5, 1.5] -> a = (1 - delta) / (1 + delta) in [-0.2, +0.333].
 */
function runThiranAllpassInPlace(buf, delta) {
  const d = hrtfClamp(delta, 0.5, 1.5);
  const a = (1 - d) / (1 + d);
  let xPrev = 0;
  let yPrev = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = a * x + xPrev - a * yPrev;
    buf[i] = y;
    xPrev = x;
    yPrev = y;
  }
}

/**
 * Synthesize one ear's time-domain KEMAR HRIR (Float32Array of length N).
 */
function synthesizeEarHRIR(params, sampleRate, length) {
  const out = new Float32Array(length);
  const broadbandGain = Math.pow(10, params.broadbandIldDb / 20) * 0.78;

  // Total propagation delay in samples (including constant 2-sample headroom)
  const delaySamples = HRTF_BASE_OFFSET_SAMPLES + params.earDelaySec * sampleRate;
  const intDelay = Math.max(0, Math.floor(delaySamples - 0.5));
  const fracDelta = delaySamples - intDelay; // lies in [0.5, 1.5]

  if (intDelay < length) {
    out[intDelay] = broadbandGain;
  }

  // Exact unity-magnitude fractional delay when needed
  if (Math.abs(fracDelta) > 1e-4) {
    runThiranAllpassInPlace(out, fracDelta);
  }

  // Cascade structural head-shadow, concha resonance, N1/N2 pinna notches, and front/back flange filters
  const stages = buildEarFilterStages(params, sampleRate);
  for (let s = 0; s < stages.length; s++) {
    runBiquadInPlace(out, stages[s]);
  }

  // Add elevation-dependent torso/shoulder reflection echo (low-passed at 2.4 kHz)
  if (params.torsoGain > 0.005) {
    const torsoDelaySamples = params.torsoDelaySec * sampleRate;
    const torsoTotalDelay = delaySamples + torsoDelaySamples;
    const tInt = Math.floor(torsoTotalDelay);
    const tFrac = torsoTotalDelay - tInt;
    const torsoAmp = broadbandGain * params.torsoGain;
    // 1-pole lowpass coefficient alpha = 1 - exp(-2*pi*fc/fs)
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * params.torsoLowpassHz) / sampleRate);

    let lpState = 0;
    for (let i = Math.max(0, tInt); i < length; i++) {
      let x = 0;
      if (i === tInt) x = torsoAmp * (1 - tFrac);
      else if (i === tInt + 1) x = torsoAmp * tFrac;
      lpState += lpAlpha * (x - lpState);
      out[i] += lpState;
    }
  }

  // Gentle cosine fade-out on final 16 samples to prevent any truncation click
  const fadeLen = Math.min(16, Math.floor(length * 0.15));
  const fadeStart = length - fadeLen;
  for (let i = 0; i < fadeLen; i++) {
    const w = 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / (fadeLen + 1)));
    out[fadeStart + i] *= w;
  }

  return out;
}

/**
 * Synthesize a complete stereo KEMAR / MIT structural HRIR pair for any 3D (azimuth, elevation) direction.
 */
export function synthesizeKEMARHRIR(azimuthRad, elevationDeg = 0, options = {}) {
  const sampleRate = options.sampleRate || 44100;
  const length = options.length || Math.max(96, Math.round((DEFAULT_HRIR_LENGTH * sampleRate) / 44100));

  const paramsL = computePinnaParameters(azimuthRad, elevationDeg, 'left');
  const paramsR = computePinnaParameters(azimuthRad, elevationDeg, 'right');

  const left = synthesizeEarHRIR(paramsL, sampleRate, length);
  const right = synthesizeEarHRIR(paramsR, sampleRate, length);

  return {
    left,
    right,
    length,
    sampleRate,
    itdSec: paramsL.itdSec,
    itdMs: paramsL.itdMs,
    azimuthRad: paramsL.azimuthRad,
    elevationDeg: paramsL.elevationDeg,
    params: {
      left: paramsL,
      right: paramsR,
    },
  };
}

/**
 * Evaluate complex response H(e^{jw}) of a single biquad stage at angular frequency w (rad/sample).
 */
function evalBiquadComplex(c, cosW, sinW, cos2W, sin2W) {
  const numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
  const numIm = -c.b1 * sinW - c.b2 * sin2W;
  const denRe = 1 + c.a1 * cosW + c.a2 * cos2W;
  const denIm = -c.a1 * sinW - c.a2 * sin2W;
  const denMag2 = Math.max(1e-18, denRe * denRe + denIm * denIm);
  return {
    re: (numRe * denRe + numIm * denIm) / denMag2,
    im: (numIm * denRe - numRe * denIm) / denMag2,
  };
}

/**
 * Compute analytical Left/Right HRTF magnitude transfer functions (in dB) over log-spaced
 * frequencies (default 500 Hz to 16 kHz, 64 bins) for HUD visualization & acoustic inspection.
 * Supports both 'kemar' (full structural pinna + torso model) and 'simple' (legacy ITD/ILD 3-tap).
 */
export function computeHRTFTransferFunction(azimuthRad, elevationDeg = 0, options = {}) {
  const sampleRate = options.sampleRate || 44100;
  const mode = options.mode === HRTF_MODES.SIMPLE ? HRTF_MODES.SIMPLE : HRTF_MODES.KEMAR;
  const bins = options.bins || 64;
  const fMin = options.fMin || 500;
  const fMax = Math.min(options.fMax || 16000, sampleRate * 0.47);

  const freqs = new Float32Array(bins);
  const leftDb = new Float32Array(bins);
  const rightDb = new Float32Array(bins);

  const paramsL = computePinnaParameters(azimuthRad, elevationDeg, 'left');
  const paramsR = computePinnaParameters(azimuthRad, elevationDeg, 'right');

  if (mode === HRTF_MODES.SIMPLE) {
    // Legacy Woodworth ITD + scalar ILD + 3-tap contralateral lowpass model
    const az = paramsL.azimuthRad;
    const sinAz = Math.sin(az);
    const frontBackGain = 0.86 + 0.14 * Math.cos(az);
    const ildDb = 5.5 * sinAz;
    const gainL = Math.pow(10, -ildDb / 20) * frontBackGain;
    const gainR = Math.pow(10, ildDb / 20) * frontBackGain;
    const shadowL = sinAz > 0 ? Math.min(0.75, sinAz * 0.72) : 0.08;
    const shadowR = sinAz < 0 ? Math.min(0.75, -sinAz * 0.72) : 0.08;

    const eval3Tap = (gain, sh, w) => {
      const h0 = 1 - sh * 0.55;
      const h1 = sh * 0.42;
      const h2 = sh * 0.13;
      const re = h0 + h1 * Math.cos(w) + h2 * Math.cos(2 * w);
      const im = -h1 * Math.sin(w) - h2 * Math.sin(2 * w);
      return 20 * Math.log10(Math.max(1e-5, gain * Math.hypot(re, im)));
    };

    for (let k = 0; k < bins; k++) {
      const f = fMin * Math.pow(fMax / fMin, k / (bins - 1));
      freqs[k] = f;
      const w = (2 * Math.PI * f) / sampleRate;
      leftDb[k] = eval3Tap(gainL, shadowL, w);
      rightDb[k] = eval3Tap(gainR, shadowR, w);
    }

    return {
      mode,
      freqs,
      leftDb,
      rightDb,
      azimuthDeg: paramsL.azimuthDeg,
      elevationDeg: paramsL.elevationDeg,
      itdMs: paramsL.itdMs,
      ildDb: ildDb * 2,
      n1Hz: null,
      n2Hz: null,
      conchaHz: null,
      params: { left: paramsL, right: paramsR },
    };
  }

  const stagesL = buildEarFilterStages(paramsL, sampleRate);
  const stagesR = buildEarFilterStages(paramsR, sampleRate);

  const evalEarDb = (params, stages, f) => {
    const w = (2 * Math.PI * f) / sampleRate;
    const cosW = Math.cos(w);
    const sinW = Math.sin(w);
    const cos2W = Math.cos(2 * w);
    const sin2W = Math.sin(2 * w);

    let re = Math.pow(10, params.broadbandIldDb / 20);
    let im = 0;

    for (let s = 0; s < stages.length; s++) {
      const h = evalBiquadComplex(stages[s], cosW, sinW, cos2W, sin2W);
      const nRe = re * h.re - im * h.im;
      const nIm = re * h.im + im * h.re;
      re = nRe;
      im = nIm;
    }

    // Add coherent torso reflection contribution: g * H_lp(w) * e^{-j w tau_samples}
    if (params.torsoGain > 0.005) {
      const lpAlpha = 1 - Math.exp((-2 * Math.PI * params.torsoLowpassHz) / sampleRate);
      // 1-pole LP H(z) = alpha / (1 - (1-alpha) z^{-1})
      const a = 1 - lpAlpha;
      const lpDenRe = 1 - a * cosW;
      const lpDenIm = a * sinW;
      const lpDenMag2 = Math.max(1e-12, lpDenRe * lpDenRe + lpDenIm * lpDenIm);
      const lpRe = (lpAlpha * lpDenRe) / lpDenMag2;
      const lpIm = (-lpAlpha * lpDenIm) / lpDenMag2;

      const phase = -w * (params.torsoDelaySec * sampleRate);
      const eRe = Math.cos(phase);
      const eIm = Math.sin(phase);

      const tScale = Math.pow(10, params.broadbandIldDb / 20) * params.torsoGain;
      re += tScale * (lpRe * eRe - lpIm * eIm);
      im += tScale * (lpRe * eIm + lpIm * eRe);
    }

    return 20 * Math.log10(Math.max(1e-5, Math.hypot(re, im)));
  };

  for (let k = 0; k < bins; k++) {
    const f = fMin * Math.pow(fMax / fMin, k / (bins - 1));
    freqs[k] = f;
    leftDb[k] = evalEarDb(paramsL, stagesL, f);
    rightDb[k] = evalEarDb(paramsR, stagesR, f);
  }

  // Nominal ipsilateral/mean N1 frequency for readout display
  const meanN1Hz = 0.5 * (paramsL.n1Hz + paramsR.n1Hz);
  const meanN2Hz = 0.5 * (paramsL.n2Hz + paramsR.n2Hz);
  const meanConchaHz = 0.5 * (paramsL.conchaHz + paramsR.conchaHz);
  const approxIldDb =
    (paramsR.headShadowDb + paramsR.broadbandIldDb) -
    (paramsL.headShadowDb + paramsL.broadbandIldDb);

  return {
    mode,
    freqs,
    leftDb,
    rightDb,
    azimuthDeg: paramsL.azimuthDeg,
    elevationDeg: paramsL.elevationDeg,
    itdMs: paramsL.itdMs,
    ildDb: approxIldDb,
    n1Hz: meanN1Hz,
    n2Hz: meanN2Hz,
    conchaHz: meanConchaHz,
    params: { left: paramsL, right: paramsR },
  };
}

/**
 * Evaluate exact DFT magnitude (in dB) of a time-domain HRIR at any frequency freqHz.
 * Useful for deterministic spectral verification of synthesized HRIRs and pinna notch tracking.
 */
export function measureHRIRMagnitudeDb(hrirChannel, sampleRate, freqHz) {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let n = 0; n < hrirChannel.length; n++) {
    const x = hrirChannel[n];
    re += x * Math.cos(w * n);
    im -= x * Math.sin(w * n);
  }
  return 20 * Math.log10(Math.max(1e-7, Math.hypot(re, im)));
}

/**
 * Locate the exact primary pinna notch (N1) minimum frequency in a time-domain HRIR channel
 * within a specified search band (default 5.2 kHz to 11.8 kHz).
 */
export function findPinnaNotchFrequency(hrirChannel, sampleRate, fLow = 5200, fHigh = 11800, stepHz = 50) {
  let minFreq = fLow;
  let minDb = Infinity;
  for (let f = fLow; f <= fHigh; f += stepHz) {
    const db = measureHRIRMagnitudeDb(hrirChannel, sampleRate, f);
    if (db < minDb) {
      minDb = db;
      minFreq = f;
    }
  }
  return { freqHz: minFreq, magDb: minDb };
}
