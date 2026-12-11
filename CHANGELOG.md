# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [2.0.0] - Unreleased

### Changed
- The project is called web-kick. New look: a monochrome vibrating plate with
  one signal colour, JetBrains Mono on a hairline grid, a pixel invader.
- The kick is synthesized in an AudioWorklet instead of looping an mp3 through
  randomly re-modulated nodes. The voice follows KickVoice in oldschoolbox; the
  THUMP macro follows TurboKick in mixi.
- The picture is one WebGL2 pass instead of five (scene, bright pass, four
  blur passes, composite), runs at 60 fps while playing and 30 fps idle, and
  is driven by hit times from the audio thread instead of an FFT.
- Phones get a larger audio buffer, and iOS plays through the ringer switch.

### Added
- A 56-bar journey with rotating build, drop and break variants, phrase fills
  and key changes; it repeats every 120 cycles (about 2 h 38 min).
- Four macros (THUMP, DRIVE, RUMBLE, FILTER) with a red zone, AUTO, and a
  tempo stepper (120 to 200 BPM).
- The spiral: a freetekno throw after SpiralFx in oldschoolbox, in stereo.
  Automatic one cycle in seven, or by hand with SPIRAL or `S`.
- Skins for cone, plate and scope (paper, weave, ribs, chrome), morphing on
  the kicks.
- Master low-pass with per-sample coefficients and saturated resonance, and a
  stereo-linked peak limiter.
- A photosensitivity warning at the top of the start screen, a "Start without
  flashes" button and a CALM toggle (on by default with reduced motion).
- RADIO: one journey for everyone, locked to the UTC clock at 170 BPM, with
  `R` and `#radio` links. Outside RADIO the address follows the cycle (`#c=37`).
- The plate is an XY pad: a tap plays a kick whose wave starts under the
  finger, a drag plays FILTER and DRIVE, a second finger throws the spiral.

### Removed
- `kick.mp3`, the effects chain, the FFT analysis, the Canvas 2D renderer, the
  VJ keys, `script-legacy.js` and the Orbitron font.

## [1.0.6] — 2026-07-19

### Added
- Deterministic multi-impact intro: on first play, an audio-independent
  choreography of accelerating impacts (flash · expanding shockwave ring ·
  RGB strobe · fisheye punch) builds into a drop at ~2.9s. Always identical.
- Expanding shockwave-ring primitive (reused by the intro and hard hits).
- Intelligent fisheye lens distortion — sharp central focus, twisted radials,
  zoom pump. Auto-engages only on sustained-energy drops/builds and the
  hardest kicks. Toggle with key `6`.

### Removed
- Beat-synced word typography (visual direction change).

## [1.0.5] — 2026-07-19

### Added
- New `GLRenderer`: full-screen WebGL2 fragment-shader engine reusing the
  existing audio analysis, with automatic Canvas 2D fallback.
- Feedback tunnel (ping-pong FBO), kaleidoscope, radial spectrum, moiré grids.
- Acid mode: real SDF raymarched tunnel (key `2`).
- Radial laser beams gated to the click band (key `4`).
- Palette-lock: hard recolor every 16 beats (keys `P` / `0`).
- Datamosh block glitch (key `3`), RGB strobe on strong kicks (key `5`).
- Multi-pass bloom, chromatic aberration, scanlines, grain, filmic tonemap.
- Live VJ keyboard controls with on-screen status readout.
- Adaptive render-scale quality.

## [1.0.0] — [1.0.4]

- Initial releases: modular architecture, Web Audio effects chain
  (dynamic low-pass, waveshaper distortion, LFO low-shelf EQ, feedback delay,
  compressor), real-time audio analysis, and the original Canvas 2D VFX.

[1.0.6]: https://github.com/fabriziosalmi/web-kick/releases/tag/v1.0.6
[1.0.5]: https://github.com/fabriziosalmi/web-kick/releases/tag/v1.0.5
