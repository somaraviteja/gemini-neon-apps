/**
 * Sonic Glass — Pure-JS Custom Audio (WAV/PCM/Float) Decoder, Waveform Sparkline,
 * RMS/Peak Envelope Detector, FDTD Voice Injection Mapper & Live Microphone Guard.
 *
 * Zero external dependencies; 100% deterministic and unit-testable in Node.js as well as browsers.
 */

export const WAV_FORMAT_PCM = 1;
export const WAV_FORMAT_IEEE_FLOAT = 3;
export const WAV_FORMAT_EXTENSIBLE = 0xfffe;

const MAX_WAV_CHANNELS = 32;
const MIN_WAV_SAMPLE_RATE = 1000;
const MAX_WAV_SAMPLE_RATE = 384000;

function toDataView(bufferLike) {
  if (bufferLike instanceof ArrayBuffer) {
    return new DataView(bufferLike, 0, bufferLike.byteLength);
  }
  if (ArrayBuffer.isView(bufferLike)) {
    return new DataView(bufferLike.buffer, bufferLike.byteOffset, bufferLike.byteLength);
  }
  throw new Error('Malformed WAV: expected an ArrayBuffer or TypedArray');
}

function readAscii(view, offset, length) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0xff);
  }
}

/**
 * Check whether the leading bytes look like a RIFF/WAVE container.
 */
export function isWavFileBytes(bufferLike) {
  try {
    const view = toDataView(bufferLike);
    if (view.byteLength < 12) return false;
    return readAscii(view, 0, 4) === 'RIFF' && readAscii(view, 8, 4) === 'WAVE';
  } catch (_) {
    return false;
  }
}

/**
 * Pure-JS linear resampler for mono Float32Array audio buffers.
 */
export function resampleLinear(samples, srcRate, dstRate) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (!Number.isFinite(srcRate) || srcRate <= 0 || !Number.isFinite(dstRate) || dstRate <= 0) {
    throw new Error(`Invalid sample rates for resampling: srcRate=${srcRate}, dstRate=${dstRate}`);
  }
  if (Math.abs(srcRate - dstRate) < 1e-6) {
    return new Float32Array(samples);
  }

  const srcLen = samples.length;
  const dstLen = Math.max(1, Math.round((srcLen * dstRate) / srcRate));
  const out = new Float32Array(dstLen);
  if (dstLen === 1) {
    out[0] = Number.isFinite(samples[0]) ? samples[0] : 0;
    return out;
  }

  const ratio = srcRate / dstRate;
  const lastIdx = srcLen - 1;
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const i0 = Math.min(lastIdx, Math.floor(pos));
    const i1 = Math.min(lastIdx, i0 + 1);
    const frac = pos - i0;
    const s0 = Number.isFinite(samples[i0]) ? samples[i0] : 0;
    const s1 = Number.isFinite(samples[i1]) ? samples[i1] : 0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Peak-normalize a Float32Array audio buffer with bounded gain and hard [-1, 1] safety clamp.
 */
export function normalizeAudioPeak(samples, targetPeak = 0.92, options = {}) {
  const safeTarget = Math.max(0.05, Math.min(1.0, Number(targetPeak) || 0.92));
  const maxGain = Math.max(1.0, Number(options.maxGain) || 16.0);
  const preventBoost = Boolean(options.preventBoost);

  const N = samples ? samples.length : 0;
  const out = new Float32Array(N);
  if (N === 0) {
    return { samples: out, peakBefore: 0, peakAfter: 0, gain: 1 };
  }

  let peakBefore = 0;
  for (let i = 0; i < N; i++) {
    const v = Number.isFinite(samples[i]) ? Math.abs(samples[i]) : 0;
    if (v > peakBefore) peakBefore = v;
  }

  if (peakBefore < 1e-9) {
    return { samples: out, peakBefore: 0, peakAfter: 0, gain: 1 };
  }

  let gain = safeTarget / peakBefore;
  if (preventBoost && gain > 1.0) gain = 1.0;
  if (gain > maxGain) gain = maxGain;

  let peakAfter = 0;
  for (let i = 0; i < N; i++) {
    const raw = Number.isFinite(samples[i]) ? samples[i] * gain : 0;
    const clamped = Math.max(-1.0, Math.min(1.0, raw));
    out[i] = clamped;
    const a = Math.abs(clamped);
    if (a > peakAfter) peakAfter = a;
  }

  return { samples: out, peakBefore, peakAfter, gain };
}

/**
 * Compute RMS, Peak, and dBFS for a Float32Array audio segment.
 */
export function computeBufferRmsPeak(samples) {
  if (!samples || samples.length === 0) {
    return { rms: 0, peak: 0, dbFs: -96 };
  }
  let sumSq = 0;
  let peak = 0;
  const N = samples.length;
  for (let i = 0; i < N; i++) {
    const s = Number.isFinite(samples[i]) ? samples[i] : 0;
    sumSq += s * s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sumSq / N);
  const dbFs = rms > 1e-5 ? Math.max(-96, 20 * Math.log10(rms)) : -96;
  return { rms, peak, dbFs };
}

/**
 * Downsample audio buffer into a peak waveform sparkline array (0..1 per bin).
 */
export function computeWaveformSparkline(samples, numBins = 64) {
  const bins = Math.max(8, Math.min(256, Math.floor(numBins) || 64));
  const out = new Float32Array(bins);
  if (!samples || samples.length === 0) return out;

  const N = samples.length;
  let globalMax = 0;
  for (let b = 0; b < bins; b++) {
    const start = Math.floor((b * N) / bins);
    const end = Math.max(start + 1, Math.floor(((b + 1) * N) / bins));
    let binPeak = 0;
    for (let i = start; i < end && i < N; i++) {
      const a = Number.isFinite(samples[i]) ? Math.abs(samples[i]) : 0;
      if (a > binPeak) binPeak = a;
    }
    out[b] = binPeak;
    if (binPeak > globalMax) globalMax = binPeak;
  }

  if (globalMax > 1e-6) {
    const inv = 1 / globalMax;
    for (let b = 0; b < bins; b++) {
      out[b] = Math.max(0, Math.min(1, out[b] * inv));
    }
  }
  return out;
}

/**
 * Pure-JS RIFF/WAV Encoder (8/16/24/32-bit PCM & 32-bit IEEE Float, mono or multi-channel).
 * Deterministic and zero-dependency; ideal for offline generation & round-trip verification.
 */
export function encodeWavBuffer(channelsOrMono, options = {}) {
  const channels = Array.isArray(channelsOrMono) ? channelsOrMono : [channelsOrMono];
  if (channels.length < 1 || channels.length > MAX_WAV_CHANNELS) {
    throw new Error(`Unsupported channel count: ${channels.length}`);
  }
  const numChannels = channels.length;
  const frameCount = channels[0] ? channels[0].length : 0;
  for (let c = 1; c < numChannels; c++) {
    if (!channels[c] || channels[c].length !== frameCount) {
      throw new Error('All WAV channels must have identical frame count');
    }
  }

  const sampleRate = Math.round(Number(options.sampleRate) || 44100);
  if (sampleRate < MIN_WAV_SAMPLE_RATE || sampleRate > MAX_WAV_SAMPLE_RATE) {
    throw new Error(`Invalid WAV sample rate: ${sampleRate}`);
  }

  const audioFormat = options.audioFormat != null
    ? options.audioFormat
    : options.float
      ? WAV_FORMAT_IEEE_FLOAT
      : WAV_FORMAT_PCM;

  const bitsPerSample = Number(options.bitsPerSample) || (audioFormat === WAV_FORMAT_IEEE_FLOAT ? 32 : 16);

  if (audioFormat === WAV_FORMAT_PCM) {
    if (![8, 16, 24, 32].includes(bitsPerSample)) {
      throw new Error(`Unsupported PCM bit depth: ${bitsPerSample}`);
    }
  } else if (audioFormat === WAV_FORMAT_IEEE_FLOAT) {
    if (bitsPerSample !== 32) {
      throw new Error(`Unsupported IEEE float bit depth: ${bitsPerSample}`);
    }
  } else {
    throw new Error(`Unsupported WAV audioFormat: ${audioFormat}`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frameCount * blockAlign;
  const totalBytes = 44 + dataSize;

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);

  // RIFF header
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');

  // fmt chunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < numChannels; c++) {
      const raw = channels[c][i];
      const s = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;

      if (audioFormat === WAV_FORMAT_IEEE_FLOAT) {
        view.setFloat32(offset, s, true);
        offset += 4;
      } else if (bitsPerSample === 8) {
        const u8 = Math.max(0, Math.min(255, Math.round(s < 0 ? s * 128 + 128 : s * 127 + 128)));
        view.setUint8(offset, u8);
        offset += 1;
      } else if (bitsPerSample === 16) {
        const i16 = Math.max(-32768, Math.min(32767, Math.round(s < 0 ? s * 32768 : s * 32767)));
        view.setInt16(offset, i16, true);
        offset += 2;
      } else if (bitsPerSample === 24) {
        const i24 = Math.max(-8388608, Math.min(8388607, Math.round(s < 0 ? s * 8388608 : s * 8388607)));
        view.setUint8(offset, i24 & 0xff);
        view.setUint8(offset + 1, (i24 >> 8) & 0xff);
        view.setUint8(offset + 2, (i24 >> 16) & 0xff);
        offset += 3;
      } else if (bitsPerSample === 32) {
        const i32 = Math.max(-2147483648, Math.min(2147483647, Math.round(s < 0 ? s * 2147483648 : s * 2147483647)));
        view.setInt32(offset, i32, true);
        offset += 4;
      }
    }
  }

  return buffer;
}

/**
 * Pure-JS RIFF/WAV Parser & Decoder.
 * Supports 8/16/24/32-bit PCM and 32-bit IEEE float WAVs (including WAVE_FORMAT_EXTENSIBLE),
 * multi-channel -> mono downmixing, optional linear resampling, and peak normalization.
 */
export function parseWavBuffer(bufferLike, options = {}) {
  const view = toDataView(bufferLike);
  const byteLength = view.byteLength;

  if (byteLength < 44) {
    throw new Error(`Malformed WAV: file too short (${byteLength} bytes, minimum 44)`);
  }

  const riffId = readAscii(view, 0, 4);
  const waveId = readAscii(view, 8, 4);
  if (riffId !== 'RIFF' || waveId !== 'WAVE') {
    throw new Error(`Malformed WAV: invalid RIFF/WAVE header ("${riffId}"/"${waveId}")`);
  }

  let fmtFound = false;
  let audioFormat = 0;
  let numChannels = 0;
  let originalSampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;

  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= byteLength) {
    const chunkId = readAscii(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const payloadStart = pos + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || payloadStart + chunkSize > byteLength) {
        throw new Error(`Malformed WAV: truncated fmt chunk (size=${chunkSize})`);
      }
      audioFormat = view.getUint16(payloadStart, true);
      numChannels = view.getUint16(payloadStart + 2, true);
      originalSampleRate = view.getUint32(payloadStart + 4, true);
      blockAlign = view.getUint16(payloadStart + 12, true);
      bitsPerSample = view.getUint16(payloadStart + 14, true);

      if (audioFormat === WAV_FORMAT_EXTENSIBLE) {
        if (chunkSize < 40) {
          throw new Error('Malformed WAV: WAVE_FORMAT_EXTENSIBLE fmt chunk < 40 bytes');
        }
        const subFormat = view.getUint16(payloadStart + 24, true);
        audioFormat = subFormat;
      }
      fmtFound = true;
    } else if (chunkId === 'data') {
      if (payloadStart + chunkSize > byteLength) {
        throw new Error(
          `Malformed WAV: data chunk exceeds file size (declared ${chunkSize}, available ${byteLength - payloadStart})`
        );
      }
      dataOffset = payloadStart;
      dataSize = chunkSize;
      break;
    } else {
      // Unknown/metadata chunk (JUNK, LIST, fact, bext, etc.) — must stay within file bounds
      if (payloadStart + chunkSize > byteLength) {
        throw new Error(`Malformed WAV: chunk "${chunkId}" exceeds file bounds`);
      }
    }

    // RIFF chunks are word-aligned (even byte boundary)
    pos = payloadStart + chunkSize + (chunkSize & 1);
  }

  if (!fmtFound) {
    throw new Error('Malformed WAV: missing fmt chunk');
  }
  if (dataOffset < 0) {
    throw new Error('Malformed WAV: missing data chunk');
  }
  if (numChannels < 1 || numChannels > MAX_WAV_CHANNELS) {
    throw new Error(`Malformed WAV: invalid channel count (${numChannels})`);
  }
  if (originalSampleRate < MIN_WAV_SAMPLE_RATE || originalSampleRate > MAX_WAV_SAMPLE_RATE) {
    throw new Error(`Malformed WAV: invalid sample rate (${originalSampleRate} Hz)`);
  }

  let formatName = 'pcm';
  if (audioFormat === WAV_FORMAT_PCM) {
    if (![8, 16, 24, 32].includes(bitsPerSample)) {
      throw new Error(`Unsupported WAV PCM bit depth: ${bitsPerSample}-bit`);
    }
    formatName = 'pcm';
  } else if (audioFormat === WAV_FORMAT_IEEE_FLOAT) {
    if (bitsPerSample !== 32) {
      throw new Error(`Unsupported WAV IEEE float bit depth: ${bitsPerSample}-bit`);
    }
    formatName = 'ieee-float';
  } else {
    throw new Error(`Unsupported WAV format code: ${audioFormat} (only PCM=1 and IEEE Float=3 supported)`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const expectedBlockAlign = numChannels * bytesPerSample;
  const frameStride = blockAlign >= expectedBlockAlign ? blockAlign : expectedBlockAlign;
  const originalFrameCount = Math.floor(dataSize / frameStride);

  if (originalFrameCount < 1) {
    throw new Error('Malformed WAV: data chunk contains zero audio frames');
  }

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(new Float32Array(originalFrameCount));
  }
  const monoRaw = new Float32Array(originalFrameCount);
  const invChannels = 1 / numChannels;

  for (let f = 0; f < originalFrameCount; f++) {
    const frameBase = dataOffset + f * frameStride;
    let sum = 0;

    for (let c = 0; c < numChannels; c++) {
      const off = frameBase + c * bytesPerSample;
      let sample = 0;

      if (audioFormat === WAV_FORMAT_IEEE_FLOAT) {
        sample = view.getFloat32(off, true);
        if (!Number.isFinite(sample)) sample = 0;
      } else if (bitsPerSample === 8) {
        const u8 = view.getUint8(off);
        sample = u8 < 128 ? (u8 - 128) / 128 : (u8 - 128) / 127;
      } else if (bitsPerSample === 16) {
        const i16 = view.getInt16(off, true);
        sample = i16 < 0 ? i16 / 32768 : i16 / 32767;
      } else if (bitsPerSample === 24) {
        const b0 = view.getUint8(off);
        const b1 = view.getUint8(off + 1);
        const b2 = view.getUint8(off + 2);
        let i24 = b0 | (b1 << 8) | (b2 << 16);
        if (i24 & 0x800000) i24 |= ~0xffffff;
        sample = i24 < 0 ? i24 / 8388608 : i24 / 8388607;
      } else if (bitsPerSample === 32) {
        const i32 = view.getInt32(off, true);
        sample = i32 < 0 ? i32 / 2147483648 : i32 / 2147483647;
      }

      channels[c][f] = sample;
      sum += sample;
    }

    monoRaw[f] = sum * invChannels;
  }

  let sampleRate = originalSampleRate;
  let mono = monoRaw;
  if (options.targetSampleRate && Math.abs(options.targetSampleRate - originalSampleRate) > 1e-6) {
    mono = resampleLinear(monoRaw, originalSampleRate, options.targetSampleRate);
    sampleRate = options.targetSampleRate;
  }

  const rawStats = computeBufferRmsPeak(mono);
  let peakRaw = rawStats.peak;

  if (options.normalizePeak) {
    const targetPeak = typeof options.normalizePeak === 'number' ? options.normalizePeak : 0.92;
    const norm = normalizeAudioPeak(mono, targetPeak, options);
    mono = norm.samples;
  }

  const finalStats = computeBufferRmsPeak(mono);
  const sparkline = computeWaveformSparkline(mono, options.sparklineBins || 64);

  return {
    format: formatName,
    audioFormat,
    numChannels,
    sampleRate,
    originalSampleRate,
    bitsPerSample,
    frameCount: mono.length,
    originalFrameCount,
    durationSec: originalFrameCount / originalSampleRate,
    peakRaw,
    peak: finalStats.peak,
    rms: finalStats.rms,
    mono,
    channels,
    sparkline,
  };
}

/**
 * Decode an uploaded/dropped audio ArrayBuffer:
 * - Uses deterministic pure-JS `parseWavBuffer` for RIFF/WAV files (8/16/24/32-bit PCM & 32-bit float)
 * - Falls back to `AudioContext.decodeAudioData` for MP3/OGG/FLAC/M4A/AAC/WebM (or compressed WAVs)
 */
export async function decodeAudioFileBuffer(arrayBuffer, filename = 'custom.wav', audioCtx = null, options = {}) {
  const safeName = String(filename || 'custom-audio').trim() || 'custom-audio';
  const targetSampleRate = options.targetSampleRate || (audioCtx ? audioCtx.sampleRate : 44100);
  const normalizePeak = options.normalizePeak != null ? options.normalizePeak : 0.92;
  const sparklineBins = options.sparklineBins || 64;

  const looksLikeWav = isWavFileBytes(arrayBuffer);

  if (looksLikeWav) {
    try {
      const parsed = parseWavBuffer(arrayBuffer, {
        targetSampleRate,
        normalizePeak,
        sparklineBins,
      });
      const bitTag = parsed.audioFormat === WAV_FORMAT_IEEE_FLOAT ? '32f' : `${parsed.bitsPerSample}b`;
      return {
        name: safeName,
        formatLabel: `WAV ${bitTag}`,
        decodedVia: 'wav-parser',
        numChannels: parsed.numChannels,
        sampleRate: parsed.sampleRate,
        originalSampleRate: parsed.originalSampleRate,
        durationSec: parsed.durationSec,
        peak: parsed.peak,
        rms: parsed.rms,
        mono: parsed.mono,
        sparkline: parsed.sparkline,
      };
    } catch (wavErr) {
      // If it's an exotic compressed WAV (e.g. ADPCM) and Web Audio is available, try decodeAudioData next
      if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') {
        throw wavErr;
      }
    }
  }

  if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') {
    throw new Error('Unsupported audio format: drop a PCM/Float WAV file or use a browser with Web Audio decoding.');
  }

  const copy = arrayBuffer.slice(0);
  let audioBuf;
  try {
    audioBuf = await audioCtx.decodeAudioData(copy);
  } catch (_) {
    throw new Error(`Could not decode "${safeName}" — unsupported or corrupted audio file.`);
  }

  const numChannels = Math.max(1, audioBuf.numberOfChannels);
  const len = audioBuf.length;
  if (len < 1) {
    throw new Error(`Audio file "${safeName}" contains zero samples.`);
  }

  const monoRaw = new Float32Array(len);
  const invCh = 1 / numChannels;
  for (let c = 0; c < numChannels; c++) {
    const chData = audioBuf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      monoRaw[i] += chData[i] * invCh;
    }
  }

  const originalSampleRate = audioBuf.sampleRate;
  let mono = monoRaw;
  let sampleRate = originalSampleRate;
  if (Math.abs(targetSampleRate - originalSampleRate) > 1e-6) {
    mono = resampleLinear(monoRaw, originalSampleRate, targetSampleRate);
    sampleRate = targetSampleRate;
  }

  if (normalizePeak) {
    const targetPeak = typeof normalizePeak === 'number' ? normalizePeak : 0.92;
    mono = normalizeAudioPeak(mono, targetPeak).samples;
  }

  const stats = computeBufferRmsPeak(mono);
  const sparkline = computeWaveformSparkline(mono, sparklineBins);
  const extMatch = safeName.match(/\.([a-z0-9]{2,5})$/i);
  const extLabel = extMatch ? extMatch[1].toUpperCase() : 'AUDIO';

  return {
    name: safeName,
    formatLabel: extLabel,
    decodedVia: 'webaudio',
    numChannels,
    sampleRate,
    originalSampleRate,
    durationSec: len / originalSampleRate,
    peak: stats.peak,
    rms: stats.rms,
    mono,
    sparkline,
  };
}

/**
 * Map live input RMS level (0..1) into a physically bounded FDTD source pulse amplitude.
 * Enforces a clean noise-gate floor so ambient room noise does not flood the wavefield,
 * and caps maximum amplitude so CFL stability and HDR visualization stay crisp.
 */
export function computeFdtdInjectionFromRms(rms, options = {}) {
  const noiseFloor = options.noiseFloor != null ? options.noiseFloor : 0.018;
  const maxRms = options.maxRms != null ? options.maxRms : 0.42;
  const minAmplitude = options.minAmplitude != null ? options.minAmplitude : 0.35;
  const maxAmplitude = options.maxAmplitude != null ? options.maxAmplitude : 3.4;
  const gamma = options.gamma != null ? options.gamma : 0.72;

  const safeRms = Number.isFinite(rms) ? Math.max(0, rms) : 0;
  if (safeRms <= noiseFloor) {
    return { active: false, normalized: 0, amplitude: 0 };
  }

  const span = Math.max(1e-4, maxRms - noiseFloor);
  const lin = Math.max(0, Math.min(1, (safeRms - noiseFloor) / span));
  const curved = Math.pow(lin, gamma);
  const amplitude = minAmplitude + curved * (maxAmplitude - minAmplitude);

  return {
    active: true,
    normalized: curved,
    amplitude: Math.max(0, Math.min(maxAmplitude, amplitude)),
  };
}

/**
 * Stateful RMS/Peak envelope follower for live microphone metering, acoustic feedback guard,
 * and voice-synchronized FDTD acoustic wavefield injection.
 */
export class AudioEnvelopeFollower {
  constructor(options = {}) {
    this.noiseFloor = options.noiseFloor != null ? options.noiseFloor : 0.018;
    this.maxRms = options.maxRms != null ? options.maxRms : 0.42;
    this.minAmplitude = options.minAmplitude != null ? options.minAmplitude : 0.45;
    this.maxAmplitude = options.maxAmplitude != null ? options.maxAmplitude : 3.4;
    this.minPulseIntervalSec = options.minPulseIntervalSec != null ? options.minPulseIntervalSec : 0.095;
    this.onsetRatio = options.onsetRatio != null ? options.onsetRatio : 1.45;
    this.feedbackRmsThreshold = options.feedbackRmsThreshold != null ? options.feedbackRmsThreshold : 0.78;
    this.feedbackHoldSec = options.feedbackHoldSec != null ? options.feedbackHoldSec : 0.45;

    this.reset();
  }

  reset() {
    this.smoothedRms = 0;
    this.smoothedPeak = 0;
    this.peakHold = 0;
    this.peakHoldTimer = 0;
    this.prevRms = 0;
    this.cooldownSec = 0;
    this.feedbackAccumSec = 0;
    this.feedbackWarning = false;
  }

  /**
   * Advance envelope detector by `dtSec` with instantaneous `(rms, peak)`.
   * Returns live meter state + whether a voice-synced FDTD pulse should be injected this frame.
   */
  update(rms, peak = rms, dtSec = 1 / 60, options = {}) {
    const dt = Number.isFinite(dtSec) ? Math.max(0.001, Math.min(0.2, dtSec)) : 1 / 60;
    const safeRms = Number.isFinite(rms) ? Math.max(0, Math.min(1.5, rms)) : 0;
    const safePeak = Number.isFinite(peak) ? Math.max(safeRms, Math.min(1.5, peak)) : safeRms;

    // Fast attack / smooth release RMS & Peak ballistics
    const rmsCoeff = safeRms > this.smoothedRms ? 1 - Math.exp(-dt / 0.025) : 1 - Math.exp(-dt / 0.14);
    this.smoothedRms += (safeRms - this.smoothedRms) * rmsCoeff;

    const peakCoeff = safePeak > this.smoothedPeak ? 1 - Math.exp(-dt / 0.012) : 1 - Math.exp(-dt / 0.18);
    this.smoothedPeak += (safePeak - this.smoothedPeak) * peakCoeff;

    if (safePeak >= this.peakHold) {
      this.peakHold = safePeak;
      this.peakHoldTimer = 0.65;
    } else {
      this.peakHoldTimer -= dt;
      if (this.peakHoldTimer <= 0) {
        this.peakHold = Math.max(this.smoothedPeak, this.peakHold - dt * 0.75);
      }
    }

    // Acoustic feedback surge detection (only flagged when live monitoring is unmuted)
    const monitorMuted = Boolean(options.monitorMuted);
    if (!monitorMuted && safeRms >= this.feedbackRmsThreshold) {
      this.feedbackAccumSec += dt;
      if (this.feedbackAccumSec >= this.feedbackHoldSec) {
        this.feedbackWarning = true;
      }
    } else {
      this.feedbackAccumSec = Math.max(0, this.feedbackAccumSec - dt * 1.5);
      if (this.feedbackAccumSec <= 0.05) {
        this.feedbackWarning = false;
      }
    }

    // Voice -> FDTD injection gating (transient onset priority + rhythmic sustain cadence)
    this.cooldownSec = Math.max(0, this.cooldownSec - dt);
    const mapped = computeFdtdInjectionFromRms(Math.max(safeRms, this.smoothedRms * 0.9), {
      noiseFloor: this.noiseFloor,
      maxRms: this.maxRms,
      minAmplitude: this.minAmplitude,
      maxAmplitude: this.maxAmplitude,
    });

    const isTransientOnset =
      safeRms > this.noiseFloor * 1.6 &&
      safeRms > this.prevRms * this.onsetRatio &&
      this.cooldownSec <= this.minPulseIntervalSec * 0.45;

    let shouldEmit = false;
    let amplitude = 0;
    if (mapped.active && (this.cooldownSec <= 0 || isTransientOnset)) {
      shouldEmit = true;
      amplitude = isTransientOnset
        ? Math.min(this.maxAmplitude, mapped.amplitude * 1.15)
        : mapped.amplitude;
      this.cooldownSec = this.minPulseIntervalSec;
    }

    this.prevRms = safeRms;
    const dbFs = this.smoothedRms > 1e-5 ? Math.max(-96, 20 * Math.log10(this.smoothedRms)) : -96;

    return {
      rms: this.smoothedRms,
      peak: this.smoothedPeak,
      peakHold: this.peakHold,
      dbFs,
      normalized: mapped.normalized,
      shouldEmit,
      amplitude,
      feedbackWarning: this.feedbackWarning,
    };
  }
}

/**
 * Request raw low-latency live microphone input with echoCancellation/noiseSuppression/AGC disabled
 * so natural room acoustics can be auditioned faithfully.
 * Never throws or logs console errors when unavailable, headless, or permission-denied.
 */
export async function requestLiveMicrophone() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav || !nav.mediaDevices || typeof nav.mediaDevices.getUserMedia !== 'function') {
    return {
      ok: false,
      code: 'unsupported',
      message: 'Live microphone is unavailable in this browser or context — drop a WAV/MP3 file or use built-in stems.',
    };
  }

  try {
    const stream = await nav.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const tracks = stream && typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
    const deviceLabel = (tracks[0] && tracks[0].label) || 'Live Microphone';
    return { ok: true, stream, deviceLabel };
  } catch (err) {
    const name = (err && err.name) || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return {
        ok: false,
        code: 'permission-denied',
        message: 'Microphone permission denied — allow mic access or drop a local WAV/MP3 file to audition.',
      };
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return {
        ok: false,
        code: 'not-found',
        message: 'No microphone input device detected — drop a local WAV/MP3 file or audition built-in stems.',
      };
    }
    if (name === 'NotReadableError' || name === 'AbortError') {
      return {
        ok: false,
        code: 'in-use',
        message: 'Microphone is busy or inaccessible — close other recording apps or drop a WAV/MP3 file.',
      };
    }
    return {
      ok: false,
      code: 'error',
      message: 'Microphone could not be started — drop a local WAV/MP3 file or audition built-in stems.',
    };
  }
}
