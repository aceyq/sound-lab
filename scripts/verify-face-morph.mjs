// Browser checks for Face Morph (#/face-map, step 4).
// Usage: npx vite --port 5182, then: node scripts/verify-face-morph.mjs http://localhost:5182/
//
// SIMULATED INPUT: faces are generated landmark sets (test/face-signals.js) fed
// through the page's own face handler (window.__faceMap.feed), the same function
// the camera tracker calls. The microphone plays a generated vowel or "shh".
// The real MediaPipe face model is also loaded on Chromium's fake camera (a test
// pattern with no face) to check that it loads and reports a lost face.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fakeRecording } from '../test/fricative-signals.js';
import { fakeFace } from '../test/face-signals.js';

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

const SR = 48000;
const pack = (x) => Array.from(x, (v) => Math.round(v * 1e4) / 1e4);
const vowel = () => { const n = 3 * SR; const o = new Float32Array(n); const A = [0.5, 0.8, 1, 0.9, 0.5, 0.3]; for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < A.length; k++) v += A[k] * Math.sin(2 * Math.PI * 220 * (k + 1) * i / SR); o[i] = 0.05 * v; } return o; };
const SIG = { ah: pack(vowel()), shh: pack(fakeRecording('shh', { holdSec: 3.5, padSec: 0 }).samples) };

const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1300 }, permissions: ['camera', 'microphone'] });
await context.addInitScript({ content: `window.__fakeFace = ${fakeFace.toString()};` });
await context.addInitScript(() => {
  if (!sessionStorage.getItem('seeded')) { localStorage.removeItem('faceMap.project.v1'); localStorage.removeItem('poseMap.project.v1'); sessionStorage.setItem('seeded', '1'); }
  let ctx = null; let mix = null; let cur = null; let want = null; const bufs = {};
  const ensure = () => { if (!ctx) { ctx = new AudioContext({ sampleRate: 48000 }); mix = ctx.createGain(); } };
  const start = () => { if (cur) { try { cur.stop(); } catch { /* */ } cur = null; } if (!want || !bufs[want]) return; cur = ctx.createBufferSource(); cur.buffer = bufs[want]; cur.loop = true; cur.connect(mix); cur.start(); };
  window.__mic = { load(n, d) { ensure(); const b = ctx.createBuffer(1, d.length, 48000); b.copyToChannel(Float32Array.from(d), 0); bufs[n] = b; }, use(n) { want = n; if (ctx) start(); } };
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => { if (c && c.video) return real(c); ensure(); const dest = ctx.createMediaStreamDestination(); mix.connect(dest); start(); return dest.stream; };
  window.__faceNow = { open: 0.1, width: 0.55, brow: 0.25 };
  window.__feedOn = false;
  window.__noFace = false; // camera frames keep coming, but without a face
  setInterval(() => { if (window.__feedOn && window.__faceMap) window.__faceMap.feed({ landmarks: window.__noFace ? null : window.__fakeFace(window.__faceNow), width: 640, height: 480, t: performance.now() }); }, 33);
});

const errors = [];
const page = await context.newPage();
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|\[vite\]|Failed to load resource|TensorFlow Lite XNNPACK/i.test(m.text())) errors.push(m.text()); });
const dbg = () => page.evaluate(() => window.__faceMap.debug());
const wait = (ms) => page.waitForTimeout(ms);
const noFace = (v) => page.evaluate((x) => { window.__noFace = x; }, v);
const face = (f) => page.evaluate((q) => { window.__faceNow = { open: 0.1, width: 0.55, brow: 0.25, ...q }; }, f);
const feed = (on) => page.evaluate((v) => { window.__feedOn = v; }, on);
const space = async () => { await page.locator('h1').click(); await page.keyboard.press('Space'); };

await page.goto(url + '#/face-map');
await page.waitForFunction(() => window.__faceMap);
for (const [k, v] of Object.entries(SIG)) await page.evaluate(([n, d]) => window.__mic.load(n, d), [k, v]);
let d = await dbg();
check('Face Morph opens from the nav, in Teach mode, with an empty list', (await page.locator('.app-nav a[data-route="/face-map"]').count()) === 1 && (await page.locator('h1').textContent()) === 'Face Morph' && d.mode === 'teach' && d.project.sounds.length === 0);
const axes = await page.locator('svg.fm-square .pm-axes').textContent();
check('Map axes are labelled: MOUTH WIDTH (x) and MOUTH OPENING (y) with their ends', /MOUTH WIDTH/.test(axes) && /MOUTH OPENING/.test(axes) && /narrow/.test(axes) && /wide/.test(axes) && /closed/.test(axes) && /open/.test(axes), axes.replace(/\s+/g, ' ').slice(0, 140));
check('Without a face it says so, and the marker is shown as lost', !d.faceOk && /Camera off/.test(d.lostText) && await page.locator('.fm-map-lost').isVisible());

// live marker
await feed(true);
await face({ open: 0.02, width: 0.4 }); await wait(300);
const a = await dbg();
await face({ open: 0.5, width: 0.4 }); await wait(300);
const b = await dbg();
await face({ open: 0.5, width: 0.7 }); await wait(300);
const c = await dbg();
check('Opening the mouth moves the marker up only; widening moves it right only', b.dot.y > a.dot.y + 0.9 && Math.abs(b.dot.x - a.dot.x) < 0.01 && c.dot.x > b.dot.x + 0.9 && Math.abs(c.dot.y - b.dot.y) < 0.01, `(${a.dot.x.toFixed(2)},${a.dot.y.toFixed(2)}) → (${b.dot.x.toFixed(2)},${b.dot.y.toFixed(2)}) → (${c.dot.x.toFixed(2)},${c.dot.y.toFixed(2)})`);
await page.evaluate(() => { window.__faceNow = { ...window.__faceNow, scale: 1.5 }; }); await wait(300);
const near = await dbg();
check('Leaning closer (face 1.5× bigger) does not move the marker', Math.abs(near.dot.x - c.dot.x) < 0.01 && Math.abs(near.dot.y - c.dot.y) < 0.01);
// moving together → coupling message
{ const t0 = Date.now(); for (let i = 0; Date.now() - t0 < 10500; i++) { const u = (Math.sin(i / 5) + 1) / 2; await face({ open: 0.05 + 0.4 * u, width: 0.68 - 0.25 * u }); await wait(35); } }
d = await dbg();
check('When opening and width move together, the page measures it and suggests the other pair', /correlation -0\.9|correlation -1\.0/.test(d.couple) && /eyebrow raise/.test(d.couple), d.couple.slice(0, 140));

// Teach 1: "ah" with an open face, Space to start/stop
await face({ open: 0.42, width: 0.5 }); await wait(200);
await page.locator('.fm-name').fill('ah');
await page.evaluate(() => window.__mic.use('ah'));
await space();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'recording', null, { timeout: 5000 });
await wait(400);
d = await dbg();
check('Space starts recording and the state says Recording', d.teach === 'recording' && /Recording/.test(await page.locator('.fm-state').textContent()));
await page.screenshot({ path: shots + 'face-01-recording.png' });
await wait(1600);
await space();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'ready' || window.__faceMap.debug().teach === 'idle', null, { timeout: 8000 });
await page.evaluate(() => window.__mic.use(null));
await wait(150);
d = await dbg();
check('Space stops it; analysis gives a pitched sound and the expression (median of still frames); state says Ready to save', d.teach === 'ready' && d.pending.analysisKind === 'pitched' && Math.abs(d.pending.expr.open - 0.42) < 0.005 && Math.abs(d.pending.expr.width - 0.5) < 0.005 && d.pending.info.used >= 5 && /Ready to save/.test(await page.locator('.fm-state').textContent()),
  d.pending && `${d.pending.info.used}/${d.pending.info.total} still frames; open ${d.pending.expr && d.pending.expr.open.toFixed(3)}`);
await page.locator('.fm-synth').click(); await wait(150);
check('Preview shows the Playing state', /Playing/.test(await page.locator('.fm-state').textContent()));
await page.screenshot({ path: shots + 'face-02-ready.png' });
await page.locator('.fm-save').click();
d = await dbg();
check('Save keeps the sound with its expression', d.project.sounds.length === 1 && d.project.sounds[0].name === 'ah' && d.project.sounds[0].analysis.kind === 'pitched');

// Teach 2: "shh" with a narrow, closed face, using the button; lose the face mid-take
await face({ open: 0.04, width: 0.42 }); await wait(200);
await page.locator('.fm-name').fill('shh');
await page.evaluate(() => window.__mic.use('shh'));
await page.locator('.fm-rec').click();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'recording', null, { timeout: 5000 });
await noFace(true); // face lost for the whole take (camera frames without a face)
await wait(2000);
d = await dbg();
check('Face lost while recording: the state stays Recording and a face-lost message shows', d.teach === 'recording' && !d.faceOk && /Face lost/.test(d.lostText), d.lostText);
await page.locator('.fm-rec').click();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'ready', null, { timeout: 8000 });
await page.evaluate(() => window.__mic.use(null));
d = await dbg();
check('…then the sound is kept, the expression is not guessed, and it offers to measure the expression again', d.pending.analysisKind === 'noise' && d.pending.expr === null && await page.locator('.fm-recapture').count() === 1, d.pending.info.reason);
await noFace(false); await wait(200);
await page.locator('.fm-recapture').click();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'ready' && window.__faceMap.debug().pending.expr, null, { timeout: 5000 });
await page.locator('.fm-save').click();
d = await dbg();
check('After measuring the silent expression, “shh” is saved as a fricative', d.project.sounds.length === 2 && d.project.sounds[1].analysis.kind === 'noise' && Math.abs(d.project.sounds[1].expr.open - 0.04) < 0.005);

// assign an existing recording to a silent expression
await face({ open: 0.1, width: 0.68 }); await wait(200);
await page.locator('.fm-assign-box summary').click();
d = await dbg();
await page.locator('.fm-existing').selectOption(d.existing.find((o) => /^ah/.test(o.text)).id);
await page.locator('.fm-name').fill('ah wide');
await page.locator('.fm-assign').click();
await page.waitForFunction(() => window.__faceMap.debug().teach === 'ready', null, { timeout: 5000 });
await page.locator('.fm-save').click();
d = await dbg();
check('A silent expression can be given an existing recording', d.project.sounds.length === 3 && d.project.sounds[2].teach === 'assigned' && d.project.sounds[2].audioId === d.project.sounds[0].audioId);
await page.locator('.fm-del').nth(2).click();

// Play
await page.locator('.fm-mode-play').click();
await page.locator('.fm-sound-btn').click();
const at = async (f) => { await face(f); await wait(700); const outs = []; for (let i = 0; i < 4; i++) { outs.push((await dbg()).output); await wait(100); } const x = await dbg(); x.tonal = outs.filter(Boolean).reduce((q, o, _, arr) => q + o.tonalShare / arr.length, 0); return x; };
const pA = await at({ open: 0.42, width: 0.5 });
const pM = await at({ open: 0.23, width: 0.46 });
const pS = await at({ open: 0.04, width: 0.42 });
const w = (x, n) => (x.blend.weights.find((q) => q.name === n) || { weight: 0 }).weight;
check('At the “ah” face: the vowel (100 %), pitched', w(pA, 'ah') > 0.99 && pA.tonal > 0.8 && Math.abs(pA.blend.params.f0 - 220) < 4, `ah ${(w(pA, 'ah') * 100).toFixed(0)} %, tonal ${(pA.tonal * 100).toFixed(0)} %`);
check('At the “shh” face: noise only, the harmonic part is silent', w(pS, 'shh') > 0.99 && pS.blend.params.harm < 0.01 && pS.tonal < 0.2, `harm ${pS.blend.params.harm.toFixed(3)}, tonal ${(pS.tonal * 100).toFixed(0)} %`);
check('Halfway: both, with the vowel’s pitch; shown percentages match the synth weights', pM.tonal > pS.tonal + 0.1 && pM.tonal < pA.tonal - 0.1 && pM.shownWeights.some((t) => t.includes('ah') && t.includes(`${Math.round(w(pM, 'ah') * 100)} %`)) && /Harmonic part/.test(pM.shownLevels),
  `${pM.shownWeights.join(' | ')} · ${pM.shownLevels.slice(0, 80)}`);
await page.screenshot({ path: shots + 'face-03-play.png' });
await noFace(true); await wait(1200);
d = await dbg();
check('Face lost while playing: the marker stays, the sound fades, and the state says so', !d.faceOk && Math.abs(d.dot.x - pS.dot.x) < 0.01 && d.gate < 0.1 && /face is lost/.test(d.state[1]), `gate ${d.gate && d.gate.toFixed(3)}`);
await noFace(false);
await page.locator('.fm-sound-btn').click();

// walkthrough
await page.locator('.fm-tour-btn').click();
d = await dbg();
await page.locator('.tour-pop button', { hasText: 'Next' }).click();
await page.locator('.tour-pop button', { hasText: 'Next' }).click();
await page.locator('.tour-pop button', { hasText: 'Back' }).click();
const tourText = await page.locator('.tour-pop').textContent();
d = await dbg();
check('The walkthrough has Next / Back steps for teaching two expressions', d.tourOpen && d.tourStep === 1 && /What moves the marker/.test(tourText), tourText.slice(0, 80));
await page.locator('.tour-pop button', { hasText: 'Close' }).click();

// reload
const before = (await dbg()).project;
await page.reload(); await page.waitForFunction(() => window.__faceMap); await wait(300);
d = await dbg();
check('After a reload the taught expressions and sounds come back', JSON.stringify(d.project.sounds) === JSON.stringify(before.sounds));

// real model on the fake camera
await page.locator('.fm-cam-btn').click();
try { await page.waitForFunction(() => /running|could not|denied|error/i.test(document.querySelector('.fm-cam-msg').textContent), null, { timeout: 60000 }); } catch { /* reported below */ }
await wait(1500);
const camText = await page.locator('.fm-cam-msg').textContent();
d = await dbg();
check('The real MediaPipe face model loads from this site; the fake camera (no face) is reported as a lost face', /Face tracking running/.test(camText) && !d.faceOk && /Face lost|No camera frames/.test(d.lostText), `${camText} · ${d.lostText.slice(0, 40)}`);
await page.locator('.fm-cam-btn').click();

check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
