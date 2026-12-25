/** lib/mesh/bvh.js — CPU triangle BVH: closest point, ray cast, exact signed distance (angle-weighted pseudonormals, Bærentzen & Aanæs 2005). */
import { positionGroups, bounds } from './topology.js';

/** Closest point on triangle abc to p (Ericson 2005). Writes [x,y,z,u,v,w,region] into o; region 0 face, 1-3 vertex a/b/c, 4-6 edge ab/bc/ca. Returns squared distance. */
export function closestOnTriangle(P, a, b, c, px, py, pz, o) {
  const ax = P[a], ay = P[a + 1], az = P[a + 2], abx = P[b] - ax, aby = P[b + 1] - ay, abz = P[b + 2] - az, acx = P[c] - ax, acy = P[c + 1] - ay, acz = P[c + 2] - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz; let v = 0, w = 0, r = 0;
  if (d1 <= 0 && d2 <= 0) r = 1; else {
    const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { v = 1; r = 2; } else { const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3); r = 4; } else {
        const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) { w = 1; r = 3; } else { const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) { w = d2 / (d2 - d6); r = 6; } else { const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); v = 1 - w; r = 5; } else { const k = 1 / (va + vb + vc); v = vb * k; w = vc * k; } } } } } }
  const x = ax + abx * v + acx * w, y = ay + aby * v + acy * w, z = az + abz * v + acz * w; o[0] = x; o[1] = y; o[2] = z; o[3] = 1 - v - w; o[4] = v; o[5] = w; o[6] = r; return (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
}
export class TriBVH {
  constructor(mesh, leaf = 4) {
    const P = (this.P = Float64Array.from(mesh.positions)), I = (this.I = mesh.indices), n = I.length / 3, C = new Float64Array(n * 3); this.order = Uint32Array.from({ length: n }, (_, i) => i); this.box = new Float64Array(Math.max(1, n * 2) * 6); this.left = new Int32Array(Math.max(1, n * 2)); this.cnt = new Int32Array(Math.max(1, n * 2)); let nn = 1;
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) { const a = P[I[t * 3] * 3 + k], b = P[I[t * 3 + 1] * 3 + k], c = P[I[t * 3 + 2] * 3 + k]; C[t * 3 + k] = Math.min(a, b, c) + Math.max(a, b, c); }
    const st = [[0, 0, n]];
    while (st.length) {
      const [id, s, e] = st.pop(), B = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], K = B.slice(); for (let i = s; i < e; i++) { const t = this.order[i] * 3; for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) { const x = P[I[t + j] * 3 + k]; if (x < B[k]) B[k] = x; if (x > B[k + 3]) B[k + 3] = x; } for (let k = 0; k < 3; k++) { const x = C[t + k]; if (x < K[k]) K[k] = x; if (x > K[k + 3]) K[k + 3] = x; } }
      this.box.set(B, id * 6); if (e - s <= leaf) { this.left[id] = s; this.cnt[id] = e - s; continue; } const d = [0, 1, 2].map((k) => K[k + 3] - K[k]), ax = d.indexOf(Math.max(...d)), m = (s + e) >> 1; this.order.subarray(s, e).sort((x, y) => C[x * 3 + ax] - C[y * 3 + ax] || x - y); this.left[id] = nn; this.cnt[id] = 0; st.push([nn, s, m], [nn + 1, m, e]); nn += 2;
    } this.stack = new Int32Array(256); this.o = new Float64Array(7);
  }
  _d2(n, x, y, z) { const b = this.box, i = n * 6, dx = Math.max(b[i] - x, 0, x - b[i + 3]), dy = Math.max(b[i + 1] - y, 0, y - b[i + 4]), dz = Math.max(b[i + 2] - z, 0, z - b[i + 5]); return dx * dx + dy * dy + dz * dz; }
  /** @returns {{point:number[],bary:number[],triangle:number,distance:number,region:number}|null} */
  closest(p, maxDist = Infinity) {
    const [x, y, z] = p, { stack: S, I, P, o } = this; let sp = 0, best = maxDist * maxDist, tri = -1, R = null; S[sp++] = 0;
    while (sp) { const n = S[--sp]; if (this._d2(n, x, y, z) >= best) continue; const c = this.cnt[n], l = this.left[n]; if (c) { for (let i = l; i < l + c; i++) { const t = this.order[i] * 3, d = closestOnTriangle(P, I[t] * 3, I[t + 1] * 3, I[t + 2] * 3, x, y, z, o); if (d < best) { best = d; tri = t / 3; R = o.slice(); } } } else { const a = this._d2(l, x, y, z), b = this._d2(l + 1, x, y, z); if (a < b) { S[sp++] = l + 1; S[sp++] = l; } else { S[sp++] = l; S[sp++] = l + 1; } } }
    return tri < 0 ? null : { point: [R[0], R[1], R[2]], bary: [R[3], R[4], R[5]], triangle: tri, distance: Math.sqrt(best), region: R[6] };
  }
  /** Nearest hit of a ray. @returns {{t,triangle,bary,point,backface}|null} */
  raycast(o, d, maxT = Infinity) {
    const { P, I, box: B, stack: S } = this, inv = d.map((x) => 1 / (x || 1e-300)); let sp = 0, best = maxT, hit = null; S[sp++] = 0;
    while (sp) { const n = S[--sp]; let lo = 0, hi = best; for (let k = 0; k < 3; k++) { const a = (B[n * 6 + k] - o[k]) * inv[k], b = (B[n * 6 + k + 3] - o[k]) * inv[k]; lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b)); } if (lo > hi * (1 + 1e-12)) continue; const c = this.cnt[n], l = this.left[n]; if (!c) { S[sp++] = l; S[sp++] = l + 1; continue; }
      for (let i = l; i < l + c; i++) { const t = this.order[i] * 3, a = I[t] * 3, b = I[t + 1] * 3, e = I[t + 2] * 3, u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[e] - P[a], P[e + 1] - P[a + 1], P[e + 2] - P[a + 2]], q = [d[1] * v[2] - d[2] * v[1], d[2] * v[0] - d[0] * v[2], d[0] * v[1] - d[1] * v[0]], det = u[0] * q[0] + u[1] * q[1] + u[2] * q[2]; if (Math.abs(det) < 1e-30) continue; const s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]], bu = (s[0] * q[0] + s[1] * q[1] + s[2] * q[2]) / det; if (bu < 0 || bu > 1) continue; const r = [s[1] * u[2] - s[2] * u[1], s[2] * u[0] - s[0] * u[2], s[0] * u[1] - s[1] * u[0]], bv = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / det; if (bv < 0 || bu + bv > 1) continue; const tt = (v[0] * r[0] + v[1] * r[1] + v[2] * r[2]) / det; if (tt > 0 && tt < best) { best = tt; hit = { t: tt, triangle: t / 3, bary: [1 - bu - bv, bu, bv], point: o.map((x, k) => x + d[k] * tt), backface: det < 0 }; } } }
    return hit;
  }
  _pseudo() {
    const { P, I } = this, m = { positions: P }, g = positionGroups(P, bounds(m).diagonal * 1e-7).remap, n = I.length / 3, F = (this.fn = new Float64Array(n * 3)), V = (this.vn = new Float64Array(P.length)), E = (this.en = new Map()); this.grp = g; this.nv = P.length / 3;
    for (let t = 0; t < n; t++) { const q = [0, 1, 2].map((k) => I[t * 3 + k] * 3), e = [0, 1, 2].map((k) => { const a = q[k], b = q[(k + 1) % 3], v = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], l = Math.hypot(...v) || 1; return v.map((x) => x / l); }), u = e[0], v = e[2], c = [-(u[1] * v[2] - u[2] * v[1]), -(u[2] * v[0] - u[0] * v[2]), -(u[0] * v[1] - u[1] * v[0])], l = Math.hypot(...c) || 1;
      for (let k = 0; k < 3; k++) { F[t * 3 + k] = c[k] / l; } for (let j = 0; j < 3; j++) { const a = e[j], b = e[(j + 2) % 3], an = Math.acos(Math.max(-1, Math.min(1, -(a[0] * b[0] + a[1] * b[1] + a[2] * b[2])))), gi = g[I[t * 3 + j]], gj = g[I[t * 3 + (j + 1) % 3]], key = Math.min(gi, gj) * this.nv + Math.max(gi, gj); let en = E.get(key); if (!en) E.set(key, (en = [0, 0, 0])); for (let k = 0; k < 3; k++) { V[gi * 3 + k] += an * F[t * 3 + k]; en[k] += F[t * 3 + k]; } } }
  }
  /** Exact signed distance, negative inside. The mesh must be closed and outward. Returns the closest() record with a signed distance. */
  signedDistance(p) {
    if (!this.fn) this._pseudo(); const h = this.closest(p), t = h.triangle * 3, g = (k) => this.grp[this.I[t + k]]; let n; if (h.region === 0) n = this.fn.subarray(t, t + 3); else if (h.region < 4) { const v = g(h.region - 1) * 3; n = this.vn.subarray(v, v + 3); } else { const a = g(h.region - 4), b = g((h.region - 3) % 3); n = this.en.get(Math.min(a, b) * this.nv + Math.max(a, b)); }
    if ((p[0] - h.point[0]) * n[0] + (p[1] - h.point[1]) * n[1] + (p[2] - h.point[2]) * n[2] < 0) h.distance = -h.distance; return h;
  }
}
