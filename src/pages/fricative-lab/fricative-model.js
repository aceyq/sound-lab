// Fricative Lab model: record a steady unvoiced fricative ("shh", "sss",
// "fff"), measure the broad shape of its spectrum, save that shape as the
// sound's filter, and rebuild the sound as generated noise through the saved
// filter. Pure logic (no DOM, no Web Audio), unit-tested with `npm test`.
//
// Two things are measured separately (Dr. Minces's feedback):
//
//   1. Frequency envelope (the filter). Only the steady part of the
//      recording is used (findSteadySegment). Its power spectrum is averaged
//      over many short Hann windows (1024 samples, about 21 ms, 50 % overlap,
//      Welch's method), then smoothed on a log-frequency axis with a
//      third-octave-wide Gaussian so only the broad shape is kept, and
//      sampled at ENV_POINTS frequencies from 100 Hz to 16 kHz, in dB re its
//      strongest point. That curve IS the saved filter: at playback, white
//      noise is filtered so its spectrum follows it (shapedNoise).
//
//   2. Loudness over time, kept apart from the shape. The steady part's RMS
//      level sets how loud the rebuilt sound is. The recording's level
//      contour (10 ms frames, dBFS) is saved too, so playback can either be
//      a sustained preview with short fades, or follow the recorded timing
//      (needed later for syllables).
//
// Unvoiced detection does not need a pitch: a section is accepted as noise
// when it is loud enough, steady, mostly aperiodic (few YIN frames repeat)
// and its energy is not concentrated at low frequencies.
//
// The existing 8-point filter of Frequency Playground (vowel-filter.js: 8
// cut-only peaking filters, centres up to 9 kHz) can also be fitted to the
// same shape. evaluateEightPoint renders noise through both and measures how
// closely each follows the measured shape, so the choice of filter rests on
// numbers rather than on assumption.
import { fft } from '../frequency/vowel-model.js';
import { estimateFundamental } from '../frequency/auto-vowel.js';
import * as VF from '../frequency/vowel-filter.js';
import { lowpassCopy, HISS_LOWPASS_HZ } from '../pose-map/pose-sound.js';

// ───────────── settings ─────────────

export const REC_SEC = 3; // recording length
export const WIN = 1024; // short analysis window (samples)
export const ENV_LO = 100; // Hz
export const ENV_HI = 16000; // Hz
export const ENV_POINTS = 48; // points of the saved shape (about 7 per octave)
export const SMOOTH_OCT = 1 / 3; // smoothing width (Gaussian, ±1 σ = ±1/6 octave)
export const ENV_FLOOR_DB = -50; // shape points further below the peak are held at this
export const CONTOUR_SEC = 0.01; // level contour frame
export const FADE_SEC = 0.03; // sustained preview fade in and out
export const PREVIEW_SEC = 2; // sustained preview length
export const NOISE_LEN = 1 << 17; // generated noise loop (2.7 s at 48 kHz), a power of two for the FFT
export const MAX_PEAK = 0.9; // rebuilt sound is scaled down if it would peak above this
export const COMPARE_LO = 150; // Hz, shape comparison range
export const COMPARE_HI = 14000; // Hz (or 0.45 × the sample rate)

export const RULES = Object.freeze({
  minRecSec: 0.8, // shorter recordings cannot be measured
  minSteadySec: 0.3, // the steady part must last at least this long
  maxSteadySec: 1.5, // longest steady part used
  trimSec: 0.1, // dropped at each end of the sounding part (onset, release)
  activeBelowPeakDb: 15, // a frame belongs to the sounding part when within this of the loud frames
  silentDb: -60, // whole recording quieter than this: silence
  weakDb: -50, // steady part quieter than this: too weak to trust its shape
  maxUnsteadyDb: 4, // spread (std) of the steady part's level above this: warning
  voicedShare: 0.3, // more periodic frames than this: voicing present
  pitchedShare: 0.7, // more than this AND little high energy: a vowel or hum, not a fricative
  minCentroidHz: 1000, // unvoiced, but centred lower than this and…
  minHighShare: 0.35, // …less of its power above 2 kHz than this: breath or room noise
});

/** The fixed log-frequency grid of every saved shape. */
export const ENV_FREQS = Object.freeze(Array.from({ length: ENV_POINTS }, (_, i) => ENV_LO * (ENV_HI / ENV_LO) ** (i / (ENV_POINTS - 1))));

const hann = (n) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
const round = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p; };

// ───────────── loudness over time ─────────────

/** RMS level of every CONTOUR_SEC frame, in dBFS (−100 for digital silence). */
export function levelContour(x, sampleRate, frameSec = CONTOUR_SEC) {
  const n = Math.max(1, Math.round(frameSec * sampleRate));
  const db = [];
  for (let s = 0; s + n <= x.length; s += n) {
    let q = 0;
    for (let i = s; i < s + n; i++) q += x[i] * x[i];
    db.push(Math.max(-100, 10 * Math.log10(q / n + 1e-20)));
  }
  return { frameSec: n / sampleRate, db };
}

function rmsDb(x, from, to) {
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
 *   1. the sounding part = the longest run of frames within
 *      activeBelowPeakDb of the loud frames (95th percentile), allowing
 *      gaps of up to 50 ms;
 *   2. trimSec dropped at each end (the onset and the release);
 *   3. if longer than maxSteadySec, the window of that length whose level
 *      varies least.
 * Returns { ok, from, to, startSec, endSec, sounding: [startSec, endSec], spreadDb } (samples / seconds).
 */
export function findSteadySegment(x, sampleRate, contour = levelContour(x, sampleRate)) {
  const R = RULES;
  const { frameSec, db } = contour;
  const fail = { ok: false, from: 0, to: 0, startSec: 0, endSec: 0, sounding: null, spreadDb: null };
  if (!db.length) return fail;
  const loud = quantile(db, 0.95);
  const thr = loud - R.activeBelowPeakDb;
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
  const sounding = [best[0] * frameSec, (best[1] + 1) * frameSec];
  const trim = Math.round(R.trimSec / frameSec);
  let a = best[0] + trim;
  let b = best[1] + 1 - trim; // exclusive
  if (b - a < Math.round(R.minSteadySec / frameSec)) return { ...fail, sounding };
  const maxN = Math.round(R.maxSteadySec / frameSec);
  const spread = (i, j) => {
    let m = 0;
    for (let k = i; k < j; k++) m += db[k];
    m /= j - i;
    let v = 0;
    for (let k = i; k < j; k++) v += (db[k] - m) ** 2;
    return Math.sqrt(v / (j - i));
  };
  if (b - a > maxN) {
    let bestI = a;
    let bestS = Infinity;
    for (let i = a; i + maxN <= b; i += 2) { const s = spread(i, i + maxN); if (s < bestS) { bestS = s; bestI = i; } }
    a = bestI;
    b = bestI + maxN;
  }
  const n = Math.round(frameSec * sampleRate);
  return { ok: true, from: a * n, to: b * n, startSec: a * frameSec, endSec: b * frameSec, sounding, spreadDb: spread(a, b) };
}

// ───────────── frequency envelope ─────────────

/**
 * Welch power spectrum of x[from, to): Hann windows of WIN samples, 50 %
 * overlap, power averaged over the windows. Returns { power (linear, per
 * bin), binHz, windows }.
 */
export function averagedPower(x, sampleRate, { from = 0, to = x.length, size = WIN } = {}) {
  const w = hann(size);
  const half = size / 2;
  const power = new Float64Array(half + 1);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let windows = 0;
  for (let s = from; s + size <= to; s += size / 2) {
    for (let i = 0; i < size; i++) { re[i] = x[s + i] * w[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= half; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    windows++;
  }
  if (windows) for (let k = 0; k <= half; k++) power[k] /= windows;
  return { power, binHz: sampleRate / size, windows };
}

/**
 * Smooths a power spectrum on a log-frequency axis (Gaussian of width
 * `octaves`, i.e. σ = octaves / 2) and samples it at `freqs`. Returns dB
 * (absolute, not normalized). Frequencies above 0.45 × the rate repeat the
 * last reliable value.
 */
export function smoothedDb(power, binHz, freqs = ENV_FREQS, octaves = SMOOTH_OCT) {
  const sigma = octaves / 2;
  const nyqUse = 0.45 * binHz * (power.length - 1) * 2;
  const out = [];
  let lastOk = null;
  for (const f of freqs) {
    if (f > nyqUse && lastOk != null) { out.push(lastOk); continue; }
    let ws = 0;
    let ps = 0;
    const kLo = Math.max(1, Math.floor((f * 2 ** (-3 * sigma)) / binHz));
    const kHi = Math.min(power.length - 1, Math.ceil((f * 2 ** (3 * sigma)) / binHz));
    for (let k = kLo; k <= kHi; k++) {
      const d = Math.log2((k * binHz) / f) / sigma;
      const wk = Math.exp(-0.5 * d * d);
      ws += wk;
      ps += wk * power[k];
    }
    if (!(ws > 0)) { // grid point between bins at very low f: nearest bin
      const k = Math.max(1, Math.min(power.length - 1, Math.round(f / binHz)));
      ps = power[k]; ws = 1;
    }
    const v = 10 * Math.log10(ps / ws + 1e-30);
    out.push(v);
    lastOk = v;
  }
  return out;
}

/** dB values re their maximum, held at ENV_FLOOR_DB from below. */
export function normalizeShape(db, floor = ENV_FLOOR_DB) {
  const max = Math.max(...db);
  return db.map((v) => Math.max(floor, v - max));
}

/** Broad shape of samples[from, to): { freqs, db (re peak), windows }. */
export function measureShape(x, sampleRate, { from = 0, to = x.length } = {}) {
  const p = averagedPower(x, sampleRate, { from, to });
  return { freqs: Array.from(ENV_FREQS), db: normalizeShape(smoothedDb(p.power, p.binHz)).map((v) => round(v, 2)), windows: p.windows };
}

/** Plain numbers that describe a shape: peak, centroid and share above 2 kHz. */
export function shapeStats(shape) {
  let peakI = 0;
  let tot = 0;
  let wsum = 0;
  let high = 0;
  // Each grid point stands for an equal log-width, so its power covers f · Δln f Hz.
  shape.freqs.forEach((f, i) => {
    if (shape.db[i] > shape.db[peakI]) peakI = i;
    const p = 10 ** (shape.db[i] / 10) * f;
    tot += p; wsum += p * f; if (f >= 2000) high += p;
  });
  return { peakHz: round(shape.freqs[peakI], 0), centroidHz: round(tot > 0 ? wsum / tot : 0, 0), highShare: round(tot > 0 ? high / tot : 0, 3) };
}

/** Shape value at frequency f (log-frequency interpolation, held flat outside the grid). */
export function shapeAt(shape, f) {
  const { freqs, db } = shape;
  if (f <= freqs[0]) return db[0];
  if (f >= freqs[freqs.length - 1]) return db[db.length - 1];
  const u = (Math.log(f / freqs[0]) / Math.log(freqs[freqs.length - 1] / freqs[0])) * (freqs.length - 1);
  const i = Math.min(freqs.length - 2, Math.floor(u));
  const t = u - i;
  return db[i] + t * (db[i + 1] - db[i]);
}

// ───────────── the saved filter → synthesis ─────────────

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** White noise loop (uniform −1…1), NOISE_LEN samples, repeatable for a seed. */
export function whiteNoise(seed = 1, n = NOISE_LEN) {
  const r = rng(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = 2 * r() - 1;
  return out;
}

const shapedCache = new Map();
/**
 * White noise filtered by the saved shape, as a seamless loop: the noise's
 * FFT is multiplied by the filter's gain at every frequency (10^(dB/20),
 * interpolated on the shape), then transformed back. This is filtering in
 * the frequency domain (circular convolution, so the loop has no seam and no
 * start-up transient). Unit RMS. Returns Float64Array(NOISE_LEN).
 */
export function shapedNoise(filter, sampleRate, { seed = 1 } = {}) {
  const key = `${sampleRate}:${seed}:${filter.db.join(',')}`;
  if (shapedCache.has(key)) return shapedCache.get(key);
  const n = NOISE_LEN;
  const re = whiteNoise(seed, n);
  const im = new Float64Array(n);
  fft(re, im);
  const binHz = sampleRate / n;
  re[0] = 0; im[0] = 0; // no DC
  for (let k = 1; k <= n / 2; k++) {
    const g = 10 ** (shapeAt(filter, k * binHz) / 20);
    re[k] *= g; im[k] *= g;
    if (k < n / 2) { re[n - k] *= g; im[n - k] *= g; }
  }
  // inverse FFT: conj → FFT → conj, / n
  for (let k = 0; k < n; k++) im[k] = -im[k];
  fft(re, im);
  let q = 0;
  for (let i = 0; i < n; i++) { re[i] /= n; q += re[i] * re[i]; }
  const g = 1 / Math.sqrt(q / n || 1);
  for (let i = 0; i < n; i++) re[i] *= g;
  if (shapedCache.size > 16) shapedCache.clear();
  shapedCache.set(key, re);
  return re;
}

/** The same white noise through the existing 8-point filter (bands from fitEightPoint), unit RMS, as a loop-length buffer. */
export function eightPointNoise(bands, sampleRate, { seed = 1 } = {}) {
  const n = NOISE_LEN;
  const src = whiteNoise(seed, n);
  // Run two loop lengths and keep the second, so the filter has settled.
  const twice = new Float64Array(2 * n);
  twice.set(src, 0); twice.set(src, n);
  const y = VF.applyFilter(twice, bands, sampleRate).subarray(n);
  let q = 0;
  for (let i = 0; i < n; i++) q += y[i] * y[i];
  const g = 1 / Math.sqrt(q / n || 1);
  return Float64Array.from(y, (v) => v * g);
}

/**
 * Fits the existing 8-point filter (8 cut-only peaking bands, centres up to
 * 9 kHz) to a shape, with the same fitter as Vowel filtering. Points are the
 * shape between 150 Hz and the filter's top centre.
 */
export function fitEightPoint(shape, sampleRate) {
  const top = Math.min(VF.F_MAX, 0.45 * sampleRate);
  const points = shape.freqs.map((f, i) => ({ freq: f, db: Math.max(-36, shape.db[i]), kind: 'measured' })).filter((p) => p.freq >= 150 && p.freq <= top);
  const fit = VF.fitFilter(points, { sampleRate });
  return { bands: fit.bands, rmsDb: round(fit.rmsDb, 2) };
}

/** A gain curve (linear, per sample) following a level contour, normalized to 1 over [from, to). */
function contourGain(contour, sampleRate, length, steadyFrom, steadyTo) {
  const { frameSec, db } = contour;
  const n = frameSec * sampleRate;
  const amp = db.map((v) => 10 ** (v / 20));
  const g = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const u = i / n - 0.5;
    const a = Math.max(0, Math.min(amp.length - 1, Math.floor(u)));
    const b = Math.min(amp.length - 1, a + 1);
    const t = Math.max(0, Math.min(1, u - a));
    g[i] = amp[a] + t * (amp[b] - amp[a]);
  }
  let q = 0;
  for (let i = steadyFrom; i < steadyTo; i++) q += g[i] * g[i];
  const ref = Math.sqrt(q / Math.max(1, steadyTo - steadyFrom)) || 1;
  for (let i = 0; i < length; i++) g[i] /= ref;
  return g;
}

/**
 * Rebuilds a saved sound from its saved analysis only (no recording needed):
 *   noise = white noise through the saved filter (shapedNoise), or through
 *           the 8-point filter when filterKind is 'eight'
 *   level = the steady part's RMS (loudness.rmsDb), lowered if needed so the
 *           peak stays below MAX_PEAK
 *   time  = 'sustain': PREVIEW_SEC with FADE_SEC raised-cosine fades
 *           'recorded': the recording's own level contour, sample for sample
 * Returns { samples: Float32Array, sampleRate, gainDb (any lowering applied) }.
 */
export function synthesize(sound, { sampleRate = sound.sampleRate || 48000, timing = 'sustain', durationSec = PREVIEW_SEC, filterKind = 'shape', seed = 1 } = {}) {
  const a = sound.analysis;
  const loop = filterKind === 'eight' ? eightPointNoise(a.eightPoint.bands, sampleRate, { seed }) : shapedNoise(a.filter, sampleRate, { seed });
  const level = 10 ** (a.loudness.rmsDb / 20);
  let env;
  let len;
  if (timing === 'recorded') {
    const c = a.timing.contour;
    len = Math.round(c.db.length * c.frameSec * sampleRate);
    const ratio = sampleRate / a.timing.sampleRate;
    env = contourGain(c, sampleRate, len, Math.round(a.segment.from * ratio), Math.round(a.segment.to * ratio));
  } else {
    len = Math.round(durationSec * sampleRate);
    const f = Math.min(Math.floor(len / 2), Math.round(FADE_SEC * sampleRate));
    env = new Float64Array(len).fill(1);
    for (let i = 0; i < f; i++) { const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / f); env[i] = w; env[len - 1 - i] = w; }
  }
  const out = new Float32Array(len);
  let peak = 0;
  for (let i = 0; i < len; i++) { const v = level * env[i] * loop[i % loop.length]; out[i] = v; if (Math.abs(v) > peak) peak = Math.abs(v); }
  let gainDb = 0;
  if (peak > MAX_PEAK) {
    const g = MAX_PEAK / peak;
    for (let i = 0; i < len; i++) out[i] *= g;
    gainDb = 20 * Math.log10(g);
  }
  return { samples: out, sampleRate, gainDb: round(gainDb, 2) };
}

/** The steady part of the original, with the same short fades, for "▶ Original". */
export function originalSteady(samples, sampleRate, segment, maxSec = PREVIEW_SEC) {
  const from = segment.from;
  const to = Math.min(segment.to, from + Math.round(maxSec * sampleRate));
  const len = Math.max(0, to - from);
  const out = new Float32Array(len);
  const f = Math.min(Math.floor(len / 2), Math.round(FADE_SEC * sampleRate));
  for (let i = 0; i < len; i++) {
    let w = 1;
    if (i < f) w = 0.5 - 0.5 * Math.cos((Math.PI * i) / f);
    else if (i >= len - f) w = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - i)) / f);
    out[i] = samples[from + i] * w;
  }
  return out;
}

// ───────────── comparing shapes ─────────────

/**
 * How far shape b is from shape a, in dB, over COMPARE_LO…COMPARE_HI: the RMS
 * of the difference after removing the average difference (overall level is
 * handled separately, so only the shape counts). Points below −40 dB re peak
 * are held at −40 on both sides.
 */
export function shapeDistanceDb(a, b, sampleRate = 48000) {
  const hi = Math.min(COMPARE_HI, 0.45 * sampleRate);
  const d = [];
  a.freqs.forEach((f, i) => { if (f >= COMPARE_LO && f <= hi) d.push(Math.max(-40, b.db[i]) - Math.max(-40, a.db[i])); });
  if (!d.length) return NaN;
  const m = d.reduce((s, v) => s + v, 0) / d.length;
  return round(Math.sqrt(d.reduce((s, v) => s + (v - m) ** 2, 0) / d.length), 2);
}

/** Measures a rendered sound's shape the same way as a recording's (steady part = all of it, minus the fades). */
export function measureOutput(samples, sampleRate) {
  const skip = Math.round((FADE_SEC + 0.01) * sampleRate);
  return measureShape(samples, sampleRate, { from: Math.min(skip, samples.length), to: Math.max(skip, samples.length - skip) });
}

/**
 * Checks the existing 8-point filter against the saved shape: noise is
 * rendered through each, measured like a recording, and compared with the
 * measured shape. Returns { shapeErrDb, eightErrDb, eightOutput, shapeOutput }.
 */
export function evaluateFilters(analysis, sampleRate) {
  const sound = { analysis, sampleRate };
  const s = synthesize(sound, { sampleRate, timing: 'sustain', durationSec: 1.5, filterKind: 'shape' });
  const e = synthesize(sound, { sampleRate, timing: 'sustain', durationSec: 1.5, filterKind: 'eight' });
  const shapeOutput = measureOutput(s.samples, sampleRate);
  const eightOutput = measureOutput(e.samples, sampleRate);
  return {
    shapeErrDb: shapeDistanceDb(analysis.filter, shapeOutput, sampleRate),
    eightErrDb: shapeDistanceDb(analysis.filter, eightOutput, sampleRate),
    shapeOutput: { freqs: shapeOutput.freqs, db: shapeOutput.db },
    eightOutput: { freqs: eightOutput.freqs, db: eightOutput.db },
  };
}

// ───────────── the whole analysis ─────────────

const TIPS = {
  'too-short': 'Record again and keep the sound going for the whole 3 seconds.',
  silent: 'Nothing was heard. Check that the right microphone is selected and allowed, then record again a hand’s width from the microphone.',
  weak: 'Record again a little closer (about a hand’s width) and a little louder. “fff” is naturally quiet, so it needs the microphone closest.',
  'no-steady': 'Record again and hold one steady sound without pauses for at least a second, like a long “shhhhhh”.',
  pitched: 'This step rebuilds unvoiced hiss only. Whisper the sound (“shh”, “sss”, “fff”) without humming or singing, then record again.',
  'low-noise': 'Record again with a clear hiss (“sss”, “shh”, “fff”), without blowing straight onto the microphone.',
};

const TITLES = {
  'too-short': 'The recording is too short',
  silent: 'The recording is silent',
  weak: 'The recording is too weak to analyze',
  'no-steady': 'No steady part was found',
  pitched: 'This sounds pitched, not like hiss',
  'low-noise': 'This is low noise, not a fricative',
};

function failure(code, message, extra = {}) {
  return { ok: false, code, title: TITLES[code], message, tip: TIPS[code], ...extra };
}

/**
 * Analyzes one recording { samples, sampleRate }. On success returns
 *   { ok: true, kind: 'unvoiced' | 'voiced-noise-only', analysis, warnings }
 * where `analysis` is what is saved with the sound:
 *   segment   { from, to, startSec, endSec } the steady part used for the shape
 *   filter    { freqs, db } the saved frequency shape (dB re peak), used at playback
 *   loudness  { rmsDb, peakDb, spreadDb } of the steady part
 *   timing    { sampleRate, contour: { frameSec, db } } the whole recording's level over time
 *   voicing   { periodicShare, f0, voiced }
 *   stats     { peakHz, centroidHz, highShare }
 *   eightPoint { bands, rmsDb } the existing 8-point filter fitted to the shape
 *   rawDb     lightly smoothed (1/12 octave) spectrum of the steady part, for the chart
 * On failure returns { ok: false, code, title, message, tip }.
 */
export function analyzeFricative(rec) {
  const { samples: x, sampleRate } = rec;
  const R = RULES;
  const dur = x.length / sampleRate;
  if (dur < R.minRecSec) return failure('too-short', `Only ${dur.toFixed(1)} s were recorded; at least ${R.minRecSec} s are needed.`);
  const allDb = rmsDb(x, 0, x.length);
  let peakAll = 0;
  for (let i = 0; i < x.length; i++) peakAll = Math.max(peakAll, Math.abs(x[i]));
  if (allDb < R.silentDb || peakAll < 1e-4) return failure('silent', `The whole recording is at ${allDb.toFixed(0)} dBFS, which is silence or nearly so (below ${R.silentDb} dBFS).`, { levelDb: round(allDb, 1) });
  const contour = levelContour(x, sampleRate);
  const seg = findSteadySegment(x, sampleRate, contour);
  if (!seg.ok) return failure('no-steady', 'The sound did not stay at one level for at least 0.3 s, so there is no steady part to measure.', { levelDb: round(allDb, 1) });
  const segDb = rmsDb(x, seg.from, seg.to);
  if (segDb < R.weakDb) return failure('weak', `The steady part is at ${segDb.toFixed(0)} dBFS, too close to the background to trust its shape (at least ${R.weakDb} dBFS is needed).`, { levelDb: round(segDb, 1), segment: seg });
  let peak = 0;
  for (let i = seg.from; i < seg.to; i++) peak = Math.max(peak, Math.abs(x[i]));

  const shape = measureShape(x, sampleRate, { from: seg.from, to: seg.to });
  const stats = shapeStats(shape);
  // Voicing: strong hiss can hide a buzz from the pitch tracker, so (as in
  // Motion Morph's findPitch) the section is also checked below 1.5 kHz,
  // where a voice's low harmonics are and most hiss is not.
  const est = estimateFundamental(x, sampleRate, { from: seg.from, to: seg.to });
  const low = estimateFundamental(lowpassCopy(x, sampleRate, HISS_LOWPASS_HZ, { from: seg.from, to: seg.to }), sampleRate);
  const lowShare = low.problems.some((p) => p.code === 'silent') ? 0 : low.stats.periodicShare || 0;
  const useLow = lowShare > (est.stats.periodicShare || 0);
  const share = useLow ? lowShare : est.stats.periodicShare || 0;
  const f0 = (useLow ? low.f0 : est.f0) || null;
  const voiced = share > R.voicedShare;
  if (share > R.pitchedShare && stats.highShare < R.minHighShare) {
    return failure('pitched', `${Math.round(share * 100)} % of the short frames repeat with a pitch${f0 ? ` near ${Math.round(f0)} Hz` : ''}, and most of the energy is low, like a vowel or a hum.`, { levelDb: round(segDb, 1), segment: seg });
  }
  if (!voiced && (stats.centroidHz < R.minCentroidHz && stats.highShare < R.minHighShare)) {
    return failure('low-noise', `It is noise, but its energy is low (centre ${stats.centroidHz} Hz, ${Math.round(stats.highShare * 100)} % above 2 kHz), like breath on the microphone or room noise.`, { levelDb: round(segDb, 1), segment: seg });
  }
  const warnings = [];
  if (seg.spreadDb > R.maxUnsteadyDb) warnings.push({ code: 'unsteady', text: `The level of the steady part still varies (±${seg.spreadDb.toFixed(1)} dB). A steadier sound gives a cleaner shape.` });
  if (peak >= 0.99) warnings.push({ code: 'clipped', text: 'The recording reached full scale (clipping), which adds energy that was not in your voice. Record a little softer if you can.' });
  if (voiced) warnings.push({ code: 'voiced', text: `Voicing was detected: ${Math.round(share * 100)} % of the frames repeat${f0 ? ` near ${Math.round(f0)} Hz` : ''}. This step keeps only the overall spectral shape (which then includes the buzz's harmonics), the level and the timing. Playback is noise only: the pitch and the harmonics are NOT rebuilt, so a “zzz” comes back as a hiss with roughly its colour, not as a buzz plus hiss.` });

  const raw = averagedPower(x, sampleRate, { from: seg.from, to: seg.to });
  const rawDb = normalizeShape(smoothedDb(raw.power, raw.binHz, ENV_FREQS, 1 / 12), -70).map((v) => round(v, 2));
  const analysis = {
    version: 1,
    segment: { from: seg.from, to: seg.to, startSec: round(seg.startSec, 3), endSec: round(seg.endSec, 3) },
    filter: { kind: 'measured-shape', freqs: shape.freqs.map((f) => round(f, 2)), db: shape.db, windows: shape.windows, smoothingOct: round(SMOOTH_OCT, 4) },
    loudness: { rmsDb: round(segDb, 2), peakDb: round(20 * Math.log10(peak + 1e-12), 2), spreadDb: round(seg.spreadDb, 2) },
    timing: { sampleRate, durationSec: round(dur, 3), sounding: seg.sounding.map((v) => round(v, 3)), contour: { frameSec: contour.frameSec, db: contour.db.map((v) => round(v, 1)) } },
    voicing: { periodicShare: round(share, 3), f0: f0 ? round(f0, 1) : null, voiced },
    stats,
    eightPoint: fitEightPoint(shape, sampleRate),
    rawDb,
  };
  return { ok: true, kind: voiced ? 'voiced-noise-only' : 'unvoiced', analysis, warnings };
}

/** Short description of a shape for the page ("strongest near 3.1 kHz, centre 3.9 kHz, 92 % above 2 kHz"). */
export function describeShape(stats) {
  const k = (f) => (f >= 1000 ? `${(f / 1000).toFixed(1)} kHz` : `${Math.round(f)} Hz`);
  return `strongest near ${k(stats.peakHz)}, centre of energy ${k(stats.centroidHz)}, ${Math.round(stats.highShare * 100)} % of the energy above 2 kHz`;
}

// ───────────── saved sounds ─────────────

export const SOUND_FORMAT = 'sound-lab.fricative';

/** A saved sound: name, label, rate, analysis (with the filter), audio id. */
export function makeSound({ id, name, label = 'other', sampleRate, analysis, kind, warnings = [], audioId = null, createdAt = Date.now() }) {
  return { id, name, label, sampleRate, kind, analysis, warnings, audioId, createdAt };
}

/** Is this a usable saved sound (has a filter and a level)? */
export function isPlayable(s) {
  const a = s && s.analysis;
  return !!(a && a.filter && Array.isArray(a.filter.db) && a.filter.db.length === ENV_POINTS && a.loudness && Number.isFinite(a.loudness.rmsDb));
}

/** One sound as a JSON document (no audio): the saved filter, level and timing, ready for reuse. */
export function soundDocument(s) {
  return { format: SOUND_FORMAT, version: 1, name: s.name, label: s.label, kind: s.kind, sampleRate: s.sampleRate, analysis: s.analysis, warnings: s.warnings };
}

/** Reads soundDocument back. Throws a readable error if it is not one. */
export function parseSoundDocument(doc, id) {
  if (!doc || doc.format !== SOUND_FORMAT) throw new Error('This is not a Fricative Lab sound file.');
  const s = makeSound({ id, name: String(doc.name || 'sound'), label: doc.label || 'other', sampleRate: Number(doc.sampleRate) || 48000, kind: doc.kind, analysis: doc.analysis, warnings: doc.warnings || [] });
  if (!isPlayable(s)) throw new Error('This sound file has no usable filter.');
  return s;
}
