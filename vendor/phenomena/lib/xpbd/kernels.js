/** lib/xpbd/kernels.js: all WGSL of the solver. Positions are split as X (constant during one advance) + D (small displacement), so f32 stays accurate at tiny sub-steps. */
export const SIM_FIELDS = { gravity: 'vec3f', h: 'f32', wind: 'vec3f', airDensity: 'f32', time: 'f32', maxSpeed: 'f32', particles: 'u32', hashSize: 'u32', cell: 'f32', rehash: 'f32', contactRelax: 'f32', stepIndex: 'u32', lead: 'f32', bodies: 'vec4f[48]', mats: 'vec4f[96]' };
export const K = 24; // contact candidates per particle
const structs = /* wgsl */`
struct Dist { a: u32, b: u32, rest: f32, rest0: f32, alpha: f32, mat: u32 }
struct Bend { a: u32, b: u32, c: u32, d: u32, rest: f32, rest0: f32, alpha: f32, yld: f32, mat: u32 }
struct Vol { a: u32, b: u32, c: u32, d: u32, rest: f32, alpha: f32, mat: u32 }
struct Batch { first: u32, count: u32, f0: f32, f1: f32 }
const NONE = 0xffffffffu;
`;
const head = (U) => structs + U.wgsl + /* wgsl */`
@group(0) @binding(0) var<uniform> S: Sim;
@group(0) @binding(1) var<uniform> B: Batch;
@group(0) @binding(2) var<storage, read_write> X: array<vec4f>; // base position
@group(0) @binding(3) var<storage, read_write> D: array<vec4f>; // displacement, w = inverse mass (0 pinned, -1 unused)
@group(0) @binding(4) var<storage, read_write> P: array<vec4f>; // displacement at sub-step start
@group(0) @binding(5) var<storage, read_write> V: array<vec4f>; // velocity
@group(0) @binding(6) var<storage, read_write> N: array<vec4f>; // area vector (m^2)
@group(0) @binding(7) var<storage, read> info: array<u32>;      // body << 24 | original vertex
@group(0) @binding(8) var<storage, read_write> C: array<vec4f>; // contact correction
fn subTime() -> f32 { return S.time + bitcast<f32>(B.count); } // per sub-step slices store the end time of the sub-step in "count"
fn diff(a: u32, b: u32) -> vec3f { return (X[a].xyz - X[b].xyz) + (D[a].xyz - D[b].xyz); }
// mats: [2m] = damping time, creep, maxPlastic, yield strain | [2m+1] = flags (1 = unilateral), alpha scale, compress, hardening
`;

export const predictWGSL = (U, hooks) => head(U) + /* wgsl */`
#include <noise>
var<private> particleId: u32; var<private> bodyId: u32; // readable from every hook
${hooks.wgsl || ''}
fn windField(p: vec3f, time: f32) -> vec3f { ${hooks.wind || 'return S.wind;'} }
fn forceField(p: vec3f, v: vec3f, time: f32) -> vec3f { ${hooks.force || 'return vec3f(0.0);'} }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x + id.y * 16776960u; if (i >= S.particles) { return; } let d = D[i]; P[i] = d; if (d.w <= 0.0) { return; }
  let b = info[i] >> 24u; let b0 = S.bodies[b * 3u]; let b2 = S.bodies[b * 3u + 2u]; let h = S.h; let t = subTime(); particleId = i; bodyId = b; let x = X[i].xyz + d.xyz; var v = V[i].xyz; if (!(dot(v, v) < 1e10)) { v = vec3f(0.0); }
  v += (S.gravity + forceField(x, v, t)) * h;
  if (b0.w > 0.0) { let rel = v - windField(x, t); let n = N[i].xyz; let A = length(n); let q = 0.5 * S.airDensity * b0.w * d.w * h;
    if (A > 1e-14) { let nh = n / A; let vn = dot(rel, nh); let k = q * A * abs(vn); let vt = rel - nh * vn; let kt = q * A * b2.z * length(vt); v -= nh * (vn * k / (1.0 + k)) + vt * (kt / (1.0 + kt)); }
    else if (b2.x > 0.0) { let k = q * b2.x * length(rel); v -= rel * (k / (1.0 + k)); } }
  v *= exp(-(b0.z + b2.y / (1.0 + dot(v, v) * 2500.0)) * h);
  let sp = length(v); if (sp > S.maxSpeed) { v *= S.maxSpeed / sp; }
  D[i] = vec4f(d.xyz + v * h, d.w);
}`;

export const pinsWGSL = (U) => head(U) + /* wgsl */`
struct Pin { i: u32, w: f32 }
@group(0) @binding(9) var<storage, read> pins: array<Pin>; @group(0) @binding(10) var<storage, read> pinA: array<vec4f>; @group(0) @binding(11) var<storage, read> pinB: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x >= arrayLength(&pins)) { return; } let p = pins[id.x]; let a = pinA[id.x]; let b = pinB[id.x];
  if (b.w < 0.5) { if (D[p.i].w == 0.0) { D[p.i].w = p.w; } return; }
  D[p.i] = vec4f((a.xyz - X[p.i].xyz) + (b.xyz - a.xyz) * B.f1, 0.0); }`;
/** End of advance: pinA becomes the pin position at the last sub-step (which may lie before the target time), or follows a released particle so that re-grabbing starts where it is. */
export const pinEndWGSL = (U) => head(U) + /* wgsl */`
struct Pin { i: u32, w: f32 }
@group(0) @binding(9) var<storage, read> pins: array<Pin>; @group(0) @binding(10) var<storage, read_write> pinA: array<vec4f>; @group(0) @binding(11) var<storage, read> pinB: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { let k = id.x; if (k >= arrayLength(&pins)) { return; } let i = pins[k].i;
  if (pinB[k].w < 0.5) { pinA[k] = vec4f(X[i].xyz + D[i].xyz, 0.0); } else { pinA[k] = vec4f(mix(pinA[k].xyz, pinB[k].xyz, B.f1), 1.0); } }`;

export const distWGSL = (U) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read_write> cons: array<Dist>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.count) { return; } let k = B.first + id.x; let c = cons[k]; if (c.a == NONE) { return; }
  let da = D[c.a]; let db = D[c.b]; let w = max(da.w, 0.0) + max(db.w, 0.0); if (w <= 0.0) { return; }
  let r = (X[c.a].xyz - X[c.b].xyz) + (da.xyz - db.xyz); let l = length(r); if (l < 1e-12) { return; } var e = l - c.rest;
  let m0 = S.mats[c.mat * 2u]; let m1 = S.mats[c.mat * 2u + 1u]; if (m1.x > 0.5 && e <= 0.0) { return; }
  let yl = m0.w * c.rest0; if (yl > 0.0 && abs(e) > yl) { let g = sign(e) * (abs(e) - yl) * m0.y; let nr = clamp(c.rest + g, c.rest0 * (1.0 - m0.z), c.rest0 * (1.0 + m0.z)); cons[k].rest = nr; e = l - nr; }
  let n = r / l; var al = c.alpha * m1.y; if (e < 0.0) { al *= m1.z; } al /= S.h * S.h; let g = m0.x / S.h;
  let rel = select(0.0, dot(n, (da.xyz - P[c.a].xyz) - (db.xyz - P[c.b].xyz)), g > 0.0);
  let s = -(e + g * rel) / ((1.0 + g) * w + al); D[c.a] = vec4f(da.xyz + n * (s * max(da.w, 0.0)), da.w); D[c.b] = vec4f(db.xyz - n * (s * max(db.w, 0.0)), db.w);
}`;

export const bendWGSL = (U) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read_write> cons: array<Bend>;
fn plastic(k: u32, c: Bend, e: f32, m0: vec4f, hard: f32) -> f32 { if (c.yld <= 0.0 || abs(e) <= c.yld) { return e; }
  let g = sign(e) * (abs(e) - c.yld) * m0.y; let nr = clamp(c.rest + g, c.rest0 - m0.z, c.rest0 + m0.z); cons[k].rest = nr; cons[k].yld = c.yld + hard * abs(nr - c.rest); return e - (nr - c.rest); }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.count) { return; } let k = B.first + id.x; let c = cons[k]; if (c.a == NONE) { return; } let m0 = S.mats[c.mat * 2u]; let m1 = S.mats[c.mat * 2u + 1u]; let al = c.alpha * m1.y / (S.h * S.h); let g = m0.x / S.h;
  let da = D[c.a]; let db = D[c.b]; let dc = D[c.c]; let wa = max(da.w, 0.0); let wb = max(db.w, 0.0); let wc = max(dc.w, 0.0);
  if (c.d == NONE) { // linear three point bending: C = |(a + c) / 2 - b| - rest
    let v = 0.5 * (diff(c.a, c.b) + diff(c.c, c.b)); let l = length(v); if (l < 1e-12) { return; } let n = v / l; let e = plastic(k, c, l - c.rest, m0, m1.w); let sw = 0.25 * (wa + wc) + wb; if (sw <= 0.0) { return; }
    let rel = select(0.0, dot(n, 0.5 * ((da.xyz - P[c.a].xyz) + (dc.xyz - P[c.c].xyz)) - (db.xyz - P[c.b].xyz)), g > 0.0);
    let s = -(e + g * rel) / ((1.0 + g) * sw + al); D[c.a] = vec4f(da.xyz + n * (0.5 * s * wa), da.w); D[c.c] = vec4f(dc.xyz + n * (0.5 * s * wc), dc.w); D[c.b] = vec4f(db.xyz - n * (s * wb), db.w); return;
  }
  let dd = D[c.d]; let wd = max(dd.w, 0.0); // dihedral about edge a-b, opposite vertices c, d
  let e = diff(c.b, c.a); let le = length(e); let ca = diff(c.c, c.a); let cb = diff(c.c, c.b); let ea = diff(c.d, c.a); let eb = diff(c.d, c.b);
  let n1 = cross(ca, cb); let n2 = cross(eb, ea); let q1 = dot(n1, n1); let q2 = dot(n2, n2); let mn = 1e-4 * le * le * le * le; if (le < 1e-9 || q1 < mn || q2 < mn) { return; }
  let en = e / le; let lnn = inverseSqrt(q1 * q2); var th = atan2(dot(cross(n1, n2), en) * lnn, dot(n1, n2) * lnn) - c.rest; if (th > 3.14159265) { th -= 6.2831853; } if (th < -3.14159265) { th += 6.2831853; }
  let er = clamp(plastic(k, c, th, m0, m1.w), -0.7, 0.7);
  let u1 = n1 / q1; let u2 = n2 / q2; let gc = -le * u1; let gd = -le * u2; let ga = -(dot(cb, en) * u1 + dot(eb, en) * u2); let gb = dot(ca, en) * u1 + dot(ea, en) * u2;
  let sw = wa * dot(ga, ga) + wb * dot(gb, gb) + wc * dot(gc, gc) + wd * dot(gd, gd); if (sw <= 0.0) { return; }
  let rel = select(0.0, dot(ga, da.xyz - P[c.a].xyz) + dot(gb, db.xyz - P[c.b].xyz) + dot(gc, dc.xyz - P[c.c].xyz) + dot(gd, dd.xyz - P[c.d].xyz), g > 0.0);
  let s = -(er + g * rel) / ((1.0 + g) * sw + al);
  D[c.a] = vec4f(da.xyz + ga * (s * wa), da.w); D[c.b] = vec4f(db.xyz + gb * (s * wb), db.w); D[c.c] = vec4f(dc.xyz + gc * (s * wc), dc.w); D[c.d] = vec4f(dd.xyz + gd * (s * wd), dd.w);
}`;

export const volWGSL = (U) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read_write> cons: array<Vol>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= B.count) { return; } let c = cons[B.first + id.x]; let p1 = diff(c.b, c.a); let p2 = diff(c.c, c.a); let p3 = diff(c.d, c.a);
  let gb = cross(p2, p3) / 6.0; let gc = cross(p3, p1) / 6.0; let gd = cross(p1, p2) / 6.0; let ga = -(gb + gc + gd); let da = D[c.a]; let db = D[c.b]; let dc = D[c.c]; let dd = D[c.d]; let w = max(vec4f(da.w, db.w, dc.w, dd.w), vec4f(0.0));
  let sw = w.x * dot(ga, ga) + w.y * dot(gb, gb) + w.z * dot(gc, gc) + w.w * dot(gd, gd); if (sw <= 1e-30) { return; }
  let s = -(dot(p1, gb) - c.rest) / (sw + c.alpha * S.mats[c.mat * 2u + 1u].y / (S.h * S.h));
  D[c.a] = vec4f(da.xyz + ga * (s * w.x), da.w); D[c.b] = vec4f(db.xyz + gb * (s * w.y), db.w); D[c.c] = vec4f(dc.xyz + gc * (s * w.z), dc.w); D[c.d] = vec4f(dd.xyz + gd * (s * w.w), dd.w);
}`;

/* ---- self collision: hashed grid of linked lists, then a sorted (deterministic) candidate list per particle ---- */
export const hashWGSL = (U) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read_write> heads: array<atomic<u32>>; @group(0) @binding(10) var<storage, read_write> next: array<u32>; @group(0) @binding(11) var<storage, read_write> near: array<u32>; @group(0) @binding(12) var<storage, read> R: array<vec4f>;
const KN = ${K}u;
fn cellOf(p: vec3f) -> vec3i { return vec3i(floor(p / S.cell)); }
fn hsh(c: vec3i) -> u32 { let u = vec3u(c); return ((u.x * 73856093u) ^ (u.y * 19349663u) ^ (u.z * 83492791u)) & (S.hashSize - 1u); }
@compute @workgroup_size(256) fn clear(@builtin(global_invocation_id) id: vec3u) { if (id.x < S.hashSize) { atomicStore(&heads[id.x], NONE); } }
@compute @workgroup_size(256) fn insert(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= S.particles || D[i].w < 0.0 || S.bodies[(info[i] >> 24u) * 3u + 1u].x <= 0.0) { return; } next[i] = atomicExchange(&heads[hsh(cellOf(X[i].xyz + D[i].xyz))], i); }
@compute @workgroup_size(128) fn gather(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= S.particles) { return; } near[i * KN] = NONE; let bi = info[i] >> 24u; let ti = S.bodies[bi * 3u + 1u].x; if (D[i].w < 0.0 || ti <= 0.0) { return; }
  let p = X[i].xyz + D[i].xyz; let base = cellOf(p); var id2: array<u32, KN>; var ds: array<f32, KN>; var n = 0u; var seen: array<u32, 27>; var ns = 0u;
  for (var c = 0; c < 27; c++) { let h = hsh(base + vec3i(c % 3, (c / 3) % 3, c / 9) - 1); var dup = false; for (var q = 0u; q < ns; q++) { if (seen[q] == h) { dup = true; } } if (dup) { continue; } seen[ns] = h; ns++;
    var j = atomicLoad(&heads[h]); var guard = 0; while (j != NONE && guard < 512) { guard++; let nj = next[j];
      if (j != i) { let r = diff(i, j); let bj = info[j] >> 24u; let t = 0.5 * (ti + S.bodies[bj * 3u + 1u].x); let rv = V[i].xyz - V[j].xyz; let l = length(r); let reach = min(t + min(length(rv) * S.rehash, t) + 0.1 * t, S.cell);
        if (l < reach && !(D[i].w == 0.0 && D[j].w == 0.0)) { let rr = R[i].xyz - R[j].xyz; if (bi != bj || dot(rr, rr) > 2.56 * t * t) {
          var k = n; if (n == KN) { k = KN - 1u; if (l > ds[k] || (l == ds[k] && j > id2[k])) { j = nj; continue; } } else { n++; }
          while (k > 0u && (ds[k - 1u] > l || (ds[k - 1u] == l && id2[k - 1u] > j))) { ds[k] = ds[k - 1u]; id2[k] = id2[k - 1u]; k--; } ds[k] = l; id2[k] = j; } } }
      j = nj; } }
  for (var k = 0u; k < n; k++) { near[i * KN + k] = id2[k]; } if (n < KN) { near[i * KN + n] = NONE; }
}
@compute @workgroup_size(256) fn solve(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= S.particles) { return; } let di = D[i]; var c = vec3f(0.0); var n = 0.0; if (di.w > 0.0) { let bi = S.bodies[(info[i] >> 24u) * 3u + 1u];
    for (var k = 0u; k < KN; k++) { let j = near[i * KN + k]; if (j == NONE) { break; } let r = diff(i, j); let l = length(r); let bj = S.bodies[(info[j] >> 24u) * 3u + 1u]; let t = 0.5 * (bi.x + bj.x);
      if (l < t && l > 1e-9) { n += 1.0; let nr = r / l; let w = di.w / (di.w + max(D[j].w, 0.0)); let pen = (t - l) * w * S.contactRelax; c += nr * pen;
        let rel = (di.xyz - P[i].xyz) - (D[j].xyz - P[j].xyz); let tg = rel - nr * dot(rel, nr); let lt = length(tg); let mu = 0.5 * (bi.y + bj.y); c -= tg * (min(1.0, mu * (t - l) / max(lt, 1e-20)) * w * S.contactRelax); } } }
  C[i] = vec4f(c / max(1.0, 0.25 * n), 0.0); // Jacobi: damp when many contacts add up, otherwise dense stacks oscillate
}`;

export const finishWGSL = (U, col, self) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read> col: array<vec4f>;
${col.source()}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= S.particles) { return; } let d0 = D[i]; if (d0.w < 0.0) { return; } let p = P[i].xyz; var d = d0.xyz;
  if (d0.w > 0.0) { ${self ? 'd += C[i].xyz;' : ''} let b = S.bodies[(info[i] >> 24u) * 3u]; if (b.x >= 0.0) { d = collide(X[i].xyz, d, p, b.x, b.y, B.f0, B.f1, subTime()); } if (!(dot(d, d) < 1e10)) { d = p; } D[i] = vec4f(d, d0.w); }
  V[i] = vec4f((d - p) / S.h, 0.0);
}`;

const normalFn = /* wgsl */`
@group(0) @binding(9) var<storage, read> idx: array<u32>; @group(0) @binding(10) var<storage, read> adjOff: array<u32>; @group(0) @binding(11) var<storage, read> adj: array<u32>;
fn areaVec(i: u32) -> vec3f { let o = info[i] & 0xffffffu; var n = vec3f(0.0); if (D[i].w < 0.0) { return n; } for (var k = adjOff[o]; k < adjOff[o + 1u]; k++) { let cr = adj[k]; if (idx[cr] != i) { continue; } let t = cr / 3u * 3u; let a = idx[t]; n += cross(diff(idx[t + 1u], a), diff(idx[t + 2u], a)); } return n / 6.0; }
`;
export const areaWGSL = (U) => head(U) + normalFn + /* wgsl */`
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x < S.particles) { N[id.x] = vec4f(areaVec(id.x), 0.0); } }`;
/** End of advance: move D into X keeping the rounding residual, then write render buffers. */
export const outputWGSL = (U) => head(U) + normalFn + /* wgsl */`
@group(0) @binding(12) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(13) var<storage, read_write> nrm: array<vec4f>;
@compute @workgroup_size(256) fn rebase(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= S.particles) { return; } let x = X[i].xyz; let d = D[i]; let nx = x + d.xyz; X[i] = vec4f(nx, 1.0); D[i] = vec4f(d.xyz - (nx - x), d.w); }
@compute @workgroup_size(256) fn place(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i < S.particles) { pos[i] = vec4f(X[i].xyz + (D[i].xyz + V[i].xyz * S.lead), select(1.0, 0.0, D[i].w < 0.0)); } }
// Render-only Laplacian smoothing (the simulation state is untouched). Open edges stay where they are.
fn ring(i: u32, o: u32, s: ptr<function, vec3f>, src: u32) -> f32 { var open = 0u; var c = 0.0; for (var k = adjOff[o]; k < adjOff[o + 1u]; k++) { let cr = adj[k]; if (idx[cr] != i) { continue; } let t = cr / 3u * 3u; for (var e = 1u; e < 3u; e++) { let j = idx[t + (cr - t + e) % 3u]; open ^= j; *s += select(nrm[j].xyz, pos[j].xyz, src == 0u); c += 1.0; } } return select(c, 0.0, open != 0u); }
fn amount(i: u32) -> f32 { return S.bodies[(info[i] >> 24u) * 3u + 1u].z; }
@compute @workgroup_size(256) fn smoothA(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= S.particles) { return; } let p = pos[i]; var s = vec3f(0.0); let a = amount(i); var c = 0.0; if (a > 0.0) { c = ring(i, info[i] & 0xffffffu, &s, 0u); } nrm[i] = vec4f(select(p.xyz, mix(p.xyz, s / max(c, 1.0), a), c > 0.0), p.w); }
@compute @workgroup_size(256) fn smoothB(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= S.particles) { return; } let p = nrm[i]; var s = vec3f(0.0); let a = amount(i); var c = 0.0; if (a > 0.0) { c = ring(i, info[i] & 0xffffffu, &s, 1u); } pos[i] = vec4f(select(p.xyz, mix(p.xyz, s / max(c, 1.0), a), c > 0.0), p.w); }
@compute @workgroup_size(256) fn normals(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= S.particles) { return; } var n = vec3f(0.0); if (pos[i].w > 0.0) { let o = info[i] & 0xffffffu; for (var k = adjOff[o]; k < adjOff[o + 1u]; k++) { let cr = adj[k]; if (idx[cr] != i) { continue; } let t = cr / 3u * 3u; let a = pos[idx[t]].xyz; n += cross(pos[idx[t + 1u]].xyz - a, pos[idx[t + 2u]].xyz - a); } } let l = length(n); nrm[i] = vec4f(select(vec3f(0.0, 1.0, 0.0), n / l, l > 1e-20), l / 6.0); }`;

/* ---- tearing: vertices split along the plane normal to their most stretched edge, constraints are re-derived from triangle corners ---- */
export const tearWGSL = (U, slots) => head(U) + /* wgsl */`
#include <hash>
struct Tear { first: u32, count: u32, spare: u32, strain: f32, variation: f32, tip: f32, pad1: f32, pad2: f32 }
@group(0) @binding(9) var<uniform> T: Tear; @group(0) @binding(10) var<storage, read_write> idx: array<u32>; @group(0) @binding(11) var<storage, read> adjOff: array<u32>; @group(0) @binding(12) var<storage, read> adj: array<u32>; @group(0) @binding(13) var<storage, read> R: array<vec4f>; @group(0) @binding(14) var<storage, read_write> tornCount: atomic<u32>;
const SLOTS = ${slots}u;
fn pid(o: u32, k: u32) -> u32 { if (k == 0u) { return o; } return T.spare + (o - T.first) * SLOTS + k - 1u; }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= T.count) { return; } let o = T.first + id.x; let me = pcg(o + B.first * 7919u);
  for (var a = adjOff[o]; a < adjOff[o + 1u]; a++) { let t = adj[a] / 3u * 3u; for (var e = 0u; e < 3u; e++) { let j = info[idx[t + e]] & 0xffffffu; if (j != o) { let h = pcg(j + B.first * 7919u); if (h > me || (h == me && j > o)) { return; } } } } // independent set: no two neighbours split at once
  let limit = T.strain * (1.0 + T.variation * (2.0 * hash11(o * 31u + 5u) - 1.0)); var best = 1.0; var bp = NONE; var bn = vec3f(0.0); var q = NONE;
  for (var k = 0u; k <= SLOTS; k++) { let p = pid(o, k); if (D[p].w < 0.0) { if (q == NONE) { q = p; } continue; } if (D[p].w == 0.0) { continue; } var xp = 0u; var xo = 0u; var top = 0.0; var tn = vec3f(0.0);
    for (var a = adjOff[o]; a < adjOff[o + 1u]; a++) { let c = adj[a]; if (idx[c] != p) { continue; } let t = c / 3u * 3u; for (var e = 1u; e < 3u; e++) { let j = idx[t + (c - t + e) % 3u]; xp ^= j; xo ^= info[j] & 0xffffffu; let r = diff(j, p); let l = length(r); let s = l / max(length(R[j].xyz - R[p].xyz), 1e-9) - 1.0; if (s > top) { top = s; tn = r / l; } } }
    let ratio = top / (limit * select(1.0, T.tip, xp != 0u && xo == 0u)); if (ratio > best) { best = ratio; bp = p; bn = tn; } } // a crack tip has a closed ring of original vertices but an open ring of particles
  if (bp == NONE || q == NONE) { return; } var pos = 0u; var neg = 0u;
  for (var a = adjOff[o]; a < adjOff[o + 1u]; a++) { let c = adj[a]; if (idx[c] != bp) { continue; } let t = c / 3u * 3u; let s = dot(diff(idx[t], bp) + diff(idx[t + 1u], bp) + diff(idx[t + 2u], bp), bn); if (s > 0.0) { pos++; } else { neg++; } }
  if (pos == 0u || neg == 0u) { return; } let w = D[bp].w * f32(pos + neg);
  for (var a = adjOff[o]; a < adjOff[o + 1u]; a++) { let c = adj[a]; if (idx[c] != bp) { continue; } let t = c / 3u * 3u; var s = vec3f(0.0); for (var e = 0u; e < 3u; e++) { let j = idx[t + e]; if ((info[j] & 0xffffffu) != o) { s += diff(j, bp); } } if (dot(s, bn) > 0.0) { idx[c] = q; } }
  X[q] = X[bp]; V[q] = V[bp]; P[q] = P[bp]; D[q] = vec4f(D[bp].xyz, w / f32(pos)); D[bp].w = w / f32(neg); atomicAdd(&tornCount, 1u);
}`;
export const retopoWGSL = (U, type) => head(U) + /* wgsl */`
@group(0) @binding(9) var<storage, read_write> cons: array<${type === 'dist' ? 'Dist' : 'Bend'}>; @group(0) @binding(10) var<storage, read> idx: array<u32>; @group(0) @binding(11) var<storage, read> refs: array<u32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { let k = id.x; ${type === 'dist'
    ? 'if (k >= arrayLength(&refs) / 2u || refs[k * 2u] == NONE) { return; } cons[k].a = idx[refs[k * 2u]]; cons[k].b = idx[refs[k * 2u + 1u]];'
    : 'let r = k * 6u; if (r >= arrayLength(&refs) || refs[r] == NONE) { return; } let a = idx[refs[r]]; let b = idx[refs[r + 1u]]; if (a != idx[refs[r + 3u]] || b != idx[refs[r + 4u]]) { cons[k].a = NONE; return; } cons[k].a = a; cons[k].b = b; cons[k].c = idx[refs[r + 2u]]; cons[k].d = idx[refs[r + 5u]];'} }`;
