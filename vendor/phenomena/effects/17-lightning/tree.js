/** tree.js — a wind-bent, leafless tree as one tube mesh. Pure geometry: returns { positions, normals, uvs (u around, v along; metres), indices }. Needs core/math.js. */
import { V } from '../../core/math.js';

export function deadTree(rng, { height = 7.5, trunk = 0.3, depth = 8, lean = [0.3, 0, 0.05], sides = 8 } = {}) {
  const P = [], N = [], T = [], I = [];
  const ring = (p, d, r, ref, v, n) => { const u = V.norm(V.cross(d, ref)), w = V.cross(u, d), first = P.length / 3; for (let k = 0; k <= n; k++) { const a = k / n * 2 * Math.PI, o = V.add(V.mul(u, Math.cos(a)), V.mul(w, Math.sin(a))); P.push(...V.mad(p, o, r * (n > 5 ? 1 + 0.14 * Math.sin(a * 3 + v * 2.1) + 0.07 * Math.sin(a * 7 - v * 3.7) : 1))); N.push(...o); T.push(k / n, v); } return first; };
  const limb = (p, d, r, len, lvl, v) => {
    const steps = Math.max(3, Math.round(len / (lvl < 3 ? 0.16 : 0.09))), n = lvl < 2 ? sides * 2 : lvl < 4 ? sides : lvl < 6 ? 5 : 3, ref = Math.abs(d[1]) > 0.8 ? [1, 0, 0.2] : [0, 1, 0.1], end = lvl >= depth ? 0.1 : 0.7; let prev = -1; const gnarl = lvl === 0 ? 0.1 : 0.17, kids = [];
    for (let k = 0; k <= steps; k++) {
      const s = k / steps; let q = r * (1 - s * (1 - end)); if (lvl === 0) q *= 1 + 1.3 * Math.exp(-s * 9);
      const f = ring(p, d, q, ref, v + s * len, n); if (prev >= 0) for (let j = 0; j < n; j++) I.push(prev + j, f + j, prev + j + 1, prev + j + 1, f + j, f + j + 1); prev = f;
      if (lvl < depth && k > steps * (lvl ? 0.3 : 0.5) && k < steps && rng() < (lvl ? 0.9 : 1.1) * 2.2 / steps) kids.push([p, d, q, s]);
      if (k < steps) { p = V.mad(p, d, len / steps); const up = lvl < 2 ? 0.05 : lvl > 5 ? -0.012 : 0.02; d = V.norm(V.add(V.add(d, V.mul(rng.sphere(), gnarl)), [lean[0] * 0.06, up + lean[1] * 0.06, lean[2] * 0.06])); }
    }
    if (lvl >= depth || r < 0.0035) return;
    const child = (p0, d0, r0, sp, scale) => { let o = rng.sphere(); o = V.norm(V.sub(o, V.mul(d0, V.dot(o, d0)))); const nd = V.norm(V.add(V.mul(d0, Math.cos(sp)), V.mul(V.add(o, [lean[0] * 0.5, 0, 0]), Math.sin(sp)))); limb(V.mad(p0, d0, -r0 * 0.4), nd, r0 * scale, len * rng.range(0.62, 0.86) * (lvl ? 1 : 0.8), lvl + 1, v + len); };
    const forks = 2; for (let k = 0; k < forks; k++) child(p, d, r * end, rng.range(0.3, 0.75), k ? 0.7 : 0.88); for (const [a, b, c] of kids) child(a, b, c, rng.range(0.6, 1.15), rng.range(0.4, 0.62));
  };
  limb([0, -0.1, 0], V.norm([0.06, 1, 0.02]), trunk, height * 0.3, 0, 0);
  let top = 0; for (let i = 1; i < P.length; i += 3) top = Math.max(top, P[i]); const s = height / top; for (let i = 0; i < P.length; i++) P[i] *= s;
  return { positions: new Float32Array(P), normals: new Float32Array(N), uvs: new Float32Array(T), indices: new Uint32Array(I) };
}
