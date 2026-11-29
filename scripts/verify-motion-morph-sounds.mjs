// Browser checks for this week's Motion Morph additions (#/pose-map):
//   1. fricatives: record shh / sss, saved shape shown, synthesized output differs
//   2. blending: vowel ↔ fricative dot, then a drawn "shh" line; percentages match
//      the synth weights; a line does not overpower a dot; mouse vs arms agree
//   3. syllables: pa / ta / ka recorded, markers, synthesis, one-shot trigger
// Usage: npx vite --port 5182, then: node scripts/verify-motion-morph-sounds.mjs http://localhost:5182/
//
// SIMULATED INPUT: the microphone plays generated recordings (test/fricative-signals.js
// and a harmonic vowel), the arms are a generated stick figure fed through the page's
// own pose handler, and the mouse is Playwright's. Sound is measured at the app's
// output analyser, not listened to.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fakeRecording, fakeSyllable } from '../test/fricative-signals.js';
import { bandStats } from '../src/pages/pose-map/noise-shape.js';

const require = createRequire(import.meta.url);
let playwright;
for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
  try { playwright = require(p); break; } catch { /* next */ }
}
if (!playwright) { console.error('Playwright not found.'); process.exit(2); }
const url = (process.argv[2] || 'http://localhost:5182/').replace(/#.*$/, '');
const shots = new URL('../verification/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ── generated recordings (48 kHz) ──
const SR = 48000;
const pack = (x) => Array.from(x, (v) => Math.round(v * 1e4) / 1e4);
function vowel(f0, amps, sec = 3, db = -20) {
  const n = Math.round(sec * SR); const out = new Float32Array(n);
  const g = 10 ** (db / 20) / Math.sqrt(amps.reduce((q, a) => q + a * a / 2, 0));
  for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < amps.length; k++) v += amps[k] * Math.sin(2 * Math.PI * f0 * (k + 1) * i / SR); out[i] = g * v; }
  return out;
}
const pad = (x, preSec, postSec = 0.3) => { const o = new Float32Array(Math.round(preSec * SR) + x.length + Math.round(postSec * SR)); o.set(x, Math.round(preSec * SR)); return o; };
const SIG = {
  ah: pack(vowel(200, [0.5, 0.8, 1, 0.9, 0.5, 0.3, 0.2, 0.15])),
  shh: pack(fakeRecording('shh', { holdSec: 3.5, padSec: 0 }).samples),
  sss: pack(fakeRecording('sss', { holdSec: 3.5, padSec: 0 }).samples),
  pa: pack(pad(fakeSyllable('pa').samples, 0.15)),
  ta: pack(pad(fakeSyllable('ta').samples, 0.15)),
  ka: pack(pad(fakeSyllable('ka').samples, 0.15)),
};

const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1300 }, permissions: ['camera', 'microphone'] });
await context.addInitScript(() => {
  if (!sessionStorage.getItem('seeded')) { localStorage.removeItem('poseMap.project.v1'); sessionStorage.setItem('seeded', '1'); }
  // Fake microphone: plays the buffer chosen with __mic.use(name, loop) from the moment the app opens the mic.
  let ctx = null; let mix = null; let cur = null; let want = null;
  const bufs = {};
  const ensure = () => { if (!ctx) { ctx = new AudioContext({ sampleRate: 48000 }); mix = ctx.createGain(); } return ctx; };
  const start = () => {
    if (cur) { try { cur.stop(); } catch { /* */ } cur = null; }
    if (!want || !bufs[want.name]) return;
    cur = ctx.createBufferSource(); cur.buffer = bufs[want.name]; cur.loop = want.loop; cur.connect(mix); cur.start();
  };
  window.__mic = {
    load(name, data) { ensure(); const b = ctx.createBuffer(1, data.length, 48000); b.copyToChannel(Float32Array.from(data), 0); bufs[name] = b; },
    use(name, loop = false) { want = name ? { name, loop } : null; if (ctx) start(); },
  };
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (c && c.video) return real(c);
    ensure(); const dest = ctx.createMediaStreamDestination(); mix.connect(dest); start(); return dest.stream;
  };
  window.__body = ({ bend = 0, lift = 15 } = {}) => {
    const D = Math.PI / 180;
    const lms = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
    const set = (i, x, y) => { lms[i] = { x, y, z: 0, visibility: 0.99 }; };
    set(12, 0.40, 0.35); set(11, 0.60, 0.35); set(24, 0.42, 0.70); set(23, 0.58, 0.70);
    set(14, 0.40, 0.50); set(16, 0.40 + 0.15 * Math.sin(bend * D), 0.50 + 0.15 * Math.cos(bend * D));
    const a = Math.atan2(0.35, -0.02) - lift * D;
    set(13, 0.60 + 0.15 * Math.cos(a), 0.35 + 0.15 * Math.sin(a)); set(15, 0.60 + 0.3 * Math.cos(a), 0.35 + 0.3 * Math.sin(a));
    set(0, 0.5, 0.2);
    return lms;
  };
  window.__pose = { bend: 10, lift: 15 };
  window.__feedOn = false;
  setInterval(() => { if (window.__feedOn && window.__poseMap) window.__poseMap.feed({ landmarks: window.__body(window.__pose), world: null, width: 480, height: 480, t: performance.now() }); }, 33);
});

const errors = [];
const page = await context.newPage();
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|\[vite\]|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
page.on('dialog', (dl) => dl.accept());
const dbg = () => page.evaluate(() => window.__poseMap.debug());
const wait = (ms) => page.waitForTimeout(ms);
const sound = (x, name) => x.project.sounds.find((s) => s.name === name);
let box;
const mapBox = async () => { await page.locator('svg.pm-square').scrollIntoViewIfNeeded(); return page.locator('svg.pm-square').boundingBox(); };
const toPx = (x, y) => [box.x + x * box.width, box.y + (1 - y) * box.height];
const clickMap = async (x, y) => { box = await mapBox(); await page.mouse.click(...toPx(x, y)); };
const xyFor = (cal, bend, lift) => ({ x: (bend - cal.bend.lo) / (cal.bend.hi - cal.bend.lo), y: (lift - cal.lift.lo) / (cal.lift.hi - cal.lift.lo) });

await page.goto(url + '#/pose-map');
await page.waitForFunction(() => window.__poseMap);
for (const [k, v] of Object.entries(SIG)) await page.evaluate(([n, dta]) => window.__mic.load(n, dta), [k, v]);

/** Add a sound through the guided panel and place it by clicking (x, y). */
async function addSound({ name, sig, loop = true, kind = 'steady', label = null, at = null }) {
  await page.locator('.pm-add-btn').click();
  if (kind === 'syllable') { await page.locator('.pm-add .pm-kind-syllable').click(); await page.locator('.pm-syl-label').selectOption(label); }
  await page.getByLabel('Name of your sound').fill(name);
  await page.evaluate(([s, l]) => window.__mic.use(s, l), [sig, loop]);
  await page.locator('.pm-add .pm-rec').click();
  await page.waitForFunction(() => { const x = window.__poseMap.debug(); return !x.busy && x.flow && (x.flow.step !== 'record' || x.flow.ok === false); }, null, { timeout: 15000 });
  await page.evaluate(() => window.__mic.use(null));
  const d = await dbg();
  if (d.flow.step !== 'listen') return d;
  if (at) {
    await page.locator('.pm-add .pm-to-place').click();
    await page.locator('.pm-add .pm-click-btn').click();
    await clickMap(at[0], at[1]);
  }
  return d;
}
const closeFlow = async () => { const b = page.locator('.pm-add button', { hasText: /^(Done|Close)$/ }); if (await b.count()) await b.first().click(); };
/** The output measured a few times while the marker sits at (x, y) (mouse input). */
async function measureAt(x, y, ms = 900) {
  await clickMap(x, y);
  await wait(ms);
  const outs = [];
  for (let i = 0; i < 4; i++) { outs.push((await dbg()).output); await wait(120); }
  const d = await dbg();
  const avg = (k) => outs.filter((o) => o && Number.isFinite(o[k])).reduce((q, o, _, a) => q + o[k] / a.length, 0);
  return { d, tonal: avg('tonalShare'), rms: avg('rmsDb'), noiseHz: avg('noiseCentreHz') };
}

// ── STEP 1: fricatives ──
let d = await addSound({ name: 'shh', sig: 'shh' });
const shhText = await page.locator('.pm-add').textContent();
const shh = sound(d, 'shh');
check('“shh” is saved as a noise sound with a 24-band shape, a level and the steady part used', shh && shh.analysis.kind === 'noise' && shh.analysis.f0 === null && shh.analysis.noise.bands.length === 24 && Number.isFinite(shh.analysis.noise.levelDb) && shh.analysis.noise.sectionSec,
  shh && `level ${shh.analysis.noise.levelDb.toFixed(1)} dBFS, steady part ${shh.analysis.noise.sectionSec.map((v) => v.toFixed(2)).join('–')} s`);
check('The Listen step draws the estimated shape and reports how closely the synthesized noise follows it', await page.locator('.pm-draft-shape').count() === 1 && /no pitch/.test(shhText) && d.lastShapeCheck && d.lastShapeCheck.errDb < 2, d.lastShapeCheck && `${d.lastShapeCheck.errDb.toFixed(2)} dB`);
await page.screenshot({ path: shots + 'mm-week-01-shh-shape.png' });
await page.locator('.pm-add .pm-to-place').click(); await page.locator('.pm-add .pm-click-btn').click(); await clickMap(0.85, 0.5); await closeFlow();
d = await addSound({ name: 'sss', sig: 'sss', at: [0.85, 0.15] }); await closeFlow();
d = await dbg();
const sssA = sound(d, 'sss').analysis;
const stShh = bandStats(sound(d, 'shh').analysis.noise.bands); const stSss = bandStats(sssA.noise.bands);
check('“sss” gets a different saved shape (centre clearly higher than “shh”)', sssA.kind === 'noise' && stSss.centroidHz > stShh.centroidHz * 1.3, `shh centre ${(stShh.centroidHz / 1000).toFixed(1)} kHz, sss ${(stSss.centroidHz / 1000).toFixed(1)} kHz`);
d = await addSound({ name: 'silent', sig: null });
check('A silent take gets a try-again message and nothing is saved', d.flow.ok === false && /Try again/.test(await page.locator('.pm-add .pm-rec').textContent()) && !sound(d, 'silent'), (await page.locator('.pm-fail').textContent().catch(() => '')).slice(0, 160));
await closeFlow();

// output: shh vs sss
await page.locator('.pm-input-mouse').click();
await page.locator('.pm-sound-btn').click();
const atShh = await measureAt(0.85, 0.5);
const atSss = await measureAt(0.85, 0.15);
check('Synthesized output differs: the noise centre of “sss” is clearly above “shh”', atSss.noiseHz > atShh.noiseHz * 1.3, `shh ≈ ${atShh.noiseHz.toFixed(0)} Hz, sss ≈ ${atSss.noiseHz.toFixed(0)} Hz at the output`);

// ── STEP 2: vowel ↔ fricative ──
await page.locator('.pm-sound-btn').click(); // stop while adding
d = await addSound({ name: 'ah', sig: 'ah', at: [0.15, 0.5] }); await closeFlow();
await page.locator('.pm-sound-btn').click();
const atAh = await measureAt(0.15, 0.5);
const mid = await measureAt(0.5, 0.5);
const atShh2 = await measureAt(0.85, 0.5);
const wAt = (m, n) => (m.d.groups.find((g) => g.name === n) || { weight: 0 }).weight;
check('At the vowel dot: mostly harmonics, f0 from the vowel', atAh.tonal > 0.8 && Math.abs(atAh.d.blend.params.f0 - 200) < 4, `tonal ${(atAh.tonal * 100).toFixed(0)} %, f0 ${atAh.d.blend.params.f0.toFixed(1)} Hz`);
check('At the “shh” dot: the harmonic part is silent', atShh2.d.blend.params.harm < 0.02 && atShh2.tonal < 0.2, `harm ${atShh2.d.blend.params.harm.toFixed(3)}, tonal ${(atShh2.tonal * 100).toFixed(0)} %`);
check('Halfway: both parts sound together, the pitch still comes only from the vowel', mid.tonal > atShh2.tonal + 0.1 && mid.tonal < atAh.tonal - 0.1 && Math.abs(mid.d.blend.params.f0 - 200) < 4, `tonal ${(mid.tonal * 100).toFixed(0)} %, f0 ${mid.d.blend.params.f0.toFixed(1)} Hz`);
const pctShown = mid.d.shownWeights.join(' | ');
const ahPct = Math.round(wAt(mid, 'ah') * 100);
check('Shown percentages match the weights the synth uses, with harmonic and noise levels shown', mid.d.shownWeights.some((t) => t.includes('ah') && t.includes(`${ahPct}`)) && /Pitched/.test(mid.d.shownLevels) && /Noise part/.test(mid.d.shownLevels), `${pctShown} · ah weight ${ahPct} %`);

// mouse vs arms at the same spot
const cal = mid.d.project.cal;
await page.locator('.pm-input-arms').click();
await page.evaluate(() => { window.__feedOn = true; });
const P = { bend: cal.bend.lo + 0.5 * (cal.bend.hi - cal.bend.lo), lift: cal.lift.lo + 0.5 * (cal.lift.hi - cal.lift.lo) };
await page.evaluate((q) => { window.__pose = q; }, P);
await wait(900);
const arms = await dbg();
check('Arms at the same spot give the same blend as the mouse', Math.abs(arms.dot.x - 0.5) < 0.02 && Math.abs(arms.dot.y - 0.5) < 0.02 && Math.abs(arms.blend.params.harm - mid.d.blend.params.harm) < 0.03,
  `arms dot (${arms.dot.x.toFixed(2)}, ${arms.dot.y.toFixed(2)}), voiced ${arms.blend.params.harm.toFixed(2)} vs mouse ${mid.d.blend.params.harm.toFixed(2)}`);
await page.evaluate(() => { window.__feedOn = false; });
await page.locator('.pm-input-mouse').click();

// a drawn "shh" line: one source, usable snippets counted
await page.locator('.pm-sound-btn').click();
await page.locator('.pm-draw-btn').click();
await page.waitForFunction(() => window.__poseMap.debug().micListening, null, { timeout: 5000 });
await page.evaluate(() => window.__mic.use('shh', true));
await wait(300);
box = await mapBox();
await page.mouse.move(...toPx(0.5, 0.85)); await page.mouse.down();
const t0 = Date.now();
for (;;) { const u = Math.min(1, (Date.now() - t0) / 2500); await page.mouse.move(...toPx(0.5 + 0.3 * u, 0.85)); if (u >= 1) break; await wait(15); }
await page.mouse.up();
await page.evaluate(() => window.__mic.use(null));
await page.waitForFunction(() => !window.__poseMap.debug().drawing && /learned \d+ point/.test(window.__poseMap.debug().drawStatus), null, { timeout: 20000 });
d = await dbg();
const take = d.project.takes[d.project.takes.length - 1];
check('The drawn “shh” line keeps its usable snippets as noise points with shape and level', take.points.length >= 5 && take.points.every((p) => p.kind === 'noise' && p.bands && Number.isFinite(p.noiseDb)), `${take.points.length} of ${take.stats.snippets} snippets usable`);
await page.locator('.pm-draw-btn').click();
await page.locator('.pm-sound-btn').click();
const between = await measureAt(0.15, 0.85);
const lineW = between.d.groups.filter((g) => g.type === 'take').reduce((q, g) => q + g.weight, 0);
check('A line counts as one source: equally far from the vowel dot and the line, the line gets no more weight than the dot', wAt(between, 'ah') >= lineW, `ah ${(wAt(between, 'ah') * 100).toFixed(0)} %, line ${(lineW * 100).toFixed(0)} %`);
const onLine = await measureAt(0.65, 0.85);
check('On the line: noise from the line, little harmonic part', onLine.d.blend.params.harm < 0.3, `voiced ${onLine.d.blend.params.harm.toFixed(2)}`);
await page.locator('.pm-sound-btn').click();

// ── STEP 3: pa / ta / ka ──
const syl = {};
for (const [k, at] of [['pa', [0.3, 0.2]], ['ta', [0.5, 0.2]], ['ka', [0.7, 0.2]]]) {
  d = await addSound({ name: `${k} 1`, sig: k, loop: false, kind: 'syllable', label: k });
  syl[k] = sound(d, `${k} 1`);
  if (k === 'pa') {
    check('“pa” is saved as a syllable with burst, breath and vowel parts and their timing', syl.pa && syl.pa.analysis.kind === 'syllable' && syl.pa.analysis.syllable.burst && syl.pa.analysis.syllable.vowel.f0 > 150 && syl.pa.analysis.syllable.timing.votMs > 20,
      syl.pa && `VOT ${syl.pa.analysis.syllable.timing.votMs.toFixed(0)} ms, f0 ${syl.pa.analysis.syllable.vowel.f0.toFixed(0)} Hz`);
    check('The waveform with burst and vowel-onset markers is shown', await page.locator('.pm-syl-wave').count() === 1 && await page.locator('.pm-syl-burst').count() === 1);
    await page.screenshot({ path: shots + 'mm-week-02-pa.png' });
    // move the onset marker by dragging
    await page.locator('.pm-syl-wave').scrollIntoViewIfNeeded();
    const cb = await page.locator('.pm-syl-wave').boundingBox();
    const m = syl.pa.analysis.summary.markers;
    const before = syl.pa.analysis.syllable.timing.onsetSec;
    const xs = await page.evaluate(() => window.__poseMap.debug().sylWave || null);
    if (xs) {
      const px = (sec) => cb.x + ((sec - xs.from) / (xs.to - xs.from)) * cb.width;
      await page.mouse.move(px(m.onsetSec), cb.y + cb.height / 2); await page.mouse.down();
      await page.mouse.move(px(m.onsetSec + 0.03), cb.y + cb.height / 2, { steps: 5 }); await page.mouse.up();
      await wait(200);
      const after = sound(await dbg(), 'pa 1').analysis;
      check('Dragging the vowel-onset marker re-measures the syllable with the new timing', Math.abs(after.syllable.timing.onsetSec - (before + 0.03)) < 0.01 && after.summary.manual, `${before.toFixed(3)} → ${after.syllable.timing.onsetSec.toFixed(3)} s`);
      await page.locator('.pm-syl-reset').click(); await wait(150);
    } else check('Dragging the vowel-onset marker re-measures the syllable', false, 'no sylWave debug');
    await page.locator('.pm-add .pm-synth').click(); await wait(200);
    d = await dbg();
    const last = d.oneShots[d.oneShots.length - 1];
    check('▶ Synthesized plays burst, breath and vowel once, with the measured timing', last && last.how === 'button' && last.marks && Math.abs((last.marks.onsetSec - last.marks.burstSec) * 1000 - syl.pa.analysis.syllable.timing.votMs) < 3, last && JSON.stringify(last.marks));
  }
  await page.locator('.pm-add .pm-to-place').click(); await page.locator('.pm-add .pm-click-btn').click(); await clickMap(...at); await closeFlow();
}
d = await dbg();
const cent = (k) => { const b = sound(d, `${k} 1`).analysis.syllable.burst; return b ? bandStats(b.bands).centroidHz : null; };
const bursts = ['pa', 'ta', 'ka'].map((k) => sound(d, `${k} 1`).analysis.syllable.burst);
check('pa, ta and ka have different burst shapes', bursts.every(Boolean) && new Set(bursts.map((b) => JSON.stringify(b.bands.map((v) => Math.round(v * 10))))).size === 3, ['pa', 'ta', 'ka'].map((k) => `${k} ${cent(k) ? (cent(k) / 1000).toFixed(1) + ' kHz' : ''}`).join(', '));
check('Syllables are drawn as one-shot diamonds with rings and listed with ▶ Play again', await page.locator('.pm-syl-anchor').count() === 3 && await page.locator('.pm-syl-again').count() === 3);

// one-shot trigger: enter once, hold quiet, leave and return fires again
await page.locator('.pm-sound-btn').click();
const shotsBy = async (id) => (await dbg()).oneShots.filter((o) => o.soundId === id && o.how === 'trigger').length;
await clickMap(0.3, 0.45); await wait(300);
const n0 = await shotsBy(syl.pa.id);
await clickMap(0.3, 0.2); await wait(400);
const n1 = await shotsBy(syl.pa.id);
await wait(800);
const n2 = await shotsBy(syl.pa.id);
await clickMap(0.3, 0.45); await wait(300); await clickMap(0.3, 0.21); await wait(400);
const n3 = await shotsBy(syl.pa.id);
d = await dbg();
check('Entering the “pa” ring plays it once; holding stays quiet; leaving and coming back plays it again', n1 === n0 + 1 && n2 === n1 && n3 === n2 + 1, `${n0} → ${n1} → ${n2} (held) → ${n3}`);
check('The continuous blend keeps running underneath the one-shot', d.soundOn && d.blend.params && !d.blend.weights.some((w) => w.id === syl.pa.id), `${d.blend.weights.length} continuous sources`);
await page.locator('.pm-syl-again').first().click(); await wait(150);
d = await dbg();
check('▶ Play again replays the syllable on purpose', d.oneShots[d.oneShots.length - 1].how === 'again');
await page.locator('.pm-sound-btn').click();

// ── reload: same saved filter and syllable ──
const beforeReload = await dbg();
await page.reload();
await page.waitForFunction(() => window.__poseMap);
await wait(500);
d = await dbg();
const same = (n) => JSON.stringify(sound(beforeReload, n).analysis) === JSON.stringify(sound(d, n).analysis);
check('After a reload the same saved shh filter, level and pa syllable come back', same('shh') && same('sss') && same('pa 1') && d.project.takes.length === beforeReload.project.takes.length);
await page.screenshot({ path: shots + 'mm-week-03-map.png', fullPage: false });

check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
