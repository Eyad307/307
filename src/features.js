// Pure functions: turn decoded frames and audio samples into measured per-second signals.
// Nothing here guesses: each value is computed directly from the file.

export const CUT_THRESHOLD = 40;     // mean abs luma change between sampled frames that counts as a cut
export const SILENCE_DB = -45;       // a second whose mean level is below this is treated as silence
const AUDIO_WINDOW_SEC = 0.1;

// frames: array of Uint8Array (grayscale), sampled at fps frames/sec.
// samples: Float32Array of mono audio at sampleRate, or null when the file has no audio.
export function computeSignals({ frames, fps, samples, sampleRate, durationSec }) {
  const seconds = Math.max(1, Math.ceil(durationSec));
  const acc = Array.from({ length: seconds }, () => ({
    motionSum: 0, motionN: 0, brightSum: 0, brightN: 0, contrastSum: 0, contrastN: 0, cuts: 0,
  }));

  let prev = null;
  frames.forEach((frame, i) => {
    const sec = Math.min(seconds - 1, Math.floor(i / fps));
    const a = acc[sec];
    const { mean, std } = meanStd(frame);
    a.brightSum += mean; a.brightN++;
    a.contrastSum += std; a.contrastN++;
    if (prev) {
      let diff = 0;
      for (let p = 0; p < frame.length; p++) diff += Math.abs(frame[p] - prev[p]);
      const mad = diff / frame.length;
      a.motionSum += mad; a.motionN++;
      if (mad > CUT_THRESHOLD) a.cuts++;
    }
    prev = frame;
  });

  const audioDb = samples ? audioDbPerSecond(samples, sampleRate, seconds) : null;

  return acc.map((a, sec) => ({
    sec,
    motion: a.motionN ? round(a.motionSum / a.motionN, 2) : 0,
    brightness: a.brightN ? round(a.brightSum / a.brightN, 1) : null,
    contrast: a.contrastN ? round(a.contrastSum / a.contrastN, 1) : null,
    cuts: a.cuts,
    audioDb: audioDb ? audioDb[sec] : null,
    silent: audioDb ? audioDb[sec] < SILENCE_DB : null,
  }));
}

// Mean of 100 ms RMS windows (in dBFS) inside each second.
export function audioDbPerSecond(samples, sampleRate, seconds) {
  const win = Math.max(1, Math.round(sampleRate * AUDIO_WINDOW_SEC));
  const perSec = Math.round(1 / AUDIO_WINDOW_SEC);
  const sums = new Float64Array(seconds);
  const counts = new Float64Array(seconds);
  for (let w = 0, start = 0; start < samples.length; w++, start += win) {
    const end = Math.min(samples.length, start + win);
    let s2 = 0;
    for (let i = start; i < end; i++) s2 += samples[i] * samples[i];
    const rms = Math.sqrt(s2 / (end - start));
    const db = rms > 0 ? 20 * Math.log10(rms) : -120;
    const sec = Math.min(seconds - 1, Math.floor(w / perSec));
    sums[sec] += db;
    counts[sec] += 1;
  }
  return Array.from(sums, (s, i) => (counts[i] ? round(s / counts[i], 1) : -120));
}

export function meanStd(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  const mean = s / arr.length;
  let v = 0;
  for (let i = 0; i < arr.length; i++) v += (arr[i] - mean) ** 2;
  return { mean, std: Math.sqrt(v / arr.length) };
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}
