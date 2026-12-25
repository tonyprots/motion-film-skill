/** lib/mesh/remesh.js — isotropic remeshing (Botsch & Kobbelt 2004) and quadric simplification (Garland & Heckbert 1997) on a small dynamic mesh. */
import { weld, compact } from './topology.js';
import { smoothNormals } from './normals.js';
import { TriBVH } from './bvh.js';

class Dyn {
  constructor(m) { this.P = Array.from(m.positions); this.T = Array.from(m.indices); const n = this.P.length / 3; this.vf = Array.from({ length: n }, () => []); for (let t = 0; t < this.T.length / 3; t++) for (let k = 0; k < 3; k++) this.vf[this.T[t * 3 + k]].push(t); this.faces = this.T.length / 3; this.feat = new Map(); }
  key(a, b) { return a < b ? a * 67108864 + b : b * 67108864 + a; }
  p(v) { return [this.P[v * 3], this.P[v * 3 + 1], this.P[v * 3 + 2]]; }
  d(a, b) { const P = this.P; return Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]); }
  ef(a, b) { const T = this.T; return this.vf[a].filter((t) => T[t * 3] === b || T[t * 3 + 1] === b || T[t * 3 + 2] === b); }
  opp(t, a, b) { const T = this.T; for (let k = 0; k < 3; k++) { const v = T[t * 3 + k]; if (v !== a && v !== b) return v; } return -1; }
  nb(v) { const s = new Set(), T = this.T; for (const t of this.vf[v]) for (let k = 0; k < 3; k++) if (T[t * 3 + k] !== v) s.add(T[t * 3 + k]); return s; }
  nrm(a, b, c) { const P = this.P, x = P[b * 3] - P[a * 3], y = P[b * 3 + 1] - P[a * 3 + 1], z = P[b * 3 + 2] - P[a * 3 + 2], u = P[c * 3] - P[a * 3], v = P[c * 3 + 1] - P[a * 3 + 1], w = P[c * 3 + 2] - P[a * 3 + 2]; return [y * w - z * v, z * u - x * w, x * v - y * u]; }
  fnrm(t) { return this.nrm(this.T[t * 3], this.T[t * 3 + 1], this.T[t * 3 + 2]); }
  *edges() { const T = this.T; for (let t = 0; t < T.length / 3; t++) { if (T[t * 3] < 0) continue; for (let k = 0; k < 3; k++) { const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3]; if (a < b || this.ef(a, b).length === 1) yield [a, b]; } } }
  markFeatures(angle) { const c = Math.cos(angle * Math.PI / 180); for (const [a, b] of this.edges()) { const f = this.ef(a, b); let s = f.length !== 2; if (!s) { const n = this.fnrm(f[0]), m = this.fnrm(f[1]); s = n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < c * Math.hypot(...n) * Math.hypot(...m); } if (s) this.feat.set(this.key(a, b), 1); } }
  isFeat(a, b) { return this.feat.has(this.key(a, b)); }
  fdeg(v) { if (!this.feat.size) return 0; let n = 0; for (const w of this.nb(v)) if (this.isFeat(v, w)) n++; return n; }
  split(a, b) {
    const m = this.P.length / 3; for (let k = 0; k < 3; k++) this.P.push((this.P[a * 3 + k] + this.P[b * 3 + k]) / 2); this.vf.push([]);
    for (const t of this.ef(a, b)) { const T = this.T, n = T.length / 3, tri = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], o = this.opp(t, a, b); T.push(...tri.map((v) => (v === a ? m : v))); for (let k = 0; k < 3; k++) if (T[t * 3 + k] === b) T[t * 3 + k] = m; this.vf[b] = this.vf[b].filter((x) => x !== t); this.vf[b].push(n); this.vf[o].push(n); this.vf[m].push(t, n); this.faces++; }
    if (this.isFeat(a, b)) { this.feat.delete(this.key(a, b)); this.feat.set(this.key(a, m), 1); this.feat.set(this.key(m, b), 1); } return m;
  }
  /** Can b merge into a at position q? Link condition, no folded or sliver faces. */
  canCollapse(a, b, q, maxLen = Infinity) {
    const A = this.nb(a), B = this.nb(b), f = this.ef(a, b); let c = 0; for (const v of A) if (B.has(v)) c++; if (c !== f.length || !f.length) return false; if (A.size + B.size - c - 2 < 3 && f.length === 2) return false;
    for (const s of [A, B]) for (const v of s) if (v !== a && v !== b && Math.hypot(q[0] - this.P[v * 3], q[1] - this.P[v * 3 + 1], q[2] - this.P[v * 3 + 2]) > maxLen) return false;
    for (const v of [a, b]) { const sv = this.p(v); for (const t of this.vf[v]) { if (f.includes(t)) continue; const n = this.fnrm(t); for (let k = 0; k < 3; k++) this.P[v * 3 + k] = q[k]; const m = this.fnrm(t); for (let k = 0; k < 3; k++) this.P[v * 3 + k] = sv[k]; const l = Math.hypot(...n) * Math.hypot(...m); if (l > 0 ? n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0.3 * l : Math.hypot(...m) === 0) return false; } } return true;
  }
  collapse(a, b, q) {
    const T = this.T; for (const t of this.ef(a, b)) { const o = this.opp(t, a, b); for (const v of [a, b, o]) this.vf[v] = this.vf[v].filter((x) => x !== t); T[t * 3] = T[t * 3 + 1] = T[t * 3 + 2] = -1; this.faces--; }
    if (this.feat.size) { const nb = this.nb(b); nb.add(a); for (const w of nb) if (this.isFeat(b, w)) { this.feat.delete(this.key(b, w)); if (w !== a) this.feat.set(this.key(a, w), 1); } }
    for (const t of this.vf[b]) { for (let k = 0; k < 3; k++) if (T[t * 3 + k] === b) T[t * 3 + k] = a; this.vf[a].push(t); } this.vf[b] = []; for (let k = 0; k < 3; k++) this.P[a * 3 + k] = q[k];
  }
  mesh() { return compact({ positions: Float32Array.from(this.P), indices: Uint32Array.from(this.T.filter((v) => v >= 0)) }); }
}

/**
 * Isotropic remeshing: near-equilateral triangles of `edgeLength` (default: current mean). Input is welded first.
 * featureAngle: edges sharper than this many degrees (and boundaries) are preserved; 180 disables. Returns a welded mesh with smooth normals.
 */
export function remesh(mesh, { edgeLength, iterations = 6, featureAngle = 40, project = true } = {}) {
  const src = weld(mesh), D = new Dyn(src), bvh = project ? new TriBVH(src) : null; if (!edgeLength) { let s = 0, n = 0; for (const [a, b] of D.edges()) { s += D.d(a, b); n++; } edgeLength = s / n; } D.markFeatures(featureAngle); const hi = edgeLength * 4 / 3, lo = edgeLength * 4 / 5, corner = (v) => { const n = D.fdeg(v); return n !== 0 && n !== 2; };
  for (let it = 0; it < iterations; it++) {
    for (let pass = 0; pass < 24; pass++) { const L = []; for (const [a, b] of D.edges()) { const l = D.d(a, b); if (l > hi) L.push([l, a, b]); } if (!L.length) break; L.sort((x, y) => y[0] - x[0] || x[1] - y[1]); for (const [, a, b] of L) if (D.ef(a, b).length && D.d(a, b) > hi) D.split(a, b); }
    const S = []; for (const [a, b] of D.edges()) { const l = D.d(a, b); if (l < lo) S.push([l, a, b]); } S.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    for (let [, a, b] of S) { if (!D.ef(a, b).length || D.d(a, b) >= lo) continue; const fa = D.fdeg(a), fb = D.fdeg(b), e = D.isFeat(a, b); let q; if (fa && fb) { if (!e) continue; if (fa !== 2 && fb !== 2) continue; if (fb !== 2) [a, b] = [b, a]; q = fa === 2 && fb === 2 ? D.p(a).map((x, k) => (x + D.P[b * 3 + k]) / 2) : D.p(a); } else if (fb) { [a, b] = [b, a]; q = D.p(a); } else q = fa ? D.p(a) : D.p(a).map((x, k) => (x + D.P[b * 3 + k]) / 2); if (D.canCollapse(a, b, q, hi)) D.collapse(a, b, q); }
    for (const [a, b] of [...D.edges()]) { // valence-equalising flips
      const f = D.ef(a, b); if (f.length !== 2 || D.isFeat(a, b)) continue; const c = D.opp(f[0], a, b), d = D.opp(f[1], a, b); if (c === d || D.ef(c, d).length) continue; const t = (v) => (D.fdeg(v) ? 4 : 6), val = (v) => D.vf[v].length, dev = (x, y, z, w) => Math.abs(val(a) + x - t(a)) + Math.abs(val(b) + y - t(b)) + Math.abs(val(c) + z - t(c)) + Math.abs(val(d) + w - t(d)); if (dev(-1, -1, 1, 1) >= dev(0, 0, 0, 0)) continue;
      const T = D.T, i = [0, 1, 2].find((k) => T[f[0] * 3 + k] === a), fw = T[f[0] * 3 + (i + 1) % 3] === b, [A, B] = fw ? [a, b] : [b, a], n0 = D.fnrm(f[0]), n1 = D.fnrm(f[1]), m0 = D.nrm(A, d, c), m1 = D.nrm(d, B, c), good = (m) => [n0, n1].every((n) => n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > 0.5 * Math.hypot(...n) * Math.hypot(...m)); if (!good(m0) || !good(m1)) continue;
      T.splice(f[0] * 3, 3, A, d, c); T.splice(f[1] * 3, 3, d, B, c); D.vf[A] = D.vf[A].filter((x) => x !== f[1]); D.vf[B] = D.vf[B].filter((x) => x !== f[0]); D.vf[c].push(f[1]); D.vf[d].push(f[0]);
    }
    for (let s = 0; s < 2; s++) { const N = D.P.length / 3, Q = D.P.slice(); for (let v = 0; v < N; v++) {
      if (!D.vf[v].length || corner(v)) continue; const fd = D.fdeg(v); let c = [0, 0, 0], w = 0, n = [0, 0, 0]; const pv = D.p(v);
      if (fd === 2) { let ends = []; for (const u of D.nb(v)) if (D.isFeat(v, u)) ends.push(D.p(u)); const t = ends[1].map((x, k) => x - ends[0][k]), l = Math.hypot(...t) || 1, m = ends[0].map((x, k) => (x + ends[1][k]) / 2 - pv[k]), dt = (m[0] * t[0] + m[1] * t[1] + m[2] * t[2]) / l; for (let k = 0; k < 3; k++) Q[v * 3 + k] = pv[k] + 0.5 * dt * t[k] / l; continue; }
      for (const t of D.vf[v]) { const m = D.fnrm(t), a = Math.hypot(...m), i = t * 3; w += a; for (let k = 0; k < 3; k++) { n[k] += m[k]; c[k] += a * (D.P[D.T[i] * 3 + k] + D.P[D.T[i + 1] * 3 + k] + D.P[D.T[i + 2] * 3 + k]) / 3; } }
      const l = Math.hypot(...n); if (!l || !w) continue; const e = c.map((x, k) => x / w - pv[k]), dn = (e[0] * n[0] + e[1] * n[1] + e[2] * n[2]) / l; for (let k = 0; k < 3; k++) Q[v * 3 + k] = pv[k] + 0.7 * (e[k] - dn * n[k] / l); }
      if (bvh) for (let v = 0; v < N; v++) { if (!D.vf[v].length || D.fdeg(v)) continue; const h = bvh.closest([Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]]); for (let k = 0; k < 3; k++) Q[v * 3 + k] = h.point[k]; } D.P = Q; }
  }
  return smoothNormals(D.mesh());
}

/** Quadric edge-collapse simplification to `triangles` (or stop when the quadric distance error exceeds maxError). Boundaries are held by penalty planes. */
export function simplify(mesh, { triangles = mesh.indices.length / 6, maxError = Infinity } = {}) {
  const D = new Dyn(weld(mesh)), n = D.P.length / 3, Q = Array.from({ length: n }, () => new Float64Array(10)), ver = new Uint32Array(n), addP = (q, a, b, c, d, w) => { const v = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d]; for (let i = 0; i < 10; i++) q[i] += v[i] * w; };
  for (let t = 0; t < D.T.length / 3; t++) { const m = D.fnrm(t), l = Math.hypot(...m); if (!l) continue; const u = m.map((x) => x / l), p = D.p(D.T[t * 3]), d = -(u[0] * p[0] + u[1] * p[1] + u[2] * p[2]); for (let k = 0; k < 3; k++) { addP(Q[D.T[t * 3 + k]], ...u, d, l / 6); } for (let k = 0; k < 3; k++) { const a = D.T[t * 3 + k], b = D.T[t * 3 + (k + 1) % 3]; if (D.ef(a, b).length === 1) { const pa = D.p(a), pb = D.p(b), e = pb.map((x, i) => x - pa[i]), c = [e[1] * u[2] - e[2] * u[1], e[2] * u[0] - e[0] * u[2], e[0] * u[1] - e[1] * u[0]], L = Math.hypot(...c) || 1, g = c.map((x) => x / L), dd = -(g[0] * pa[0] + g[1] * pa[1] + g[2] * pa[2]); for (const v of [a, b]) addP(Q[v], ...g, dd, 20 * L * L); } } }
  const ev = (q, p) => { const [x, y, z] = p; return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9]; };
  const cost = (a, b) => { const q = Q[a].map((x, i) => x + Q[b][i]), pa = D.p(a), pb = D.p(b), mid = pa.map((x, k) => (x + pb[k]) / 2), c = [mid, pa, pb], [A, B, C, d, E, F, g, H, i] = q, det = A * (E * H - F * F) - B * (B * H - F * C) + C * (B * F - E * C), tr = A + E + H; if (Math.abs(det) > 1e-5 * tr * tr * tr) { const o = [(-d * (E * H - F * F) + B * (g * H - F * i) - C * (g * F - E * i)) / det, (A * (-g * H + F * i) + d * (B * H - F * C) + C * (-B * i + g * C)) / det, (A * (-E * i + F * g) - B * (-B * i + g * C) - d * (B * F - E * C)) / det]; if (Math.hypot(...o.map((x, k) => x - mid[k])) < 2 * D.d(a, b)) c.push(o); } let best = null, e = Infinity; for (const p of c) { const v = Math.max(0, ev(q, p)) + 1e-9 * tr * D.d(a, b) ** 2; if (v < e) { e = v; best = p; } } return [e, best, q]; };
  const H = [], less = (x, y) => x[0] < y[0] || (x[0] === y[0] && (x[1] < y[1] || (x[1] === y[1] && x[2] < y[2]))), push = (x) => { let i = H.length; H.push(x); while (i) { const p = (i - 1) >> 1; if (!less(x, H[p])) break; H[i] = H[p]; i = p; } H[i] = x; }, pop = () => { const r = H[0], x = H.pop(); if (H.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= H.length) break; if (c + 1 < H.length && less(H[c + 1], H[c])) c++; if (!less(H[c], x)) break; H[i] = H[c]; i = c; } H[i] = x; } return r; };
  const enq = (a, b) => { const [e, p, q] = cost(a, b); push([e, a, b, ver[a], ver[b], p, q]); }; for (const [a, b] of D.edges()) enq(a, b);
  while (D.faces > triangles && H.length) { const [e, a, b, va, vb, p, q] = pop(); if (va !== ver[a] || vb !== ver[b] || !D.vf[a].length || !D.vf[b].length) continue; const w = q[0] + q[4] + q[7]; if (Math.sqrt(e / Math.max(w, 1e-30)) > maxError) break; if (!D.canCollapse(a, b, p)) continue; D.collapse(a, b, p); Q[a] = q; ver[a]++; ver[b]++; for (const v of D.nb(a)) enq(Math.min(a, v), Math.max(a, v)); }
  return smoothNormals(D.mesh());
}
