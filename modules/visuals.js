/**
 * Visuals: one full-screen WebGL2 pass, no framebuffers.
 *
 * The picture is a vibrating plate. Chladni nodal lines (where the plate
 * stays still) are drawn as hairlines, with sand dots gathering on them. Each
 * kick sends a pressure wave out from the centre (or from the finger, for a
 * hit played on the plate) that bends the lines as it passes. In the middle sits the speaker cone, ringed by a polar oscilloscope
 * of the real output waveform.
 *
 * Every input is analytic (hit times and macro values from the audio thread),
 * so nothing here needs an FFT, a feedback buffer or a blur chain.
 */

import { RED_ZONE } from './kick-worklet.js';

const VERT = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
void main(){ gl_Position = vec4(P[gl_VertexID], 0.0, 1.0); }`;

export const MAX_WAVES = 6;
export const LOOKS = ['PAPER', 'WEAVE', 'RIBS', 'CHROME'];
const CONE_RADIUS = 0.16;          // share of the short side, as in the shader
// On the start screen the cone sits this share of the height below centre, to
// leave room above it for the warning and the title.
export const START_LIFT = 0.07;

const FRAG = `#version 300 es
precision highp float;
out vec4 fragColor;

uniform vec2  uRes;
uniform float uTime, uKick, uDrive, uRumble, uFilter, uThump, uIdle, uInvert, uMotion;
uniform vec2  uModeA, uModeB;
uniform float uModeMix;
uniform float uSkinA, uSkinB, uSkinMix;   // looks being morphed, 0..3
uniform float uSpiral;                    // the spiral throw, 0..1
uniform float uLift;                      // the cone sits this share of the height below centre
uniform vec3  uAccent;
uniform float uAge[${MAX_WAVES}];
uniform float uVel[${MAX_WAVES}];
uniform vec2  uOrig[${MAX_WAVES}];        // where each wave starts, in plate units
uniform vec4  uPad;                       // finger x, y (plate units), touch ring, crosshair
uniform sampler2D uScope;

const float PI = 3.14159265;
const vec3 INK = vec3(0.925, 0.918, 0.894);
const vec3 BG  = vec3(0.031, 0.031, 0.035);

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hairline(float d, float w){ return 1.0 - smoothstep(0.0, w, abs(d)); }
float red(float v){ return smoothstep(${RED_ZONE.toFixed(2)}, 1.0, v); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float chladni(vec2 q, vec2 nm){
  vec2 a = cos(nm.x * PI * q), b = cos(nm.y * PI * q);
  return a.x * b.y - b.x * a.y;
}
float plate(vec2 q){ return mix(chladni(q, uModeA), chladni(q, uModeB), uModeMix); }

// ---- Looks. k is a uniform, so the branches (and fwidth inside them) are uniform. ----

// Plate: 0 paper hairlines, 1 topographic contours, 2 bold ribs, 3 chrome hairlines.
float plateLook(int k, float f, float w){
  if (k == 1){
    float c = f * 3.0;
    float cw = fwidth(c) * 1.3;
    return hairline(f, w) + 0.35 * hairline(fract(c + 0.5) - 0.5, cw);
  }
  if (k == 2) return 0.9 * hairline(f, w * 1.7);
  return hairline(f, w);
}
float sandLook(int k){ return k == 1 ? 0.7 : k == 2 ? 1.6 : 1.0; }

// Cone interior, rr = r / R0 in 0..1, pc = p / R0. last = age of the latest hit.
vec3 coneLook(int k, vec2 pc, float rr, float exc, float last, float xD){
  vec3 col = BG * 0.6;
  float hitE = exp(-last * 7.0);
  if (k == 0){            // PAPER: rings that rush outward on each hit
    float ph = pow(rr, 1.0 + exc * 0.8) * 7.0 - hitE * 1.2;
    float ring = fract(ph);
    float w = fwidth(ph) * 1.5;
    float l = hairline(min(ring, 1.0 - ring), w) * step(0.36, rr);
    col += INK * l * (0.10 + exc * 0.4);
  } else if (k == 1){     // WEAVE: twill with a sheen that sweeps across on the hit
    vec2 g = rot(0.785) * pc * 11.0;
    vec2 cell = floor(g), fr = fract(g);
    float over = mod(cell.x + cell.y, 2.0);
    float t = mix(fr.y, fr.x, over);
    float thread = sin(t * PI);
    float sweep = dot(pc, vec2(0.7071)) - (1.6 - last * 5.0);
    float sheen = exp(-sweep * sweep * 10.0) * hitE;
    col += INK * thread * (0.035 + 0.04 * rr) + INK * thread * sheen * 0.45;
  } else if (k == 2){     // RIBS: radial ribs that twist with the excursion
    float a = atan(pc.y, pc.x) / (2.0 * PI);
    float ph = a * 24.0 + rr * exc * 0.9;
    float rib = fract(ph);
    float w = fwidth(ph) * 1.4;
    float l = hairline(min(rib, 1.0 - rib), w) * step(0.36, rr);
    float shade = 0.5 + 0.5 * cos(ph * 2.0 * PI);
    col += INK * (l * (0.14 + exc * 0.45) + shade * 0.025 * rr);
  } else {                // CHROME: a concave metal cone lit from the top left
    float slope = 0.55 + exc * 0.9;
    vec3 n = normalize(vec3(-normalize(pc + 1e-5) * slope * smoothstep(0.0, 0.2, rr), 1.0));
    vec3 L = normalize(vec3(-0.5, 0.6, 0.65));
    float diff = max(dot(n, L), 0.0);
    float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 36.0);
    float env = 0.5 + 0.5 * sin((n.x * 3.0 + n.y * 2.0) * 6.2832 + uTime * 0.25);
    col += INK * (diff * 0.05 + env * 0.035) + INK * spec * (0.25 + uKick * 0.9) + uAccent * spec * xD * 0.6;
  }
  return col;
}

// Scope trace: 0 solid, 1 dashed, 2 double trace, 3 solid with a wide halo.
float scopeLook(int k, float ds, float dw, float u){
  float l = hairline(ds, dw);
  if (k == 1) return l * step(0.42, fract(u * 40.0 - uTime * 0.6));
  if (k == 2) return l + 0.55 * hairline(ds + 0.014, dw);
  return l;
}
float haloLook(int k){ return k == 3 ? 2.2 : k == 1 ? 0.6 : 1.0; }

void main(){
  float s = min(uRes.x, uRes.y);
  vec2 p = (gl_FragCoord.xy - vec2(0.5, 0.5 - uLift) * uRes) / s;   // the short side spans -0.5..0.5
  int kA = int(uSkinA + 0.5), kB = int(uSkinB + 0.5);
  float km = uSkinMix;

  // Red zones: how far each macro is past ${RED_ZONE.toFixed(2)} (the filter's is at the bottom).
  float xD = red(uDrive), xR = red(uRumble), xT = red(uThump);
  float xF = smoothstep(0.15, 0.0, uFilter);

  // Rumble shakes the plate, one random offset per frame; much more in the red.
  float shake = (0.006 + xR * 0.03) * uRumble * uKick * uMotion;
  p += (vec2(hash(vec2(uTime, 1.0)), hash(vec2(uTime, 2.0))) - 0.5) * shake;
  float r = length(p);

  // Pressure waves: Gaussian shells travelling out from the cone, or the finger.
  float disp = 0.0, shell = 0.0;
  float speed = 0.62 - xT * 0.22;
  for (int i = 0; i < ${MAX_WAVES}; i++){
    float a = uAge[i];
    if (a < 0.0 || a > 2.4) continue;
    float R = 0.08 + a * speed;
    float w = 0.02 + a * (0.06 + xT * 0.06);
    float x = (length(p - uOrig[i]) - R) / w;
    float g = exp(-x * x) * uVel[i] * exp(-a * 1.8);
    disp -= g * sign(x);                                 // compression front, rarefaction tail
    shell += g;
  }

  // ---- Plate ----
  vec2 q = p * 2.4 * (1.0 + disp * (0.035 + xT * 0.08));
  // The spiral throw winds the plate into a vortex, tightest at the centre.
  if (uSpiral > 0.001) q = rot(uSpiral * (4.0 * exp(-r * 2.5) + uTime * 1.5)) * q;
  q += vec2(sin(q.y * 3.0 + uTime * 9.0), cos(q.x * 3.0 + uTime * 7.0)) * xR * 0.06 * uKick * uMotion;
  float f = plate(q);
  float fw = fwidth(f);
  float soft = mix(4.0, 1.0, uFilter);                   // a closed filter blurs the lines
  float w = fw * 1.25 * soft * (1.0 + xD * 2.5);
  vec3 lines;
  if (xD > 0.001){
    // Red-zone drive splits the lines into colour fringes.
    float o = fw * 2.5 * xD;
    lines = vec3(mix(plateLook(kA, f - o, w), plateLook(kB, f - o, w), km),
                 mix(plateLook(kA, f, w),     plateLook(kB, f, w),     km),
                 mix(plateLook(kA, f + o, w), plateLook(kB, f + o, w), km));
  } else {
    lines = vec3(mix(plateLook(kA, f, w), plateLook(kB, f, w), km));
  }
  float lineGain = mix(0.08 + uDrive * 0.08, 0.10, uIdle) + uKick * (0.45 + uDrive * 0.3) * mix(0.5, 1.0, uMotion) + shell * 0.5;
  lineGain *= 1.0 - xF * 0.85;
  vec3 ink = mix(INK, uAccent, xD * 0.65);

  // ---- Sand: a dot lattice that lights up where the plate is still ----
  float cell = s / 64.0;
  vec2 cid = floor(gl_FragCoord.xy / cell);
  float tick = floor(uTime * 12.0);
  vec2 jitter = (vec2(hash(cid + tick), hash(cid.yx + 7.0 + tick)) - 0.5) * uKick * (0.5 + xR) * uMotion;
  vec2 cc = (cid + 0.5 + jitter) * cell;
  vec2 cq = (cc - vec2(0.5, 0.5 - uLift) * uRes) / s * 2.4 * (1.0 + disp * 0.035);
  float still = exp(-abs(plate(cq)) * 9.0);
  float big = mix(sandLook(kA), sandLook(kB), km);
  float dotR = cell * (0.06 + 0.10 * still) * big;
  float dotm = 1.0 - smoothstep(dotR - 0.75, dotR + 0.75, length(gl_FragCoord.xy - cc));
  float sand = dotm * (0.10 + still * (0.35 + uKick * 0.6)) * (1.0 - xF);

  vec3 col = BG + ink * lines * lineGain + INK * sand + INK * shell * 0.05;
  col += INK * uKick * xD * 0.05 * uMotion;              // the whole room flashes in the red (not in CALM)

  // ---- Cone ----
  float exc = uKick * (0.5 + 0.5 * uThump + xT * 0.8);
  float R0 = ${CONE_RADIUS.toFixed(2)} * (1.0 + exc * 0.06);
  float aa = fwidth(r) * 1.5;
  if (r < R0 + 0.01){
    float coneMask = 1.0 - smoothstep(R0 - aa, R0 + aa, r);
    float last = uAge[0] < 0.0 ? 9.0 : uAge[0];
    vec2 pc = p / R0;
    float rr = r / R0;
    vec3 cone = mix(coneLook(kA, pc, rr, exc, last, xD), coneLook(kB, pc, rr, exc, last, xD), km);
    col = mix(col, cone, coneMask);
    float capR = R0 * 0.34 * (1.0 + exc * 0.25);
    float cap = 1.0 - smoothstep(capR - aa, capR + aa, r);
    float dome = 1.0 - dot(pc, pc) / (0.34 * 0.34);       // a soft highlight on the dust cap
    col = mix(col, INK * (0.07 + exc * 0.5) + INK * max(dome, 0.0) * 0.06, cap);
  }
  col += INK * hairline(r - R0, aa) * (0.45 + exc * 0.5);
  // Filter red zone: the cone edge glows with the resonance.
  col += uAccent * exp(-abs(r - R0) * 40.0) * xF * (0.35 + uKick * 0.6);

  // ---- Polar oscilloscope of the real waveform (mirrored, so there is no seam) ----
  float ang = atan(p.y, p.x);
  float u = abs(ang) / PI;
  float v = texture(uScope, vec2(u, 0.5)).r * 2.0 - 1.0;
  float R1 = R0 + 0.045;
  float ds = r - (R1 + v * (0.06 + uDrive * 0.05 + xD * 0.05));
  float dw = fwidth(ds) * 1.4 * (1.0 + xD);
  float sl = mix(scopeLook(kA, ds, dw, u), scopeLook(kB, ds, dw, u), km);
  float halo = exp(-abs(ds) * 90.0) * (0.12 + uDrive * 0.5) * mix(haloLook(kA), haloLook(kB), km);
  col += uAccent * (sl * (0.85 + uKick * 0.6) + halo * (0.4 + uKick));

  // ---- Spiral arms: two logarithmic arms turning outward while the throw rings ----
  if (uSpiral > 0.001){
    float ph = ang / PI - log(max(r, 1e-3)) * 1.6 + uTime * 0.8;
    // Analytic line width: fwidth would spike where atan wraps.
    float aw = sqrt(1.0 / (PI * PI) + 2.56) / (max(r, 1e-3) * s) * 1.6;
    float arm = hairline(fract(ph) - 0.5, aw) * smoothstep(R1, R1 + 0.06, r) * (1.0 - smoothstep(0.6, 1.0, r));
    col += uAccent * arm * uSpiral * 0.9;
  }

  // ---- XY pad: a ring under the finger, a crosshair while it drags ----
  if (uPad.z + uPad.w > 0.001){
    vec2 d = p - uPad.xy;
    float pr = length(d);
    float pw = 1.5 / s;
    col += uAccent * hairline(pr - 0.028, pw) * uPad.z;
    col += uAccent * (hairline(d.x, pw) + hairline(d.y, pw)) * step(0.045, pr) * uPad.w * 0.35;
  }

  // ---- Finish ----
  col *= 1.0 - (0.35 + xF * 0.4) * smoothstep(0.45 - xF * 0.2, 1.0, r);   // vignette
  col += (hash(gl_FragCoord.xy + fract(uTime * 7.31) * 97.0) - 0.5) * (0.035 + uRumble * 0.04 + xR * 0.05);
  col = mix(col, 1.0 - col, uInvert);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const SCALES = [1, 0.8, 0.66, 0.5];

export class Visuals {
    constructor(canvas) {
        this.canvas = canvas;
        this.ok = false;
        this.scaleIdx = 0;
        this.frameTimes = [];
        this.lastDowngrade = 0;
        this.stableSince = 0;
        const gl = canvas.getContext('webgl2', {
            alpha: false, antialias: false, depth: false, stencil: false,
            preserveDrawingBuffer: false, powerPreference: 'default',
        });
        if (!gl) return;
        this.gl = gl;
        try {
            this.prog = this.program(VERT, FRAG);
        } catch (err) {
            console.error(err);
            return;
        }
        this.u = {};
        const n = gl.getProgramParameter(this.prog, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
            const info = gl.getActiveUniform(this.prog, i);
            const name = info.name.replace(/\[0\]$/, '');
            this.u[name] = gl.getUniformLocation(this.prog, info.name);
        }
        this.vao = gl.createVertexArray();
        this.scopeTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.scopeTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(256).fill(128));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

        const coarse = matchMedia('(pointer: coarse)').matches;
        this.dprCap = coarse ? 1.25 : 1.5;
        canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; });
        this.ok = true;
        this.resize();
    }

    program(vs, fs) {
        const gl = this.gl;
        const p = gl.createProgram();
        for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
            const sh = gl.createShader(type);
            gl.shaderSource(sh, src);
            gl.compileShader(sh);
            if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
            gl.attachShader(p, sh);
            gl.deleteShader(sh);
        }
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        return p;
    }

    /** Size the drawing buffer from the CSS box; cheap, as there are no framebuffers. */
    resize() {
        // The cone radius in CSS pixels, for the start button drawn over it.
        const css = Math.min(this.canvas.clientWidth, this.canvas.clientHeight) * CONE_RADIUS;
        document.documentElement.style.setProperty('--cone', css.toFixed(2) + 'px');
        document.documentElement.style.setProperty('--lift', (this.canvas.clientHeight * START_LIFT).toFixed(2) + 'px');
        if (!this.ok) return;
        const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap) * SCALES[this.scaleIdx];
        const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
        const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
        if (w !== this.canvas.width || h !== this.canvas.height) {
            this.canvas.width = w;
            this.canvas.height = h;
        }
    }

    get pixels() { return this.canvas.width * this.canvas.height; }

    /** Client px to the shader's plate units (short side -0.5..0.5, y up). */
    toPlate(cx, cy, lift) {
        const r = this.canvas.getBoundingClientRect();
        const s = Math.min(r.width, r.height);
        return [(cx - r.left - r.width / 2) / s, (r.height * (0.5 + lift) - (cy - r.top)) / s];
    }

    /**
     * Step the render scale down fast when drawn frames run late, and back up
     * only after a long quiet stretch. `budgetMs` is the interval the loop is
     * aiming for; the mean is used because frame skipping on 90 or 120 Hz
     * screens makes single intervals uneven by design.
     */
    adapt(now, budgetMs) {
        const ft = this.frameTimes;
        if (this.lastDraw) ft.push(now - this.lastDraw);
        this.lastDraw = now;
        if (ft.length < 45) return;
        let mean = 0;
        for (const d of ft) mean += d;
        mean /= ft.length;
        ft.length = 0;
        if (mean > budgetMs * 1.3 && this.scaleIdx < SCALES.length - 1) {
            this.scaleIdx++;
            this.lastDowngrade = now;
            this.stableSince = 0;
            this.resize();
        } else if (mean < budgetMs * 1.08 && this.scaleIdx > 0) {
            if (!this.stableSince) this.stableSince = now;
            if (now - this.stableSince > 10000 && now - this.lastDowngrade > 30000) {
                this.scaleIdx--;
                this.stableSince = 0;
                this.resize();
            }
        } else {
            this.stableSince = 0;
        }
    }

    resetTiming() { this.lastDraw = 0; this.frameTimes.length = 0; }

    draw(s, scopeBytes) {
        if (!this.ok) return;
        const gl = this.gl, u = this.u;
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.useProgram(this.prog);
        gl.bindVertexArray(this.vao);
        gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
        gl.uniform1f(u.uTime, s.time);
        gl.uniform1f(u.uKick, s.kick);
        gl.uniform1f(u.uDrive, s.drive);
        gl.uniform1f(u.uRumble, s.rumble);
        gl.uniform1f(u.uFilter, s.filter);
        gl.uniform1f(u.uThump, s.thump);
        gl.uniform1f(u.uIdle, s.idle);
        gl.uniform1f(u.uInvert, s.invert);
        gl.uniform1f(u.uMotion, s.motion);
        gl.uniform2f(u.uModeA, s.modeA[0], s.modeA[1]);
        gl.uniform2f(u.uModeB, s.modeB[0], s.modeB[1]);
        gl.uniform1f(u.uModeMix, s.modeMix);
        gl.uniform1f(u.uSkinA, s.skinA);
        gl.uniform1f(u.uSkinB, s.skinB);
        gl.uniform1f(u.uSkinMix, s.skinMix);
        gl.uniform1f(u.uSpiral, s.spiral);
        gl.uniform1f(u.uLift, s.lift);
        gl.uniform3f(u.uAccent, s.accent[0], s.accent[1], s.accent[2]);
        gl.uniform1fv(u.uAge, s.ages);
        gl.uniform1fv(u.uVel, s.vels);
        gl.uniform2fv(u.uOrig, s.origs);
        gl.uniform4f(u.uPad, s.pad[0], s.pad[1], s.pad[2], s.pad[3]);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.scopeTex);
        if (scopeBytes) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.UNSIGNED_BYTE, scopeBytes);
        gl.uniform1i(u.uScope, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
}
