// Face Morph: pure measurements from MediaPipe Face Landmarker points.
//
// Every distance is measured in pixels (x × width, y × height, so a wide
// camera picture does not stretch it) and divided by the distance between
// the outer eye corners. That distance does not change when the jaw opens or
// the lips move, so it is a better face-size ruler than the face height (the
// chin moves down when the mouth opens). Moving closer to the camera makes
// every distance bigger by the same factor, so the ratios stay the same.
//
//   open   inner upper lip (13) ↔ inner lower lip (14)    0 = closed
//   width  mouth corner (61) ↔ mouth corner (291)          ~0.55 relaxed
//   brow   eyebrow (105 / 334) ↔ upper eyelid (159 / 386), mean of both sides

export const LMK = { upperLip: 13, lowerLip: 14, cornerA: 61, cornerB: 291, eyeA: 33, eyeB: 263, browA: 105, lidA: 159, browB: 334, lidB: 386 };

export const FEATURES = {
  open: { key: 'open', label: 'Mouth opening', low: 'closed', high: 'open', color: '#ff79c6' },
  width: { key: 'width', label: 'Mouth width', low: 'narrow (lips forward, “oo”)', high: 'wide (“ee”, smile)', color: '#58d1ff' },
  brow: { key: 'brow', label: 'Eyebrow raise', low: 'brows relaxed', high: 'brows raised', color: '#ffd866' },
};

// x first, then y. The second pair is the fallback if opening and width move together too much.
export const AXIS_PAIRS = {
  'width-open': { id: 'width-open', x: 'width', y: 'open', text: 'Mouth width (x) × mouth opening (y)' },
  'brow-open': { id: 'brow-open', x: 'brow', y: 'open', text: 'Eyebrow raise (x) × mouth opening (y)' },
};
export const DEFAULT_PAIR = 'width-open';

// Typical ranges (ratio to the eye-corner distance). "Fit to my face" replaces them.
export const DEFAULT_RANGE = { open: [0.02, 0.5], width: [0.4, 0.7], brow: [0.2, 0.32] };
export const MIN_SPAN = { open: 0.12, width: 0.08, brow: 0.04 };

const dist = (a, b, w, h) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);

/** { ok, open, width, brow, eyeDist } from one face's landmarks (null / too few points → ok:false). */
export function faceFeatures(lms, width = 640, height = 480) {
  if (!Array.isArray(lms) || lms.length < 400) return { ok: false };
  const p = (i) => lms[i];
  const eye = dist(p(LMK.eyeA), p(LMK.eyeB), width, height);
  if (!(eye > 1)) return { ok: false };
  const brow = (dist(p(LMK.browA), p(LMK.lidA), width, height) + dist(p(LMK.browB), p(LMK.lidB), width, height)) / 2;
  return {
    ok: true,
    open: dist(p(LMK.upperLip), p(LMK.lowerLip), width, height) / eye,
    width: dist(p(LMK.cornerA), p(LMK.cornerB), width, height) / eye,
    brow: brow / eye,
    eyeDist: eye,
  };
}

export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export function norm(f, key, range = DEFAULT_RANGE) {
  const [lo, hi] = range[key] || DEFAULT_RANGE[key];
  return clamp01((f[key] - lo) / (hi - lo || 1));
}

/** The map point (0..1, 0..1) for raw features under an axis pair and range. */
export function featuresToPoint(f, pairId = DEFAULT_PAIR, range = DEFAULT_RANGE) {
  const pair = AXIS_PAIRS[pairId] || AXIS_PAIRS[DEFAULT_PAIR];
  return { x: norm(f, pair.x, range), y: norm(f, pair.y, range) };
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

/**
 * One expression from several frames: the frames that are still (each feature
 * moved less than `maxStep` of its range since the previous frame) are kept,
 * and each feature is the median of those. Needs at least `minFrames`.
 * frames: [{ open, width, brow }] (face-lost frames already left out).
 */
export function stableExpression(frames, { range = DEFAULT_RANGE, maxStep = 0.04, minFrames = 5 } = {}) {
  const keys = ['open', 'width', 'brow'];
  const span = (k) => Math.max(MIN_SPAN[k], (range[k] || DEFAULT_RANGE[k])[1] - (range[k] || DEFAULT_RANGE[k])[0]);
  const still = frames.filter((f, i) => {
    const prev = frames[i - 1]; const next = frames[i + 1];
    const near = (o) => !o || keys.every((k) => Math.abs(f[k] - o[k]) / span(k) <= maxStep);
    return near(prev) && near(next);
  });
  if (frames.length < minFrames) return { ok: false, used: still.length, total: frames.length, reason: frames.length ? `Only ${frames.length} face frame${frames.length === 1 ? '' : 's'} were seen (at least ${minFrames} are needed). Keep your whole face in view.` : 'No face was seen. Keep your whole face in view of the camera.' };
  if (still.length < minFrames) return { ok: false, used: still.length, total: frames.length, reason: `Your face was moving: only ${still.length} of ${frames.length} frames were still. Hold the expression still for a moment.` };
  const value = Object.fromEntries(keys.map((k) => [k, median(still.map((f) => f[k]))]));
  const spread = Object.fromEntries(keys.map((k) => [k, median(still.map((f) => Math.abs(f[k] - value[k]))) / span(k)]));
  return { ok: true, value, used: still.length, total: frames.length, spread };
}

/** Pearson correlation of two features over frames (NaN if either does not move). */
export function coupling(frames, a, b) {
  const n = frames.length;
  if (n < 3) return NaN;
  const ma = frames.reduce((q, f) => q + f[a], 0) / n;
  const mb = frames.reduce((q, f) => q + f[b], 0) / n;
  let sab = 0; let saa = 0; let sbb = 0;
  for (const f of frames) { const da = f[a] - ma; const db = f[b] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/** A range fitted to observed frames: 3rd–97th percentile, at least MIN_SPAN wide. */
export function fitRange(frames, fallback = DEFAULT_RANGE) {
  const out = {};
  for (const k of ['open', 'width', 'brow']) {
    const v = frames.map((f) => f[k]).filter(Number.isFinite).sort((x, y) => x - y);
    if (v.length < 10) { out[k] = [...fallback[k]]; continue; }
    let lo = v[Math.floor(0.03 * (v.length - 1))]; let hi = v[Math.ceil(0.97 * (v.length - 1))];
    if (hi - lo < MIN_SPAN[k]) { const c = (hi + lo) / 2; lo = c - MIN_SPAN[k] / 2; hi = c + MIN_SPAN[k] / 2; }
    out[k] = [Math.max(0, lo), hi];
  }
  return out;
}

/** Saved project: sounds keep their raw expression, so a new range or axis pair moves the dot but not the expression. */
export const FACE_KEY = 'faceMap.project.v1';
export function emptyFaceProject() {
  return { version: 1, pair: DEFAULT_PAIR, range: JSON.parse(JSON.stringify(DEFAULT_RANGE)), rangeSource: 'default', sounds: [], power: 2 };
}
export function loadFaceProject(raw) {
  const p = emptyFaceProject();
  if (!raw || typeof raw !== 'object') return p;
  if (AXIS_PAIRS[raw.pair]) p.pair = raw.pair;
  if (raw.range) for (const k of Object.keys(p.range)) { const r = raw.range[k]; if (Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[1] > r[0]) p.range[k] = [r[0], r[1]]; }
  if (raw.rangeSource === 'fitted') p.rangeSource = 'fitted';
  if (Number.isFinite(raw.power)) p.power = raw.power;
  for (const s of Array.isArray(raw.sounds) ? raw.sounds : []) {
    if (!s || typeof s.id !== 'string' || !s.analysis || !s.expr) continue;
    const e = s.expr;
    if (!['open', 'width', 'brow'].every((k) => Number.isFinite(e[k]))) continue;
    p.sounds.push({ id: s.id, name: String(s.name || 'Sound').slice(0, 40), audioId: typeof s.audioId === 'string' ? s.audioId : null, analysis: s.analysis, expr: { open: e.open, width: e.width, brow: e.brow }, from: s.from === 'motion-morph' ? 'motion-morph' : 'face', teach: s.teach === 'assigned' ? 'assigned' : 'recorded', frames: Number.isFinite(s.frames) ? s.frames : null, createdAt: s.createdAt || null });
  }
  return p;
}
