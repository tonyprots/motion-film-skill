/**
 * flux-rope.js: an eruptive, line-tied flux rope. Apex height obeys the torus-instability balance (hoop force vs. strapping field,
 * Kliem & Toeroek 2006); the axis, its sub-surface image current and its twisted strands are rebuilt from that height each step.
 */
import { chargeField, MAX_SEG, P } from './solar-field.js';
import { V } from '../../core/math.js';
const K = 64; // axis samples
export class FluxRope {
  constructor(gpu, { charges, strands, foot = 0.14, height = 0.095, twist = 1.75, writhe = 1.6, tilt = 0.1, speed = 1, trigger = 1.3, wind = 0.3 }) {
    Object.assign(this, { gpu, strands, foot, twist, writhe, tilt, speed, trigger, wind, h0: height, h: height, v: 0, time: 0, charges });
    this.h0 = height; this.lam = 1.9; this.B0 = this.strap(height); this.I0 = this.B0 * height / this.lam;
    this.U = gpu.uniforms('Rope', { axis: `vec4f[${K}]`, nrm: `vec4f[${K}]`, twist: 'f32', count: 'u32', time: 'f32', fray: 'f32' }, { count: strands.length / 4 });
    this.seeds = gpu.buffer(strands);
    this.kernel = gpu.kernel({ label: 'rope-strands', code: /* wgsl */`
      #include <noise>
      ${this.U.wgsl}
      @group(0) @binding(0) var<uniform> r: Rope; @group(0) @binding(1) var<storage, read> seeds: array<vec4f>; @group(0) @binding(2) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(3) var<storage, read_write> state: array<vec4f>;
      fn cat(a: vec4f, b: vec4f, c: vec4f, d: vec4f, t: f32) -> vec4f { return b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a))); }
      fn place(sd: vec4f, x: f32) -> vec3f { let q = x * ${K - 1}.0; let i = min(i32(q), ${K - 2}); let f = q - f32(i); let a = max(i - 1, 0); let d = min(i + 2, ${K - 1});
        let c = cat(r.axis[a], r.axis[i], r.axis[i + 1], r.axis[d], f); let tn = normalize(r.axis[i + 1].xyz - r.axis[i].xyz); var n = mix(r.nrm[i].xyz, r.nrm[i + 1].xyz, f); n = normalize(n - tn * dot(n, tn)); let b = cross(tn, n);
        // braided, frozen-in irregularity in material coordinates
        let e = vec2f(gnoise(vec3f(x * 7.0, sd.x * 3.0 + sd.w * 4.0, sd.y * 1.3)), gnoise(vec3f(x * 9.0 + 7.0, sd.y * 1.5, sd.x * 3.0 + sd.w * 3.0))) + 0.4 * vec2f(gnoise(vec3f(x * 27.0, sd.w * 17.0, sd.y)), gnoise(vec3f(x * 27.0, sd.y, sd.w * 17.0 + 5.0)));
        let ang = sd.y + 6.2831853 * r.twist * (x - 0.5) + e.x * r.fray; let rad = c.w * max(sd.x * (1.0 + 0.55 * e.y * r.fray), 0.0); return c.xyz + rad * (cos(ang) * n + sin(ang) * b); }
      @compute @workgroup_size(32) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x >= r.count) { return; } var s = 0.0; var l = vec3f(0.0);
        for (var i = 0u; i < ${P}u; i++) { let p = place(seeds[id.x], f32(i) / ${P - 1}.0); if (i > 0u) { s += distance(p, l); } l = p; pos[id.x * ${P}u + i] = vec4f(p, s); } state[id.x] = vec4f(0.0, s, 0.0, 1.0); }` });
    this.build();
  }
  /** Horizontal strapping field above the inversion line at height h. */
  strap(h) { return Math.hypot(...chargeField(this.charges, [0, 1 + h, 0]).filter((_, i) => i !== 1)); }
  current(h = this.h) { const k = (x) => x ** -0.3 * (1 + (x / 0.35) ** 2) ** -0.4; return this.I0 * k(h) / k(this.h0); } // reconnection feeds the rope at first, then expansion dilutes it
  step(dt) {
    for (let n = Math.max(1, Math.ceil(dt / 0.004)), k = dt / n; n--;) {
      this.time += k; const t = this.time - this.trigger, I = this.current(), hoop = I * this.lam / this.h, strap = this.strap(this.h) * (1 - 0.14 * Math.min(1, Math.max(0, (t + 1) / 1.2))); // flux cancellation weakens the strapping field
      let a = 16 * this.speed ** 2 * I / this.I0 * (hoop - strap) / this.B0 * Math.min(1, Math.max(0, t + 1.2)); if (this.h <= this.h0 && a < 0) a = 0;
      const w = this.wind * this.speed, d = this.v - w; if (d > 0) a -= 6 * d * d; else if (this.h > 0.6) a += -d * 0.8; // aerodynamic coupling to the ambient flow
      this.v += a * k; this.h = Math.max(this.h0, this.h + this.v * k);
    }
    this.build();
  }
  /** Axis curve at parameter x in 0..1 for the current height. */
  axis(x) {
    const h = this.h, c = Math.cos(Math.PI * x), s = Math.sin(Math.PI * x), f = this.foot, W = f + 0.72 * Math.max(0, h - f); const X = -c * (f + (W - f) * s ** 1.1);
    const rise = Math.min(1, Math.max(0, (h - this.h0) / 0.55)), ang = 0.22 + this.writhe * rise * (1.6 - 0.6 * rise) * s * s; const skew = rise * Math.sin(2 * Math.PI * x) * s; // the two legs never rise alike
    const y = Math.sqrt(1 - (f * c) ** 2) + h * s ** 0.92 * (1 + 0.16 * skew), lean = this.tilt * h * s * s + 0.3 * h * skew;
    return [X * Math.cos(ang), y, X * Math.sin(ang) + lean, 0.012 + 0.3 * h * s ** 1.4 / (1 + 0.12 * h) * (1 + 0.35 * skew)];
  }
  build() {
    const A = [], N = []; for (let i = 0; i < K; i++) A.push(this.axis(i / (K - 1)));
    const tan = (i) => V.norm(V.sub(A[Math.min(K - 1, i + 1)].slice(0, 3), A[Math.max(0, i - 1)].slice(0, 3))); const mid = K >> 1; let t = tan(mid), n = V.norm(V.sub([0, 1, 0], V.mul(t, t[1])));
    N[mid] = n; for (const d of [1, -1]) { let m = n; for (let i = mid + d; i >= 0 && i < K; i += d) { const q = tan(i); m = V.norm(V.sub(m, V.mul(q, V.dot(m, q)))); N[i] = m; } }
    this.axisPoints = A; this.U.set({ axis: A, nrm: N.map((m) => [...m, 0]), twist: this.twist, time: this.time, fray: 1 });
  }
  /** Current segments: the arch plus its image under inversion in the photosphere (keeps the surface flux approximately line-tied). */
  segments() {
    const n = MAX_SEG / 2, mid = [], dl = [], pts = []; for (let i = 0; i <= n; i++) pts.push(this.axis(1 - i / n));
    const inv = pts.map((p) => { const l = p[0] ** 2 + p[1] ** 2 + p[2] ** 2; return [p[0] / l, p[1] / l, p[2] / l, p[3] / l]; }).reverse();
    for (const c of [pts, inv]) for (let i = 0; i < n; i++) { const a = c[i], b = c[i + 1]; mid.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, Math.max(0.008, (a[3] + b[3]) * 0.4)]); dl.push([b[0] - a[0], b[1] - a[1], b[2] - a[2], 0]); }
    return { mid, dl, count: MAX_SEG, current: this.current() };
  }
  /** Write strands into the first slots of a FieldLines position buffer. */
  write(lines) { this.kernel.over({ r: this.U, seeds: this.seeds, pos: lines.pos, state: lines.state }, this.strands.length / 4); }
  destroy() { this.U.destroy(); this.seeds.destroy(); }
}
