// Automated browser checks for Fricative Lab. Usage: start the app
// (npx vite --port 5182), then:
//   node scripts/verify-fricative.mjs http://localhost:5182/
// Needs the `playwright` package.
//
// SIMULATED INPUT: the "microphone" is generated noise through Web Audio
// biquad filters (a "shh"-like band around 3 kHz, an "sss"-like band above
// 5 kHz, a buzz plus hiss, or silence). The audio output is checked by
// reading back the exact AudioBuffers handed to the speakers, not by
// listening. None of this shows that the result sounds like your "shh".
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import * as F from '../src/pages/fricative-lab/fricative-model.js';

const require = createRequire(import.meta.url);
let playwright;
for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
  try { playwright = require(p); break; } catch { /* try next */ }
}
if (!playwright) { console.error('Playwright not found. Install it with: npm i -D playwright'); process.exit(2); }

const url = (process.argv[2] || 'http://localhost:5173/').replace(/#.*$/, '');
const shots = new URL('../verification/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const shapeOf = (db) => ({ freqs: Array.from(F.ENV_FREQS), db });
const dist = (a, b) => F.shapeDistanceDb(shapeOf(a), shapeOf(b));

const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const errors = [];
async function newPage(context) {
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|\[vite\]/.test(m.text())) errors.push(m.text()); });
  return page;
}
const fakeMic = () => {
  let v = null;
  const make = () => {
    const ctx = new AudioContext();
    const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const ch = nb.getChannelData(0); let seed = 11; for (let i = 0; i < ch.length; i++) { seed = (seed * 16807) % 2147483647; ch[i] = seed / 1073741823.5 - 1; }
    const src = ctx.createBufferSource(); src.buffer = nb; src.loop = true; src.start();
    const mix = ctx.createGain();
    const chain = (specs, gain) => { let node = src; for (const [type, f, q] of specs) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; node.connect(b); node = b; } const g = ctx.createGain(); g.gain.value = 0; node.connect(g).connect(mix); g.level = gain; return g; };
    const gains = {
      shh: chain([['bandpass', 3000, 1.3], ['bandpass', 3200, 0.9], ['lowpass', 7000, 0.7]], 1.2),
      sss: chain([['highpass', 4800, 0.8], ['highpass', 4800, 0.8], ['bandpass', 7500, 1], ['lowpass', 12000, 0.7]], 0.4),
    };
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 140; const og = ctx.createGain(); og.gain.value = 0; osc.connect(og).connect(mix); osc.start();
    gains.buzz = og; og.level = 0.15;
    v = { ctx, mix, gains };
    return v;
  };
  window.__fakeMic = {
    set(kind) { // 'shh' | 'sss' | 'zzz' (buzz + sss) | 'silence'
      const m = v || make(); const t = m.ctx.currentTime;
      for (const g of Object.values(m.gains)) g.gain.setValueAtTime(0, t);
      if (kind === 'shh' || kind === 'sss') m.gains[kind].gain.setValueAtTime(m.gains[kind].level, t);
      if (kind === 'zzz') { m.gains.sss.gain.setValueAtTime(m.gains.sss.level, t); m.gains.buzz.gain.setValueAtTime(m.gains.buzz.level, t); }
    },
  };
  navigator.mediaDevices.getUserMedia = async () => { const m = v || make(); const d = m.ctx.createMediaStreamDestination(); m.mix.connect(d); return d.stream; };
};

const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, acceptDownloads: true });
await context.addInitScript(fakeMic);
let page = await newPage(context);
await page.goto(url + '#/fricative-lab');
await page.waitForSelector('.fl-page');
const dbg = () => page.evaluate(() => window.__fricativeLab.debug());
check('Fricative Lab opens from the navigation bar', (await page.locator('.app-nav a[data-route="/fricative-lab"]').count()) === 1);

async function recordAs(label, kind) {
  await page.evaluate((k) => window.__fakeMic.set(k), kind);
  await page.selectOption('select.fl-label', label);
  await page.click('button.fl-record');
  await page.waitForFunction(() => !document.querySelector('button.fl-record').disabled, null, { timeout: 15000 });
  await page.waitForTimeout(200);
  return (await dbg()).result;
}

// 1. Silence → retry message
let r = await recordAs('shh', 'silence');
const msg = await page.locator('.fl-result').innerText();
check('Silence is rejected with a clear retry message', r && !r.ok && r.code === 'silent' && /record again/i.test(msg), msg.replace(/\s+/g, ' ').slice(0, 140));
check('Nothing is saved for a failed recording', (await dbg()).sounds.length === 0);

// 2. shh and sss
r = await recordAs('shh', 'shh');
check('A sustained shh is accepted as unvoiced noise', r && r.ok && r.kind === 'unvoiced', r && r.title);
r = await recordAs('sss', 'sss');
check('A sustained sss is accepted as unvoiced noise', r && r.ok && r.kind === 'unvoiced', r && r.title);
let d = await dbg();
const [shh, sss] = d.sounds;
check('Two sounds saved, each with a 48-point filter', d.sounds.length === 2 && shh.filterDb.length === 48 && sss.filterDb.length === 48);
check('Their measured shapes differ: shh peaks lower than sss', shh.stats.peakHz < 4500 && sss.stats.peakHz > 5500, `shh ${shh.stats.peakHz} Hz, sss ${sss.stats.peakHz} Hz; shapes ${dist(shh.filterDb, sss.filterDb)} dB apart`);
await page.screenshot({ path: shots + 'fricative-01-sss-selected.png', fullPage: true });

// 3. Original → Synthesized, for each
async function playFor(id, what) {
  await page.click(`.fl-item[data-id="${id}"]`);
  await page.click(`button[data-play="${what}"]`);
  await page.waitForTimeout(150);
  return (await dbg()).lastPlayed;
}
const cmp = {};
for (const s of [shh, sss]) {
  const lp = await playFor(s.id, 'compare');
  const o = lp.parts.find((p) => p.part === 'original');
  const y = lp.parts.find((p) => p.part === 'synthesized');
  cmp[s.name] = { o, y };
  check(`${s.name}: Original → Synthesized plays the original, then the synthesized sound`, o && y && y.startsAt > o.startsAt + o.length / o.sampleRate, `gap ${(y.startsAt - o.startsAt - o.length / o.sampleRate).toFixed(2)} s`);
  check(`${s.name}: synthesized spectrum follows the saved shape`, dist(s.filterDb, y.shape) < 2.5, `${dist(s.filterDb, y.shape)} dB`);
  check(`${s.name}: synthesized spectrum follows the original recording`, dist(o.shape, y.shape) < 3, `${dist(o.shape, y.shape)} dB`);
  check(`${s.name}: synthesized level matches the recording's level`, Math.abs(y.rmsDb - o.rmsDb) < 1.5, `${y.rmsDb.toFixed(1)} vs ${o.rmsDb.toFixed(1)} dBFS`);
}
const synthDist = dist(cmp['shh 1'].y.shape, cmp['sss 1'].y.shape);
check('shh and sss synthesized spectra are measurably different', synthDist > 10 && cmp['sss 1'].y.stats.centroidHz - cmp['shh 1'].y.stats.centroidHz > 2500, `${synthDist} dB apart; centres ${cmp['shh 1'].y.stats.centroidHz} / ${cmp['sss 1'].y.stats.centroidHz} Hz`);

// 4. Sustained preview and recorded timing
let lp = await playFor(shh.id, 'synth');
check('Sustained preview is 2 s', Math.abs(lp.parts[0].length / lp.parts[0].sampleRate - 2) < 0.01);
lp = await playFor(shh.id, 'synth-timed');
check('“With recorded timing” is as long as the recording', Math.abs(lp.parts[0].length / lp.parts[0].sampleRate - 3) < 0.05, `${(lp.parts[0].length / lp.parts[0].sampleRate).toFixed(2)} s`);
const before = (await playFor(shh.id, 'synth')).parts[0].shape;

// 5. 8-point filter for comparison
await page.click(`.fl-item[data-id="${shh.id}"]`);
await page.check('input[name="fl-fk"][value="eight"]');
lp = await playFor(shh.id, 'synth');
check('Switching to the 8-point filter changes what plays, and it follows shh less closely', dist(shh.filterDb, lp.parts[0].shape) > dist(shh.filterDb, before) + 2, `8-point ${dist(shh.filterDb, lp.parts[0].shape)} dB vs shape ${dist(shh.filterDb, before)} dB`);
await page.screenshot({ path: shots + 'fricative-02-shh-eight-point.png', fullPage: true });
await page.check('input[name="fl-fk"][value="shape"]');

// 6. Reopen: reload the page
const download = page.waitForEvent('download');
await page.click(`.fl-item[data-id="${shh.id}"]`);
await page.getByRole('button', { name: '⬇ Save sound file (.json)' }).click();
const file = await (await download).path();
await page.reload();
await page.waitForSelector('.fl-page');
await page.waitForFunction(() => window.__fricativeLab && window.__fricativeLab.debug().audioLoaded);
d = await dbg();
check('After reopening, both sounds are still there with the same filters', d.sounds.length === 2 && dist(d.sounds[0].filterDb, shh.filterDb) === 0 && dist(d.sounds[1].filterDb, sss.filterDb) === 0);
check('After reopening, the recordings are loaded too (▶ Original works)', d.sounds.every((s) => s.hasAudio));
lp = await playFor(shh.id, 'synth');
check('After reopening, Synthesized plays exactly the same spectrum from the saved filter', JSON.stringify(lp.parts[0].shape) === JSON.stringify(before));
await page.evaluate(() => window.__fricativeLab.dropStoredAudio());
await page.click(`.fl-item[data-id="${sss.id}"]`);
lp = await playFor(shh.id, 'synth');
check('Without the recording, Synthesized still plays from the saved filter', JSON.stringify(lp.parts[0].shape) === JSON.stringify(before) && (await page.locator('button[data-play="original"]').isDisabled()));
lp = await playFor(sss.id, 'synth');
check('Reusing sss after shh plays sss’s own shape', dist(sss.filterDb, lp.parts[0].shape) < 2.5);

// 7. Reuse in a fresh browser: import the saved file
const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const p2 = await newPage(ctx2);
await p2.goto(url + '#/fricative-lab');
await p2.waitForSelector('.fl-page');
await p2.setInputFiles('.fl-io input[type=file]', file);
await p2.waitForTimeout(300);
const d2 = await p2.evaluate(() => window.__fricativeLab.debug());
await p2.click(`button[data-play="synth"]`);
await p2.waitForTimeout(150);
const lp2 = (await p2.evaluate(() => window.__fricativeLab.debug())).lastPlayed;
check('A saved sound file imported in a fresh browser plays the same spectrum', d2.sounds.length === 1 && JSON.stringify(lp2.parts[0].shape) === JSON.stringify(before));
check('The file holds the filter, level and timing, not the audio', (() => { const j = JSON.parse(readFileSync(file, 'utf8')); return j.analysis.filter.db.length === 48 && j.analysis.timing.contour.db.length > 200 && !('samples' in j); })());
await ctx2.close();

// 8. A buzz under the hiss
r = await recordAs('other', 'zzz');
const zmsg = await page.locator('.fl-result').innerText();
check('A buzz plus hiss is kept as noise only, and the page says the voicing is not rebuilt', r && r.ok && r.kind === 'voiced-noise-only' && /NOT rebuilt/.test(zmsg), r && r.title);
await page.screenshot({ path: shots + 'fricative-03-voiced.png', fullPage: true });

check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
