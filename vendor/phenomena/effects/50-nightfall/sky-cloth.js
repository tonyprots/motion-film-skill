/**
 * sky-cloth.js: the night as two panels of cloth that meet in a seam and hang from a line of nails.
 * While it is "sky" every vertex is pinned flat. A pull on the seam gathers the spare width into pleats and hands the body of the cloth over to the
 * simulation; it hangs from its nails, is drawn aside at the seam like a stage curtain, and finally the nails let go one after the other from the seam outwards.
 * Simulation: lib/xpbd. No rendering here. Units are free: 1 unit is roughly 1 km of picture, gravity is art-directed.
 */
import { Model, Solver, Colliders } from '../../lib/xpbd/index.js';

export class SkyCloth {
  /** @param o { nu, nv, width (one panel, as hung), length, lean (radians at the top edge), seam (x), back (z of the hem), base (y of the hem), fullness (cloth width / hung width), pleat (width of a pleat), hem (width of the smooth strip along the seam), nail (distance of nails), grab (height on the seam where it is drawn aside), gravity, substep, terrain } */
  constructor(gpu, o) {
    this.gpu = gpu; this.o = o = { nu: 256, nv: 256, width: 15, length: 14.5, lean: 0.5, seam: 0, back: -15.9, base: 0.05, gravity: 1.3, substep: 1 / 960, density: 0.15, bend: 0.003, fullness: 1.6, pleat: 1.25, hem: 2.5, nail: 2.8, grab: 4.6, ...o };
    const L = (this.length = o.length), W = o.width * o.fullness, N = 256, curve = [[0, 0]]; for (let i = 0; i < N; i++) { const a = o.lean * ((i + 0.5) / N) ** 2, p = curve[i]; curve.push([p[0] + Math.cos(a) * L / N, p[1] + Math.sin(a) * L / N]); }
    /** Position of the flat sky at signed distance a from the seam and height s along the cloth. */
    this.place = (a, s) => { const f = Math.min(Math.max(s / L, 0), 1) * N, i = Math.min(Math.floor(f), N - 1), t = f - i, p = curve[i], q = curve[i + 1]; return [o.seam + a, o.base + p[0] + (q[0] - p[0]) * t, o.back + p[1] + (q[1] - p[1]) * t]; };
    // hung distance from the seam for a cloth coordinate u: no spare width at the seam (a clean straight edge), all of it further out
    const F = o.fullness, H = o.hem, m = 1 - (1 - 1 / F) * W / (W - H * (1 - Math.exp(-W / H))); this.m = m; this.hang = (u) => { const c = u * W; return m * c + (1 - m) * H * (1 - Math.exp(-c / H)); };
    const model = new Model(), colliders = new Colliders(); if (o.terrain) o.terrain.collider(colliders, { friction: 0.5 });
    this.panels = [-1, 1].map((side) => model.cloth({ nu: o.nu, nv: o.nv, width: W, height: L, density: o.density, bendStiffness: o.bend, shearStiffness: 1.5, tethers: [4, 16, 64], thickness: 0.03, selfThickness: 0.85 * Math.min(W / (o.nu - 1), L / (o.nv - 1)), selfFriction: 0.1, friction: 0.5,
      damping: 0.05, settle: 0.4, drag: 1, tangentDrag: 0.03, smooth: 0.5, place: (u, v) => this.place(side * this.hang(u), v * L), pins: () => true }));
    this.solver = new Solver(gpu, model, { colliders, substep: o.substep, gravity: [0, -o.gravity, 0], airDensity: 0.03, maxSpeed: 14, wind: [0, 0, 1],
      hooks: { wind: `let g = gnoised(p * vec3f(0.22, 0.14, 0.22) + vec3f(0.0, 0.0, -time * 0.30)); let side = clamp(p.x - ${o.seam.toFixed(3)}, -1.0, 1.0); return S.wind.z * smoothstep(0.1, 2.0, p.y) * (vec3f(side * -0.5, 0.2, 2.7) * (0.8 + 1.1 * g.w) + 2.0 * g.xyz);` } });
    this.count = o.nu * o.nv; this.home = gpu.buffer(this.solver.data.X.slice());
    this.U = gpu.uniforms('Pull', { time: 'f32', tug: 'f32', drop: 'f32', across: 'f32', len: 'f32', width: 'f32', count: 'u32', slit: 'f32', lean: 'f32', gather: 'f32', pleat: 'f32', nail: 'f32', sweep: 'f32', fall: 'f32', reach: 'f32', rise: 'f32', grab: 'f32', hold: 'f32', row: 'f32', full: 'f32', m: 'f32', hem: 'f32' });
    this.vertices = gpu.buffer(this.count * 32);
    this.kh = gpu.kernel({ label: 'hem', code: /* wgsl */`
@group(0) @binding(0) var<storage, read> src: array<vec4f>; @group(0) @binding(1) var<storage, read_write> dst: array<vec4f>;
const N = vec2i(${o.nu}, ${o.nv}); const REACH = ${Math.round(o.nv / 32)};
fn at(b: i32, c: vec2i) -> vec3f { return src[b + c.x + c.y * N.x].xyz; }
fn shift(b: i32, c: vec2i, d: vec2i) -> vec3f { let r = min(REACH, select(min(c.y, N.y - 1 - c.y), min(c.x, N.x - 1 - c.x), d.x == 1)); if (r < 1) { return vec3f(0.0); } var s = vec3f(0.0); var w = 0.0; for (var k = -r; k <= r; k++) { let x = f32(k) / f32(r + 1); let g = exp(-4.0 * x * x) - 0.0183; s += g * at(b, c + d * k); w += g; } return s / w - at(b, c); }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { let n = N.x * N.y; let i = i32(g.x); if (i >= 2 * n) { return; } let b = select(0, n, i >= n); let c = vec2i((i - b) % N.x, (i - b) / N.x);
  let q = vec2f(f32(c.x), f32(N.y - 1 - c.y)) / f32(REACH); var p = src[i].xyz; if (q.x < 4.0) { p += exp(-q.x * q.x) * shift(b, vec2i(0, c.y), vec2i(0, 1)); } if (q.y < 4.0) { p += exp(-q.y * q.y) * shift(b, vec2i(c.x, N.y - 1), vec2i(1, 0)); } dst[i] = vec4f(p, src[i].w); }` });
    this.k = gpu.kernel({ label: 'release', code: this.U.wgsl + /* wgsl */`
#include <noise>
@group(0) @binding(0) var<uniform> R: Pull; @group(0) @binding(1) var<storage, read> home: array<vec4f>; @group(0) @binding(2) var<storage, read> uv: array<vec2f>; @group(0) @binding(3) var<storage, read_write> pin: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= arrayLength(&pin)) { return; }
  let cu = uv[i].x * R.width * R.full; let a = R.m * cu + (1.0 - R.m) * R.hem * (1.0 - exp(-cu / R.hem)); let s = uv[i].y * R.len; let side = select(1.0, -1.0, i < R.count); let top = 1.0 - uv[i].y; var p = home[i].xyz; let q = R.time - R.tug;
  // the seam strains open from the top, a shiver runs outwards from it and leaves pleats behind that use up the spare width
  let open = smoothstep(top * 0.9, top * 0.9 + 0.7, q); p.x += side * R.slit * open * (0.35 + 0.65 * uv[i].y) * exp(-a / 1.6);
  let r = q * 5.0 - a - top * 3.0; let shiver = 0.10 * exp(-a * 0.09) * smoothstep(0.0, 1.5, r) * exp(-max(r, 0.0) * 0.35) * sin(r * 2.6);
  let ph = 6.2832 * (a / R.pleat + 0.55 * gnoise(vec3f(a * 0.35, s * 0.04, 20.0 + side))); let fold = R.gather * (1.0 - exp(-a / R.hem)) * smoothstep(0.0, 3.0, r) * R.pleat * 0.318 * (sin(ph) + 0.25 * sin(ph * 2.0 + 1.0)) * (0.8 + 0.4 * gnoise(vec3f(a * 0.5, s * 0.12, 11.0)));
  let ang = R.lean * uv[i].y * uv[i].y; p += vec3f(0.0, -sin(ang), cos(ang)) * (fold + shiver);
  p.y -= 0.35 * (1.0 - smoothstep(0.0, 2.4, r)) * top * top; // the flat sky dips below the horizon, the pleated cloth just clears it
  // body: free as soon as its pleat has formed. Top edge: held by nails only, which pop from the seam outwards
  let id = floor(a / R.nail); let near = abs(a - (id + 0.12) * R.nail) < 0.16; let edge = s > R.len - R.row * 1.5;
  var tr = R.tug + (a + top * 3.0 + 3.2) / 5.0; if (edge && near) { tr = max(tr, R.fall + R.across * pow(id * R.nail / R.width, 0.8) + 0.25 * gnoise(vec3f(id * 1.7, side * 3.0, 2.0)) * min(id, 1.0) + select(0.0, 0.22, side > 0.0)); }
  // two hands on the seam draw it aside like a stage curtain, then let go
  if (R.reach > 0.0 && length(vec2f(cu, s - R.grab)) < 0.42) { let e = smoothstep(0.0, 1.0, (R.time - R.drop) / R.sweep); let f = e * (1.6 - 0.6 * e); p += vec3f(side * R.reach * e, R.rise * f * f, 0.9 * e); tr = R.fall + R.hold; }
  pin[i] = vec4f(p, select(1.0, 0.0, R.time > tr)); }` });
  }
  /** Fill `vertices`: the simulated positions with the seam and the top edge relaxed along their length (a rolled hem does not zigzag at vertex scale). */
  _hem() { this.kh.over({ src: this.solver.position, dst: this.vertices }, this.count * 2); }
  /** @param t { tug, drop, sweep, fall, slit, reach, rise, across }: story times (s: seam opens, drawn aside from `drop` for `sweep`, nails go from `fall` during `across`) and distances; @param wind strength of the wind from behind the cloth */
  async advance(dt, t, wind = 1) {
    const { o } = this, s = this.solver; this.U.set({ slit: 0.16, across: 2.6, sweep: 3, fall: t.drop + 3.2, reach: 7, rise: 0.8, grab: o.grab, hold: 1.3, ...t, time: s.time + dt, len: this.length, width: o.width, count: this.count, lean: o.lean, gather: Math.sqrt(Math.max(o.fullness - 1, 0)), pleat: o.pleat, nail: o.nail, row: this.length / (o.nv - 1), full: o.fullness, m: this.m, hem: o.hem });
    s.set({ wind: [0, 0, wind] }); this.k.over({ R: this.U, home: this.home, uv: s.uv, pin: s.pinTarget }, this.count * 2); s.advance(dt); this._hem();
  }
  dispose() { this.solver.dispose(); this.home.destroy(); this.vertices.destroy(); this.U.destroy(); }
}
