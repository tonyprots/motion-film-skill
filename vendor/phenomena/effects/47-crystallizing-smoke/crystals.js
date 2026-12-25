/**
 * crystals.js — grows a polycrystal on a frozen density field and ray traces it.
 * Every crystal is a hexagonal prism capped by a rhombohedron (the common habit of quartz), i.e. the intersection of six slabs,
 * so entry and exit are one analytic test; tens of thousands of them sit in a BVH whose nodes also know their earliest birth time.
 * Crystals nucleate where the field is dense, elongate in the direction the front travels and lean out of the sheet, and share an orientation inside each grain.
 */
import { buildBoxBVH } from './boxbvh.js';

const F = 16; // floats per crystal
const hash = (x, y, z, s) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647 - 1640531527) ^ Math.imul(s | 0, 1274126177); h = Math.imul(h ^ (h >>> 13), 1274126177); h = Math.imul(h ^ (h >>> 16), 2246822519); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
/** Cell centre and id of the Voronoi grain containing p. */
function grainOf(x, y, z, size) {
  const gx = Math.floor(x / size), gy = Math.floor(y / size), gz = Math.floor(z / size); let b = 1e9, r = null;
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const a = gx + i, c = gy + j, e = gz + k, dx = (a + hash(a, c, e, 1)) * size - x, dy = (c + hash(a, c, e, 2)) * size - y, dz = (e + hash(a, c, e, 3)) * size - z, d = dx * dx + dy * dy + dz * dz; if (d < b) { b = d; r = [a, c, e]; } }
  return r;
}
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/**
 * @param {Float32Array} cells 12 floats per frozen cell (see FreezingGas.cells)
 * @param {{min:number[], h:number, size:number[], rng:Function, count:number, length:number, aspect:number, grain:number, order:number, lean:number, points:number, clump?:number, surface?:(p:number[])=>number, growTime:number, threshold:number, chunkOf?:(p:number[])=>number}} o
 * @returns {{data:Float32Array, boxes:Float32Array, count:number, chunks:Uint8Array}}
 *   clump = share of the grains that carry crystals, surface = signed distance to the body they must stand on
 */
export function growCrystals(cells, o) {
  const n = cells.length / 12, id = new Uint32Array(cells.buffer), cdf = new Float64Array(n + 1), { rng, h, size } = o; if (!n) return { data: new Float32Array(F), boxes: new Float32Array(6), count: 0, chunks: new Uint8Array(1) };
  for (let i = 0; i < n; i++) cdf[i + 1] = cdf[i] + Math.min(1, Math.max(0, (cells[i * 12 + 1] - o.threshold) / (o.threshold * 6))) ** 0.7;
  const N = o.count, data = new Float32Array(N * F), boxes = new Float32Array(N * 6), chunks = new Uint8Array(N); let c = 0;
  const [nx, ny, nz] = size, lut = new Uint8Array(nx * ny * nz); for (let i = 0; i < n; i++) lut[id[i * 12]] = cells[i * 12 + 1] > o.threshold * 1.5 ? 1 : 0;
  const solid = (p) => { const x = Math.floor((p[0] - o.min[0]) / h), y = Math.floor((p[1] - o.min[1]) / h), z = Math.floor((p[2] - o.min[2]) / h); return x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz && lut[x + nx * (y + ny * z)] === 1; };
  const reach = (p, d, max) => { let t = 0; while (t < max && solid(p.map((x, i) => x + d[i] * (t + h)))) t += h; return t; };
  for (let k = 0; k < N; k++) {
    const u = (k + rng()) / N * cdf[n]; while (c < n - 1 && cdf[c + 1] < u) c++; const q = c * 12, ix = id[q], gx = ix % nx, gy = Math.floor(ix / nx) % ny, gz = Math.floor(ix / (nx * ny));
    const p = [o.min[0] + (gx + rng()) * h, o.min[1] + (gy + rng()) * h, o.min[2] + (gz + rng()) * h], g = norm([-cells[q + 8], -cells[q + 9], -cells[q + 10]]), front = [cells[q + 3], cells[q + 7], cells[q + 11]];
    // blades lie in the smoke sheet, along the streamline that drew it, and point the way the front travelled
    let v = [cells[q + 4], cells[q + 5], cells[q + 6]]; const vg = v[0] * g[0] + v[1] * g[1] + v[2] * g[2]; v = norm(v.map((x, i) => x - g[i] * vg)); if (v[0] * front[0] + v[1] * front[1] + v[2] * front[2] < 0) v = v.map((x) => -x);
    const G = grainOf(...p, o.grain); if (o.clump && hash(...G, 33) > o.clump) { chunks[k] = 255; continue; } const H = (s) => hash(G[0], G[1], G[2], s) * 2 - 1, j = rng.sphere(), spread = 1 - o.order, point = rng() < o.points, lean = point ? 0.6 + 0.9 * rng() : o.lean * rng();
    const a = norm(v.map((x, i) => x + g[i] * lean + (H(20 + i) * 0.5 + j[i] * 0.7) * spread)), out = reach(p, g, 0.08), back = reach(p, g.map((x) => -x), 0.08), half = Math.max(1.5 * h, (out + back) / 2);
    const sz = point ? 0.4 + 1.3 * rng() ** 2.5 : 0.5 + 0.8 * rng() ** 1.5, flat = point ? 0.8 + 0.2 * rng() : 0.4 + 0.35 * rng(), L = o.length * sz, r = point ? L * o.aspect * (0.55 + 0.4 * rng()) : Math.min(L * o.aspect * (0.8 + 0.6 * rng()), 1.25 * half / flat);
    // centre blades between the two faces of the sheet; points stand on its surface
    const mid = p.map((x, i) => x + g[i] * (point ? out * 0.6 : (out - back) / 2)); if (o.surface && o.surface(mid) > 0.002) { chunks[k] = 255; continue; } const root = mid.map((x, i) => x - a[i] * L * (point ? 0.2 : 0.5)), t = norm([a[1] * g[2] - a[2] * g[1] + 1e-3, a[2] * g[0] - a[0] * g[2], a[0] * g[1] - a[1] * g[0]]), d = k * F;
    data.set([...root, L, ...a, cells[q + 2] + 0.03 * rng() + (point ? 0.06 : 0), ...t, r, flat, rng(), o.growTime * (0.6 + 0.8 * rng()) * (0.7 + 0.6 * sz), 0], d);
    const tip = root.map((x, i) => x + a[i] * L); for (let i = 0; i < 3; i++) { boxes[k * 6 + i] = Math.min(root[i], tip[i]) - r * 1.2; boxes[k * 6 + 3 + i] = Math.max(root[i], tip[i]) + r * 1.2; } chunks[k] = o.chunkOf ? o.chunkOf(p) : 0;
  }
  const keep = []; for (let k = 0; k < N; k++) if (chunks[k] !== 255) keep.push(k); const pack = (a, w) => { const b = new a.constructor(Math.max(1, keep.length) * w); keep.forEach((k, i) => b.set(a.subarray(k * w, k * w + w), i * w)); return b; };
  return { data: pack(data, F), boxes: pack(boxes, 6), count: keep.length, chunks: pack(chunks, 1) };
}

export const MAX_CHUNKS = 8;
/** GPU side: crystal records, one BVH per rigid chunk, and a WGSL tracing library. */
export class CrystalSet {
  constructor(gpu, grown) {
    this.gpu = gpu; this.count = grown.count; const parts = [], orders = []; let nn = 0, no = 0; this.roots = []; this.centers = []; const birth = Float32Array.from({ length: grown.count || 1 }, (_, i) => grown.data[i * F + 7]);
    for (let c = 0; c < MAX_CHUNKS; c++) {
      const items = []; for (let i = 0; i < grown.count; i++) if (grown.chunks[i] === c) items.push(i); if (!items.length) { this.roots.push(-1); this.centers.push([0, 0, 0]); continue; }
      const m = [0, 0, 0]; for (const i of items) for (let k = 0; k < 3; k++) m[k] += (grown.boxes[i * 6 + k] + grown.boxes[i * 6 + k + 3]) / 2 / items.length; this.centers.push(m);
      const { nodes, order } = buildBoxBVH(grown.boxes, items, birth), U = new Uint32Array(nodes.buffer); for (let i = 0; i < nodes.length / 8; i++) U[i * 8 + 3] += (U[i * 8 + 7] & 255) ? no : nn; this.roots.push(nn); parts.push(U); orders.push(order); nn += nodes.length / 8; no += order.length;
    }
    // records are stored in leaf order, so leaves index them directly
    const all = new Uint32Array(Math.max(1, nn) * 8), rec = new Float32Array(Math.max(1, no) * F); let q = 0; for (const p of parts) { all.set(p, q); q += p.length; } q = 0; for (const o of orders) for (const i of o) { rec.set(grown.data.subarray(i * F, i * F + F), q); q += F; }
    this.nodes = gpu.buffer(all); this.records = gpu.buffer(rec); this.nodeCount = nn;
    this.U = gpu.uniforms('Crystals', { now: 'f32', ior: 'f32', n: 'u32', pad: 'f32', root: `vec4f[${MAX_CHUNKS}]`, rotInv: `vec4f[${MAX_CHUNKS}]`, offset: `vec4f[${MAX_CHUNKS}]` });
  }
  /** poses[c] = { q:[x,y,z,w], t:[x,y,z] } moves chunk c about its centre. */
  update({ now, ior = 1.53, poses = [] }) {
    const m = this.centers, P = m.map((_, c) => poses[c] || { q: [0, 0, 0, 1], t: [0, 0, 0] }); this.U.set({ now, ior, n: MAX_CHUNKS, root: this.roots.map((r, c) => [...m[c], r]), rotInv: P.map((p) => [-p.q[0], -p.q[1], -p.q[2], p.q[3]]), offset: P.map((p) => [...p.t, 0]) });
  }
  get binds() { return { cry: this.U, cryNodes: this.nodes, cryRecs: this.records }; }
  get bytes() { return this.nodes.size + this.records.size; }
  destroy() { this.nodes.destroy(); this.records.destroy(); this.U.destroy(); }
  /** WGSL: cryTrace(ro, rd, tMax) -> CryHit, cryInside(hit, ro, rd) -> CrySpan (exit through the same crystal). */
  wgsl(group = 0, binding = 0) { return this.U.wgsl + /* wgsl */`
struct CryNode { lo: vec3f, first: u32, hi: vec3f, info: u32 }
struct Crystal { root: vec3f, len: f32, axis: vec3f, birth: f32, side: vec3f, radius: f32, flat: f32, seed: f32, grow: f32, pad: f32 }
struct CryHit { t: f32, id: i32, chunk: u32, inside: bool, normal: vec3f, tests: u32 }
struct CrySpan { t0: f32, t1: f32, n0: vec3f, n1: vec3f }
@group(${group}) @binding(${binding}) var<uniform> cry: Crystals;
@group(${group}) @binding(${binding + 1}) var<storage, read> cryNodes: array<CryNode>;
@group(${group}) @binding(${binding + 2}) var<storage, read> cryRecs: array<Crystal>;
fn cryRot(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn cryLocalP(c: u32, p: vec3f) -> vec3f { let m = cry.root[c].xyz; return m + cryRot(cry.rotInv[c], p - m - cry.offset[c].xyz); }
fn cryLocalD(c: u32, d: vec3f) -> vec3f { return cryRot(cry.rotInv[c], d); }
fn cryWorldD(c: u32, d: vec3f) -> vec3f { let q = cry.rotInv[c]; return cryRot(vec4f(-q.xyz, q.w), d); }
fn cryGrowth(k: Crystal) -> f32 { let x = clamp((cry.now - k.birth) / k.grow, 0.0, 1.0); return 1.0 - (1.0 - x) * (1.0 - x) * (1.0 - x * 0.6); }
// The six slabs of one crystal: three prism pairs, three rhombohedral pairs. o, d in chunk space.
fn cryMeet(k: Crystal, o: vec3f, d: vec3f) -> CrySpan { var s = CrySpan(-1e9, 1e9, vec3f(0.0), vec3f(0.0)); let g = cryGrowth(k); if (g <= 0.0) { s.t1 = -1e9; return s; }
  let L = k.len * g; let r = k.radius * (0.25 + 0.75 * g) * min(g * 8.0, 1.0); let w = cross(k.axis, k.side); let q = o - k.root - k.axis * (0.5 * L); let lo = vec3f(dot(q, k.side), dot(q, w), dot(q, k.axis)); let ld = vec3f(dot(d, k.side), dot(d, w), dot(d, k.axis));
  var n0 = vec3f(0.0); var n1 = vec3f(0.0);
  for (var i = 0; i < 6; i++) { let j = f32(i % 3); let uneven = fract(k.seed * (7.31 + 3.7 * f32(i)) + 0.37 * f32(i)); var n: vec3f; var h: f32;
    if (i < 3) { let a = j * 1.04719755 + 0.12 * (k.seed - 0.5); n = vec3f(cos(a), sin(a) / k.flat, 0.0); let m = 1.0 / length(n); n *= m; h = r * m * (0.72 + 0.42 * uneven); }
    else { let a = j * 2.0943951 + 0.5236; let e = vec2f(cos(a), sin(a) / k.flat); let m = 1.0 / sqrt(dot(e, e) * 0.8 + 0.2); n = vec3f(e * 0.8944, 0.4472) * m; h = (0.5 * L - r * 0.9 * uneven) * 0.4472 * m; h = max(h, 0.1 * r); }
    let b = dot(n, ld); let a = dot(n, lo); if (abs(b) < 1e-7) { if (abs(a) > h) { s.t1 = -1e9; return s; } continue; }
    let sg = select(-1.0, 1.0, b > 0.0); let ta = (-sg * h - a) / b; let tb = (sg * h - a) / b; if (ta > s.t0) { s.t0 = ta; n0 = -sg * n; } if (tb < s.t1) { s.t1 = tb; n1 = sg * n; } if (s.t0 >= s.t1) { s.t1 = -1e9; return s; } }
  s.n0 = k.side * n0.x + w * n0.y + k.axis * n0.z; s.n1 = k.side * n1.x + w * n1.y + k.axis * n1.z; return s; }
fn cryBox(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, tMax: f32) -> f32 { let a = (lo - o) * inv; let b = (hi - o) * inv; let m = min(a, b); let x = max(a, b); let t0 = max(max(m.x, m.y), max(m.z, 0.0)); let t1 = min(min(x.x, x.y), min(x.z, tMax)); return select(1e9, t0, t0 <= t1); }
// Nearest crystal ahead. A crystal that already contains the origin is reported at t = 0 with inside = true: overlapping crystals are one solid.
fn cryTrace(ro: vec3f, rd: vec3f, tMax: f32) -> CryHit { var h = CryHit(tMax, -1, 0u, false, vec3f(0.0), 0u); var stack: array<u32, 32>; let nowQ = u32(max(cry.now, 0.0) * 1000.0) + 1u;
  for (var c = 0u; c < cry.n; c++) { if (cry.root[c].w < 0.0) { continue; } let o = cryLocalP(c, ro); let d = cryLocalD(c, rd); let inv = 1.0 / select(d, vec3f(1e-8), abs(d) < vec3f(1e-8)); var node = u32(cry.root[c].w); var sp = 0u;
    if (cryBox(cryNodes[node].lo, cryNodes[node].hi, o, inv, h.t) > 1e8) { continue; }
    for (var it = 0u; it < 600u; it++) { let nd = cryNodes[node]; h.tests += 1u; let cnt = nd.info & 255u;
      if (cnt > 0u) { for (var i = nd.first; i < nd.first + cnt; i++) { let s = cryMeet(cryRecs[i], o, d); if (s.t1 < 2e-6) { continue; } if (s.t0 < 1e-6) { if (!h.inside) { h.t = 0.0; h.inside = true; h.id = i32(i); h.chunk = c; h.normal = s.n0; return h; } } else if (s.t0 < h.t) { h.t = s.t0; h.id = i32(i); h.chunk = c; h.normal = s.n0; } } }
      else { let a = cryNodes[nd.first]; let b = cryNodes[nd.first + 1u]; var ta = 1e9; var tb = 1e9; if ((a.info >> 8u) <= nowQ) { ta = cryBox(a.lo, a.hi, o, inv, h.t); } if ((b.info >> 8u) <= nowQ) { tb = cryBox(b.lo, b.hi, o, inv, h.t); }
        if (ta < 1e8 && tb < 1e8) { if (sp < 31u) { stack[sp] = select(nd.first, nd.first + 1u, ta <= tb); sp++; } node = select(nd.first + 1u, nd.first, ta <= tb); continue; } if (ta < 1e8) { node = nd.first; continue; } if (tb < 1e8) { node = nd.first + 1u; continue; } }
      if (sp == 0u) { break; } sp--; node = stack[sp]; } }
  if (h.id >= 0) { h.normal = cryWorldD(h.chunk, h.normal); } return h; }
fn cryInside(h: CryHit, ro: vec3f, rd: vec3f) -> CrySpan { var s = cryMeet(cryRecs[h.id], cryLocalP(h.chunk, ro), cryLocalD(h.chunk, rd)); s.n0 = cryWorldD(h.chunk, s.n0); s.n1 = cryWorldD(h.chunk, s.n1); return s; }
`; }
}
