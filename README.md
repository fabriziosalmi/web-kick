# web-kick

A 170 BPM tekno kick, synthesized live in your browser and drawn as a vibrating plate. No samples, no build step, no dependencies: a static page.

**[Kick it now](https://fabriziosalmi.github.io/web-kick/)**

## What it does

- **A synthesized kick.** Dual-stage pitch envelope, tonal knock, noise click and beater, split-band drive at 2x oversampling (clean sub under 85 Hz, two saturation stages above it), a phase-locked sub-octave and a kick-ducked rumble comb network. It runs in an AudioWorklet, on the audio thread, so a busy page or a slow phone cannot starve it.
- **A journey that does not get boring.** A 56-bar arc (intro, groove, build, drop, break) whose build, drop and break variants, key, phrase fills and peaks rotate from cycle to cycle. The arrangement repeats every 120 cycles, about 2 h 38 min at 170 BPM. Nothing is random: a session is reproducible from the first hit.
- **The spiral.** One cycle in seven, the end of the build is thrown into a freetekno spiral: two beats through a jet flanger into a dotted-16th dub delay chopped on the 16ths, in stereo. The SPIRAL button throws one by hand.
- **Four macros, with a red zone.** THUMP, DRIVE, RUMBLE and FILTER. Past 85% (below 12% for FILTER) each runs beyond its normal range, in sound and picture. The automatic journey enters the red zone only for a short peak, one cycle in five.
- **RADIO.** One journey for everyone, locked to the clock: step n starts at 1 January 2026 UTC plus n sixteenths of 170 BPM. Every listener whose device clock is right hears the same bar. The audio thread follows the clock by stretching or shortening steps by at most 0.3%, and jumps only when it is more than 30 ms off. A link with `#radio` tunes straight in.
- **Links to a moment.** Outside RADIO the address follows the journey (`#c=37` is cycle 37); a reload or a shared link starts from the start of that cycle.
- **The plate is a pad.** A touch or click on the plate fires a kick whose pressure wave starts under the finger. Dragging plays FILTER (left to right) and DRIVE (bottom to top). A second finger throws the spiral.
- **A plate that listens.** Chladni nodal lines and sand on a plate, bent by a pressure wave from every kick, around a speaker cone and a polar oscilloscope of the real output. The cone, plate and scope change skin (paper, weave, ribs, chrome) and the morph moves on the kicks.

## Controls

| Control | Action |
|---|---|
| `Space` | Play / pause |
| `A` | Toggle AUTO (the journey drives the macros; touching a slider takes over) |
| `R` | Toggle RADIO (AUTO at 170 BPM on the shared journey; a slider, the pad drag or the tempo turns it off) |
| `S` | Throw the spiral |
| `K` | Play a kick by hand |
| Plate | Tap: a kick from that point. Drag: FILTER and DRIVE. Second finger: the spiral |
| `C` | Toggle CALM: no inverted frames, no shake, softer kick flashes (remembered per browser) |
| `Up` / `Down` | Tempo +1 / -1 BPM (with `Shift`: 5), from 120 to 200 |

## Photosensitivity

The page shows flashing light, high-contrast patterns and fast motion, which may trigger seizures in people with photosensitive epilepsy. The start screen says so before anything plays and offers **Start without flashes**, which turns on CALM: no inverted frames, no shake, no red-zone room flash, and the kick's light rises over about 60 ms instead of at once, so 16th-note rolls swell rather than flicker. CALM is on by default when the system asks for reduced motion. It reduces the risk; it has not been tested against the WCAG 2.3.1 three-flashes threshold.

## Getting started

The page uses ES modules and an AudioWorklet, so it must be served over HTTP from `localhost` or over HTTPS. Opening `index.html` from the filesystem does not work.

```sh
git clone https://github.com/fabriziosalmi/web-kick.git
cd web-kick
python3 -m http.server 8000
# then open http://localhost:8000
```

### Requirements

A browser with AudioWorklet and WebGL2: current Chrome, Edge, Firefox and Safari. Without WebGL2 the picture falls back to a plain ring that breathes with the kick; the sound is unaffected. On iOS the page asks to play through the ringer switch, as a music app does.

## How exact RADIO is

Measured in Node against the real processor: joining lands within 0.3 ms of the clock, and with the audio clock drifting 100 ppm against the wall clock for 10 minutes (60 ms if left alone) every beat stayed within 1.5 ms. In Chrome on the MacBook, 67 beats in a row were within 0.14 ms of where the browser's own output timestamp places them. What is not measured: two devices side by side. Their difference is their clocks' difference plus any output latency the browser does not report (Bluetooth headphones add 100 ms or more), so phones in one room can still be tens of ms apart.

## Performance

Measured in Chrome on a MacBook (M4 Pro, 120 Hz display, 1512x805 viewport) against the previous version:

| | before | after |
|---|---|---|
| Render passes per frame | 5 | 1 |
| Fragments per frame | 6.33 M | 2.74 M at full scale (2268x1208: the CSS size times a DPR capped at 1.5) |
| Frame rate | 120 fps, also on the idle start screen | 60 fps while playing, 30 fps idle |
| Audio DSP cost (Node, offline, 48 kHz) | | about 1% of real time |

The render scale steps down when frames run late and back up after a quiet stretch.

## Architecture

Vanilla JS, no third-party dependencies. See [README-modules.md](README-modules.md).

```
index.html                # markup, start screen, deck
styles.css                # layout and type
app.js                    # wires audio, picture and controls; the audio clock drives the frame
modules/
  kick-worklet.js         # AudioWorklet: kick voice, rumble, spiral, filter, limiter, journey
  audio.js                # context, worklet node, event queue stamped in the audio clock
  visuals.js              # one-pass WebGL2 plate renderer
  ui.js                   # controls and readouts
  pad.js                  # the plate as an XY pad
```

## License

[MIT](LICENSE) © Fabrizio Salmi

---

Made by Fab, [Space Invaders](https://soundcloud.com/spaceinvaders). Free tekno for free people.
