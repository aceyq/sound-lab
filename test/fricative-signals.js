// Generated test "recordings" for Fricative Lab. They are made with ordinary
// biquad filters (RBJ Audio EQ Cookbook), independent of the app's own FFT
// noise shaping, so a test does not just check the synthesizer against itself.
// Shapes follow the usual pattern: "shh" strongest around 2.5–4 kHz, "sss"
// strongest above about 5 kHz, "fff" weak and broad. They are not voices.
export const SR = 48000;

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function biquad(x, type, f, q, sr) {
  const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const al = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; } else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; } else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  const a0 = 1 + al; const a1 = -2 * c; const a2 = 1 - al;
  const y = new Float64Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}

const CHAINS = {
  shh: [['bp', 3000, 1.3], ['bp', 3200, 0.9], ['lp', 7000, 0.7]],
  sss: [['hp', 4800, 0.8], ['hp', 4800, 0.8], ['bp', 7500, 1.0], ['lp', 12000, 0.7]],
  fff: [['hp', 600, 0.7], ['lp', 12000, 0.7]],
  rumble: [['lp', 300, 0.7], ['lp', 300, 0.7]],
};

/**
 * A "recording": silence, a 60 ms rise, `holdSec` of steady filtered noise at
 * `levelDb` dBFS RMS, a 100 ms release, silence; plus faint room noise.
 * Options: f0 adds a buzz (harmonics) at `voicedDb` re the hiss.
 */
export function fakeRecording(kind, { sr = SR, levelDb = -24, holdSec = 2, padSec = 0.4, seed = 3, f0 = 0, voicedDb = 6, wobbleDb = 0, roomDb = -75 } = {}) {
  const n = Math.round((2 * padSec + holdSec + 0.16) * sr);
  const r = rng(seed);
  let x = Float64Array.from({ length: n }, () => 2 * r() - 1);
  for (const [t, f, q] of CHAINS[kind] || []) x = biquad(x, t, f, q, sr);
  let q = 0; for (const v of x) q += v * v; const g0 = 10 ** (levelDb / 20) / Math.sqrt(q / n);
  const a = Math.round(padSec * sr); const rise = Math.round(0.06 * sr); const hold = Math.round(holdSec * sr); const rel = Math.round(0.1 * sr);
  const out = new Float32Array(n);
  const room = 10 ** (roomDb / 20) * Math.sqrt(3);
  for (let i = 0; i < n; i++) {
    let e = 0; const k = i - a;
    if (k >= 0 && k < rise) e = k / rise; else if (k >= rise && k < rise + hold) e = 1; else if (k >= rise + hold && k < rise + hold + rel) e = 1 - (k - rise - hold) / rel;
    if (wobbleDb) e *= 10 ** ((wobbleDb / 20) * Math.sin((2 * Math.PI * 3 * i) / sr));
    let v = g0 * x[i];
    if (f0 > 0) { let s = 0; for (let h = 1; h * f0 < 4000; h++) s += Math.sin((2 * Math.PI * h * f0 * i) / sr) / h; v += 10 ** ((levelDb + voicedDb) / 20) * 0.6 * s; }
    out[i] = e * v + room * (2 * r() - 1);
  }
  return { samples: out, sampleRate: sr };
}

const BURSTS = {
  pa: [['lp', 1500, 0.7]], // labial: weak, low and flat
  ta: [['hp', 3500, 0.8], ['lp', 9000, 0.7]], // alveolar: high
  ka: [['bp', 1800, 2.5]], // velar: compact, mid
};
/**
 * A "syllable" take: 0.3 s closure (faint room noise), a burst (burstMs of
 * filtered noise), a breathy interval (breathMs of broad noise), then a
 * 0.5 s "ah" (harmonics of f0 with a falling spectrum). Returns
 * { samples, sampleRate, truth: { burstSec, onsetSec } }.
 */
export function fakeSyllable(kind, { sr = SR, burstMs = 8, breathMs = 45, f0 = 200, seed = 5, burstDb = -18, breathDb = -30, vowelDb = -20 } = {}) {
  const r = rng(seed);
  const lead = Math.round(0.3 * sr); const bN = Math.round((burstMs / 1000) * sr); const brN = Math.round((breathMs / 1000) * sr); const vN = Math.round(0.5 * sr);
  const n = lead + bN + brN + vN + Math.round(0.2 * sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 10 ** (-75 / 20) * Math.sqrt(3) * (2 * r() - 1);
  const shaped = (len, chain, levelDb) => {
    let x = Float64Array.from({ length: len + 2000 }, () => 2 * r() - 1);
    for (const [t, f, q] of chain) x = biquad(x, t, f, q, sr);
    x = x.subarray(2000);
    let q = 0; for (const v of x) q += v * v;
    const g = 10 ** (levelDb / 20) / Math.sqrt(q / len);
    return x.map((v) => v * g);
  };
  const b = shaped(bN, BURSTS[kind], burstDb);
  for (let i = 0; i < bN; i++) out[lead + i] += b[i] * Math.exp((-2 * i) / bN);
  const br = shaped(brN, [['hp', 500, 0.7]], breathDb);
  for (let i = 0; i < brN; i++) out[lead + bN + i] += br[i];
  const v0 = lead + bN + brN;
  let q = 0; const tmp = new Float64Array(vN);
  for (let i = 0; i < vN; i++) { let s = 0; for (let h = 1; h * f0 < 5000; h++) s += Math.sin((2 * Math.PI * h * f0 * i) / sr) * (h <= 4 ? 1 : 4 / h) / h; tmp[i] = s; q += s * s; }
  const g = 10 ** (vowelDb / 20) / Math.sqrt(q / vN);
  for (let i = 0; i < vN; i++) out[v0 + i] += g * tmp[i] * Math.min(1, i / (0.01 * sr)) * Math.min(1, (vN - i) / (0.03 * sr));
  return { samples: out, sampleRate: sr, truth: { burstSec: lead / sr, onsetSec: v0 / sr } };
}
