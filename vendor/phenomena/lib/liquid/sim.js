import { Batch, PrefixSum } from './util.js';
import { PoissonMG } from './pressure.js';

const FACES = ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'];
export const LIQUID_FIELDS = {
  dims: 'vec3u', capacity: 'u32', origin: 'vec3f', h: 'f32', lo: 'vec3f', dt: 'f32', hi: 'vec3f', time: 'f32', gravity: 'vec3f', flip: 'f32',
  open: 'u32', step: 'u32', vref: 'f32', friction: 'f32', sigma: 'f32', visc: 'f32', density: 'f32', separation: 'f32', maxSpeed: 'f32', cfl: 'f32', nSinks: 'u32', hole: 'f32', inner: 'vec3u', affine: 'f32',
  solidP: 'vec4f[16]', sinks: 'vec4f[16]',
};
/** WGSL shared by simulation, whitewater and surface: domain helpers, solids, particle layout. `u` is the Uniforms object for LIQUID_FIELDS. */
export const liquidCommon = (u, solidWGSL) => /* wgsl */`
#include <sdf>
#include <hash>
${u.wgsl}
struct PosId { x: vec3f, id: u32 }
struct VelC { v: vec3f, c: u32 }
@group(0) @binding(0) var<uniform> L: ${u.name};
fn solidParam(i: u32) -> vec4f { return L.solidP[i]; }
${solidWGSL}
// Distance to the closed domain walls (positive inside the domain).
fn wallSDF(p: vec3f) -> f32 { var d = 1e6; let a = p - L.lo; let b = L.hi - p;
  if ((L.open & 1u) == 0u) { d = min(d, a.x); } if ((L.open & 2u) == 0u) { d = min(d, b.x); } if ((L.open & 4u) == 0u) { d = min(d, a.y); }
  if ((L.open & 8u) == 0u) { d = min(d, b.y); } if ((L.open & 16u) == 0u) { d = min(d, a.z); } if ((L.open & 32u) == 0u) { d = min(d, b.z); } return d; }
fn allSDF(p: vec3f, t: f32) -> f32 { return min(solidSDF(p, t), wallSDF(p)); }
fn allNormal(p: vec3f, t: f32, e: f32) -> vec3f { let k = vec2f(1.0, -1.0); let g = k.xyy * allSDF(p + k.xyy * e, t) + k.yyx * allSDF(p + k.yyx * e, t) + k.yxy * allSDF(p + k.yxy * e, t) + k.xxx * allSDF(p + k.xxx * e, t); return g / max(length(g), 1e-9); }
fn allVel(p: vec3f, t: f32) -> vec3f { if (wallSDF(p) < solidSDF(p, t)) { return vec3f(0.0); } return solidVel(p, t); }
fn gridPos(p: vec3f) -> vec3f { return (p - L.origin) / L.h; }
fn cidx(c: vec3u) -> u32 { return c.x + L.dims.x * (c.y + L.dims.y * c.z); }
fn isInner(c: vec3u) -> bool { return all(c >= vec3u(1u)) && all(c <= L.inner); }
`;
const NO_SOLID = 'fn solidSDF(p: vec3f, t: f32) -> f32 { return 1e6; }';
const NO_VEL = 'fn solidVel(p: vec3f, t: f32) -> vec3f { return vec3f(0.0); }';

const simCode = (u, solid, force) => /* wgsl */`
${liquidCommon(u, solid)}
struct Em { a: vec4f, b: vec4f, vel: vec4f, n: u32, idBase: u32, kind: u32, seed: u32, dt: f32, hold: f32, reach: f32 }
@group(0) @binding(1) var<storage, read_write> pos: array<PosId>;
@group(0) @binding(2) var<storage, read_write> vel: array<VelC>;
@group(0) @binding(3) var<storage, read_write> aff: array<vec4u>;
@group(0) @binding(4) var<storage, read_write> cnt: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> count: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> key: array<vec2u>;
@group(0) @binding(7) var<storage, read> start: array<u32>;
@group(0) @binding(8) var<storage, read> posR: array<PosId>;
@group(0) @binding(9) var<storage, read> velR: array<VelC>;
@group(0) @binding(10) var<storage, read> affR: array<vec4u>;
@group(0) @binding(11) var<storage, read> keyR: array<vec2u>;
@group(0) @binding(12) var<storage, read_write> pargs: array<u32>;
@group(0) @binding(13) var<storage, read_write> acc: array<atomic<i32>>;
@group(0) @binding(14) var<storage, read_write> cen: array<atomic<i32>>;
@group(0) @binding(15) var<storage, read_write> V: array<vec4f>;
@group(0) @binding(16) var<storage, read_write> VO: array<vec4f>;
@group(0) @binding(17) var<storage, read> Vr: array<vec4f>;
@group(0) @binding(18) var<storage, read> VOr: array<vec4f>;
@group(0) @binding(19) var<storage, read_write> node: array<f32>;
@group(0) @binding(20) var<storage, read> nodeR: array<f32>;
@group(0) @binding(21) var<storage, read_write> SF: array<vec4f>;
@group(0) @binding(22) var<storage, read> SFr: array<vec4f>;
@group(0) @binding(23) var<storage, read_write> SV: array<vec4f>;
@group(0) @binding(24) var<storage, read> SVr: array<vec4f>;
@group(0) @binding(25) var<storage, read_write> C: array<vec2f>;
@group(0) @binding(26) var<storage, read> Cr: array<vec2f>;
@group(0) @binding(27) var<storage, read_write> ctype: array<u32>;
@group(0) @binding(28) var<storage, read> ctypeR: array<u32>;
@group(0) @binding(29) var<storage, read_write> A: array<vec4f>;
@group(0) @binding(30) var<storage, read_write> rhs: array<f32>;
@group(0) @binding(31) var<storage, read_write> tiles: array<u32>;
@group(0) @binding(32) var<storage, read_write> targs: array<atomic<u32>>;
@group(0) @binding(33) var<storage, read> Pr: array<f32>;
@group(0) @binding(34) var<storage, read_write> DI: array<vec4f>;
@group(0) @binding(35) var<storage, read> DIr: array<vec4f>;
@group(0) @binding(36) var<storage, read_write> aux: array<vec4f>;
@group(0) @binding(37) var<uniform> E: Em;
@group(0) @binding(38) var<storage, read_write> S1: array<f32>;
@group(0) @binding(39) var<storage, read> S1r: array<f32>;
@group(0) @binding(40) var<storage, read_write> K: array<vec4f>;
@group(0) @binding(41) var<storage, read> Kr: array<vec4f>;
const FP = 1048576.0; const PPC = 8.0; const RP = 0.3;
${force}

// ---------------------------------------------------------------- birth
fn append(x: vec3f, v: vec3f, id: u32) { if (any(x <= L.lo) || any(x >= L.hi) || allSDF(x, L.time) < 0.05 * L.h) { return; } let s = atomicAdd(&cnt[0], 1u); if (s >= L.capacity) { return; }
  pos[s] = PosId(x, id); vel[s] = VelC(v, 0u); aff[s] = vec4u(0u); aux[s] = vec4f(0.0); }
${/* region test is spliced per fill() call */''}
@compute @workgroup_size(4, 4, 4) fn fill(@builtin(global_invocation_id) c: vec3u) { if (!isInner(c)) { return; }
  for (var k = 0u; k < 8u; k++) { let r = hash33(vec3i(c * 2u + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u)) + i32(E.seed) * 977); let x = L.origin + (vec3f(c) + (vec3f(vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u)) + 0.5 + (r - 0.5) * 0.55) * 0.5) * L.h;
    if (fillSDF(x) < 0.0) { append(x, fillVel(x), E.idBase + cidx(c) * 8u + k); } } }
@compute @workgroup_size(64) fn emit(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= E.n) { return; } let id = E.idBase + i; let r = fract(vec3f(0.5) + vec3f(vec3u(id * 3518319155u, id * 2882110345u, id * 2360945575u) >> vec3u(8u)) / 16777216.0); /* R3 low-discrepancy sequence: even density, no clumps */ let r2 = hash33(vec3i(i32(id), i32(E.seed), 9));
  let ax = E.b.xyz; let q = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(ax.y) > 0.9); let t1 = normalize(cross(q, ax)); let t2 = cross(ax, t1); let th = 6.2831853 * r.y; var x = E.a.xyz;
  let fr = (f32(i) + r.z) / f32(E.n);
  if (E.kind == 0u) { x += (t1 * cos(th) + t2 * sin(th)) * E.a.w * sqrt(r.x) + E.vel.xyz * E.dt * fr; }
  else if (E.kind == 1u) { x += (t1 * (r.x - 0.5) * 2.0 * E.a.w + t2 * (r.y - 0.5) * 2.0 * E.b.w) + E.vel.xyz * E.dt * fr; }
  else { let z = r.x * 2.0 - 1.0; let s = sqrt(1.0 - z * z); x += vec3f(s * cos(th), z, s * sin(th)) * E.a.w * pow(r.z, 0.33333); }
  append(x, E.vel.xyz + (r2 * 2.0 - 1.0) * E.vel.w, id); }
// Particles still inside the nozzle move with the nozzle, so the artificial end cap of the jet cannot disturb it.
@compute @workgroup_size(256) fn nozzle(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= pargsN()) { return; } let d = pos[i].x - E.a.xyz; let z = dot(d, E.b.xyz); if (z < -0.5 * L.h || z > E.hold || length(d - z * E.b.xyz) > E.reach) { return; } vel[i] = VelC(E.vel.xyz, 0u); aff[i] = vec4u(0u); }
@compute @workgroup_size(1) fn setArgs() { let n = min(atomicLoad(&cnt[0]), L.capacity); atomicStore(&cnt[0], n); pargs[0] = (n + 255u) / 256u; pargs[1] = 1u; pargs[2] = 1u; pargs[3] = 0u; pargs[4] = 6u; pargs[5] = n; pargs[6] = 0u; pargs[7] = 0u; }
@compute @workgroup_size(1) fn alive() { let n = start[L.dims.x * L.dims.y * L.dims.z]; atomicStore(&cnt[0], n); pargs[0] = (n + 255u) / 256u; pargs[1] = 1u; pargs[2] = 1u; pargs[3] = 0u; pargs[4] = 6u; pargs[5] = n; pargs[6] = 0u; pargs[7] = 0u; }

// ---------------------------------------------------------------- counting sort
fn sunk(x: vec3f) -> bool { for (var i = 0u; i < L.nSinks; i++) { let a = L.sinks[2u * i]; let b = L.sinks[2u * i + 1u]; if (b.w < 0.5) { if (all(x > a.xyz) && all(x < b.xyz)) { return true; } } else if (distance(x, a.xyz) < a.w) { return true; } } return false; }
@compute @workgroup_size(256) fn bin(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= atomicLoad(&cnt[0])) { return; } let x = pos[i].x;
  let ok = all(x > L.lo) && all(x < L.hi) && !sunk(x); if (!ok) { key[i] = vec2u(0xffffffffu); return; } let c = cidx(vec3u(gridPos(x))); key[i] = vec2u(c, atomicAdd(&count[c], 1u)); }
@compute @workgroup_size(256) fn reorder(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= atomicLoad(&cnt[0])) { return; } let k = keyR[i]; if (k.x == 0xffffffffu) { return; } let j = start[k.x] + k.y; pos[j] = posR[i]; vel[j] = velR[i]; aff[j] = affR[i]; }

// ---------------------------------------------------------------- solids: face apertures (cut cells) and velocities
@compute @workgroup_size(4, 4, 4) fn solidNodes(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let d = allSDF(L.origin + vec3f(c) * L.h, L.time) / L.h; node[cidx(c)] = select(d, 0.0, abs(d) < 1e-4); }
fn nd(c: vec3u) -> f32 { return nodeR[cidx(min(c, L.dims - 1u))]; }
fn area(a: f32, b: f32, c: f32, d: f32) -> f32 { let p = max(a, 0.0) + max(b, 0.0) + max(c, 0.0) + max(d, 0.0); let f = p / max(abs(a) + abs(b) + abs(c) + abs(d), 1e-9); return select(f, 0.0, f < 0.03); }
@compute @workgroup_size(4, 4, 4) fn solidFaces(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let X = vec3u(1u, 0u, 0u); let Y = vec3u(0u, 1u, 0u); let Z = vec3u(0u, 0u, 1u);
  let n0 = nd(c); let nx = nd(c + X); let ny = nd(c + Y); let nz = nd(c + Z); let nxy = nd(c + X + Y); let nxz = nd(c + X + Z); let nyz = nd(c + Y + Z); let nn = nd(c + X + Y + Z); let i = cidx(c);
  SF[i] = vec4f(area(n0, ny, nz, nyz), area(n0, nx, nz, nxz), area(n0, nx, ny, nxy), 0.125 * (n0 + nx + ny + nz + nxy + nxz + nyz + nn)); let p = L.origin + vec3f(c) * L.h; let e = 0.5 * L.h;
  SV[i] = vec4f(allVel(p + vec3f(0.0, e, e), L.time).x, allVel(p + vec3f(e, 0.0, e), L.time).y, allVel(p + vec3f(e, e, 0.0), L.time).z, 1.0); }
@compute @workgroup_size(4, 4, 4) fn solidRest(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } var s = 0.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let q = vec3i(c) + vec3i(x, y, z); if (any(q < vec3i(0)) || any(q >= vec3i(L.dims))) { continue; } let w = select(vec3f(0.125), vec3f(0.75), vec3i(x, y, z) == vec3i(0)); s += w.x * w.y * w.z * clamp(0.5 + SFr[cidx(vec3u(q))].w, 0.0, 1.0); } } }
  SV[cidx(c)].w = s; }

// ---------------------------------------------------------------- particles to grid
@compute @workgroup_size(256) fn p2g(@builtin(global_invocation_id) g: vec3u) { let pi = g.x; if (pi >= atomicLoad(&cnt[0])) { return; } let gp = gridPos(posR[pi].x); let v = velR[pi]; let a = affR[pi];
  let a0 = unpack2x16float(a.x); let a1 = unpack2x16float(a.y); let a2 = unpack2x16float(a.z); let a3 = unpack2x16float(a.w); let a4 = unpack2x16float(v.c); let M = mat3x3f(vec3f(a0, a1.x), vec3f(a1.y, a2), vec3f(a3, a4.x)); // rows of the affine matrix
  let sc = FP / L.vref;
  for (var c = 0u; c < 3u; c++) { var e = vec3f(0.5); e[c] = 0.0; let q = gp - e; let b = floor(q); let f = q - b; let bi = vec3u(b); let row = M[c] * L.affine;
    for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w3 = select(1.0 - f, f, o == vec3u(1u)); let w = w3.x * w3.y * w3.z; let i = (cidx(bi + o) * 3u + c) * 2u;
      atomicAdd(&acc[i], i32(w * clamp(v.v[c] + dot(row, vec3f(o) - f), -L.maxSpeed, L.maxSpeed) * sc)); atomicAdd(&acc[i + 1u], i32(w * FP)); } }
  let q = gp - 0.5; let b = floor(q); let f = q - b; for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w3 = select(1.0 - f, f, o == vec3u(1u)); let i = cidx(vec3u(b) + o) * 2u; atomicAdd(&cen[i], i32(w3.x * w3.y * w3.z * FP)); atomicMin(&cen[i + 1u], i32((length(vec3f(o) - f) - RP) * 65536.0) - 1000000); } }
@compute @workgroup_size(4, 4, 4) fn gridInit(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var v = vec3f(0.0); var m = 0.0;
  for (var k = 0u; k < 3u; k++) { let w = f32(atomicLoad(&acc[(i * 3u + k) * 2u + 1u])); if (w > 16.0) { v[k] = f32(atomicLoad(&acc[(i * 3u + k) * 2u])) / w * L.vref; m += f32(1u << k); } }
  VO[i] = vec4f(v, m); let p = L.origin + (vec3f(c) + 0.5) * L.h; let acc3 = L.gravity + liquidForce(p, v, L.time); V[i] = vec4f(v + acc3 * L.dt, m);
  let rest = PPC * SVr[i].w; C[i] = vec2f(f32(atomicLoad(&cen[i * 2u])) / FP / max(rest, 1.0), min(f32(atomicLoad(&cen[i * 2u + 1u]) + 1000000) / 65536.0, 2.0)); }
@compute @workgroup_size(4, 4, 4) fn viscosity(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); let me = Vr[i]; if (!isInner(c)) { V[i] = me; return; } let bits = u32(me.w); let k = L.visc * L.dt / (L.h * L.h); let st = array<u32, 6>(i - 1u, i + 1u, i - L.dims.x, i + L.dims.x, i - L.dims.x * L.dims.y, i + L.dims.x * L.dims.y); var o = me;
  for (var a = 0u; a < 3u; a++) { if ((bits & (1u << a)) == 0u) { continue; } var s = 0.0; var n = 0.0; for (var j = 0u; j < 6u; j++) { let q = st[j]; if (SFr[q][a] == 0.0) { s += SVr[q][a]; n += 1.0; } else if ((u32(Vr[q].w) & (1u << a)) != 0u) { s += Vr[q][a]; n += 1.0; } } o[a] = (VOr[i][a] + k * s) / (1.0 + k * n); } V[i] = o; }

// ---------------------------------------------------------------- smoothed colour field, normal and curvature (surface tension, whitewater)
@compute @workgroup_size(4, 4, 4) fn smoothC(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); if (!isInner(c)) { S1[i] = 0.0; return; } var s = 0.0; var w = 0.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let q = cidx(vec3u(vec3i(c) + vec3i(x, y, z))); if (SVr[q].w < 0.25) { continue; } let k = select(vec3f(1.0), vec3f(2.0), vec3i(x, y, z) == vec3i(0)); let kk = k.x * k.y * k.z; s += kk * min(Cr[q].x, 1.0); w += kk; } } } S1[i] = s / max(w, 1.0); }
fn s1(c: vec3u, o: vec3i, d: f32) -> f32 { let q = cidx(vec3u(vec3i(c) + o)); return select(S1r[q], d, SVr[q].w < 0.25); }
@compute @workgroup_size(4, 4, 4) fn normals(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); if (!isInner(c)) { K[i] = vec4f(0.0); return; } let d = S1r[i];
  let g = -0.5 * vec3f(s1(c, vec3i(1, 0, 0), d) - s1(c, vec3i(-1, 0, 0), d), s1(c, vec3i(0, 1, 0), d) - s1(c, vec3i(0, -1, 0), d), s1(c, vec3i(0, 0, 1), d) - s1(c, vec3i(0, 0, -1), d)); let l = length(g); K[i] = vec4f(select(vec3f(0.0), g / max(l, 1e-6), l > 0.03), l); }
fn nK(c: vec3u, o: vec3i) -> vec3f { return Kr[cidx(vec3u(vec3i(c) + o))].xyz; }
@compute @workgroup_size(4, 4, 4) fn curvature(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var k = 0.0;
  if (isInner(c) && Kr[i].w > 0.03) { k = 0.5 * (nK(c, vec3i(1, 0, 0)).x - nK(c, vec3i(-1, 0, 0)).x + nK(c, vec3i(0, 1, 0)).y - nK(c, vec3i(0, -1, 0)).y + nK(c, vec3i(0, 0, 1)).z - nK(c, vec3i(0, 0, -1)).z); } K[i] = vec4f(Kr[i].xyz, clamp(k, -1.0, 1.0)); }

// ---------------------------------------------------------------- pressure system
@compute @workgroup_size(4, 4, 4) fn classify(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var t = 0u; if (isInner(c)) { let op = max(max(max(SFr[i].x, SFr[i].y), SFr[i].z), max(max(SFr[i + 1u].x, SFr[i + L.dims.x].y), SFr[i + L.dims.x * L.dims.y].z)); if (op == 0.0) { t = 2u; } else if (start[i + 1u] > start[i] || Cr[i].x > L.hole) { t = 1u; }
    else if (SFr[i].w < 0.3) { let st = array<u32, 3>(1u, L.dims.x, L.dims.x * L.dims.y); for (var k = 0u; k < 3u; k++) { let m = i - st[k]; let p = i + st[k]; if ((SFr[i][k] > 0.0 && start[m + 1u] > start[m]) || (SFr[p][k] > 0.0 && start[p + 1u] > start[p])) { t = 1u; } } } } /* a sliver beside liquid must not act as an air pocket at p = 0 */ else if (wallSDF(L.origin + (vec3f(c) + 0.5) * L.h) < 0.0) { t = 2u; } ctype[i] = t; }
fn theta(i: u32, j: u32) -> f32 { let a = min(Cr[i].y, -0.05); let b = max(Cr[j].y, 0.05); return clamp(a / (a - b), 0.15, 1.0); }
@compute @workgroup_size(4, 4, 4) fn matrix(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); if (ctypeR[i] != 1u) { A[i] = vec4f(0.0); rhs[i] = 0.0; return; }
  let st = array<u32, 3>(1u, L.dims.x, L.dims.x * L.dims.y); var a = vec4f(0.0); var b = 0.0;
  for (var k = 0u; k < 3u; k++) { let m = i - st[k]; let p = i + st[k]; let am = SFr[i][k]; let ap = SFr[p][k];
    b -= ap * Vr[p][k] + (1.0 - ap) * SVr[p][k] - am * Vr[i][k] - (1.0 - am) * SVr[i][k];
    if (ctypeR[m] == 1u) { a[k] = am; } else if (ctypeR[m] == 0u) { let w = am / theta(i, m); a.w += w; b += w * tension(i, m); }
    if (ctypeR[p] == 0u) { let w = ap / theta(i, p); a.w += w; b += w * tension(i, p); } } A[i] = a; rhs[i] = b; }
fn tension(i: u32, j: u32) -> f32 { if (L.sigma == 0.0) { return 0.0; } return select(Kr[j].w, Kr[i].w, length(Kr[i].xyz) > 0.5) / L.h * L.sigma * L.dt / L.h; } // one value per liquid cell: fragments cannot push themselves
var<workgroup> anyL: atomic<u32>;
@compute @workgroup_size(8, 4, 4) fn tileList(@builtin(workgroup_id) g: vec3u, @builtin(global_invocation_id) c: vec3u, @builtin(local_invocation_index) l: u32) { if (ctypeR[cidx(c)] == 1u) { atomicStore(&anyL, 1u); } workgroupBarrier(); if (l == 0u && atomicLoad(&anyL) == 1u) { tiles[atomicAdd(&targs[0], 1u)] = g.x + (L.dims.x / 8u) * (g.y + (L.dims.y / 4u) * g.z); } }
// Relative density error -> displacement divergence. Voids are only closed where no air cell is near.
@compute @workgroup_size(4, 4, 4) fn densityRhs(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); if (ctypeR[i] != 1u) { rhs[i] = 0.0; return; } var s = Cr[i].x - 1.0; if (s < 0.0) { for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { if (ctypeR[cidx(vec3u(vec3i(c) + vec3i(x, y, z)))] == 0u) { s = 0.0; } } } } } rhs[i] = clamp(s, -0.3, 0.6) * L.density; }
fn gradAt(c: vec3u, i: u32, k: u32, tens: bool) -> vec2f { let j = i - array<u32, 3>(1u, L.dims.x, L.dims.x * L.dims.y)[k]; if (c[k] == 0u || SFr[i][k] == 0.0) { return vec2f(0.0); } let a = ctypeR[i]; let b = ctypeR[j]; if (a != 1u && b != 1u) { return vec2f(0.0); }
  if (a == 1u && b == 1u) { return vec2f(Pr[i] - Pr[j], 1.0); } if (a == 1u) { if (b == 2u) { return vec2f(0.0, 1.0); } var s = 0.0; if (tens) { s = tension(i, j); } return vec2f((Pr[i] - s) / theta(i, j), 1.0); } if (a == 2u) { return vec2f(0.0, 1.0); } var s = 0.0; if (tens) { s = tension(j, i); } return vec2f((s - Pr[j]) / theta(j, i), 1.0); }
@compute @workgroup_size(4, 4, 4) fn project(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var v = V[i]; var m = 0.0; for (var k = 0u; k < 3u; k++) { let g = gradAt(c, i, k, true); v[k] -= g.x; if (g.y > 0.0) { m += f32(1u << k); } } v.w = m; V[i] = v; }
@compute @workgroup_size(4, 4, 4) fn displace(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var d = vec4f(0.0); for (var k = 0u; k < 3u; k++) { d[k] = -gradAt(c, i, k, false).x; } DI[i] = clamp(d, vec4f(-0.5), vec4f(0.5)); DI[i].w = V[i].w; }
@compute @workgroup_size(4, 4, 4) fn growD(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var v = Vr[i]; let bits = u32(v.w); if (isInner(c)) { let st = array<u32, 3>(1u, L.dims.x, L.dims.x * L.dims.y); for (var k = 0u; k < 3u; k++) { let b = 1u << k; if ((bits & b) != 0u) { continue; } var s = vec2f(0.0); for (var a = 0u; a < 3u; a++) { let m = i - st[a]; let p = i + st[a]; if ((u32(Vr[m].w) & b) != 0u) { s += vec2f(Vr[m][k], 1.0); } if ((u32(Vr[p].w) & b) != 0u) { s += vec2f(Vr[p][k], 1.0); } } if (s.y > 0.0) { v[k] = s.x / s.y; } } } V[i] = v; }
// Grow velocities outward from the valid faces, one layer per call.
@compute @workgroup_size(4, 4, 4) fn extrapolate(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var v = Vr[i]; var o = VOr[i]; let bits = u32(v.w); if (bits != 7u) { var nb = bits; let n2 = L.dims.x * L.dims.y;
    for (var k = 0u; k < 3u; k++) { let b = 1u << k; if ((bits & b) != 0u) { continue; } var s = vec3f(0.0); for (var j = 0u; j < 6u; j++) { let ax = j >> 1u; let up = (j & 1u) == 1u; if ((!up && c[ax] == 0u) || (up && c[ax] + 1u >= L.dims[ax])) { continue; } let d = array<u32, 3>(1u, L.dims.x, n2)[ax]; let q = select(i - d, i + d, up); if ((u32(Vr[q].w) & b) != 0u) { s += vec3f(Vr[q][k], VOr[q][k], 1.0); } } if (s.z > 0.0) { v[k] = s.x / s.z; o[k] = s.y / s.z; nb |= b; } } v.w = f32(nb); } V[i] = v; VO[i] = o; }
// Remove the inward normal component on faces buried in solids.
@compute @workgroup_size(4, 4, 4) fn constrain(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); var v = Vr[i]; if (all(c >= vec3u(1u)) && all(c + 1u < L.dims) && any(SFr[i].xyz == vec3f(0.0))) { let n2 = L.dims.x * L.dims.y; let st = array<u32, 3>(1u, L.dims.x, n2);
    for (var k = 0u; k < 3u; k++) { if (SFr[i][k] != 0.0) { continue; } var e = vec3f(0.5); e[k] = 0.0; let p = L.origin + (vec3f(c) + e) * L.h; let n = allNormal(p, L.time, 0.5 * L.h); var u = vec3f(0.0); for (var a = 0u; a < 3u; a++) { if (a == k) { u[a] = Vr[i][a]; } else { u[a] = 0.25 * (Vr[i][a] + Vr[i + st[a]][a] + Vr[i - st[k]][a] + Vr[i + st[a] - st[k]][a]); } } let us = allVel(p, L.time); let vn = dot(u - us, n); if (vn < 0.0) { v[k] = u[k] - vn * n[k]; } } } V[i] = v; }

// ---------------------------------------------------------------- particle separation and trapped-air potential (one neighbour loop, order independent)
@compute @workgroup_size(256) fn separate(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= atomicLoad(&cnt[0])) { return; } let me = posR[i]; let gp = gridPos(me.x); let vi = velR[i].v; let b = vec3u(max(floor(gp - 0.5), vec3f(0.0))); var s = vec3i(0); var ta = 0; const R0 = 0.42;
  for (var k = 0u; k < 8u; k++) { let c = b + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); if (any(c >= L.dims)) { continue; } let ci = cidx(c); let e = min(start[ci + 1u], start[ci] + 512u);
    for (var j = start[ci]; j < e; j++) { if (j == i) { continue; } let q = posR[j]; let d = (me.x - q.x) / L.h; let l = length(d); if (l >= 0.5) { continue; }
      var n = d / max(l, 1e-6); if (l < 1e-5) { n = normalize(hash33(vec3i(i32(min(me.id, q.id)), 1, 2)) - 0.5) * select(-1.0, 1.0, me.id < q.id); }
      if (l < R0) { s += vec3i(n * (R0 - l) * 0.25 * FP); } let dv = vi - velR[j].v; let sp = length(dv); if (sp > 1e-4) { ta += i32(sp * (1.0 - dot(dv, n) / sp) * (1.0 - l * 2.0) * 4096.0); } } }
  let o = vec3f(s) / FP * L.separation; aux[i] = vec4f(o * min(1.0, 0.12 / max(length(o), 1e-6)), f32(ta) / 4096.0); }

// ---------------------------------------------------------------- grid to particles
fn mac(gp: vec3f) -> vec3f { var r = vec3f(0.0); for (var c = 0u; c < 3u; c++) { var e = vec3f(0.5); e[c] = 0.0; let q = clamp(gp, vec3f(0.6), vec3f(L.dims) - 1.6) - e; let b = floor(q); let f = q - b; let i = cidx(vec3u(b)); let Y = L.dims.x; let Z = L.dims.x * L.dims.y;
    r[c] = mix(mix(mix(Vr[i][c], Vr[i + 1u][c], f.x), mix(Vr[i + Y][c], Vr[i + Y + 1u][c], f.x), f.y), mix(mix(Vr[i + Z][c], Vr[i + Z + 1u][c], f.x), mix(Vr[i + Y + Z][c], Vr[i + Y + Z + 1u][c], f.x), f.y), f.z); } return r; }
@compute @workgroup_size(256) fn g2p(@builtin(global_invocation_id) g: vec3u) { let pi = g.x; if (pi >= pargsN()) { return; } let P = pos[pi]; let gp = gridPos(P.x); var u = vec3f(0.0); var uo = vec3f(0.0); var dx = vec3f(0.0); var M: mat3x3f;
  for (var c = 0u; c < 3u; c++) { var e = vec3f(0.5); e[c] = 0.0; let q = gp - e; let b = floor(q); let f = q - b; let bi = vec3u(b); var row = vec3f(0.0);
    for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let on = o == vec3u(1u); let w = select(1.0 - f, f, on); let dw = select(vec3f(-1.0), vec3f(1.0), on); let i = cidx(bi + o); let ww = w.x * w.y * w.z; let val = Vr[i][c]; u[c] += ww * val; uo[c] += ww * VOr[i][c]; dx[c] += ww * DIr[i][c]; row += val * vec3f(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z); } M[c] = row; }
  let t1 = L.time + L.dt; var v = u + L.flip * (vel[pi].v - uo); let sp = length(v); v *= min(1.0, L.maxSpeed / max(sp, 1e-6));
  var mid = mac(gp + 0.5 * L.dt / L.h * u); mid += (v - u); // ballistic residual keeps spray independent
  var d = mid * L.dt; d *= min(1.0, L.cfl * L.h / max(length(d), 1e-9)); var x = P.x + d + (dx + aux[pi].xyz) * L.h;
  let mg = 0.12 * L.h; for (var k = 0; k < 2; k++) { let s = allSDF(x, t1); if (s < 0.5 * L.h) { let n = allNormal(x, t1, 0.1 * L.h); let us = allVel(x, t1); var r = v - us; let vn = dot(r, n); if (s < mg) { x += n * (mg - s); if (vn < 0.0) { r -= vn * n; } } if (k == 0 && L.friction > 0.0) { let rt = r - dot(r, n) * n; r -= rt * (1.0 - pow(1.0 - L.friction, L.dt * 60.0 * (1.0 - s / (0.5 * L.h)))); } v = us + r; } else { break; } }
  aux[pi] = vec4f(x - P.x, aux[pi].w); pos[pi] = PosId(x, P.id); vel[pi] = VelC(v, pack2x16float(vec2f(M[2].z, 0.0))); aff[pi] = vec4u(pack2x16float(M[0].xy), pack2x16float(vec2f(M[0].z, M[1].x)), pack2x16float(M[1].yz), pack2x16float(M[2].xy)); }
@group(0) @binding(42) var<uniform> PN: vec4u;
fn pargsN() -> u32 { return PN.x; }
`;

/**
 * GPU free-surface liquid: APIC/FLIP particles on a staggered grid with cut-cell solids and a multigrid-PCG pressure solve.
 * See README.md for every option. Nothing here knows about rendering.
 */
export class Liquid {
  constructor(gpu, o = {}) {
    this.gpu = gpu; const h = (this.h = o.cell ?? 0.02), min = o.min || [0, 0, 0], max = o.max || [2, 1, 1];
    this.inner = min.map((m, i) => Math.max(2, Math.round((max[i] - m) / h))); this.min = min; this.max = min.map((m, i) => m + this.inner[i] * h); this.origin = min.map((m) => m - h);
    this.dims = this.inner.map((n, i) => Math.ceil((n + 2) / 8) * 8); this.cells = this.dims[0] * this.dims[1] * this.dims[2]; this.capacity = Math.min(o.capacity || 1 << 20, 8e6);
    this.params = { gravity: [0, -9.81, 0], flip: 0.35, affine: 1, friction: 0.02, viscosity: 0, surfaceTension: 0, density: 1000, volumeStrength: 0.5, separation: 0.6, iterations: 8, volumeIterations: 3, tolerance: 1e-4, extrapolation: 4, cfl: 4, dt: 1 / 120, ...(o.params || {}) };
    this.dt = o.dt || this.params.dt; this.time = 0; this.steps = 0; this.acc = 0; this.lead = 1; this.idBase = 1; this.emitters = []; this.sinks = []; this.solidValues = new Float32Array(64); this.dynamic = !!o.solid?.dynamic; this.needCurvature = false;
    const g = Math.hypot(...this.params.gravity), H = this.max[1] - this.min[1]; this.maxSpeed = o.maxSpeed || Math.max(2, 3 * Math.sqrt(2 * g * H));
    let open = 0; const op = o.open || { yMax: true }; FACES.forEach((f, i) => { if (op[f]) open |= 1 << i; }); this.open = open;
    const s = o.solid?.wgsl || ''; this.solidWGSL = (/fn\s+solidSDF\b/.test(s) ? '' : NO_SOLID + '\n') + (/fn\s+solidVel\b/.test(s) ? '' : NO_VEL + '\n') + s; this.forceWGSL = o.force || 'fn liquidForce(p: vec3f, v: vec3f, t: f32) -> vec3f { return vec3f(0.0); }';
    this.U = gpu.uniforms('Lq', LIQUID_FIELDS); this.E = gpu.uniforms('Em', { a: 'vec4f', b: 'vec4f', vel: 'vec4f', n: 'u32', idBase: 'u32', kind: 'u32', seed: 'u32', dt: 'f32', hold: 'f32', reach: 'f32' });
    const N = this.cells, P = this.capacity, slab = this.dims[0] * this.dims[1] + 1, B = (b, l) => gpu.buffer(b, { label: 'lq:' + l });
    this.pos = [B(P * 16, 'pos'), B(P * 16, 'pos')]; this.vel = [B(P * 16, 'vel'), B(P * 16, 'vel')]; this.aff = [B(P * 16, 'aff'), B(P * 16, 'aff')]; this.aux = B(P * 16, 'aux'); this.key = B(P * 8, 'key'); this.cur = 0;
    this.count = B(16, 'count'); this.args = B(32, 'args'); this.cellStart = B(PrefixSum.padded(N + 1) * 4, 'start'); this.scan = new PrefixSum(gpu, N + 1);
    this.accB = B(N * 24, 'acc'); this.cen = B(N * 8, 'cen'); const M = N + slab;
    this.Vb = [B(M * 16, 'V'), B(M * 16, 'V')]; this.VOb = [B(M * 16, 'VO'), B(M * 16, 'VO')]; this.disp = B(M * 16, 'disp'); this.node = B(N * 4, 'node'); this.SF = B(M * 16, 'solidF'); this.SV = B(M * 16, 'solidV'); this.C = B(N * 8, 'C'); this.ctype = B(M * 4, 'type');
    this.S1 = [B(N * 4, 's1'), B(N * 4, 's1')]; this.K = [B(N * 16, 'K'), B(N * 16, 'K')]; this.nU = gpu.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.mg = new PoissonMG(gpu, this.dims);
    const code = simCode(this.U, this.solidWGSL, this.forceWGSL).replace('${}', ''); this.baseCode = code; this.k = {}; const noFill = '\nfn fillSDF(p: vec3f) -> f32 { return 1.0; } fn fillVel(p: vec3f) -> vec3f { return vec3f(0.0); }\n';
    for (const e of ['emit', 'nozzle', 'setArgs', 'alive', 'bin', 'reorder', 'solidNodes', 'solidFaces', 'solidRest', 'p2g', 'gridInit', 'viscosity', 'smoothC', 'normals', 'curvature', 'classify', 'matrix', 'tileList', 'densityRhs', 'project', 'displace', 'growD', 'extrapolate', 'constrain', 'separate', 'g2p']) this.k[e] = gpu.kernel({ code: code + noFill, entry: e, label: 'lq:' + e });
    this.fills = new Map(); this.cenInit = gpu.kernel({ label: 'lq:cenInit', code: `@group(0) @binding(0) var<storage, read_write> c: array<vec2i>; @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x + ${this.dims[0]}u * (g.y + ${this.dims[1]}u * g.z); c[i] = vec2i(0, 1000000); }` });
    this.setUniforms(); this.solidsReady = false;
  }
  /** Buffers of the current particle set: pos {xyz, id}, vel {xyz, packed}, disp {last displacement, trapped-air potential}. */
  get particles() { return { pos: this.pos[this.cur], vel: this.vel[this.cur], disp: this.aux, count: this.count, args: this.args }; }
  /** Up to 16 vec4 values readable in the solid snippet through solidParam(i). */
  setSolidParams(a) { this.solidValues.set(Array.isArray(a[0]) ? a.flat() : a); this.setUniforms(); if (!this.dynamic) this.solidsReady = false; }
  setUniforms() {
    const p = this.params, sk = new Float32Array(64); this.sinks.slice(0, 8).forEach((s, i) => { if (s.box) { sk.set([...s.box[0], 0, ...s.box[1], 0], i * 8); } else sk.set([...s.sphere, 0, 0, 0, 1], i * 8); });
    this.U.set({ dims: this.dims, capacity: this.capacity, origin: this.origin, h: this.h, lo: this.min, hi: this.max, dt: this.dt, time: this.time, gravity: p.gravity, flip: p.flip, open: this.open, step: this.steps, vref: this.maxSpeed / 8, friction: p.friction, sigma: p.surfaceTension / p.density, visc: p.viscosity / p.density, density: p.volumeStrength, separation: p.separation, maxSpeed: this.maxSpeed, cfl: p.cfl, nSinks: Math.min(8, this.sinks.length), hole: 0.6, inner: this.inner, affine: p.affine, solidP: this.solidValues, sinks: sk });
  }
  /** Fill a region at rest density: { box: [min, max] } | { sphere: [x,y,z,r] } | { wgsl: 'fn fillSDF(p: vec3f) -> f32 {...}' }, plus velocity: [x,y,z] or a WGSL fillVel(). */
  fill({ box, sphere, wgsl, velocity = [0, 0, 0] }) {
    const f = (x) => Number(x).toFixed(7), v3 = (a) => `vec3f(${a.map(f).join(', ')})`; let src = wgsl || '';
    if (box) src = `fn fillSDF(p: vec3f) -> f32 { return sdBox(p - ${v3(box[0].map((a, i) => (a + box[1][i]) / 2))}, ${v3(box[0].map((a, i) => (box[1][i] - a) / 2))}); }`; if (sphere) src = `fn fillSDF(p: vec3f) -> f32 { return length(p - ${v3(sphere.slice(0, 3))}) - ${f(sphere[3])}; }`;
    if (!/fn\s+fillVel\b/.test(src)) src += `\nfn fillVel(p: vec3f) -> vec3f { return ${v3(velocity)}; }`;
    let k = this.fills.get(src); if (!k) this.fills.set(src, (k = this.gpu.kernel({ code: this.baseCode + '\n' + src, entry: 'fill', label: 'lq:fill' })));
    this.setUniforms(); this.E.set({ idBase: this.idBase, seed: this.idBase & 0xffff }); this.idBase += this.cells * 8; const b = this.binds(); k.over(b, this.dims); this.k.setArgs.run(b); this.gpu.enc.copyBufferToBuffer(this.count, 0, this.nU, 0, 16); return this;
  }
  /** Continuous source: { shape: 'disc'|'rect'|'sphere', position, velocity, radius, height?, rate? (m^3/s), jitter?, hold? (nozzle length in cells), on? }. Returned object may be edited live. */
  addEmitter(e) { const o = { shape: 'disc', position: [0, 0, 0], velocity: [0, -1, 0], radius: 0.05, jitter: 0, hold: 3, on: true, carry: 0, ...e }; this.emitters.push(o); return o; }
  /** Remove liquid inside { box: [min, max] } or { sphere: [x,y,z,r] } (at most 8). */
  addSink(s) { this.sinks.push(s); return s; }
  binds() {
    const c = this.cur, d = 1 - c; return { L: this.U, E: this.E, cnt: this.count, count: this.cellStart, start: this.cellStart, key: this.key, keyR: this.key, pargs: this.args, pos: this.pos[c], vel: this.vel[c], aff: this.aff[c], posR: this.pos[c], velR: this.vel[c], affR: this.aff[c], aux: this.aux, acc: this.accB, cen: this.cen,
      V: this.Vb[0], VO: this.VOb[0], Vr: this.Vb[0], VOr: this.VOb[0], node: this.node, nodeR: this.node, SF: this.SF, SFr: this.SF, SV: this.SV, SVr: this.SV, C: this.C, Cr: this.C, ctype: this.ctype, ctypeR: this.ctype, A: this.mg.coef, rhs: this.mg.b, tiles: this.mg.tiles, targs: this.mg.args, Pr: this.mg.x, DI: this.disp, DIr: this.disp, S1: this.S1[0], S1r: this.S1[0], K: this.K[0], Kr: this.K[0], PN: { buffer: this.nU } };
  }
  emit() {
    for (const e of this.emitters) {
      if (!e.on) continue; const sp = Math.hypot(...e.velocity), area = e.shape === 'rect' ? 4 * e.radius * (e.height ?? e.radius) : Math.PI * e.radius ** 2, vol = e.rate ?? area * sp; e.carry += vol * this.dt * 8 / this.h ** 3; const n = Math.floor(e.carry); e.carry -= n; if (!n) continue;
      const ax = sp > 1e-6 ? e.velocity.map((v) => v / sp) : [0, -1, 0]; this.E.set({ a: [...e.position, e.radius], b: [...ax, e.height ?? e.radius], vel: [...e.velocity, e.jitter], n, idBase: this.idBase, kind: { disc: 0, rect: 1, sphere: 2 }[e.shape], seed: 17, dt: this.dt }); this.idBase += n;
      this.k.emit.run(this.binds(), Math.ceil(n / 64));
    }
  }
  /** One simulation step of `this.dt` seconds. Records commands only; submit with gpu.flush()/sync(). */
  step() {
    const { gpu, k, dims, params: p, mg } = this; this.setUniforms(); this.emit(); let B = this.binds(), b;
    gpu.clear(this.cellStart); b = new Batch(gpu, 'lq:sort'); b.run(k.setArgs, B); b.end(); b = new Batch(gpu, 'lq:bin'); b.indirect(k.bin, B, this.args); this.scan.run(b, this.cellStart);
    b.indirect(k.reorder, { ...B, pos: this.pos[1 - this.cur], vel: this.vel[1 - this.cur], aff: this.aff[1 - this.cur] }, this.args); this.cur = 1 - this.cur; B = this.binds(); b.run(k.alive, B);
    if (this.dynamic || !this.solidsReady) { b.over(k.solidNodes, B, dims).over(k.solidFaces, B, dims).over(k.solidRest, B, dims); this.solidsReady = true; } b.end();
    gpu.enc.copyBufferToBuffer(this.count, 0, this.nU, 0, 16); gpu.clear(this.accB); gpu.clear(mg.args, 0, 16);
    b = new Batch(gpu, 'lq:p2g'); b.over(this.cenInit, { c: this.cen }, dims); b.indirect(k.p2g, B, this.args).over(k.gridInit, B, dims);
    if (this.needCurvature || p.surfaceTension > 0) { b.over(k.smoothC, B, dims); b.over(k.normals, B, dims).over(k.curvature, { ...B, K: this.K[1] }, dims); }
    b.end(); if (this.needCurvature || p.surfaceTension > 0) gpu.copy(this.K[1], this.K[0]);
    if (p.viscosity > 0) {
      // V holds the forced velocity; Jacobi needs it as the constant right-hand side (kept in VO[1])
      gpu.copy(this.Vb[0], this.VOb[1]); const n = Math.min(60, Math.max(6, Math.ceil(6 * Math.sqrt(p.viscosity / p.density * this.dt) / this.h) * 4)) & ~1; b = new Batch(gpu, 'lq:visc'); for (let i = 0; i < n; i++) b.over(k.viscosity, { ...B, Vr: this.Vb[i & 1], V: this.Vb[1 - (i & 1)], VOr: this.VOb[1] }, dims); b.end();
    }
    b = new Batch(gpu, 'lq:matrix'); b.over(k.classify, B, dims).over(k.matrix, B, dims).over(k.tileList, B, dims); mg.build(b); b.end();
    gpu.enc.copyBufferToBuffer(ONES(gpu), 0, mg.args, 4, 8);
    mg.solve(p.iterations, p.tolerance); b = new Batch(gpu, 'lq:project'); b.over(k.project, B, dims); if (p.volumeStrength > 0) b.over(k.densityRhs, B, dims); b.end(); gpu.copy(mg.s, this.lastSolve ||= gpu.buffer(64));
    if (p.volumeStrength > 0) { mg.solve(p.volumeIterations, 1e-2); b = new Batch(gpu); b.over(k.displace, B, dims).over(k.growD, { ...B, Vr: this.disp, V: this.Vb[1] }, dims); b.end(); gpu.copy(this.Vb[1], this.disp); } else gpu.clear(this.disp);
    b = new Batch(gpu, 'lq:extrap'); const ne = Math.max(2, p.extrapolation) & ~1 | 1; for (let i = 0; i < ne; i++) b.over(k.extrapolate, { ...B, Vr: this.Vb[i & 1], VOr: this.VOb[i & 1], V: this.Vb[1 - (i & 1)], VO: this.VOb[1 - (i & 1)] }, dims);
    b.over(k.constrain, { ...B, Vr: this.Vb[1], V: this.Vb[0] }, dims); b.indirect(k.separate, B, this.args); b.indirect(k.g2p, { ...B, VOr: this.VOb[1] }, this.args); b.end();
    for (const e of this.emitters) { const sp = Math.hypot(...e.velocity); if (!e.on || !(e.hold > 0) || sp < 1e-6 || e.shape === 'sphere') continue; this.E.set({ a: [...e.position, e.radius], b: [...e.velocity.map((v) => v / sp), 0], vel: [...e.velocity, 0], hold: e.hold * this.h, reach: Math.hypot(e.radius, e.shape === 'rect' ? e.height ?? e.radius : 0) + this.h }); this.k.nozzle.indirect(B, this.args); }
    this.time += this.dt; this.steps++;
  }
  /** Advance by a variable dt using fixed steps. onStep(liquid) runs after each step (whitewater, forces). Returns the number of steps. */
  advance(dt, onStep) { this.acc += dt; let n = 0; while (this.acc >= this.dt * (1 - 1e-6) && n < 16) { this.step(); onStep?.(this); this.acc -= this.dt; n++; if (n % 2 === 0) this.gpu.flush(); } this.acc = Math.max(0, this.acc); this.lead = Math.min(1, this.acc / this.dt); return n; }
  /** Read back { particles, volume (m^3), residual, iterations }. Slow: diagnostics only. */
  async stats() { const c = await this.gpu.read(this.count, Uint32Array), s = await this.gpu.read(this.lastSolve || this.mg.s, Float32Array); return { particles: c[0], volume: c[0] / 8 * this.h ** 3, residual: Math.sqrt(s[4] / Math.max(s[5], 1e-30)), iterations: s[7], time: this.time }; }
  destroy() { for (const v of [this.pos, this.vel, this.aff, this.Vb, this.VOb, this.S1, this.K].flat()) v.destroy(); for (const n of ['aux', 'key', 'count', 'args', 'cellStart', 'accB', 'cen', 'disp', 'node', 'SF', 'SV', 'C', 'ctype', 'nU', 'U', 'E', 'scan', 'mg', 'lastSolve']) this[n]?.destroy(); }
}
const ones = new WeakMap(); const ONES = (gpu) => { let b = ones.get(gpu); if (!b) ones.set(gpu, (b = gpu.buffer(new Uint32Array([1, 1, 1, 1])))); return b; };
