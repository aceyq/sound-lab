// Syllables ("pa", "ka", "ta") for Motion Morph. Pure logic (no DOM, no Web
// Audio), unit-tested with `npm test`.
//
// A stop-consonant syllable changes over time, so it is saved as three timed
// parts instead of one steady spectrum:
//
//   closure (silence) │ burst │ breathy interval │ voiced vowel ("ah") …
//                     ^burstSec  (aspiration)     ^onsetSec
//
// Detection (each marker can be moved by hand on the page):
//   • voice onset: the first stretch of ≥ 25 ms where the short frames repeat
//     with a pitch (YIN, the same frame test as Vowel Lab) and the level is
//     within 30 dB of the loudest frame;
//   • burst: before the voice onset, the sharpest jump of the level above
//     1 kHz (2 ms frames) out of the quieter closure before it;
//   • burst end: when that high-frequency level has fallen 12 dB below the
//     burst's peak (5–30 ms); the rest up to the voice onset is the breathy
//     interval (empty if shorter than 5 ms).
//
// Measured and saved (the syllable's "recipe"):
//   burst      frequency shape (24 bands, the same filter format as the
//              fricatives), level (dB re the vowel) and length
//   breath     shape, level re the vowel and length (if any)
//   vowel      f0 and 48 harmonic strengths (Vowel Lab's analyzeVowel on the
//              first ≤ 0.35 s of voicing), rise time, length
//   timing     burst → onset (voice onset time), all in ms
//
// Synthesis (renderSyllable) rebuilds it in the same order: a short noise
// burst through the burst's filter, generated breath noise through the
// breath's filter, then the vowel from f0 and its harmonics. The vowel plays
// at the usual loudness (TARGET_RMS); burst and breath keep their measured
// levels relative to it. So "pa", "ka" and "ta" differ only by what was
// measured in each take.
import { analyzeVowel, yinFrame } from '../frequency/auto-vowel.js';
import { fft, MAX_HARMONICS } from '../frequency/vowel-model.js';
import { renderParams, TARGET_RMS } from '../vowel-morph/morph-model.js';
import { BAND_EDGES, NOISE_BANDS } from './pose-sound.js';
import { firFromBands, convolve, whiteNoise, rmsDb } from './noise-shape.js';

export const SYL_REC_SEC = 2;
export const SYLLABLES = Object.freeze([
  { id: 'pa', text: 'pa' }, { id: 'ka', text: 'ka' }, { id: 'ta', text: 'ta' }, { id: 'other', text: 'other syllable' },
]);
export const SYL = Object.freeze({
  frameSec: 0.002, // burst search frames
  hpHz: 1000, // burst search: level above this
  minJumpDb: 12, // burst: rise above the closure before it
  closureSec: 0.04, // closure level = median of this long before the candidate
  searchBeforeSec: 0.35, // the burst is looked for this long before the voice onset
  burstMinSec: 0.005,
  burstMaxSec: 0.03,
  burstDropDb: 12, // burst ends when its high-frequency level falls this far below its peak
  minBreathSec: 0.005,
  yinHopSec: 0.005,
  minVoicedSec: 0.025,
  voicedWithinDb: 30,
  vowelSec: 0.35, // vowel analyzed over at most this much from the onset (+ 20 ms)
  vowelMinSec: 0.2,
  vowelMaxSec: 0.6,
  minLevelDb: -50, // the vowel must be at least this loud
});

const round = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p; };

/** One-pole high-pass copy (for the burst search). */
function highpass(x, sampleRate, hz) {
  const a = Math.exp((-2 * Math.PI * hz) / sampleRate);
  const y = new Float32Array(x.length);
  let prevX = 0; let prevY = 0;
  for (let i = 0; i < x.length; i++) { const v = a * (prevY + x[i] - prevX); prevX = x[i]; prevY = v; y[i] = v; }
  return y;
}

function frameDb(x, n) {
  const out = [];
  for (let s = 0; s + n <= x.length; s += n) {
    let q = 0;
    for (let i = s; i < s + n; i++) q += x[i] * x[i];
    out.push(Math.max(-120, 10 * Math.log10(q / n + 1e-20)));
  }
  return out;
}

const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : -120; };

/**
 * 24 band levels (the fricative filter format) of a SHORT section: one
 * Hann-windowed, zero-padded FFT (a burst is only 5–30 ms long, shorter than
 * the fricatives' 43 ms windows). Strongest band = 1.
 */
export function shortBands(x, sampleRate, from, to) {
  const len = Math.max(16, to - from);
  let N = 2048;
  while (N < len) N <<= 1;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < len; i++) re[i] = (x[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)));
  fft(re, im);
  const binHz = sampleRate / N;
  const pow = new Array(NOISE_BANDS).fill(0);
  const cnt = new Array(NOISE_BANDS).fill(0);
  for (let k = 1; k < N / 2; k++) {
    const f = k * binHz;
    if (f < BAND_EDGES[0] || f >= Math.min(BAND_EDGES[NOISE_BANDS], sampleRate / 2)) continue;
    let b = 0;
    while (b < NOISE_BANDS - 1 && f >= BAND_EDGES[b + 1]) b++;
    pow[b] += re[k] * re[k] + im[k] * im[k];
    cnt[b]++;
  }
  const amp = pow.map((p, b) => (cnt[b] ? Math.sqrt(p / cnt[b]) : 0));
  const peak = Math.max(...amp);
  return amp.map((a) => (peak > 0 ? round(a / peak, 5) : 0));
}

/** Voice onset: first ≥ minVoicedSec run of periodic, loud-enough frames. Returns seconds or null. */
export function findVoiceOnset(x, sampleRate) {
  const hop = Math.round(SYL.yinHopSec * sampleRate);
  const len = 2 * Math.ceil(sampleRate / 50) + 2;
  const frames = [];
  for (let s = 0; s + len <= x.length; s += hop) {
    const db = rmsDb(x, s, s + len);
    frames.push({ s, db, periodic: db > -60 && yinFrame(x, s, sampleRate).aperiodicity < 0.3 });
  }
  if (!frames.length) return null;
  const loud = Math.max(...frames.map((f) => f.db));
  const need = Math.ceil(SYL.minVoicedSec / SYL.yinHopSec);
  for (let i = 0; i + need <= frames.length; i++) {
    let ok = true;
    for (let k = i; k < i + need; k++) if (!frames[k].periodic || frames[k].db < loud - SYL.voicedWithinDb) { ok = false; break; }
    // a YIN frame (40 ms) reads as periodic once most of it is voiced: on generated
    // syllables the voicing starts about 0.2 of a frame after the first periodic frame's start
    if (ok) return (frames[i].s + 0.2 * len) / sampleRate;
  }
  return null;
}

/** Burst onset before `onsetSec`: the sharpest jump of the >1 kHz level out of the closure. Returns seconds or null. */
export function findBurst(x, sampleRate, onsetSec) {
  const n = Math.max(1, Math.round(SYL.frameSec * sampleRate));
  const hp = highpass(x, sampleRate, SYL.hpHz);
  const db = frameDb(hp, n);
  const end = Math.min(db.length, Math.floor((onsetSec * sampleRate) / n));
  const start = Math.max(Math.ceil(SYL.closureSec / SYL.frameSec), end - Math.round(SYL.searchBeforeSec / SYL.frameSec));
  const loud = Math.max(...db);
  let best = null;
  for (let i = start; i < end; i++) {
    const closure = median(db.slice(i - Math.round(SYL.closureSec / SYL.frameSec), i));
    const jump = db[i] - closure;
    if (jump >= SYL.minJumpDb && db[i] > loud - 45 && (!best || jump > best.jump + 3)) best = { i, jump };
  }
  return best ? { sec: (best.i * n) / sampleRate, jumpDb: best.jump } : null;
}

function burstEnd(x, sampleRate, burstSec, onsetSec) {
  const n = Math.max(1, Math.round(SYL.frameSec * sampleRate));
  const hp = highpass(x, sampleRate, SYL.hpHz);
  const b0 = Math.round(burstSec * sampleRate / n);
  const db = frameDb(hp, n);
  const maxI = Math.min(db.length - 1, b0 + Math.round(SYL.burstMaxSec / SYL.frameSec), Math.floor(onsetSec * sampleRate / n));
  let peak = -Infinity;
  for (let i = b0; i <= Math.min(maxI, b0 + 3); i++) peak = Math.max(peak, db[i]);
  let i = b0 + Math.round(SYL.burstMinSec / SYL.frameSec);
  while (i < maxI && db[i] > peak - SYL.burstDropDb) i++;
  return Math.min(onsetSec, (i * n) / sampleRate);
}

/**
 * Analyzes a syllable take. `markers` ({ burstSec, onsetSec }) overrides the
 * detection (the page's draggable markers). Returns
 *   { ok, code, reason, tip, syllable, markers, detected }.
 */
export function analyzeSyllable(rec, markers = {}) {
  const { samples: x, sampleRate } = rec;
  const fail = (code, reason, tip) => ({ ok: false, code, reason, tip, syllable: null, markers: null, detected: null });
  const dur = x.length / sampleRate;
  if (dur < 0.4) return fail('too-short', `Only ${dur.toFixed(2)} s were recorded.`, 'Record again and say the syllable once, clearly, after the countdown.');
  const all = rmsDb(x);
  if (all < -60) return fail('silent', `The recording is silent or nearly so (${all.toFixed(0)} dBFS).`, 'Check that the microphone is allowed, then record again and say “pa” clearly, a hand’s width from the microphone.');
  const autoOnset = findVoiceOnset(x, sampleRate);
  const autoBurst = autoOnset != null ? findBurst(x, sampleRate, autoOnset) : null;
  const detected = { onsetSec: autoOnset, burstSec: autoBurst ? autoBurst.sec : null };
  const onsetSec = Number.isFinite(markers.onsetSec) ? markers.onsetSec : autoOnset;
  if (onsetSec == null) return { ...fail('no-vowel', 'No voiced vowel was found: no part of the take had a clear, repeating pitch.', 'Say the syllable with a clear, sung-out vowel (“paaa”), then record again. A whispered syllable has no voiced vowel to rebuild.'), detected };
  const burstSec = Number.isFinite(markers.burstSec) ? Math.min(markers.burstSec, onsetSec) : detected.burstSec;
  // vowel
  const vFrom = Math.round((onsetSec + 0.02) * sampleRate);
  const vTo = Math.min(x.length, vFrom + Math.round(SYL.vowelSec * sampleRate));
  const v = analyzeVowel(x, sampleRate, { from: vFrom, to: vTo });
  if (v.status === 'failed' || !v.amps) return { ...fail('no-vowel', `The vowel after the voice onset could not be analyzed (${(v.problems || [])[0] ? v.problems[0].message : 'no clear pitch'}).`, 'Hold the vowel a little longer (“paaa”, about half a second), then record again, or move the vowel-onset marker onto the vowel.'), detected };
  const vowelDb = rmsDb(x, vFrom, vTo);
  if (vowelDb < SYL.minLevelDb) return { ...fail('weak', `The vowel is too quiet to analyze (${vowelDb.toFixed(0)} dBFS).`, 'Record again a little closer and louder.'), detected };
  // vowel length and rise, from 5 ms frames
  const n5 = Math.round(0.005 * sampleRate);
  const env = frameDb(x.subarray(Math.round(onsetSec * sampleRate)), n5);
  const steady = vowelDb;
  let rise = 0;
  while (rise < env.length && env[rise] < steady - 3) rise++;
  let vEnd = rise;
  while (vEnd < env.length && env[vEnd] > steady - 20) vEnd++;
  const vowelMs = Math.max(SYL.vowelMinSec, Math.min(SYL.vowelMaxSec, (vEnd * n5) / sampleRate)) * 1000;
  const syl = {
    vowel: { f0: round(v.f0, 2), amps: v.amps.slice(0, MAX_HARMONICS).map((a) => round(a, 5)), levelDb: round(vowelDb, 1), riseMs: round(Math.min(80, Math.max(5, (rise * n5 * 1000) / sampleRate)), 1), ms: round(vowelMs, 0) },
    burst: null,
    breath: null,
    timing: { burstSec: burstSec == null ? null : round(burstSec, 4), onsetSec: round(onsetSec, 4), votMs: null },
  };
  const warnings = [];
  if (burstSec == null) warnings.push('No burst was found before the vowel, so only the vowel will be rebuilt. Drag the burst marker onto the click at the start of the syllable if there is one.');
  else {
    const bEnd = burstEnd(x, sampleRate, burstSec, onsetSec);
    const b0 = Math.round(burstSec * sampleRate);
    const b1 = Math.max(b0 + 16, Math.round(bEnd * sampleRate));
    syl.burst = { bands: shortBands(x, sampleRate, b0, b1), levelDb: round(rmsDb(x, b0, b1) - vowelDb, 1), ms: round(((b1 - b0) * 1000) / sampleRate, 1) };
    const brMs = (onsetSec - bEnd) * 1000;
    if (brMs >= SYL.minBreathSec * 1000) {
      const r0 = b1; const r1 = Math.round(onsetSec * sampleRate);
      syl.breath = { bands: shortBands(x, sampleRate, r0, r1), levelDb: round(rmsDb(x, r0, r1) - vowelDb, 1), ms: round(brMs, 1) };
    }
    syl.timing.votMs = round((onsetSec - burstSec) * 1000, 1);
  }
  return { ok: true, code: null, reason: '', tip: '', syllable: syl, markers: { burstSec, onsetSec }, detected, warnings };
}

/**
 * Rebuilds a syllable from its saved recipe only. Returns { samples, sampleRate, marks: { burstSec, onsetSec } }.
 * lead: silence before the burst (s).
 */
export function renderSyllable(syl, { sampleRate = 48000, lead = 0.08, seed = 3 } = {}) {
  const sr = sampleRate;
  const burstN = syl.burst ? Math.max(1, Math.round((syl.burst.ms / 1000) * sr)) : 0;
  const breathN = syl.breath ? Math.round((syl.breath.ms / 1000) * sr) : 0;
  const vowelN = Math.round((syl.vowel.ms / 1000) * sr);
  const leadN = Math.round(lead * sr);
  const total = leadN + burstN + breathN + vowelN + Math.round(0.02 * sr);
  const out = new Float32Array(total);
  const noiseThrough = (bands, n, s) => {
    const fir = firFromBands(bands, sr, { taps: 512, targetRms: 1 });
    const w = whiteNoise(n + fir.length, s);
    return convolve(w, fir).subarray(fir.length);
  };
  let at = leadN;
  const marks = { burstSec: syl.burst ? at / sr : null, onsetSec: null };
  if (syl.burst) {
    // a 1 ms rise, then an exponential decay over the burst's length; RMS = its measured level re the vowel
    const y = noiseThrough(syl.burst.bands, burstN, seed);
    const env = Float32Array.from({ length: burstN }, (_, i) => Math.min(1, i / Math.max(1, 0.001 * sr)) * Math.exp((-3 * i) / burstN));
    let q = 0;
    for (let i = 0; i < burstN; i++) { y[i] *= env[i]; q += y[i] * y[i]; }
    const g = (TARGET_RMS * 10 ** (syl.burst.levelDb / 20)) / Math.sqrt(q / burstN || 1);
    for (let i = 0; i < burstN; i++) out[at + i] += g * y[i];
    at += burstN;
  }
  if (syl.breath && breathN > 0) {
    const y = noiseThrough(syl.breath.bands, breathN, seed + 1);
    const g = TARGET_RMS * 10 ** (syl.breath.levelDb / 20);
    const ramp = Math.min(breathN / 2, Math.round(0.003 * sr));
    const xf = Math.min(breathN, Math.round(0.01 * sr)); // fades out over the vowel's start
    for (let i = 0; i < breathN + xf; i++) {
      const e = i < ramp ? i / ramp : i >= breathN ? 1 - (i - breathN) / xf : 1;
      const idx = at + i;
      if (idx < total) out[idx] += g * e * (y[i % breathN] || 0);
    }
    at += breathN;
  }
  marks.onsetSec = at / sr;
  const v = renderParams({ f0: syl.vowel.f0, amps: syl.vowel.amps }, { sampleRate: sr, duration: vowelN / sr, fadeSec: 0 });
  const riseN = Math.max(1, Math.round((syl.vowel.riseMs / 1000) * sr));
  const relN = Math.min(Math.round(0.06 * sr), vowelN >> 1);
  for (let i = 0; i < vowelN && at + i < total; i++) {
    const e = i < riseN ? i / riseN : i >= vowelN - relN ? (vowelN - i) / relN : 1;
    out[at + i] += e * v[i];
  }
  let peak = 0;
  for (const s of out) peak = Math.max(peak, Math.abs(s));
  if (peak > 0.9) for (let i = 0; i < total; i++) out[i] *= 0.9 / peak;
  return { samples: out, sampleRate: sr, marks };
}

/** Short description for lists: "pa · burst 9 ms (strongest near 1.0 kHz), breath 41 ms, vowel 196 Hz". */
export function describeSyllable(syl, bandLabel) {
  const parts = [];
  parts.push(syl.burst ? `burst ${syl.burst.ms.toFixed(0)} ms (strongest near ${bandLabel(syl.burst.bands)}, ${syl.burst.levelDb.toFixed(0)} dB re vowel)` : 'no burst');
  if (syl.breath) parts.push(`breath ${syl.breath.ms.toFixed(0)} ms`);
  parts.push(`voice onset ${syl.timing.votMs != null ? `${syl.timing.votMs.toFixed(0)} ms after the burst` : 'without a burst'}`);
  parts.push(`vowel ${syl.vowel.f0.toFixed(0)} Hz`);
  return parts.join(', ');
}
