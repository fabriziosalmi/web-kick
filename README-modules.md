# web-kick: how the code is laid out

```
index.html            markup: canvas, header, deck, start screen, the invader and heart symbols
styles.css            layout, type, sliders and their red zones
app.js                App: the frame loop, events from the audio thread, controls
modules/
  kick-worklet.js     everything that makes sound (audio thread)
  audio.js            KickEngine: the main-thread side of the audio
  visuals.js          Visuals: the WebGL2 renderer
  ui.js               Ui: DOM controls and readouts
```

## The clock

The audio thread is the clock. The worklet runs the sequencer sample by sample and posts every hit, beat and spiral throw with the sample frame it happened on. `KickEngine` stamps each event with `frame / sampleRate` and keeps them in a queue. Every frame, `App.tick` asks the engine which context time is leaving the speakers now (`getOutputTimestamp`, falling back to `currentTime` minus the output latency) and takes the events up to that time. The picture therefore shows a kick when it is heard, not when it was computed.

## kick-worklet.js

- `KickVoice`: the kick, after `KickVoice` in oldschoolbox. Parameters are latched per hit; drive is read per sample.
- `Rumble`: four comb taps (the last one a 1/16 note), a 190 Hz low-pass, a 34 Hz high-pass, ducked by each hit.
- `Spiral`: the freetekno throw, after `SpiralFx` in oldschoolbox. Two beats of the kick through a 300 Hz high-pass, a tempo-synced jet flanger (L and R apart) and grit, into a dotted-16th dub delay chopped on the 16ths. The only source of stereo.
- `SvfLowpass`: Zavalishin TPT state-variable low-pass with per-sample coefficients and a soft-saturated band-pass state.
- `Limiter`: stereo-linked peak limiter, 0.5 ms attack, 80 ms release, before a soft clipper.
- `journey(bar, step)`: a pure function from position to macros, hit, velocity and pitch. The 56-bar arc and its rotating variants live here.
- `voiceParams` and `push`: macro values to voice parameters, and the red-zone mapping above 0.85.
- `WebKickProcessor`: the processor. Registered as `webkick` only when `registerProcessor` exists, so the file can also be imported on the main thread (for `voiceParams`) and in Node for offline tests.

## visuals.js

One full-screen fragment shader, no framebuffers. `--cone` and `--lift` are written to `<html>` from the canvas size so the start button sits exactly on the drawn cone; on the start screen the cone sits `START_LIFT` of the height below centre and rises to the centre once playing. Inputs are analytic: hit ages and velocities, the smoothed macros, the Chladni mode pair being morphed, the skin pair being morphed, the spiral envelope, and 256 bytes of the output waveform taken from a rising zero crossing. `adapt()` steps the render scale between 1, 0.8, 0.66 and 0.5.

## CALM

`App.calm` (stored as `webkick.calm` in localStorage, default from `prefers-reduced-motion`) sets the shader's `uMotion` to 0, which removes shake, sand jitter and the red-zone room flash and halves the kick's line flash; it also disables inverted frames and smooths the kick envelope with a 60 ms rise.

## Messages

| Direction | Message |
|---|---|
| main to worklet | `run {on}`, `auto {on}`, `bpm {bpm}`, `macros {thump, drive, rumble, filter}`, `spiral` |
| worklet to main | `hit {frame, vel, decay, tune}`, `beat {frame, bar, beat, section, progress, cycle, macros, tune}`, `spiral {frame, beats}` |

## Testing the DSP offline

`kick-worklet.js` runs in Node with three stubs: a global `sampleRate`, an `AudioWorkletProcessor` base class with a `port`, and no `registerProcessor`. Instantiate `WebKickProcessor`, send it messages with `onMessage`, and call `process([], [[L, R]])` with 128-sample buffers.
