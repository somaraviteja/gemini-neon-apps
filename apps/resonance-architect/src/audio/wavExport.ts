import { SyntheticRIR } from '../sim/acoustics';

/**
 * Encode a stereo SyntheticRIR into a standard 24-bit Signed Little-Endian PCM RIFF/WAVE binary.
 * Zero external dependencies — ready for DAW convolution plugins (Logic, Ableton, Reaper, etc.).
 */
export function encodeStereoWav24(rir: SyntheticRIR): Uint8Array {
  const numFrames = Math.min(rir.left.length, rir.right.length);
  const numChannels = 2;
  const bitsPerSample = 24;
  const bytesPerSample = bitsPerSample / 8; // 3
  const blockAlign = numChannels * bytesPerSample; // 6
  const sampleRate = Math.max(8000, Math.round(rir.sampleRate));
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const totalSize = 44 + dataSize;

  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  // RIFF Chunk Descriptor
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');

  // fmt Sub-chunk (PCM format = 1)
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data Sub-chunk
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  // Pack interleaved 24-bit signed little-endian samples: [L0, R0, L1, R1, ...]
  const MAX_INT24 = 8388607; // 2^23 - 1
  const MIN_INT24 = -8388608; // -2^23
  let ptr = 44;

  for (let i = 0; i < numFrames; i++) {
    const lRaw = rir.left[i];
    const rRaw = rir.right[i];
    const lClamped = Number.isFinite(lRaw) ? Math.max(-1, Math.min(1, lRaw)) : 0;
    const rClamped = Number.isFinite(rRaw) ? Math.max(-1, Math.min(1, rRaw)) : 0;

    const lInt = Math.max(MIN_INT24, Math.min(MAX_INT24, Math.round(lClamped * MAX_INT24)));
    const rInt = Math.max(MIN_INT24, Math.min(MAX_INT24, Math.round(rClamped * MAX_INT24)));

    // Little-endian 24-bit two's complement
    bytes[ptr++] = lInt & 0xff;
    bytes[ptr++] = (lInt >> 8) & 0xff;
    bytes[ptr++] = (lInt >> 16) & 0xff;

    bytes[ptr++] = rInt & 0xff;
    bytes[ptr++] = (rInt >> 8) & 0xff;
    bytes[ptr++] = (rInt >> 16) & 0xff;
  }

  return bytes;
}

/**
 * Trigger an immediate browser file download for a 24-bit stereo WAV Room Impulse Response.
 */
export function downloadStereoWav24(rir: SyntheticRIR, presetSlug = 'custom-room'): void {
  const wavBytes = encodeStereoWav24(rir);
  const arrayCopy = new Uint8Array(wavBytes.byteLength);
  arrayCopy.set(wavBytes);
  const blob = new Blob([arrayCopy.buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);

  const safeSlug = presetSlug.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const fileName = `resonance-architect-${safeSlug}-${Math.round(rir.sampleRate)}hz-24bit-rir.wav`;

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
