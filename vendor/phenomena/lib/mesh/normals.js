/** lib/mesh/normals.js — vertex normals (angle weighted), crease splitting, tangents. */
import { positionGroups, bounds } from './topology.js';

const faceData = (P, I) => { // unit face normals + corner angles
  const F = I.length / 3, N = new Float64Array(F * 3), A = new Float64Array(I.length);
  for (let f = 0; f < F; f++) {
    const q = [I[f * 3] * 3, I[f * 3 + 1] * 3, I[f * 3 + 2] * 3], e = [0, 1, 2].map((k) => { const a = q[k], b = q[(k + 1) % 3], x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = P[b + 2] - P[a + 2], l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; });
    for (let k = 0; k < 3; k++) { const u = e[k], v = e[(k + 2) % 3]; A[f * 3 + k] = Math.acos(Math.max(-1, Math.min(1, -(u[0] * v[0] + u[1] * v[1] + u[2] * v[2])))); }
    const u = e[0], v = e[2], x = -(u[1] * v[2] - u[2] * v[1]), y = -(u[2] * v[0] - u[0] * v[2]), z = -(u[0] * v[1] - u[1] * v[0]), l = Math.hypot(x, y, z); if (l > 1e-12) { N[f * 3] = x / l; N[f * 3 + 1] = y / l; N[f * 3 + 2] = z / l; }
  } return { N, A };
};
const setN = (o, i, x, y, z) => { const l = Math.hypot(x, y, z); if (l > 1e-20) { o[i] = x / l; o[i + 1] = y / l; o[i + 2] = z / l; } else o[i + 1] = 1; };

/** Angle-weighted smooth normals (Thürmer & Wüthrich 1998). Coincident vertices (uv seams) are averaged together. Sets and returns mesh. */
export function smoothNormals(mesh) {
  const { positions: P, indices: I } = mesh, { remap, count } = positionGroups(P, bounds(mesh).diagonal * 1e-6), { N, A } = faceData(P, I), S = new Float64Array(count * 3);
  for (let i = 0; i < I.length; i++) { const v = remap[I[i]] * 3, f = ((i / 3) | 0) * 3; for (let k = 0; k < 3; k++) S[v + k] += A[i] * N[f + k]; }
  const o = new Float32Array(P.length); for (let v = 0; v < remap.length; v++) { const s = remap[v] * 3; setN(o, v * 3, S[s], S[s + 1], S[s + 2]); } mesh.normals = o; return mesh;
}

/** Normals that stay smooth below `angle` degrees and split into hard edges above it. Returns a new mesh with duplicated vertices (uvs kept). */
export function creaseNormals(mesh, angle = 35) {
  const { positions: P, indices: I, uvs: U } = mesh, { remap, count } = positionGroups(P, bounds(mesh).diagonal * 1e-6), { N, A } = faceData(P, I), cs = Math.cos(angle * Math.PI / 180);
  const off = new Uint32Array(count + 1); for (let i = 0; i < I.length; i++) off[remap[I[i]] + 1]++; for (let v = 0; v < count; v++) off[v + 1] += off[v];
  const at = off.slice(), corner = new Uint32Array(I.length); for (let i = 0; i < I.length; i++) corner[at[remap[I[i]]]++] = i;
  const pos = [], nor = [], uv = [], ind = new Uint32Array(I.length), slots = new Map();
  for (let i = 0; i < I.length; i++) {
    const v = remap[I[i]], f = ((i / 3) | 0) * 3; let x = 0, y = 0, z = 0;
    for (let j = off[v]; j < off[v + 1]; j++) { const c = corner[j], g = ((c / 3) | 0) * 3; if (N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2] >= cs - 1e-9) { x += A[c] * N[g]; y += A[c] * N[g + 1]; z += A[c] * N[g + 2]; } }
    let l = Math.hypot(x, y, z); if (l < 1e-12) { /* zero-area face: use the whole fan */ x = y = z = 0; for (let j = off[v]; j < off[v + 1]; j++) { const c = corner[j], g = ((c / 3) | 0) * 3; x += A[c] * N[g]; y += A[c] * N[g + 1]; z += A[c] * N[g + 2]; } l = Math.hypot(x, y, z); if (l < 1e-12) { y = l = 1; x = z = 0; } } x /= l; y /= l; z /= l; const k = I[i] + ':' + Math.round(x * 2e4) + ',' + Math.round(y * 2e4) + ',' + Math.round(z * 2e4); let s = slots.get(k);
    if (s === undefined) { s = pos.length / 3; slots.set(k, s); const p = I[i] * 3; pos.push(P[p], P[p + 1], P[p + 2]); nor.push(x, y, z); if (U) uv.push(U[I[i] * 2], U[I[i] * 2 + 1]); } ind[i] = s;
  }
  const o = { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: ind }; if (U) o.uvs = Float32Array.from(uv); return o;
}
/** Hard-edged faceted look: every triangle gets its own three vertices. */
export function flatNormals(mesh) {
  const { positions: P, indices: I, uvs: U } = mesh, { N } = faceData(P, I), o = { positions: new Float32Array(I.length * 3), normals: new Float32Array(I.length * 3), indices: new Uint32Array(I.length) }; if (U) o.uvs = new Float32Array(I.length * 2);
  for (let i = 0; i < I.length; i++) { for (let k = 0; k < 3; k++) { o.positions[i * 3 + k] = P[I[i] * 3 + k]; o.normals[i * 3 + k] = N[((i / 3) | 0) * 3 + k]; } if (U) { o.uvs[i * 2] = U[I[i] * 2]; o.uvs[i * 2 + 1] = U[I[i] * 2 + 1]; } o.indices[i] = i; } return o;
}

/** Per-vertex tangents from uvs, Gram-Schmidt against the normal. mesh.tangents = Float32Array(xyzw); bitangent = cross(n, t.xyz) * t.w. */
export function tangents(mesh) {
  const { positions: P, normals: N, uvs: U, indices: I } = mesh; if (!U || !N) throw new Error('tangents() needs uvs and normals'); const n = P.length / 3, T = new Float64Array(n * 3), B = new Float64Array(n * 3);
  for (let i = 0; i < I.length; i += 3) {
    const [a, b, c] = [I[i], I[i + 1], I[i + 2]], e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]), g = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]), du = U[b * 2] - U[a * 2], dv = U[b * 2 + 1] - U[a * 2 + 1], eu = U[c * 2] - U[a * 2], ev = U[c * 2 + 1] - U[a * 2 + 1], r = du * ev - eu * dv; if (Math.abs(r) < 1e-20) continue;
    const s = Math.sign(r); for (const v of [a, b, c]) for (let k = 0; k < 3; k++) { T[v * 3 + k] += s * (e[k] * ev - g[k] * dv); B[v * 3 + k] += s * (g[k] * du - e[k] * eu); } // area weighted
  }
  const o = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const m = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], t = [T[v * 3], T[v * 3 + 1], T[v * 3 + 2]], d = m[0] * t[0] + m[1] * t[1] + m[2] * t[2]; let q = t.map((x, k) => x - m[k] * d), l = Math.hypot(...q);
    if (l < 1e-12) { q = Math.abs(m[1]) < 0.9 ? [m[2], 0, -m[0]] : [0, -m[2], m[1]]; l = Math.hypot(...q); } q = q.map((x) => x / l); const b = [m[1] * q[2] - m[2] * q[1], m[2] * q[0] - m[0] * q[2], m[0] * q[1] - m[1] * q[0]];
    o.set([...q, b[0] * B[v * 3] + b[1] * B[v * 3 + 1] + b[2] * B[v * 3 + 2] < 0 ? -1 : 1], v * 4);
  } mesh.tangents = o; return mesh;
}
