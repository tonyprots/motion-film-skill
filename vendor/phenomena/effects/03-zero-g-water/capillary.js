/**
 * capillary.js — weightless water on the GPU: an explicit two-phase flow solver with real surface tension. Needs only core/gpu.js.
 *
 *   phase       conservative diffuse interface, tanh profile kept sharp by an accurate Allen–Cahn flux
 *   tension     f = mu grad(phi), mu = 2 beta phi(1-phi)(1-2phi) - kappa lap(phi)  (well balanced: a drop at rest stays at rest)
 *   momentum    staggered velocities, third-order upwind advection, density-weighted forces, viscosity
 *   pressure    weakly compressible: dp/dt = -rho c^2 div(u). Fully local, so there is no Poisson solve
 *
 * Only 8^3 bricks near liquid are stepped. SI units throughout; the grid is centred on the origin.
 */
const MAX_BLOBS = 8;

const grid = (U) => /* wgsl */`
${U.wgsl}
@group(0) @binding(0) var<uniform> g: Flow;
fn cell(p: vec3i) -> u32 { let q = vec3u(clamp(p, vec3i(0), vec3i(g.n) - 1)); return q.x + g.n.x * (q.y + g.n.y * q.z); }
fn brickOf(b: vec3u) -> u32 { return b.x + g.nb.x * (b.y + g.nb.y * b.z); }
fn brickPos(i: u32) -> vec3u { return vec3u(i % g.nb.x, (i / g.nb.x) % g.nb.y, i / (g.nb.x * g.nb.y)); }
// 1 inside, falling to 0 in the last four cells: water that drifts out of the grid is drained, not reflected
fn keep(p: vec3i) -> f32 { let m = min(p, vec3i(g.n) - 1 - p); return clamp((f32(min(m.x, min(m.y, m.z))) - 1.0) / 4.0, 0.0, 1.0); }
fn rhoAt(phi: f32) -> f32 { return mix(g.rhoAir, g.rho, clamp(phi, 0.0, 1.0)); }
`;
// One brick = two 8x8x4 workgroups (stays inside the portable 256-invocation limit).
const inBrick = /* wgsl */`
@group(0) @binding(1) var<storage, read> list: array<u32>;
fn cellPos(wid: vec3u, lid: vec3u) -> vec3i { return vec3i(brickPos(list[wid.x]) * 8u + lid + vec3u(0u, 0u, 4u * wid.y)); }
`;
const head = '@compute @workgroup_size(8, 8, 4) fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_id) lid: vec3u)';

const initCode = (U) => grid(U) + /* wgsl */`
@group(0) @binding(1) var<storage, read_write> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
fn blob(i: i32, x: vec3f) -> f32 {
  let q = x - g.pos[i].xyz; let r = length(q); let c = dot(q, normalize(g.axis[i].xyz)) / max(r, 1e-9);
  let R = abs(g.pos[i].w) * (1.0 + g.vel[i].w * 0.5 * (3.0 * c * c - 1.0) + g.axis[i].w * 0.5 * (5.0 * c * c * c - 3.0 * c));
  return R - r;
}
fn tanhPhi(d: f32) -> f32 { return 0.5 + 0.5 * tanh(clamp(d / (2.0 * g.eps), -20.0, 20.0)); }
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= g.n)) { return; }
  let x = (vec3f(id) + 0.5 - 0.5 * vec3f(g.n)) * g.dx; var f = 0.0; var p = 0.0; var v = vec3f(0.0); var hole = 0.0;
  for (var i = 0; i < i32(g.count); i++) {
    let d = blob(i, x); let s = tanhPhi(d); let R = abs(g.pos[i].w);
    if (g.pos[i].w > 0.0) { f = max(f, s); p = max(p, s * 2.0 * g.sigma / R); let near = smoothstep(-7.0 * g.dx, -3.0 * g.dx, d); v = mix(v, g.vel[i].xyz, near); }
    else { hole = max(hole, s); p += s * 2.0 * g.sigma / R; }
  }
  let c = cell(vec3i(id)); phi[c] = f * (1.0 - hole); vel[c] = vec4f(v, p);
}`;

// Per-brick occupancy: 0 air, 1 surface, 2 liquid
const scanCode = (U) => grid(U) + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> occ: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= g.nb.x * g.nb.y * g.nb.z) { return; }
  let b = vec3i(brickPos(id.x) * 8u); var lo = 1.0; var hi = 0.0;
  for (var i = 0; i < 512; i++) { let f = phi[cell(b + vec3i(i & 7, (i >> 3) & 7, i >> 6))]; lo = min(lo, f); hi = max(hi, f); }
  occ[id.x] = select(select(1u, 2u, lo > 0.98), 0u, hi < 0.01);
}`;
const listCode = (U) => grid(U) + /* wgsl */`
@group(0) @binding(1) var<storage, read> occ: array<u32>;
@group(0) @binding(2) var<storage, read_write> live: array<u32>;
@group(0) @binding(3) var<storage, read_write> listOut: array<u32>;
@group(0) @binding(4) var<storage, read_write> deadOut: array<u32>;
@group(0) @binding(5) var<storage, read_write> args: array<atomic<u32>, 8>;
@compute @workgroup_size(1) fn reset() { var a = array<u32, 8>(0u, 2u, 1u, 0u, 0u, 2u, 1u, 0u); for (var i = 0; i < 8; i++) { atomicStore(&args[i], a[i]); } }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= g.nb.x * g.nb.y * g.nb.z) { return; }
  let b = vec3i(brickPos(id.x)); var on = false;
  for (var i = 0; i < 27; i++) { let q = b + vec3i(i % 3, (i / 3) % 3, i / 9) - 1; if (all(q >= vec3i(0)) && all(q < vec3i(g.nb))) { on = on || occ[brickOf(vec3u(q))] > 0u; } }
  if (on) { listOut[atomicAdd(&args[0], 1u)] = id.x; } else if (live[id.x] == 1u) { deadOut[atomicAdd(&args[4], 1u)] = id.x; }
  live[id.x] = select(0u, 1u, on);
}`;
const clearCode = (U) => grid(U) + inBrick + /* wgsl */`
@group(0) @binding(2) var<storage, read_write> a: array<f32>; @group(0) @binding(3) var<storage, read_write> b: array<f32>;
@group(0) @binding(4) var<storage, read_write> c: array<vec4f>; @group(0) @binding(5) var<storage, read_write> d: array<vec4f>; @group(0) @binding(6) var<storage, read_write> e: array<vec4f>;
${head} { let i = cell(cellPos(wid, lid)); a[i] = 0.0; b[i] = 0.0; c[i] = vec4f(0.0); d[i] = vec4f(0.0); e[i] = vec4f(0.0); }`;

// Chemical potential (isotropic 19-point Laplacian) and interface normal from the log-odds field
const chemCode = (U) => grid(U) + inBrick + /* wgsl */`
@group(0) @binding(2) var<storage, read> phi: array<f32>;
@group(0) @binding(3) var<storage, read_write> chem: array<vec4f>;
fn at(p: vec3i) -> f32 { return phi[cell(p)]; }
fn odds(f: f32) -> f32 { let c = clamp(f, 0.0, 1.0); return log((c + 1e-6) / (1.0 - c + 1e-6)); }
${head} {
  let p = cellPos(wid, lid); let e = vec2i(1, 0); let f = at(p);
  let xp = at(p + e.xyy); let xm = at(p - e.xyy); let yp = at(p + e.yxy); let ym = at(p - e.yxy); let zp = at(p + e.yyx); let zm = at(p - e.yyx);
  let ax = xp + xm + yp + ym + zp + zm;
  if (abs(ax - 6.0 * f) < 1e-7 && (f < 1e-6 || f > 0.999999)) { chem[cell(p)] = vec4f(0.0); return; }
  var ed = 0.0; for (var i = 0; i < 4; i++) { let s = vec2i((i & 1) * 2 - 1, (i >> 1) * 2 - 1); ed += at(p + vec3i(s, 0)) + at(p + vec3i(s.x, 0, s.y)) + at(p + vec3i(0, s)); }
  let lap = (ax / 3.0 + ed / 6.0 - 4.0 * f) / (g.dx * g.dx);
  let mu = 6.0 * g.sigma * (f * (1.0 - f) * (1.0 - 2.0 * f) / g.eps - g.eps * lap);
  let n = vec3f(odds(xp) - odds(xm), odds(yp) - odds(ym), odds(zp) - odds(zm)); let l = length(n);
  chem[cell(p)] = vec4f(mu, select(vec3f(0.0), n / l, l > 1e-4));
}`;

const velCode = (U) => grid(U) + inBrick + /* wgsl */`
@group(0) @binding(2) var<storage, read> phi: array<f32>;
@group(0) @binding(3) var<storage, read> chem: array<vec4f>;
@group(0) @binding(4) var<storage, read> v0: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> v1: array<vec4f>;
fn at(p: vec3i) -> vec4f { return v0[cell(p)]; }
fn up3(a: vec3f, mm: vec3f, m: vec3f, c: vec3f, p: vec3f, pp: vec3f) -> vec3f { return a * select(6.0 * p - pp - 3.0 * c - 2.0 * m, 2.0 * p + 3.0 * c - 6.0 * m + mm, a > vec3f(0.0)) / 6.0; }
${head} {
  let p = cellPos(wid, lid); let e = vec2i(1, 0); let c = at(p); let ic = cell(p);
  let xp = at(p + e.xyy); let xm = at(p - e.xyy); let yp = at(p + e.yxy); let ym = at(p - e.yxy); let zp = at(p + e.yyx); let zm = at(p - e.yyx);
  let xmyp = at(p + vec3i(-1, 1, 0)); let xmzp = at(p + vec3i(-1, 0, 1)); let ymxp = at(p + vec3i(1, -1, 0)); let ymzp = at(p + vec3i(0, -1, 1)); let zmxp = at(p + vec3i(1, 0, -1)); let zmyp = at(p + vec3i(0, 1, -1));
  // advecting velocity at each component's own face
  let ax = vec3f(c.x, 0.25 * (c.x + xp.x + ym.x + ymxp.x), 0.25 * (c.x + xp.x + zm.x + zmxp.x));
  let ay = vec3f(0.25 * (c.y + yp.y + xm.y + xmyp.y), c.y, 0.25 * (c.y + yp.y + zm.y + zmyp.y));
  let az = vec3f(0.25 * (c.z + zp.z + xm.z + xmzp.z), 0.25 * (c.z + zp.z + ym.z + ymzp.z), c.z);
  let adv = up3(ax, at(p - 2 * e.xyy).xyz, xm.xyz, c.xyz, xp.xyz, at(p + 2 * e.xyy).xyz) + up3(ay, at(p - 2 * e.yxy).xyz, ym.xyz, c.xyz, yp.xyz, at(p + 2 * e.yxy).xyz) + up3(az, at(p - 2 * e.yyx).xyz, zm.xyz, c.xyz, zp.xyz, at(p + 2 * e.yyx).xyz);
  let lap = xp.xyz + xm.xyz + yp.xyz + ym.xyz + zp.xyz + zm.xyz - 6.0 * c.xyz;
  // bulk viscosity on the divergence kills acoustic ringing without touching the flow
  let dv = xp.x + yp.y + zp.z - c.x - c.y - c.z;
  let dm = vec3f(c.x - xm.x + xmyp.y - xm.y + xmzp.z - xm.z, ymxp.x - ym.x + c.y - ym.y + ymzp.z - ym.z, zmxp.x - zm.x + zmyp.y - zm.y + c.z - zm.z);
  let f = phi[ic]; let fm = vec3f(phi[cell(p - e.xyy)], phi[cell(p - e.yxy)], phi[cell(p - e.yyx)]);
  let m = chem[ic].x; let mm = vec3f(chem[cell(p - e.xyy)].x, chem[cell(p - e.yxy)].x, chem[cell(p - e.yyx)].x);
  let ff = clamp(0.5 * (f + fm), vec3f(0.0), vec3f(1.0)); let rho = mix(vec3f(g.rhoAir), vec3f(g.rho), ff);
  let force = (0.5 * (m + mm) * (f - fm) - (c.w - vec3f(xm.w, ym.w, zm.w))) / (rho * g.dx);
  let nu = mix(vec3f(g.nuAir), vec3f(g.nu), ff);
  var v = c.xyz + g.dt * (force - adv / g.dx + nu * lap / (g.dx * g.dx) + 0.12 * g.c * (vec3f(dv) - dm) / g.dx);
  v = clamp(v, vec3f(-g.c), vec3f(g.c));
  let k = keep(p); v1[ic] = vec4f(v * k, c.w * k);
}`;

// Pressure from the new divergence, and conservative transport + sharpening of phi
const phaseCode = (U) => grid(U) + inBrick + /* wgsl */`
@group(0) @binding(2) var<storage, read> phi: array<f32>;
@group(0) @binding(3) var<storage, read> chem: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> v1: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> phi1: array<f32>;
fn flux(u: f32, a: f32, b: f32, na: f32, nb: f32) -> f32 {
  let m = 0.5 * (a + b); let k = clamp(a, 0.0, 1.0) * (1.0 - clamp(a, 0.0, 1.0)) + clamp(b, 0.0, 1.0) * (1.0 - clamp(b, 0.0, 1.0));
  return u * m - g.sharpen * (g.eps * (b - a) / g.dx - 0.25 * k * (na + nb));
}
${head} {
  let p = cellPos(wid, lid); let e = vec2i(1, 0); let i = cell(p); let v = v1[i].xyz;
  let ix = cell(p + e.xyy); let iy = cell(p + e.yxy); let iz = cell(p + e.yyx); let jx = cell(p - e.xyy); let jy = cell(p - e.yxy); let jz = cell(p - e.yyx);
  let vp = vec3f(v1[ix].x, v1[iy].y, v1[iz].z); let f = phi[i]; let n = chem[i].yzw;
  let out = flux(vp.x, f, phi[ix], n.x, chem[ix].y) + flux(vp.y, f, phi[iy], n.y, chem[iy].z) + flux(vp.z, f, phi[iz], n.z, chem[iz].w);
  let inn = flux(v.x, phi[jx], f, chem[jx].y, n.x) + flux(v.y, phi[jy], f, chem[jy].z, n.y) + flux(v.z, phi[jz], f, chem[jz].w, n.z);
  phi1[i] = (f - g.dt / g.dx * (out - inn)) * mix(0.9, 1.0, keep(p));
  v1[i].w -= g.dt * g.c * g.c * rhoAt(f) * (vp.x - v.x + vp.y - v.y + vp.z - v.z) / g.dx;
}`;

/* Render field: signed distance in cells (positive in water), from the inverse tanh profile near the surface and brick distances elsewhere. */
const nearCode = (U) => grid(U) + /* wgsl */`
@group(0) @binding(1) var<storage, read> occ: array<u32>;
@group(0) @binding(2) var<storage, read> src: array<f32>;
@group(0) @binding(3) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(64) fn seed(@builtin(global_invocation_id) id: vec3u) { if (id.x < arrayLength(&dst)) { dst[id.x] = select(12.0, 0.0, occ[id.x] == 1u); } }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= g.nb.x * g.nb.y * g.nb.z) { return; }
  let b = vec3i(brickPos(id.x)); var m = src[id.x];
  for (var i = 0; i < 27; i++) { let q = b + vec3i(i % 3, (i / 3) % 3, i / 9) - 1; if (all(q >= vec3i(0)) && all(q < vec3i(g.nb))) { m = min(m, src[brickOf(vec3u(q))] + 1.0); } }
  dst[id.x] = m;
}`;
const volCode = (U) => grid(U) + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read> near: array<f32>;
@group(0) @binding(3) var vol: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= g.n)) { return; }
  let f = clamp(phi[cell(vec3i(id))], 1e-6, 1.0 - 1e-6); let d = g.eps / g.dx * log(f / (1.0 - f));
  let far = max(near[brickOf(id / 8u)] - 1.0, 0.0) * 8.0;
  textureStore(vol, id, vec4f(clamp(d, -5.0, 5.0), far, 0.0, 0.0));
}`;

export class CapillaryFlow {
  /**
   * @param {object} o  n: [nx,ny,nz] cells, dx: metres, sigma, rho, nu (SI), c: artificial sound speed (>= 4x the fastest flow),
   *   blobs: [{ center, radius (negative = trapped air bubble), velocity, l2, l3 (relative mode amplitudes), axis }]
   */
  constructor(gpu, { n, dx, sigma = 0.072, rho = 1000, rhoAir = 40, nu = 1e-6, nuAir = 4e-5, c = 1.6, width = 1, blobs }) {
    this.gpu = gpu; this.n = n = n.map((v) => Math.ceil(v / 8) * 8); this.nb = n.map((v) => v / 8); this.dx = dx; this.bricks = this.nb[0] * this.nb[1] * this.nb[2]; this.count = 0;
    const N = n[0] * n[1] * n[2], F = { n: 'vec3u', dx: 'f32', nb: 'vec3u', dt: 'f32', count: 'u32', eps: 'f32', sigma: 'f32', rho: 'f32', rhoAir: 'f32', nu: 'f32', nuAir: 'f32', c: 'f32', sharpen: 'f32', pos: `vec4f[${MAX_BLOBS}]`, vel: `vec4f[${MAX_BLOBS}]`, axis: `vec4f[${MAX_BLOBS}]` };
    this.U = gpu.uniforms('Flow', F); const U = this.U, k = (label, code, entry) => gpu.kernel({ label, code, entry });
    this.dt = 0.36 * dx / c;
    U.set({ n, nb: this.nb, dx, dt: this.dt, eps: width * dx, rho, rhoAir, sigma, nu, nuAir, c, sharpen: Math.min(0.25 * c, dx / this.dt / 8) });
    this.phi = gpu.pingpong({ bytes: N * 4 }); this.vel = gpu.pingpong({ bytes: N * 16 }); this.chem = gpu.buffer(N * 16);
    const B = this.bricks * 4; this.occ = gpu.buffer(B); this.live = gpu.buffer(B); this.list = gpu.buffer(B); this.dead = gpu.buffer(B); this.args = gpu.buffer(32); this.near = gpu.pingpong({ bytes: B });
    this.volume = gpu.texture({ label: 'water', size: n, format: 'rgba16float' });
    this.k = { init: k('init', initCode(U)), scan: k('scan', scanCode(U)), reset: k('reset', listCode(U), 'reset'), list: k('list', listCode(U)), clear: k('clear', clearCode(U)), chem: k('chem', chemCode(U)), vel: k('vel', velCode(U)), phase: k('phase', phaseCode(U)), seed: k('seed', nearCode(U), 'seed'), near: k('near', nearCode(U)), vol: k('vol', volCode(U)) };
    this.reset(blobs);
  }
  reset(blobs) {
    const pad = (f) => Array.from({ length: MAX_BLOBS }, (_, i) => (blobs[i] ? f(blobs[i]) : [0, 0, 0, 0]));
    this.U.set({ count: Math.min(MAX_BLOBS, blobs.length), pos: pad((b) => [...b.center, b.radius]), vel: pad((b) => [...(b.velocity || [0, 0, 0]), b.l2 || 0]), axis: pad((b) => [...(b.axis || [0, 1, 0]), b.l3 || 0]) });
    for (const p of [[this.phi.read, this.vel.read], [this.phi.write, this.vel.write]]) this.k.init.over({ g: this.U, phi: p[0], vel: p[1] }, this.n);
    this.gpu.clear(this.live); this.count = 0;
  }
  /** Change fluid properties while running: { sigma, nu, ... }. */
  set(v) { this.U.set(v); }
  rebuild() {
    const g = this.U, B = this.bricks;
    this.k.scan.over({ g, phi: this.phi.read, occ: this.occ }, B); this.k.reset.run({ args: this.args });
    this.k.list.over({ g, occ: this.occ, live: this.live, listOut: this.list, deadOut: this.dead, args: this.args }, B);
    this.k.clear.indirect({ g, list: this.dead, a: this.phi.read, b: this.phi.write, c: this.vel.read, d: this.vel.write, e: this.chem }, this.args, 16);
  }
  /** One explicit step of length `this.dt`. */
  step() {
    if (this.count++ % 24 === 0) this.rebuild();
    const g = this.U, list = this.list;
    this.k.chem.indirect({ g, list, phi: this.phi.read, chem: this.chem }, this.args);
    this.k.vel.indirect({ g, list, phi: this.phi.read, chem: this.chem, v0: this.vel.read, v1: this.vel.write }, this.args); this.vel.swap();
    this.k.phase.indirect({ g, list, phi: this.phi.read, chem: this.chem, v1: this.vel.read, phi1: this.phi.write }, this.args); this.phi.swap();
  }
  /** Refresh `volume` for rendering (r: signed distance in cells, g: empty-space skip in cells). */
  updateVolume() {
    const g = this.U, B = this.bricks; this.k.scan.over({ g, phi: this.phi.read, occ: this.occ }, B);
    this.k.seed.over({ g, occ: this.occ, dst: this.near.write }, B); this.near.swap();
    for (let i = 0; i < 12; i++) { this.k.near.over({ g, src: this.near.read, dst: this.near.write }, B); this.near.swap(); }
    this.k.vol.over({ g, phi: this.phi.read, near: this.near.read, vol: this.volume }, this.n);
  }
  destroy() { for (const r of [this.phi, this.vel, this.chem, this.occ, this.live, this.list, this.dead, this.args, this.near, this.volume, this.U]) r.destroy(); }
}
