/** WGSL for the gas solver. Velocity lives on a staggered (MAC) grid packed in one rgba16float texture of size N+1: texel (i,j,k).x is u on the face between cells i-1 and i, and so on. */
export const SIM_FIELDS = {
  origin: 'vec3f', h: 'f32', n: 'vec3i', dt: 'f32', openLo: 'vec3f', time: 'f32', openHi: 'vec3f', step: 'u32', gravity: 'vec3f', buoyancy: 'f32', wind: 'vec3f', weight: 'f32',
  ambientK: 'f32', vorticity: 'f32', turbulence: 'f32', turbulenceScale: 'f32', turbulenceSpeed: 'f32', turbulenceMask: 'f32', drag: 'f32', dissipation: 'f32',
  cooling: 'f32', radiativeCooling: 'f32', radiativeRef: 'f32', ignition: 'f32', burnRate: 'f32', heat: 'f32', soot: 'f32', expansion: 'f32',
  extraDissipation: 'f32', maccormack: 'f32', maccormackVel: 'f32', detailReset: 'u32',
};
export const HEAD = (o) => /* wgsl */`
#include <noise>
${o.simStruct}
${o.userStruct}
struct Gas { density: f32, temperature: f32, fuel: f32, extra: f32, velocity: vec3f, expansion: f32 }
struct Solid { distance: f32, velocity: vec3f }
@group(0) @binding(0) var<uniform> sim: Sim;
@group(0) @binding(1) var<uniform> user: User;
@group(0) @binding(2) var smp: sampler;
`;
/** Interpolated velocity and characteristics. x is in grid units: cell (i,j,k) has its centre at (i+.5, j+.5, k+.5). */
const VEL = /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>;
fn velAt(x: vec3f) -> vec3f { let n = vec3f(sim.n); let d = 1.0 / (n + 1.0); let c = clamp(x, vec3f(0.5), n - 0.5); let f = clamp(x, vec3f(0.0), n) + 0.5;
  return vec3f(textureSampleLevel(vel, smp, vec3f(f.x, c.y, c.z) * d, 0.0).x, textureSampleLevel(vel, smp, vec3f(c.x, f.y, c.z) * d, 0.0).y, textureSampleLevel(vel, smp, vec3f(c.x, c.y, f.z) * d, 0.0).z); }
// RK2 (Ralston) characteristic; s in seconds, negative = backwards.
fn trace(x: vec3f, s: f32) -> vec3f { let k = s / sim.h; let v1 = velAt(x); let v2 = velAt(x + v1 * k * 0.6666667); return x + (v1 * 0.25 + v2 * 0.75) * k; }
fn inside(x: vec3f, m: f32) -> bool { return all(x >= vec3f(m)) && all(x <= vec3f(sim.n) - m); }
`;
const OBST = (o) => o.obstacle ? /* wgsl */`
${o.obstacle}
fn solidAt(p: vec3f) -> Solid { return gasObstacle(p); }` : /* wgsl */`
fn solidAt(p: vec3f) -> Solid { return Solid(1e9, vec3f(0.0)); }`;
const USER = (o) => `${o.resources || ''}\n${o.common || ''}\n`;

/** phi: rgba16f cell-centred. Forward (semi-Lagrangian) and corrector (MacCormack with local clamping, Selle et al. 2008). */
export const advectScalar = (o) => HEAD(o) + VEL + /* wgsl */`
@group(0) @binding(4) var phi: texture_3d<f32>; @group(0) @binding(5) var hat: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
// Outside an open face there is only clean ambient air.
fn ambientMask(x: vec3f) -> f32 { let n = vec3f(sim.n); let lo = select(vec3f(1.0), clamp(x + 0.5, vec3f(0.0), vec3f(1.0)), sim.openLo > vec3f(0.5)); let hi = select(vec3f(1.0), clamp(n - x + 0.5, vec3f(0.0), vec3f(1.0)), sim.openHi > vec3f(0.5)); return lo.x * lo.y * lo.z * hi.x * hi.y * hi.z; }
@compute @workgroup_size(4,4,4) fn forward(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i >= sim.n)) { return; } let x = trace(vec3f(g) + 0.5, -sim.dt);
  textureStore(dst, i, textureSampleLevel(phi, smp, x / vec3f(sim.n), 0.0) * ambientMask(x)); }
@compute @workgroup_size(4,4,4) fn correct(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i >= sim.n)) { return; } let c = vec3f(g) + 0.5; let f = textureLoad(hat, i, 0); let b = trace(c, -sim.dt); let a = trace(c, sim.dt); var r = f;
  if (inside(b, 0.5) && inside(a, 0.5)) {
    let back = textureSampleLevel(hat, smp, a / vec3f(sim.n), 0.0); r = f + 0.5 * sim.maccormack * (textureLoad(phi, i, 0) - back);
    let q = vec3i(floor(b - 0.5)); var lo = vec4f(1e9); var hi = vec4f(-1e9);
    for (var k = 0; k < 8; k++) { let s = textureLoad(phi, clamp(q + vec3i(k & 1, (k >> 1) & 1, k >> 2), vec3i(0), sim.n - 1), 0); lo = min(lo, s); hi = max(hi, s); }
    r = clamp(r, lo, hi); }
  textureStore(dst, i, r); }
`;
export const advectVelocity = (o) => HEAD(o) + VEL + /* wgsl */`
@group(0) @binding(5) var hat: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
fn faceUv(x: vec3f, a: i32) -> vec3f { var y = clamp(x, vec3f(0.5), vec3f(sim.n) - 0.5); y[a] = clamp(x[a], 0.0, f32(sim.n[a])) + 0.5; return y / (vec3f(sim.n) + 1.0); }
fn facePos(i: vec3i, a: i32) -> vec3f { var x = vec3f(i) + 0.5; x[a] -= 0.5; return x; }
fn valid(i: vec3i, a: i32) -> bool { var m = sim.n; m[a] += 1; return all(i < m); }
@compute @workgroup_size(4,4,4) fn forward(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i > sim.n)) { return; } var r = vec3f(0.0);
  for (var a = 0; a < 3; a++) { if (valid(i, a)) { r[a] = textureSampleLevel(vel, smp, faceUv(trace(facePos(i, a), -sim.dt), a), 0.0)[a]; } }
  textureStore(dst, i, vec4f(r, 0.0)); }
@compute @workgroup_size(4,4,4) fn correct(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i > sim.n)) { return; } let f = textureLoad(hat, i, 0).xyz; let o = textureLoad(vel, i, 0).xyz; var r = f;
  for (var a = 0; a < 3; a++) { if (!valid(i, a)) { continue; } let x = facePos(i, a); let b = trace(x, -sim.dt); let e = trace(x, sim.dt); if (!inside(b, 0.5) || !inside(e, 0.5)) { continue; }
    let v = f[a] + 0.5 * sim.maccormackVel * (o[a] - textureSampleLevel(hat, smp, faceUv(e, a), 0.0)[a]);
    var s = b - 0.5; s[a] += 0.5; let q = vec3i(floor(s)); var m = sim.n - 1; m[a] += 1; var lo = 1e9; var hi = -1e9;
    for (var k = 0; k < 8; k++) { let w = textureLoad(vel, clamp(q + vec3i(k & 1, (k >> 1) & 1, k >> 2), vec3i(0), m), 0)[a]; lo = min(lo, w); hi = max(hi, w); }
    r[a] = clamp(v, lo, hi); }
  textureStore(dst, i, vec4f(r, 0.0)); }
`;
export const curl = (o) => HEAD(o) + VEL + /* wgsl */`
@group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { if (any(vec3i(g) >= sim.n)) { return; } let c = vec3f(g) + 0.5; let k = 0.5 / sim.h;
  let X = velAt(c + vec3f(1,0,0)) - velAt(c - vec3f(1,0,0)); let Y = velAt(c + vec3f(0,1,0)) - velAt(c - vec3f(0,1,0)); let Z = velAt(c + vec3f(0,0,1)) - velAt(c - vec3f(0,0,1));
  let w = vec3f(Y.z - Z.y, Z.x - X.z, X.y - Y.x) * k; textureStore(dst, g, vec4f(w, length(w))); }
`;
/** Combustion, emitter, cooling, dissipation and all body forces. Writes the new scalars and a velocity increment + divergence source. */
export const sources = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var phi: texture_3d<f32>; @group(0) @binding(5) var curlTex: texture_3d<f32>;
@group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>; @group(0) @binding(7) var dforce: texture_storage_3d<rgba16float, write>;
${USER(o)}${OBST(o)}
${o.emitter || 'fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {}'}
${o.force || 'fn gasForce(p: vec3f, g: Gas) -> vec3f { return vec3f(0.0); }'}
fn cw(i: vec3i) -> f32 { return textureLoad(curlTex, clamp(i, vec3i(0), sim.n - 1), 0).w; }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = vec3i(id); if (any(i >= sim.n)) { return; } let p = sim.origin + (vec3f(id) + 0.5) * sim.h; let dt = sim.dt; let s = textureLoad(phi, i, 0);
  let v0 = 0.5 * (textureLoad(vel, i, 0).xyz + vec3f(textureLoad(vel, i + vec3i(1,0,0), 0).x, textureLoad(vel, i + vec3i(0,1,0), 0).y, textureLoad(vel, i + vec3i(0,0,1), 0).z));
  var g = Gas(s.x, s.y, s.z, s.w, v0, 0.0);
  if (g.fuel > 1e-5 && g.temperature > sim.ignition * 0.7) {
    let b = g.fuel * (1.0 - exp(-sim.burnRate * dt)) * smoothstep(sim.ignition * 0.7, sim.ignition * 1.3, g.temperature);
    g.fuel -= b; g.temperature += sim.heat * b; g.density += sim.soot * b; g.expansion += sim.expansion * b / dt; }
  let T = max(g.temperature, 0.0); let tr = T / sim.radiativeRef; // exact solution of dT/dt = -k Tref (T/Tref)^4
  g.temperature = T / pow(1.0 + 3.0 * sim.radiativeCooling * dt * tr * tr * tr, 0.33333333) * exp(-sim.cooling * dt);
  gasEmit(p, &g, dt);
  let dil = exp(-(g.expansion) * dt); g.density *= dil * exp(-sim.dissipation * dt); g.fuel *= dil; g.extra *= exp(-sim.extraDissipation * dt);
  if (solidAt(p).distance < -1.5 * sim.h) { g.density = 0.0; g.temperature = 0.0; g.fuel = 0.0; g.extra = 0.0; }
  var a = -sim.gravity * (sim.buoyancy * g.temperature / (sim.ambientK + g.temperature) - sim.weight * g.density);
  if (sim.vorticity > 0.0) { let w = textureLoad(curlTex, i, 0); let e = vec3f(cw(i + vec3i(1,0,0)) - cw(i - vec3i(1,0,0)), cw(i + vec3i(0,1,0)) - cw(i - vec3i(0,1,0)), cw(i + vec3i(0,0,1)) - cw(i - vec3i(0,0,1)));
    a += sim.vorticity * sim.h * cross(e / (length(e) + 1e-3 + 0.02 * w.w), w.xyz); }
  if (sim.turbulence > 0.0) { let m = clamp((g.density + g.temperature / 500.0) * sim.turbulenceMask, 0.0, 1.0);
    if (m > 0.002) { let q = p / sim.turbulenceScale; let u = sim.time * sim.turbulenceSpeed; a += sim.turbulence * m * (curl(q + vec3f(0.0, -u, 3.1)) + 0.6 * curl(q * 2.13 + vec3f(u * 1.3, 7.7, u))); } }
  a += (sim.wind - v0) * sim.drag + gasForce(p, g);
  textureStore(dst, i, clamp(vec4f(g.density, g.temperature, g.fuel, g.extra), vec4f(0.0, 0.0, 0.0, -6e4), vec4f(6e4)));
  textureStore(dforce, i, vec4f(clamp(g.velocity - v0 + a * dt, vec3f(-6e4), vec3f(6e4)), g.expansion)); }
`;
const FACE = /* wgsl */`
fn faceWorld(i: vec3i, a: i32) -> vec3f { var x = vec3f(i) + 0.5; x[a] -= 0.5; return sim.origin + x * sim.h; }
fn wall(i: vec3i, a: i32) -> bool { return (i[a] == 0 && sim.openLo[a] < 0.5) || (i[a] == sim.n[a] && sim.openHi[a] < 0.5); }
fn solidVel(i: vec3i, a: i32) -> f32 { if (wall(i, a)) { return 0.0; } let s = solidAt(faceWorld(i, a)); return select(0.0, s.velocity[a], s.distance < sim.h); }
const AX = array<vec3i, 3>(vec3i(1,0,0), vec3i(0,1,0), vec3i(0,0,1));
`;
/** Adds the cell-centred increment to the faces, writes velocity and rhs = h * (div u - expansion), using open face fractions (Batty et al. 2007). */
export const applyForce = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var force: texture_3d<f32>; @group(0) @binding(5) var wt: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
${USER(o)}${OBST(o)}${FACE}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i > sim.n)) { return; } let u = textureLoad(vel, i, 0).xyz; let w = textureLoad(wt, i, 0).xyz; var r = vec3f(0.0); let c = textureLoad(force, min(i, sim.n - 1), 0).xyz;
  for (var a = 0; a < 3; a++) { var m = sim.n; m[a] += 1; if (any(i >= m)) { continue; } if (w[a] < 0.01) { r[a] = solidVel(i, a); continue; }
    let l = textureLoad(force, max(i - AX[a], vec3i(0)), 0)[a]; r[a] = u[a] + 0.5 * (l + c[a]); }
  textureStore(dst, i, vec4f(r, 0.0)); }
`;
export const divergence = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var force: texture_3d<f32>; @group(0) @binding(5) var wt: texture_3d<f32>; @group(0) @binding(6) var rhs: texture_storage_3d<r32float, write>;
${USER(o)}${OBST(o)}${FACE}
fn flux(i: vec3i, a: i32) -> f32 { let w = textureLoad(wt, i, 0)[a]; var f = w * textureLoad(vel, i, 0)[a]; if (w < 0.999) { f += (1.0 - w) * solidVel(i, a); } return f; }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i >= sim.n)) { return; } if (textureLoad(wt, i, 0).a < 0.5) { textureStore(rhs, i, vec4f(0.0)); return; }
  var d = 0.0; for (var a = 0; a < 3; a++) { d += flux(i + AX[a], a) - flux(i, a); } textureStore(rhs, i, vec4f(d - textureLoad(force, i, 0).w * sim.h, 0.0, 0.0, 0.0)); }
`;
export const project = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var p: texture_storage_3d<r32float, read>; @group(0) @binding(5) var wt: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i > sim.n)) { return; } var u = textureLoad(vel, i, 0).xyz; let w = textureLoad(wt, i, 0).xyz; let ax = array<vec3i, 3>(vec3i(1,0,0), vec3i(0,1,0), vec3i(0,0,1));
  for (var a = 0; a < 3; a++) { var m = sim.n; m[a] += 1; if (any(i >= m) || w[a] < 0.01) { continue; }
    var hi = 0.0; var lo = 0.0; if (i[a] < sim.n[a]) { hi = textureLoad(p, i).r; } if (i[a] > 0) { lo = textureLoad(p, i - ax[a]).r; }
    u[a] -= (hi - lo) * select(1.0, 2.0, i[a] == 0 || i[a] == sim.n[a]); }
  textureStore(dst, i, vec4f(clamp(u, vec3f(-6e4), vec3f(6e4)), 0.0)); }
`;
export const weights = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(6) var dst: texture_storage_3d<rgba8unorm, write>;
${USER(o)}${OBST(o)}${FACE}
fn openness(i: vec3i, a: i32) -> f32 { var m = sim.n; m[a] += 1; if (any(i >= m) || wall(i, a)) { return 0.0; } let f = clamp(0.5 + solidAt(faceWorld(i, a)).distance / sim.h, 0.0, 1.0); return select(f, 0.0, f < 0.05); }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = vec3i(g); if (any(i > sim.n)) { return; } let w = vec3f(openness(i, 0), openness(i, 1), openness(i, 2)); let q = max(w, vec3f(openness(i + AX[0], 0), openness(i + AX[1], 1), openness(i + AX[2], 2)));
  textureStore(dst, i, vec4f(w, select(0.0, 1.0, max(q.x, max(q.y, q.z)) > 0.0 && all(i < sim.n)))); }
`;
/** Two staggered advected displacement fields (metres), regenerated in turn (Neyret 2003), for noise that travels with the gas. */
export const detail = (o) => HEAD(o) + VEL + /* wgsl */`
@group(0) @binding(4) var dA: texture_3d<f32>; @group(0) @binding(5) var dB: texture_3d<f32>; @group(0) @binding(6) var oA: texture_storage_3d<rgba16float, write>; @group(0) @binding(7) var oB: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let m = textureDimensions(oA); if (any(g >= m)) { return; } let uv = (vec3f(g) + 0.5) / vec3f(m); let x = uv * vec3f(sim.n); let b = trace(x, -sim.dt); let q = b / vec3f(sim.n); let s = (b - x) * sim.h;
  textureStore(oA, g, vec4f(select(textureSampleLevel(dA, smp, q, 0.0).xyz + s, vec3f(0.0), (sim.detailReset & 1u) != 0u), 0.0));
  textureStore(oB, g, vec4f(select(textureSampleLevel(dB, smp, q, 0.0).xyz + s, vec3f(0.0), (sim.detailReset & 2u) != 0u), 0.0)); }
`;
export const stats = (o) => HEAD(o) + /* wgsl */`
@group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var phi: texture_3d<f32>; @group(0) @binding(5) var wt: texture_3d<f32>; @group(0) @binding(6) var rhs: texture_storage_3d<r32float, read>; @group(0) @binding(7) var<storage, read_write> stat: array<vec4f>;
var<workgroup> A: array<vec4f, 256>; var<workgroup> B: array<vec4f, 256>; var<workgroup> C: array<vec4f, 256>;
@compute @workgroup_size(8,8,4) fn main(@builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u, @builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = vec3i(g); var a = vec4f(0.0); var b = vec4f(0.0); var c = vec4f(0.0);
  if (all(i < sim.n)) { let s = textureLoad(phi, i, 0); let u = textureLoad(vel, i, 0).xyz; let e = vec3f(textureLoad(vel, i + vec3i(1,0,0), 0).x, textureLoad(vel, i + vec3i(0,1,0), 0).y, textureLoad(vel, i + vec3i(0,0,1), 0).z); let v = 0.5 * (u + e);
    a = s; let d = textureLoad(rhs, i).r / sim.h; b = vec4f(d * d, textureLoad(wt, i, 0).a, 0.5 * dot(v, v), abs(d)); c = vec4f(length(v), s.x, s.y, f32(!(dot(v, v) + s.x + s.y < 1e18))); }
  A[li] = a; B[li] = b; C[li] = c; workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) { if (li < s) { A[li] += A[li + s]; let p = B[li]; let q = B[li + s]; B[li] = vec4f(p.xyz + q.xyz, max(p.w, q.w)); C[li] = max(C[li], C[li + s]); } workgroupBarrier(); }
  if (li == 0u) { let o = 3u * (w.x + nw.x * (w.y + nw.y * w.z)); stat[o] = A[0]; stat[o + 1u] = B[0]; stat[o + 2u] = C[0]; } }
`;
