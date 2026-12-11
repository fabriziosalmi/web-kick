/**
 * web-kick: wires the audio engine, the plate renderer and the controls.
 *
 * The audio thread is the clock. It posts every hit and beat with its sample
 * frame; this loop shows each one when the output timestamp says it is heard.
 *
 * The address says where the journey is: #c=37 starts at cycle 37 (and follows
 * the session as it plays), #radio tunes in to the shared, clock-locked journey.
 */

import { KickEngine } from './modules/audio.js';
import { Visuals, MAX_WAVES, LOOKS, START_LIFT } from './modules/visuals.js';
import { Ui, MACROS } from './modules/ui.js';
import { Pad } from './modules/pad.js';
import { RADIO_BPM, CYCLE_STEPS, radioPosition } from './modules/kick-worklet.js';

// Chladni mode pairs (n, m) per section: higher numbers, denser plate.
const MODES = {
    READY: [1, 3], INTRO: [1, 3], GROOVE: [2, 5], BUILD: [3, 7],
    DROP: [4, 9], PEAK: [5, 11], BREAK: [1, 4], HOLD: [2, 5],
};
// Which look (PAPER, WEAVE, RIBS, CHROME) each section starts from; the cycle
// number rotates it, so the same section changes skin from one pass to the next.
const SECTION_LOOK = { INTRO: 0, GROOVE: 1, BUILD: 2, DROP: 3, PEAK: 3, BREAK: 0 };
// The build tightens the plate as it rises.
const BUILD_MODES = [
    { until: 0.5, nm: [3, 7] },
    { until: 0.875, nm: [5, 8] },
    { until: Infinity, nm: [6, 11] },
];
const ACCENT = [1.0, 0.302, 0.102];        // #ff4d1a
const BPM_MIN = 120, BPM_MAX = 200;
const MAX_CYCLE = 9999999;

/** { radio, cycle } from the address: #radio, or #c=N. */
function readHash() {
    const h = location.hash.slice(1);
    if (h === 'radio') return { radio: true, cycle: 0 };
    const m = /^c=(\d{1,7})$/.exec(h);
    return { radio: false, cycle: m ? Math.min(MAX_CYCLE, Number(m[1])) : 0 };
}

class App {
    constructor() {
        this.engine = new KickEngine();
        this.visuals = new Visuals(document.getElementById('stage'));
        this.pulse = document.getElementById('pulse');
        if (!this.visuals.ok) document.body.classList.add('no-gl');
        // CALM: no inverted frames, no shake, softened kick flashes. On when the
        // system asks for reduced motion, or when chosen; remembered per browser.
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        let saved = null;
        try { saved = localStorage.getItem('webkick.calm'); } catch { /* storage blocked */ }
        this.calm = saved === null ? reduced : saved === '1';
        this.kickShown = 0;

        this.auto = true;
        const at = readHash();
        this.radio = at.radio;
        this.cycle = at.cycle;                   // where a (re)start begins, outside RADIO
        this.bpm = RADIO_BPM;
        this.macros = { thump: 0.48, drive: 0.35, rumble: 0.3, filter: 1 };
        this.shown = { ...this.macros };         // smoothed copy the picture uses
        this.hits = [];
        this.section = 'READY';
        this.modeKey = '';
        this.modeA = [1, 3]; this.modeB = [1, 3]; this.modeMix = 1;
        this.invertUntil = 0;
        this.idle = 1;
        this.skinA = 0; this.skinB = 0; this.skinMix = 1;
        this.spiralAt = -1; this.spiralHold = 0; this.spiralShown = false;
        this.idleLookAt = 0;

        this.ages = new Float32Array(MAX_WAVES).fill(-1);
        this.vels = new Float32Array(MAX_WAVES);
        this.origs = new Float32Array(MAX_WAVES * 2);
        this.padShown = [0, 0, 0, 0];             // x, y, touch ring, crosshair
        this.scopeBytes = new Uint8Array(256);
        this.flat = new Uint8Array(256).fill(128);
        this.frame = {
            time: 0, kick: 0, drive: 0, rumble: 0, filter: 1, thump: 0.5, idle: 1, invert: 0, motion: 1,
            modeA: this.modeA, modeB: this.modeB, modeMix: 1, skinA: 0, skinB: 0, skinMix: 1, spiral: 0, lift: START_LIFT, accent: ACCENT, ages: this.ages, vels: this.vels,
            origs: this.origs, pad: this.padShown,
        };
        this.nextDraw = 0;
        this.lastRaf = 0;
        // The display's frame interval: the lowest median of 60 rAF intervals seen
        // so far. A busy stretch raises a median, so the minimum stays honest; a
        // phone in low-power mode (30 fps) reads as 33 ms and is not "slow".
        this.refresh = 1000 / 60;
        this.rafDeltas = [];

        this.ui = new Ui({
            onStart: () => this.start(),
            onToggle: () => this.toggle(),
            onAuto: () => this.setAuto(!this.auto),
            onBpm: (d) => this.setBpm(this.bpm + d),
            onMacro: (k, v) => this.setMacro(k, v),
            onStartCalm: () => { this.setCalm(true); this.start(); },
            onCalm: () => this.setCalm(!this.calm),
            onSpiral: () => this.throwSpiral(),
            onRadio: () => this.setRadio(!this.radio),
            onKick: () => this.padHit(null),
        });
        this.pad = new Pad(document.getElementById('stage'), {
            enabled: () => this.engine.running && document.body.classList.contains('started'),
            onHit: (x, y) => this.padHit(this.visuals.toPlate(x, y, this.frame.lift)),
            onXY: (filter, drive) => this.setMacros({ filter, drive }),
            onSpiral: () => this.throwSpiral(),
        });
        this.ui.setMacros(this.macros);
        this.ui.setBpm(this.bpm);
        this.ui.setCalm(this.calm);
        this.ui.setRadio(this.radio);
        // RADIO: tell the audio thread, four times a second, which step of the
        // shared journey each context frame should play. A timer, not the frame
        // loop, so a hidden tab keeps its lock.
        setInterval(() => this.sendClock(), 250);
        if (!KickEngine.supported()) {
            this.ui.setStartError('This browser cannot run the synth (AudioWorklet over HTTPS is required).');
            this.ui.setStartBusy(true);
        }

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                this.engine.recover();
                this.visuals.resetTiming();
                this.lastRaf = 0;
                this.rafDeltas.length = 0;
            }
        });
        window.addEventListener('resize', () => this.visuals.resize());
        requestAnimationFrame((t) => this.tick(t));
    }

    // ── Controls ─────────────────────────────────────────────

    async start() {
        this.ui.setStartBusy(true);
        try {
            await this.play();
            this.ui.setStarted();
        } catch (err) {
            console.error(err);
            this.ui.setStartError('Audio could not start: ' + (err && err.message ? err.message : err));
        } finally {
            this.ui.setStartBusy(false);
        }
    }

    async play() {
        // Settings go before 'run' so the first hit already uses them. In RADIO
        // the audio thread joins the shared journey where the clock says it is.
        this.engine.clearOffsets();
        await this.engine.start(() => [
            { type: 'bpm', bpm: this.bpm },
            { type: 'auto', on: this.auto },
            { type: 'macros', ...this.macros },
            { type: 'radio', on: this.radio },
            ...(this.radio ? [this.clockMessage()].filter(Boolean) : []),
        ], this.radio ? 0 : this.cycle * CYCLE_STEPS);
        this.hits.length = 0;
        this.ui.setPlaying(true);
        this.writeHash();
    }

    /** { type: 'clock', frame, pos }: the radio step that a context frame plays. */
    clockMessage() {
        const ctx = this.engine.ctx;
        const offset = this.engine.wallOffset();
        if (!ctx || offset === null) return null;
        const frame = Math.round(ctx.currentTime * ctx.sampleRate);
        return { type: 'clock', frame, pos: radioPosition(offset + frame / ctx.sampleRate * 1000) };
    }

    sendClock() {
        if (!this.radio || !this.engine.running) return;
        const m = this.clockMessage();
        if (m) this.engine.post(m);
    }

    /** RADIO on: AUTO at 170 BPM, on the shared journey. Taking a control back turns it off. */
    setRadio(on) {
        if (on === this.radio) return;
        this.radio = on;
        if (on) {
            if (!this.auto) this.setAuto(true);
            this.setBpm(RADIO_BPM);
            this.engine.clearOffsets();
            const m = this.clockMessage();
            if (m) this.engine.post(m);
        }
        // Leaving the radio, the address keeps the cycle that was on air.
        if (!on && this.heardCycle !== undefined) this.cycle = Math.min(MAX_CYCLE, this.heardCycle);
        this.engine.post({ type: 'radio', on });
        this.ui.setRadio(on);
        this.writeHash();
    }

    /** Keep the address in step: #radio, or the cycle a reload would start from. */
    writeHash() {
        const hash = this.radio ? '#radio' : '#c=' + this.cycle;
        if (location.hash !== hash) history.replaceState(null, '', hash);
    }

    throwSpiral() {
        if (this.engine.running) this.engine.post({ type: 'spiral' });
    }

    /** A hit played by hand; xy is where on the plate (null: the centre). */
    padHit(xy) {
        if (!this.engine.running) return;
        const m = { type: 'hit', vel: 1 };
        if (xy) { m.x = xy[0]; m.y = xy[1]; }
        this.engine.post(m);
    }

    toggle() {
        if (!document.body.classList.contains('started')) { this.start(); return; }
        if (this.engine.running) {
            this.engine.stop();
            this.ui.setPlaying(false);
            this.hits.length = 0;
        } else {
            this.play().catch((err) => console.error(err));
        }
    }

    setCalm(on) {
        this.calm = on;
        try { localStorage.setItem('webkick.calm', on ? '1' : '0'); } catch { /* storage blocked */ }
        this.ui.setCalm(on);
    }

    setAuto(on) {
        if (!on && this.radio) this.setRadio(false);
        this.auto = on;
        this.engine.post({ type: 'auto', on });
        if (!on) this.engine.post({ type: 'macros', ...this.macros });
        this.ui.setAuto(on);
    }

    setBpm(bpm) {
        this.bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(bpm)));
        if (this.radio && this.bpm !== RADIO_BPM) this.setRadio(false);
        this.engine.post({ type: 'bpm', bpm: this.bpm });
        this.ui.setBpm(this.bpm);
    }

    setMacro(k, v) {
        this.setMacros({ [k]: v });
    }

    setMacros(values) {
        if (this.auto) this.setAuto(false);
        Object.assign(this.macros, values);
        this.engine.post({ type: 'macros', ...values });
        this.ui.setMacros(this.macros);
    }

    // ── Events from the audio thread, in audible order ───────

    onEvent(ev) {
        if (ev.type === 'hit') {
            this.hits.push(ev);
            if (this.hits.length > MAX_WAVES) this.hits.shift();
            if (ev.vel > 0.7) this.ui.flashIcon();
            return;
        }
        if (ev.type === 'spiral') {
            this.spiralAt = ev.time;
            this.spiralHold = ev.beats * 60 / this.bpm;
            return;
        }
        // beat
        if (ev.section === 'DROP' && this.section === 'BUILD') this.invertUntil = ev.time + 0.11;
        // In the red zone, or at a peak, each bar opens with a short inverted frame.
        if (ev.beat === 0 && (this.macros.drive > 0.94 || ev.section === 'PEAK')) this.invertUntil = ev.time + 0.06;
        this.section = ev.section;
        if (this.auto) this.heardCycle = ev.cycle;
        if (this.auto && !this.radio && ev.cycle !== this.cycle) {
            this.cycle = Math.min(MAX_CYCLE, ev.cycle);
            this.writeHash();
        }
        if (this.auto) {
            for (const k of MACROS) this.macros[k] = ev.macros[k];
            this.ui.setMacros(this.macros, ev.tune);
        }
        this.setMode(ev);
        const look = ev.section === 'HOLD'
            ? Math.floor(ev.bar / 8) % LOOKS.length
            : (SECTION_LOOK[ev.section] + ev.cycle) % LOOKS.length;
        this.setLook(look);
    }

    /** Start morphing to another look; the morph itself advances on the kicks. */
    setLook(look) {
        if (look === this.skinB) return;
        this.skinA = this.skinMix > 0.5 ? this.skinB : this.skinA;
        this.skinB = look;
        this.skinMix = 0;
    }

    /** Crossfade the plate to the mode of this section. */
    setMode(ev) {
        let nm = MODES[ev.section] || MODES.HOLD;
        if (ev.section === 'BUILD') nm = BUILD_MODES.find((b) => ev.progress < b.until).nm;
        const shift = ev.section === 'HOLD' ? 0 : ev.cycle % 3;
        const key = nm[0] + ',' + (nm[1] + shift);
        if (key === this.modeKey) return;
        this.modeKey = key;
        const from = this.modeMix > 0.5 ? this.modeB : this.modeA;
        this.modeA[0] = from[0]; this.modeA[1] = from[1];
        this.modeB[0] = nm[0]; this.modeB[1] = nm[1] + shift;
        this.modeMix = 0;
    }

    // ── Frame loop ───────────────────────────────────────────

    tick(ts) {
        requestAnimationFrame((t) => this.tick(t));
        if (this.lastRaf) {
            this.rafDeltas.push(ts - this.lastRaf);
            if (this.rafDeltas.length === 60) {
                const median = this.rafDeltas.sort((a, b) => a - b)[30];
                if (!this.refreshSeen || median < this.refresh) this.refresh = median;
                this.refreshSeen = true;
                this.rafDeltas.length = 0;
            }
        }
        this.lastRaf = ts;

        const playing = this.engine.running;
        // 60 fps while playing (half the work on a 120 Hz screen), 30 fps on the idle plate.
        const interval = playing ? 1000 / 60 : 1000 / 30;
        if (ts < this.nextDraw - 1) return;
        if (ts - this.nextDraw > interval) this.nextDraw = ts;
        this.nextDraw += interval;
        const dt = Math.min(0.1, interval / 1000);

        const f = this.frame;
        let kick = 0;
        if (playing) {
            const t = this.engine.now();
            this.engine.drain(t, (ev) => this.onEvent(ev));
            const n = this.hits.length;
            for (let i = 0; i < MAX_WAVES; i++) {
                const h = this.hits[n - 1 - i];
                this.ages[i] = h ? t - h.time : -1;
                this.vels[i] = h ? h.vel : 0;
                this.origs[i * 2] = h && h.x !== undefined ? h.x : 0;
                this.origs[i * 2 + 1] = h && h.y !== undefined ? h.y : 0;
            }
            const last = this.hits[n - 1];
            if (last) kick = last.vel * Math.exp(-(t - last.time) / (0.05 + last.decay * 0.22));
            f.invert = !this.calm && t < this.invertUntil ? 1 : 0;
            // Spiral: in over 0.2 s, held while the throw captures, then a long tail.
            const age = this.spiralAt < 0 ? -1 : t - this.spiralAt;
            if (age < 0) f.spiral = 0;
            else if (age < this.spiralHold) f.spiral = Math.min(1, age / 0.2);
            else f.spiral = Math.exp(-(age - this.spiralHold) / 1.4);
        } else {
            this.ages.fill(-1);
            f.invert = 0;
            f.spiral *= 0.9;
        }

        const k = 1 - Math.exp(-dt / 0.12);
        for (const m of MACROS) this.shown[m] += k * (this.macros[m] - this.shown[m]);
        this.idle += (1 - Math.exp(-dt / 0.4)) * ((playing ? 0 : 1) - this.idle);
        this.modeMix = Math.min(1, this.modeMix + dt / 0.7);
        // The skin morph moves on transients: each kick pushes it forward, with a
        // slow drift underneath so sparse breaks still get there.
        this.skinMix = Math.min(1, this.skinMix + dt * (0.25 + kick * 2.5));
        if (!playing && ts - this.idleLookAt > 8000) {
            this.idleLookAt = ts;
            this.setLook((this.skinB + 1) % LOOKS.length);
        }
        if (!playing && this.modeMix >= 1) {
            // Idle plate: drift slowly between two quiet modes.
            const s = (Math.sin(ts / 4000) + 1) / 2;
            this.modeA[0] = 1; this.modeA[1] = 3; this.modeB[0] = 2; this.modeB[1] = 3;
            f.modeMix = s * s * (3 - 2 * s);
            this.modeKey = '';
        } else {
            f.modeMix = this.modeMix * this.modeMix * (3 - 2 * this.modeMix);
        }

        // XY pad: the ring follows the finger at once and fades over 0.3 s after
        // it lifts; the crosshair shows only while it drags.
        const pad = this.padShown;
        if (this.pad.active) {
            const xy = this.visuals.toPlate(this.pad.x, this.pad.y, f.lift);
            pad[0] = xy[0]; pad[1] = xy[1];
        }
        const kp = 1 - Math.exp(-dt / (this.pad.active ? 0.03 : 0.3));
        pad[2] += kp * ((this.pad.active ? 1 : 0) - pad[2]);
        pad[3] += kp * ((this.pad.dragging ? 1 : 0) - pad[3]);

        f.skinA = this.skinA;
        f.skinB = this.skinB;
        f.skinMix = this.skinMix * this.skinMix * (3 - 2 * this.skinMix);
        const spiralOn = f.spiral > 0.1;
        if (spiralOn !== this.spiralShown) { this.spiralShown = spiralOn; this.ui.setSpiral(spiralOn); }
        // Once started, the cone rises from its start-screen place to the centre.
        const liftTarget = document.body.classList.contains('started') ? 0 : START_LIFT;
        f.lift += (1 - Math.exp(-dt / 0.15)) * (liftTarget - f.lift);
        f.time = (ts / 1000) % 1000;
        // In CALM the kick's light rises over about 60 ms instead of at once, so
        // 16th-note rolls swell rather than flicker.
        if (this.calm) this.kickShown += (1 - Math.exp(-dt / 0.06)) * (kick - this.kickShown);
        else this.kickShown = kick;
        f.kick = this.kickShown;
        f.drive = this.shown.drive;
        f.rumble = this.shown.rumble;
        f.filter = this.shown.filter;
        f.thump = this.shown.thump;
        f.idle = this.idle;
        f.motion = this.calm ? 0 : 1;

        if (this.visuals.ok) {
            const scope = playing ? this.engine.scope(this.scopeBytes) : this.flat;
            this.visuals.draw(f, scope);
            this.visuals.adapt(ts, Math.max(this.refresh, interval));
        } else {
            this.pulse.style.setProperty('--k', (1 + kick * 0.08).toFixed(3));
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') window.webKick = app;
});
