/**
 * lib/mpm/solver.js — MLS-MPM on the GPU: fixed-point atomic P2G, quadratic B-splines, APIC, up to 8 materials at once.
 * Integer accumulation makes the grid independent of particle order, so runs are repeatable even though particles are re-sorted with atomics.
 */
import { MAX_MATERIALS, packMaterial, waveSpeed, constitutiveWGSL, MODEL } from './materials.js';
import { colliderCommon, colliderWGSL } from './collider.js';
import { PrefixSum } from './scan.js';

export const MPM_FIELDS = { origin: 'vec3f', dx: 'f32', res: 'vec3u', count: 'u32', lo: 'vec3f', dt: 'f32', hi: 'vec3f', time: 'f32', gravity: 'vec3f', fp: 'f32', wallMode: 'vec4f', wallMu: 'vec4f', rhoMax: 'f32', ppc: 'f32', apic: 'f32', lead: 'f32', ambient: 'f32', drag: 'f32', spacing: 'f32', heatDt: 'f32' };
const fields = Object.entries(MPM_FIELDS).map(([k, t]) => `${k}: ${t}`).join(', ');
/** Struct + helpers shared by every kernel and by the renderers. */
export const mpmCommonWGSL = /* wgsl */`
struct Mpm { ${fields} }
struct MpmMats { m: array<vec4f, ${MAX_MATERIALS * 4}> }
fn mpmNode(c: vec3u, res: vec3u) -> u32 { let b = c >> vec3u(2u); let l = c & vec3u(3u); let r = res >> vec3u(2u); return ((b.z * r.y + b.y) * r.x + b.x) * 64u + l.z * 16u + l.y * 4u + l.x; }
fn unpackColor(c: u32) -> vec3f { let v = unpack4x8unorm(c).rgb; return v * v; }
fn packColor(c: vec3f) -> u32 { return pack4x8unorm(vec4f(sqrt(clamp(c, vec3f(0.0), vec3f(1.0))), 1.0)); }
`;
const FP_HEAD = mpmCommonWGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> mpm: Mpm;
@group(0) @binding(1) var<uniform> mats: MpmMats;
@group(0) @binding(2) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> attr: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> state: array<vec4f>;
// Particles may leave through 'open' faces; outside the grid they are ballistic
fn onGrid(p: vec3f) -> bool { let X = (p - mpm.origin) / mpm.dx - 0.5; return all(X >= vec3f(0.0)) && all(X < vec3f(mpm.res) - 2.0); }
struct Stencil { base: vec3u, fx: vec3f, w: array<vec3f, 3> }
fn stencil(p: vec3f) -> Stencil { let X = (p - mpm.origin) / mpm.dx; let b = floor(X - 0.5); let f = X - b; var s: Stencil; s.base = vec3u(b); s.fx = f; let a = 1.5 - f; let c = f - 1.0; let d = f - 0.5; s.w[0] = 0.5 * a * a; s.w[1] = 0.75 - c * c; s.w[2] = 0.5 * d * d; return s; }
`;
const LOOP = (body) => `for (var k = 0u; k < 3u; k++) { for (var j = 0u; j < 3u; j++) { for (var i = 0u; i < 3u; i++) { let w = st.w[i].x * st.w[j].y * st.w[k].z; let o = vec3f(f32(i), f32(j), f32(k)) - st.fx; let n = mpmNode(st.base + vec3u(i, j, k), mpm.res); ${body} } } }`;

const P2G = /* wgsl */`${FP_HEAD}${constitutiveWGSL}
@group(0) @binding(6) var<storage, read_write> grid: array<atomic<i32>>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = id.x; if (p >= mpm.count || !onGrid(pos[p].xyz)) { return; }
  let x = pos[p]; let v = vel[p]; let mat = attr[p].y & 255u; let b = p * 6u;
  let C = mat3x3f(state[b].xyz, state[b + 1u].xyz, state[b + 2u].xyz);
  let f0 = state[b + 3u]; let f1 = state[b + 4u]; let f2 = state[b + 5u]; var F0 = mat3x3f(f0.xyz, f1.xyz, f2.xyz);
  var F = F0 + mpm.dt * (C * F0); var aux = vec2f(f0.w, f1.w);
  let e = min(x.xyz - mpm.lo, mpm.hi - x.xyz) / mpm.dx; let open = smoothstep(1.0, 2.5, min(e.x, min(e.y, e.z)));
  let tau = constitutive(mat, &F, &aux, C, v.w, x.w, open, mpm.dt);
  if (u32(mats.m[mat * 4u].x) == M_FLUID) { F = diag3(1.0); }
  state[b + 3u] = vec4f(F[0], aux.x); state[b + 4u] = vec4f(F[1], aux.y); state[b + 5u] = vec4f(F[2], f2.w);
  // everything below is in cells per step and in units of the heaviest particle; momentum gets two extra bits because |v| << 1 cell/step
  let m = mats.m[mat * 4u + 0u].y / mpm.rhoMax; let k0 = mpm.dt / mpm.dx; let ks = -4.0 * k0 * k0 / mpm.rhoMax;
  let A = tau * ks + C * (m * mpm.dt * mpm.apic); let mv = v.xyz * (k0 * m); let st = stencil(x.xyz);
  ${LOOP(`let q = vec4i(round(vec4f((mv + A * o) * 4.0, m) * (w * mpm.fp))); let g = n * 4u; atomicAdd(&grid[g], q.x); atomicAdd(&grid[g + 1u], q.y); atomicAdd(&grid[g + 2u], q.z); atomicAdd(&grid[g + 3u], q.w);`)}
}`;

const GRID = (col) => /* wgsl */`${mpmCommonWGSL}${colliderCommon}
#include <sdf>
@group(0) @binding(0) var<uniform> mpm: Mpm;
@group(0) @binding(1) var<storage, read_write> grid: array<vec4i>;
${col.decl}
fn wall(v: vec3f, d: f32, n: vec3f, i: i32) -> vec3f { let mode = u32(mpm.wallMode[i]); if (d > 1e-3 * mpm.dx || mode == MPM_OPEN) { return v; } return applyBC(v, n, MpmBC(vec3f(0.0), mpm.wallMu[i], mode)); }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  // one workgroup = one 4^3 block = 1 KB of contiguous grid
  let r = mpm.res >> vec3u(2u); let l = id.x & 63u; let bi = id.y * 65535u + (id.x >> 6u); if (bi >= r.x * r.y * r.z) { return; } let n = bi * 64u + l;
  let q = grid[n]; if (q.w <= 0) { grid[n] = vec4i(0); return; }
  let c = vec3u(bi % r.x, (bi / r.x) % r.y, bi / (r.x * r.y)) * 4u + vec3u(l & 3u, (l >> 2u) & 3u, l >> 4u);
  let mass = f32(q.w); let lim = 0.9 * mpm.dx / mpm.dt; var v = vec3f(q.xyz) / mass * (0.25 * mpm.dx / mpm.dt) + mpm.gravity * mpm.dt; v *= exp(-mpm.drag * mpm.dt);
  let p = mpm.origin + vec3f(c) * mpm.dx;
  ${col.has ? `let d = colliderSDF(p); if (d < 0.0) { let nn = colliderNormal(p, 0.25 * mpm.dx); v = applyBC(v, nn, colliderBC(p, nn)); }` : ''}
  v = wall(v, p.y - mpm.lo.y, vec3f(0.0, 1.0, 0.0), 0); v = wall(v, mpm.hi.y - p.y, vec3f(0.0, -1.0, 0.0), 2);
  v = wall(v, p.x - mpm.lo.x, vec3f(1.0, 0.0, 0.0), 1); v = wall(v, mpm.hi.x - p.x, vec3f(-1.0, 0.0, 0.0), 1);
  v = wall(v, p.z - mpm.lo.z, vec3f(0.0, 0.0, 1.0), 1); v = wall(v, mpm.hi.z - p.z, vec3f(0.0, 0.0, -1.0), 1);
  let s = length(v); if (s > lim) { v *= lim / s; } if (!(s < 1e9)) { v = vec3f(0.0); }
  grid[n] = bitcast<vec4i>(vec4f(v, mass / mpm.fp));
}`;

const G2P = (col) => /* wgsl */`${FP_HEAD}${colliderCommon}
#include <sdf>
@group(0) @binding(6) var<storage, read> gridV: array<vec4f>;
${col.decl}
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = id.x; if (p >= mpm.count) { return; } let x = pos[p];
  let open = vec3<bool>(mpm.wallMode.y > 2.5, mpm.wallMode.x > 2.5, mpm.wallMode.y > 2.5); let openTop = vec3<bool>(open.x, mpm.wallMode.z > 2.5, open.z);
  let e = 0.01 * mpm.dx * (1.0 + f32((attr[p].y >> 8u) & 255u) / 255.0); let lo = select(mpm.lo + e, vec3f(-1e6), open); let hi = select(mpm.hi - e, vec3f(1e6), openTop);
  if (!onGrid(x.xyz)) { var bv = (vel[p].xyz + mpm.gravity * mpm.dt) * exp(-mpm.drag * mpm.dt); let bq = x.xyz + bv * mpm.dt; let cq = clamp(bq, lo, hi); if (any(cq != bq)) { bv = vec3f(0.0); } pos[p] = vec4f(cq, 0.0); vel[p] = vec4f(bv, vel[p].w); return; }
  let st = stencil(x.xyz);
  var v = vec3f(0.0); var c0 = vec3f(0.0); var c1 = vec3f(0.0); var c2 = vec3f(0.0); var rho = 0.0;
  ${LOOP(`let g = gridV[n]; let wv = w * g.xyz; v += wv; c0 += wv * o.x; c1 += wv * o.y; c2 += wv * o.z; rho += w * g.w * mpm.rhoMax;`)}
  let k = 4.0 / mpm.dx; let mat = attr[p].y & 255u; var q = x.xyz + v * mpm.dt; let b = p * 6u;
  state[b] = vec4f(c0 * k, 0.0); state[b + 1u] = vec4f(c1 * k, 0.0); state[b + 2u] = vec4f(c2 * k, 0.0);
  ${col.has ? `let d = colliderSDF(q); if (d < 0.0) { let nn = colliderNormal(q, 0.25 * mpm.dx); q -= nn * max(d, -0.5 * mpm.dx); }` : ''}
  pos[p] = vec4f(clamp(q, lo, hi), rho / (mats.m[mat * 4u].y * mpm.ppc)); vel[p] = vec4f(v, vel[p].w);
}`;

const HEAT = {
  p2g: /* wgsl */`${FP_HEAD}
@group(0) @binding(6) var<storage, read_write> heat: array<atomic<i32>>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count || !onGrid(pos[p].xyz)) { return; } let st = stencil(pos[p].xyz); let mat = attr[p].y & 255u; let m = mats.m[mat * 4u].y / mpm.rhoMax; let T = vel[p].w / 4096.0; let kap = mats.m[mat * 4u + 3u].x;
  ${LOOP(`atomicAdd(&heat[n * 2u], i32(round(T * m * w * mpm.fp))); atomicAdd(&heat[n * 2u + 1u], i32(round(kap * m * w * 1e2 * mpm.fp)));`)} }`,
  grid: /* wgsl */`${mpmCommonWGSL}
@group(0) @binding(0) var<uniform> mpm: Mpm; @group(0) @binding(1) var<storage, read> gridV: array<vec4f>; @group(0) @binding(2) var<storage, read> heat: array<vec2i>; @group(0) @binding(3) var<storage, read_write> dT: array<f32>;
fn at(c: vec3i) -> vec3f { let n = mpmNode(vec3u(c), mpm.res); let m = gridV[n].w; if (m < 0.02) { return vec3f(0.0); } let h = vec2f(heat[n]) / (m * mpm.fp); return vec3f(h.x * 4096.0, h.y * 1e-2, min(m, 1.0)); }
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { let c = vec3i(id); if (any(c < vec3i(1)) || any(c >= vec3i(mpm.res) - 1)) { return; } let a = at(c); let n = mpmNode(id, mpm.res); if (a.z == 0.0) { dT[n] = 0.0; return; }
  var s = 0.0; for (var k = 0; k < 6; k++) { var o = vec3i(0); o[k / 2] = (k & 1) * 2 - 1; let b = at(c + o); if (b.z > 0.0) { s += (b.x - a.x) * 0.5 * (a.y + b.y); } } dT[n] = s * min(mpm.heatDt / (mpm.dx * mpm.dx), 0.16 / max(a.y, 1e-12)); }`,
  g2p: /* wgsl */`${FP_HEAD}
@group(0) @binding(6) var<storage, read> dT: array<f32>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count || !onGrid(pos[p].xyz)) { return; } let st = stencil(pos[p].xyz); var d = 0.0; ${LOOP('d += w * dT[n];')}
  let m = mats.m[(attr[p].y & 255u) * 4u + 3u]; let T = vel[p].w + d; let surf = smoothstep(0.85, 0.45, pos[p].w); let a = mpm.ambient;
  // radiative loss from free-surface particles, implicit in T: dT/dt = -k (T^4 - Ta^4) / 1000^3
  let r = m.y * surf * (T * T + a * a) * (T + a) * 1e-9 * mpm.heatDt; vel[p].w = (T + r * a) / (1.0 + r); }`,
};

const SORT_KEY = /* wgsl */`${mpmCommonWGSL}
@group(0) @binding(0) var<uniform> mpm: Mpm; @group(0) @binding(1) var<storage, read> posIn: array<vec4f>; @group(0) @binding(2) var<storage, read_write> cnt: array<atomic<u32>>; @group(0) @binding(3) var<storage, read_write> dst: array<vec2u>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count) { return; } let k = mpmNode(vec3u(clamp((posIn[p].xyz - mpm.origin) / mpm.dx - 0.5, vec3f(0.0), vec3f(mpm.res) - 1.0)), mpm.res) >> 6u; dst[p] = vec2u(k, atomicAdd(&cnt[k], 1u)); }`;
const SORT_MOVE = (T, n) => /* wgsl */`${mpmCommonWGSL}
@group(0) @binding(0) var<uniform> mpm: Mpm; @group(0) @binding(1) var<storage, read> src: array<${T}>; @group(0) @binding(2) var<storage, read_write> out: array<${T}>; @group(0) @binding(3) var<storage, read> cnt: array<u32>; @group(0) @binding(4) var<storage, read> dst: array<vec2u>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count) { return; } let d = cnt[dst[p].x] + dst[p].y; for (var i = 0u; i < ${n}u; i++) { out[d * ${n}u + i] = src[p * ${n}u + i]; } }`;

const vec = (v) => (typeof v === 'string' ? v : `vec3f(${v.map((x) => (+x).toFixed(6)).join(', ')})`), num = (v) => (typeof v === 'string' ? v : (+v).toFixed(6));
const MODES = { sticky: 0, slip: 1, separate: 2, open: 3 };

export class MPM {
  /**
   * @param {import('../../core/gpu.js').Gpu} gpu
   * @param {object} o see README. Required: bounds {min,max}, dx, capacity, materials {name: descriptor}.
   */
  constructor(gpu, { bounds, dx, capacity, materials, ppc = 8, gravity = [0, -9.81, 0], collider = null, walls = {}, cfl = 0.4, dt, maxSpeed = 0, apic = 1, drag = 0, heat = false, ambient = 300, sortEvery = 24, label = 'mpm' }) {
    this.gpu = gpu; this.dx = dx; this.capacity = capacity; this.ppc = ppc; this.count = 0; this.time = 0; this.steps = 0; this.lead = 0; this.sortEvery = sortEvery; this.materials = materials; this.names = Object.keys(materials);
    if (this.names.length > MAX_MATERIALS) throw new Error(`MPM supports ${MAX_MATERIALS} materials`);
    const pad = 3; this.min = bounds.min; this.max = bounds.max; this.origin = bounds.min.map((x) => x - pad * dx);
    this.res = bounds.min.map((x, i) => Math.ceil((Math.ceil((bounds.max[i] - x) / dx - 1e-4) + 2 * pad + 1) / 4) * 4); this.nodes = this.res[0] * this.res[1] * this.res[2]; this.blocks = this.nodes / 64;
    this.spacing = dx / Math.cbrt(ppc);
    const list = Object.values(materials), rhoMax = Math.max(...list.map((m) => m.density)); this.rhoMax = rhoMax;
    // explicit limits: elastic waves, then viscous diffusion (fluid / Kelvin-Voigt damping only)
    this.maxDt = Math.min(...list.map((m) => Math.min(cfl * dx / (waveSpeed(m) + maxSpeed), (m.model === 'fluid' ? m.viscosity : m.damping || 0) > 0 ? 0.12 * m.density * dx * dx / (m.model === 'fluid' ? m.viscosity : m.damping) : 1e9)));
    this.dt = dt || this.maxDt; this.heat = heat ? { every: 8, ...(heat === true ? {} : heat) } : null;
    const w = (k, d) => ({ mode: 'separate', friction: 0.5, ...d, ...(walls[k] || {}) }), f = w('floor'), s = w('sides', { mode: 'slip', friction: 0 }), c = w('ceiling', { mode: 'slip', friction: 0 });
    this.uniforms = gpu.uniforms('Mpm', MPM_FIELDS, { origin: this.origin, dx, res: this.res, lo: this.min, hi: this.max, dt: this.dt, gravity, fp: Math.floor(2 ** 31 / (16 * ppc)), wallMode: [MODES[f.mode], MODES[s.mode], MODES[c.mode], 0], wallMu: [f.friction, s.friction, c.friction, 0], rhoMax, ppc, apic, drag, ambient, spacing: this.spacing, heatDt: this.dt * (this.heat?.every || 1) });
    this.matU = gpu.uniforms('MpmMats', { m: `vec4f[${MAX_MATERIALS * 4}]` }); this.setMaterials(materials);
    const B = (n) => gpu.buffer(capacity * n, { label });
    this.b = { pos: gpu.pingpong({ bytes: capacity * 16 }), vel: gpu.pingpong({ bytes: capacity * 16 }), attr: gpu.pingpong({ bytes: capacity * 8 }), state: gpu.pingpong({ bytes: capacity * 96 }), dst: B(8) };
    this.grid = gpu.buffer(this.nodes * 16); this.cnt = gpu.buffer(this.blocks * 4); this.scan = new PrefixSum(gpu, this.blocks);
    if (this.heat) { this.heatA = gpu.buffer(this.nodes * 8); this.heatD = gpu.buffer(this.nodes * 4); }
    this.collider = collider; this.colliderBinds = collider?.uniforms ? { col: collider.uniforms } : {}; const col = colliderWGSL(collider);
    const K = (code, l) => gpu.kernel({ code, label: `${label}:${l}` });
    this.k = { p2g: K(P2G, 'p2g'), grid: K(GRID(col), 'grid'), g2p: K(G2P(col), 'g2p'), key: K(SORT_KEY, 'key'), mv4: K(SORT_MOVE('vec4f', 1), 'mv4'), mv2: K(SORT_MOVE('vec2u', 1), 'mv2'), mv6: K(SORT_MOVE('vec4f', 6), 'mv6') };
    if (this.heat) Object.assign(this.k, { hp: K(HEAT.p2g, 'heatP2G'), hg: K(HEAT.grid, 'heatGrid'), hq: K(HEAT.g2p, 'heatG2P') });
    this.addK = new Map(); this.counter = gpu.buffer(16);
  }
  get pos() { return this.b.pos.read; } get vel() { return this.b.vel.read; } get attr() { return this.b.attr.read; } get state() { return this.b.state.read; }
  /** Particle + uniform bindings for your own shaders: { mpm, mats, pos, vel, attr, state }. */
  get binds() { return { mpm: this.uniforms, mats: this.matU, pos: this.pos, vel: this.vel, attr: this.attr, state: this.state }; }
  get gpuBytes() { return 2 * this.capacity * 136 + this.capacity * 8 + this.nodes * (16 + (this.heat ? 12 : 0)); }
  materialIndex(name) { const i = typeof name === 'number' ? name : this.names.indexOf(name); if (i < 0) throw new Error(`Unknown MPM material "${name}" (have ${this.names})`); return i; }
  /** Update parameters live. Keep the stiffness and density you constructed with, or lower: dt is not recomputed. */
  setMaterials(m) { Object.assign(this.materials, m); const a = new Float32Array(MAX_MATERIALS * 16); this.names.forEach((n, i) => a.set(packMaterial(this.materials[n]), i * 16)); this.matU.set({ m: a }); }
  setGravity(g) { this.uniforms.set({ gravity: g }); }

  /**
   * Fill a WGSL region with particles (GPU, stratified jitter). Returns the number added.
   * Expressions see `p` (world position), `rnd` (vec4f uniform randoms) and the hash/noise/sdf chunks.
   */
  async add({ sdf, min, max, material = 0, velocity = [0, 0, 0], color = [0.8, 0.8, 0.8], temperature = 300, plastic, stretch, jitter = 0.9, seed = 1 }) {
    const mi = this.materialIndex(material), M = this.materials[this.names[mi]].model, s = this.spacing, lo = min.map((x, i) => Math.max(x, this.min[i])), hi = max.map((x, i) => Math.min(x, this.max[i])), n = lo.map((x, i) => Math.max(0, Math.ceil((hi[i] - x) / s - 1e-4)));
    if (n.includes(0)) return 0;
    const code = /* wgsl */`${mpmCommonWGSL}
#include <sdf>
#include <noise>
struct AddU { lo: vec3f, s: f32, n: vec3u, base: u32, hi: vec3f, cap: u32, jitter: f32, seed: u32, mat: u32 }
@group(0) @binding(0) var<uniform> u: AddU;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(2) var<storage, read_write> vel: array<vec4f>; @group(0) @binding(3) var<storage, read_write> attr: array<vec2u>; @group(0) @binding(4) var<storage, read_write> state: array<vec4f>; @group(0) @binding(5) var<storage, read_write> ctr: atomic<u32>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= u.n)) { return; } let h = hash33(vec3i(id) + vec3i(i32(u.seed) * 977)); let h2 = hash33(vec3i(id) + vec3i(17, i32(u.seed) * 311, 5)); let rnd = vec4f(h2, h.x);
  let p = u.lo + (vec3f(id) + 0.5 + (h - 0.5) * u.jitter) * u.s; if (any(p >= u.hi)) { return; }
  if (f32(${sdf || '-1.0'}) >= 0.0) { return; }
  let i = u.base + atomicAdd(&ctr, 1u); if (i >= u.cap) { return; }
  pos[i] = vec4f(p, 1.0); vel[i] = vec4f(${vec(velocity)}, ${num(temperature)}); attr[i] = vec2u(packColor(${vec(color)}), u.mat | (pcg(id.x + pcg(id.y + pcg(id.z + u.seed * 7919u))) << 8u));
  let b = i * 6u; let q = ${stretch ? vec(stretch) : 'vec3f(1.0)'}; state[b] = vec4f(0.0); state[b + 1u] = vec4f(0.0); state[b + 2u] = vec4f(0.0);
  state[b + 3u] = vec4f(q.x, 0.0, 0.0, ${plastic != null ? num(plastic) : M === 'fluid' || M === 'snow' ? '1.0' : '0.0'}); state[b + 4u] = vec4f(0.0, q.y, 0.0, 0.0); state[b + 5u] = vec4f(0.0, 0.0, q.z, 0.0);
}`;
    let e = this.addK.get(code); if (!e) this.addK.set(code, (e = { k: this.gpu.kernel({ code, label: 'mpm:add' }), u: this.gpu.uniforms('AddU', { lo: 'vec3f', s: 'f32', n: 'vec3u', base: 'u32', hi: 'vec3f', cap: 'u32', jitter: 'f32', seed: 'u32', mat: 'u32' }) }));
    e.u.set({ lo, s, n, base: this.count, hi, cap: this.capacity, jitter, seed, mat: mi }); this.gpu.clear(this.counter);
    e.k.over({ u: e.u, ctr: this.counter, pos: this.pos, vel: this.vel, attr: this.attr, state: this.state }, n);
    const got = (await this.gpu.read(this.counter, Uint32Array, 4))[0], add = Math.min(got, this.capacity - this.count); if (got > add) console.warn(`MPM: capacity ${this.capacity} reached, dropped ${got - add} particles`);
    this.count += add; this.uniforms.set({ count: this.count }); this._fresh = true; return add;
  }
  /** Append explicit particles. positions/velocities: Float32Array xyz; colors: Uint32Array from packRGB; temperatures: Float32Array. */
  addParticles({ positions, velocities, colors, temperatures, material = 0, velocity = [0, 0, 0], color = [0.8, 0.8, 0.8], temperature = 300, seed = 1 }) {
    const n = Math.min(positions.length / 3, this.capacity - this.count); if (n <= 0) return 0; const mi = this.materialIndex(material), M = this.materials[this.names[mi]].model;
    const P = new Float32Array(n * 4), W = new Float32Array(n * 4), A = new Uint32Array(n * 2), S = new Float32Array(n * 24), c0 = packRGB(color), one = M === 'fluid' || M === 'snow' ? 1 : 0;
    for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) { P[i * 4 + k] = positions[i * 3 + k]; W[i * 4 + k] = velocities ? velocities[i * 3 + k] : velocity[k]; } P[i * 4 + 3] = 1; W[i * 4 + 3] = temperatures ? temperatures[i] : temperature; A[i * 2] = colors ? colors[i] : c0; let h = Math.imul(i + 1 + seed * 65537, 2654435761); h ^= h >>> 15; A[i * 2 + 1] = (mi | (Math.imul(h, 2246822519) << 8)) >>> 0; const b = i * 24; S[b + 12] = 1; S[b + 15] = one; S[b + 17] = 1; S[b + 22] = 1; }
    this.gpu.flush(); const o = this.count; this.gpu.write(this.pos, P, o * 16); this.gpu.write(this.vel, W, o * 16); this.gpu.write(this.attr, A, o * 8); this.gpu.write(this.state, S, o * 96); this.count += n; this.uniforms.set({ count: this.count }); this._fresh = true; return n;
  }
  /** Continuous round nozzle: call once per update with the elapsed dt. The lattice travels with the jet, so the stream has no seams. */
  emitJet(jet, dt) {
    const { center, direction, radius, speed, material, color, temperature, rng, spin = 0 } = jet, s = this.spacing, L = Math.hypot(...direction), d = direction.map((x) => x / L), a = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = [a[1] * d[2] - a[2] * d[1], a[2] * d[0] - a[0] * d[2], a[0] * d[1] - a[1] * d[0]], ul = Math.hypot(...u); u.forEach((x, i) => (u[i] = x / ul)); const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const from = jet._z || 0, to = from + speed * dt; jet._z = to; const P = [], W = [], R = Math.ceil(radius / s), h = (n) => { let x = Math.imul(n | 0, 0x9e3779b1); x ^= x >>> 15; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13; return (x >>> 0) / 4294967296; };
    for (let k = Math.floor(from / s); k <= Math.floor(to / s); k++) for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) { const id = (k * 409 + j) * 409 + i, z = (k + 0.5 + 0.8 * (h(id * 3) - 0.5)) * s; if (z < from || z >= to) continue; const x = (i + 0.8 * (h(id * 3 + 1) - 0.5)) * s, y = (j + 0.8 * (h(id * 3 + 2) - 0.5)) * s; if (x * x + y * y > radius * radius) continue;
      for (let q = 0; q < 3; q++) { P.push(center[q] + u[q] * x + v[q] * y + d[q] * (to - z)); W.push(d[q] * speed + spin * (v[q] * x - u[q] * y)); } }
    return P.length ? this.addParticles({ positions: new Float32Array(P), velocities: new Float32Array(W), material, color, temperature, seed: Math.floor(to / s) + 1 }) : 0;
  }

  /** Re-order particles by 4^3 grid block (counting sort). Called automatically every `sortEvery` steps. */
  sort() {
    const b = this.b, m = this.uniforms, n = this.count; if (!n) return; this.gpu.clear(this.cnt); this.k.key.over({ mpm: m, posIn: this.pos, cnt: this.cnt, dst: b.dst }, n); this.scan.run(this.cnt);
    for (const [nm, k] of [['pos', 'mv4'], ['vel', 'mv4'], ['attr', 'mv2'], ['state', 'mv6']]) { this.k[k].over({ mpm: m, src: b[nm].read, out: b[nm].write, cnt: this.cnt, dst: b.dst }, n); b[nm].swap(); }
  }
  /** One explicit step of this.dt. */
  step() {
    const g = this.gpu, n = this.count; this.onStep?.(this.time, this.dt); this.uniforms.set({ time: this.time, dt: this.dt, heatDt: this.dt * (this.heat?.every || 1) });
    if (n) {
      if (this._fresh || this.steps % this.sortEvery === 0) { this.sort(); this._fresh = false; }
      const b = this.binds, bl = this.blocks; g.clear(this.grid); this.k.p2g.over({ ...b, grid: this.grid }, n);
      this.k.grid.run({ mpm: this.uniforms, grid: this.grid, ...this.colliderBinds }, Math.min(bl, 65535), Math.ceil(bl / 65535));
      if (this.heat && this.steps % this.heat.every === 0) { g.clear(this.heatA); this.k.hp.over({ ...b, heat: this.heatA }, n); this.k.hg.over({ mpm: this.uniforms, gridV: this.grid, heat: this.heatA, dT: this.heatD }, this.res); this.k.hq.over({ ...b, dT: this.heatD }, n); }
      this.k.g2p.over({ ...b, gridV: this.grid, ...this.colliderBinds }, n);
    }
    this.time += this.dt; if (++this.steps % Math.max(1, Math.min(16, Math.round(1.6e7 / (n + 1)))) === 0) g.flush();
  }
  /**
   * Advance by any dt with constant internal steps. The remainder is kept in `lead`; renderers draw at x + v * lead, so slow motion stays smooth.
   * Returns the number of steps taken.
   */
  advance(dt, maxSteps = 4000) { this.lead += dt; let n = 0; while (this.lead >= this.dt * (1 - 1e-6) && n < maxSteps) { this.step(); this.lead -= this.dt; n++; } this.lead = Math.max(0, n >= maxSteps ? 0 : this.lead); this.uniforms.set({ lead: this.lead, time: this.time }); return n; }
  /** Slow CPU read-back for tests and tuning. */
  async stats() {
    const P = await this.gpu.read(this.pos, Float32Array, this.count * 16), W = await this.gpu.read(this.vel, Float32Array, this.count * 16), A = await this.gpu.read(this.attr, Uint32Array, this.count * 8), rho = this.names.map((n) => this.materials[n].density), V0 = this.spacing ** 3;
    const o = { count: this.count, mass: 0, momentum: [0, 0, 0], com: [0, 0, 0], kinetic: 0, maxSpeed: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], bad: 0, meanDensity: 0, meanT: 0 };
    for (let i = 0; i < this.count; i++) { const m = rho[A[i * 2 + 1] & 255] * V0; let s = 0, ok = true; o.mass += m; o.meanDensity += P[i * 4 + 3]; o.meanT += W[i * 4 + 3]; for (let k = 0; k < 3; k++) { const x = P[i * 4 + k], v = W[i * 4 + k]; if (!isFinite(x + v)) ok = false; o.com[k] += m * x; o.momentum[k] += m * v; s += v * v; o.min[k] = Math.min(o.min[k], x); o.max[k] = Math.max(o.max[k], x); } if (!ok) o.bad++; o.kinetic += 0.5 * m * s; o.maxSpeed = Math.max(o.maxSpeed, Math.sqrt(s)); }
    o.com = o.com.map((x) => x / o.mass); o.meanDensity /= this.count; o.meanT /= this.count; o.positions = P; o.velocities = W; o.attributes = A; return o;
  }
  /** Forget all particles (keeps pipelines and buffers). */
  reset() { this.count = 0; this.time = 0; this.steps = 0; this.lead = 0; this.uniforms.set({ count: 0, time: 0, lead: 0 }); }
  destroy() { for (const k of ['pos', 'vel', 'attr', 'state']) this.b[k].destroy(); for (const b of [this.b.dst, this.grid, this.cnt, this.counter, this.heatA, this.heatD]) b?.destroy(); this.scan.destroy(); this.uniforms.destroy(); this.matU.destroy(); for (const e of this.addK.values()) e.u.destroy(); }
}
/** Linear rgb [0..1] to the packed particle colour. */
export const packRGB = (c) => { const q = (x) => Math.round(Math.sqrt(Math.min(1, Math.max(0, x))) * 255); return (q(c[0]) | (q(c[1]) << 8) | (q(c[2]) << 16) | (255 << 24)) >>> 0; };
