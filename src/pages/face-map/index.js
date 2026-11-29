// Face Morph (#/face-map): the same sounds and synthesizer as Motion Morph,
// controlled by the face instead of the arms.
//
//   Teach  make an expression, press Space (or the button), make a sound,
//          press Space again. The sound is analyzed exactly as in Motion Morph
//          (pitch + harmonics, or a fricative's noise filter) and saved with
//          the expression: the median of the still face frames during the
//          take. Or hold a silent expression and give it a sound you already
//          recorded (in Motion Morph or here).
//   Play   silent expressions move the marker; the sound is the same
//          distance-weighted blend Motion Morph uses (blendSounds), with the
//          shares shown in percent.
//
// Map: x = mouth width, y = mouth opening, both divided by the distance
// between the outer eye corners (face-model.js), so moving nearer the camera
// does not move the marker. Fallback pair: eyebrow raise × mouth opening.
//
// Shared with Motion Morph: the microphone and recorder, the recordings
// database (pose-store.js), analyzeMySound, soundParams / blendSounds, the
// PoseAudio synthesizer and the tour. Face Morph keeps its own list of
// expressions (localStorage faceMap.project.v1).
import '../pose-map/pose-map.css';
import './face-map.css';
import { h, fmtHz } from '../../lib/dom.js';
import { Tour } from '../../lib/tour.js';
import { MicInput } from '../frequency/mic.js';
import { VowelRecorder } from '../frequency/recorder.js';
import { newId } from '../frequency/vowel-model.js';
import { idwWeights, noteName } from '../vowel-morph/morph-model.js';
import { PoseAudio } from '../pose-map/pose-audio.js';
import { soundParams, blendSounds, partGains, strongestBand } from '../pose-map/pose-sound.js';
import { analyzeMySound } from '../pose-map/sound-analysis.js';
import { noiseLevelGain } from '../pose-map/noise-shape.js';
import { PROJECT_KEY as POSE_KEY } from '../pose-map/pose-model.js';
import * as store from '../pose-map/pose-store.js';
import { FaceTracker } from './face-tracker.js';
import {
  FEATURES, AXIS_PAIRS, DEFAULT_RANGE, FACE_KEY, LMK,
  faceFeatures, featuresToPoint, stableExpression, coupling, fitRange, loadFaceProject,
} from './face-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLORS = ['#ffb74d', '#4dd0c8', '#c792ea', '#f07178', '#c3e88d', '#82aaff', '#ffcb6b', '#89ddff'];
const MAX_TEACH_SEC = 4;
const ASSIGN_SEC = 1.5;
const FIT_SEC = 8;
const LOST_MS = 300; // no face for this long → face lost
const COUPLE_SEC = 10;
const pct = (w) => `${Math.round(w * 100)} %`;
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const c of children) if (c != null) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function mount(root) {
  let project;
  try { project = loadFaceProject(JSON.parse(localStorage.getItem(FACE_KEY) || 'null')); } catch { project = loadFaceProject(null); }
  const save = () => { try { localStorage.setItem(FACE_KEY, JSON.stringify(project)); } catch { /* private mode */ } };
  const recs = new Map();
  store.loadRecordings().then((r) => { for (const x of r.list) recs.set(x.id, x); renderAll(); });

  const st = {
    mode: 'teach', // 'teach' | 'play'
    teach: 'idle', // 'idle' | 'recording' | 'analyzing' | 'capturing' | 'ready'
    msg: '', pending: null, capture: null, recSec: 0,
    face: null, faceOk: false, lastFaceMs: -1e9, lastResultMs: -1e9, lostText: 'Camera off.',
    dot: { x: 0.5, y: 0.5 }, hist: [], fit: null, fitMsg: '', soundOn: false, previewUntil: 0, gateWanted: null,
    sim: false, simVals: { open: 0.1, width: 0.55, brow: 0.25 }, feeding: false, camera: 'off', cameraMsg: 'Camera off.', tick: 0,
  };
  const audio = new PoseAudio({ onChange: () => renderSoundState() });
  const mic = new MicInput({ onChange: () => {} });
  const recorder = new VowelRecorder();
  const tracker = new FaceTracker({ onResult: (r) => onFace(r), onStatus: (s, m) => { st.camera = s; st.cameraMsg = m; renderCamera(); } });
  const pair = () => AXIS_PAIRS[project.pair];
  const colorOf = (s) => COLORS[Math.max(0, project.sounds.indexOf(s)) % COLORS.length];
  const noiseScale = (an) => (an && an.kind === 'noise' && an.noise ? noiseLevelGain(an.noise.levelDb) : 1);

  // ───────────── elements ─────────────
  const video = h('video', { class: 'fm-video', playsinline: true, muted: true });
  const overlay = h('canvas', { class: 'fm-overlay', width: 480, height: 360, 'aria-label': 'Camera preview with the measured mouth and eyebrow points' });
  const camBtn = h('button', { class: 'btn primary fm-cam-btn', onclick: () => toggleCamera() }, '📷 Enable camera');
  const camMsg = h('p', { class: 'fm-cam-msg', 'aria-live': 'polite' });
  const lostOut = h('div', { class: 'fm-lost', role: 'status', 'aria-live': 'polite' });
  const simChk = h('input', { type: 'checkbox', onchange: () => { st.sim = simChk.checked; simBox.hidden = !st.sim; } });
  const simSliders = {};
  const simBox = h('div', { class: 'fm-sim', hidden: true }, ['open', 'width', 'brow'].map((k) => {
    const r = DEFAULT_RANGE[k];
    const inp = h('input', { type: 'range', min: String(r[0] - 0.05), max: String(r[1] + 0.05), step: '0.005', value: String(st.simVals[k]), 'aria-label': FEATURES[k].label, oninput: () => { st.simVals[k] = Number(inp.value); } });
    simSliders[k] = inp;
    return h('label', { class: 'row gap' }, FEATURES[k].label, inp);
  }));
  const featOut = h('div', { class: 'fm-features' });
  const coupleOut = h('div', { class: 'fm-couple', 'aria-live': 'polite' });
  const pairSel = h('select', { class: 'fm-pair', 'aria-label': 'Which face measurements move the marker', onchange: () => { project.pair = pairSel.value; save(); renderAll(); } },
    Object.values(AXIS_PAIRS).map((p) => h('option', { value: p.id, selected: project.pair === p.id || null }, p.text)));
  const fitBtn = h('button', { class: 'btn fm-fit', onclick: () => fitToFace() }, `🎯 Fit the range to my face (${FIT_SEC} s)`);
  const resetFitBtn = h('button', { class: 'btn small fm-fit-reset', onclick: () => { project.range = JSON.parse(JSON.stringify(DEFAULT_RANGE)); project.rangeSource = 'default'; st.fitMsg = 'Back to the default range.'; save(); renderAll(); } }, 'Default range');
  const fitOut = h('div', { class: 'fm-fit-msg', 'aria-live': 'polite' });

  const square = svg('svg', { viewBox: '0 0 1000 1000', class: 'pm-square fm-square', role: 'img', 'aria-label': 'Face map. The white marker is your current expression; coloured dots are taught expressions.' });
  const gGrid = svg('g', { class: 'pm-grid' });
  for (let i = 1; i < 4; i++) gGrid.append(svg('line', { x1: i * 250, y1: 0, x2: i * 250, y2: 1000 }), svg('line', { x1: 0, y1: i * 250, x2: 1000, y2: i * 250 }));
  const gAxes = svg('g', { class: 'pm-axes' });
  const gLines = svg('g');
  const gAnchors = svg('g', { class: 'pm-anchors' });
  const gPending = svg('g');
  const dotEl = svg('g', { class: 'pm-dot' }, svg('circle', { r: 26 }), svg('circle', { class: 'pm-dot-core', r: 9 }));
  square.append(gGrid, gAxes, gLines, gAnchors, gPending, dotEl);
  const mapLost = h('div', { class: 'fm-map-lost', hidden: true });

  const teachBtn = h('button', { class: 'btn seg fm-mode-teach', onclick: () => setMode('teach') }, '🎓 Teach');
  const playBtn = h('button', { class: 'btn seg fm-mode-play', onclick: () => setMode('play') }, '▶ Play');
  const stateOut = h('div', { class: 'fm-state', role: 'status', 'aria-live': 'polite' });
  const recBtn = h('button', { class: 'btn primary big fm-rec', onclick: () => toggleRecord() }, '● Start recording (Space)');
  const nameIn = h('input', { type: 'text', class: 'fm-name', maxlength: '40', 'aria-label': 'Name of this sound', placeholder: 'Name (e.g. ah)' });
  const pendingBox = h('div', { class: 'fm-pending' });
  const existingSel = h('select', { class: 'fm-existing', 'aria-label': 'A recording you already made' });
  const assignBtn = h('button', { class: 'btn fm-assign', onclick: () => captureForAssign() }, `🙂 Hold the expression and assign (${ASSIGN_SEC} s)`);
  const teachCard = h('section', { class: 'card fm-teach' },
    h('h2', {}, 'Teach an expression'),
    h('p', {}, `Make a face and keep it. Press Space (or the button) to start recording, make one steady sound (a sung vowel, a hum, or “shh” / “sss”), and press Space again to stop (it stops by itself after ${MAX_TEACH_SEC} s). The expression is the median of the still face frames during the take.`),
    h('div', { class: 'row gap wrap' }, recBtn, nameIn),
    pendingBox,
    h('details', { class: 'fm-assign-box' }, h('summary', {}, 'Or: give a silent expression a sound you already recorded'),
      h('p', { class: 'help' }, `Pick a recording, make the expression without a sound, and press the button: ${ASSIGN_SEC} s of still face frames are measured.`),
      h('div', { class: 'row gap wrap' }, existingSel, assignBtn)));

  const soundBtn = h('button', { class: 'btn primary big fm-sound-btn', onclick: () => (st.soundOn ? stopSound() : startSound()) }, '▶ Start sound');
  const f0Out = h('div', { class: 'pm-f0 fm-f0' });
  const weightsOut = h('div', { class: 'pm-weights fm-weights' });
  const levelsOut = h('div', { class: 'pm-levels fm-levels' });
  const playCard = h('section', { class: 'card fm-play' },
    h('h2', {}, 'Play with silent expressions'),
    h('p', { class: 'help' }, 'Your face only moves the marker. The sound is one synthesized tone: pitch and harmonics from the taught vowels, noise filter and level from the taught fricatives, mixed by distance (the same blend as Motion Morph). If the face is lost, the marker stays and the sound fades.'),
    soundBtn, f0Out, h('div', { class: 'muted pm-sub' }, 'Share of each taught expression right now'), weightsOut, levelsOut);
  const listEl = h('div', { class: 'pm-list fm-list' });
  const tourBtn = h('button', { class: 'btn primary fm-tour-btn', onclick: () => tour.start(0) }, '🧭 Walkthrough: teach two expressions');

  root.append(h('section', { class: 'page fm-page' },
    h('div', { class: 'row gap wrap pm-head' }, h('h1', {}, 'Face Morph'), tourBtn),
    h('p', { class: 'lede' }, 'Teach the computer which sound goes with which expression, then play the sounds with silent faces. Same recordings, analysis and synthesizer as Motion Morph; the face replaces the arms. Video stays on this computer.'),
    h('div', { class: 'pm-layout' },
      h('div', {},
        h('section', { class: 'card fm-camera' }, h('h2', {}, 'Camera'),
          h('div', { class: 'row gap wrap' }, camBtn, h('label', { class: 'check' }, simChk, 'Practice without camera (sliders)')),
          camMsg, h('div', { class: 'fm-preview' }, video, overlay), lostOut, simBox),
        h('section', { class: 'card fm-axes-card' }, h('h2', {}, 'What moves the marker'),
          h('label', { class: 'row gap wrap' }, 'Axes', pairSel), featOut, coupleOut,
          h('div', { class: 'row gap wrap' }, fitBtn, resetFitBtn), fitOut)),
      h('div', {},
        h('div', { class: 'seg-group fm-modes', role: 'group', 'aria-label': 'Mode' }, teachBtn, playBtn),
        stateOut,
        h('div', { class: 'pm-square-wrap fm-square-wrap' }, square, mapLost),
        teachCard, playCard,
        h('section', { class: 'card fm-sounds' }, h('h2', {}, 'Taught expressions'), listEl)))));

  // ───────────── face input ─────────────
  function onFace(r) {
    const now = performance.now();
    st.lastResultMs = now;
    const f = r.landmarks ? faceFeatures(r.landmarks, r.width || 640, r.height || 480) : { ok: false };
    st.landmarks = r.landmarks || null;
    st.frameSize = { w: r.width || 640, h: r.height || 480 };
    if (!f.ok) return;
    st.face = f;
    st.lastFaceMs = now;
    addFrame(f, now);
  }
  function addFrame(f, now) {
    const fr = { t: now, open: f.open, width: f.width, brow: f.brow };
    if (st.capture) st.capture.frames.push(fr);
    if (st.fit) st.fit.frames.push(fr);
    st.hist.push(fr);
    while (st.hist.length && now - st.hist[0].t > COUPLE_SEC * 1000) st.hist.shift();
  }

  async function toggleCamera() {
    if (tracker.running) { tracker.stop(); renderCamera(); return; }
    st.sim = false; simChk.checked = false; simBox.hidden = true;
    await tracker.start(video);
    renderCamera();
  }

  // ───────────── modes and states ─────────────
  function setMode(m) {
    if (st.teach === 'recording' || st.teach === 'capturing') return;
    st.mode = m;
    if (m === 'teach') stopSound();
    renderAll();
  }
  function stateText() {
    const now = performance.now();
    if (st.teach === 'recording') return ['rec', `● Recording… ${st.recSec.toFixed(1)} / ${MAX_TEACH_SEC} s. Hold the expression; press Space to stop.`];
    if (st.teach === 'analyzing') return ['busy', '⏳ Analyzing the sound and the expression…'];
    if (st.teach === 'capturing') return ['rec', '🙂 Measuring your expression… hold still.'];
    if (st.fit) return ['rec', `🎯 Fitting the range… ${Math.max(0, FIT_SEC - (now - st.fit.start) / 1000).toFixed(1)} s left. Open and close your mouth, smile wide and pucker, raise your brows.`];
    if (now < st.previewUntil) return ['play', `🔊 Playing: ${st.previewLabel || 'preview'}`];
    if (st.teach === 'ready') return ['ready', '✓ Ready to save: listen, then press Save (or Discard).'];
    if (st.mode === 'play') return st.soundOn ? ['play', st.faceOk ? '🔊 Playing: change your expression to move between the sounds.' : '🔊 Sound on, but the face is lost: the sound fades until your face is back.'] : ['idle', 'Play mode: press ▶ Start sound.'];
    return ['idle', project.sounds.length >= 2 ? 'Teach mode: ready to record. Make an expression and press Space.' : `Teach mode: ready to record expression ${project.sounds.length + 1} of at least 2. Make an expression and press Space.`];
  }

  // ───────────── teach: record with the expression ─────────────
  async function toggleRecord() {
    if (st.teach === 'recording') { recorder.stop(); return; }
    if (st.teach !== 'idle' && st.teach !== 'ready') return;
    if (st.mode !== 'teach') setMode('teach');
    st.pending = null;
    stopSound();
    st.msg = 'Opening the microphone…';
    renderTeach();
    await mic.start();
    if (!mic.listening) { st.msg = mic.error ? `${mic.error.title}. ${mic.error.message}` : 'The microphone did not start.'; renderTeach(); return; }
    st.teach = 'recording';
    st.recSec = 0;
    st.capture = { frames: [], start: performance.now() };
    st.msg = '';
    renderAll();
    const result = await recorder.start(mic, MAX_TEACH_SEC, { onProgress: (sec) => { st.recSec = sec; } });
    mic.stop();
    const frames = st.capture ? st.capture.frames : [];
    st.capture = null;
    st.teach = 'analyzing';
    renderAll();
    await new Promise((r) => setTimeout(r, 30)); // let "Analyzing…" show
    if (result.error) { st.teach = 'idle'; st.msg = `Recording failed: ${result.error}`; renderAll(); return; }
    const rec = { samples: result.samples, sampleRate: result.sampleRate };
    const an = analyzeMySound(rec);
    const ex = stableExpression(frames, { range: project.range });
    if (!an.ok) { st.teach = 'idle'; st.msg = `This sound couldn’t be analyzed: ${an.reason} ${an.tip || ''} Nothing was saved; make the expression and press Space to try again.`; renderAll(); return; }
    st.pending = { kind: 'recorded', rec, analysis: an.analysis, expr: ex.ok ? ex.value : null, exprInfo: ex, frames: ex.total, audioId: null, name: nameIn.value.trim() || guessName(an.analysis) };
    st.teach = 'ready';
    st.msg = '';
    renderAll();
  }
  function guessName(an) {
    const base = an.kind === 'noise' ? 'fricative' : an.kind === 'mixed' ? 'mixed' : 'vowel';
    const names = new Set(project.sounds.map((s) => s.name));
    for (let i = 1; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }

  /** Measures a silent expression for ASSIGN_SEC (for an existing recording, or to fix a take whose face was lost). */
  async function captureExpression() {
    st.capture = { frames: [], start: performance.now() };
    st.teach = 'capturing';
    renderAll();
    await new Promise((r) => setTimeout(r, ASSIGN_SEC * 1000));
    const frames = st.capture ? st.capture.frames : [];
    st.capture = null;
    return stableExpression(frames, { range: project.range });
  }
  async function captureForAssign() {
    if (st.teach !== 'idle' && st.teach !== 'ready') return;
    const opt = existingOptions().find((o) => o.id === existingSel.value);
    if (!opt) { st.msg = 'There is no saved recording to assign yet. Record one first (here or in Motion Morph).'; renderTeach(); return; }
    st.pending = null;
    const ex = await captureExpression();
    st.pending = { kind: 'assigned', rec: recs.get(opt.audioId) || null, analysis: opt.analysis, expr: ex.ok ? ex.value : null, exprInfo: ex, frames: ex.total, audioId: opt.audioId, from: opt.from, name: nameIn.value.trim() || opt.name };
    st.teach = 'ready';
    renderAll();
  }
  async function recaptureForPending() {
    const p = st.pending;
    if (!p) return;
    const ex = await captureExpression();
    p.expr = ex.ok ? ex.value : null; p.exprInfo = ex; p.frames = ex.total;
    st.teach = 'ready';
    renderAll();
  }
  function existingOptions() {
    const out = [];
    const seen = new Set();
    let pose = null;
    try { pose = JSON.parse(localStorage.getItem(POSE_KEY) || 'null'); } catch { /* none */ }
    for (const s of (pose && pose.sounds) || []) {
      if (!s || !s.analysis || !soundParams(s.analysis) || seen.has(s.audioId || s.id)) continue;
      seen.add(s.audioId || s.id);
      out.push({ id: `mm:${s.id}`, name: s.name, analysis: s.analysis, audioId: s.audioId || null, from: 'motion-morph', text: `${s.name} (Motion Morph)` });
    }
    for (const s of project.sounds) {
      if (seen.has(s.audioId || s.id)) continue;
      seen.add(s.audioId || s.id);
      out.push({ id: `fm:${s.id}`, name: s.name, analysis: s.analysis, audioId: s.audioId, from: s.from, text: `${s.name} (Face Morph)` });
    }
    return out;
  }
  function savePending() {
    const p = st.pending;
    if (!p || !p.expr) return;
    let audioId = p.audioId;
    if (p.kind === 'recorded') {
      audioId = newId('rec');
      recs.set(audioId, p.rec);
      store.putRecording({ id: audioId, sampleRate: p.rec.sampleRate, samples: p.rec.samples, createdAt: new Date().toISOString() });
    }
    project.sounds.push({ id: newId('face'), name: (nameIn.value.trim() || p.name).slice(0, 40), audioId, analysis: p.analysis, expr: { ...p.expr }, from: p.from === 'motion-morph' ? 'motion-morph' : 'face', teach: p.kind, frames: p.exprInfo ? p.exprInfo.used : null, createdAt: new Date().toISOString() });
    save();
    st.pending = null;
    st.teach = 'idle';
    nameIn.value = '';
    st.msg = `Saved. ${project.sounds.length < 2 ? 'Teach one more expression, then try Play.' : 'Switch to ▶ Play to hear the blend, or teach another.'}`;
    renderAll();
  }
  function discardPending() { st.pending = null; st.teach = 'idle'; st.msg = 'Discarded. Nothing was saved.'; renderAll(); }

  // ───────────── preview playback ─────────────
  function playOriginal(rec, label, an) {
    if (!rec) return;
    stopSound();
    st.previewUntil = performance.now() + (rec.samples.length / rec.sampleRate) * 1000 + 100;
    st.previewLabel = label;
    audio.setGate(1, 0.01); st.gateWanted = 1;
    audio.playOriginal(rec, { label, scale: noiseScale(an) });
  }
  function playSynth(an, label) {
    const one = soundParams(an);
    if (!one) return;
    stopSound();
    st.previewUntil = performance.now() + 1600;
    st.previewLabel = label;
    audio.setGate(1, 0.01); st.gateWanted = 1;
    const p = blendSounds([{ params: one, weight: 1 }], { mode: 'morph' });
    if (p && audio.playSynth(p, label)) setTimeout(() => { if (!st.soundOn && audio.label === label) audio.stop(); }, 1500);
  }

  // ───────────── play: blend ─────────────
  function sources() {
    return project.sounds.map((s) => ({ s, params: soundParams(s.analysis), pos: featuresToPoint(s.expr, project.pair, project.range) })).filter((x) => x.params);
  }
  function blendHere(pt) {
    const src = sources();
    if (!src.length) return { contributions: [], params: null };
    const w = idwWeights(src.map((x) => x.pos), pt, project.power);
    const params = blendSounds(src.map((x, i) => ({ params: x.params, weight: w[i] })), { mode: 'morph' });
    return { contributions: src.map((x, i) => ({ s: x.s, pos: x.pos, weight: w[i], voiced: x.params.voiced, pitched: w[i] * x.params.voiced, noise: w[i] * (1 - x.params.voiced) })), params };
  }
  function startSound() {
    const b = blendHere(st.dot);
    if (!b.params) { st.msg = 'Teach at least one expression with a sound first.'; renderAll(); return; }
    if (st.mode !== 'play') st.mode = 'play';
    if (audio.playSynth(b.params, 'Face Morph')) st.soundOn = true;
    st.previewUntil = 0;
    st.gateWanted = null;
    renderAll();
  }
  function stopSound() { st.soundOn = false; audio.stop(); renderSoundState(); }
  function renderSoundState() {
    if (st.soundOn && audio.kind !== 'synth') st.soundOn = false;
    soundBtn.textContent = st.soundOn ? '■ Stop sound' : '▶ Start sound';
    soundBtn.classList.toggle('danger', st.soundOn);
  }

  // ───────────── range fit ─────────────
  async function fitToFace() {
    if (st.fit || st.teach === 'recording' || st.teach === 'capturing') return;
    st.fit = { frames: [], start: performance.now() };
    st.fitMsg = '';
    renderAll();
    await new Promise((r) => setTimeout(r, FIT_SEC * 1000));
    const frames = st.fit.frames;
    st.fit = null;
    if (frames.length < 30) { st.fitMsg = `Only ${frames.length} face frames were seen, so the range was not changed. Keep your face in view and try again.`; renderAll(); return; }
    project.range = fitRange(frames, project.range);
    project.rangeSource = 'fitted';
    const r = coupling(frames, 'open', 'width');
    const rb = coupling(frames, 'open', 'brow');
    st.fitMsg = `Range fitted from ${frames.length} frames. ${couplingAdvice(r, rb)}`;
    save();
    renderAll();
  }
  function couplingAdvice(r, rb) {
    if (!Number.isFinite(r)) return 'Opening and width did not both move, so I could not tell whether they move together.';
    const s = `While you moved, mouth opening and mouth width had a correlation of ${r.toFixed(2)}`;
    if (Math.abs(r) >= 0.6) return `${s}: they moved together a lot (opening the jaw usually pulls the corners in), so the marker tends to slide along a diagonal. Try the other axes, eyebrow raise × mouth opening${Number.isFinite(rb) ? ` (correlation ${rb.toFixed(2)} in the same frames)` : ''}, or practise opening while keeping a smile.`;
    if (Math.abs(r) >= 0.35) return `${s}: partly linked. You can reach the corners, but it takes some practice.`;
    return `${s}: they moved independently, so this pair should work.`;
  }

  // ───────────── main loop ─────────────
  function tick() {
    const now = performance.now();
    st.tick++;
    if (st.sim) {
      const f = { ok: true, ...st.simVals };
      st.face = f; st.lastFaceMs = now; st.lastResultMs = now;
      addFrame(f, now);
    }
    let ok;
    if (st.sim) { ok = true; st.lostText = ''; }
    else if (!tracker.running && !st.feeding) { ok = false; st.lostText = 'Camera off: press 📷 Enable camera (or practise with the sliders).'; }
    else if (now - st.lastResultMs > 500) { ok = false; st.lostText = 'No camera frames.'; }
    else { ok = now - st.lastFaceMs <= LOST_MS; st.lostText = ok ? '' : 'Face lost: turn toward the camera and keep your whole face in the picture (good light helps). The marker stays where it was.'; }
    st.faceOk = ok;
    if (ok && st.face) st.dot = featuresToPoint(st.face, project.pair, project.range);
    const want = now < st.previewUntil ? 1 : st.soundOn && ok ? 1 : 0;
    if (want !== st.gateWanted) { audio.setGate(want, want ? 0.05 : 0.2); st.gateWanted = want; }
    const b = blendHere(st.dot);
    if (st.soundOn && b.params) audio.update(b.params);
    draw(b);
    if (st.tick % 3 === 0) renderLive(b);
  }

  // ───────────── drawing ─────────────
  const toSvg = (p) => ({ x: p.x * 1000, y: (1 - p.y) * 1000 });
  function renderAxes() {
    const P = pair();
    const fx = FEATURES[P.x]; const fy = FEATURES[P.y];
    const r = project.range;
    gAxes.replaceChildren(
      svg('line', { x1: 40, y1: 960, x2: 960, y2: 960, stroke: fx.color, 'stroke-width': 4 }),
      svg('text', { x: 500, y: 990, 'text-anchor': 'middle', fill: fx.color, class: 'fm-ax-title' }, `${fx.label.toUpperCase()} →`),
      svg('text', { x: 50, y: 940, fill: fx.color, class: 'fm-ax-end' }, `← ${fx.low} (${r[P.x][0].toFixed(2)})`),
      svg('text', { x: 950, y: 940, 'text-anchor': 'end', fill: fx.color, class: 'fm-ax-end' }, `${fx.high} (${r[P.x][1].toFixed(2)}) →`),
      svg('line', { x1: 40, y1: 960, x2: 40, y2: 40, stroke: fy.color, 'stroke-width': 4 }),
      svg('text', { x: 20, y: 500, fill: fy.color, class: 'fm-ax-title', transform: 'rotate(-90 20 500)', 'text-anchor': 'middle' }, `${fy.label.toUpperCase()} →`),
      svg('text', { x: 60, y: 900, fill: fy.color, class: 'fm-ax-end' }, `↓ ${fy.low} (${r[P.y][0].toFixed(2)})`),
      svg('text', { x: 60, y: 70, fill: fy.color, class: 'fm-ax-end' }, `↑ ${fy.high} (${r[P.y][1].toFixed(2)})`));
  }
  function renderMap() {
    renderAxes();
    gAnchors.replaceChildren(...sources().map((x) => {
      const c = toSvg(x.pos);
      return svg('g', { class: 'pm-anchor mine', 'data-id': x.s.id, transform: `translate(${c.x} ${c.y})` }, svg('circle', { r: 22, fill: colorOf(x.s) }), svg('text', { y: -34, 'text-anchor': 'middle' }, x.s.name));
    }));
    gPending.replaceChildren();
    if (st.pending && st.pending.expr) {
      const c = toSvg(featuresToPoint(st.pending.expr, project.pair, project.range));
      gPending.append(svg('circle', { class: 'pm-pending-ring', cx: c.x, cy: c.y, r: 34 }), svg('text', { class: 'pm-pending-label', x: c.x, y: c.y + 62, 'text-anchor': 'middle' }, 'this expression'));
    }
  }
  function draw(b) {
    const c = toSvg(st.dot);
    dotEl.setAttribute('transform', `translate(${c.x} ${c.y})`);
    dotEl.classList.toggle('lost', !st.faceOk);
    gLines.replaceChildren(...(st.mode === 'play' ? b.contributions.map((x) => { const a = toSvg(x.pos); return svg('line', { x1: c.x, y1: c.y, x2: a.x, y2: a.y, stroke: colorOf(x.s), 'stroke-width': 2 + 10 * x.weight, 'stroke-opacity': 0.25 + 0.6 * x.weight }); }) : []));
    mapLost.hidden = st.faceOk;
    mapLost.textContent = st.lostText;
    drawPreview();
  }
  function drawPreview() {
    const ctx = overlay.getContext('2d');
    const W = overlay.width; const H = overlay.height;
    ctx.clearRect(0, 0, W, H);
    const live = tracker.running && video.readyState >= 2;
    if (live) { ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(video, 0, 0, W, H); ctx.restore(); } else {
      ctx.fillStyle = '#0b0f14'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#8b98a5'; ctx.font = '600 18px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(st.sim ? 'Practice mode: sliders stand in for the face' : 'Camera off', W / 2, H / 2);
    }
    const L = st.landmarks;
    if (!L || st.sim || !st.faceOk) return;
    const P = (i) => ({ x: (1 - L[i].x) * W, y: L[i].y * H }); // mirrored like the video
    const seg = (a, b, color) => { const p = P(a); const q = P(b); ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); for (const r of [p, q]) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(r.x, r.y, 4, 0, 7); ctx.fill(); } };
    seg(LMK.upperLip, LMK.lowerLip, FEATURES.open.color);
    seg(LMK.cornerA, LMK.cornerB, FEATURES.width.color);
    seg(LMK.eyeA, LMK.eyeB, '#8b98a5');
    if (project.pair === 'brow-open') { seg(LMK.browA, LMK.lidA, FEATURES.brow.color); seg(LMK.browB, LMK.lidB, FEATURES.brow.color); }
  }

  function renderLive(b) {
    const [cls, text] = stateText();
    stateOut.className = `fm-state ${cls}`;
    stateOut.textContent = text;
    lostOut.textContent = st.lostText;
    lostOut.hidden = !st.lostText;
    const f = st.face;
    const P = pair();
    featOut.replaceChildren(...[P.x, P.y].map((k, i) => h('div', { class: 'fm-feat', style: { borderColor: FEATURES[k].color } },
      h('b', { style: { color: FEATURES[k].color } }, `${i ? 'Vertical (y)' : 'Horizontal (x)'} = ${FEATURES[k].label}`), ' ',
      h('span', { class: 'fm-feat-val' }, f && st.faceOk ? `${f[k].toFixed(3)} × eye distance → ${i ? 'y' : 'x'} = ${(i ? st.dot.y : st.dot.x).toFixed(2)}` : '—'))));
    const r = coupling(st.hist, 'open', 'width');
    const moved = st.hist.length > 30;
    coupleOut.textContent = moved && Number.isFinite(r) ? `Last ${COUPLE_SEC} s: opening and width moved together with correlation ${r.toFixed(2)} (0 = independent, ±1 = always together).${Math.abs(r) >= 0.6 ? ' That is strong: see the advice after “Fit the range”, or switch to eyebrow raise × mouth opening.' : ''}` : 'Move your mouth for a few seconds to see whether opening and width move independently.';
    if (st.mode === 'play') renderWeights(b);
  }
  function renderWeights(b) {
    if (!b.params) { f0Out.textContent = 'Teach at least one expression first.'; weightsOut.replaceChildren(); levelsOut.replaceChildren(); return; }
    const p = b.params;
    const hasPitch = Number.isFinite(p.f0) && p.harm > 0.001;
    f0Out.textContent = hasPitch ? `${st.soundOn ? 'Now' : 'Here (sound off)'}: ${fmtHz(p.f0)} ${noteName(p.f0)}` : `${st.soundOn ? 'Now' : 'Here (sound off)'}: no pitch (noise only)`;
    weightsOut.replaceChildren(...[...b.contributions].sort((x, y) => y.weight - x.weight).map((x) => h('div', { class: 'pm-wrow' },
      h('span', { class: 'pm-swatch', style: { background: colorOf(x.s) } }),
      h('span', { class: 'pm-wname' }, x.s.name, h('span', { class: 'muted' }, x.voiced >= 1 ? ' · pitched' : x.voiced <= 0 ? ' · noise' : ' · mixed')),
      h('span', { class: 'pm-wbar' }, h('span', { style: { width: `${(x.weight * 100).toFixed(1)}%`, background: colorOf(x.s) } })),
      h('b', { class: 'pm-wpct' }, pct(x.weight)))));
    const g = partGains(p);
    levelsOut.replaceChildren(...[
      h('div', {}, `Harmonic part ${pct(p.harm || 0)} (gain ${g.harm.toFixed(2)}), noise part ${pct(p.noise || 0)} (gain ${(g.noise * (p.bands ? noiseLevelGain(p.noiseDb) : 1)).toFixed(2)}).`),
      p.bands && p.noise > 0.001 ? h('div', { class: 'muted' }, `Noise filter strongest near ${strongestBand(p.bands)}${Number.isFinite(p.noiseDb) ? `, level ${p.noiseDb.toFixed(1)} dBFS` : ''}.`) : null,
    ].filter(Boolean));
  }

  function renderCamera() {
    camBtn.textContent = tracker.running ? '■ Stop camera' : '📷 Enable camera';
    camMsg.textContent = st.cameraMsg;
  }
  function renderTeach() {
    const busy = st.teach === 'analyzing' || st.teach === 'capturing' || !!st.fit;
    recBtn.textContent = st.teach === 'recording' ? '■ Stop recording (Space)' : '● Start recording (Space)';
    recBtn.classList.toggle('danger', st.teach === 'recording');
    recBtn.disabled = busy;
    assignBtn.disabled = busy || st.teach === 'recording';
    const opts = existingOptions();
    const keep = existingSel.value;
    existingSel.replaceChildren(...(opts.length ? opts.map((o) => h('option', { value: o.id, selected: o.id === keep || null }, o.text)) : [h('option', { value: '' }, 'No saved recordings yet')]));
    const p = st.pending;
    const kids = [];
    if (st.msg) kids.push(h('div', { class: 'fm-msg', role: 'status' }, st.msg));
    if (p) {
      const an = p.analysis;
      const what = an.kind === 'noise' ? `a fricative (no pitch; its noise shape is kept as a filter${an.noise && Number.isFinite(an.noise.levelDb) ? `, level ${an.noise.levelDb.toFixed(1)} dBFS` : ''})` : an.kind === 'mixed' ? `pitched with a noise part, f0 ${fmtHz(an.f0)}` : `pitched, f0 ${fmtHz(an.f0)} (${noteName(an.f0)})`;
      const ex = p.exprInfo;
      kids.push(h('div', { class: 'fm-result' },
        h('div', {}, h('b', {}, p.kind === 'recorded' ? 'Sound: ' : 'Assigned recording: '), what),
        p.expr ? h('div', {}, h('b', {}, 'Expression: '), `opening ${p.expr.open.toFixed(3)}, width ${p.expr.width.toFixed(3)}, brows ${p.expr.brow.toFixed(3)} (× eye distance), median of ${ex.used} still frames out of ${ex.total}. Its spot on the map is the dashed ring.`)
          : h('div', { class: 'fm-warn', role: 'alert' }, `The expression could not be measured: ${ex.reason} The sound is kept; make the expression again and press the button below.`),
        h('div', { class: 'row gap wrap' },
          h('button', { class: 'btn fm-orig', disabled: !p.rec || null, onclick: () => playOriginal(p.rec, 'Original', an) }, '▶ Original'),
          h('button', { class: 'btn fm-synth', onclick: () => playSynth(an, 'Synthesized') }, '▶ Synthesized'),
          p.expr ? h('button', { class: 'btn primary fm-save', onclick: () => savePending() }, '✓ Save') : h('button', { class: 'btn primary fm-recapture', onclick: () => recaptureForPending() }, `🙂 Measure my expression (${ASSIGN_SEC} s)`),
          h('button', { class: 'btn fm-discard', onclick: () => discardPending() }, 'Discard'))));
    }
    pendingBox.replaceChildren(...kids);
  }
  function renderList() {
    listEl.replaceChildren(...(project.sounds.length ? project.sounds.map((s) => h('div', { class: 'pm-row', 'data-id': s.id },
      h('span', { class: 'pm-swatch', style: { background: colorOf(s) } }),
      h('b', {}, s.name),
      h('span', { class: 'muted pm-row-info' }, `${s.analysis.kind === 'noise' ? 'fricative' : s.analysis.kind === 'mixed' ? `mixed, ${fmtHz(s.analysis.f0)}` : fmtHz(s.analysis.f0)} · opening ${s.expr.open.toFixed(2)}, width ${s.expr.width.toFixed(2)}, brows ${s.expr.brow.toFixed(2)} · ${s.teach === 'assigned' ? `assigned${s.from === 'motion-morph' ? ' from Motion Morph' : ''}` : 'recorded here'}`),
      h('span', { class: 'row gap wrap pm-row-btns' },
        recs.get(s.audioId) ? h('button', { class: 'btn small', onclick: () => playOriginal(recs.get(s.audioId), `Original: ${s.name}`, s.analysis) }, '▶ Original') : null,
        h('button', { class: 'btn small', onclick: () => playSynth(s.analysis, `Synthesized: ${s.name}`) }, '▶ Synthesized'),
        h('button', { class: 'btn small fm-reteach', onclick: async () => { const ex = await captureExpression(); st.teach = 'idle'; if (ex.ok) { s.expr = ex.value; s.frames = ex.used; save(); st.msg = `New expression saved for “${s.name}”.`; } else st.msg = ex.reason; renderAll(); } }, '🙂 Re-measure expression'),
        h('button', { class: 'btn small danger fm-del', onclick: () => { project.sounds = project.sounds.filter((x) => x !== s); save(); renderAll(); } }, 'Remove')))) : [h('p', { class: 'help' }, 'Nothing taught yet. Teach two expressions (for example an open “ah” face and a narrow “shh” face), then switch to Play.')]));
  }
  function renderAll() {
    teachBtn.setAttribute('aria-pressed', String(st.mode === 'teach'));
    playBtn.setAttribute('aria-pressed', String(st.mode === 'play'));
    teachCard.hidden = st.mode !== 'teach';
    playCard.hidden = st.mode !== 'play';
    fitOut.textContent = st.fitMsg || (project.rangeSource === 'fitted' ? 'Using the range fitted to your face.' : 'Using the default range.');
    fitBtn.disabled = !!st.fit;
    renderMap();
    renderTeach();
    renderList();
    renderSoundState();
    renderCamera();
  }

  const onKey = (e) => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'BUTTON' || t.isContentEditable)) return;
    if (st.mode !== 'teach' || tour.open) return;
    e.preventDefault();
    toggleRecord();
  };
  window.addEventListener('keydown', onKey);

  const q = (sel) => root.querySelector(sel);
  const tour = new Tour([
    { id: 'camera', target: () => camBtn, title: '1. Turn on the camera', body: 'Face Morph measures your mouth (and, if you pick it, your eyebrows) from the camera. Video stays on this computer. No camera? Tick “Practice without camera” and use the sliders.', tryIt: 'Press 📷 Enable camera and look at the preview: pink = mouth opening, blue = mouth width.' },
    { id: 'axes', target: () => q('.fm-axes-card'), title: '2. What moves the marker', body: 'x = mouth width, y = mouth opening, both divided by the distance between your eye corners, so leaning closer does not move the marker. If opening and width keep moving together, the box below says so; then try eyebrow raise × mouth opening.', tryIt: 'Open your mouth (the marker goes up), then smile wide (it goes right).' },
    { id: 'map', target: () => square, title: '3. The map', body: 'The white marker is your face right now. Each taught expression becomes a coloured dot. When the face is lost, the marker stays and says so.' },
    { id: 'teach1', target: () => recBtn, title: '4. Teach expression 1', body: 'Make an open “ah” face and keep it. Press Space, sing “aaah” steadily, and press Space again after about 2 s.', tryIt: 'The state above the map shows Recording, then Analyzing, then Ready to save.' },
    { id: 'save1', target: () => pendingBox, title: '5. Listen and save', body: 'Compare ▶ Original and ▶ Synthesized, check that the expression was measured (the dashed ring on the map), name it and press ✓ Save.' },
    { id: 'teach2', target: () => recBtn, title: '6. Teach expression 2', body: 'Now a different face, for example lips pushed forward and nearly closed, and a steady “shhh”. Press Space, hold the sound, press Space, then listen and save.', tryIt: 'A second dot appears away from the first.' },
    { id: 'play', target: () => playBtn, title: '7. Play', body: 'Switch to ▶ Play and press ▶ Start sound. Move slowly from one face to the other without making a sound: the shares and the harmonic and noise levels below show the blend.' },
    { id: 'shares', target: () => q('.fm-play'), title: '8. What you hear', body: 'The percentages are the exact weights the synthesizer uses. Halfway between “ah” and “shh” you should hear the vowel’s pitch with hiss mixed in; at the “shh” face the pitched part is silent.' },
  ], { label: 'Face Morph walkthrough', finishLabel: 'Done' });

  const timer = setInterval(tick, 20);
  renderAll();

  window.__faceMap = {
    feed: (frame) => { st.feeding = true; onFace(frame); },
    debug: () => {
      const b = blendHere(st.dot);
      return {
        mode: st.mode, teach: st.teach, state: stateText(), faceOk: st.faceOk, lostText: st.lostText, dot: { ...st.dot }, face: st.face && { ...st.face },
        soundOn: st.soundOn, gate: audio.gate ? audio.gate.gain.value : null, output: st.soundOn ? audio.measureOutput() : null, audio: audio.debug(),
        blend: { params: b.params, weights: b.contributions.map((x) => ({ name: x.s.name, id: x.s.id, weight: x.weight, pitched: x.pitched, noise: x.noise })) },
        shownWeights: [...weightsOut.querySelectorAll('.pm-wrow')].map((r) => r.textContent), shownLevels: levelsOut.textContent, shownF0: f0Out.textContent,
        pending: st.pending && { kind: st.pending.kind, expr: st.pending.expr, info: st.pending.exprInfo, analysisKind: st.pending.analysis.kind },
        msg: st.msg, fitMsg: st.fitMsg, couple: coupleOut.textContent, project: JSON.parse(JSON.stringify(project)), tourOpen: tour.open, tourStep: tour.i,
        existing: existingOptions().map((o) => ({ id: o.id, text: o.text })),
      };
    },
  };

  return {
    unmount() {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
      tour.close();
      recorder.cancel();
      mic.stop();
      tracker.close();
      audio.close();
      save();
      delete window.__faceMap;
    },
  };
}
