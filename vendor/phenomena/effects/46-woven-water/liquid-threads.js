/**
 * liquid-threads.js: threads of liquid laid as warp and weft on a moving surface.
 *
 * Every thread carries a one-dimensional slender-jet flow (Eggers & Dupont 1994): cross-section a = h^2 (in units of the rest value) at the
 * nodes and axial velocity u between them, driven by the full axisymmetric curvature pressure. A "spell" (a stabilising pressure) holds the
 * thread together; where it is lifted the capillary instability is free to neck, pinch and round the thread into drops.
 * Nodes ride on a surface grid (any cloth solver) with a weave offset; released nodes fly as cohesive drops and can be called back.
 * Output: `nodes`, vec4f per node = position (m), signed squared radius (m^2, negative = dry). No scene knowledge.
 */
const HEAD = (U) => /* wgsl */`
${U.wgsl}
@group(0) @binding(0) var<uniform> P: Threads;
struct Th { base: u32, n: u32, id: u32, fam: u32, j: u32 }
fn split(i: u32) -> Th {
  let na = P.count.x * P.count.z; if (i < na) { return Th((i / P.count.z) * P.count.z, P.count.z, i / P.count.z, 0u, i % P.count.z); }
  let k = i - na; let id = k / P.count.w; return Th(na + id * P.count.w, P.count.w, id, 1u, k % P.count.w);
}
fn step_(t: Th, d: i32) -> u32 { return t.base + u32(clamp(i32(t.j) + d, 0, i32(t.n) - 1)); }
fn wrap_(t: Th, d: i32) -> u32 { return t.base + u32((i32(t.j) + d + i32(t.n)) % i32(t.n)); }
fn total() -> u32 { return P.count.x * P.count.z + P.count.y * P.count.w; }
fn cloth(t: Th) -> vec2f { let across = (f32(t.id) + 0.5) * P.spacing; let along = (f32(t.j) + 0.5) * P.dz; return select(vec2f(across, along), vec2f(along, across), t.fam == 1u); } // material coordinates (m)
`;

export class LiquidThreads {
  /**
   * @param o { warp, weft: thread counts, spacing (m), perCell: nodes per crossing, radius: rest radius / spacing, amplitude: weave height / spacing, grid: [nu, nv], extra: spare nodes after the threads (for free drops) }
   */
  constructor(gpu, o) {
    this.gpu = gpu; this.o = { perCell: 7, radius: 0.26, amplitude: 0.27, substep: 4e-4, ...o }; const { warp, weft, perCell, spacing } = this.o;
    const nA = weft * perCell, nB = warp * perCell; this.count = warp * nA + weft * nB; this.r0 = this.o.radius * spacing; this.acc = 0; this.k = 0;
    const U = (this.U = gpu.uniforms('Threads', { count: 'vec4u', grid: 'vec2u', size: 'vec2f', spacing: 'f32', dz: 'f32', r0: 'f32', amp: 'f32', dt: 'f32', gammaRho: 'f32', visc: 'f32', flow: 'f32', hold: 'f32', bead: 'f32', time: 'f32', fdt: 'f32', front: 'vec4f', dir: 'vec4f', gravity: 'vec3f', pop: 'f32', drift: 'f32', recall: 'f32', first: 'u32', shift: 'f32', uneven: 'f32' },
      { count: [warp, weft, nA, nB], grid: o.grid, size: [warp * spacing, weft * spacing], spacing, dz: spacing / perCell, r0: this.r0, amp: this.o.amplitude * spacing, gammaRho: 7.3e-5 }));
    const n = this.count, b = (s, label) => gpu.buffer(n * s, { label }); this.flow = gpu.pingpong({ bytes: n * 8 }); this.x = gpu.pingpong({ bytes: n * 16 }); this.v = b(16, 'thread velocity'); this.prev = b(16, 'thread previous'); this.goal = b(16, 'thread goal'); this.nodes = gpu.buffer((n + (this.o.extra || 0)) * 16, { label: 'thread nodes' });
    this.memory = n * (16 + 16 * 6);
    const head = HEAD(U), K = (label, code) => gpu.kernel({ label, code: head + code });
    this.init = K('threads init', /* wgsl */`
#include <hash>
#include <noise>
@group(0) @binding(1) var<storage, read_write> f1: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i); let z = f32(t.j) / f32(t.n) * 6.2831853; let k = f32(t.id) * 7.31 + f32(t.fam) * 91.7; let R = f32(t.n) * P.dz / P.spacing * 0.11;
  let n = gnoise(vec3f(cos(z) * R, sin(z) * R, k)) + 0.7 * gnoise(vec3f(cos(z) * R * 2.3, sin(z) * R * 2.3, k + 40.0)); f1[i] = vec2f(clamp(1.0 + 0.9 * P.bead * n, 0.35, 2.2), P.flow); }`);
    // one explicit step of the slender-jet equations; a at nodes, u at the face i + 1/2, periodic along the thread
    this.hydro = K('threads hydro', /* wgsl */`
#include <noise>
@group(0) @binding(1) var<storage, read> f0: array<vec2f>; @group(0) @binding(2) var<storage, read_write> f1: array<vec2f>; @group(0) @binding(3) var<storage, read> goal: array<vec4f>;
const DRY = 0.05;
// supply: how thick the loom feeds this piece of thread; the pattern is carried along with the flow
fn swell(i: u32, t: Th) -> f32 { let s = f32(t.j) * P.dz / P.spacing - P.shift; let k = f32(t.id) * 7.31 + f32(t.fam) * 91.7; return clamp(1.0 + P.uneven * (0.9 * gnoise(vec3f(s * 0.21, k, 0.0)) + 1.0 * gnoise(vec3f(s * 0.55, k, 9.0)) + 0.35 * sin(k * 3.7)), 0.18, 3.2); }
fn held(i: u32) -> f32 { return goal[i].w; }
fn pressure(am: f32, a0: f32, ap: f32, hold: f32) -> f32 { // units of gamma / (rho r0), lengths in r0
  let dz = P.dz / P.r0; let d1 = (ap - am) / (2.0 * dz); let d2 = clamp((ap - 2.0 * a0 + am) / (dz * dz), -4.0, 4.0); let a = max(a0, 0.0); let q = 4.0 * a + d1 * d1 + 0.02;
  let k = (8.0 * a + 4.0 * d1 * d1 - 4.0 * a * d2) / (q * sqrt(q)); let s = 1.0 / max(a, 0.06);
  return clamp(k, -3.0, 6.0) + hold * P.hold * (0.16 * a - 0.12 * s * s); // P.hold about 1: beads on a string, above 1.5: smooth threads
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i);
  let c = f0[i]; let p1 = f0[wrap_(t, 1)]; let p2 = f0[wrap_(t, 2)]; let m1 = f0[wrap_(t, -1)]; let h0 = held(i); let h1 = held(wrap_(t, 1));
  // continuity, upwind
  let fr = c.y * select(p1.x, c.x, c.y > 0.0); let fl = m1.y * select(c.x, m1.x, m1.y > 0.0); var a = c.x - P.dt / P.dz * (fr - fl);
  a += h0 * (swell(i, t) - a) * P.dt * 6.0; if (h0 < 0.5 && a < DRY) { a = 0.0; } a = clamp(a, h0 * 0.03, 12.0);
  // momentum
  let pa = pressure(m1.x, c.x, p1.x, h0); let pb = pressure(c.x, p1.x, p2.x, h1); let dryA = c.x < DRY && h0 < 0.5; let dryB = p1.x < DRY && h1 < 0.5;
  var grad = (pb - pa) / P.dz; if (dryA != dryB) { grad = 0.0; }
  let up = p1.y; let um = m1.y; let adv = c.y * select((up - c.y), (c.y - um), c.y > 0.0) / P.dz; let am = max(0.5 * (c.x + p1.x), 0.05);
  let visc = 3.0 * P.visc * (p1.x * (up - c.y) - c.x * (c.y - um)) / (P.dz * P.dz * am);
  var u = c.y + P.dt * (-adv - P.gammaRho / P.r0 * grad + visc); let hold = min(h0, h1); u += (P.flow * hold - u) * P.dt * (0.5 + 3.0 * hold); if (dryA && dryB) { u = 0.0; }
  // a thin free tip is pulled in by surface tension (Taylor-Culick), which rounds the drops off
  let vt = sqrt(2.0 * P.gammaRho / (P.r0 * sqrt(clamp(min(c.x, p1.x), 0.05, 1.0)))); if (!dryA && m1.x < DRY && h0 < 0.5 && c.x < 0.8 && p1.x > c.x) { u = max(u, vt); } if (!dryB && p2.x < DRY && h1 < 0.5 && p1.x < 0.8 && c.x > p1.x) { u = min(u, -vt); }
  let lim = 0.3 * P.dz / P.dt; f1[i] = vec2f(a, clamp(u, -lim, lim)); }`);
    // where the weave wants each node to be, and whether the spell holds there (goal.w)
    this.place = K('threads place', /* wgsl */`
#include <noise>
@group(0) @binding(1) var<storage, read> surf: array<vec4f>; @group(0) @binding(2) var<storage, read> surfN: array<vec4f>; @group(0) @binding(3) var<storage, read_write> goal: array<vec4f>; @group(0) @binding(4) var<storage, read> v: array<vec4f>;
fn cr(t: f32) -> vec4f { let a = t * t; let b = a * t; return 0.5 * vec4f(-b + 2.0 * a - t, 3.0 * b - 5.0 * a + 2.0, -3.0 * b + 4.0 * a + t, b - a); }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i); let m = cloth(t); let q = m / P.size * vec2f(P.grid - 1u); let b = clamp(vec2i(floor(q)), vec2i(0), vec2i(P.grid) - 2); let f = q - vec2f(b); let wx = cr(f.x); let wy = cr(f.y);
  var p = vec3f(0.0); var n = vec3f(0.0); for (var y = 0; y < 4; y++) { for (var x = 0; x < 4; x++) { let c = clamp(b + vec2i(x, y) - 1, vec2i(0), vec2i(P.grid) - 1); let k = P.first + u32(c.y) * P.grid.x + u32(c.x); let w = wx[x] * wy[y]; p += surf[k].xyz * w; n += surfN[k].xyz * w; } }
  let ph = 3.14159265 * (f32(t.j) + 0.5) * P.dz / P.spacing; let sgn = select(1.0, -1.0, (t.id & 1u) == 1u) * select(1.0, -1.0, t.fam == 1u); // over one, under one; crossings sit at half-integer multiples of the spacing
  let s = sin(ph); p += normalize(n + vec3f(0.0, 1e-9, 0.0)) * P.amp * sgn * s * (1.25 - 0.25 * s * s);
  // the front that lifts the spell sweeps outwards from front.xy (material metres); the recall follows it
  let e = m - P.front.xy; let r = length(e * P.dir.xy) + P.dir.z * dot(e, vec2f(0.0, 1.0)); let rag = 0.055 * gnoise(vec3f(m * 9.0, 3.0)) + 0.02 * gnoise(vec3f(m * 37.0, 8.0));
  let free = r + rag < P.front.z; let back = r + rag < P.front.w; goal[i] = vec4f(p, select(1.0, select(0.0, clamp(v[i].w, 0.0, 1.0), back), free)); }`);
    // free flight: ballistic drops kept together by a mass-weighted cohesion along the thread. v.w = progress of the recall
    this.fly = K('threads fly', /* wgsl */`
#include <hash>
#include <noise>
@group(0) @binding(1) var<storage, read> goal: array<vec4f>; @group(0) @binding(2) var<storage, read> x0: array<vec4f>; @group(0) @binding(3) var<storage, read_write> x1: array<vec4f>; @group(0) @binding(4) var<storage, read_write> v: array<vec4f>; @group(0) @binding(5) var<storage, read_write> prev: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i); let m = cloth(t); let q = goal[i]; var x = x0[i]; var vel = v[i]; let dt = P.fdt;
  let e = m - P.front.xy; let r = length(e * P.dir.xy) + P.dir.z * e.y + 0.055 * gnoise(vec3f(m * 9.0, 3.0)) + 0.02 * gnoise(vec3f(m * 37.0, 8.0)); let free = r < P.front.z; let back = r < P.front.w; prev[i] = x;
  if (!free || (back && vel.w >= 1.0)) { let nv = select(vec3f(0.0), (q.xyz - x.xyz) / dt, P.time > 0.0); v[i] = vec4f(mix(v[i].xyz, clamp(nv, vec3f(-3.0), vec3f(3.0)), 0.05), select(0.0, 1.0, back)); x1[i] = vec4f(q.xyz, 0.0); return; }
  if (x.w == 0.0) { // just released: a small kick outwards, larger near the origin of the tear
    let j = hash33(vec3i(i32(t.id), i32(t.fam), i32(t.j / u32(2.0 * P.spacing / P.dz)))); vel = vec4f(vel.xyz * 0.6 + P.pop * (vec3f(0.0, 0.25, 1.0) * (0.35 + j.x) + (j - 0.5) * vec3f(1.0, 0.8, 0.6)) + vec3f(e.x, -e.y, 0.0) * P.pop * 0.9, 0.0); x.w = 1.0; }
  if (back) { let w = P.recall; let d = q.xyz - x.xyz; vel = vec4f(vel.xyz + (d * w * w - 2.0 * w * vel.xyz) * dt, min(vel.w + dt * w * 0.16, 1.0)); }
  else { vel = vec4f(vel.xyz + (P.gravity + P.drift * curl(x.xyz * 3.1 + P.time * 0.35)) * dt, 0.0) ; }
  v[i] = vel; x1[i] = vec4f(mix(x.xyz + vel.xyz * dt, q.xyz, smoothstep(0.55, 1.0, vel.w)), 1.0); }`);
    this.bond = K('threads cohesion', /* wgsl */`
@group(0) @binding(1) var<storage, read> f0: array<vec2f>; @group(0) @binding(2) var<storage, read> x0: array<vec4f>; @group(0) @binding(3) var<storage, read_write> x1: array<vec4f>; @group(0) @binding(4) var<storage, read> v: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i); let x = x0[i]; if (x.w == 0.0) { x1[i] = x; return; }
  let a = f0[i].x + 1e-3; var s = vec3f(0.0); var ws = 0.0; var A = x.xyz; var B = x.xyz; // axis from the wet neighbours only
  if (f0[step_(t, -1)].x > 0.0) { A = x0[step_(t, -1)].xyz; if (f0[step_(t, -2)].x > 0.0) { A = x0[step_(t, -2)].xyz; } } if (f0[step_(t, 1)].x > 0.0) { B = x0[step_(t, 1)].xyz; if (f0[step_(t, 2)].x > 0.0) { B = x0[step_(t, 2)].xyz; } }
  var T = B - A; T /= max(length(T), 1e-9);
  for (var k = -2; k <= 2; k++) { if (k == 0 || i32(t.j) + k < 0 || i32(t.j) + k >= i32(t.n)) { continue; } let q = step_(t, k); let mid = select(f0[step_(t, k / 2)].x, 1.0, abs(k) == 1); let an = f0[q].x * smoothstep(0.0, 0.2, mid); if (an < 0.03) { continue; } let w = an / (an + a); s += (x0[q].xyz - T * P.dz * f32(k) - x.xyz) * w; ws += w; }
  x1[i] = vec4f(x.xyz + select(vec3f(0.0), s / max(ws, 1e-6), ws > 0.0) * 0.6 * min(ws, 1.0) * (1.0 - smoothstep(0.3, 0.9, v[i].w)), x.w); }`);
    this.speed = K('threads speed', /* wgsl */`
@group(0) @binding(1) var<storage, read> x0: array<vec4f>; @group(0) @binding(2) var<storage, read_write> v: array<vec4f>; @group(0) @binding(3) var<storage, read> prev: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let x = x0[i]; if (x.w > 0.0 && v[i].w == 0.0) { let u = (x.xyz - prev[i].xyz) / P.fdt; v[i] = vec4f(u * min(1.0, 3.0 / max(length(u), 1e-6)), 0.0); } }`);
    this.finish = K('threads finish', /* wgsl */`
@group(0) @binding(1) var<storage, read> f0: array<vec2f>; @group(0) @binding(2) var<storage, read> x0: array<vec4f>; @group(0) @binding(3) var<storage, read_write> nodes: array<vec4f>; @group(0) @binding(4) var<storage, read> v: array<vec4f>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= total()) { return; } let t = split(i); let x = x0[i]; let len = max(distance(x0[step_(t, 1)].xyz, x.xyz), distance(x.xyz, x0[step_(t, -1)].xyz)); // a stretched ligament thins
  let e = f32(min(t.j, t.n - 1u - t.j)); let cap = min(1.0, e / 3.0); let a = (0.25 * f0[step_(t, -1)].x + 0.5 * f0[i].x + 0.25 * f0[step_(t, 1)].x) * cap * (2.0 - cap) * min(1.0, 2.0 * P.dz / max(len, 1e-9)); var w = a - 0.03;
  if (x.w > 0.0) { let l1 = f0[step_(t, -1)].x; let r1 = f0[step_(t, 1)].x; let c = f0[i].x; w = c; // free drops: continue the profile below zero as a parabola, which closes the end as a sphere
    if (c <= 0.0) { let z = P.dz / P.r0; w = max(select(-1.0, 2.0 * l1 - f0[step_(t, -2)].x - 2.0 * z * z, l1 > 0.0), select(-1.0, 2.0 * r1 - f0[step_(t, 2)].x - 2.0 * z * z, r1 > 0.0)); w = clamp(w, -1.5, -0.05); } w = select(w, w * cap * (2.0 - cap) * min(1.0, 2.0 * P.dz / max(len, 1e-9)) - 0.03, w > 0.0); w = mix(w, a - 0.03, clamp(v[i].w, 0.0, 1.0)); }
  nodes[i] = vec4f(x.xyz, w * P.r0 * P.r0); }`);
    this.ready = false;
  }
  /**
   * Advance by dt. s: { position, normal: buffers of the surface grid, first, flow (m/s along the thread), hold, bead, uneven (0..1 thickness variation carried by the flow), viscosity, tension (x water; larger lets a big thread bead as fast as a small one), tear, knit (radii of the two fronts, m),
   * origin: [x, y] material metres, dir: [sx, sy, tilt], gravity, pop, drift, recall }
   */
  update(dt, s, time) {
    const g = this.gpu, h = this.o.substep, B = (x) => ({ P: this.U, ...x }), n = this.count; const u = { first: s.first || 0, flow: s.flow ?? 0.04, hold: s.hold ?? 1, bead: s.bead ?? 0.5, visc: s.viscosity ?? 1.2e-4, gammaRho: 7.3e-5 * (s.tension ?? 1), front: [...(s.origin || [0, 0]), s.tear ?? -1, s.knit ?? -1], dir: [...(s.dir || [1, 1, 0]), 0], gravity: s.gravity || [0, -9.81, 0], pop: s.pop ?? 0.2, drift: s.drift ?? 0, recall: s.recall ?? 10, uneven: s.uneven ?? 0.8, shift: (this.shift = (this.shift || 0) + dt * (s.flow ?? 0.04) / this.o.spacing), time, dt: h, fdt: h };
    this.U.set(u); if (!this.ready) { this.init.over(B({ f1: this.flow.read }), n); this.U.set({ time: 0 }); }
    this.place.over(B({ surf: s.position, surfN: s.normal, goal: this.goal, v: this.v }), n);
    const forces = (first) => {
      this.fly.over(B({ goal: this.goal, x0: this.x.read, x1: this.x.write, v: this.v, prev: this.prev }), n); this.x.swap(); if (first || !(s.tear > 0)) return;
      for (let i = 0; i < 2; i++) { this.bond.over(B({ f0: this.flow.read, x0: this.x.read, x1: this.x.write, v: this.v }), n); this.x.swap(); } this.speed.over(B({ x0: this.x.read, v: this.v, prev: this.prev }), n);
    };
    if (!this.ready) forces(true);
    for (this.acc += dt; this.acc >= h; this.acc -= h) { this.hydro.over(B({ f0: this.flow.read, f1: this.flow.write, goal: this.goal }), n); this.flow.swap(); forces(); }
    this.finish.over(B({ f0: this.flow.read, x0: this.x.read, nodes: this.nodes, v: this.v }), n); this.ready = true;
  }
  destroy() { for (const b of [this.flow, this.x, this.v, this.prev, this.goal, this.nodes, this.U]) b.destroy(); }
}
