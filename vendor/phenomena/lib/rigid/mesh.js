/**
 * lib/rigid/mesh.js — one merged render mesh for any number of pieces. Every vertex knows its piece, so the whole pile is a single draw.
 * Interior roughness is a vector noise field D(rest position) shared by both sides of every crack: broken faces interlock exactly, crack lines on the outside
 * become irregular, and an unbroken wall shows no seams. On the outer planes the normal part of D is removed, so flat walls stay flat.
 */
import { rng } from '../../core/math.js';
import { tangents, vec } from './convex.js';
const { sub, dot, cross, norm } = vec, STRIDE = 12;
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s], mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], sst = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

const T = 4096, VT = (() => { const r = rng(90210), v = new Float64Array(3 * T); for (let i = 0; i < 3 * T; i++) v[i] = r() * 2 - 1; return v; })();
/** Vector value noise in about [-1,1]^3. */
export function vectorNoise(x, y, z, out = [0, 0, 0]) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), f = sst(x - i), g = sst(y - j), h = sst(z - k); out[0] = out[1] = out[2] = 0;
  for (let c = 0; c < 8; c++) { const a = c & 1, b = (c >> 1) & 1, d = c >> 2, w = (a ? f : 1 - f) * (b ? g : 1 - g) * (d ? h : 1 - h); let q = Math.imul(i + a, 73856093) ^ Math.imul(j + b, 19349663) ^ Math.imul(k + d, 83492791); q = (Math.imul(q ^ (q >>> 13), 1540483477) >>> 0) % T * 3; out[0] += w * VT[q]; out[1] += w * VT[q + 1]; out[2] += w * VT[q + 2]; }
  return out;
}

/** Collects geometry; vertices are 12 floats: pos.xyz piece(u32) | normal.xyz kind | rest.xyz edge. kind: exterior face tag (>= 0) or -1 on broken faces. edge: distance (m) to the nearest edge of the face. */
export class MeshBuilder {
  constructor() { this.v = new Float32Array(STRIDE * 65536); this.u = new Uint32Array(this.v.buffer); this.nv = 0; this.i = new Uint32Array(65536 * 6); this.ni = 0; }
  _v(p, n, r, piece, kind, edge) { if ((this.nv + 1) * STRIDE > this.v.length) { const a = new Float32Array(this.v.length * 2); a.set(this.v); this.v = a; this.u = new Uint32Array(a.buffer); } const o = this.nv * STRIDE, v = this.v; v[o] = p[0]; v[o + 1] = p[1]; v[o + 2] = p[2]; this.u[o + 3] = piece; v[o + 4] = n[0]; v[o + 5] = n[1]; v[o + 6] = n[2]; v[o + 7] = kind; v[o + 8] = r[0]; v[o + 9] = r[1]; v[o + 10] = r[2]; v[o + 11] = edge; return this.nv++; }
  _t(a, b, c) { if (this.ni + 3 > this.i.length) { const t = new Uint32Array(this.i.length * 2); t.set(this.i); this.i = t; } this.i[this.ni++] = a; this.i[this.ni++] = b; this.i[this.ni++] = c; }
  /**
   * Add all pieces of a Fracture. first: world index of its first piece.
   * opts: roughness (m, displacement amplitude), roughScale (m, feature size, default 4 × roughness), detail (m, tessellation length, default roughScale / 2.5),
   *       bevel (m, chamfer on edges between exterior faces), bevelAll (also chamfer crack edges: bricks, worn stone).
   */
  addFracture(f, first, o = {}) {
    const amp = o.roughness ?? 0, sc = o.roughScale ?? Math.max(amp * 4, 1e-6), h = amp > 0 ? o.detail ?? sc / 2.5 : o.detail ?? Infinity, bev = o.bevel ?? 0, D = [0, 0, 0], E = [0, 0, 0];
    f.pieces.forEach((P, pi) => {
      const H = P.hull, com = P.position, V = Array.from({ length: H.nv }, (_, i) => [H.verts[3 * i] + com[0], H.verts[3 * i + 1] + com[1], H.verts[3 * i + 2] + com[2]]), piece = first + pi, eps = H.radius * 1e-3;
      const cont = amp > 0 ? f.containers.filter((c) => c.faces.every((q) => dot(q.n, com) - q.d < H.radius)) : [];
      const warp = (p) => { if (!(amp > 0)) return p; vectorNoise(p[0] / sc, p[1] / sc, p[2] / sc, D); vectorNoise(p[0] / sc * 2.17 + 31.7, p[1] / sc * 2.17 + 11.3, p[2] / sc * 2.17 + 5.9, E); const d = [amp * (D[0] + 0.5 * E[0]), amp * (D[1] + 0.5 * E[1]), amp * (D[2] + 0.5 * E[2])];
        for (const c of cont) { let ins = true; for (const q of c.faces) if (dot(q.n, p) - q.d > eps) { ins = false; break; } if (!ins) continue; for (const q of c.faces) { const s = q.d - dot(q.n, p); if (s < 3 * amp) { const k = dot(d, q.n) * (1 - sst(s / (3 * amp))); d[0] -= q.n[0] * k; d[1] -= q.n[1] * k; d[2] -= q.n[2] * k; } } } return add(p, d); };
      const put = (r, n, kind, e) => { const w = warp(r); return this._v(sub(w, com), n, r, piece, kind, e); };
      const ew = new Map(), key = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a); if (bev > 0) for (let e = 0; e < H.ne; e++) { const a = H.edges[4 * e], b = H.edges[4 * e + 1], both = H.tags[H.edges[4 * e + 2]] >= 0 && H.tags[H.edges[4 * e + 3]] >= 0; if (both || o.bevelAll) ew.set(key(a, b), bev); }
      const corner = Array.from({ length: H.nf }, () => new Map());
      for (let fi = 0; fi < H.nf; fi++) {
        const L = Array.from(H.faceVerts.subarray(H.faceStart[fi], H.faceStart[fi + 1])), m = L.length, n = Array.from(H.normals.subarray(3 * fi, 3 * fi + 3)), kind = H.tags[fi] >= 0 ? H.tags[fi] : -1;
        const C = L.map((a, i) => { const pv = L[(i + m - 1) % m], nx = L[(i + 1) % m], w0 = ew.get(key(pv, a)) || 0, w1 = ew.get(key(a, nx)) || 0; let p = V[a]; if (w0 || w1) { const e1 = sub(V[pv], p), e2 = sub(V[nx], p), l1 = Math.hypot(...e1), l2 = Math.hypot(...e2), s = Math.max(0.2, Math.hypot(...cross(e1, e2)) / (l1 * l2)); p = add(add(p, e2, Math.min(w0 / s, 0.35 * l2) / l2), e1, Math.min(w1 / s, 0.35 * l1) / l1); } corner[fi].set(a, p); return p; });
        let c = [0, 0, 0], A = 0; for (let i = 1; i + 1 < m; i++) { const w = Math.hypot(...cross(sub(C[i], C[0]), sub(C[i + 1], C[0]))); A += w; for (let k = 0; k < 3; k++) c[k] += w * (C[0][k] + C[i][k] + C[i + 1][k]) / 3; } if (!(A > 0)) continue; c = c.map((x) => x / A);
        const lines = C.map((a, i) => { const q = norm(cross(n, sub(C[(i + 1) % m], a))); return [q, dot(q, a)]; }), dist = (p) => { let d = 1e9; for (const [q, w] of lines) d = Math.min(d, dot(q, p) - w); return Math.max(0, d); };
        if (h === Infinity && m >= 3) { const mid = put(c, n, kind, dist(c)), id = C.map((p) => put(p, n, kind, 0)); for (let i = 0; i < m; i++) this._t(mid, id[i], id[(i + 1) % m]); continue; }
        const ring = []; for (let i = 0; i < m; i++) { const k = Math.max(1, Math.ceil(Math.hypot(...sub(V[L[(i + 1) % m]], V[L[i]])) / h - 1e-6)), rev = L[i] > L[(i + 1) % m]; for (let j = 0; j < k; j++) ring.push(rev ? mix(C[(i + 1) % m], C[i], (k - j) / k) : mix(C[i], C[(i + 1) % m], j / k)); }
        const N = ring.length, rad = Math.max(...C.map((p) => Math.hypot(...sub(p, c)))), K = Math.max(1, Math.ceil(rad / h)), v0 = this.nv, i0 = this.ni;
        for (let r = 0; r < K; r++) for (let i = 0; i < N; i++) { const p = r ? mix(ring[i], c, r / K) : ring[i]; put(p, n, kind, r ? dist(p) : 0); } const mid = put(c, n, kind, dist(c));
        for (let r = 0; r < K; r++) for (let i = 0; i < N; i++) { const j = (i + 1) % N, a = v0 + r * N + i, b = v0 + r * N + j; if (r === K - 1) this._t(a, b, mid); else { const d = a + N, e = b + N; this._t(a, b, e); this._t(a, e, d); } }
        if (amp > 0 && kind < 0) this._normals(v0, i0, n);
      }
      if (ew.size) { // chamfer strips and corner caps, normals interpolated between the adjacent faces
        for (let e = 0; e < H.ne; e++) { const a = H.edges[4 * e], b = H.edges[4 * e + 1], f0 = H.edges[4 * e + 2], f1 = H.edges[4 * e + 3]; if (!ew.has(key(a, b)) && !(corner[f0].get(a) !== V[a] || corner[f1].get(a) !== V[a] || corner[f0].get(b) !== V[b] || corner[f1].get(b) !== V[b])) continue; const n0 = Array.from(H.normals.subarray(3 * f0, 3 * f0 + 3)), n1 = Array.from(H.normals.subarray(3 * f1, 3 * f1 + 3)), kind = Math.max(H.tags[f0], H.tags[f1], -1), k = h === Infinity ? 1 : Math.max(1, Math.ceil(Math.hypot(...sub(V[b], V[a])) / h - 1e-6)); let p0 = -1, p1 = -1;
          for (let j = 0; j <= k; j++) { const s = put(mix(corner[f0].get(a), corner[f0].get(b), j / k), n0, kind, 0), t = put(mix(corner[f1].get(a), corner[f1].get(b), j / k), n1, kind, 0); if (j) { this._t(p0, p1, t); this._t(p0, t, s); } p0 = s; p1 = t; } }
        for (let a = 0; a < H.nv; a++) { const R = []; for (let fi = 0; fi < H.nf; fi++) { const p = corner[fi].get(a); if (p) R.push({ p, n: Array.from(H.normals.subarray(3 * fi, 3 * fi + 3)), k: H.tags[fi] }); } if (R.length < 3 || R.every((x) => x.p === V[a])) continue; const ax = norm(R.reduce((s, x) => add(s, x.n), [0, 0, 0])), [u, v] = tangents(ax), c = R.reduce((s, x) => add(s, x.p, 1 / R.length), [0, 0, 0]); R.sort((x, y) => Math.atan2(dot(sub(x.p, c), v), dot(sub(x.p, c), u)) - Math.atan2(dot(sub(y.p, c), v), dot(sub(y.p, c), u))); const id = R.map((x) => put(x.p, x.n, Math.max(-1, ...R.map((y) => y.k)), 0)); for (let i = 1; i + 1 < id.length; i++) this._t(id[0], id[i], id[i + 1]); }
      }
    });
    return this;
  }
  _normals(v0, i0, n) { const v = this.v, N = new Float64Array(3 * (this.nv - v0)); for (let t = i0; t < this.ni; t += 3) { const a = this.i[t] * STRIDE, b = this.i[t + 1] * STRIDE, c = this.i[t + 2] * STRIDE, x1 = v[b] - v[a], y1 = v[b + 1] - v[a + 1], z1 = v[b + 2] - v[a + 2], x2 = v[c] - v[a], y2 = v[c + 1] - v[a + 1], z2 = v[c + 2] - v[a + 2], x = y1 * z2 - z1 * y2, y = z1 * x2 - x1 * z2, z = x1 * y2 - y1 * x2; for (let k = 0; k < 3; k++) { const o = 3 * (this.i[t + k] - v0); N[o] += x; N[o + 1] += y; N[o + 2] += z; } }
    for (let i = v0; i < this.nv; i++) { const o = 3 * (i - v0), l = Math.hypot(N[o], N[o + 1], N[o + 2]), q = i * STRIDE + 4; if (l > 0) { v[q] = N[o] / l; v[q + 1] = N[o + 1] / l; v[q + 2] = N[o + 2] / l; } else { v[q] = n[0]; v[q + 1] = n[1]; v[q + 2] = n[2]; } } }
  addSphere(radius, piece, { segments = 64, kind = 0 } = {}) { const v0 = this.nv, U = segments, W = segments >> 1; for (let j = 0; j <= W; j++) for (let i = 0; i <= U; i++) { const t = j / W * Math.PI, p = i / U * 2 * Math.PI, n = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)], q = n.map((x) => x * radius); this._v(q, n, q, piece, kind, 1); } for (let j = 0; j < W; j++) for (let i = 0; i < U; i++) { const a = v0 + j * (U + 1) + i, b = a + U + 1; this._t(a, a + 1, b); this._t(a + 1, b + 1, b); } return this; }
  /** Any { positions, normals, indices } mesh in the piece's local frame (origin = centre of mass). */
  addMesh(mesh, piece, { kind = 0 } = {}) { const v0 = this.nv; for (let i = 0; i < mesh.positions.length; i += 3) { const p = [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]; this._v(p, [mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]], p, piece, kind, 1); } for (let i = 0; i < mesh.indices.length; i += 3) this._t(v0 + mesh.indices[i], v0 + mesh.indices[i + 1], v0 + mesh.indices[i + 2]); return this; }
  /** { vertices: Float32Array (12 per vertex), indices: Uint32Array, vertexCount, indexCount } */
  build() { return { vertices: this.v.slice(0, this.nv * STRIDE), indices: this.i.slice(0, this.ni), vertexCount: this.nv, indexCount: this.ni }; }
}
