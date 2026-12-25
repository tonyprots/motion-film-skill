/** fence.js — a line of old, leaning posts with sagging wire, as one tube mesh in the layout of tree.js ({ positions, normals, uvs, indices }). u is offset by 16 so a shader can tell it from other wood. Needs core/math.js. */
import { V } from '../../core/math.js';

/** @param path (k) => [x, z] position of post k   @param o.origin subtracted from every position, so the mesh can share the transform of another one */
export function postFence(rng, path, { count = 24, height = 1.25, radius = 0.075, wire = 0.005, origin = [0, 0, 0] } = {}) {
  const P = [], N = [], T = [], I = [];
  const tube = (pts, rad, n) => { let prev = -1; pts.forEach((p, i) => {
    const d = V.norm(V.sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)])), u = V.norm(V.cross(d, Math.abs(d[1]) > 0.8 ? [1, 0, 0.2] : [0, 1, 0.1])), w = V.cross(u, d), first = P.length / 3;
    for (let k = 0; k <= n; k++) { const a = k / n * 2 * Math.PI, o = V.add(V.mul(u, Math.cos(a)), V.mul(w, Math.sin(a))); P.push(...V.sub(V.mad(p, o, rad(i) * (n > 5 ? 1 + 0.12 * Math.sin(a * 2 + i) + 0.07 * Math.sin(a * 5) : 1)), origin)); N.push(...o); T.push(16 + k / n, i * 0.1); }
    if (prev >= 0) for (let j = 0; j < n; j++) I.push(prev + j, first + j, prev + j + 1, prev + j + 1, first + j, first + j + 1); prev = first; }); };
  const posts = Array.from({ length: count }, (_, k) => { const [x, z] = path(k), h = height * rng.range(0.78, 1.12), lean = [rng.gauss() * 0.09, 0, rng.gauss() * 0.09], r = radius * rng.range(0.75, 1.2), at = (s) => V.add([x, -0.1, z], V.mul([lean[0] + 0.03 * Math.sin(s * 5 + k), 1, lean[2]], s * (h + 0.1)));
    const pts = Array.from({ length: 11 }, (_, i) => at(i / 10)); pts.push(at(1.004)); tube(pts, (i) => (i > 10 ? 0.001 : r * (1.12 - 0.022 * i)), 11); return at; });
  for (let k = 1; k < count; k++) for (const s of [0.55, 0.9]) { const a = posts[k - 1](s), b = posts[k](s), slack = rng() < 0.18 ? 0.35 : rng.range(0.03, 0.1); tube(Array.from({ length: 13 }, (_, i) => { const f = i / 12, p = V.lerp(a, b, f); p[1] -= slack * 4 * f * (1 - f); return p; }), () => wire, 4); }
  return { positions: new Float32Array(P), normals: new Float32Array(N), uvs: new Float32Array(T), indices: new Uint32Array(I) };
}

/** Joins meshes that share the layout above. */
export function joinMeshes(...m) {
  const cat = (A, key) => { const out = new A(m.reduce((s, g) => s + g[key].length, 0)); let o = 0; for (const g of m) { out.set(g[key], o); o += g[key].length; } return out; };
  const indices = cat(Uint32Array, 'indices'); let o = 0, base = 0; for (const g of m) { for (let i = 0; i < g.indices.length; i++) indices[o + i] += base; o += g.indices.length; base += g.positions.length / 3; }
  return { positions: cat(Float32Array, 'positions'), normals: cat(Float32Array, 'normals'), uvs: cat(Float32Array, 'uvs'), indices };
}
