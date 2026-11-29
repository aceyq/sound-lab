// Fricative Lab: record a steady "shh", "sss" or "fff", let the app measure
// the broad shape of its spectrum, save that shape with the sound as its
// filter, and play it back as generated noise through the saved filter.
// Original → Synthesized comparison, the estimated shape on a chart, and the
// level over time. A standalone page, so the reconstruction can be tested
// before anything goes on the Motion Morph map.
//
// Reused unchanged: the microphone (frequency/mic.js), the raw recorder
// (frequency/recorder.js), the FFT (frequency/vowel-model.js), the pitch
// tracker (frequency/auto-vowel.js), the 8-point filter and its fitter
// (frequency/vowel-filter.js) and the hiss-robust low-pass (pose-map/pose-sound.js).
import './fricative-lab.css';
import { h } from '../../lib/dom.js';
import { MicInput } from '../frequency/mic.js';
import { VowelRecorder } from '../frequency/recorder.js';
import { newId } from '../frequency/vowel-model.js';
import * as F from './fricative-model.js';
import * as store from './fricative-store.js';

const SOUNDS_KEY = 'fricativeLab.sounds.v1';
const LABELS = [
  { id: 'shh', text: 'shh (as in “shoe”)' },
  { id: 'sss', text: 'sss (as in “see”)' },
  { id: 'fff', text: 'fff (as in “fan”)' },
  { id: 'other', text: 'other' },
];
const COLORS = { raw: '#6e7681', shape: '#58d1ff', synth: '#7ee787', eight: '#ffa657', other: '#c792ea' };
const GAP_SEC = 0.4; // silence between Original and Synthesized in the comparison

function loadSounds() {
  try {
    const raw = JSON.parse(localStorage.getItem(SOUNDS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(F.isPlayable) : [];
  } catch { return []; }
}

const fmtF = (f) => (f >= 1000 ? `${(f / 1000).toFixed(1)} kHz` : `${Math.round(f)} Hz`);

export function mount(root) {
  const sounds = loadSounds();
  const saveSounds = () => { try { localStorage.setItem(SOUNDS_KEY, JSON.stringify(sounds)); return true; } catch { return false; } };
  const audioById = new Map(); // audioId → { samples, sampleRate }
  const mic = new MicInput({ onChange: () => renderRecord() });
  const recorder = new VowelRecorder();
  const st = {
    selected: sounds.length ? sounds[sounds.length - 1].id : null,
    label: 'shh',
    recording: false,
    progress: 0,
    result: null, // { ok, title, message, tip, warnings, name }
    filterKind: 'shape',
    compareWith: true,
    showEight: false,
    playing: null, // { what, until }
    evalCache: new Map(), // sound id + rate → evaluateFilters result
    lastPlayed: null,
    audioLoaded: false,
  };
  let ctx = null;
  let sources = [];
  let playTimer = null;

  // ── audio ──
  function audioCtx() {
    if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  function stop() {
    for (const s of sources) { try { s.stop(); } catch { /* done */ } try { s.disconnect(); } catch { /* done */ } }
    sources = [];
    clearTimeout(playTimer);
    st.playing = null;
    renderPlayer();
  }
  function schedule(parts, what) {
    stop();
    const c = audioCtx();
    let t = c.currentTime + 0.05;
    const played = [];
    for (const p of parts) {
      if (p.gap) { t += p.gap; continue; }
      const buf = c.createBuffer(1, p.samples.length, p.sampleRate);
      buf.copyToChannel(p.samples, 0);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      src.start(t);
      sources.push(src);
      // What is handed to the speakers, read back from the AudioBuffer itself.
      played.push({ part: p.part, samples: buf.getChannelData(0), sampleRate: p.sampleRate, startsAt: t });
      t += p.samples.length / p.sampleRate;
    }
    st.playing = { what };
    st.lastPlayed = { what, parts: played, at: Date.now() };
    playTimer = setTimeout(() => { st.playing = null; renderPlayer(); }, (t - c.currentTime) * 1000 + 50);
    renderPlayer();
  }

  const current = () => sounds.find((s) => s.id === st.selected) || null;
  const audioOf = (s) => (s && s.audioId ? audioById.get(s.audioId) || null : null);
  const rate = () => (ctx ? ctx.sampleRate : 48000);

  function synthFor(s, timing) {
    const r = F.synthesize(s, { sampleRate: s.sampleRate, timing, filterKind: st.filterKind });
    return { part: 'synthesized', samples: r.samples, sampleRate: r.sampleRate, filterKind: st.filterKind, timing, filterDb: s.analysis.filter.db.slice() };
  }
  function playOriginal() {
    const s = current(); const a = audioOf(s);
    if (!a) return;
    schedule([{ part: 'original', samples: F.originalSteady(a.samples, a.sampleRate, s.analysis.segment), sampleRate: a.sampleRate }], 'original');
  }
  function playOriginalFull() {
    const s = current(); const a = audioOf(s);
    if (!a) return;
    schedule([{ part: 'original-full', samples: a.samples, sampleRate: a.sampleRate }], 'original-full');
  }
  function playSynth(timing = 'sustain') {
    const s = current();
    if (!s) return;
    schedule([synthFor(s, timing)], timing === 'recorded' ? 'synth-timed' : 'synth');
  }
  function playCompare() {
    const s = current(); const a = audioOf(s);
    if (!s) return;
    const parts = [];
    if (a) parts.push({ part: 'original', samples: F.originalSteady(a.samples, a.sampleRate, s.analysis.segment, 1.5), sampleRate: a.sampleRate }, { gap: GAP_SEC });
    const syn = F.synthesize(s, { sampleRate: s.sampleRate, timing: 'sustain', durationSec: 1.5, filterKind: st.filterKind });
    parts.push({ part: 'synthesized', samples: syn.samples, sampleRate: syn.sampleRate, filterKind: st.filterKind, timing: 'sustain', filterDb: s.analysis.filter.db.slice() });
    schedule(parts, 'compare');
  }

  // ── recording ──
  async function record() {
    if (st.recording) return;
    stop();
    st.result = null;
    st.recording = true;
    st.progress = 0;
    renderRecord();
    await mic.start();
    if (!mic.listening) { st.recording = false; renderRecord(); return; }
    const rec = await recorder.start(mic, F.REC_SEC, { onProgress: (sec) => { st.progress = sec; renderProgress(); } });
    mic.stop();
    st.recording = false;
    if (rec.error) { st.result = { ok: false, title: 'The recording failed', message: rec.error, tip: 'Try again. If it keeps failing, reload the page.' }; renderRecord(); return; }
    addRecording(rec);
  }

  async function addRecording(rec) {
    const r = F.analyzeFricative(rec);
    if (!r.ok) {
      st.result = { ok: false, title: r.title, message: r.message, tip: r.tip, code: r.code };
      renderRecord();
      return;
    }
    const n = sounds.filter((s) => s.label === st.label).length + 1;
    const name = `${st.label === 'other' ? 'sound' : st.label} ${n}`;
    const audioId = newId('fa');
    const sound = F.makeSound({ id: newId('fs'), name, label: st.label, sampleRate: rec.sampleRate, analysis: r.analysis, kind: r.kind, warnings: r.warnings, audioId });
    audioById.set(audioId, { samples: rec.samples, sampleRate: rec.sampleRate });
    const put = await store.putRecording({ id: audioId, samples: rec.samples, sampleRate: rec.sampleRate });
    sounds.push(sound);
    const saved = saveSounds();
    st.selected = sound.id;
    st.result = {
      ok: true, kind: r.kind, name,
      title: r.kind === 'unvoiced' ? `Saved “${name}” as unvoiced noise` : `Saved “${name}”: noise part only`,
      message: `Steady part ${r.analysis.segment.startSec.toFixed(2)}–${r.analysis.segment.endSec.toFixed(2)} s, ${F.describeShape(r.analysis.stats)}.`,
      warnings: r.warnings.map((w) => w.text).concat(saved ? [] : ['This browser blocked saving, so the sound is kept only until you reload.'], put.ok ? [] : ['The recording itself could not be stored, so ▶ Original will not work after a reload. The saved filter still plays.']),
    };
    renderAll();
  }

  function removeSound(s) {
    const i = sounds.indexOf(s);
    if (i < 0) return;
    stop();
    sounds.splice(i, 1);
    if (s.audioId) { store.deleteRecording(s.audioId); audioById.delete(s.audioId); }
    saveSounds();
    st.selected = sounds.length ? sounds[sounds.length - 1].id : null;
    renderAll();
  }

  function exportSound(s) {
    const blob = new Blob([JSON.stringify(F.soundDocument(s), null, 1)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `${s.name.replace(/\s+/g, '-')}.fricative.json` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function importSound(file) {
    try {
      const doc = JSON.parse(await file.text());
      const s = F.parseSoundDocument(doc, newId('fs'));
      s.name = `${s.name} (imported)`;
      sounds.push(s);
      saveSounds();
      st.selected = s.id;
      st.result = { ok: true, title: `Imported “${s.name}”`, message: 'It plays from its saved filter. The original recording is not part of the file, so ▶ Original is off for it.' };
    } catch (e) {
      st.result = { ok: false, title: 'Could not import that file', message: String(e && e.message || e), tip: 'Choose a .fricative.json file saved from this page.' };
    }
    renderAll();
  }

  // ── layout ──
  const labelSel = h('select', { class: 'fl-label', 'aria-label': 'Which sound', onchange: (e) => { st.label = e.target.value; } }, LABELS.map((l) => h('option', { value: l.id }, l.text)));
  const recBtn = h('button', { class: 'btn primary big fl-record', onclick: record }, `🎤 Record ${F.REC_SEC} s`);
  const progress = h('div', { class: 'fl-progress', 'aria-hidden': 'true' }, h('span'));
  const recMsg = h('div', { class: 'fl-result', role: 'status', 'aria-live': 'polite' });
  const recordCard = h('section', { class: 'card fl-record-card' },
    h('h2', {}, '1 · Record a steady fricative'),
    h('p', { class: 'muted' }, 'Pick the sound, click Record, wait for the bar to start, then hold the sound steadily for the whole 3 seconds, a hand’s width from the microphone. Whisper it: no humming.'),
    h('div', { class: 'fl-rec-row' }, h('label', {}, 'This is ', labelSel), recBtn),
    progress, recMsg);

  const listEl = h('div', { class: 'fl-list', role: 'list' });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) importSound(f); e.target.value = ''; } });
  const listCard = h('section', { class: 'card fl-list-card' },
    h('h2', {}, '2 · Saved sounds'),
    h('p', { class: 'muted' }, 'Each sound keeps its measured filter, its level and its timing in this browser. Reopening the page plays them from that saved filter; nothing is measured again.'),
    listEl,
    h('div', { class: 'fl-io' }, h('button', { class: 'btn small', onclick: () => fileIn.click() }, '⬆ Import a sound file'), fileIn));

  const playerEl = h('div', { class: 'fl-player' });
  const learnedEl = h('div', { class: 'fl-learned' });
  const chart = h('canvas', { class: 'fl-chart', width: 900, height: 360, 'aria-label': 'Frequency shape chart' });
  const legend = h('div', { class: 'fl-legend' });
  const chartOpts = h('div', { class: 'fl-chart-opts' });
  const level = h('canvas', { class: 'fl-level', width: 900, height: 140, 'aria-label': 'Level over time chart' });
  const levelNote = h('p', { class: 'muted fl-level-note' });
  const detailCard = h('section', { class: 'card fl-detail' },
    h('h2', {}, '3 · Original → Synthesized'),
    playerEl,
    h('h3', {}, 'What the app learned'),
    learnedEl,
    h('h3', {}, 'Frequency shape (the saved filter)'),
    legend, chart, chartOpts,
    h('h3', {}, 'Loudness over time (kept separately)'),
    level, levelNote);

  const howCard = h('details', { class: 'card fl-how' },
    h('summary', {}, 'How it works'),
    h('ol', {},
      h('li', {}, h('b', {}, 'Steady part. '), 'The app follows the recording’s level in 10 ms frames, finds the longest stretch where you were making the sound, drops 0.1 s at each end (start and release), and keeps at most the steadiest 1.5 s.'),
      h('li', {}, h('b', {}, 'Frequency shape. '), 'That part is cut into short windows (1024 samples, about 21 ms, half overlapping). Their power spectra are averaged, then smoothed over a third of an octave so only the broad shape is left. 48 points from 100 Hz to 16 kHz, in dB below the strongest point, are saved as the sound’s filter.'),
      h('li', {}, h('b', {}, 'Playback. '), 'White noise is generated and filtered with the saved shape (in the frequency domain: every frequency of the noise is multiplied by the filter’s gain there). Shh and sss differ only because their measured shapes differ.'),
      h('li', {}, h('b', {}, 'Loudness, separately. '), 'The steady part’s average level sets how loud the rebuilt sound is. The sustained preview plays 2 s with 30 ms fades in and out. The recording’s own level over time is saved too, and “with recorded timing” follows it.'),
      h('li', {}, h('b', {}, 'Unvoiced check. '), 'No pitch is needed. The steady part must be louder than −50 dBFS, mostly without a repeating pitch (also checked below 1.5 kHz, where a hidden buzz would be), and not just low rumble or breath.'),
      h('li', {}, h('b', {}, 'Why not the 8-point filter? '), 'The page also fits Frequency Playground’s existing 8-point filter to the same shape and measures both. Its bands can only cut, between 300 Hz and 9 kHz, so it lets the noise above 9 kHz and below about 300 Hz through almost unchanged. You can switch to it below and listen.')));

  const page = h('div', { class: 'fl-page' },
    h('div', { class: 'page-top' }, h('div', {},
      h('h1', {}, 'Fricative Lab'),
      h('p', { class: 'muted' }, 'Record “shh”, “sss” or “fff”. The app measures the shape of its spectrum, saves it as a filter, and rebuilds the sound from noise through that filter.'))),
    h('div', { class: 'fl-layout' },
      h('div', { class: 'fl-col' }, recordCard, listCard, howCard),
      h('div', { class: 'fl-col' }, detailCard)));
  root.append(page);

  // ── rendering ──
  function renderProgress() {
    progress.firstChild.style.width = `${Math.min(100, (100 * st.progress) / F.REC_SEC)}%`;
    progress.hidden = !st.recording;
  }

  function renderRecord() {
    recBtn.disabled = st.recording || mic.status === 'requesting';
    recBtn.textContent = st.recording ? (mic.status === 'requesting' ? 'Waiting for the microphone…' : `Recording… keep it steady`) : `🎤 Record ${F.REC_SEC} s`;
    renderProgress();
    recMsg.replaceChildren();
    recMsg.className = 'fl-result';
    if (mic.status === 'error' && mic.error) {
      recMsg.classList.add('bad');
      recMsg.append(h('b', {}, mic.error.title || 'Microphone problem'), h('p', {}, mic.error.message || ''));
      return;
    }
    const r = st.result;
    if (!r) return;
    recMsg.classList.add(r.ok ? 'ok' : 'bad');
    recMsg.dataset.code = r.code || (r.ok ? 'ok' : '');
    recMsg.append(h('b', { class: 'fl-result-title' }, r.ok ? `✓ ${r.title}` : `✗ ${r.title}. Please record again.`), h('p', {}, r.message));
    if (r.tip) recMsg.append(h('p', { class: 'fl-tip' }, r.tip));
    for (const w of r.warnings || []) recMsg.append(h('p', { class: 'fl-warn' }, `⚠ ${w}`));
  }

  function renderList() {
    listEl.replaceChildren();
    if (!sounds.length) { listEl.append(h('p', { class: 'muted' }, 'No sounds yet. Record one above.')); return; }
    for (const s of sounds) {
      const sel = s.id === st.selected;
      listEl.append(h('button', {
        class: `fl-item${sel ? ' selected' : ''}`, role: 'listitem', 'aria-pressed': sel ? 'true' : 'false', 'data-id': s.id,
        onclick: () => { st.selected = s.id; stop(); renderAll(); },
      }, h('b', {}, s.name), h('span', { class: `fl-kind ${s.kind}` }, s.kind === 'unvoiced' ? 'unvoiced noise' : 'noise part only'), h('span', { class: 'muted' }, `peak ${fmtF(s.analysis.stats.peakHz)}`)));
    }
  }

  function evalOf(s) {
    const key = `${s.id}:${s.sampleRate}`;
    if (!st.evalCache.has(key)) st.evalCache.set(key, F.evaluateFilters(s.analysis, s.sampleRate));
    return st.evalCache.get(key);
  }

  function renderPlayer() {
    const s = current();
    playerEl.replaceChildren();
    if (!s) { playerEl.append(h('p', { class: 'muted' }, 'Record or select a sound to compare it.')); return; }
    const a = audioOf(s);
    const busy = (w) => (st.playing && st.playing.what === w ? ' playing' : '');
    const ev = evalOf(s);
    const btn = (what, text, fn, cls = '', disabled = false) => h('button', { class: `btn ${cls}${busy(what)}`, onclick: fn, disabled, 'data-play': what }, text);
    playerEl.append(
      h('div', { class: 'fl-buttons' },
        btn('compare', '⇄ Original → Synthesized', playCompare, 'primary', false),
        btn('original', '▶ Original (steady part)', playOriginal, 'fl-orig', !a),
        btn('synth', '▶ Synthesized (2 s, faded)', () => playSynth('sustain'), 'fl-synth'),
        btn('synth-timed', '▶ Synthesized with recorded timing', () => playSynth('recorded'), 'fl-synth'),
        btn('original-full', '▶ Whole original recording', playOriginalFull, '', !a),
        h('button', { class: 'btn', onclick: stop, disabled: !st.playing }, '■ Stop')),
      ...(a ? [] : [h('p', { class: 'muted' }, st.audioLoaded ? 'The original recording is not stored for this sound (imported, or storage was blocked). It still plays from its saved filter.' : 'Loading the stored recording…')]),
      h('fieldset', { class: 'fl-filter-choice' },
        h('legend', {}, 'Filter used for Synthesized'),
        h('label', {}, h('input', { type: 'radio', name: 'fl-fk', value: 'shape', checked: st.filterKind === 'shape', onchange: () => { st.filterKind = 'shape'; stop(); renderAll(); } }),
          ` Measured shape (48 points, saved with the sound): output within ${ev.shapeErrDb.toFixed(1)} dB of the shape`),
        h('label', {}, h('input', { type: 'radio', name: 'fl-fk', value: 'eight', checked: st.filterKind === 'eight', onchange: () => { st.filterKind = 'eight'; st.showEight = true; stop(); renderAll(); } }),
          ` Existing 8-point filter, fitted to the same shape (for comparison): output within ${ev.eightErrDb.toFixed(1)} dB`)),
      h('p', { class: 'muted fl-err-note' }, `“Within” is the RMS difference between the shape the app measured from your recording and the shape measured from the synthesized noise, 150 Hz–14 kHz, ignoring overall level.`),
      h('div', { class: 'fl-actions' },
        h('button', { class: 'btn small', onclick: () => exportSound(s) }, '⬇ Save sound file (.json)'),
        h('button', { class: 'btn small danger', onclick: () => removeSound(s) }, '🗑 Delete')));
  }

  function renderLearned() {
    const s = current();
    learnedEl.replaceChildren();
    if (!s) return;
    const a = s.analysis;
    const rows = [
      ['Sound', `${s.name} (${s.kind === 'unvoiced' ? 'unvoiced noise: no pitch needed' : 'voicing found: only the noise part is rebuilt'})`],
      ['Steady part used', `${a.segment.startSec.toFixed(2)}–${a.segment.endSec.toFixed(2)} s of ${a.timing.durationSec.toFixed(2)} s, ${a.filter.windows} short windows averaged`],
      ['Shape', F.describeShape(a.stats)],
      ['Level (separate from the shape)', `${a.loudness.rmsDb.toFixed(1)} dBFS average in the steady part, varying ±${a.loudness.spreadDb.toFixed(1)} dB`],
      ['Voicing', a.voicing.voiced ? `${Math.round(a.voicing.periodicShare * 100)} % of frames repeat${a.voicing.f0 ? ` near ${Math.round(a.voicing.f0)} Hz` : ''}: not rebuilt` : `none (${Math.round(a.voicing.periodicShare * 100)} % of frames repeat)`],
    ];
    learnedEl.append(h('dl', {}, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
    for (const w of s.warnings || []) learnedEl.append(h('p', { class: 'fl-warn' }, `⚠ ${w.text}`));
  }

  function drawShapeChart() {
    const s = current();
    const g = chart.getContext('2d');
    const W = chart.width; const H = chart.height;
    const L = 52; const R = 12; const T = 12; const B = 34;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#0b0f14'; g.fillRect(0, 0, W, H);
    const fx = (f) => L + ((W - L - R) * Math.log(f / F.ENV_LO)) / Math.log(F.ENV_HI / F.ENV_LO);
    const dyMin = -60;
    const fy = (d) => T + ((H - T - B) * (3 - Math.max(dyMin, Math.min(3, d)))) / (3 - dyMin);
    g.font = '12px system-ui, sans-serif'; g.fillStyle = '#8b98a5'; g.strokeStyle = '#1f2933'; g.lineWidth = 1;
    for (const f of [100, 200, 500, 1000, 2000, 5000, 10000, 16000]) { g.beginPath(); g.moveTo(fx(f), T); g.lineTo(fx(f), H - B); g.stroke(); g.fillText(fmtF(f), fx(f) - 14, H - B + 16); }
    for (let d = 0; d >= dyMin; d -= 10) { g.beginPath(); g.moveTo(L, fy(d)); g.lineTo(W - R, fy(d)); g.stroke(); g.fillText(`${d} dB`, 6, fy(d) + 4); }
    g.fillText('frequency', W / 2 - 24, H - 4);
    legend.replaceChildren();
    chartOpts.replaceChildren();
    if (!s) return;
    const line = (freqs, db, color, width, dash = []) => {
      g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath();
      freqs.forEach((f, i) => { const x = fx(f); const y = fy(db[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke(); g.setLineDash([]);
    };
    const a = s.analysis;
    const ev = evalOf(s);
    const items = [];
    if (st.compareWith) {
      for (const o of sounds) if (o !== s) { line(o.analysis.filter.freqs, o.analysis.filter.db, COLORS.other, 1.5, [2, 4]); items.push([COLORS.other, `other saved shape: ${o.name}`, 'dot']); }
    }
    if (a.rawDb) { line(a.filter.freqs, a.rawDb, COLORS.raw, 1); items.push([COLORS.raw, 'original, finer detail (1/12 octave)', 'solid']); }
    if (st.showEight) { line(ev.eightOutput.freqs, ev.eightOutput.db, COLORS.eight, 2, [3, 3]); items.push([COLORS.eight, 'synthesized through the 8-point filter (measured)', 'dash']); }
    line(ev.shapeOutput.freqs, ev.shapeOutput.db, COLORS.synth, 2, [8, 5]); items.push([COLORS.synth, 'synthesized with the saved shape (measured)', 'dash']);
    line(a.filter.freqs, a.filter.db, COLORS.shape, 3.5); items.push([COLORS.shape, `estimated shape of ${s.name} = saved filter`, 'solid']);
    // Peak marker
    const px = fx(a.stats.peakHz); g.fillStyle = COLORS.shape; g.beginPath(); g.arc(px, fy(0), 5, 0, 2 * Math.PI); g.fill();
    g.fillStyle = '#e6edf3';
    g.fillText(`peak ${fmtF(a.stats.peakHz)}`, Math.max(L + 4, Math.min(W - 90, px - 30)), fy(0) + 22);
    legend.append(...items.reverse().map(([c, t, k]) => h('span', { class: 'fl-leg' }, h('i', { class: `fl-sw ${k}`, style: { borderColor: c } }), t)));
    chartOpts.append(
      h('label', {}, h('input', { type: 'checkbox', checked: st.compareWith, onchange: (e) => { st.compareWith = e.target.checked; drawShapeChart(); } }), ' Show my other saved shapes'),
      h('label', {}, h('input', { type: 'checkbox', checked: st.showEight, onchange: (e) => { st.showEight = e.target.checked; drawShapeChart(); } }), ' Show the 8-point filter’s result'));
  }

  function drawLevel() {
    const s = current();
    const g = level.getContext('2d');
    const W = level.width; const H = level.height;
    const L = 52; const R = 12; const T = 8; const B = 24;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#0b0f14'; g.fillRect(0, 0, W, H);
    levelNote.textContent = '';
    if (!s) return;
    const a = s.analysis;
    const c = a.timing.contour;
    const dur = c.db.length * c.frameSec;
    const fx = (t) => L + ((W - L - R) * t) / dur;
    const fy = (d) => T + ((H - T - B) * (0 - Math.max(-80, Math.min(0, d)))) / 80;
    g.fillStyle = 'rgba(88, 209, 255, 0.15)';
    g.fillRect(fx(a.segment.startSec), T, fx(a.segment.endSec) - fx(a.segment.startSec), H - T - B);
    g.font = '12px system-ui, sans-serif'; g.fillStyle = '#8b98a5'; g.strokeStyle = '#1f2933';
    for (const d of [0, -20, -40, -60, -80]) { g.beginPath(); g.moveTo(L, fy(d)); g.lineTo(W - R, fy(d)); g.stroke(); g.fillText(`${d} dB`, 6, fy(d) + 4); }
    for (let t = 0; t <= dur; t += 0.5) g.fillText(`${t.toFixed(1)} s`, fx(t) - 10, H - 6);
    g.strokeStyle = '#e6edf3'; g.lineWidth = 1.5; g.beginPath();
    c.db.forEach((d, i) => { const x = fx((i + 0.5) * c.frameSec); const y = fy(d); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
    g.strokeStyle = COLORS.shape; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(fx(a.segment.startSec), fy(a.loudness.rmsDb)); g.lineTo(fx(a.segment.endSec), fy(a.loudness.rmsDb)); g.stroke(); g.setLineDash([]);
    levelNote.textContent = `White line: the recording’s level in 10 ms frames (saved for later syllable work; “with recorded timing” follows it). Shaded: the steady part used for the shape. Dashed: its average level, ${a.loudness.rmsDb.toFixed(1)} dBFS, which sets how loud the sustained preview is.`;
  }

  function renderAll() {
    renderRecord();
    renderList();
    renderPlayer();
    renderLearned();
    drawShapeChart();
    drawLevel();
  }

  renderAll();
  store.loadRecordings().then((r) => {
    for (const rec of r.list || []) audioById.set(rec.id, { samples: rec.samples, sampleRate: rec.sampleRate });
    st.audioLoaded = true;
    renderPlayer();
  });

  // For the automated browser checks (scripts/verify-fricative.mjs).
  window.__fricativeLab = {
    debug: () => ({
      sounds: sounds.map((s) => ({ id: s.id, name: s.name, label: s.label, kind: s.kind, sampleRate: s.sampleRate, filterDb: s.analysis.filter.db.slice(), stats: s.analysis.stats, loudness: s.analysis.loudness, hasAudio: !!audioOf(s), audioId: s.audioId })),
      selected: st.selected, filterKind: st.filterKind, result: st.result, audioLoaded: st.audioLoaded,
      playing: st.playing && st.playing.what,
      lastPlayed: st.lastPlayed && { what: st.lastPlayed.what, parts: st.lastPlayed.parts.map((p) => ({ part: p.part, length: p.samples.length, sampleRate: p.sampleRate, shape: F.measureOutput(p.samples, p.sampleRate).db, stats: F.shapeStats(F.measureOutput(p.samples, p.sampleRate)), rmsDb: 10 * Math.log10(p.samples.reduce((q, v) => q + v * v, 0) / p.samples.length + 1e-20), startsAt: p.startsAt })) },
    }),
    analyzeSamples: (arr, sr) => addRecording({ samples: Float32Array.from(arr), sampleRate: sr }),
    dropStoredAudio: () => audioById.clear(),
    contextRate: rate,
  };

  return {
    unmount() {
      stop();
      recorder.cancel();
      mic.stop();
      if (ctx) { ctx.close().catch(() => {}); ctx = null; }
      delete window.__fricativeLab;
    },
  };
}
