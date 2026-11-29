// Motion Morph fricatives (step 1 of Dr. Minces's feedback, November 29):
// the frequency shape measured from a steady "shh", "sss" or "fff" is saved
// with the sound as its filter, the level is saved separately, and playback
// is generated noise through that saved filter.
//
// The "recordings" are generated noise through ordinary biquad filters
// (test/fricative-signals.js), not voices and not the app's own filter, so
// these tests show the numbers behave; they do not show that the result
// sounds like a real "shh". That needs listening.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMySound } from '../src/pages/pose-map/sound-analysis.js';
import { noiseSpectrum, soundParams, blendSounds, noiseFilterTargets, partGains, takeSource, NOISE_REF_DB } from '../src/pages/pose-map/pose-sound.js';
import * as NS from '../src/pages/pose-map/noise-shape.js';
import { loadProject, cleanAnalysis } from '../src/pages/pose-map/pose-model.js';
import { idwWeights } from '../src/pages/vowel-morph/morph-model.js';
import { fakeRecording, SR } from './fricative-signals.js';

const cache = new Map();
const rec = (kind, opts = {}) => { const k = kind + JSON.stringify(opts); if (!cache.has(k)) cache.set(k, fakeRecording(kind, opts)); return cache.get(k); };
const an = (kind, opts = {}) => analyzeMySound(rec(kind, opts));
/** The synthesizer's noise for saved bands: white noise through the FIR the page plays, measured like a recording. */
const synthBands = (bands, sr = SR) => noiseSpectrum(NS.convolve(NS.whiteNoise(Math.round(0.8 * sr), 5), NS.firFromBands(bands, sr)).subarray(2048), sr).bands;

/** The earlier Motion Morph noise synth (24 parallel 2nd-order band-passes, as Web Audio runs them), simulated. */
function oldBank(bands, sr = SR, n = Math.round(0.8 * sr)) {
  const x = NS.whiteNoise(n, 5);
  const out = new Float32Array(n);
  for (const b of noiseFilterTargets(bands, sr)) {
    if (!b.gain) continue;
    const w = (2 * Math.PI * b.freq) / sr; const al = Math.sin(w) / (2 * b.Q); const c = Math.cos(w); const a0 = 1 + al;
    let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
    for (let i = 0; i < n; i++) { const v = (al * x[i] - al * x2 + 2 * c * y1 - (1 - al) * y2) / a0; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; out[i] += b.gain * v; }
  }
  return noiseSpectrum(out.subarray(2048), sr).bands;
}

test('steady shh, sss and fff are saved as noise with a shape, a level and a steady part, no pitch needed', () => {
  for (const k of ['shh', 'sss', 'fff']) {
    const r = an(k);
    assert.ok(r.ok, `${k}: ${r.reason}`);
    assert.equal(r.analysis.kind, 'noise');
    assert.equal(r.analysis.f0, null);
    const n = r.analysis.noise;
    assert.equal(n.bands.length, 24);
    assert.ok(Math.abs(n.levelDb - -24) < 1, `${k} level ${n.levelDb}`); // fakeRecording holds at −24 dBFS
    // 0.4 s silence + 60 ms rise, then 2 s held: the steady part is inside the held part
    assert.ok(n.sectionSec[0] >= 0.46 && n.sectionSec[1] <= 2.46 && n.sectionSec[1] - n.sectionSec[0] >= 1.4, JSON.stringify(n.sectionSec));
    assert.ok(n.contour.db.length > 250, 'level over time saved');
  }
});

test('the measured shapes differ like shh and sss: shh peaks near 3 kHz, sss above 6 kHz', () => {
  const shh = NS.bandStats(an('shh').analysis.noise.bands);
  const sss = NS.bandStats(an('sss').analysis.noise.bands);
  assert.ok(shh.peakHz > 2000 && shh.peakHz < 4500, `shh ${shh.peakHz}`);
  assert.ok(sss.peakHz > 6000, `sss ${sss.peakHz}`);
  assert.ok(NS.bandDistanceDb(an('shh').analysis.noise.bands, an('sss').analysis.noise.bands) > 10);
});

test('shh and sss synthesized from their saved filters have measurably different spectra, each close to its own shape', () => {
  const a = an('shh').analysis.noise.bands;
  const b = an('sss').analysis.noise.bands;
  const sa = synthBands(a);
  const sb = synthBands(b);
  assert.ok(NS.bandDistanceDb(a, sa) < 1.5, `shh follows its filter: ${NS.bandDistanceDb(a, sa)} dB`);
  assert.ok(NS.bandDistanceDb(b, sb) < 1.5, `sss follows its filter: ${NS.bandDistanceDb(b, sb)} dB`);
  assert.ok(NS.bandDistanceDb(sa, sb) > 10, `outputs ${NS.bandDistanceDb(sa, sb)} dB apart`);
  assert.ok(NS.bandStats(sb).centroidHz - NS.bandStats(sa).centroidHz > 3000);
});

test('why the filter changed: the earlier 24 band-pass filters flattened the shapes', () => {
  for (const k of ['shh', 'sss']) {
    const b = an(k).analysis.noise.bands;
    const oldErr = NS.bandDistanceDb(b, oldBank(b));
    const newErr = NS.bandDistanceDb(b, synthBands(b));
    assert.ok(oldErr > 4 && newErr < oldErr / 3, `${k}: band-pass bank ${oldErr} dB, FIR ${newErr} dB`);
  }
});

test('the level is kept apart from the shape: a quieter recording has the same shape and plays quieter', () => {
  const loud = an('shh', { levelDb: -24 }).analysis.noise;
  const soft = an('shh', { levelDb: -38 }).analysis.noise;
  assert.ok(NS.bandDistanceDb(loud.bands, soft.bands) < 1);
  assert.ok(Math.abs(loud.levelDb - soft.levelDb - 14) < 0.5);
  assert.ok(Math.abs(20 * Math.log10(NS.noiseLevelGain(loud.levelDb) / NS.noiseLevelGain(soft.levelDb)) - 14) < 0.6);
  assert.equal(NS.noiseLevelGain(NOISE_REF_DB), 1);
  assert.equal(NS.noiseLevelGain(null), 1, 'sounds saved before levels play as before');
  // The FIR alone always gives the same RMS: loudness comes only from the saved level.
  const y = NS.convolve(NS.whiteNoise(SR, 2), NS.firFromBands(loud.bands, SR)).subarray(2048);
  assert.ok(Math.abs(NS.rmsDb(y) - -20) < 0.5);
});

test('silence and a too-weak take get a clear try-again message', () => {
  const silent = analyzeMySound({ samples: new Float32Array(3 * SR), sampleRate: SR });
  assert.equal(silent.ok, false);
  assert.equal(silent.code, 'silent');
  const weak = an('shh', { levelDb: -56 });
  assert.equal(weak.ok, false);
  assert.equal(weak.code, 'weak', weak.reason);
  assert.match(weak.reason, /too weak to analyze/);
  assert.match(weak.tip, /try again/);
  const rumble = an('rumble');
  assert.equal(rumble.ok, false);
});

test('the same saved filter is used after reopening: saved, reloaded and played give the same numbers', () => {
  const a = an('sss').analysis;
  const project = loadProject({ version: 4, sounds: [{ id: 's1', name: 'sss', source: 'recorded', audioId: 'r1', analysis: a, place: { angles: { bend: 50, lift: 60 }, placedBy: 'click' } }], takes: [] });
  const reopened = loadProject(JSON.parse(JSON.stringify(project))).sounds[0].analysis;
  assert.deepEqual(reopened.noise.bands, a.noise.bands);
  assert.equal(reopened.noise.levelDb, a.noise.levelDb);
  const p1 = soundParams(a);
  const p2 = soundParams(reopened);
  assert.deepEqual(p2, p1);
  assert.deepEqual(Array.from(NS.firFromBands(p2.bands, SR)), Array.from(NS.firFromBands(p1.bands, SR)));
  // a sound saved before levels were kept still loads and plays
  assert.ok(soundParams(cleanAnalysis({ kind: 'noise', noise: { bands: a.noise.bands } })));
});

const AH = soundParams({ kind: 'pitched', f0: 200, amps: [1, 0.8, 0.5, 0.3, 0.2] });
const EE = soundParams({ kind: 'pitched', f0: 260, amps: [1, 0.2, 0.1, 0.3, 0.4] });

test('fricative to fricative: the saved shapes and the noise levels blend, no pitch appears', () => {
  const shh = soundParams(an('shh').analysis);
  const sss = soundParams(an('sss', { levelDb: -34 }).analysis);
  const mid = blendSounds([{ params: shh, weight: 0.5 }, { params: sss, weight: 0.5 }], { mode: 'morph' });
  assert.ok(Number.isNaN(mid.f0) && mid.harm === 0 && mid.noise === 1);
  assert.ok(Math.abs(mid.noiseDb - (shh.noiseDb + sss.noiseDb) / 2) < 1e-9);
  for (let b = 0; b < 24; b++) assert.ok(Math.abs(mid.bands[b] - (shh.bands[b] + sss.bands[b]) / 2) < 1e-9);
  // the blended shape lies between: closer to each end than the ends are to each other
  const d = NS.bandDistanceDb(shh.bands, sss.bands);
  assert.ok(NS.bandDistanceDb(mid.bands, shh.bands) < d && NS.bandDistanceDb(mid.bands, sss.bands) < d);
});

test('vowel to fricative: the harmonic level falls and the noise rises; pitch comes from the vowels only; silent harmonics at the shh anchor', () => {
  const shh = soundParams(an('shh').analysis);
  let prevH = Infinity;
  let prevN = -Infinity;
  for (const w of [0, 0.25, 0.5, 0.75, 1]) {
    for (const mode of ['morph', 'layer']) {
      const p = blendSounds([{ params: AH, weight: 1 - w }, { params: EE, weight: 0 }, { params: shh, weight: w }], { mode });
      if (w < 1) assert.equal(p.f0, 200, 'f0 from the voiced example only');
      if (w === 1) { assert.equal(p.harm, 0); assert.equal(partGains(p).harm, 0); }
      if (mode === 'layer') {
        const g = partGains(p);
        assert.ok(g.harm <= prevH && g.noise >= prevN);
        prevH = g.harm; prevN = g.noise;
      }
    }
  }
  // two vowels and the fricative: pitch is the vowels' weighted f0, untouched by the fricative's weight
  const p = blendSounds([{ params: AH, weight: 0.25 }, { params: EE, weight: 0.25 }, { params: shh, weight: 0.5 }]);
  assert.ok(Math.abs(p.f0 - 230) < 1e-9);
});

test('a drawn fricative line counts as one source, so it does not overpower a dot', () => {
  const shh = soundParams(an('shh').analysis);
  const line = Array.from({ length: 30 }, (_, i) => ({ pos: { x: 0.8, y: 0.2 + i * 0.02 }, params: shh }));
  const here = { x: 0.5, y: 0.5 };
  const ts = takeSource(line, here);
  const w = idwWeights([{ x: 0.2, y: 0.5 }, ts.pos], here, 2);
  assert.ok(Math.abs(w[0] - 0.5) < 1e-9, `vowel dot ${w[0]}`);
  const b = blendSounds([{ params: AH, weight: w[0] }, { params: ts.params, weight: w[1] }]);
  assert.ok(Math.abs(b.harm - 0.5) < 1e-9 && Math.abs(b.noise - 0.5) < 1e-9 && b.noiseDb === shh.noiseDb);
});
