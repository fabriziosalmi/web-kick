/**
 * DOM side: transport, AUTO, RADIO, SPIRAL, CALM, tempo stepper, the four macro sliders and the
 * header icon. Writes to the DOM only when a shown value changes.
 */

import { voiceParams, RED_ZONE } from './kick-worklet.js';

export const MACROS = ['thump', 'drive', 'rumble', 'filter'];

const $ = (id) => document.getElementById(id);

function formatHz(hz) {
    return hz >= 1000 ? (hz / 1000).toFixed(hz >= 10000 ? 1 : 2) + 'k' : Math.round(hz) + '';
}

export class Ui {
    constructor(h) {
        this.el = {
            play: $('play'), auto: $('auto'), radio: $('radio'), spiral: $('spiral'), calm: $('calm'), bpm: $('bpm'),
            startCalm: $('startCalm'),
            bpmDown: $('bpmDown'), bpmUp: $('bpmUp'),
            icon: $('brandIcon'),
            start: $('startBtn'), note: $('startNote'),
        };
        this.sliders = {};
        this.readouts = {};
        this.dragging = new Set();
        this.shown = {};
        this.valuetext = {};

        for (const k of MACROS) {
            const input = $(k);
            this.sliders[k] = input;
            this.readouts[k] = $(k + 'Val');
            input.addEventListener('input', () => h.onMacro(k, Number(input.value)));
            input.addEventListener('pointerdown', () => this.dragging.add(k));
            const release = () => this.dragging.delete(k);
            input.addEventListener('pointerup', release);
            input.addEventListener('pointercancel', release);
            input.addEventListener('blur', release);
        }

        this.el.start.addEventListener('click', () => h.onStart());
        this.el.startCalm.addEventListener('click', () => h.onStartCalm());
        this.el.calm.addEventListener('click', () => h.onCalm());
        this.el.play.addEventListener('click', () => h.onToggle());
        this.el.auto.addEventListener('click', () => h.onAuto());
        this.el.radio.addEventListener('click', () => h.onRadio());
        this.el.spiral.addEventListener('click', () => h.onSpiral());
        this.el.bpmDown.addEventListener('click', (e) => h.onBpm(e.shiftKey ? -5 : -1));
        this.el.bpmUp.addEventListener('click', (e) => h.onBpm(e.shiftKey ? 5 : 1));

        window.addEventListener('keydown', (e) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const onControl = e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement;
            if (e.code === 'Space' && !onControl) { e.preventDefault(); if (!e.repeat) h.onToggle(); }
            else if ((e.key === 'a' || e.key === 'A') && !e.repeat) h.onAuto();
            else if ((e.key === 's' || e.key === 'S') && !e.repeat) h.onSpiral();
            else if ((e.key === 'r' || e.key === 'R') && !e.repeat) h.onRadio();
            else if ((e.key === 'k' || e.key === 'K') && !e.repeat) h.onKick();
            else if ((e.key === 'c' || e.key === 'C') && !e.repeat) h.onCalm();
            else if (e.key === 'ArrowUp' && !onControl) { e.preventDefault(); h.onBpm(e.shiftKey ? 5 : 1); }
            else if (e.key === 'ArrowDown' && !onControl) { e.preventDefault(); h.onBpm(e.shiftKey ? -5 : -1); }
        });
    }

    _text(key, el, value) {
        if (this.shown[key] === value) return;
        this.shown[key] = value;
        el.textContent = value;
    }

    setStarted() { document.body.classList.add('started'); }

    setStartBusy(busy) { this.el.start.disabled = busy; this.el.startCalm.disabled = busy; }

    setCalm(on) { this.el.calm.setAttribute('aria-pressed', String(on)); }

    setStartError(msg) {
        this.el.note.textContent = msg;
        this.el.note.classList.add('error');
    }

    setPlaying(on) {
        this.el.play.setAttribute('aria-pressed', String(on));
        this.el.play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    }

    setSpiral(on) { this.el.spiral.classList.toggle('on', on); }

    setAuto(on) { this.el.auto.setAttribute('aria-pressed', String(on)); }

    setRadio(on) { this.el.radio.setAttribute('aria-pressed', String(on)); }

    setBpm(bpm) { this._text('bpm', this.el.bpm, String(bpm)); }

    /** The header invader flashes the signal colour on each kick. */
    flashIcon() {
        const icon = this.el.icon;
        icon.classList.add('hit');
        clearTimeout(this._iconTimer);
        this._iconTimer = setTimeout(() => icon.classList.remove('hit'), 70);
    }

    /** Show macro values; a slider under the finger is left alone. */
    setMacros(m, tune) {
        const hz = tune ?? voiceParams(m, 0).tune;
        const text = {
            thump: hz.toFixed(0) + ' Hz',
            drive: String(Math.round(m.drive * 100)),
            rumble: String(Math.round(m.rumble * 100)),
            filter: formatHz(80 * Math.pow(2, m.filter * 7.9)),
        };
        for (const k of MACROS) {
            const v = m[k];
            const input = this.sliders[k];
            if (!this.dragging.has(k) && Math.abs(Number(input.value) - v) > 0.0005) input.value = v;
            const shownV = Number(input.value);
            input.style.setProperty('--v', (shownV * 100).toFixed(1) + '%');
            const hot = k === 'filter' ? shownV < 0.12 : shownV > RED_ZONE;
            if (this.shown['hot' + k] !== hot) {
                this.shown['hot' + k] = hot;
                input.parentElement.classList.toggle('hot', hot);
            }
            const vt = text[k];
            if (this.valuetext[k] !== vt) {
                this.valuetext[k] = vt;
                input.setAttribute('aria-valuetext', vt);
            }
        }
        this._text('thumpV', this.readouts.thump, text.thump);
        this._text('driveV', this.readouts.drive, text.drive);
        this._text('rumbleV', this.readouts.rumble, text.rumble);
        this._text('filterV', this.readouts.filter, text.filter);
    }
}
