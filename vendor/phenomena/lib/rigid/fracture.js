/**
 * lib/rigid/fracture.js — fracture patterns. Everything returns a `Fracture`: convex pieces that exactly tile the container, plus the bonds between them.
 *   voronoi()  general stone/concrete, clustered chunks, splinters (anisotropy), prismatic plates (planar)
 *   glass()    radial + concentric plate pattern around an impact point
 *   bricks()   running-bond masonry
 *   solid()    one unbroken piece          merge()  assemble several fractures and glue touching faces
 */
import { rng as makeRng } from '../../core/math.js';
import { Hull, clipSolid, solidBounds, insideSolid, transformSolid, faceArea, box, tangents, vec } from './convex.js';
const { sub, dot, norm } = vec;

/** In-plane section data of a polygon (list of 3D points, normal n): area, centroid, principal axis u and second moments about u and v = n×u. */
function section(pts, n) {
  const [u, v] = tangents(n), o = pts[0]; let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0; const P = pts.map((p) => { const r = sub(p, o); return [dot(r, u), dot(r, v)]; });
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], c = a[0] * b[1] - b[0] * a[1]; A += c / 2; cx += (a[0] + b[0]) * c / 6; cy += (a[1] + b[1]) * c / 6; xx += (a[0] * a[0] + a[0] * b[0] + b[0] * b[0]) * c / 12; yy += (a[1] * a[1] + a[1] * b[1] + b[1] * b[1]) * c / 12; xy += (a[0] * b[1] + 2 * a[0] * a[1] + 2 * b[0] * b[1] + b[0] * a[1]) * c / 24; }
  if (A < 0) { A = -A; cx = -cx; cy = -cy; xx = -xx; yy = -yy; xy = -xy; } if (!(A > 0)) return null; cx /= A; cy /= A; xx -= A * cx * cx; yy -= A * cy * cy; xy -= A * cx * cy;
  const t = 0.5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(t), s = Math.sin(t), Ix = c * c * xx + 2 * c * s * xy + s * s * yy, Iy = s * s * xx - 2 * c * s * xy + c * c * yy; // spread along principal axes
  return { area: A, centroid: [0, 1, 2].map((k) => o[k] + u[k] * cx + v[k] * cy), axis: [0, 1, 2].map((k) => u[k] * c + v[k] * s), Iu: Iy, Iv: Ix }; // Iu: bending about u uses the spread along v
}

export class Fracture {
  constructor(pieces = [], bonds = [], containers = []) { this.pieces = pieces; this.bonds = bonds; this.containers = containers; }
  get volume() { return this.pieces.reduce((s, p) => s + p.hull.volume, 0); }
  bounds() { const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30]; for (const p of this.pieces) { const b = solidBounds(p.solid); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.lo[k]); hi[k] = Math.max(hi[k], b.hi[k]); } } return { lo, hi }; }
  /** Rigidly moved copy (use before merge()). Rest coordinates, and so textures and noise, move with it. */
  transform(o) { const q = o.rotation || [0, 0, 0, 1]; const pieces = this.pieces.map((p) => piece(transformSolid(p.solid, { position: o.position, rotation: q }), p.cluster, p.part)); const f = new Fracture(pieces, [], this.containers.map((c) => transformSolid(c, { position: o.position, rotation: q }))); const R = (v) => transformSolid({ faces: [{ pts: [[0, 0, 0], v, [0, 0, 0]], tag: 0 }] }, { rotation: q }).faces[0].pts[1], T = o.position || [0, 0, 0]; f.bonds = this.bonds.map((b) => ({ ...b, normal: R(b.normal), axis: R(b.axis), centroid: R(b.centroid).map((x, i) => x + T[i]) })); return f; }
}
const piece = (solid, cluster = 0, part = 0) => { const hull = Hull.fromSolid(solid); return { solid, hull, position: hull.com, cluster, part }; };
const bondOf = (a, b, pts, n, strength) => { const s = section(pts, n); return s && { a, b, normal: n.slice(), strength, ...s }; };

/** Random points inside a convex solid, spread by best-candidate sampling. density(p) in (0,1] makes cells smaller where it is high. */
export function sampleSites(solid, count, rng, { density, relax = 5, planar } = {}) {
  const b = solidBounds(solid), S = [], ax = planar ? 'xyz'.indexOf(planar) : -1; let guard = 0;
  while (S.length < count && guard++ < count * 400) { let best = null, bs = -1;
    for (let k = 0; k < Math.max(1, relax); k++) { let p = null; for (let t = 0; t < 200; t++) { const q = [0, 1, 2].map((i) => b.lo[i] + (b.hi[i] - b.lo[i]) * rng()); if (ax >= 0) q[ax] = (b.lo[ax] + b.hi[ax]) / 2; if (insideSolid(solid, q, 1e-9) && (!density || rng() < density(q))) { p = q; break; } } if (!p) continue;
      let d = 1e30; for (let i = 0; i < S.length; i++) { const s = S[i], x = s[0] - p[0], y = s[1] - p[1], z = s[2] - p[2], l = x * x + y * y + z * z; if (l < d) d = l; } if (density) d *= Math.pow(Math.max(density(p), 1e-3), 2 / 3); if (d > bs) { bs = d; best = p; } }
    if (best) S.push(best); }
  return S;
}

/** Voronoi cells of `sites` restricted to a convex solid. Returns solids (null where a cell is empty), faces tagged with -1 - neighbour. */
export function voronoiCells(solid, sites) {
  const b = solidBounds(solid), ext = [0, 1, 2].map((k) => Math.max(b.hi[k] - b.lo[k], 1e-9)), size = Math.hypot(...ext), eps = size * 1e-9; let h = Math.cbrt(ext[0] * ext[1] * ext[2] / Math.max(1, sites.length / 2)); h = Math.max(h, size / 128);
  const g = ext.map((e) => Math.max(1, Math.ceil(e / h))), cell = new Map(), ci = (p) => [0, 1, 2].map((k) => Math.min(g[k] - 1, Math.max(0, Math.floor((p[k] - b.lo[k]) / h)))), key = (x, y, z) => x + g[0] * (y + g[1] * z);
  sites.forEach((p, i) => { const c = ci(p), k = key(...c); (cell.get(k) || cell.set(k, []).get(k)).push(i); });
  return sites.map((p, i) => {
    let s = solid; const c = ci(p), maxR = Math.max(...g);
    for (let r = 0; r <= maxR && s; r++) { const L = [];
      for (let z = Math.max(0, c[2] - r); z <= Math.min(g[2] - 1, c[2] + r); z++) for (let y = Math.max(0, c[1] - r); y <= Math.min(g[1] - 1, c[1] + r); y++) for (let x = Math.max(0, c[0] - r); x <= Math.min(g[0] - 1, c[0] + r); x++) { if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue; const q = cell.get(key(x, y, z)); if (q) for (const j of q) if (j !== i) { const d = sub(sites[j], p); L.push([dot(d, d), j]); } }
      L.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (const [d2, j] of L) { if (!s) break; if (d2 < eps * eps) continue; const q = sites[j], l = Math.sqrt(d2), n = [(q[0] - p[0]) / l, (q[1] - p[1]) / l, (q[2] - p[2]) / l]; s = clipSolid(s, n, dot(n, p) + l / 2, -1 - j, eps); }
      if (s) { let R = 0; for (const f of s.faces) for (const v of f.pts) R = Math.max(R, (v[0] - p[0]) ** 2 + (v[1] - p[1]) ** 2 + (v[2] - p[2]) ** 2); if (r * h > 2 * Math.sqrt(R)) break; }
    }
    return s;
  });
}

/**
 * Voronoi fracture. `container`: convex solid, or an array of convex solids that touch (concave shapes, walls with windows).
 * opts: count | sites, seed | rng, density(p) 0..1, relax (1 = clumpy random, 5+ = even), planar 'x'|'y'|'z' (prismatic cells through a plate),
 *       anisotropy [x,y,z] (cells stretched along large values: splinters), clusters (number of chunk groups), clusterBond (strength multiplier inside a chunk),
 */
export function voronoi(container, o = {}) {
  const parts = Array.isArray(container) ? container : [container], rng = o.rng || makeRng(o.seed ?? 1), vol = parts.map((p) => Hull.fromSolid(p).volume), tot = vol.reduce((a, b) => a + b, 0), an = o.anisotropy || [1, 1, 1], inv = an.map((x) => 1 / x), list = [];
  let left = o.sites ? o.sites.length : o.count ?? 100;
  parts.forEach((S, pi) => {
    const s = transformSolid(S, { scale: inv }), n = pi === parts.length - 1 && !o.sites ? Math.max(1, left) : Math.max(1, Math.round((o.count ?? 100) * vol[pi] / tot)); left -= n;
    const den = o.density && ((p) => o.density([p[0] * an[0], p[1] * an[1], p[2] * an[2]]));
    const sites = o.sites ? o.sites.filter((p) => insideSolid(S, p)).map((p) => p.map((x, k) => x * inv[k])) : sampleSites(s, n, rng, { density: den, relax: o.relax ?? 5, planar: o.planar });
    const cells = voronoiCells(s, sites), f = new Fracture([], [], [S]), map = new Int32Array(sites.length).fill(-1);
    cells.forEach((c, i) => { if (!c) return; const w = an.every((x) => x === 1) ? c : transformSolid(c, { scale: an }); map[i] = f.pieces.length; f.pieces.push(piece(w, 0, pi)); });
    f.pieces.forEach((p, i) => { for (const q of p.solid.faces) if (q.tag < 0) { const j = map[-1 - q.tag]; q.tag = j < 0 ? -1e6 : -1 - j; if (j > i && faceArea(q) > 1e-6 * p.hull.radius ** 2) { const b = bondOf(i, j, q.pts, q.n, 1); if (b) f.bonds.push(b); } } for (let k = 0; k < p.hull.tags.length; k++) p.hull.tags[k] = p.solid.faces[k]?.tag ?? p.hull.tags[k]; });
    list.push(f);
  });
  const out = list.length === 1 ? list[0] : merge(list); if (o.clusters) cluster(out, o.clusters, { rng, strength: o.clusterBond ?? 4 }); return out;
}

/** Group pieces into chunks: bonds inside a chunk are `strength` times stronger, so the solid first breaks into chunks and the chunks crumble later. */
export function cluster(frac, count, { rng, seed = 1, strength = 4, noise = 0.35 } = {}) {
  rng ||= makeRng(seed); const P = frac.pieces, C = []; while (C.length < Math.min(count, P.length)) { let best = 0, bs = -1; for (let k = 0; k < 6; k++) { const i = rng.int(P.length); let d = 1e30; for (const c of C) d = Math.min(d, Math.hypot(...sub(P[i].position, c))); if (d > bs) { bs = d; best = i; } } C.push(P[best].position); }
  for (const p of P) { let bd = 1e30; C.forEach((c, i) => { const d = Math.hypot(...sub(p.position, c)) * (1 + noise * (rng() - 0.5)); if (d < bd) { bd = d; p.cluster = i; } }); }
  for (const b of frac.bonds) b.strength = P[b.a].cluster === P[b.b].cluster ? strength : 1; return frac;
}

/** Cut a solid by a plane; returns [n·x <= d side, other side] (either may be null). */
export const splitSolid = (s, n, d, eps = 1e-9) => [clipSolid(s, n, d, -1, eps), clipSolid(s, n.map((x) => -x), -d, -1, eps)];

/**
 * Annealed-glass plate fracture: straight radial cracks from `impact`, broken concentric cracks between them, branching outwards.
 * plate: any convex solid whose thickness is along z (box, prism). opts: impact [x,y], radials, inner (radius of the crushed core), growth (ring spacing ratio),
 * maxShard (m), concentric 0..1 (probability that a concentric crack exists), jitter 0..1, seed.
 */
export function glass(plate, o = {}) {
  const rng = o.rng || makeRng(o.seed ?? 1), b = solidBounds(plate), size = Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]), [ix, iy] = o.impact || [0, 0], N = o.radials ?? 18, r0 = o.inner ?? size * 0.02, J = o.jitter ?? 0.5, maxS = o.maxShard ?? size * 0.16, conc = o.concentric ?? 0.75, out = [];
  const line = (s, x, y, a) => splitSolid(s, [Math.sin(a), -Math.cos(a), 0], Math.sin(a) * x - Math.cos(a) * y); // [left of direction a, right]
  const th = []; for (let i = 0; i < N; i++) th.push((i + J * 0.8 * (rng() - 0.5)) / N * 2 * Math.PI);
  const extent = (s, a) => { let lo = 1e30, hi = -1e30, wl = 1e30, wh = -1e30; for (const f of s.faces) for (const p of f.pts) { const x = p[0] - ix, y = p[1] - iy, r = x * Math.cos(a) + y * Math.sin(a), w = -x * Math.sin(a) + y * Math.cos(a); lo = Math.min(lo, r); hi = Math.max(hi, r); wl = Math.min(wl, w); wh = Math.max(wh, w); } return { lo, hi, wl, wh }; };
  const finish = (s, a, depth) => { if (!s) return; const e = extent(s, a), w = e.wh - e.wl, l = e.hi - e.lo;
    if (depth < 7 && w > Math.max(maxS * (0.45 + 0.4 * rng()), 2.2 * r0) && w > l * 0.42) { const t = 0.5 + 0.24 * J * (rng() - 0.5), m = e.wl + w * t, q = line(s, ix + Math.cos(a) * e.lo - Math.sin(a) * m, iy + Math.sin(a) * e.lo + Math.cos(a) * m, a + 0.25 * J * (rng() - 0.5)); finish(q[0], a, depth + 1); finish(q[1], a, depth + 1); return; }
    if (depth < 7 && l > maxS * (1.5 + 1.3 * rng())) { const m = e.lo + l * (0.38 + 0.24 * rng()), t = a + Math.PI / 2 + 0.7 * J * (rng() - 0.5), q = line(s, ix + Math.cos(a) * m, iy + Math.sin(a) * m, t); finish(q[0], a, depth + 1); finish(q[1], a, depth + 1); return; }
    out.push(s); };
  for (let i = 0; i < N; i++) { const a0 = th[i], a1 = i + 1 < N ? th[i + 1] : th[0] + 2 * Math.PI, am = (a0 + a1) / 2; let s = line(plate, ix, iy, a0)[0]; s = s && line(s, ix, iy, a1)[1]; if (!s) continue;
    let r = r0 * (0.75 + 0.5 * rng()); const g = o.growth ?? 1.55;
    while (s && r < size) { const e = extent(s, am); if (r >= e.hi * 0.94) break; const k = 1 + 0.22 * J * (rng() - 0.5) * 2, ra = r * k, rb = r / k; if (r < r0 * 1.5 || rng() < conc) { const pa = [ix + ra * Math.cos(a0), iy + ra * Math.sin(a0)], pb = [ix + rb * Math.cos(a1), iy + rb * Math.sin(a1)], t = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]); const q = line(s, pa[0], pa[1], t); finish(q[0], am, 0); s = q[1]; } r *= g * (1 + 0.4 * J * (rng() - 0.5)); }
    finish(s, am, 0); }
  const f = new Fracture(out.map((s) => piece(s)), [], [plate]); return autoBond(f, { gap: size * 1e-5 });
}

/** Running-bond masonry panel in the xy plane, centred on x and z, standing on y = 0. brick = [length, height, depth]; joint = mortar gap (visual only when bonded). */
export function bricks({ size, brick = [0.215, 0.065, 0.1025], joint = 0.008, jitter = 0, seed = 1, skip } = {}) {
  const rng = makeRng(seed), [L, H, D] = brick, rows = Math.max(1, Math.round(size[1] / (H + joint))), cols = Math.max(1, Math.round(size[0] / (L + joint))), layers = Math.max(1, Math.round((size[2] ?? D) / (D + joint))), W = cols * (L + joint) - joint, T = layers * (D + joint) - joint, f = new Fracture();
  for (let r = 0; r < rows; r++) for (let z = 0; z < layers; z++) { const odd = (r + z) % 2; let x = -W / 2; while (x < W / 2 - 1e-6) { let l = odd && x === -W / 2 ? (L - joint) / 2 : L; l = Math.min(l, W / 2 - x); const c = [x + l / 2, r * (H + joint) + H / 2, -T / 2 + D / 2 + z * (D + joint)]; if (l > H * 0.4 && !skip?.(c)) { const j = () => 1 - jitter * rng(); f.pieces.push(piece(box([l * j(), H, D * j()], c), 0, 0)); } x += l + joint; } }
  f.containers = f.pieces.map((p) => p.solid); return autoBond(f, { gap: joint * 1.6 + jitter * L });
}
/** A single unbroken piece. */
export const solid = (s) => new Fracture([piece(s)], [], [s]);

/** Concatenate fractures; faces of different fractures that touch (within `gap`) are bonded with the given strength multiplier. */
export function merge(list, { bond = true, gap, strength = 1 } = {}) {
  const f = new Fracture(); let cl = 0; const src = []; list.forEach((x, i) => { const o = f.pieces.length; let m = 0; for (const p of x.pieces) { const s = { faces: p.solid.faces.map((q) => ({ ...q, tag: q.tag < 0 && q.tag > -1e6 ? q.tag - o : q.tag })) }; f.pieces.push({ ...p, solid: s, cluster: p.cluster + cl, part: i }); m = Math.max(m, p.cluster); src.push(i); } cl += m + 1; for (const b of x.bonds) f.bonds.push({ ...b, a: b.a + o, b: b.b + o }); f.containers.push(...x.containers); });
  if (bond) { const b = f.bounds(); autoBond(f, { gap: gap ?? 1e-4 * Math.hypot(...sub(b.hi, b.lo)), strength, filter: (i, j) => src[i] !== src[j] }); } return f;
}

/** Find touching anti-parallel faces and append bonds for them. filter(i, j) limits the pairs tested. */
export function autoBond(f, { gap = 1e-4, strength = 1, filter, minArea } = {}) {
  const P = f.pieces, B = P.map((p) => solidBounds(p.solid)), ord = P.map((_, i) => i).sort((a, b) => B[a].lo[0] - B[b].lo[0] || a - b), found = [];
  for (let s = 0; s < ord.length; s++) { const i0 = ord[s]; for (let t = s + 1; t < ord.length; t++) { const j0 = ord[t]; if (B[j0].lo[0] > B[i0].hi[0] + gap) break; if (B[j0].lo[1] > B[i0].hi[1] + gap || B[i0].lo[1] > B[j0].hi[1] + gap || B[j0].lo[2] > B[i0].hi[2] + gap || B[i0].lo[2] > B[j0].hi[2] + gap) continue; const i = Math.min(i0, j0), j = Math.max(i0, j0); if (!filter || filter(i, j)) found.push([i, j]); } }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [i, j] of found) for (const p of P[i].solid.faces) for (const q of P[j].solid.faces) {
    if (dot(p.n, q.n) > -0.9995 || Math.abs(p.d + q.d) > gap) continue; // clip q's loop by the side planes of p
    let L = q.pts; for (let k = 0; k < p.pts.length && L.length; k++) { const a = p.pts[k], b = p.pts[(k + 1) % p.pts.length], e = norm(sub(b, a)), n = vec.cross(e, p.n), d = dot(n, a), o = []; for (let m = 0; m < L.length; m++) { const u = L[m], v = L[(m + 1) % L.length], su = dot(n, u) - d, sv = dot(n, v) - d; if (su <= 0) o.push(u); if ((su < 0 && sv > 0) || (su > 0 && sv < 0)) { const w = su / (su - sv); o.push([u[0] + (v[0] - u[0]) * w, u[1] + (v[1] - u[1]) * w, u[2] + (v[2] - u[2]) * w]); } } L = o; }
    if (L.length < 3) continue; const b = bondOf(i, j, L, p.n, strength); if (b && b.area > (minArea ?? 1e-5 * P[i].hull.radius * P[j].hull.radius)) f.bonds.push(b);
  }
  return f;
}
