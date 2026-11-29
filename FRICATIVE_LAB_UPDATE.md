# Fricative Lab: record a fricative and rebuild it from its saved filter

This is step one of working through Dr. Minces's feedback. It adds a new page, **5. Fricative Lab** (`#/fricative-lab`), where a recorded "shh", "sss" or "fff" is measured, saved with its own filter, and played back as generated noise through that filter. It is a separate page on purpose, so the reconstruction can be tested on its own before it goes on the Motion Morph map. Nothing in the other apps changed except the new link in the navigation bar.

## How to use it

1. Open https://aceyq.github.io/sound-lab/#/fricative-lab (or `npm run dev` and http://localhost:5173/#/fricative-lab).
2. Under **1 · Record a steady fricative**, choose **shh** in "This is", click **🎤 Record 3 s**, allow the microphone, and hold a steady whispered "shhhh" for the whole 3 seconds.
3. Do the same with **sss**.
4. Click a sound under **2 · Saved sounds**, then **⇄ Original → Synthesized**.
5. Look at the chart: the thick blue line is the shape the app measured and saved, the green dashed line is what the synthesized noise measured. **Show my other saved shapes** draws your other sounds for comparison.

## What happens

| Step | What the app does |
|---|---|
| Steady part | Follows the level in 10 ms frames, finds the longest stretch where you were making the sound, drops 0.1 s at each end, and keeps at most the steadiest 1.5 s. |
| Frequency shape | Cuts that part into short windows (1024 samples, about 21 ms at 48 kHz, half overlapping), averages their power spectra, then smooths over a third of an octave. 48 points from 100 Hz to 16 kHz, in dB below the strongest point. |
| The saved filter | That shape is saved with the sound (in the browser, and in the optional `.fricative.json` file). |
| Playback | White noise is generated and filtered with the saved shape: every frequency of the noise is multiplied by the filter's gain there (an FFT filter on a 2.7 s loop, so it repeats without a seam). |
| Loudness | Kept apart from the shape. The steady part's average level sets how loud the rebuilt sound is. **▶ Synthesized (2 s, faded)** has 30 ms fades in and out. **▶ Synthesized with recorded timing** follows the recording's own level over time, which is saved for the later syllable work. |
| Unvoiced check | No pitch is needed. The steady part must be louder than −50 dBFS, mostly without a repeating pitch (also checked below 1.5 kHz, where a buzz hidden under hiss would show), and not just low rumble or breath. |

Retry messages: silent, too weak, too short, no steady part, pitched like a vowel or hum, and low noise (breath or room). Each one says what was measured and what to do differently.

**Voicing.** If a recording has a buzz under the hiss (like "zzz"), it is saved as **noise part only**. The page says that the shape then includes the buzz's harmonics, and that the pitch and harmonics are not rebuilt. So a "zzz" comes back as a hiss with roughly its colour, not as a buzz plus hiss. Motion Morph already has a "mixed" analysis that keeps both parts. Bringing it here would be a later step.

## Is the existing 8-point filter enough?

Before changing anything, the page fits Frequency Playground's existing 8-point filter (8 cut-only peaking bands, centres 60 Hz–9 kHz, the same fitter as Vowel filtering) to the same measured shape. Then it renders noise through both filters and measures how closely each one follows the shape (RMS difference, 150 Hz–14 kHz, ignoring overall level):

| Generated test sound | Measured shape (48 points) | Existing 8-point filter |
|---|---|---|
| shh | 0.6 dB | 8.2 dB |
| sss | 1.2 dB | 2.5 dB |
| fff | 0.4 dB | 1.5 dB |

The 8-point filter is close for "sss" and "fff" but not for "shh". Its bands can only cut, and only up to 9 kHz. Above that, and below about 300 Hz, the noise passes almost unchanged. For "shh", that puts back the high hiss that makes "sss" sound like "sss": at 14 kHz the 8-point result is over 15 dB stronger than the measured "shh" shape. So the saved filter is the measured shape. The 8-point filter stays on the page as a comparison you can listen to (**Filter used for Synthesized**).

## Checks

Automated (generated signals and a simulated microphone, not voices):

- `npm test`: 219 tests pass, 15 of them new (`test/fricative-lab.test.js`).
- `node scripts/verify-fricative.mjs http://localhost:5182/` (Playwright, headless Chromium, simulated microphone): 28 of 28 checks pass.
- `node scripts/verify.mjs` (existing apps): 36 of 36 pass. `npm run build` passes.

What still needs listening and a real microphone: whether the synthesized "shh" and "sss" sound like yours, whether the fades click on your speakers, how a real "fff" (quiet and broad) is handled, and how your own "zzz" is classified.

## Limits

- The shape is one average of the steady part. Changes in colour within a sound are not kept, only changes in level.
- The microphone and the room are part of what is measured.
- The shape is held flat below 100 Hz and above 16 kHz (and above 0.45 × the sample rate).
- Phase is not modelled: the noise is new noise with the same broad spectrum, not your recording.
