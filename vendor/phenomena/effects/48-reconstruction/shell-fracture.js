/**
 * shell-fracture.js — breaks any thin parametric shell into sherds and describes the network of cracks. CPU only, no scene knowledge.
 *
 * Brittle shells break hierarchically: a crack runs until it meets an older crack, so junctions are T-shaped and sherds have three to five sides
 * (Voronoi cells do not look like broken pottery). Here the largest remaining piece is split again and again by a rough surface through it;
 * triangles are clipped exactly along that surface, so both sides of a crack share the same vertices.
 */
import { noise3, fbm3 } from '../../lib/mesh/deform.js';
import { rng as makeRng, V } from '../../core/math.js';

export const KIND = { outer: 0, inner: 1, broken: 2, rim: 3 };
const TAU = Math.PI * 2;

/** Lattice of vertices { a, s, p, n, w }, periodic in a. Row 0 may be a pole. */
function lattice(surface, nA, nS) {
  const verts = [], tris = [], pole = Math.hypot(surface.point(0, 0).p[0], surface.point(0, 0).p[2]) < 1e-6, id = (i, j) => pole ? (j === 0 ? 0 : 1 + (j - 1) * nA + (i % nA)) : j * nA + (i % nA);
  for (let j = 0; j <= nS; j++) for (let i = 0; i < (pole && j === 0 ? 1 : nA); i++) { const a = i / nA * TAU, s = j / nS * surface.length, q = surface.point(a, s); verts.push({ a, s, p: q.p, n: q.n, w: q.w }); }
  for (let j = 0; j < nS; j++) for (let i = 0; i < nA; i++) { const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1); if (a !== b) tris.push(a, b, c); tris.push(a, c, d); }
  return { verts, tris };
}
const triArea = (a, b, c) => 0.5 * V.len(V.cross(V.sub(b, a), V.sub(c, a)));

function describe(verts, tris) {
  let A = 0; const c = [0, 0, 0], n = [0, 0, 0]; const M = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < tris.length; i += 3) { const p = verts[tris[i]], q = verts[tris[i + 1]], r = verts[tris[i + 2]], k = triArea(p.p, q.p, r.p); A += k; for (let j = 0; j < 3; j++) { c[j] += k * (p.p[j] + q.p[j] + r.p[j]) / 3; n[j] += k * p.n[j]; } }
  for (let j = 0; j < 3; j++) c[j] /= A || 1; for (let i = 0; i < tris.length; i += 3) { const p = verts[tris[i]].p, d = V.sub(p, c); M[0] += d[0] * d[0]; M[1] += d[1] * d[1]; M[2] += d[2] * d[2]; M[3] += d[0] * d[1]; M[4] += d[0] * d[2]; M[5] += d[1] * d[2]; }
  let ax = [0.3, 0.9, 0.2]; for (let i = 0; i < 24; i++) ax = V.norm([M[0] * ax[0] + M[3] * ax[1] + M[4] * ax[2], M[3] * ax[0] + M[1] * ax[1] + M[5] * ax[2], M[4] * ax[0] + M[5] * ax[1] + M[2] * ax[2]]);
  return { area: A, center: c, normal: V.len(n) > 0.35 * A ? V.norm(n) : null, axis: ax };
}

/**
 * surface: { length, point(a, s) -> { p, n, w } } (outer point, outward normal, wall thickness; a is periodic).
 * opts: count, seed, nA, nS (lattice), density(p) > 0 (larger = smaller sherds), rough (m, amplitude of crack waviness).
 */
export function fractureShell(surface, { count = 120, seed = 1, nA = 640, nS = 480, density = () => 1, rough = 0.006, minArea = 2.5e-5 } = {}) {
  const rnd = makeRng(seed), { verts, tris } = lattice(surface, nA, nS), cuts = []; let pieces = [{ tris, k: 1, ...describe(verts, tris) }]; const luck = () => 0.16 + rnd() ** 2.2; // uneven priorities give big and small sherds
  for (let guard = 0; pieces.length < count && guard < count * 4; guard++) {
    let bi = 0, bs = -1; pieces.forEach((p, i) => { const k = p.done ? 0 : p.area * p.k * density(p.center); if (k > bs) { bs = k; bi = i; } }); const P = pieces[bi];
    // splitting surface: across the long axis, roughly perpendicular to the wall, jittered, with fractal waviness
    const size = Math.sqrt(P.area), ref = P.normal || V.norm([rnd() - 0.5, 0.3, rnd() - 0.5]); let ax = V.norm(V.mad(P.axis, ref, -V.dot(P.axis, ref))); const j = (rnd() - 0.5) * 1.5; ax = V.norm(V.add(V.mul(ax, Math.cos(j)), V.mul(V.cross(ref, ax), Math.sin(j))));
    const c = V.mad(P.center, ax, (rnd() - 0.5) * 0.34 * size), o = rnd() * 90, A = Math.min(rough, size * 0.12), lo = 9 + 6 * rnd();
    const f = (p) => { const x = p[0] + o, y = p[1] + o * 0.7, z = p[2] - o; return V.dot(ax, V.sub(p, c)) + 1.9 * A * noise3(x * lo, y * lo, z * lo) + 0.55 * A * noise3(x * 47, y * 47, z * 47) + 0.17 * A * fbm3(x * 190, y * 190, z * 190, 2); };
    const F = new Map(), val = (v) => { let k = F.get(v); if (k === undefined) { k = f(verts[v].p); if (Math.abs(k) < 1e-7) k = 1e-7; F.set(v, k); } return k; }, mid = new Map(), segs = [], side = [[], []];
    const split = (a, b) => { const key = a < b ? a * 16777216 + b : b * 16777216 + a; let m = mid.get(key); if (m !== undefined) return m; const p = verts[a], q = verts[b], t = val(a) / (val(a) - val(b)), da = q.a - p.a, qa = Math.abs(da) > Math.PI ? q.a - Math.sign(da) * TAU : q.a, L = (x, y) => x + (y - x) * t; verts.push({ a: (L(p.a, qa) + TAU) % TAU, s: L(p.s, q.s), p: V.lerp(p.p, q.p, t), n: V.norm(V.lerp(p.n, q.n, t)), w: L(p.w, q.w) }); mid.set(key, m = verts.length - 1); return m; };
    for (let i = 0; i < P.tris.length; i += 3) {
      const t = [P.tris[i], P.tris[i + 1], P.tris[i + 2]], g = t.map((v) => val(v) > 0), n = g[0] + g[1] + g[2]; if (n === 0 || n === 3) { side[n ? 1 : 0].push(...t); continue; }
      const lone = n === 1 ? g.indexOf(true) : g.indexOf(false), a = t[lone], b = t[(lone + 1) % 3], d = t[(lone + 2) % 3], ab = split(a, b), ad = split(a, d), s = n === 1 ? 1 : 0; side[s].push(a, ab, ad); side[1 - s].push(ab, b, d, ab, d, ad); segs.push([ab, ad]);
    }
    // connected parts; crumbs smaller than minArea stay attached to the other side
    const parts = [[], []]; side.forEach((T, si) => { const up = new Map(), find = (x) => { let r = x; while (up.get(r) !== r) r = up.get(r); while (up.get(x) !== r) { const n = up.get(x); up.set(x, r); x = n; } return r; }; for (const v of T) if (!up.has(v)) up.set(v, v); for (let i = 0; i < T.length; i += 3) { up.set(find(T[i + 1]), find(T[i])); up.set(find(T[i + 2]), find(T[i])); } const by = new Map(); for (let i = 0; i < T.length; i += 3) { const r = find(T[i]); let l = by.get(r); if (!l) by.set(r, l = []); l.push(T[i], T[i + 1], T[i + 2]); } for (const l of by.values()) parts[si].push({ tris: l, k: luck(), ...describe(verts, l) }); });
    const good = parts.map((l) => l.filter((q) => q.area >= minArea)), crumbs = parts.flatMap((l, s) => l.filter((q) => q.area < minArea).map((q) => [q, 1 - s])); if (!good[0].length || !good[1].length) { P.done = true; continue; }
    for (const [q, s] of crumbs) { const t = good[s].reduce((a, b) => (V.dist(b.center, q.center) < V.dist(a.center, q.center) ? b : a)); t.tris.push(...q.tris); }
    pieces.splice(bi, 1, ...good[0], ...good[1]); cuts.push(segs);
  }
  return finish(surface, verts, pieces, cuts);
}

/** Order the segments of every cut into polylines, keep only real cracks (two different sherds meet there). */
function crackNetwork(verts, owners, cuts) {
  const chains = []; for (const segs of cuts) {
    const adj = new Map(), add = (a, b) => { let l = adj.get(a); if (!l) adj.set(a, l = []); l.push(b); }; for (const [a, b] of segs) { if (a === b || (owners.get(a)?.size || 0) < 2 || (owners.get(b)?.size || 0) < 2) continue; add(a, b); add(b, a); }
    const seen = new Set(), walk = (v) => { const l = [v]; seen.add(v); for (;;) { const n = adj.get(v).find((x) => !seen.has(x)); if (n === undefined) break; seen.add(n); l.push(n); v = n; } return l; };
    for (const [v, l] of adj) if (l.length === 1 && !seen.has(v)) chains.push(walk(v)); for (const v of adj.keys()) if (!seen.has(v)) { const l = walk(v); if (l.length > 8) l.push(l[0]); chains.push(l); }
  }
  return chains.filter((c) => c.length > 3);
}

function finish(surface, verts, pieces, cuts) {
  const owners = new Map(); pieces.forEach((p, i) => { for (const v of p.tris) { let o = owners.get(v); if (!o) owners.set(v, o = new Set()); o.add(i); } });
  // cracks as polylines: { p, n, w, sherds[] } per vertex, decimated to even spacing
  const nodes = [], chains = crackNetwork(verts, owners, cuts).map((c) => { const pick = [c[0]]; let last = verts[c[0]].p; for (let i = 1; i < c.length - 1; i++) { const p = verts[c[i]].p; if (V.dist(p, last) > 0.0011) { pick.push(c[i]); last = p; } } if (V.dist(verts[c.at(-1)].p, last) < 0.0005 && pick.length > 2) pick.pop(); pick.push(c.at(-1));
    const first = nodes.length; let d = 0; pick.forEach((v, i) => { if (i) d += V.dist(verts[v].p, verts[pick[i - 1]].p); nodes.push({ p: verts[v].p, n: verts[v].n, w: verts[v].w, s: verts[v].s, d, sherds: [...owners.get(v)] }); }); return { first, count: pick.length, length: d }; }).filter((c) => c.count > 1);
  const cell = 0.009, grid = new Map(), key = (x, y, z) => (Math.floor(x / cell) + 512) * 1048576 + (Math.floor(y / cell) + 512) * 1024 + Math.floor(z / cell) + 512; nodes.forEach((n, i) => { const k = key(...n.p); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i); });
  const nearest = (p, skip) => { let b = -1, bd = 4 * cell * cell; for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) { const l = grid.get(key(p[0] + x * cell, p[1] + y * cell, p[2] + z * cell)); if (l) for (const i of l) { if (skip && i >= skip.first && i < skip.first + skip.count) continue; const q = nodes[i].p, d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (d < bd) { bd = d; b = i; } } } return [b, Math.sqrt(bd)]; };
  const links = []; for (const c of chains) for (const e of [c.first, c.first + c.count - 1]) { const [i, d] = nearest(nodes[e].p, c); if (i >= 0 && d < 0.006) links.push([e, i, d]); }
  // render mesh: outer skin, inner skin, rough broken edges, rounded lip. aux = sherd, kind, distance to the nearest crack, nearest crack node
  const P = [], N = [], T = [], X = [], I = [], ROWS = 5; const near = new Map(), nearOf = (v) => { let k = near.get(v); if (!k) near.set(v, k = nearest(verts[v].p)); return k; };
  const sherds = pieces.map((piece, si) => {
    const out = new Map(), start = I.length, pts = [], tris = piece.tris, inner = (v) => V.mad(verts[v].p, verts[v].n, -verts[v].w);
    const put = (v, wrapA, kind) => { const k = v * 4 + (wrapA ? 1 : 0) + (kind ? 2 : 0); let i = out.get(k); if (i !== undefined) return i; const q = verts[v]; i = P.length / 3; P.push(...(kind ? inner(v) : q.p)); N.push(...(kind ? V.mul(q.n, -1) : q.n)); T.push(q.a / TAU + (wrapA ? 1 : 0), q.s / surface.length); const [ni, nd] = nearOf(v); X.push(si, kind, nd, ni); out.set(k, i); return i; };
    const edges = new Map(); for (let i = 0; i < tris.length; i += 3) {
      const t = [tris[i], tris[i + 1], tris[i + 2]], a = t.map((v) => verts[v].a), hi = Math.max(...a), w = a.map((x) => hi - x > Math.PI); if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
      const o = t.map((v, k) => put(v, w[k], 0)), n = t.map((v, k) => put(v, w[k], 1)); I.push(o[0], o[1], o[2], n[0], n[2], n[1]); for (let k = 0; k < 3; k++) { const x = t[k], y = t[(k + 1) % 3], r = y * 16777216 + x; if (edges.has(r)) edges.delete(r); else edges.set(x * 16777216 + y, [x, y]); }
    }
    // walls along the boundary; the rough offset depends only on position, so the two faces of a crack still mate
    const vn = new Map(); for (const [x, y] of edges.values()) { const e = V.sub(verts[y].p, verts[x].p); if (V.len(e) < 1e-9) continue; const n = V.norm(V.cross(e, verts[x].n)); for (const v of [x, y]) { const q = vn.get(v) || [0, 0, 0]; vn.set(v, V.add(q, n)); } }
    const wall = new Map(), column = (v) => { let b = wall.get(v); if (b !== undefined) return b; const q = verts[v], n = V.norm(vn.get(v)), rim = q.s > surface.length - 1e-6, [ni] = nearOf(v); b = P.length / 3; pts.push(q.p, inner(v));
      for (let r = 0; r <= ROWS; r++) { const t = r / ROWS, p = V.mad(q.p, q.n, -q.w * t), k = p.map((x) => x * 420), h = Math.sin(Math.PI * t), d = rim ? 0 : h * 0.00055 * (noise3(...k) + 0.6 * noise3(k[0] * 0.31, k[1] * 0.31, k[2] * 0.31)); // conchoidal relief
        const bulge = rim ? h * q.w * 0.5 : 0, m = rim ? V.norm(V.add(V.mul(n, h + 0.02), V.mul(q.n, Math.cos(Math.PI * t)))) : n; P.push(p[0] + n[0] * bulge + ax(k, 0) * d, p[1] + n[1] * bulge + ax(k, 1) * d, p[2] + n[2] * bulge + ax(k, 2) * d); N.push(...m); T.push(q.a / TAU, t); X.push(si, rim ? KIND.rim : KIND.broken, rim ? t : 0, ni); }
      wall.set(v, b); return b; }, ax = (k, i) => noise3(k[0] * 0.05 + 7 * i, k[1] * 0.05, k[2] * 0.05) * 2;
    for (const [x, y] of edges.values()) { if (!vn.has(x) || !vn.has(y) || V.len(V.sub(verts[y].p, verts[x].p)) < 1e-9) continue; const a = column(x), b = column(y); for (let r = 0; r < ROWS; r++) I.push(a + r, a + r + 1, b + r, b + r, a + r + 1, b + r + 1); }
    const d = describe(verts, tris), wAvg = verts[tris[0]].w; for (let i = 0; i < tris.length; i += Math.max(3, 3 * Math.floor(tris.length / 90))) pts.push(verts[tris[i]].p); const com = V.mad(d.center, d.normal || [0, 1, 0], -wAvg / 2);
    return { index: si, start, count: I.length - start, area: d.area, volume: d.area * wAvg, center: com, normal: d.normal || [0, 1, 0], radius: Math.max(...pts.map((p) => V.dist(p, com))), points: pts };
  });
  return { mesh: { positions: new Float32Array(P), normals: new Float32Array(N), uvs: new Float32Array(T), indices: new Uint32Array(I) }, aux: new Float32Array(X), sherds, nodes, chains, links };
}
