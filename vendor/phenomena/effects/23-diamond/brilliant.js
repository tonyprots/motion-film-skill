/**
 * brilliant.js — a round brilliant cut as a convex solid (57 facet planes + a cylindrical girdle) and the WGSL that traces light through it.
 * A ray inside a convex solid never splits into more than one interior ray: what leaves at a bounce cannot come back. The whole infinite
 * tree of reflections is therefore a single loop, summed exactly, with no random choice and so no noise. Standalone (needs core/math.js).
 */
import { V, rng } from '../../core/math.js';

/** Facet planes [nx,ny,nz,w] with outward normals, inside = dot(n,p) < w. Girdle radius 1, crown up (+Y), girdle centred on y = 0. Angles in degrees. */
export function brilliant({ crown = 34.5, pavilion = 40.75, table = 0.57, star = 0.52, lower = 0.78, girdle = 0.045, culet = 0.006, symmetry = 0.12, seed = 1 } = {}) {
  const D = Math.PI / 180, r = rng(seed), out = [], at = (rad, a, y) => [rad * Math.sin(a * D), y, rad * Math.cos(a * D)], g = girdle / 2, C = Math.cos(22.5 * D), tc = Math.tan(crown * D), tp = Math.tan(pavilion * D);
  const top = g + (1 - table) * tc, depth = g + tp;
  // Real cutting is never perfect: every facet is off by about a tenth of a degree, which breaks up the mechanical regularity of the flashes.
  const add = (a, b, c, wobble = 1) => {
    let n = V.norm(V.cross(V.sub(b, a), V.sub(c, a))); const m = V.mul(V.add(V.add(a, b), c), 1 / 3); if (V.dot(n, m) < 0) n = V.mul(n, -1);
    n = V.norm(V.add(n, [r.gauss() * symmetry * D * wobble, r.gauss() * symmetry * D * wobble, r.gauss() * symmetry * D * wobble])); out.push([...n, V.dot(n, m)]);
  };
  out.push([0, 1, 0, top]);
  const rs = table * C + star * (1 - table * C), hs = top - (rs * C - table) * tc, rl = 1 - lower, hl = -depth + rl * C * tp;
  for (let k = 0; k < 8; k++) {
    const a = k * 45, kite = (y) => at(1, a, y), side = V.cross([0, 1, 0], at(1, a, 0));
    add(kite(g), at(table, a, top), V.add(kite(g), side));                                       // bezel
    add(at(table, a, top), at(table, a + 45, top), at(rs, a + 22.5, hs));                        // star
    add(kite(-g), [0, -depth, 0], V.add(kite(-g), side), 0.4);                                   // pavilion main
    for (const s of [0, 1]) { const m = a + 22.5, e = a + 45 * s; add(at(rs, m, hs), at(1, e, g), at(1, m, g)); add(at(rl, m, hl), at(1, e, -g), at(1, m, -g)); } // upper and lower halves
  }
  out.push([0, -1, 0, depth - culet]);
  return { planes: out, top, depth: depth - culet };
}

/** Uniform fields shared by everything that traces the stone; `gem` is the WGSL variable name. */
export const GEM_PLANES = 58, GEM_FIELDS = { planes: `vec4f[${GEM_PLANES}]`, ax: 'vec3f', bevel: 'f32', ay: 'vec3f', fire: 'f32', az: 'vec3f', bounces: 'i32', pos: 'vec3f', gpad: 'f32' };
/** Pose uniforms from a rotation given as the three world-space axes of the stone. */
export const gemPose = (Q, q, pos) => ({ ax: Q.rot(q, [1, 0, 0]), ay: Q.rot(q, [0, 1, 0]), az: Q.rot(q, [0, 0, 1]), pos });

/** Needs a `gem` uniform holding GEM_FIELDS and #include <spectral>, <pbr>. */
export const gemWgsl = /* wgsl */`
struct GemHit { t: f32, n: vec3f, id: i32 }
fn gemLocal(p: vec3f) -> vec3f { let q = p - gem.pos; return vec3f(dot(q, gem.ax), dot(q, gem.ay), dot(q, gem.az)); }
fn gemLocalDir(d: vec3f) -> vec3f { return vec3f(dot(d, gem.ax), dot(d, gem.ay), dot(d, gem.az)); }
fn gemWorldDir(d: vec3f) -> vec3f { return gem.ax * d.x + gem.ay * d.y + gem.az * d.z; }
fn gemWorld(p: vec3f) -> vec3f { return gemWorldDir(p) + gem.pos; }
// Next wall from a point inside.
fn gemExit(o: vec3f, d: vec3f) -> GemHit {
  var h = GemHit(1e9, vec3f(0.0, 1.0, 0.0), -1);
  for (var i = 0; i < ${GEM_PLANES}; i++) { let p = gem.planes[i]; let c = dot(p.xyz, d); if (c > 1e-6) { let t = (p.w - dot(p.xyz, o)) / c; if (t < h.t) { h.t = t; h.id = i; } } }
  if (h.id >= 0) { h.n = gem.planes[h.id].xyz; }
  let a = dot(d.xz, d.xz); if (a > 1e-9) { let b = dot(o.xz, d.xz); let k = b * b - a * (dot(o.xz, o.xz) - 1.0); let t = (-b + sqrt(max(k, 0.0))) / a; if (t < h.t) { let q = o + d * t; h = GemHit(t, normalize(vec3f(q.x, 0.0, q.z)), 99); } }
  h.t = max(h.t, 0.0); return h;
}
// First wall from outside; t < 0 is a miss.
fn gemEnter(o: vec3f, d: vec3f) -> GemHit {
  let miss = GemHit(-1.0, vec3f(0.0), -1); let b0 = dot(o, d); if (dot(o, o) - b0 * b0 > 1.05 || b0 > 1.0) { return miss; }
  var t0 = -1e9; var t1 = 1e9; var id = -1;
  let a = dot(d.xz, d.xz); if (a > 1e-9) { let b = dot(o.xz, d.xz); let k = b * b - a * (dot(o.xz, o.xz) - 1.0); if (k <= 0.0) { return miss; } t0 = (-b - sqrt(k)) / a; t1 = (-b + sqrt(k)) / a; id = 99; } else if (dot(o.xz, o.xz) > 1.0) { return miss; }
  for (var i = 0; i < ${GEM_PLANES}; i++) { let p = gem.planes[i]; let c = dot(p.xyz, d); let e = p.w - dot(p.xyz, o); if (abs(c) < 1e-7) { if (e < 0.0) { return miss; } continue; } let t = e / c; if (c < 0.0) { if (t > t0) { t0 = t; id = i; } } else { t1 = min(t1, t); } if (t0 >= t1) { return miss; } }
  if (t0 < 0.0) { return miss; } let q = o + d * t0; return GemHit(t0, select(normalize(vec3f(q.x, 0.0, q.z)), gem.planes[min(max(id, 0), ${GEM_PLANES - 1})].xyz, id < 99), id);
}
// Polished edges are not infinitely sharp: bend the normal towards the neighbouring facet inside a hair-thin bevel.
fn gemBevel(p: vec3f, h: GemHit) -> vec3f { var n = h.n; for (var i = 0; i < ${GEM_PLANES}; i++) { if (i == h.id) { continue; } let q = gem.planes[i]; let s = (q.w - dot(q.xyz, p)) / max(gem.bevel, 1e-6); if (s < 1.0) { n += q.xyz * pow(1.0 - max(s, 0.0), 2.0); } } return normalize(n); }
fn gemIor(w: f32) -> f32 { return 2.4170 + (iorDiamond(w) - 2.4170) * gem.fire; } // Sellmeier; fire = 1 is real diamond
`;
