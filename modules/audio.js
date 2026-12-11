/**
 * Main-thread side of the audio: context setup, the worklet node, and a queue
 * of events (hits, beats) stamped in the audio clock, so the picture can show
 * each event when it is heard rather than when it was computed.
 */

export class KickEngine {
    constructor() {
        this.ctx = null;
        this.node = null;
        this.analyser = null;
        this.queue = [];
        this.running = false;
        this._wave = null;
        this._suspendTimer = 0;
        this._offsets = [];
    }

    static supported() {
        return typeof window.AudioWorkletNode === 'function' && window.isSecureContext;
    }

    /**
     * Must be called from a user gesture: the context is created and resumed
     * before the first await, which is what iOS and Chrome's autoplay policy require.
     * `init` messages (or a function returning them, called once the context
     * runs) reach the worklet before 'run', so the first hit uses them. `step`
     * is where the sequencer starts.
     */
    async start(init = [], step = 0) {
        clearTimeout(this._suspendTimer);
        if (!this.ctx) {
            // iOS: play through the ringer switch, like a music app.
            try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* not supported */ }
            const coarse = matchMedia('(pointer: coarse)').matches;
            // Phones get the larger buffer: nothing here is live input, so latency only
            // delays the sliders a little, and underruns are what broke the old page.
            this.ctx = new AudioContext({ latencyHint: coarse ? 'playback' : 'balanced' });
            const resumed = this.ctx.resume();
            await this.ctx.audioWorklet.addModule(new URL('./kick-worklet.js', import.meta.url));
            this.node = new AudioWorkletNode(this.ctx, 'webkick', {
                numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
            });
            this.node.port.onmessage = (e) => this._onMessage(e.data);
            this.analyser = this.ctx.createAnalyser();
            this.analyser.fftSize = 2048;
            this.analyser.smoothingTimeConstant = 0;
            this._wave = new Uint8Array(this.analyser.fftSize);
            this.node.connect(this.ctx.destination);
            this.node.connect(this.analyser);
            await resumed;
        } else if (this.ctx.state !== 'running') {
            await this.ctx.resume();
        }
        this.queue.length = 0;
        for (const m of typeof init === 'function' ? init() : init) this.post(m);
        this.post({ type: 'run', on: true, step });
        this.running = true;
    }

    stop() {
        if (!this.ctx) return;
        this.post({ type: 'run', on: false });
        this.running = false;
        // Let the 4 ms fade finish, then stop the audio thread to save battery.
        this._suspendTimer = setTimeout(() => { if (!this.running) this.ctx.suspend(); }, 250);
    }

    /** Bring a context back that the OS interrupted (a call, a lock screen). */
    async recover() {
        if (this.running && this.ctx && this.ctx.state !== 'running') {
            try { await this.ctx.resume(); } catch { /* needs a gesture */ }
        }
    }

    post(msg) { if (this.node) this.node.port.postMessage(msg); }

    _onMessage(m) {
        m.time = m.frame / this.ctx.sampleRate;
        this.queue.push(m);
    }

    /** The context time currently leaving the speakers. */
    now() {
        const ctx = this.ctx;
        if (!ctx) return 0;
        if (ctx.getOutputTimestamp) {
            const ts = ctx.getOutputTimestamp();
            if (ts.contextTime > 0 && ts.performanceTime > 0) {
                const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
                return Math.min(t, ctx.currentTime);
            }
        }
        return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    }

    /**
     * The wall-clock time (ms, UTC) at which context time 0 is heard: Date.now()
     * minus the context time leaving the speakers now. Date.now() ticks in whole
     * ms and the output timestamp moves in blocks, so the median of the last
     * 15 readings is returned. Null until the context has played something.
     */
    wallOffset() {
        const ctx = this.ctx;
        if (!ctx || ctx.state !== 'running') return null;
        let heard = null;
        if (ctx.getOutputTimestamp) {
            const ts = ctx.getOutputTimestamp();
            if (ts.contextTime > 0 && ts.performanceTime > 0) {
                heard = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
            }
        }
        if (heard === null) heard = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
        const o = this._offsets;
        o.push(Date.now() - heard * 1000);
        if (o.length > 15) o.shift();
        const sorted = o.slice().sort((a, b) => a - b);
        return sorted[sorted.length >> 1];
    }

    clearOffsets() { this._offsets.length = 0; }

    /** Hand every queued event that is now audible to fn, in order. */
    drain(t, fn) {
        const q = this.queue;
        let i = 0;
        while (i < q.length && q[i].time <= t) fn(q[i++]);
        if (i) q.splice(0, i);
    }

    /**
     * 256 bytes of the output waveform, starting at a rising zero crossing so
     * the trace holds still, like a triggered oscilloscope.
     */
    scope(out) {
        const w = this._wave;
        if (!w) return null;
        this.analyser.getByteTimeDomainData(w);
        // 1024 samples (about 21 ms) hold one full cycle of the kick's body.
        let start = 0;
        const span = w.length - 1024;
        for (let i = 1; i < span; i++) {
            if (w[i - 1] < 128 && w[i] >= 128) { start = i; break; }
        }
        for (let i = 0; i < 256; i++) out[i] = w[start + i * 4];
        return out;
    }
}
