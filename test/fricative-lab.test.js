// Fricative Lab: measuring a fricative's frequency shape, saving it as a
// filter, and rebuilding the sound from noise through that saved filter.
//
// The "recordings" are generated (test/fricative-signals.js): noise through
// ordinary biquad filters, not a voice and not the app's own synthesizer.
// These tests show that the numbers behave; they do not show that the result
// sounds like your "shh" or "sss". That needs listening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/pages/fricative-lab/fricative-model.js';
import { segmentSpectrum } from '../src/pages/frequency/vowel-model.js';
import { fakeRecording, SR } from './fricative-signals.js';

const analyzed = new Map();
function analysisOf(kind, opts = {}) {
  const key = kind + JSON.stringify(opts);
  if (!analyzed.has(key)) analyzed.set(key, F.analyzeFricative(fakeRecording(kind, opts)));
  return analyzed.get(key);
}
const soundOf = (kind, opts = {}) => ({ sampleRate: opts.sr || SR, analysis: analysisOf(kind, opts).analysis });

/** Mean level (dB) of x between lo and hi Hz, with the existing Vowel Lab spectrum (independent of the app's shape code). */
function bandDb(x, lo, hi, sr = SR) {
  const s = segmentSpectrum(x, sr, { fftSize: 2048, from: 4800, to: x.length - 4800 });
  let p = 0; let n = 0;
  for (let k = Math.round(lo / s.binHz); k <= Math.round(hi / s.binHz); k++) { p += 10 ** (s.db[k] / 10); n++; }
  return 10 * Math.log10(p / n);
}
const rmsDb = (x, a = 0, b = x.length) => { let q = 0; for (let i = a; i < b; i++) q += x[i] * x[i]; return 10 * Math.log10(q / (b - a) + 1e-20); };

test('steady shh, sss and fff are accepted as unvoiced noise without any pitch', () => {
  for (const k of ['shh', 'sss', 'fff']) {
    const r = analysisOf(k);
    assert.equal(r.ok, true, k);
    assert.equal(r.kind, 'unvoiced', k);
    assert.equal(r.analysis.voicing.voiced, false, k);
    assert.equal(r.analysis.voicing.f0, null, k);
    assert.equal(r.analysis.filter.db.length, F.ENV_POINTS);
    assert.equal(Math.max(...r.analysis.filter.db), 0);
  }
});

test('the steady part is inside the held sound, not the onset, the release or the silence', () => {
  // fakeRecording: 0.4 s silence, 60 ms rise, 2 s hold, 100 ms release
  const seg = analysisOf('shh').analysis.segment;
  assert.ok(seg.startSec >= 0.46 && seg.endSec <= 2.46, JSON.stringify(seg));
  assert.ok(seg.endSec - seg.startSec >= 1.4, 'uses up to 1.5 s');
  assert.ok(analysisOf('shh').analysis.filter.windows > 100, 'many short windows are averaged');
});

test('the measured shapes differ the way shh and sss do: shh peaks lower', () => {
  const shh = analysisOf('shh').analysis.stats;
  const sss = analysisOf('sss').analysis.stats;
  assert.ok(shh.peakHz > 2000 && shh.peakHz < 4500, `shh peak ${shh.peakHz}`);
  assert.ok(sss.peakHz > 5500, `sss peak ${sss.peakHz}`);
  assert.ok(sss.centroidHz - shh.centroidHz > 2500, `centroids ${shh.centroidHz} / ${sss.centroidHz}`);
  assert.ok(F.shapeDistanceDb(analysisOf('shh').analysis.filter, analysisOf('sss').analysis.filter) > 10);
});

test('shh and sss rebuilt from noise have measurably different spectra, each following its own saved shape', () => {
  const out = {};
  for (const k of ['shh', 'sss']) out[k] = F.synthesize(soundOf(k), { durationSec: 1.5 }).samples;
  // Independent measurement (Vowel Lab's segmentSpectrum): balance of 6–10 kHz against 2–4 kHz.
  const tilt = (x) => bandDb(x, 6000, 10000) - bandDb(x, 2000, 4000);
  assert.ok(tilt(out.shh) < -10, `shh: 6–10 kHz is ${tilt(out.shh).toFixed(1)} dB re 2–4 kHz`);
  assert.ok(tilt(out.sss) > 10, `sss: 6–10 kHz is ${tilt(out.sss).toFixed(1)} dB re 2–4 kHz`);
  // With the app's own shape measurement: each output is close to its own shape and far from the other.
  const m = { shh: F.measureOutput(out.shh, SR), sss: F.measureOutput(out.sss, SR) };
  const own = { shh: analysisOf('shh').analysis.filter, sss: analysisOf('sss').analysis.filter };
  assert.ok(F.shapeDistanceDb(own.shh, m.shh) < 2, `shh follows its shape: ${F.shapeDistanceDb(own.shh, m.shh)}`);
  assert.ok(F.shapeDistanceDb(own.sss, m.sss) < 2, `sss follows its shape: ${F.shapeDistanceDb(own.sss, m.sss)}`);
  assert.ok(F.shapeDistanceDb(m.shh, m.sss) > 10, `outputs differ by ${F.shapeDistanceDb(m.shh, m.sss)} dB`);
  assert.ok(F.shapeDistanceDb(own.shh, m.sss) > 10 && F.shapeDistanceDb(own.sss, m.shh) > 10);
});

test('the synthesized sound also follows the original recording itself', () => {
  for (const k of ['shh', 'sss', 'fff']) {
    const rec = fakeRecording(k);
    const a = analysisOf(k).analysis;
    const orig = F.measureShape(rec.samples, SR, { from: a.segment.from, to: a.segment.to });
    const syn = F.measureOutput(F.synthesize(soundOf(k)).samples, SR);
    assert.ok(F.shapeDistanceDb(orig, syn) < 2, `${k}: ${F.shapeDistanceDb(orig, syn)} dB`);
  }
});

test('the existing 8-point filter was checked against the same shape: it misses shh above 9 kHz', () => {
  const shh = F.evaluateFilters(analysisOf('shh').analysis, SR);
  const sss = F.evaluateFilters(analysisOf('sss').analysis, SR);
  // Measured shape follows closely; the 8-point cut-only filter (centres ≤ 9 kHz) does not for shh.
  assert.ok(shh.shapeErrDb < 2 && sss.shapeErrDb < 2, `shape errors ${shh.shapeErrDb}, ${sss.shapeErrDb}`);
  assert.ok(shh.eightErrDb > 2 * shh.shapeErrDb && shh.eightErrDb > 4, `8-point error for shh ${shh.eightErrDb} dB`);
  const at = (o, f) => F.shapeAt(o, f);
  const leak = at(shh.eightOutput, 14000) - at(analysisOf('shh').analysis.filter, 14000);
  assert.ok(leak > 15, `8-point filter lets ${leak.toFixed(0)} dB more through at 14 kHz than the shh shape has`);
});

test('loudness is separate from the shape: a quieter recording has the same shape and a lower saved level', () => {
  const loud = analysisOf('shh', { levelDb: -18 }).analysis;
  const soft = analysisOf('shh', { levelDb: -34 }).analysis;
  assert.ok(F.shapeDistanceDb(loud.filter, soft.filter) < 1);
  assert.ok(Math.abs(loud.loudness.rmsDb - soft.loudness.rmsDb - 16) < 0.5, `${loud.loudness.rmsDb} / ${soft.loudness.rmsDb}`);
  for (const a of [loud, soft]) {
    const y = F.synthesize({ sampleRate: SR, analysis: a }).samples;
    const mid = rmsDb(y, Math.round(0.1 * SR), Math.round(1.9 * SR));
    assert.ok(Math.abs(mid - a.loudness.rmsDb) < 0.5, `played at ${mid.toFixed(1)} dBFS, recorded ${a.loudness.rmsDb}`);
  }
});

test('sustained preview: 2 s with short fades, starting and ending at silence', () => {
  const y = F.synthesize(soundOf('sss')).samples;
  assert.equal(y.length, F.PREVIEW_SEC * SR);
  assert.equal(Math.abs(y[0]), 0);
  assert.ok(Math.abs(y[y.length - 1]) < 1e-6);
  const f = Math.round(F.FADE_SEC * SR);
  assert.ok(rmsDb(y, 0, f / 4) < rmsDb(y, f, 2 * f) - 10, 'fade in');
  assert.ok(rmsDb(y, y.length - f / 4, y.length) < rmsDb(y, y.length - 2 * f, y.length - f) - 10, 'fade out');
  assert.ok(F.FADE_SEC <= 0.05, 'fades are short');
});

test('recorded timing is kept: playback can follow the level over time', () => {
  const s = soundOf('shh');
  const y = F.synthesize(s, { timing: 'recorded' }).samples;
  const c = s.analysis.timing.contour;
  assert.ok(Math.abs(y.length - c.db.length * c.frameSec * SR) < 2);
  assert.ok(rmsDb(y, 0, Math.round(0.3 * SR)) < -55, 'silent before the sound, as recorded');
  assert.ok(rmsDb(y, Math.round(2.7 * SR), y.length) < -55, 'silent after the release, as recorded');
  assert.ok(Math.abs(rmsDb(y, Math.round(0.8 * SR), Math.round(1.8 * SR)) - s.analysis.loudness.rmsDb) < 1);
});

test('clear retry messages: silence, too weak, too short, low rumble and a hum are not accepted', () => {
  const cases = [
    ['silent', { samples: new Float32Array(3 * SR), sampleRate: SR }],
    ['weak', fakeRecording('shh', { levelDb: -56 })],
    ['too-short', fakeRecording('shh', { holdSec: 0.2, padSec: 0.1 })],
    ['no-steady', fakeRecording('shh', { holdSec: 0.25, padSec: 0.6 })],
    ['low-noise', fakeRecording('rumble')],
    ['pitched', fakeRecording('rumble', { f0: 150, voicedDb: 20, levelDb: -40 })],
  ];
  for (const [code, rec] of cases) {
    const r = F.analyzeFricative(rec);
    assert.equal(r.ok, false, code);
    assert.equal(r.code, code, `${code}: got ${r.code}`);
    assert.ok(r.title && r.message && r.tip, code);
    assert.match(r.tip, /record/i, `${code} tip says to record again`);
  }
});

test('voicing under the hiss is detected and the page says only the noise part is rebuilt', () => {
  const r = analysisOf('sss', { f0: 140, voicedDb: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'voiced-noise-only');
  assert.ok(Math.abs(r.analysis.voicing.f0 - 140) < 5, `f0 ${r.analysis.voicing.f0}`);
  const w = r.warnings.find((x) => x.code === 'voiced');
  assert.ok(w && /NOT rebuilt/.test(w.text) && /noise only/.test(w.text));
});

test('the saved filter is what plays after reopening: saved, reloaded, with no recording at all', () => {
  const r = analysisOf('shh');
  const s = F.makeSound({ id: 'a', name: 'shh 1', label: 'shh', sampleRate: SR, analysis: r.analysis, kind: r.kind, warnings: r.warnings, audioId: 'gone' });
  // What the page stores (localStorage JSON) and what an exported file holds.
  const reopened = JSON.parse(JSON.stringify(s));
  const fromFile = F.parseSoundDocument(JSON.parse(JSON.stringify(F.soundDocument(s))), 'b');
  assert.ok(F.isPlayable(reopened) && F.isPlayable(fromFile));
  const before = F.synthesize(s).samples;
  for (const again of [reopened, fromFile]) assert.deepEqual(Array.from(F.synthesize(again).samples), Array.from(before));
  // Changing the saved filter changes the sound: playback really reads it.
  const edited = JSON.parse(JSON.stringify(s));
  edited.analysis.filter.db = analysisOf('sss').analysis.filter.db.slice();
  const m = F.measureOutput(F.synthesize(edited).samples, SR);
  assert.ok(F.shapeDistanceDb(analysisOf('sss').analysis.filter, m) < 2);
  assert.throws(() => F.parseSoundDocument({ format: 'other' }), /not a Fricative Lab/);
});

test('reusing one saved sound after another gives the same sound again', () => {
  const a1 = F.synthesize(soundOf('shh')).samples;
  F.synthesize(soundOf('sss'));
  const a2 = F.synthesize(soundOf('shh')).samples;
  assert.deepEqual(Array.from(a1), Array.from(a2));
});

test('works at 44.1 kHz as well', () => {
  const sr = 44100;
  const shh = analysisOf('shh', { sr }); const sss = analysisOf('sss', { sr });
  assert.ok(shh.ok && sss.ok);
  const m1 = F.measureOutput(F.synthesize(soundOf('shh', { sr })).samples, sr);
  const m2 = F.measureOutput(F.synthesize(soundOf('sss', { sr })).samples, sr);
  assert.ok(F.shapeDistanceDb(m1, m2, sr) > 10);
});

test('a slightly unsteady level still gives the same broad shape', () => {
  const r = analysisOf('shh', { wobbleDb: 3 });
  assert.equal(r.ok, true);
  assert.ok(F.shapeDistanceDb(r.analysis.filter, analysisOf('shh').analysis.filter) < 1.5);
});
