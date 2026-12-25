/**
 * thin-film.js: a sheet of viscous liquid on a closed tube, simulated with the lubrication (thin-film) equation. Needs only core/gpu.js.
 *
 *   h_t + div( h^3 (F - grad P) ) = source,     P = -G' lap(h + b) - G' h / r^2  - Pi(h) + g (y + n_y h)
 *
 * h: thickness (m) on an ns x nt periodic grid (along x around the tube). b: relief of the solid. G' = surface tension / 3 mu, g = rho g / 3 mu,
 * F: drive along the tube / 3 mu. Pi(h) = B((h0/h)^3 - (h0/h)^2) is the disjoining pressure: it sets the contact angle and leaves a film h0 on "dry" stone.
 * Explicit, conservative finite volumes: the step is set by surface tension (dt ~ dx^4), so a frame takes hundreds of tiny, very cheap steps.
 */
export class ThinFilm {
  /**
   * surface: { ns, nt, length, geo: Float32Array(ns*nt*4) = [height y, normal y, metres per cell along s, radius], relief: Float32Array(ns*nt) }
   * opts: h0, tension, gravity, angle (deg), hmax (mobility cap, sets the step), drive: Float32Array(ns*nt) force along +s, source: Float32Array(ns*nt) rate 1/s, wet: Float32Array contact angle factor, initial: Float32Array(ns*nt)
   */
  constructor(gpu, surface, { h0 = 0.0015, tension = 0.045, gravity = 400, angle = 55, hmax = 0.03, drive, source, wet, initial }) {
    const { ns, nt } = surface, n = ns * nt; Object.assign(this, { gpu, ns, nt, h0, acc: 0 });
    const cs = surface.length / ns; let rmin = 1e9; for (let i = 0; i < n; i++) rmin = Math.min(rmin, surface.geo[i * 4 + 3]);
    let sm = 1e9; for (let i = 0; i < n; i++) sm = Math.min(sm, surface.geo[i * 4 + 2]);
    const a = Math.min(sm, cs), b = rmin * 2 * Math.PI / nt, lap = 4 / (a * a) + 4 / (b * b);
    this.dt = 1.5 / (tension * hmax ** 3 * lap * lap);
    const aux = new Float32Array(n * 4); for (let i = 0; i < n; i++) { aux[i * 4] = surface.relief[i]; aux[i * 4 + 1] = drive ? drive[i] : 0; aux[i * 4 + 2] = source ? source[i] : 0; aux[i * 4 + 3] = wet ? wet[i] : 1; }
    this.geo = gpu.buffer(surface.geo); this.aux = gpu.buffer(aux); this.a = gpu.buffer(initial || new Float32Array(n).fill(h0)); this.b = gpu.buffer(n * 4); this.p = gpu.buffer(n * 4);
    this.U = gpu.uniforms('FilmU', { dt: 'f32', h0: 'f32', tension: 'f32', gravity: 'f32', angle: 'f32', hmax: 'f32', dth: 'f32', inlet: 'f32' }, { dt: this.dt, h0, tension, gravity, angle: angle * Math.PI / 180, hmax, dth: 2 * Math.PI / nt, inlet: 0.02 });
    const code = /* wgsl */`
${this.U.wgsl}
const NS = ${ns}u; const NT = ${nt}u;
@group(0) @binding(0) var<uniform> u: FilmU;
@group(0) @binding(1) var<storage, read> h: array<f32>;
@group(0) @binding(2) var<storage, read_write> hOut: array<f32>;
@group(0) @binding(3) var<storage, read_write> p: array<f32>;
@group(0) @binding(4) var<storage, read> geo: array<vec4f>;
@group(0) @binding(5) var<storage, read> aux: array<vec4f>;
fn cube(x: f32) -> f32 { let a = min(x, u.hmax); return a * a * a; }
@compute @workgroup_size(16, 8) fn pressure(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; let j = g.y; if (i >= NS || j >= NT) { return; }
  let c = j * NS + i; let w = j * NS + (i + NS - 1u) % NS; let e = j * NS + (i + 1u) % NS; let s = ((j + NT - 1u) % NT) * NS + i; let n = ((j + 1u) % NT) * NS + i;
  let q = geo[c]; let a = aux[c]; let hc = h[c]; let v = hc + a.x; let dt = q.w * u.dth;
  let lap = (h[w] + aux[w].x + h[e] + aux[e].x - 2.0 * v) / (q.z * q.z) + (h[s] + aux[s].x + h[n] + aux[n].x - 2.0 * v) / (dt * dt);
  let k = u.h0 / max(hc, 0.2 * u.h0); let B = 2.0 * u.tension * (1.0 - cos(u.angle * a.w)) / u.h0;
  p[c] = -u.tension * (lap + hc / (q.w * q.w)) - B * (k * k * k - k * k) + u.gravity * (q.x + q.y * hc / (1.0 + hc * hc * 900.0));   // the weight of a thick drop levels off, so pendants stay round
}
@compute @workgroup_size(16, 8) fn advance(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; let j = g.y; if (i >= NS || j >= NT) { return; }
  let c = j * NS + i; let w = j * NS + (i + NS - 1u) % NS; let e = j * NS + (i + 1u) % NS; let s = ((j + NT - 1u) % NT) * NS + i; let n = ((j + 1u) % NT) * NS + i;
  let q = geo[c]; let a = aux[c]; let hc = h[c]; let m = cube(hc); let r = q.w * u.dth; let pc = p[c];
  let de = 0.5 * (q.z + geo[e].z); let dw = 0.5 * (q.z + geo[w].z);
  let fe = 0.5 * (m + cube(h[e])) * (0.5 * (a.y + aux[e].y) - (p[e] - pc) / de);
  let fw = 0.5 * (m + cube(h[w])) * (0.5 * (a.y + aux[w].y) - (pc - p[w]) / dw);
  let fn_ = 0.5 * (m + cube(h[n])) * (pc - p[n]) / r * 0.5 * (q.z + geo[n].z);
  let fs = 0.5 * (m + cube(h[s])) * (p[s] - pc) / r * 0.5 * (q.z + geo[s].z);
  let v = hc - u.dt * ((fe - fw) / q.z + (fn_ - fs) / (r * q.z)) + u.dt * a.z * (u.inlet - hc);
  hOut[c] = clamp(v, 0.3 * u.h0, 0.12);
}`;
    this.kp = gpu.kernel({ code, entry: 'pressure', label: 'filmPressure' }); this.ka = gpu.kernel({ code, entry: 'advance', label: 'filmAdvance' });
  }
  /** Current thickness: array<f32>, index = j * ns + i. */
  get height() { return this.a; }
  /** Advance by dt seconds; inlet = thickness fed at the source. Returns the number of steps taken. */
  async update(dt, inlet) {
    this.acc += dt; let n = Math.floor(this.acc / this.dt / 2 + 1e-6) * 2; this.acc -= n * this.dt; if (inlet !== undefined) this.U.set({ inlet }); const total = n;
    const gx = Math.ceil(this.ns / 16), gy = Math.ceil(this.nt / 8), io = (h, hOut) => ({ u: this.U, h, hOut, p: this.p, geo: this.geo, aux: this.aux }), A = io(this.a, this.b), B = io(this.b, this.a);
    while (n > 0) {
      const m = Math.min(n, 1500); n -= m; const pass = this.gpu.enc.beginComputePass({ label: 'film' });
      for (let k = 0; k < m; k++) { const b = k & 1 ? B : A; pass.setPipeline(this.kp.pipeline); this.kp.bind(pass, b); pass.dispatchWorkgroups(gx, gy); pass.setPipeline(this.ka.pipeline); this.ka.bind(pass, b); pass.dispatchWorkgroups(gx, gy); }
      pass.end(); if (n > 0) await this.gpu.sync();
    }
    return total;
  }
  destroy() { for (const b of [this.geo, this.aux, this.a, this.b, this.p, this.U]) b.destroy(); }
}
