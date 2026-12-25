/** lib/mesh/sample.js — random points on a surface: particle emitters, fur roots, debris, dew. */

/**
 * `count` area-uniform points on a mesh: one jittered sample per equal slice of the cumulative area, then shuffled, so any prefix is a fair sample too.
 * rng = function returning [0,1) (pass ctx.rng()); otherwise seeded from `seed`. density(p, n, triangle) in 0..1 thins the surface by rejection.
 * @returns {{positions:Float32Array, normals:Float32Array, uvs?:Float32Array, triangles:Uint32Array, bary:Float32Array}}
 */
export function samplePoints(mesh, count, { rng, seed = 1, density } = {}) {
  let s = seed >>> 0; const rnd = rng || (() => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; });
  if (rng && typeof rng() !== 'number') throw new Error('samplePoints: rng must return numbers; in an effect pass { rng: ctx.rng() }');
  const { positions: P, normals: N, uvs: U, indices: I } = mesh, nt = I.length / 3, C = new Float64Array(nt + 1), G = new Float32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3, x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = P[b + 2] - P[a + 2], u = P[c] - P[a], v = P[c + 1] - P[a + 1], w = P[c + 2] - P[a + 2], g = [y * w - z * v, z * u - x * w, x * v - y * u], l = Math.hypot(...g);
    C[t + 1] = C[t] + l; if (l > 0) for (let k = 0; k < 3; k++) G[t * 3 + k] = g[k] / l;
  }
  const out = { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), triangles: new Uint32Array(count), bary: new Float32Array(count * 3) }; if (U) out.uvs = new Float32Array(count * 2); if (!count) return out; if (!(C[nt] > 0)) throw new Error('samplePoints: the mesh has no area');
  const order = Uint32Array.from({ length: count }, (_, i) => i); for (let i = count - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
  for (let i = 0; i < count; i++) for (let tries = 0; ; tries++) {
    const q = (density && tries ? rnd() : (i + rnd()) / count) * C[nt]; let lo = 0, hi = nt; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (C[m] <= q) lo = m; else hi = m; }
    const r = Math.sqrt(rnd()), h = rnd(), B = [1 - r, r * (1 - h), r * h], v = [I[lo * 3], I[lo * 3 + 1], I[lo * 3 + 2]], mix = (A, k, n) => B[0] * A[v[0] * n + k] + B[1] * A[v[1] * n + k] + B[2] * A[v[2] * n + k], p = [0, 1, 2].map((k) => mix(P, k, 3)); let n = N ? [0, 1, 2].map((k) => mix(N, k, 3)) : [...G.subarray(lo * 3, lo * 3 + 3)]; const l = Math.hypot(...n) || 1; n = n.map((x) => x / l);
    if (density && tries < 1000 && rnd() >= density(p, n, lo)) continue;
    const o = order[i]; out.positions.set(p, o * 3); out.normals.set(n, o * 3); out.bary.set(B, o * 3); out.triangles[o] = lo; if (U) { out.uvs[o * 2] = mix(U, 0, 2); out.uvs[o * 2 + 1] = mix(U, 1, 2); } break;
  }
  return out;
}
