// Motion Morph syllables (step 3): "pa", "ta", "ka" are saved as a burst,
// a breathy interval and a vowel onset, with their timing, and rebuilt in
// that order. The takes are generated (test/fricative-signals.js), so these
// tests check the measurements and timing, not how natural the result sounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSyllable, renderSyllable } from '../src/pages/pose-map/syllable-model.js';
import { bandStats } from '../src/pages/pose-map/noise-shape.js';
import { soundParams } from '../src/pages/pose-map/pose-sound.js';
import { cleanAnalysis } from '../src/pages/pose-map/pose-model.js';
import { fakeSyllable } from './fricative-signals.js';

const takes = Object.fromEntries(['pa', 'ta', 'ka'].map((k) => [k, fakeSyllable(k)]));
const res = Object.fromEntries(Object.entries(takes).map(([k, t]) => [k, analyzeSyllable(t)]));

test('burst and vowel onset are found where they were generated', () => {
  for (const [k, r] of Object.entries(res)) {
    assert.ok(r.ok, `${k}: ${r.reason}`);
    const t = takes[k].truth;
    assert.ok(Math.abs(r.syllable.timing.burstSec - t.burstSec) < 0.005, `${k} burst ${r.syllable.timing.burstSec}`);
    assert.ok(Math.abs(r.syllable.timing.onsetSec - t.onsetSec) < 0.01, `${k} onset ${r.syllable.timing.onsetSec} vs ${t.onsetSec}`);
    assert.ok(Math.abs(r.syllable.vowel.f0 - 200) < 3, `${k} f0 ${r.syllable.vowel.f0}`);
    assert.ok(r.syllable.breath, `${k} has a breathy interval`);
  }
});

test('pa, ta and ka bursts have different shapes (low, high, middle)', () => {
  const c = Object.fromEntries(Object.entries(res).map(([k, r]) => [k, bandStats(r.syllable.burst.bands).centroidHz]));
  assert.ok(c.pa < c.ka && c.ka < c.ta, JSON.stringify(c));
});

test('hand-placed markers change the saved timing', () => {
  const r0 = res.pa;
  const r = analyzeSyllable(takes.pa, { burstSec: r0.syllable.timing.burstSec, onsetSec: r0.syllable.timing.onsetSec + 0.03 });
  assert.ok(r.ok);
  assert.ok(Math.abs(r.syllable.timing.votMs - (r0.syllable.timing.votMs + 30)) < 2, `${r0.syllable.timing.votMs} → ${r.syllable.timing.votMs}`);
});

test('the rebuilt syllable keeps burst → breath → vowel timing, and a re-analysis finds it again', () => {
  const syl = res.ta.syllable;
  const y = renderSyllable(syl, { sampleRate: 48000 });
  assert.ok(Math.abs((y.marks.onsetSec - y.marks.burstSec) * 1000 - syl.timing.votMs) < 1);
  const again = analyzeSyllable({ samples: y.samples, sampleRate: y.sampleRate });
  assert.ok(again.ok, again.reason);
  assert.ok(Math.abs(again.syllable.timing.votMs - syl.timing.votMs) < 8, `${syl.timing.votMs} vs ${again.syllable.timing.votMs}`);
});

test('silence is refused with a try-again message', () => {
  const r = analyzeSyllable({ samples: new Float32Array(48000 * 2), sampleRate: 48000 });
  assert.equal(r.ok, false);
  assert.ok(r.reason && r.tip);
});

test('a syllable survives saving and is never part of the continuous blend', () => {
  const an = { kind: 'syllable', status: 'ok', f0: res.ka.syllable.vowel.f0, amps: [], syllable: res.ka.syllable, summary: { label: 'ka' } };
  const back = cleanAnalysis(JSON.parse(JSON.stringify(an)));
  assert.equal(back.kind, 'syllable');
  assert.deepEqual(back.syllable.timing, res.ka.syllable.timing);
  assert.equal(soundParams(back), null);
});
