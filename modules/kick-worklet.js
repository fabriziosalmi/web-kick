/**
 * web-kick AudioWorklet: a synthesized kick, its sequencer and its master bus.
 *
 * Everything that makes sound runs here, on the audio rendering thread, so a
 * busy main thread (WebGL, layout, a slow phone) cannot starve the audio.
 *
 * The voice follows the design of KickVoice in oldschoolbox: dual-stage pitch
 * envelope, tonal knock, noise click and beater, split-band drive at 2x
 * oversampling (clean sub under 85 Hz, two saturation stages above it),
 * phase-locked sub-octave, and a kick-ducked rumble comb network. The THUMP
 * macro (one knob from clicky to boomy) comes from mixi's TurboKick.
 *
 * Messages in:  { type: 'run', on, step }, { type: 'auto', on }, { type: 'bpm', bpm },
 *               { type: 'macros', thump, drive, rumble, filter }, { type: 'spiral' },
 *               { type: 'hit', vel, x, y }, { type: 'radio', on }, { type: 'clock', frame, pos }
 * Messages out: { type: 'hit', frame, vel, decay, tune, x, y }, { type: 'spiral', frame, beats }
 *               { type: 'beat', frame, bar, beat, section, progress, cycle, macros, tune }
 *
 * Frames are context frames (currentFrame), so the main thread can turn them
 * into context time and show each event when it is heard.
 */

const TWO_PI = Math.PI * 2;

/** Pade tanh, exact at the clamp points: cheap and smooth enough for audio. */
function ftanh(x) {
    if (x > 3) return 1;
    if (x < -3) return -1;
    const x2 = x * x;
    return x * (27 + x2) / (27 + 9 * x2);
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const lerp = (a, b, t) => a + (b - a) * t;
const onePoleCoeff = (hz, sr) => 1 - Math.exp(-TWO_PI * hz / sr);
const decayCoeff = (sec, sr) => Math.exp(-1 / (sec * sr));

/** xorshift32: the click noise is reseeded per hit, so it is reproducible. */
class Noise {
    constructor(seed) { this.s = seed >>> 0 || 1; }
    reset(seed) { this.s = seed >>> 0 || 1; }
    tick() {
        let s = this.s;
        s ^= s << 13; s >>>= 0;
        s ^= s >>> 17;
        s ^= s << 5; s >>>= 0;
        this.s = s;
        return s / 2147483648 - 1;
    }
}

/**
 * The red zone: above 0.85 a macro runs past its normal range, up to `top`
 * at 1.0. Below 0.85 the value passes through unchanged.
 */
export const RED_ZONE = 0.85;
export function push(v, top) {
    return v <= RED_ZONE ? v : RED_ZONE + (v - RED_ZONE) / (1 - RED_ZONE) * (top - RED_ZONE);
}

/** Macro values (0..1) to physical voice parameters. */
export function voiceParams(m, semis) {
    const t = push(m.thump, 1.18);
    const tune = (60 - t * 14) * Math.pow(2, semis / 12);
    return {
        tune,
        decay: 0.18 + t * 0.42,
        punch: 0.75 - t * 0.45,
        pitchEnv: 0.9 - t * 0.2,
        sub: 0.3 + t * 0.45,
    };
}

export class KickVoice {
    constructor(sr) {
        this.sr = sr;
        this.noise = new Noise(12345);
        this.hitCounter = 0;
        this.p = { tune: 55, decay: 0.35, punch: 0.5, pitchEnv: 0.8, sub: 0.5 };
        this.vel = 1;
        this.remaining = 0;
        this.endFade = 1;
        this.phase = 0; this.subPhase = 0; this.knockPhase = 0; this.beaterPhase = 0;
        this.bodyEnv = 0; this.subEnv = 0; this.punchBodyEnv = 0; this.knockEnv = 0;
        this.clickEnv = 0; this.beaterEnv = 0;
        this.pitchFast = 0; this.pitchSlow = 0;
        this.subFade = 1; this.subFadeInc = 1;
        this.subLp = 0; this.subLpA = 0.04;
        this.clickHp = 0; this.clickHpA = onePoleCoeff(3600, sr);
        this.splitLp = 0; this.splitLpA = onePoleCoeff(85, 2 * sr);
        this.apA = [0, 0]; this.apB = [0, 0];
        this.attackSamples = Math.max(1, Math.round(sr * 0.0003));
        this.attackCounter = this.attackSamples;
        this.declick = 0; this.declickCoeff = decayCoeff(0.0018, sr);
        this.lastOut = 0;
        this.feed = 0;
    }

    trigger(p, vel, extraSec) {
        const sr = this.sr;
        if (this.remaining > 0) this.declick = clamp(this.declick + this.lastOut, -1, 1);
        this.p = p;
        this.vel = clamp(vel, 0, 1);
        const dur = Math.floor(sr * (p.decay * 3.25 + extraSec));
        this.remaining = dur;
        this.endFade = Math.max(1, Math.min(dur, Math.floor(0.006 * sr)));
        this.phase = 0; this.subPhase = 0; this.knockPhase = 0; this.beaterPhase = 0;
        this.splitLp = 0;
        this.apA[0] = this.apA[1] = this.apB[0] = this.apB[1] = 0;
        this.hitCounter = (this.hitCounter + 1) >>> 0;
        this.noise.reset(12345 ^ Math.imul(this.hitCounter, 0x9E3779B9));

        this.bodyEnv = 1; this.subEnv = 1; this.punchBodyEnv = 1; this.knockEnv = 1;
        this.bodyCoeff = decayCoeff(p.decay * 0.30, sr);
        this.subCoeff = decayCoeff(p.decay * 1.35, sr);
        this.punchCoeff = decayCoeff(0.026, sr);
        this.knockCoeff = decayCoeff(0.018 + p.decay * 0.030, sr);
        this.subFade = 0;
        this.subFadeInc = 1 / Math.max(1, sr * 0.012);
        this.subLp = 0;
        this.subLpA = onePoleCoeff(170 + p.tune * 2, sr);

        this.clickEnv = 1;
        this.clickCoeff = decayCoeff(0.0014 + 0.0012 * p.punch, sr);
        this.clickHp = 0;
        this.beaterEnv = 1;
        this.beaterCoeff = decayCoeff(0.0045 + 0.0065 * p.punch, sr);
        this.attackCounter = 0;

        this.pitchFast = 1; this.pitchSlow = 1;
        this.pitchFastCoeff = decayCoeff(0.010 + (1 - p.pitchEnv) * 0.016, sr);
        this.pitchSlowCoeff = decayCoeff(0.060 + p.decay * 0.045, sr);
    }

    /** One body sample at the 2x rate, with the split-band drive. */
    evalBody(ph, h2, h3, punchScale, knock, drive) {
        let b = Math.sin(ph) + Math.sin(2 * ph) * h2 + Math.sin(3 * ph) * h3;
        b = b * punchScale + knock;
        this.splitLp += this.splitLpA * (b - this.splitLp);
        if (drive <= 0.001) return b;
        const lo = this.splitLp;
        const hi = b - lo;
        const loClean = ftanh(lo * (1 + drive * 0.45));
        let valveA = ftanh((hi + hi * hi * 0.12 * drive) * (1 + drive * 11));
        if (valveA > 0) valveA *= 1 - drive * 0.10;
        const vB = valveA * (1 + drive * 2.8);
        const valveB = vB / (1 + Math.abs(vB) * (0.45 + drive * 0.35));
        const bite = ftanh((valveB - hi) * (1.8 + drive * 4.2));
        const hiOut = hi * (1 - drive * 0.55) + valveA * (0.28 + drive * 0.36)
            + valveB * (drive * 0.42) + bite * (drive * 0.28);
        return (loClean + hiOut) * (0.90 / (0.74 + drive * 0.24));
    }

    tick(drive) {
        if (this.remaining <= 0) {
            this.feed = 0;
            this.lastOut = 0;
            if (this.declick === 0) return 0;
            const d = this.declick;
            this.declick = Math.abs(d) > 1e-5 ? d * this.declickCoeff : 0;
            return d;
        }
        this.remaining--;
        const sr = this.sr, p = this.p;

        this.bodyEnv *= this.bodyCoeff;
        this.subEnv *= this.subCoeff;
        this.punchBodyEnv *= this.punchCoeff;
        this.knockEnv *= this.knockCoeff;
        this.pitchFast *= this.pitchFastCoeff;
        this.pitchSlow *= this.pitchSlowCoeff;

        const sweep = this.pitchFast * 0.7 + this.pitchSlow * 0.3;
        const extra = p.tune * p.pitchEnv * (3 + p.pitchEnv * 3.6);
        // The pitch also sags with the body level, like an analog bass drum.
        const freq = clamp(p.tune + extra * sweep, 25, 1300) * (1 + 0.08 * this.bodyEnv);
        const inc = TWO_PI * freq / sr;

        const punchScale = 1 + this.punchBodyEnv * p.punch * 4.6;
        const h2 = (0.035 + drive * 0.075) * this.bodyEnv;
        const h3 = drive * 0.115 * this.bodyEnv;
        this.knockPhase += TWO_PI * (115 + p.tune * 1.25 + p.pitchEnv * 85) / sr;
        if (this.knockPhase >= TWO_PI) this.knockPhase -= TWO_PI;
        const knockAmt = (0.08 + p.punch * 0.16 + p.pitchEnv * 0.06) * (1 - p.sub * 0.18);
        const knock = Math.sin(this.knockPhase) * this.knockEnv * knockAmt;

        this.phase += inc * 0.5;
        if (this.phase >= TWO_PI) this.phase -= TWO_PI;
        const bMid = this.evalBody(this.phase, h2, h3, punchScale, knock, drive);
        this.phase += inc * 0.5;
        if (this.phase >= TWO_PI) this.phase -= TWO_PI;
        const bEnd = this.evalBody(this.phase, h2, h3, punchScale, knock, drive);

        // 2x polyphase half-band allpass decimation.
        const a = this.apA, b = this.apB;
        const d0 = 0.28382934 * (bMid - b[1]) + b[0]; b[0] = bMid; b[1] = d0;
        const d1 = 0.07986643 * (bEnd - a[1]) + a[0]; a[0] = bEnd; a[1] = d1;
        const body = 0.5 * (d0 + d1) * this.bodyEnv;

        // Phase-locked sub-octave with a 34 Hz floor.
        this.subFade = Math.min(1, this.subFade + this.subFadeInc);
        this.subPhase += TWO_PI * Math.max(34, freq * 0.5) / sr;
        if (this.subPhase >= TWO_PI) this.subPhase -= TWO_PI;
        const subRaw = Math.sin(this.subPhase) * this.subEnv * p.sub * this.subFade;
        this.subLp += this.subLpA * (subRaw - this.subLp);
        const sub = this.subLp;

        const velAttack = 0.6 + 0.4 * this.vel;
        let click = 0;
        if (this.clickEnv > 1e-4) {
            const raw = this.noise.tick() * this.clickEnv;
            this.clickHp += this.clickHpA * (raw - this.clickHp);
            click = (raw - this.clickHp) * p.punch * 1.5 * velAttack;
            this.clickEnv *= this.clickCoeff;
        }
        let beater = 0;
        if (this.beaterEnv > 1e-4) {
            const bf = 820 + 1350 * p.punch + 430 * p.pitchEnv + 320 * drive;
            this.beaterPhase += TWO_PI * bf / sr;
            if (this.beaterPhase >= TWO_PI) this.beaterPhase -= TWO_PI;
            beater = (Math.sin(this.beaterPhase) * p.punch * (0.10 + drive * 0.12)
                + Math.sin(2 * this.beaterPhase) * p.punch * drive * 0.055) * this.beaterEnv * velAttack;
            this.beaterEnv *= this.beaterCoeff;
        }

        const velBody = 0.55 + 0.45 * this.vel;
        let out = (body * 0.52 + sub * 0.41) * velBody + click * 0.17 + beater * 0.24;
        this.feed = (body * 0.55 + sub * 0.45) * velBody;

        if (this.attackCounter < this.attackSamples) out *= this.attackCounter++ / this.attackSamples;
        if (this.remaining < this.endFade) out *= this.remaining / this.endFade;
        if (this.declick !== 0) {
            out += this.declick;
            this.declick = Math.abs(this.declick) > 1e-5 ? this.declick * this.declickCoeff : 0;
        }
        this.lastOut = out;
        return out;
    }
}

/**
 * Dark comb network fed by the kick body, low-passed at 190 Hz and ducked by
 * every hit so it swells between beats. The last tap follows a 1/16 note.
 */
export class Rumble {
    constructor(sr) {
        this.sr = sr;
        const ms = [19.1, 29.3, 43.7, 125];
        this.bufs = ms.map((m) => new Float32Array(Math.ceil(m * 0.001 * sr) + 2));
        this.lens = ms.map((m) => Math.round(m * 0.001 * sr));
        this.pos = [0, 0, 0, 0];
        this.lpA = onePoleCoeff(190, sr);
        this.hpA = Math.exp(-TWO_PI * 34 / sr);
        this.duckRel = 1 - Math.exp(-1 / (0.105 * sr));
        this.lp1 = 0; this.lp2 = 0; this.hp = 0; this.hpPrev = 0;
        this.duckGain = 1;
        this.energy = 0;
    }

    setSixteenth(sec) {
        const max = this.bufs[3].length - 1;
        this.lens[3] = clamp(Math.round(sec * this.sr), 8, max);
        if (this.pos[3] >= this.lens[3]) this.pos[3] = 0;
    }

    duck() { this.duckGain = 0.06; }

    tick(feed, amount) {
        if (amount < 0.001 && this.energy < 1e-5) {
            if (this.energy !== 0) this.clear();
            return 0;
        }
        this.duckGain += this.duckRel * (1 - this.duckGain);
        const fb = 0.48 + amount * 0.26;
        const input = feed * amount;
        let sum = 0;
        for (let t = 0; t < 4; t++) {
            const buf = this.bufs[t];
            const p = this.pos[t];
            const delayed = buf[p];
            buf[p] = ftanh(input + delayed * fb);
            this.pos[t] = p + 1 >= this.lens[t] ? 0 : p + 1;
            sum += delayed * (t === 3 ? 0.40 : 0.28);
        }
        this.lp1 += this.lpA * (sum - this.lp1);
        this.lp2 += this.lpA * (this.lp1 - this.lp2);
        this.hp = this.hpA * (this.hp + this.lp2 - this.hpPrev);
        this.hpPrev = this.lp2;
        this.energy = this.energy * 0.999 + Math.abs(this.lp2) * 0.001;
        return ftanh(this.hp * 1.4) * this.duckGain * 0.48 * amount;
    }

    clear() {
        for (const b of this.bufs) b.fill(0);
        this.lp1 = this.lp2 = this.hp = this.hpPrev = 0;
        this.energy = 0;
    }
}

/**
 * Zavalishin TPT state-variable low-pass, run with per-sample coefficients so
 * fast sweeps do not step. The band-pass state is soft-saturated: at high
 * resonance the peak sings but stays bounded instead of exploding.
 */
class SvfLowpass {
    constructor() { this.ic1 = 0; this.ic2 = 0; }
    tick(x, g, k) {
        const a1 = 1 / (1 + g * (g + k));
        const a2 = g * a1;
        const a3 = g * a2;
        const v3 = x - this.ic2;
        const v1 = a1 * this.ic1 + a2 * v3;
        const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
        this.ic1 = 1.6 * ftanh((2 * v1 - this.ic1) * 0.625);
        this.ic2 = 2 * v2 - this.ic2;
        return v2;
    }
    reset() { this.ic1 = this.ic2 = 0; }
}

/**
 * Peak limiter without look-ahead: gain drops in 0.5 ms and recovers over
 * 80 ms, so the soft clipper after it only catches the first sample or two of
 * a transient instead of shaping every hot peak.
 */
class Limiter {
    constructor(sr, threshold) {
        this.thr = threshold;
        this.g = 1;
        this.att = 1 - Math.exp(-1 / (0.0005 * sr));
        this.rel = 1 - Math.exp(-1 / (0.080 * sr));
    }
    /** Stereo-linked: returns the gain for a sample whose louder channel is `a`. */
    gainFor(a) {
        const target = a > this.thr ? this.thr / a : 1;
        this.g += (target - this.g) * (target < this.g ? this.att : this.rel);
        return this.g;
    }
}

/** 4-point Hermite read from a circular buffer, `del` samples behind `w`. */
function hermite(buf, w, size, del) {
    const di = del | 0;
    const f = del - di;
    let i1 = w - di; if (i1 < 0) i1 += size;
    let i0 = i1 + 1; if (i0 >= size) i0 -= size;
    let i2 = i1 - 1; if (i2 < 0) i2 += size;
    let i3 = i2 - 1; if (i3 < 0) i3 += size;
    const y0 = buf[i0], y1 = buf[i1], y2 = buf[i2], y3 = buf[i3];
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * f + c2) * f + c1) * f + y1;
}

/**
 * The freetekno "spiral" throw, after SpiralFx in oldschoolbox: two beats of
 * the kick go through a 300 Hz high-pass, a tempo-synced jet flanger (L and R
 * a little apart, which is what opens the stereo field) and some grit, into a
 * dotted-16th dub delay whose repeats are chopped on the 16ths and spiral down.
 */
export class Spiral {
    constructor(sr) {
        this.sr = sr;
        this.flSize = Math.ceil(sr * 0.025) + 4;
        this.flL = new Float32Array(this.flSize); this.flR = new Float32Array(this.flSize);
        this.fw = 0;
        this.dlSize = Math.ceil(sr * 2) + 4;
        this.dlL = new Float32Array(this.dlSize); this.dlR = new Float32Array(this.dlSize);
        this.dw = 0;
        this.delay = sr * 0.15;
        this.hpA = Math.exp(-TWO_PI * 300 / sr);
        this.lpA = onePoleCoeff(5800, sr);
        this.dcA = Math.exp(-TWO_PI * 18 / sr);
        this.sendA = 1 - Math.exp(-1 / (0.005 * sr));
        this.gateA = 1 - Math.exp(-1 / (0.0025 * sr));
        this.delayA = 1 - Math.exp(-1 / (0.008 * sr));
        this.reset();
    }

    reset() {
        this.flL.fill(0); this.flR.fill(0); this.dlL.fill(0); this.dlR.fill(0);
        this.h1 = this.h1p = this.h2 = this.h2p = 0;
        this.fbHL = this.fbHLp = this.fbHR = this.fbHRp = 0;
        this.fbLL = this.fbLR = 0;
        this.dcPL = this.dcOL = this.dcPR = this.dcOR = 0;
        this.send = 0; this.gate = 1; this.tail = 0; this.peak = 0;
        this.throwLeft = 0;
        this.outL = 0; this.outR = 0;
    }

    throw(beatSec) { this.throwLeft = Math.round(beatSec * 2 * this.sr); }

    get busy() { return this.throwLeft > 0 || this.tail > 1e-5; }

    /** Call once per block: the tail is the block's peak, as in the original. */
    endBlock() { this.tail = this.peak; this.peak = 0; }

    /** x: mono kick; ppq: position in beats; duck: 0..1, low while the kick sounds. */
    tick(x, ppq, beatSec, drive, duck) {
        const sr = this.sr;
        const sending = this.throwLeft > 0;
        if (sending) this.throwLeft--;
        this.send += this.sendA * ((sending ? 1 : 0) - this.send);

        // 12 dB/oct high-pass at 300 Hz on the send (mono in).
        const raw = x * this.send;
        this.h1 = this.hpA * (this.h1 + raw - this.h1p); this.h1p = raw;
        this.h2 = this.hpA * (this.h2 + this.h1 - this.h2p); this.h2p = this.h1;
        const hp = this.h2;

        // Jet flanger: one sweep per 2 bars, 0.6 to 6.2 ms, R a little behind L.
        const phL = (ppq * 0.125) % 1, phR = (ppq * 0.125 + 0.18) % 1;
        const dL = (0.0006 + (0.5 - 0.5 * Math.cos(phL * TWO_PI)) * 0.0056) * sr;
        const dR = (0.0006 + (0.5 - 0.5 * Math.cos(phR * TWO_PI)) * 0.0056) * sr;
        const tL = hermite(this.flL, this.fw, this.flSize, dL);
        const tR = hermite(this.flR, this.fw, this.flSize, dR);
        this.flL[this.fw] = ftanh(hp + tL * 0.64);
        this.flR[this.fw] = ftanh(hp + tR * 0.64);
        if (++this.fw >= this.flSize) this.fw = 0;
        let fL = (hp + tL * 0.85) * 0.65;
        let fR = (hp + tR * 0.85) * 0.65;

        // Grit: an asymmetric clip, loudness-compensated.
        if (drive > 0.002) {
            const g = 1 + drive * 7.5, comp = 1 / (1 + drive * 0.58), bias = drive * 0.08, bt = ftanh(bias);
            fL = (ftanh(fL * g + bias) - bt) * comp;
            fR = (ftanh(fR * g + bias) - bt) * comp;
        }

        // Dotted-16th dub delay, damped by a 300 Hz high-pass and a 5.8 kHz low-pass.
        const target = clamp(beatSec * 0.375 * sr, 16, this.dlSize - 3);
        this.delay += this.delayA * (target - this.delay);
        const eL = hermite(this.dlL, this.dw, this.dlSize, this.delay);
        const eR = hermite(this.dlR, this.dw, this.dlSize, this.delay);
        const inL = fL + eL * 0.76, inR = fR + eR * 0.76;
        this.fbHL = this.hpA * (this.fbHL + inL - this.fbHLp); this.fbHLp = inL;
        this.fbHR = this.hpA * (this.fbHR + inR - this.fbHRp); this.fbHRp = inR;
        this.fbLL += this.lpA * (this.fbHL - this.fbLL);
        this.fbLR += this.lpA * (this.fbHR - this.fbLR);
        this.dlL[this.dw] = ftanh(this.fbLL * 1.05);
        this.dlR[this.dw] = ftanh(this.fbLR * 1.05);
        if (++this.dw >= this.dlSize) this.dw = 0;

        // The repeats are chopped on the 16ths, leaving a little air between.
        const gp = (ppq * 4) % 1;
        this.gate += this.gateA * ((gp < 0.56 ? 1 : 0.08) - this.gate);
        let wL = (fL * 0.45 + eL * 0.92) * this.gate;
        let wR = (fR * 0.45 + eR * 0.92) * this.gate;
        this.dcOL = wL - this.dcPL + this.dcA * this.dcOL; this.dcPL = wL; wL = this.dcOL;
        this.dcOR = wR - this.dcPR + this.dcA * this.dcOR; this.dcPR = wR; wR = this.dcOR;

        // Mid plus 35% side, ducked under the kick.
        const mid = 0.5 * (wL + wR), side = 0.5 * (wL - wR) * 0.35;
        const d = (0.45 + 0.55 * duck) * 0.85;
        this.outL = (mid + side) * d;
        this.outR = (mid - side) * d;
        const pk = Math.max(Math.abs(eL), Math.abs(eR), Math.abs(this.outL), Math.abs(this.outR));
        if (pk > this.peak) this.peak = pk;
    }
}

// ── RADIO: one journey for everyone, locked to the wall clock ────────────
//
// Step n of the radio starts at RADIO_EPOCH + n sixteenths of 170 BPM, UTC.
// Every listener whose device clock is right hears the same bar; the error is
// the device clock's error plus whatever output latency the browser does not
// report (Bluetooth, for one).

export const RADIO_BPM = 170;
export const RADIO_EPOCH = Date.UTC(2026, 0, 1);
export const STEP_MS = 60000 / RADIO_BPM / 4;

/** The radio's fractional step at a wall-clock time in ms (UTC). */
export function radioPosition(wallMs) {
    return (wallMs - RADIO_EPOCH) / STEP_MS;
}

// ── The journey: a 56-bar arc whose details rotate from cycle to cycle ─────
//
// The arc is always INTRO 8, GROOVE 16, BUILD 8, DROP 16, BREAK 8 bars. What
// changes is how each section is played: build, drop and break variants, the
// key, the phrase fills and the red-zone peak rotate on periods of 2, 3, 3, 8,
// 4 and 5 cycles, so the arrangement repeats every 120 cycles (about 2 h 38 min
// at 170 BPM). The spiral throw comes on top, one cycle in 7, each time over a
// different variant. The opening cycle never comes back. Nothing is random: a
// session is reproducible from the first hit.

const CYCLE_BARS = 56;
export const CYCLE_STEPS = CYCLE_BARS * 16;
const SECTIONS = [
    { name: 'INTRO', start: 0, bars: 8 },
    { name: 'GROOVE', start: 8, bars: 16 },
    { name: 'BUILD', start: 24, bars: 8 },
    { name: 'DROP', start: 32, bars: 16 },
    { name: 'BREAK', start: 48, bars: 8 },
];
const CYCLE_SEMIS = [0, -2, 3, -1, 2, -3, 1, 0];

// Quarter-note accents: barely heard, felt as swing in the body.
const ACCENT = [1, 0.93, 0.97, 0.93];

// Fills for the last bar of a phrase: steps added with a velocity, or cut.
const FILL_PICKUP = { add: { 14: 0.5, 15: 0.65 } };
const FILL_GALLOP = { add: { 10: 0.5, 14: 0.55 } };
const FILL_STUTTER = { add: { 12: 0.45, 13: 0.55, 14: 0.68, 15: 0.8 } };
const FILL_GAP = { cut: [12] };
const SHORT_FILLS = [null, FILL_PICKUP, FILL_GALLOP, FILL_PICKUP];
const LONG_FILLS = [FILL_STUTTER, FILL_GAP, FILL_GALLOP, FILL_STUTTER, FILL_PICKUP];

// Drop flavours: [thump, drive, rumble].
const DROPS = [
    { thump: 0.62, drive: 0.80, rumble: 0.65 },   // straight
    { thump: 0.74, drive: 0.66, rumble: 0.82 },   // deep
    { thump: 0.44, drive: 0.94, rumble: 0.50 },   // hard
];

function sectionAt(barInCycle) {
    for (let i = SECTIONS.length - 1; i >= 0; i--) if (barInCycle >= SECTIONS[i].start) return SECTIONS[i];
    return SECTIONS[0];
}

/** A slow sine over 8 bars, so held macros never sit perfectly still. */
function breathe(bar, step) {
    return Math.sin(TWO_PI * (bar + step / 16) / 8);
}

function applyFill(s, step, fill) {
    if (!fill) return;
    if (fill.cut && fill.cut.includes(step)) s.hit = false;
    const v = fill.add ? fill.add[step] : undefined;
    if (v !== undefined) { s.hit = true; s.vel = v; }
}

/** The fill for the bar that closes a 4- or 8-bar phrase, if this bar does. */
function phraseFill(cycle, sectionIndex, local) {
    if (local % 8 === 7) return LONG_FILLS[(cycle * 3 + sectionIndex + (local >> 3)) % LONG_FILLS.length];
    if (local % 4 === 3) return SHORT_FILLS[(cycle + sectionIndex * 2 + (local >> 2)) % SHORT_FILLS.length];
    return null;
}

/** Macros, pattern and pitch for one 16th step of the automatic journey. */
export function journey(bar, step) {
    const cycle = Math.floor(bar / CYCLE_BARS);
    const b = bar % CYCLE_BARS;
    const sec = sectionAt(b);
    const local = b - sec.start;
    const p = (local + step / 16) / sec.bars;
    const semisBase = CYCLE_SEMIS[cycle % CYCLE_SEMIS.length];
    const br = breathe(b, step);
    const s = { section: sec.name, progress: p, cycle, hit: step % 4 === 0, vel: ACCENT[step >> 2], semis: semisBase, res: 0 };

    switch (sec.name) {
        case 'INTRO':
            Object.assign(s, { thump: 0.40, drive: lerp(0.08, 0.25, p), rumble: 0, filter: lerp(0.32, 0.86, p * p) });
            s.vel *= 0.88;
            // The very first intro stays plain; later ones lead in with fills.
            if (cycle > 0) applyFill(s, step, phraseFill(cycle, 0, local));
            break;

        case 'GROOVE': {
            Object.assign(s, {
                thump: 0.48 + 0.03 * br,
                drive: 0.33 + 0.05 * br,
                rumble: lerp(0.15, 0.38, p),
                filter: 1,
            });
            const fill = phraseFill(cycle, 1, local);
            applyFill(s, step, fill);
            // DJ move: a quick low-pass dip on the last beat of each 8 bars.
            if (local % 8 === 7 && step >= 12 && fill !== FILL_GAP) s.filter = 0.55;
            break;
        }

        case 'BUILD': {
            Object.assign(s, { thump: lerp(0.48, 0.30, p), drive: lerp(0.35, 0.88, p), rumble: lerp(0.35, 0.05, p), filter: lerp(1, 0.6, p) });
            s.res = p;
            const halfTime = cycle % 2 === 1;
            s.semis = semisBase + (halfTime ? 7 : 5) * p * p;
            if (halfTime && local < 4) {
                // Half time with a longer tail, then the same roll in half the bars.
                s.hit = step === 0 || step === 8;
                s.thump = 0.7;
            } else if (local >= 4 && local < 6) {
                s.hit = step % 2 === 0;
            } else if (local >= 6) {
                s.hit = true;
            }
            if (local >= 4) s.vel = lerp(0.55, 1, (local - 4 + step / 16) / 4);
            if (local === 7 && step >= 12) s.hit = false; // a beat of silence before the drop
            // Rarely, the roll is thrown into the spiral, whose tail fills that silence.
            if (local === 7 && step === 8 && cycle % 7 === 5) s.spiral = true;
            break;
        }

        case 'DROP': {
            const d = DROPS[cycle % DROPS.length];
            const lift = local >= 8 ? 0.05 : 0;              // the second half pushes a little
            Object.assign(s, {
                thump: d.thump + 0.02 * br,
                drive: Math.min(1, d.drive + lift + 0.03 * br),
                rumble: Math.min(1, d.rumble + lift),
                filter: 1,
            });
            if (local === 0 && step === 0) s.vel = 1;
            // The last bar breathes out into the break; other phrase ends fill.
            applyFill(s, step, local === 15 ? FILL_GAP : phraseFill(cycle, 3, local));
            break;
        }

        default: { // BREAK
            const kind = (cycle + 1) % 3;
            const q = (local - 4 + step / 16) / 4;           // progress of the second half
            if (kind === 0) {
                // Lone boomy downbeats in a sea of rumble, then a filtered return.
                if (local < 4) {
                    Object.assign(s, { thump: 0.92, drive: 0.15, rumble: 0.9, filter: 0.36 });
                    s.hit = step === 0;
                    s.vel = 1;
                } else {
                    Object.assign(s, { thump: 0.45, drive: lerp(0.1, 0.3, q), rumble: lerp(0.5, 0.2, q), filter: lerp(0.36, 0.92, q) });
                }
            } else if (kind === 1) {
                // Half time, deep and dark, then four to the floor coming up.
                if (local < 4) {
                    Object.assign(s, { thump: 0.85, drive: 0.2, rumble: 0.7, filter: 0.45 });
                    s.hit = step === 0 || step === 8;
                } else {
                    Object.assign(s, { thump: 0.5, drive: lerp(0.15, 0.3, q), rumble: lerp(0.45, 0.2, q), filter: lerp(0.45, 0.9, q) });
                }
            } else {
                // Four to the floor all through; the filter closes, then reopens.
                const v = Math.abs(p * 2 - 1);                // 1 -> 0 -> 1
                Object.assign(s, { thump: 0.55, drive: 0.18, rumble: lerp(0.3, 0.9, 1 - v), filter: lerp(0.28, 0.9, v) });
            }
            if (local === 7) applyFill(s, step, FILL_PICKUP);
        }
    }

    // The automatic journey stays out of the red zone, except for a short peak:
    // the last 4 bars of the drop, one cycle in five (about every 6.5 minutes).
    if (sec.name === 'DROP' && local >= 12 && cycle % 5 === 4) {
        s.section = 'PEAK';
        s.drive = 0.98;
        s.rumble = 0.95;
    } else {
        s.thump = Math.min(s.thump, RED_ZONE);
        s.drive = Math.min(s.drive, RED_ZONE);
        s.rumble = Math.min(s.rumble, RED_ZONE);
    }
    return s;
}

class WebKickProcessor extends (globalThis.AudioWorkletProcessor || class {}) {
    constructor() {
        super();
        const sr = globalThis.sampleRate;
        this.sr = sr;
        this.voice = new KickVoice(sr);
        this.rumble = new Rumble(sr);
        this.svf = new SvfLowpass();
        this.limiter = new Limiter(sr, 0.95);
        this.spiral = new Spiral(sr);
        this.nyquistG = Math.tan(Math.PI * 0.45);

        this.running = false;
        this.auto = true;
        this.bpm = 170;
        this.frame = 0;
        this.step = 0;
        this.countdown = 0;
        // RADIO: a reference { frame, pos } from the main thread, and the timing
        // error still to be worked off, in samples (positive: we are late).
        this.radio = false;
        this.ref = null;
        this.locked = false;
        this.slew = 0;
        // Things that need the exact frame wait for the start of the next block,
        // where this.frame is the context's (messages arrive between blocks).
        this.pendingHits = [];

        // Targets (set per step or by the UI) and their per-sample smoothed values.
        this.macros = { thump: 0.48, drive: 0.35, rumble: 0.3, filter: 1 };
        this.target = { drive: 0.35, rumble: 0.3, filter: 1, res: 0, gain: 0 };
        this.journeyRes = 0;
        this.drive = 0.35; this.rumbleAmt = 0.3; this.filter = 1; this.res = 0; this.gain = 0;
        this.smooth = onePoleCoeff(1 / (TWO_PI * 0.03), sr);   // ~30 ms
        this.gainSmooth = onePoleCoeff(1 / (TWO_PI * 0.004), sr);
        this.semis = 0;
        this.section = 'INTRO';

        this.dcX = 0; this.dcY = 0; this.dcA = Math.exp(-TWO_PI * 20 / sr);
        this.lp = 0; this.lpA = onePoleCoeff(14500, sr);

        this.rumble.setSixteenth(60 / this.bpm / 4);
        if (this.port) this.port.onmessage = (e) => this.onMessage(e.data);
    }

    get samplesPerStep() { return this.sr * 60 / this.bpm / 4; }

    onMessage(m) {
        switch (m.type) {
            case 'run':
                if (m.on && !this.running) {
                    this.step = Number.isInteger(m.step) && m.step > 0 ? m.step : 0;
                    this.countdown = Math.round(this.sr * 0.01);
                    this.voice.remaining = 0;
                    this.rumble.clear();
                    this.svf.reset();
                    this.spiral.reset();
                    this.locked = false;
                    this.slew = 0;
                }
                this.running = !!m.on;
                this.target.gain = m.on ? 1 : 0;
                break;
            case 'radio':
                this.radio = !!m.on;
                this.locked = false;
                this.slew = 0;
                if (!this.radio) this.ref = null;
                break;
            case 'clock':
                this.ref = { frame: m.frame, pos: m.pos };
                break;
            case 'hit':
                if (this.running) this.pendingHits.push(m);
                break;
            case 'auto':
                this.auto = !!m.on;
                if (!this.auto) { this.semis = 0; this.journeyRes = 0; this.applyMacroTargets(); this.section = 'HOLD'; }
                break;
            case 'bpm':
                this.bpm = clamp(m.bpm, 120, 200);
                this.rumble.setSixteenth(60 / this.bpm / 4);
                break;
            case 'spiral':
                if (this.running) this.throwSpiral(this.frame);
                break;
            case 'macros':
                for (const k of ['thump', 'drive', 'rumble', 'filter']) {
                    if (typeof m[k] === 'number') this.macros[k] = clamp(m[k], 0, 1);
                }
                this.applyMacroTargets();
                break;
        }
    }

    applyMacroTargets() {
        const m = this.macros;
        this.target.drive = push(m.drive, 1.35);
        this.target.rumble = push(m.rumble, 1.3);
        this.target.filter = m.filter;
        // The bottom of the filter is its red zone: resonance rises into a growl.
        const growl = m.filter < 0.12 ? (0.12 - m.filter) / 0.12 : 0;
        this.target.res = Math.max(this.journeyRes, growl * 1.1);
    }

    /** Where the radio says the sequencer should be at this.frame, in steps. */
    radioTarget() {
        return this.ref.pos + (this.frame - this.ref.frame) / this.samplesPerStep;
    }

    /** The step that fires at sample i of a block where countdown starts at c is i = ceil(c) - 1. */
    position() {
        return this.step - (this.countdown - 1) / this.samplesPerStep;
    }

    /** Put the next step where the target says: used to join, or after a large error. */
    jumpTo(target) {
        const k = Math.ceil(target);
        this.step = k;
        this.countdown = (k - target) * this.samplesPerStep + 1;
        this.slew = 0;
        this.locked = true;
    }

    /**
     * Follow a new clock reference. Up to 30 ms off, the error is worked off by
     * shortening or stretching steps by at most 0.3% (inaudible as tempo); more
     * than that (a suspended tab, a clock step), it jumps.
     */
    lock() {
        const err = (this.radioTarget() - this.position()) * this.samplesPerStep;
        if (!this.locked || Math.abs(err) > this.sr * 0.03) this.jumpTo(this.radioTarget());
        else this.slew = err;
    }

    /** How many samples to take off the next step to work off the radio error. */
    nudge(sps) {
        if (this.slew === 0) return 0;
        const max = sps * 0.003;
        const c = clamp(this.slew, -max, max);
        this.slew -= c;
        return c;
    }

    throwSpiral(frame) {
        this.spiral.throw(60 / this.bpm);
        if (this.port) this.port.postMessage({ type: 'spiral', frame, beats: 2 });
    }

    onStep(frame) {
        const s = this.step++;
        const bar = Math.floor(s / 16);
        const st = s % 16;
        let hit = st % 4 === 0, vel = 1, progress = 0, cycle = 0;
        if (this.auto) {
            const j = journey(bar, st);
            this.macros.thump = j.thump; this.macros.drive = j.drive;
            this.macros.rumble = j.rumble; this.macros.filter = j.filter;
            this.journeyRes = j.res;
            this.applyMacroTargets();
            this.semis = j.semis;
            this.section = j.section;
            hit = j.hit; vel = j.vel; progress = j.progress; cycle = j.cycle;
            if (j.spiral) this.throwSpiral(frame);
        }
        const vp = voiceParams(this.macros, this.semis);
        if (st % 4 === 0 && this.port) {
            this.port.postMessage({
                type: 'beat', frame, bar, beat: st >> 2, section: this.section, progress, cycle,
                macros: { ...this.macros }, tune: vp.tune,
            });
        }
        if (hit) this.fire(frame, vel);
    }

    /** One hit of the voice; x, y (plate coordinates) mark where a pad hit came from. */
    fire(frame, vel, x, y) {
        const vp = voiceParams(this.macros, this.semis);
        const r = push(this.macros.rumble, 1.3);
        const extra = r > 0.01 ? 0.45 + r * 0.65 : 0;
        this.voice.trigger(vp, vel, extra);
        this.rumble.duck();
        if (this.port) {
            const msg = { type: 'hit', frame, vel, decay: vp.decay, tune: vp.tune };
            if (typeof x === 'number' && typeof y === 'number') { msg.x = x; msg.y = y; }
            this.port.postMessage(msg);
        }
    }

    process(inputs, outputs) {
        const out = outputs[0];
        const L = out[0];
        if (!L) return true;
        const R = out[1] || null;
        const n = L.length;
        const t = this.target;
        // The context's own frame counter: this processor may have been created
        // after the context started, and its frames must match context time.
        if (typeof currentFrame === 'number') this.frame = currentFrame;
        if (this.running) {
            if (this.radio && this.ref) this.lock();
            for (const m of this.pendingHits) this.fire(this.frame, clamp(m.vel, 0, 1), m.x, m.y);
        }
        this.pendingHits.length = 0;

        if (!this.running && this.gain < 1e-4 && t.gain === 0) {
            for (let c = 0; c < out.length; c++) out[c].fill(0);
            this.frame += n;
            return true;
        }

        const sps = this.samplesPerStep;
        const k = this.smooth, kg = this.gainSmooth;
        for (let i = 0; i < n; i++) {
            if (this.running && --this.countdown <= 0) {
                this.onStep(this.frame + i);
                this.countdown += sps - this.nudge(sps);
            }
            this.drive += k * (t.drive - this.drive);
            this.rumbleAmt += k * (t.rumble - this.rumbleAmt);
            this.gain += kg * (t.gain - this.gain);
            this.filter += k * (t.filter - this.filter);
            this.res += k * (t.res - this.res);

            const kick = this.voice.tick(this.drive);
            let x = kick + this.rumble.tick(this.voice.feed, this.rumbleAmt);

            this.dcY = x - this.dcX + this.dcA * this.dcY;
            this.dcX = x;
            this.lp += this.lpA * (this.dcY - this.lp);
            x = ftanh(this.lp * (1.1 + this.drive * 0.28)) * (0.94 - this.drive * 0.04);

            // Master low-pass. Fully open, it steps aside rather than colour the top.
            const wet = Math.min(1, (1 - this.filter) * 33);
            if (wet > 0) {
                const fc = 80 * Math.pow(2, this.filter * 7.9);
                const g = Math.min(Math.tan(Math.PI * fc / this.sr), this.nyquistG);
                const q = 0.75 + this.res * 4.5;
                let y = this.svf.tick(x, g, 1 / q);
                // Near the kick's fundamental a resonant peak adds up to +15 dB:
                // pull it back there only, so a build keeps its weight.
                const low = Math.min(1, Math.max(0, (400 - fc) / 300));
                if (low > 0) y /= Math.sqrt(1 + 0.35 * (q - 0.75) * low);
                x += (y - x) * wet;
            } else {
                this.svf.tick(x, this.nyquistG, 1 / 0.75);   // keep the state warm for the next sweep
            }

            let l = x, r = x;
            if (this.spiral.busy) {
                const ppq = (this.step - this.countdown / sps) / 4;
                const sp = this.spiral;
                sp.tick(x, ppq, 60 / this.bpm, Math.min(1, this.drive) * 0.6, 1 - this.voice.bodyEnv);
                l += sp.outL;
                r += sp.outR;
            }

            const pre = this.gain * 1.25;
            l *= pre; r *= pre;
            const lg = this.limiter.gainFor(Math.max(Math.abs(l), Math.abs(r)));
            l = ftanh(l * lg * 1.35) * 0.98;
            r = ftanh(r * lg * 1.35) * 0.98;
            L[i] = Number.isFinite(l) ? l : 0;
            if (R) R[i] = Number.isFinite(r) ? r : 0;
        }
        this.spiral.endBlock();
        for (let c = 2; c < out.length; c++) out[c].set(L);
        this.frame += n;
        return true;
    }
}

if (typeof registerProcessor === 'function') registerProcessor('webkick', WebKickProcessor);
export { WebKickProcessor };
