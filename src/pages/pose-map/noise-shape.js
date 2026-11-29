// The noise filter of Motion Morph's fricatives (and of the syllables'
// bursts): how a recording's frequency shape is measured, saved, and turned
// back into a filter for generated noise. Pure logic (no DOM, no Web Audio),
// unit-tested with `npm test`.
//
// Measuring (Dr. Minces: "keep the filter"):
//   • steady part: findSteadySegment follows the level in 10 ms frames and
//     keeps the steadiest stretch of the sounding part (onset and release
//     dropped), instead of a fixed slice of the recording;
//   • shape: the power spectrum averaged over many short Hann windows
//     (pose-sound.js noiseSpectrum, 2048 samples ≈ 43 ms, half overlapping),
//     summarized as 24 band levels from 200 Hz to 12 kHz (about a quarter
//     octave each), strongest band = 1. These band levels are the saved filter;
//   • level: the steady part's RMS (dBFS), saved separately from the shape,
//     and the level contour over time, for timing.
//
// Playing: the saved band levels are interpolated (in dB, on a log-frequency
// axis) into a gain curve, and a linear-phase FIR filter with exactly that
// curve is designed (firFromBands). White noise through that FIR has the
// saved shape. The page runs it in a Web Audio ConvolverNode (pose-audio.js);
// the unit tests run the same FIR on the same kind of noise.
//
// Why not the earlier 24 band-pass filters? Each was a 2nd-order band-pass
// (6 dB/octave skirts), and their skirts overlapped so much that a measured
// "sss" (−50 dB at 1 kHz) came out at about −28 dB: the shapes of "shh" and
// "sss" were flattened toward each other (7–8.5 dB RMS error on generated
// test sounds, versus under 2 dB with the FIR). See test/fricative.test.js.
import { fft } from '../frequency/vowel-model.js';
import { BAND_CENTERS, NOISE_TARGET_RMS, NOISE_REF_DB } from './pose-sound.js';

export const CONTOUR_SEC = 0.01;
export const STEADY = Object.freeze({
  trimSec: 0.1, // dropped at each end of the sounding part (onset, release)
  minSec: 0.3, // a steady part must last at least this long
  maxSec: 1.5, // longest steady part used
  activeBelowLoudDb: 15, // a frame belongs to the sounding part when within this of the loud frames
});
export const FIR_TAPS = 1024;
export const SHAPE_FLOOR_DB = -50; // band levels further below the strongest band are held here
// A fricative recorded at NOISE_REF_DB plays as loud as a vowel (TARGET_RMS);
// one recorded 10 dB quieter plays 10 dB quieter, within NOISE_OFFSET_LIMITS.
export { NOISE_REF_DB };
export const NOISE_OFFSET_LIMITS = Object.freeze([-20, 6]);

const round = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p; };

/** RMS level of every CONTOUR_SEC frame, in dBFS (−100 for digital silence). */
export function levelContour(x, sampleRate, { from = 0, to = x.length, frameSec = CONTOUR_SEC } = {}) {
  const n = Math.max(1, Math.round(frameSec * sampleRate));
  const db = [];
  for (let s = from; s + n <= to; s += n) {
    let q = 0;
    for (let i = s; i < s + n; i++) q += x[i] * x[i];
    db.push(Math.max(-100, 10 * Math.log10(q / n + 1e-20)));
  }
  return { frameSec: n / sampleRate, db };
}

export function rmsDb(x, from = 0, to = x.length) {
  let q = 0;
  for (let i = from; i < to; i++) q += x[i] * x[i];
  return 10 * Math.log10(q / Math.max(1, to - from) + 1e-20);
}

function quantile(arr, q) {
  const s = [...arr].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const p = (s.length - 1) * q;
  const i = Math.floor(p);
  return s[i] + (s[Math.min(s.length - 1, i + 1)] - s[i]) * (p - i);
}

/**
 * The steady part of a sustained sound, from its level contour:
 *   1. the sounding part = the longest run of frames within activeBelowLoudDb
 *      of the loud frames (95th percentile), allowing gaps up to 50 ms;
 *   2. trimSec dropped at each end;
 *   3. if longer than maxSec, the window of that length whose level varies least.
 * Returns { ok, from, to, startSec, endSec, sounding: [s, e] | null, spreadDb }.
 */
export function findSteadySegment(x, sampleRate, contour = levelContour(x, sampleRate)) {
  const S = STEADY;
  const { frameSec, db } = contour;
  const fail = { ok: false, from: 0, to: 0, startSec: 0, endSec: 0, sounding: null, spreadDb: null };
  if (!db.length) return fail;
  const thr = quantile(db, 0.95) - S.activeBelowLoudDb;
  const gap = Math.round(0.05 / frameSec);
  let best = null;
  let start = -1;
  let last = -1;
  for (let i = 0; i <= db.length; i++) {
    const on = i < db.length && db[i] >= thr;
    if (on) { if (start < 0) start = i; last = i; continue; }
    if (start >= 0 && (i === db.length || i - last > gap)) {
      if (!best || last - start > best[1] - best[0]) best = [start, last];
      start = -1;
    }
  }
  if (!best) return fail;
  const sounding = [round(best[0] * frameSec, 3), round((best[1] + 1) * frameSec, 3)];
  const trim = Math.round(S.trimSec / frameSec);
  let a = best[0] + trim;
  let b = best[1] + 1 - trim;
  if (b - a < Math.round(S.minSec / frameSec)) return { ...fail, sounding };
  const spread = (i, j) => {
    let m = 0;
    for (let k = i; k < j; k++) m += db[k];
    m /= j - i;
    let v = 0;
    for (let k = i; k < j; k++) v += (db[k] - m) ** 2;
    return Math.sqrt(v / (j - i));
  };
  const maxN = Math.round(S.maxSec / frameSec);
  if (b - a > maxN) {
    let bestI = a;
    let bestS = Infinity;
    for (let i = a; i + maxN <= b; i += 2) { const s = spread(i, i + maxN); if (s < bestS) { bestS = s; bestI = i; } }
    a = bestI;
    b = bestI + maxN;
  }
  const n = Math.round(frameSec * sampleRate);
  return { ok: true, from: a * n, to: b * n, startSec: round(a * frameSec, 3), endSec: round(b * frameSec, 3), sounding, spreadDb: round(spread(a, b), 2) };
}

// ───────────── shape ↔ filter ─────────────

/** Band levels (amplitude, strongest 1) → dB re the strongest band, floored. */
export function bandsToDb(bands, floor = SHAPE_FLOOR_DB) {
  return bands.map((a) => (a > 0 ? Math.max(floor, 20 * Math.log10(a)) : floor));
}

const LOG_C = BAND_CENTERS.map(Math.log);
/** The saved shape's level (dB) at frequency f: log-frequency interpolation between band centres, held flat outside them. */
export function shapeDbAt(bandDb, f) {
  const lf = Math.log(Math.max(1, f));
  if (lf <= LOG_C[0]) return bandDb[0];
  if (lf >= LOG_C[LOG_C.length - 1]) return bandDb[bandDb.length - 1];
  let i = 0;
  while (i < LOG_C.length - 2 && lf > LOG_C[i + 1]) i++;
  const u = (lf - LOG_C[i]) / (LOG_C[i + 1] - LOG_C[i]);
  return bandDb[i] + u * (bandDb[i + 1] - bandDb[i]);
}

/**
 * Linear-phase FIR filter whose gain follows the saved band levels
 * (frequency sampling: the gain curve on FIR_TAPS points, inverse FFT, centred,
 * Hann-windowed). Scaled so that white noise in −1…1 comes out at RMS
 * `targetRms`. Returns Float32Array(taps).
 */
export function firFromBands(bands, sampleRate, { taps = FIR_TAPS, targetRms = NOISE_TARGET_RMS } = {}) {
  const n = taps;
  const db = bandsToDb(bands);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k <= n / 2; k++) {
    const g = k === 0 ? 0 : 10 ** (shapeDbAt(db, (k * sampleRate) / n) / 20);
    re[k] = g;
    if (k > 0 && k < n / 2) re[n - k] = g;
  }
  fft(re, im); // real, even spectrum → real, even impulse response (scaled by n)
  const h = new Float32Array(n);
  let e = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + n / 2) % n;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    h[i] = (re[j] / n) * w;
    e += h[i] * h[i];
  }
  // white noise in −1…1 has variance 1/3: output RMS = sqrt(e / 3)
  const g = e > 0 ? targetRms / Math.sqrt(e / 3) : 0;
  for (let i = 0; i < n; i++) h[i] *= g;
  return h;
}

/** x convolved with h (direct form, same length as x). For tests and offline rendering. */
export function convolve(x, h) {
  const y = new Float32Array(x.length);
  const m = h.length;
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    const kMax = Math.min(m - 1, i);
    for (let k = 0; k <= kMax; k++) s += h[k] * x[i - k];
    y[i] = s;
  }
  return y;
}

/** Repeatable white noise in −1…1 (mulberry32). */
export function whiteNoise(n, seed = 1) {
  let a = seed >>> 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  return out;
}

/** Noise gain (linear, re TARGET_RMS) for a saved noise level in dBFS; 1 when unknown (sounds saved before levels were kept). */
export function noiseLevelGain(levelDb) {
  if (!Number.isFinite(levelDb)) return 1;
  const off = Math.max(NOISE_OFFSET_LIMITS[0], Math.min(NOISE_OFFSET_LIMITS[1], levelDb - NOISE_REF_DB));
  return 10 ** (off / 20);
}

/**
 * How different two band shapes are, in dB: RMS of the difference over the
 * bands after removing the average difference (overall level is separate).
 */
export function bandDistanceDb(a, b) {
  const da = bandsToDb(a);
  const dbb = bandsToDb(b);
  const d = da.map((v, i) => dbb[i] - v);
  const m = d.reduce((s, v) => s + v, 0) / d.length;
  return round(Math.sqrt(d.reduce((s, v) => s + (v - m) ** 2, 0) / d.length), 2);
}

/** "strongest near 3.2 kHz, centre 3.9 kHz" numbers of a band shape. */
export function bandStats(bands) {
  let peak = 0;
  let tot = 0;
  let wsum = 0;
  bands.forEach((a, i) => { if (a > bands[peak]) peak = i; const p = a * a * BAND_CENTERS[i]; tot += p; wsum += p * BAND_CENTERS[i]; });
  return { peakHz: Math.round(BAND_CENTERS[peak]), centroidHz: Math.round(tot > 0 ? wsum / tot : 0) };
}
