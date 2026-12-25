/**
 * filmflow.js — two-dimensional flow of a soap film on a closed spherical bubble (unit sphere, +Y up). Needs only core/gpu.js + core/wgsl.
 *
 * The sphere is covered by two overlapping stereographic charts (top and bottom). The projection is conformal, so with the scale factor
 * L = 2 / (1 + |p|^2) every operator stays a plain Cartesian one: curl u = lap(psi) / L^2, dp/dt = perp(grad psi) / L^2. No poles, no face seams.
 *   D w/Dt = -drag w + G (grad b x grad y) + stirring     w: vorticity, b = h / h0: a thick patch is heavy and sinks
 *   lap(psi) - (eps L)^2 psi = L^2 w                       multigrid, charts coupled through their overlap
 *   D h/Dt = -div(h m(h) g_t) + regeneration + collapse    h: thickness (nm); collapse = the jump to common black film
 */
const FIELDS = { n: 'u32', m: 'u32', dt: 'f32', time: 'f32', gravity: 'f32', drag: 'f32', drain: 'f32', stir: 'f32', regen: 'f32', relax: 'f32', top: 'f32', bottom: 'f32', black: 'f32', seed: 'f32', jets: 'f32', plume: 'f32' };
export const EXTENT = 1.3; // half-size of a chart in stereographic units; the unit disc is the hemisphere

/** Chart helpers. `chart` 0 = top, 1 = bottom. p <-> direction; chartFlip moves a point to the other chart. */
export const chartWGSL = /* wgsl */`
const EXTENT = ${EXTENT};
struct ChartPoint { c: u32, p: vec2f }
fn chartOf(d: vec3f) -> ChartPoint { if (d.y >= 0.0) { return ChartPoint(0u, d.xz / (1.0 + d.y)); } return ChartPoint(1u, vec2f(d.x, -d.z) / (1.0 - d.y)); }
fn chartDir(c: u32, p: vec2f) -> vec3f { let r = dot(p, p); let v = vec3f(2.0 * p.x, 1.0 - r, 2.0 * p.y) / (1.0 + r); return select(v, v * vec3f(1.0, -1.0, -1.0), c == 1u); }
fn chartFlip(p: vec2f) -> vec2f { return vec2f(p.x, -p.y) / max(dot(p, p), 1e-6); }
fn chartHome(c: u32, p: vec2f) -> ChartPoint { if (dot(p, p) > 1.0) { return ChartPoint(c ^ 1u, chartFlip(p)); } return ChartPoint(c, p); }
`;
/** Samplers for a two-chart field in a storage buffer: NAME(chart, p) is Catmull-Rom (clamped), NAMELin is bilinear. `size` is a WGSL u32 expression. */
export const fieldWGSL = (name, buf, size, type = 'f32') => /* wgsl */`
fn ${name}At(c: u32, i: vec2i) -> ${type} { let n = i32(${size}); let q = clamp(i, vec2i(0), vec2i(n - 1)); return ${buf}[(i32(c) * n + q.y) * n + q.x]; }
fn ${name}Lin(c: u32, s: vec2f) -> ${type} { let x = (s / EXTENT * 0.5 + 0.5) * f32(${size}) - 0.5; let i = vec2i(floor(x)); let u = fract(x);
  return mix(mix(${name}At(c, i), ${name}At(c, i + vec2i(1, 0)), u.x), mix(${name}At(c, i + vec2i(0, 1)), ${name}At(c, i + vec2i(1, 1)), u.x), u.y); }
fn ${name}(c: u32, s: vec2f) -> ${type} { let x = (s / EXTENT * 0.5 + 0.5) * f32(${size}) - 0.5; let i = vec2i(floor(x)); let u = fract(x);
  let wx = vec4f(u.x * (-0.5 + u.x * (1.0 - 0.5 * u.x)), 1.0 + u.x * u.x * (-2.5 + 1.5 * u.x), u.x * (0.5 + u.x * (2.0 - 1.5 * u.x)), u.x * u.x * (-0.5 + 0.5 * u.x));
  let wy = vec4f(u.y * (-0.5 + u.y * (1.0 - 0.5 * u.y)), 1.0 + u.y * u.y * (-2.5 + 1.5 * u.y), u.y * (0.5 + u.y * (2.0 - 1.5 * u.y)), u.y * u.y * (-0.5 + 0.5 * u.y));
  var sum = ${type}(0.0); var lo = ${type}(1e9); var hi = ${type}(-1e9);
  for (var b = 0; b < 4; b++) { var r = ${type}(0.0); for (var a = 0; a < 4; a++) { let v = ${name}At(c, i + vec2i(a - 1, b - 1)); r += wx[a] * v; if ((a == 1 || a == 2) && (b == 1 || b == 2)) { lo = min(lo, v); hi = max(hi, v); } } sum += wy[b] * r; }
  return clamp(sum, lo, hi); }
`;
/** velSpline(chart, p): chart velocity from a C2 cubic B-spline of the stream function `psi`; divergence-free between grid points too, so the grid never prints into h. */
const splineVelWGSL = /* wgsl */`
fn velSpline(c: u32, s: vec2f) -> vec2f { let n = i32(f.n); let x = (s / EXTENT * 0.5 + 0.5) * f32(n) - 0.5; let i = vec2i(floor(x)); let u = fract(x); let v = 1.0 - u; var g = vec2f(0.0);
  let wx = vec4f(v.x * v.x * v.x, 4.0 + 3.0 * u.x * u.x * (u.x - 2.0), 4.0 + 3.0 * v.x * v.x * (v.x - 2.0), u.x * u.x * u.x) / 6.0; let dx = vec4f(-v.x * v.x, u.x * (3.0 * u.x - 4.0), -v.x * (3.0 * v.x - 4.0), u.x * u.x) * 0.5;
  let wy = vec4f(v.y * v.y * v.y, 4.0 + 3.0 * u.y * u.y * (u.y - 2.0), 4.0 + 3.0 * v.y * v.y * (v.y - 2.0), u.y * u.y * u.y) / 6.0; let dy = vec4f(-v.y * v.y, u.y * (3.0 * u.y - 4.0), -v.y * (3.0 * v.y - 4.0), u.y * u.y) * 0.5;
  for (var b = 0; b < 4; b++) { for (var a = 0; a < 4; a++) { let q = clamp(i + vec2i(a - 1, b - 1), vec2i(0), vec2i(n - 1)); g += psi[(i32(c) * n + q.y) * n + q.x] * vec2f(dx[a] * wy[b], wx[a] * dy[b]); } }
  let L = 2.0 / (1.0 + dot(s, s)); return vec2f(-g.y, g.x) * f32(n) / (2.0 * EXTENT * L * L); }
`;
const head = (U) => `#include <noise>\n${U.wgsl}\n@group(0) @binding(0) var<uniform> f: Flow;\n${chartWGSL}
fn cellP(i: vec2u, n: u32) -> vec2f { return ((vec2f(i) + 0.5) / f32(n) * 2.0 - 1.0) * EXTENT; }
// Drained equilibrium: silvery and thin at the top, several interference orders at the bottom.
fn profile(y: f32) -> f32 { let u = clamp(0.5 - 0.5 * y, 0.0, 1.0); return mix(f.top, f.bottom, u * (0.45 + 0.55 * u)); }
`;

export class FilmFlow {
  /** m: thickness grid per chart, n: velocity grid per chart (power of two, m must be a multiple of n). */
  constructor(gpu, { m = 2048, n = 512, seed = 1, cycles = 2 } = {}) {
    this.gpu = gpu; this.m = m; this.n = n; this.cycles = cycles; this.time = 0;
    const U = (this.U = gpu.uniforms('Flow', FIELDS, { n, m, seed })), H = head(U), cells = 2 * n * n * 4;
    this.h = gpu.pingpong({ bytes: 2 * m * m * 4 }); this.w = gpu.pingpong({ bytes: cells }); this.hc = gpu.buffer(cells); this.vel = gpu.buffer(cells * 2);
    this.kInit = gpu.kernel({ label: 'film-init', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read_write> hOut: array<f32>;
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { let d = chartDir(id.z, cellP(id.xy, f.m)); let o = f.seed * 7.31;
        let warp = 0.34 * fbm(d * vec3f(1.6, 2.4, 1.6) + o, 4); hOut[(id.z * f.m + id.y) * f.m + id.x] = max(profile(d.y + warp) * (1.0 + 0.22 * fbm(d * 5.0 + o + 40.0, 4)), 14.0); }` });
    this.kCoarse = gpu.kernel({ label: 'film-coarse', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> hIn: array<f32>; @group(0) @binding(2) var<storage, read_write> hc: array<f32>;
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { let k = f.m / f.n; var s = 0.0; for (var y = 0u; y < k; y++) { for (var x = 0u; x < k; x++) { s += hIn[(id.z * f.m + id.y * k + y) * f.m + id.x * k + x]; } } hc[(id.z * f.n + id.y) * f.n + id.x] = s / f32(k * k); }` });
    this.kVort = gpu.kernel({ label: 'film-vorticity', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> hc: array<f32>; @group(0) @binding(2) var<storage, read> wIn: array<f32>; @group(0) @binding(3) var<storage, read> vel: array<vec2f>; @group(0) @binding(4) var<storage, read_write> wOut: array<f32>;
      ${fieldWGSL('hcs', 'hc', 'f.n')} ${fieldWGSL('wS', 'wIn', 'f.n')} ${fieldWGSL('vS', 'vel', 'f.n', 'vec2f')}
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { let p = cellP(id.xy, f.n); let k = (id.z * f.n + id.y) * f.n + id.x; if (dot(p, p) > 1.17) { wOut[k] = 0.0; return; }
        let mid = p - 0.5 * f.dt * vSLin(id.z, p); let b = chartHome(id.z, p - f.dt * vSLin(id.z, mid)); var w = wS(b.c, b.p); let i = vec2i(id.xy); let dx = 2.0 * EXTENT / f32(f.n);
        let g = vec2f(hcsAt(id.z, i + vec2i(1, 0)) - hcsAt(id.z, i - vec2i(1, 0)), hcsAt(id.z, i + vec2i(0, 1)) - hcsAt(id.z, i - vec2i(0, 1))) / (2.0 * dx * 500.0);
        w += f.dt * f.gravity * (g.x * p.y - g.y * p.x) * select(1.0, -1.0, id.z == 1u);
        let d = chartDir(id.z, p); let o = f.seed * 3.17;
        w += f.dt * f.stir * (gnoise(d * 2.3 + vec3f(o, f.time * 0.21, 0.0)) + 0.8 * gnoise(d * 5.1 + vec3f(o, 9.0, f.time * 0.33)));
        w += f.dt * f.jets * gnoise(vec3f(d.x * 0.7 + o, d.y * 5.5, d.z * 0.7 + f.time * 0.05));
        wOut[k] = clamp(w * exp(-f.dt * f.drag), -60.0, 60.0); }` });
    this.kVel = gpu.kernel({ label: 'film-velocity', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> psi: array<f32>; @group(0) @binding(2) var<storage, read_write> velOut: array<vec2f>;
      ${fieldWGSL('ps', 'psi', 'f.n')}
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { let p = cellP(id.xy, f.n); let i = vec2i(id.xy); let dx = 2.0 * EXTENT / f32(f.n); let L = 2.0 / (1.0 + dot(p, p));
        let g = vec2f(psAt(id.z, i + vec2i(1, 0)) - psAt(id.z, i - vec2i(1, 0)), psAt(id.z, i + vec2i(0, 1)) - psAt(id.z, i - vec2i(0, 1))) / (2.0 * dx);
        velOut[(id.z * f.n + id.y) * f.n + id.x] = vec2f(-g.y, g.x) / (L * L); }` });
    this.kThick = gpu.kernel({ label: 'film-thickness', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> hIn: array<f32>; @group(0) @binding(2) var<storage, read> psi: array<f32>; @group(0) @binding(3) var<storage, read_write> hOut: array<f32>;
      ${fieldWGSL('hS', 'hIn', 'f.m')} ${splineVelWGSL}
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { let p = cellP(id.xy, f.m); let k = (id.z * f.m + id.y) * f.m + id.x; if (dot(p, p) > 1.1) { return; }
        let up = select(1.0, -1.0, id.z == 1u); let h0 = hS(id.z, p); let mob = f.drain * min(h0 * h0 / 250000.0, 4.0); // Reynolds drainage, mobility ~ h^2
        let mid = p - 0.5 * f.dt * velSpline(id.z, p); let b = chartHome(id.z, p - f.dt * (velSpline(id.z, mid) + mob * up * p)); var h = hS(b.c, b.p);
        let d = chartDir(id.z, p); h *= exp(-2.0 * mob * d.y * f.dt); h += (profile(d.y) - h) * (1.0 - exp(-f.relax * f.dt));
        // marginal regeneration: thin film is fed in around the thick bottom pool and rises as plumes
        let ring = smoothstep(-0.55, -0.8, d.y); if (ring > 0.0) { let n = gnoise(d * vec3f(7.0, 4.0, 7.0) + vec3f(f.seed, f.time * 0.45, 3.0)); h += (f.plume - h) * (1.0 - exp(-f.regen * f.dt * ring * smoothstep(0.1, 0.45, n))); }
        // below a critical thickness the film collapses to common black film (about 14 nm) with a sharp edge
        if (h < f.black) { h = 14.0 + (h - 14.0) * exp(-f.dt * 3.0 * (1.0 - h / f.black) * smoothstep(-0.2, 0.3, d.y)); }
        hOut[k] = clamp(h, 12.0, 1500.0); }` });
    // multigrid
    const LU = 'struct Lev { n: u32, off: u32, nc: u32, offc: u32, col: u32 }\n'; this.levels = []; let off = 0;
    for (let k = n; k >= 16; k >>= 1) { this.levels.push({ n: k, off }); off += 2 * k * k; }
    this.psi = gpu.buffer(off * 4); this.rhs = gpu.buffer(off * 4);
    this.levels.forEach((l, i) => { const c = this.levels[i + 1] || l; l.u = [0, 1].map((col) => gpu.buffer(new Uint32Array([l.n, l.off, c.n, c.off, col, 0, 0, 0]), { usage: GPUBufferUsage.UNIFORM })); });
    const mg = (label, body) => gpu.kernel({ label: 'film-' + label, code: chartWGSL + LU + /* wgsl */`
      @group(0) @binding(0) var<uniform> l: Lev; @group(0) @binding(1) var<storage, read_write> psi: array<f32>; @group(0) @binding(2) var<storage, read_write> rhs: array<f32>; @group(0) @binding(3) var<storage, read> w: array<f32>;
      const RING = 1.2544; const EPS2 = 0.35; // chart radius^2 beyond which values come from the other chart; screening by the surrounding air
      fn cp(i: vec2u, n: u32) -> vec2f { return ((vec2f(i) + 0.5) / f32(n) * 2.0 - 1.0) * EXTENT; }
      fn lam2(p: vec2f) -> f32 { let L = 2.0 / (1.0 + dot(p, p)); return L * L; }
      fn at(c: u32, i: vec2i, n: u32, off: u32) -> u32 { let q = vec2u(clamp(i, vec2i(0), vec2i(i32(n) - 1))); return off + (c * n + q.y) * n + q.x; }
      fn bil(c: u32, p: vec2f, n: u32, off: u32) -> f32 { let x = (p / EXTENT * 0.5 + 0.5) * f32(n) - 0.5; let i = vec2i(floor(x)); let t = fract(x); return mix(mix(psi[at(c, i, n, off)], psi[at(c, i + vec2i(1, 0), n, off)], t.x), mix(psi[at(c, i + vec2i(0, 1), n, off)], psi[at(c, i + vec2i(1, 1), n, off)], t.x), t.y); }
      fn nbs(c: u32, i: vec2i) -> f32 { return psi[at(c, i + vec2i(1, 0), l.n, l.off)] + psi[at(c, i - vec2i(1, 0), l.n, l.off)] + psi[at(c, i + vec2i(0, 1), l.n, l.off)] + psi[at(c, i - vec2i(0, 1), l.n, l.off)]; }
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) { ${body} }` });
    this.kRhs = mg('rhs', `let k = (id.z * l.n + id.y) * l.n + id.x; rhs[k] = w[k] * lam2(cp(id.xy, l.n));`);
    this.kGhost = mg('ghost', `let p = cp(id.xy, l.n); if (any(id.xy >= vec2u(l.n)) || dot(p, p) < RING) { return; } psi[at(id.z, vec2i(id.xy), l.n, l.off)] = bil(id.z ^ 1u, chartFlip(p), l.n, l.off);`);
    this.kSmooth = mg('smooth', `let p = cp(id.xy, l.n); if (dot(p, p) >= RING || ((id.x + id.y) & 1u) != l.col) { return; } let k = at(id.z, vec2i(id.xy), l.n, l.off); let dx = 2.0 * EXTENT / f32(l.n); psi[k] = (nbs(id.z, vec2i(id.xy)) - dx * dx * rhs[k]) / (4.0 + EPS2 * lam2(p) * dx * dx);`);
    this.kRestrict = mg('restrict', `if (any(id.xy >= vec2u(l.nc))) { return; } var s = 0.0; let dx = 2.0 * EXTENT / f32(l.n); for (var y = 0u; y < 2u; y++) { for (var x = 0u; x < 2u; x++) { let i = id.xy * 2u + vec2u(x, y); let p = cp(i, l.n); if (dot(p, p) < RING) { let k = at(id.z, vec2i(i), l.n, l.off); s += rhs[k] - ((nbs(id.z, vec2i(i)) - 4.0 * psi[k]) / (dx * dx) - EPS2 * lam2(p) * psi[k]); } } } let kc = at(id.z, vec2i(id.xy), l.nc, l.offc); rhs[kc] = s * 0.25; psi[kc] = 0.0;`);
    this.kProlong = mg('prolong', `let p = cp(id.xy, l.n); if (dot(p, p) >= RING) { return; } psi[at(id.z, vec2i(id.xy), l.n, l.off)] += bil(id.z, p, l.nc, l.offc);`);
    this.reset();
  }
  reset() { for (const b of [this.w.read, this.w.write, this.vel, this.psi, this.rhs]) this.gpu.clear(b); this.time = 0; this._init = false; }
  /** Set physical controls: gravity, drag, drain, stir, jets, regen, relax, plume/top/bottom/black (nm). */
  set(p) { this.U.set(p); return this; }
  relax(l, k) { const b = { psi: this.psi, rhs: this.rhs }, d = [l.n, l.n, 2]; for (let i = 0; i < k; i++) { this.kGhost.over({ l: l.u[0], ...b }, ...d); this.kSmooth.over({ l: l.u[0], ...b }, ...d); this.kSmooth.over({ l: l.u[1], ...b }, ...d); } this.kGhost.over({ l: l.u[0], ...b }, ...d); }
  vcycle(i = 0) {
    const l = this.levels[i], c = this.levels[i + 1], b = { l: l.u[0], psi: this.psi, rhs: this.rhs }; if (!c) return this.relax(l, 10);
    this.relax(l, 2); this.kRestrict.over(b, c.n, c.n, 2); this.vcycle(i + 1); this.kProlong.over(b, l.n, l.n, 2); this.relax(l, 2);
  }
  step(dt) {
    const { U, n, m } = this, N = [n, n, 2], Mz = [m, m, 2]; this.time += dt; U.set({ dt, time: this.time });
    if (!this._init) { this._init = true; for (const o of [this.h.read, this.h.write]) this.kInit.over({ f: U, hOut: o }, ...Mz); }
    this.kCoarse.over({ f: U, hIn: this.h.read, hc: this.hc }, ...N);
    this.kVort.over({ f: U, hc: this.hc, wIn: this.w.read, vel: this.vel, wOut: this.w.write }, ...N); this.w.swap();
    this.kRhs.over({ l: this.levels[0].u[0], rhs: this.rhs, w: this.w.read }, ...N); for (let i = 0; i < this.cycles; i++) this.vcycle();
    this.kVel.over({ f: U, psi: this.psi, velOut: this.vel }, ...N);
    this.kThick.over({ f: U, hIn: this.h.read, psi: this.psi, hOut: this.h.write }, ...Mz); this.h.swap();
  }
  /** Current thickness buffer (nm), two charts of m x m. Velocity: this.vel, two charts of n x n, chart units per second. */
  get thickness() { return this.h.read; }
  destroy() { for (const x of [this.h, this.w, this.hc, this.vel, this.psi, this.rhs, this.U]) x.destroy(); for (const l of this.levels) l.u.forEach((b) => b.destroy()); }
}
