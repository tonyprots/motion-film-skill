/**
 * lib/mesh/topology.js — indexed-triangle bookkeeping: weld, merge, transform, half-edges, adjacency, validation.
 * Mesh = { positions: Float32Array(xyz), normals?: Float32Array(xyz), uvs?: Float32Array(uv), indices: Uint32Array }. CCW = outward.
 */

/** Axis-aligned bounds. @returns {{min:number[],max:number[],size:number[],center:number[],diagonal:number}} */
export function bounds(mesh) {
  const p = mesh.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { const x = p[i + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
  const size = max.map((x, k) => x - min[k]);
  return { min, max, size, center: max.map((x, k) => (x + min[k]) / 2), diagonal: Math.hypot(...size) };
}

/** Deep copy (typed arrays only). */
export const clone = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, ArrayBuffer.isView(v) ? v.slice() : v]));

/**
 * Affine transform; returns a new mesh. Order: scale, rotate (quaternion xyzw), translate. A mirroring scale also flips winding.
 * `matrix` (column-major 4x4) may be given instead.
 */
export function transform(mesh, { translate = [0, 0, 0], rotate = [0, 0, 0, 1], scale = 1, matrix } = {}) {
  let m = matrix;
  if (!m) {
    const [x, y, z, w] = rotate, s = scale.length ? scale : [scale, scale, scale];
    m = [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, ...translate, 1];
  }
  const out = clone(mesh), P = out.positions, N = out.normals;
  // cofactor matrix: correct for normals under non-uniform scale, no inverse needed
  const c = [m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8], m[9] * m[2] - m[10] * m[1], m[10] * m[0] - m[8] * m[2], m[8] * m[1] - m[9] * m[0], m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4]];
  const det = m[0] * c[0] + m[1] * c[1] + m[2] * c[2], sg = det < 0 ? -1 : 1;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    for (let k = 0; k < 3; k++) P[i + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
    if (N) { const a = N[i], b = N[i + 1], d = N[i + 2]; let l = 0; const v = [0, 0, 0]; for (let k = 0; k < 3; k++) { v[k] = sg * (c[k] * a + c[3 + k] * b + c[6 + k] * d); l += v[k] * v[k]; } l = Math.sqrt(l) || 1; for (let k = 0; k < 3; k++) N[i + k] = v[k] / l; }
  }
  if (det < 0) { flipIndices(out.indices); if (out.quads) for (let i = 0; i < out.quads.length; i += 4) { const t = out.quads[i + 1]; out.quads[i + 1] = out.quads[i + 3]; out.quads[i + 3] = t; } }
  delete out.tangents; return out;
}
function flipIndices(I) { for (let i = 0; i < I.length; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; } }
/** Reverse winding and normals; returns a new mesh. */
export function flip(mesh) { const o = clone(mesh); flipIndices(o.indices); if (o.normals) for (let i = 0; i < o.normals.length; i++) o.normals[i] *= -1; delete o.quads; delete o.tangents; return o; }

/**
 * Concatenate meshes. The result also has `parts: [{firstIndex, indexCount, firstVertex, vertexCount}]` and `partIds: Uint32Array` (per vertex).
 * normals/uvs survive only when every input has them.
 */
export function merge(meshes) {
  let nv = 0, ni = 0; for (const m of meshes) { nv += m.positions.length / 3; ni += m.indices.length; }
  const hasN = meshes.every((m) => m.normals), hasU = meshes.every((m) => m.uvs);
  const o = { positions: new Float32Array(nv * 3), indices: new Uint32Array(ni), partIds: new Uint32Array(nv), parts: [] };
  if (hasN) o.normals = new Float32Array(nv * 3); if (hasU) o.uvs = new Float32Array(nv * 2);
  let v = 0, k = 0;
  meshes.forEach((m, id) => {
    const n = m.positions.length / 3; o.positions.set(m.positions, v * 3); if (hasN) o.normals.set(m.normals, v * 3); if (hasU) o.uvs.set(m.uvs, v * 2);
    for (let i = 0; i < m.indices.length; i++) o.indices[k + i] = m.indices[i] + v; o.partIds.fill(id, v, v + n);
    o.parts.push({ firstIndex: k, indexCount: m.indices.length, firstVertex: v, vertexCount: n }); v += n; k += m.indices.length;
  });
  return o;
}

/** Map every vertex to a representative with the same position (within eps). @returns {{remap:Uint32Array,count:number,first:Uint32Array}} */
export function positionGroups(positions, eps = 0) {
  const n = positions.length / 3, cell = eps > 0 ? eps * 4 : 0, remap = new Uint32Array(n), first = [], size = 1 << Math.max(4, Math.ceil(Math.log2(n * 2 + 1)));
  const head = new Int32Array(size).fill(-1), next = [], e2 = eps * eps, f32 = new Float32Array(3), u32 = new Uint32Array(f32.buffer);
  const h3 = (a, b, c) => { let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); return (h ^ (h >>> 13)) & (size - 1); };
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2]; let hit = -1, key;
    if (!cell) {
      f32[0] = x + 0; f32[1] = y + 0; f32[2] = z + 0; key = h3(u32[0], u32[1], u32[2]);
      for (let j = head[key]; j >= 0; j = next[j]) { const q = first[j] * 3; if (positions[q] === x && positions[q + 1] === y && positions[q + 2] === z) { hit = j; break; } }
    } else {
      const cx = x / cell, cy = y / cell, cz = z / cell, ix = Math.floor(cx), iy = Math.floor(cy), iz = Math.floor(cz); key = h3(ix, iy, iz);
      const lo = (c, k) => (c - k < 0.25 ? -1 : 0), hi = (c, k) => (c - k > 0.75 ? 1 : 0);
      for (let c = lo(cz, iz); c <= hi(cz, iz) && hit < 0; c++) for (let b = lo(cy, iy); b <= hi(cy, iy) && hit < 0; b++) for (let a = lo(cx, ix); a <= hi(cx, ix) && hit < 0; a++)
        for (let j = head[h3(ix + a, iy + b, iz + c)]; j >= 0; j = next[j]) { const q = first[j] * 3, dx = positions[q] - x, dy = positions[q + 1] - y, dz = positions[q + 2] - z; if (dx * dx + dy * dy + dz * dz <= e2) { hit = j; break; } }
    }
    if (hit < 0) { hit = first.length; first.push(i); next.push(head[key]); head[key] = hit; }
    remap[i] = hit;
  }
  return { remap, count: first.length, first: Uint32Array.from(first) };
}

/**
 * Merge coincident vertices by position and drop triangles that become degenerate. Normals and uvs are dropped (call smoothNormals after),
 * because seam vertices disagree on them. Default eps = 1e-6 × bounds diagonal. Result has `remap` (old vertex → new vertex).
 */
export function weld(mesh, eps = bounds(mesh).diagonal * 1e-6) {
  const { remap, count, first } = positionGroups(mesh.positions, eps), P = new Float32Array(count * 3), I = [];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = mesh.positions[first[i] * 3 + k];
  const s = mesh.indices; for (let i = 0; i < s.length; i += 3) { const a = remap[s[i]], b = remap[s[i + 1]], c = remap[s[i + 2]]; if (a !== b && b !== c && c !== a) I.push(a, b, c); }
  const o = { positions: P, indices: Uint32Array.from(I), remap };
  if (mesh.quads) { const Q = []; for (let i = 0; i < mesh.quads.length; i += 4) { const f = [0, 1, 2, 3].map((k) => remap[mesh.quads[i + k]]); if (new Set(f).size === 4) Q.push(...f); } if (Q.length * 6 === I.length * 4) o.quads = Uint32Array.from(Q); }
  return o;
}

/** Remove vertices no triangle uses. */
export function compact(mesh) {
  const n = mesh.positions.length / 3, map = new Int32Array(n).fill(-1), I = new Uint32Array(mesh.indices.length); let c = 0;
  for (let i = 0; i < I.length; i++) { const v = mesh.indices[i]; if (map[v] < 0) map[v] = c++; I[i] = map[v]; }
  const take = (a, k) => { const o = new Float32Array(c * k); for (let v = 0; v < n; v++) if (map[v] >= 0) for (let j = 0; j < k; j++) o[map[v] * k + j] = a[v * k + j]; return o; };
  const o = { positions: take(mesh.positions, 3), indices: I }; if (mesh.normals) o.normals = take(mesh.normals, 3); if (mesh.uvs) o.uvs = take(mesh.uvs, 2); return o;
}

/**
 * Half-edge view of a welded triangle mesh. Half-edge h = 3*face + corner runs from indices[h] to indices[next(h)].
 * twin[h] = opposite half-edge or -1 on a boundary (or a non-manifold edge). vertexEdge[v] = one outgoing half-edge (a boundary one if any), or -1.
 */
export class HalfEdges {
  constructor(mesh) {
    const I = (this.indices = mesh.indices), n = (this.vertexCount = mesh.positions.length / 3); this.count = I.length; this.twin = new Int32Array(I.length).fill(-1); this.vertexEdge = new Int32Array(n).fill(-1);
    const map = new Map(), dup = new Set(); this.duplicates = 0;
    for (let h = 0; h < I.length; h++) { const k = I[h] * n + I[this.next(h)]; if (map.has(k)) { this.duplicates++; dup.add(k); } else map.set(k, h); }
    for (let h = 0; h < I.length; h++) { const a = I[h], b = I[this.next(h)]; if (dup.has(a * n + b) || dup.has(b * n + a)) continue; const t = map.get(b * n + a); if (t !== undefined) this.twin[h] = t; }
    for (let h = 0; h < I.length; h++) if (this.vertexEdge[I[h]] < 0 || this.twin[h] < 0) this.vertexEdge[I[h]] = h;
  }
  next(h) { return h % 3 === 2 ? h - 2 : h + 1; }
  prev(h) { return h % 3 === 0 ? h + 2 : h - 1; }
  from(h) { return this.indices[h]; }
  to(h) { return this.indices[this.next(h)]; }
  face(h) { return (h / 3) | 0; }
  /** Outgoing half-edges around v, counter-clockwise. */
  outgoing(v) { const s = this.vertexEdge[v], o = []; if (s < 0) return o; let h = s; do { o.push(h); h = this.twin[this.prev(h)]; } while (h >= 0 && h !== s && o.length < 4096); return o; }
  /** One-ring neighbours, counter-clockwise (includes both ends of the boundary fan). */
  ring(v) { const o = this.outgoing(v), r = o.map((h) => this.to(h)); if (o.length) { const l = this.prev(o[o.length - 1]); if (this.twin[l] < 0) r.push(this.from(l)); } return r; }
  isBoundary(v) { const h = this.vertexEdge[v]; return h >= 0 && this.twin[h] < 0; }
  /** Unique undirected edges as [a0,b0,a1,b1,...]. */
  edges() { const o = []; for (let h = 0; h < this.count; h++) { const t = this.twin[h]; if (t < 0 || h < t) o.push(this.from(h), this.to(h)); } return Uint32Array.from(o); }
  /** Boundary loops as arrays of vertex indices. */
  boundaryLoops() {
    const next = new Map(); for (let h = 0; h < this.count; h++) if (this.twin[h] < 0) next.set(this.to(h), this.from(h)); const loops = [];
    while (next.size) { const s = next.keys().next().value, l = []; let v = s; while (next.has(v)) { l.push(v); const n = next.get(v); next.delete(v); v = n; } loops.push(l); } return loops;
  }
}

/** Vertex adjacency in CSR form, for GPU upload: neighbours of v are neighbors[offsets[v] .. offsets[v+1]]. Works on any triangle soup with shared indices. */
export function vertexAdjacency(mesh) {
  const n = mesh.positions.length / 3, S = Array.from({ length: n }, () => new Set()), I = mesh.indices;
  for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) { const a = I[i + k], b = I[i + (k + 1) % 3]; S[a].add(b); S[b].add(a); }
  const offsets = new Uint32Array(n + 1); for (let v = 0; v < n; v++) offsets[v + 1] = offsets[v] + S[v].size;
  const neighbors = new Uint32Array(offsets[n]); for (let v = 0, k = 0; v < n; v++) for (const w of S[v]) neighbors[k++] = w; return { offsets, neighbors };
}

/** Signed volume (divergence theorem; positive when closed and outward) . */
export function volume(mesh) { const p = mesh.positions, I = mesh.indices; let s = 0; for (let i = 0; i < I.length; i += 3) { const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3; s += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]); } return s / 6; }
export function area(mesh) { const p = mesh.positions, I = mesh.indices; let s = 0; for (let i = 0; i < I.length; i += 3) { const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3, x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2], u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2]; s += Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u); } return s / 2; }

/**
 * Topology and orientation report. Positions are welded first (pass eps = -1 to test the raw index buffer).
 * watertight = every edge is shared by exactly two oppositely oriented triangles. outward = positive signed volume.
 * normalAgreement = fraction of corners whose vertex normal faces the same side as its triangle. minAngle/meanMinAngle in degrees.
 */
export function analyze(mesh, eps) {
  const w = eps === -1 ? mesh : weld(mesh, eps), I = w.indices, P = w.positions, nv = P.length / 3, E = new Map();
  const parent = new Int32Array(nv).map((_, i) => i), find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; }, used = new Uint8Array(nv);
  for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) { const a = I[i + k], b = I[i + (k + 1) % 3], f = a < b, key = f ? a * nv + b : b * nv + a; E.set(key, (E.get(key) || 0) + (f ? 1 : 65536)); used[a] = 1; const x = find(a), y = find(b); if (x !== y) parent[x] = y; }
  let boundaryEdges = 0, nonManifoldEdges = 0, misorientedEdges = 0; for (const c of E.values()) { const f = c & 65535, b = c >>> 16; if (f + b === 1) boundaryEdges++; else if (f + b > 2) nonManifoldEdges++; else if (f !== 1) misorientedEdges++; }
  let V = 0, components = 0; for (let v = 0; v < nv; v++) if (used[v]) { V++; if (find(v) === v) components++; }
  const F = I.length / 3, euler = V - E.size + F; let bad = 0;
  if (!nonManifoldEdges && !misorientedEdges) { const he = new HalfEdges(w), val = new Uint32Array(nv); for (let i = 0; i < I.length; i++) val[I[i]]++; for (let v = 0; v < nv; v++) if (used[v] && he.outgoing(v).length !== val[v]) bad++; }
  let agree = 0, corners = 0, minA = 180, sumA = 0, degenerate = 0;
  for (let i = 0; i < I.length; i += 3) {
    const q = [0, 1, 2].map((k) => [P[I[i + k] * 3], P[I[i + k] * 3 + 1], P[I[i + k] * 3 + 2]]), L = [0, 1, 2].map((k) => Math.hypot(...[0, 1, 2].map((j) => q[(k + 1) % 3][j] - q[(k + 2) % 3][j])));
    if (Math.min(...L) === 0) { degenerate++; minA = 0; continue; }
    const an = [0, 1, 2].map((k) => Math.acos(Math.max(-1, Math.min(1, (L[(k + 1) % 3] ** 2 + L[(k + 2) % 3] ** 2 - L[k] ** 2) / (2 * L[(k + 1) % 3] * L[(k + 2) % 3])))) * 57.29577951), m = Math.min(...an); minA = Math.min(minA, m); sumA += m;
  }
  if (mesh.normals) { const p = mesh.positions, n = mesh.normals, J = mesh.indices; for (let i = 0; i < J.length; i += 3) { const a = J[i] * 3, b = J[i + 1] * 3, c = J[i + 2] * 3, x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2], u = p[c] - p[a], v = p[c + 1] - p[a + 1], t = p[c + 2] - p[a + 2], g = [y * t - z * v, z * u - x * t, x * v - y * u]; if (Math.hypot(...g) < 1e-20) continue; for (const j of [a, b, c]) { corners++; if (g[0] * n[j] + g[1] * n[j + 1] + g[2] * n[j + 2] > 0) agree++; } } }
  const vol = volume(w), watertight = !boundaryEdges && !nonManifoldEdges && !misorientedEdges;
  return { vertices: V, edges: E.size, faces: F, components, euler, genus: watertight ? components - euler / 2 : null, boundaryEdges, nonManifoldEdges, misorientedEdges, nonManifoldVertices: bad, degenerate, watertight, outward: vol > 0, volume: vol, area: area(w), normalAgreement: corners ? agree / corners : null, minAngle: minA, meanMinAngle: sumA / Math.max(1, F) };
}
