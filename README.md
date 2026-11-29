# Sound & Signals Lab: Frequency Playground and Motion Score

Two educational sound projects for DSC 180A. **Project 1, Frequency Playground:** Type frequencies and amplitudes, hear the combined sound, and see it three ways: as a waveform, as a live FFT spectrum, and as a spectrogram.

The sound is built by additive synthesis:

```
x(t) = Σ Aᵢ · sin(2π fᵢ t)
```

Every row of the table is one term with its own frequency fᵢ and amplitude Aᵢ. Unlike a harmonic-only synthesizer, the frequencies do **not** have to be multiples of a base frequency.

**Project 2, Motion Score:** a phone's motion and orientation sensors control an additive-synthesis instrument on the laptop. In the default Tilt instrument mapping, forward/back tilt sets the fundamental and sideways lean sets harmonic richness independently; the original Movement intensity mapping is still available. Sharp movements trigger notes in Accents mode. The phone opens a lightweight Controller page (via QR code) and streams sensor values to the laptop over WebRTC (PeerJS). See [Motion Score](#motion-score-project-2) below.

## AI use

This project was built with substantial help from Claude (Anthropic), used as Claude Code. I, Acelynn (Ace) Qiao, wrote the requirements for each feature from Professor Minces's assignments, made the scope and design decisions in those prompts, tested features on my own hardware and by listening where recorded, made the demo videos, and presented the work. Claude wrote the application code, tests, verification scripts and most of the documentation, ran the automated checks, and committed and published most updates. Every commit shows my Git identity, including commits Claude made on my Mac. [AI_USE.md](AI_USE.md) has, for each app and major feature, the main prompts I sent (verbatim), what Claude implemented, and how the code was tested.

## Vowel Morph and Motion Morph (capstone)

**3. Vowel Morph** (`#/vowel-morph`) records sustained vowels, analyzes each into a fundamental and 48 harmonic strengths, and blends those numbers along a slider (1D) or anywhere in a square (2D, inverse-distance weights) to synthesize one new sound. In the square, **✏️ Draw + record a take** records while you draw a curve and turns 0.2 s snippets into learned points along it, matched to the pointer by timestamp. See [VOWEL_MORPH_UPDATE.md](VOWEL_MORPH_UPDATE.md) and [CAPSTONE_MAP_UPDATE.md](CAPSTONE_MAP_UPDATE.md).

**4. Motion Morph** (`#/pose-map`, formerly Pose Sound Map) lets you teach an empty sound map your own recordings and move between them with your body. The laptop camera (MediaPipe Pose, running in the browser and served from this site) measures two joint angles. The horizontal axis is **right elbow bend** (straighter arm on the left, more bent arm on the right). The vertical axis is **left arm lift** (arm down at the bottom, arm raised at the top). Both axes are labelled and colour-matched to the joints in the mirrored preview, and a panel beside the map shows each angle in degrees with its x/y coordinate. **🎤 Add a sound** is one guided process (Record → Listen → Place → Ready): you place a sound by clicking a spot or by holding a pose after a countdown, and a recording without a clear pitch is explained with a retry. **✏️ Draw + record** places timestamp-aligned snippets along a drawn line, with preview and undo. **🧹 Clear map** empties the map but keeps your recordings, so you can place them again. Unvoiced fricatives ("sss", "shh", "fff") are kept as noise spectra and played with a noise source; between a vowel and a fricative the map plays one synthesized sound with a harmonic part and a noise part. The right elbow bend is measured from the camera picture with a depth correction for a forearm pointing toward the camera. A default movement range works straight away; **🎯 Adjust to my movement** (optional) fits it to you, and placed sounds are stored as poses, so the same pose keeps playing the same sound. The page also has contribution percentages, the f0 and harmonic graph of what the synth plays, and a Back/Next tour. See [CAPSTONE_MAP_UPDATE.md](CAPSTONE_MAP_UPDATE.md) and [AI_USE.md](AI_USE.md).

Fricatives are kept as filters: Motion Morph measures the frequency shape of the steadiest part of a "shh", "sss" or "fff" (averaged over short windows), saves it with the sound, and plays generated noise through exactly that shape, with the level saved separately. The Listen step draws the learned shape. **⚡ Syllable** in Add a sound records "pa", "ta" or "ka" and saves the burst, the breathy part and the vowel onset with their timing (draggable markers on the waveform); on the map a syllable is a one-shot that plays once when you enter its ring. **🖱 Mouse moves the marker** compares mouse and arm input at the same spot.

**5. Face Morph** (`#/face-map`) uses the same recordings, analysis and synthesizer with the face instead of the arms. MediaPipe Face Landmarker measures mouth width (x) and mouth opening (y), divided by the distance between the eye corners. **Teach**: press Space (or the button) to start and stop a recording while the expression is measured (median of the still frames), or give a silent expression an existing recording. **Play**: silent expressions blend the taught sounds, with percentages. It has a Next/Back walkthrough for teaching two expressions, a face-lost message, and an optional eyebrow raise × mouth opening pair.

## Run it locally

You need Node.js 18 or newer.

```bash
npm install
npm run dev
```

Then open **http://localhost:5173/** in Chrome, Edge, Firefox or Safari and press **Play**. Turn your volume down before the first Play; the default Master Volume is 18%.

Motion Score is at **http://localhost:5173/#/motion-score**. On `localhost`, Laptop Demo works fully, but a phone cannot open your laptop's `localhost`, so no QR code is shown. To pair a real phone, use the hosted HTTPS site, or `npm run dev:phone` (below).

Other commands:

| Command | What it does |
| --- | --- |
| `npm run dev:phone` | Dev server over HTTPS on your Wi-Fi (self-signed certificate) at `https://<laptop-IP>:5174/`, so a phone on the same network can open the controller page. Open the laptop page at that same address (not localhost) and accept the certificate warning on both devices. |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serves the production build at http://localhost:4173/ |
| `npm test` | Unit tests (Node's built-in test runner): Frequency Playground validation, normalization, repeat period and waveform; Motion Score message validation, gravity removal, jerk/accent detection, tilt and intensity mappings, calibration, Nyquist, pentatonic, and the safety rules (Panic latch, stale input, disconnect, rotation). |
| `node scripts/verify.mjs [url]` | Automated browser checks for Frequency Playground in headless Chromium against a running app. Needs Playwright (`npm i -D playwright`). Saves screenshots to `verification/`. |
| `node scripts/verify-mic.mjs [url] [insecure-url]` | Microphone section checks in headless Chromium with a **simulated** microphone (a generated 200 Hz tone with harmonics played by Chromium's fake capture device), plus simulated permission, missing-device, busy-device and unplug errors. Pass a non-localhost `http://<LAN-IP>:5173/` as the second argument to also check the insecure-page message. Does not prove a physical microphone works. |
| `node scripts/verify-vowel.mjs [url]` | Vowel Lab checks (assignment 2) with a **simulated** microphone: recording, WAV export contents, n × f0, independent sliders, exclusive playback, save/unsaved state, synthesized export vs the saved recipe, settings import, duplicate A/B, restore after refresh, cleanup. No listening test. |
| `node scripts/verify-motion.mjs [url]` | Motion Score end-to-end checks: a laptop page and a simulated phone page pair over the real PeerJS service; synthetic sensor events drive the audio. Covers mappings, accents, malformed messages, extra phones, wrong code, Panic, stale input, hidden phone, disconnect, permission denied, no sensors, Laptop Demo offline, and cleanup. Needs internet and Playwright. Synthetic events do not prove real phone hardware works. |

No backend, accounts, API keys or camera are used. The microphone is used only when you click **Enable Microphone** in Frequency Playground; it is analyzed in the browser and never uploaded. It is recorded only when you press **Record vowel** in the Vowel Lab; recordings stay in this browser (IndexedDB) until you delete them, and leave it only when you download a WAV yourself. Motion Score's pairing uses PeerJS's free public signaling server (`0.peerjs.com`); everything else is static files.

## Deploy to GitHub Pages

The build reads the sub-path from the `BASE_PATH` environment variable, so built asset URLs work at `https://<user>.github.io/<repo>/`:

```bash
BASE_PATH=/<repo-name>/ npm run build
```

Routing uses `#/frequency`, `#/motion-score` and `#/controller?session=…&code=…`, so no server rewrite rules are needed and every page works when its URL is opened directly. The phone link and QR code are generated from the page's real origin and base path, so they keep the `/<repo>/` sub-path. GitHub Pages is HTTPS, which phones require for motion sensors. GitHub Pages is static hosting only: there is no server of our own; pairing relies on the external PeerJS service.

**Status: deployed** at https://aceyq.github.io/sound-lab/ from https://github.com/aceyq/sound-lab (Motion Score: https://aceyq.github.io/sound-lab/#/motion-score). Every push to `main` redeploys. To update after editing: `git add . && git commit -m "…" && git push`.

How it was set up (for a fresh repository):

1. Create an empty repository on github.com, e.g. `sound-lab` (public, or private on a plan that allows Pages).
2. In Terminal:

   ```bash
   cd ~/Desktop/frequency-playground
   git init -b main
   git add .
   git commit -m "Sound & Signals Lab: Frequency Playground and Motion Score"
   git remote add origin https://github.com/<your-username>/sound-lab.git
   git push -u origin main
   ```

3. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Open the **Actions** tab and wait for "Deploy to GitHub Pages" to finish (re-run it if it ran before step 3).
5. Open `https://<your-username>.github.io/sound-lab/#/motion-score`.

`.github/workflows/deploy-pages.yml` installs with `npm ci` (using `package-lock.json`), runs the unit tests, builds with `BASE_PATH=/<repo-name>/` taken from the repository name, uploads `dist/` as the Pages artifact, and deploys. For a `<user>.github.io` repository, change `BASE_PATH` in the workflow to `/`. `.gitignore` excludes `node_modules/`, `dist/` and `verification/` (screenshots); no sensor data is ever stored.

## How Frequency Playground works

| Part | File | Notes |
| --- | --- | --- |
| Page router | `src/main.js` | Hash routes with query parameters. Unmounts the current page before mounting the next one: leaving either project stops its sound, closes its AudioContext, cancels its loops and (Motion Score) closes the phone connection. |
| Component validation, normalization, common base | `src/pages/frequency/state.js` | Pure functions, unit-tested. |
| Audio engine | `src/pages/frequency/audio.js` | One sine `OscillatorNode` and `GainNode` per row, then a shared normalization gain. An `AnalyserNode` reads the signal **after normalization and before Master Volume**. Master Volume then scales what you hear. |
| Waveform | `src/pages/frequency/waveform.js` | Calculated from the table with the same formula as the audio. It works before you press Play. Dense sampling plus min/max per pixel column prevents aliasing at long windows. |
| Spectrum | `src/pages/frequency/spectrum.js` | Real FFT magnitudes from the analyser, with peak detection. Dashed markers show the expected frequencies. |
| Spectrogram | `src/pages/frequency/spectrogram.js` | Successive snapshots from the same analyser. One column per 25 ms of playing time, which is measured from the audio clock rather than counted in animation frames. Keeps 10 s of history. |
| Text content | `src/pages/frequency/content.js` | Presets, guided experiments, glossary. |

Design choices worth knowing:

- **Normalization.** The factor is 1 ÷ (sum of active amplitudes) when that sum is above 1, and 1 otherwise. The peak of the mixture can never exceed that sum, so this rules out clipping. Every component gets the same factor, so their ratios stay the same.
- **Phase.** All oscillators start at the same audio-clock instant t₀ with phase 0, which matches the formula the waveform plot uses. A component that is added, or whose frequency changes during playback, gets a new oscillator. That oscillator starts a whole number of its own periods after t₀, so its phase still lines up with the formula. The old one crossfades out over about 20 ms.
- **Smoothness.** Gain and volume changes ramp smoothly (15–20 ms time constant), and Play and Stop fade over 30 ms. The engine refuses to start twice. Stopped oscillators disconnect themselves when they end.

## Frequency Playground: microphone input (assignment 1)

The **🎤 Microphone input** section at the top of Frequency Playground shows a live waveform and spectrum of the microphone. The section itself is analysis only; recording happens in the Vowel Lab (below). There is no automatic pitch detection.

| Part | File | Notes |
| --- | --- | --- |
| Capture | `src/pages/frequency/mic.js` | `MicInput`: `getUserMedia` on the Enable click, with `echoCancellation`, `noiseSuppression` and `autoGainControl` requested **off** (plain values, so a browser that cannot comply still opens the mic). Its **own** `AudioContext`, separate from the synthesizer's: `MediaStreamSource → waveAnalyser` (fftSize 32768, time-domain samples) and `→ specAnalyser` (selectable FFT, smoothing 0.5). Nothing connects to `destination`, so the mic is never heard. `stop()` stops every media track (releases the device), disconnects the 3 nodes and closes the context. A Stop during the permission prompt releases the stream as soon as it arrives. Track `ended` (unplugged) becomes an error. |
| Pure helpers | `src/pages/frequency/mic-analysis.js` | Window length in samples, trigger ("Steady display"), RMS/peak in dBFS, auto-fit scale, bin spacing, applied-settings report, error messages. Work on plain `Float32Array`s, so a later stage can run them on recorded samples. |
| Plots | `src/pages/frequency/mic-plots.js` | Orange traces = microphone. The waveform draws exactly `round(window × sampleRate)` consecutive samples across the plot width (min/max per pixel column when there are more samples than pixels). The spectrum takes the max of the bins in each pixel column, so a narrow peak is never skipped. |
| UI | `src/pages/frequency/mic-section.js` | Controls, status, level meter, Freeze View, explanations. Drawing happens in the page's existing animation loop (no extra loop). |

Design choices:

- **Time windows** 10/20/50/100/200 ms. The label is the number of samples actually drawn ÷ the context's sample rate (shown under the plot). *Steady display* only chooses the starting sample (an upward zero crossing within the previous 25 ms), like an oscilloscope trigger.
- **Vertical scale** is relative digital amplitude (±1 = digital full scale), not sound pressure. Auto-fit grows immediately and shrinks after 1.5 s; the current scale is always printed.
- **Spectrum** default 0–5000 Hz, FFT 4096 (≈ 85–93 ms window, ≈ 10.8–11.7 Hz bin spacing at 44.1/48 kHz), level in dB relative to digital full scale. Bin spacing is always `ctx.sampleRate ÷ fftSize` from the microphone's own context. Peaks are labelled neutrally ("frequency peak"), never "fundamental" or "harmonic".
- **Freeze View** copies the current sample buffer and spectrum; the microphone keeps capturing and the level meter stays live. Changing time window or frequency range while frozen re-draws the frozen data.
- **Synth vs mic.** Enabling the microphone stops synthesized playback (it does not restart by itself). If you press Play while the mic listens, a warning says the speakers may leak into the microphone.
- **Applied settings** come from `track.getSettings()`. A feature is reported "off" only when the browser says so; otherwise "not reported" or "ON".
- **Assignment 2** records by connecting `src/pages/frequency/recorder.js` to `mic.source`, without changing these plots.

Manual checks that need a **physical microphone** (not covered by the automated, simulated checks): the browser permission prompt and the recording indicator turning off after Stop; real denial ("Block") and re-allowing in site settings; what your browser reports for echo cancellation / noise suppression / auto gain; level-meter response to your voice; a sustained "ah" showing regularly spaced peaks; unplugging a USB/Bluetooth mic while listening; Safari and Firefox behaviour.

## Frequency Playground: Vowel Lab (assignment 2)

A second mode of Frequency Playground (**Mode → 🗣 Vowel Lab**, or `#/frequency?mode=vowel`; the last mode is remembered). Manual frequencies mode is unchanged. Workflow: record → inspect → set the fundamental → adjust harmonics → compare → save → repeat at another pitch. The app never estimates f0, fits amplitudes, or supplies vowel presets; the starting recipe is neutral 1/n.

| Part | File | Notes |
| --- | --- | --- |
| Pure logic | `src/pages/frequency/vowel-model.js` | Harmonic rows (n × f0, Nyquist exclusion), recipe peak and output gain, rendering, FFT + Welch spectrum of stored samples, experiment records, duplicate A/B, settings JSON. Unit-tested (`test/vowel.test.js`). |
| WAV | `src/pages/frequency/wav.js` | Export: 16-bit PCM mono. Import: PCM 8/16/24/32 and float WAV. |
| Recorder | `src/pages/frequency/recorder.js` | AudioWorklet (ScriptProcessor fallback) on the microphone's own context; raw Float32 samples, no compression. Reaches the destination only through a gain of exactly 0 (some browsers only run nodes that lead to the output). Released after every take. |
| Playback | `src/pages/frequency/vowel-audio.js` | Own AudioContext. Reference tone, original playback, and an oscillator bank (one sine per harmonic, phase 0, smoothed gain/frequency changes). Only one sound at a time. |
| Storage | `src/pages/frequency/vowel-store.js` | Experiments in localStorage, recordings in IndexedDB. Both are local to this browser and can be cleared by it; download files to keep them. |
| Plots / UI | `vowel-plots.js`, `vowel-lab.js` | Overview with draggable analysis segment, zoomed waveform with A/B time cursors and 1/f0 marks, spectra with n × f0 marks and a pinned cursor, harmonic sliders (linear or dB), comparison, notes, downloads, duplicate A/B. |

Design choices: up to **48 harmonics** (default 32): at f0 ≈ 100 Hz that reaches 4.8 kHz, covering the main vowel resonances, while the slider list stays usable. Synthesized sound is peak-normalized to 0.5 (−6 dBFS) for playback and export alike; "Match peak levels" scales the original's peak to the same value. Spectra use the same FFT size, Hann window and 50 % overlap averaging for both curves and are each shown relative to their own strongest peak. Downloads use the last **saved** version of an experiment.

Manual checks that need real hardware and ears: recording your own voice; whether the reference tone is comfortable on your speakers; whether the synthesized vowel is recognizable; Safari/Firefox recording (the automated checks use Chromium only).

## Frequency Playground: Vowel filtering (assignment 4)

Inside Vowel Lab (or via **🎚 Vowel filtering** in the Mode bar): start from the fundamental and every harmonic at amplitude 1, then shape vowels with a real filter (8 draggable cut-only Web Audio peaking filters). Load approximate A/E/I/O/U examples, or press **Match filter to recording** to fit the filter to a recorded vowel. Filter experiments are saved separately from the other experiments. See [FILTER_VOWEL_UPDATE.md](FILTER_VOWEL_UPDATE.md) for the approach, test results, instructions and sources; `node scripts/verify-filter.mjs` runs the browser checks.

## Frequency Playground: noise and fricatives

The Vowel filtering section has a **Noise source** panel (noise level, harmonic level, and an option for the harmonics to skip the filter) and a fourth workflow, **Noise and fricatives**, with editable starting points for shh, fff, jjj and sss and a small estimate of the filter from a recording. Noise is off by default, so vowels sound as before. See [NOISE_FRICATIVE_UPDATE.md](NOISE_FRICATIVE_UPDATE.md); `node scripts/verify-noise.mjs` runs the browser checks.

## Frequency Playground known limitations

- **Phase alignment is approximate** at the level of single audio samples. Browsers schedule start times to roughly one sample (about 0.02 ms at 48 kHz). For high frequencies that can shift a component's phase slightly, which changes the exact waveform shape a little but not the spectrum peaks. The waveform plot is a calculation from the table. It is not a live oscilloscope trace of the speaker output.
- **FFT resolution is limited.** Bin spacing is the sample rate ÷ FFT size, about 5.4–5.9 Hz at the default 8192. Components closer than about 3 bins can merge into one peak, and every peak spreads into neighbouring bins (Blackman window). Measured peak heights in dB depend on the browser's windowing and are relative, not calibrated loudness.
- **Changing a frequency during playback** crossfades over about 20–70 ms, which can produce a brief soft click or blur in the spectrogram. Loading a preset replaces every oscillator at once.
- **Perceived loudness, pitch and timbre are not measured.** The app reports numbers, such as frequencies, amplitudes and normalization, but not how something sounds. That depends on the listener, the speakers and the volume.
- **The frequency range is limited** to 20–10,000 Hz, and always below the device's Nyquist frequency (half its sample rate, shown in the app). Laptop speakers reproduce frequencies below about 150 Hz poorly, so use headphones for the 100 Hz examples.
- **The spectrogram advances only while sound is playing.** White vertical lines mark Stop and Play. If the browser tab is hidden, the missing time shows as dark gray "no data" columns.

## Motion Score (Project 2)

| Part | File | Notes |
| --- | --- | --- |
| Laptop Performance page | `src/pages/motion-score/index.js` | Setup checklist, Play area with inline ⓘ explanations and ? buttons, diagnostics, Laptop Demo, Presentation Mode, spotlight Demo Guide (`src/lib/tour.js`). A 50 Hz control loop applies the instrument to the audio; drawing runs on animation frames. |
| Phone Controller page | `src/pages/motion-score/controller.js` | Enable Sensors (feature-detects `requestPermission` and calls both in the same tap), Calibrate, Arm/Disarm, Emergency Mute, Wake Lock where available. Sends a sample only when new sensor readings arrived, ≈25 per second. |
| Connection | `src/pages/motion-score/connection.js` | PeerJS 1.5.5. Laptop listens on a random session ID; phone sends a `hello` with the 6-character pairing code; one phone at a time; 12 s / 15 s timeouts; 1 s heartbeats, 4 s silence = lost; outgoing messages are dropped rather than queued when the channel backs up. ICE: PeerJS defaults (Google STUN + PeerJS public TURN); no TURN server of our own. |
| Message validation | `src/pages/motion-score/protocol.js` | Every incoming message is type- and range-checked; unknown fields are dropped; malformed messages are counted and ignored. |
| Sensor processing (phone) | `src/pages/motion-score/sensors.js` | Gravity-free acceleration (or gravity estimated with a 0.5 s low-pass filter), magnitude smoothed over 0.12 s; jerk (m/s³) peak per message; tilt = `beta`, wrapped to ±180°; up vector from beta/gamma (null when orientation is unavailable). Glitches above 100 m/s² are ignored; gaps over 0.25 s reset the filters. |
| Mappings | `src/pages/motion-score/mapping.js` | Orientation-relative gestures from the phone's "up" vector (`upVector`, `relativeGestures`), holding-position check (`holdCheck`), sideways lean → richness with dead zone, symmetric (`leanToRichness`) → overlapping per-harmonic fades (`richnessWeights`), peak normalization (`harmonicMix`); tilt ±35° → 110–880 Hz (log), A minor pentatonic with hysteresis, intensity → 1–12 components with hysteresis, accent detector (threshold, half-threshold re-arm, 300 ms cooldown, reset on gaps), calibration (circular mean, noise percentile). |
| Safety rules | `src/pages/motion-score/instrument.js` | Mapping selector, Steady sustain / Movement expression, pitch lock (overrides tilt and Pentatonic). Sound only when audio is on, not panicked, armed, input fresh (≤ 0.5 s, laptop clock), phone connected and visible. 3 s without data, disconnect, hidden phone, rotation or source switch → disarm. Panic latches until Start Audio. |
| Audio | `src/pages/motion-score/synth.js` | 12 sine oscillators at n × f0, all started together at phase 0 and kept running until Stop/Panic (pitch changes are the same ramp scaled by n, so phases stay locked). Per-harmonic gains glide (≈40 ms) to `harmonicMix()`: weight × 1/n, times one peak-normalization factor so the summed wave peaks at 1. Expression gain → Master Volume → Mute → `AnalyserNode` (measurement point) → output. Accents: 15 ms attack, decay forced to 0 at 450 ms, retrigger. |
| Visuals | `src/pages/motion-score/viz.js` | Movement Score (10 s, laptop-time axis). The spectrogram and spectrum reuse Project 1's views. |

**Verified automatically** (`npm test`, `node scripts/verify-motion.mjs`, `node scripts/verify.mjs`): see the final report in the project thread. **Not verified:** a real phone's sensors and browser, listening tests, Zoom.
