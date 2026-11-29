// Face Morph measurements (step 4). Landmarks are generated, not a real face.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeFace } from './face-signals.js';
import { faceFeatures, featuresToPoint, stableExpression, coupling, fitRange, loadFaceProject, DEFAULT_RANGE } from '../src/pages/face-map/face-model.js';

test('opening, width and brow are measured as ratios to the eye distance', () => {
  const f = faceFeatures(fakeFace({ open: 0.3, width: 0.6, brow: 0.28 }));
  assert.ok(f.ok);
  assert.ok(Math.abs(f.open - 0.3) < 1e-6 && Math.abs(f.width - 0.6) < 1e-6 && Math.abs(f.brow - 0.28) < 1e-6, JSON.stringify(f));
});

test('moving closer to the camera does not move the marker', () => {
  const a = featuresToPoint(faceFeatures(fakeFace({ open: 0.3, width: 0.6 })));
  const b = featuresToPoint(faceFeatures(fakeFace({ open: 0.3, width: 0.6, scale: 1.6 })));
  assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9);
});

test('axes: x = width, y = opening; the other pair puts brows on x', () => {
  const lo = featuresToPoint({ open: DEFAULT_RANGE.open[0], width: DEFAULT_RANGE.width[0], brow: 0.25 });
  const hi = featuresToPoint({ open: DEFAULT_RANGE.open[1], width: DEFAULT_RANGE.width[1], brow: 0.25 });
  assert.deepEqual([lo.x, lo.y, hi.x, hi.y], [0, 0, 1, 1]);
  const br = featuresToPoint({ open: 0.2, width: 0.5, brow: DEFAULT_RANGE.brow[1] }, 'brow-open');
  assert.equal(br.x, 1);
});

test('no face or too few points → not ok', () => {
  assert.equal(faceFeatures(null).ok, false);
  assert.equal(faceFeatures([{ x: 0, y: 0 }]).ok, false);
});

test('the expression is the median of the still frames; moving frames are left out', () => {
  const frames = [];
  for (let i = 0; i < 12; i++) frames.push({ open: 0.3 + (i % 2 ? 0.004 : -0.004), width: 0.5, brow: 0.25 });
  frames.push({ open: 0.05, width: 0.65, brow: 0.25 }, { open: 0.45, width: 0.4, brow: 0.25 }); // a twitch at the end
  const r = stableExpression(frames);
  assert.ok(r.ok);
  assert.ok(Math.abs(r.value.open - 0.3) < 0.005, String(r.value.open));
  assert.ok(r.used < r.total);
});

test('a moving face or a lost face gives a message', () => {
  const moving = Array.from({ length: 20 }, (_, i) => ({ open: (i % 2) * 0.4, width: 0.5, brow: 0.25 }));
  assert.match(stableExpression(moving).reason, /moving/);
  assert.match(stableExpression([]).reason, /No face/);
});

test('coupling and fitted range', () => {
  const together = Array.from({ length: 50 }, (_, i) => ({ open: i / 100, width: 0.7 - i / 200, brow: 0.25 }));
  assert.ok(coupling(together, 'open', 'width') < -0.99);
  const r = fitRange(together);
  assert.ok(r.open[0] < 0.03 && r.open[1] > 0.45);
  assert.ok(r.brow[1] - r.brow[0] >= 0.04 - 1e-9);
});

test('saved project keeps raw expressions and drops broken entries', () => {
  const p = loadFaceProject({ pair: 'brow-open', sounds: [{ id: 'a', name: 'ah', analysis: { kind: 'pitched', f0: 200, amps: [1] }, expr: { open: 0.3, width: 0.5, brow: 0.25 } }, { id: 'b', analysis: {}, expr: { open: 'x' } }] });
  assert.equal(p.pair, 'brow-open');
  assert.equal(p.sounds.length, 1);
  assert.deepEqual(p.sounds[0].expr, { open: 0.3, width: 0.5, brow: 0.25 });
});
