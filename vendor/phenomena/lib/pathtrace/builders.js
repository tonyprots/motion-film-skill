/**
 * lib/pathtrace/builders.js — GPU side of the acceleration structure.
 *  - gather: (positions, normals, uvs, indices, order) -> leaf-ordered triangle records used by the tracer
 *  - refit:  bottom-up BVH4 bounds update, one dispatch per tree level (topology from the CPU SAH build)
 *  - Lbvh:   full rebuild on the GPU: Morton codes, LSD radix sort, Karras 2012 hierarchy, min/max heap for bounds, 4-wide emission
 */
const GEO = /* wgsl */`
struct GeoU { triCount: u32, triBase: u32, nodeBase: u32, posStride: u32, nrmStride: u32, flags: u32, start: u32, count: u32, lo: vec3f, heap: u32, scale: f32, shift: u32, groups: u32, maxTri: u32 }
`;
const FIELDS = { triCount: 'u32', triBase: 'u32', nodeBase: 'u32', posStride: 'u32', nrmStride: 'u32', flags: 'u32', start: 'u32', count: 'u32', lo: 'vec3f', heap: 'u32', scale: 'f32', shift: 'u32', groups: 'u32', maxTri: 'u32' };
// flags: 1 indexed, 2 normals, 4 uvs, 8 has order, 16 has per-triangle material, 32 has live count
const SRC = GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> sPos: array<f32>;
@group(0) @binding(2) var<storage, read> sIdx: array<u32>;
fn corner(t: u32, k: u32) -> u32 { if ((g.flags & 1u) != 0u) { return sIdx[t * 3u + k]; } return t * 3u + k; }
fn vpos(v: u32) -> vec3f { let i = v * g.posStride; return vec3f(sPos[i], sPos[i + 1u], sPos[i + 2u]); }
`;
export class GeometryBuilder {
  constructor(gpu) {
    this.gpu = gpu; this.U = gpu.uniforms('GeoU', FIELDS); this.dummy = gpu.buffer(16);
    this.kGather = gpu.kernel({ label: 'pt-gather', code: SRC + /* wgsl */`
@group(0) @binding(3) var<storage, read> sNrm: array<f32>;
@group(0) @binding(4) var<storage, read> sUV: array<f32>;
@group(0) @binding(5) var<storage, read> sOrder: array<u32>;
@group(0) @binding(6) var<storage, read_write> dTri: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> dTriX: array<vec4u>;
@group(0) @binding(8) var<storage, read> sMat: array<u32>;
fn octPack(n0: vec3f) -> u32 { let l = abs(n0.x) + abs(n0.y) + abs(n0.z); if (!(l > 1e-20)) { return 0u; } let n = n0 / l; var o = n.xy; if (n.z < 0.0) { o = (1.0 - abs(n.yx)) * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)); } return max(pack2x16unorm(o * 0.5 + 0.5), 1u); }
fn vnrm(v: u32) -> u32 { if ((g.flags & 2u) == 0u) { return 0u; } let i = v * g.nrmStride; return octPack(vec3f(sNrm[i], sNrm[i + 1u], sNrm[i + 2u])); }
fn vuv(v: u32) -> u32 { if ((g.flags & 4u) == 0u) { return 0u; } return pack2x16float(vec2f(sUV[v * 2u], sUV[v * 2u + 1u])); }
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= g.maxTri) { return; }
  var t = i; if ((g.flags & 8u) != 0u) { t = sOrder[i]; }
  let o = (g.triBase + i) * 3u; if ((t >> 31u) == 1u) { dTri[o] = vec4f(0.0); dTri[o + 1u] = vec4f(0.0); dTri[o + 2u] = vec4f(0.0); return; } // beyond the live count
  let a = corner(t, 0u); let b = corner(t, 1u); let c = corner(t, 2u); let p = vpos(a);
  dTri[o] = vec4f(p, bitcast<f32>(vnrm(a))); dTri[o + 1u] = vec4f(vpos(b) - p, bitcast<f32>(vnrm(b))); dTri[o + 2u] = vec4f(vpos(c) - p, bitcast<f32>(vnrm(c)));
  var m = 0u; if ((g.flags & 16u) != 0u) { m = sMat[t]; }
  dTriX[g.triBase + i] = vec4u(vuv(a), vuv(b), vuv(c), (t & 0xFFFFFFu) | (m << 24u));
}` });
    this.kRefit = gpu.kernel({ label: 'pt-refit', code: GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> tri: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> nodes: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= g.count) { return; } let o = (g.start + id.x) * 8u; let ch = bitcast<vec4u>(nodes[o + 6u]);
  var L: array<vec4f, 3>; var H: array<vec4f, 3>;
  for (var k = 0u; k < 4u; k++) { var lo = vec3f(1e30); var hi = vec3f(-1e30); let c = ch[k];
    if (c != 0xFFFFFFFFu) {
      if ((c >> 31u) == 1u) { let f = c & 0x0FFFFFFFu; let n = ((c >> 28u) & 7u) + 1u; for (var t = f; t < f + n; t++) { let a = tri[t * 3u].xyz; let b = a + tri[t * 3u + 1u].xyz; let d = a + tri[t * 3u + 2u].xyz; lo = min(lo, min(a, min(b, d))); hi = max(hi, max(a, max(b, d))); } }
      else { let q = c * 8u; for (var a = 0u; a < 3u; a++) { let x = nodes[q + a]; let y = nodes[q + 3u + a]; lo[a] = min(min(x.x, x.y), min(x.z, x.w)); hi[a] = max(max(y.x, y.y), max(y.z, y.w)); } } }
    for (var a = 0u; a < 3u; a++) { L[a][k] = lo[a]; H[a][k] = hi[a]; } }
  for (var a = 0u; a < 3u; a++) { nodes[o + a] = L[a]; nodes[o + 3u + a] = H[a]; }
}` });
  }
  gather(m, pool) {
    this.U.set({ triCount: m.triCount, maxTri: m.triCount, triBase: m.triBase, posStride: m.posStride, nrmStride: m.nrmStride, flags: (m.src.idx ? 1 : 0) | (m.src.nrm ? 2 : 0) | (m.src.uv ? 4 : 0) | (m.src.order ? 8 : 0) | (m.src.mat ? 16 : 0) });
    const d = this.dummy; this.kGather.over({ g: this.U, sPos: m.src.pos, sIdx: m.src.idx || d, sNrm: m.src.nrm || d, sUV: m.src.uv || d, sOrder: m.src.order || d, sMat: m.src.mat || d, dTri: pool.tri, dTriX: pool.triX }, m.triCount);
  }
  refit(m, pool) { for (let l = m.levels.length - 1; l >= 0; l--) { const [start, count] = m.levels[l]; this.U.set({ start, count }); this.kRefit.over({ g: this.U, tri: pool.tri, nodes: pool.nodes }, count); } }
}

/** GPU LBVH. Cost depends on the triangle *capacity*; unused triangles are sorted to the end and never referenced. */
export class Lbvh {
  constructor(gpu, builder, capacity) {
    this.gpu = gpu; this.b = builder; this.cap = capacity; this.heap = 2 ** Math.ceil(Math.log2(capacity)); this.groups = Math.ceil(capacity / 256); this.U = gpu.uniforms('GeoU', FIELDS);
    this.key = gpu.pingpong({ bytes: capacity * 8 }); this.hist = gpu.buffer(this.groups * 16 * 4); this.hist2 = gpu.buffer((Math.ceil(this.groups * 16 / 256) + 1) * 4); this.bin = gpu.buffer(capacity * 16); this.box = gpu.buffer(this.heap * 2 * 32); this.order = gpu.buffer(capacity * 4);
    if (this.groups * 16 > 65536 * 4) throw new Error('Lbvh: more than 4M triangles');
    const K = (label, code, entry) => gpu.kernel({ label, code, entry });
    this.kMorton = K('pt-morton', SRC + /* wgsl */`
@group(0) @binding(3) var<storage, read_write> keys: array<vec2u>;
@group(0) @binding(4) var<storage, read> live: array<u32>;
fn spread(v0: u32) -> u32 { var v = v0 & 1023u; v = (v | (v << 16u)) & 0x030000FFu; v = (v | (v << 8u)) & 0x0300F00Fu; v = (v | (v << 4u)) & 0x030C30C3u; v = (v | (v << 2u)) & 0x09249249u; return v; }
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let t = id.x; if (t >= g.maxTri) { return; }
  var n = g.triCount; if ((g.flags & 32u) != 0u) { n = live[g.start] / g.count; }
  if (t >= n) { keys[t] = vec2u(0x3FFFFFFFu, t | 0x80000000u); return; }
  let a = vpos(corner(t, 0u)); let b = vpos(corner(t, 1u)); let c = vpos(corner(t, 2u)); let q = vec3u(clamp(((min(a, min(b, c)) + max(a, max(b, c))) * 0.5 - g.lo) * g.scale, vec3f(0.0), vec3f(1023.0)));
  keys[t] = vec2u(min((spread(q.x) << 2u) | (spread(q.y) << 1u) | spread(q.z), 0x3FFFFFFEu), t); }`);
    const SORT = GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> kin: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> hist: array<u32>;
@group(0) @binding(3) var<storage, read_write> kout: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> hist2: array<u32>;
var<workgroup> cnt: array<atomic<u32>, 16>;
var<workgroup> dig: array<u32, 256>;
var<workgroup> pre: array<u32, 256>;
@compute @workgroup_size(256) fn count(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = w.x * 256u + li; if (i < g.maxTri) { atomicAdd(&cnt[(kin[i].x >> g.shift) & 15u], 1u); } workgroupBarrier();
  if (li < 16u) { hist[li * g.groups + w.x] = atomicLoad(&cnt[li]); } }
// exclusive scan of hist in blocks of 256; block totals go to hist2
fn blockScan(li: u32) { for (var s = 1u; s < 256u; s *= 2u) { workgroupBarrier(); if ((li & s) != 0u) { pre[li] += pre[(li | (s - 1u)) ^ s]; } } workgroupBarrier(); }
@compute @workgroup_size(256) fn scanA(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = w.x * 256u + li; let n = g.groups * 16u; var v = 0u; if (i < n) { v = hist[i]; } pre[li] = v; blockScan(li);
  if (i < n) { hist[i] = pre[li] - v; } if (li == 255u) { hist2[w.x] = pre[255]; } }
@compute @workgroup_size(1) fn scanB() { let n = (g.groups * 16u + 255u) / 256u; var s = 0u; for (var i = 0u; i < n; i++) { let v = hist2[i]; hist2[i] = s; s += v; } }
@compute @workgroup_size(256) fn scatter(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = w.x * 256u + li; var k = vec2u(0u); var d = 99u; if (i < g.maxTri) { k = kin[i]; d = (k.x >> g.shift) & 15u; } dig[li] = d; workgroupBarrier();
  if (d > 15u) { return; } var r = 0u; for (var j = 0u; j < li; j++) { r += select(0u, 1u, dig[j] == d); }
  let h = d * g.groups + w.x; kout[hist[h] + hist2[h / 256u] + r] = k; }`;
    this.kCount = K('pt-sort-count', SORT, 'count'); this.kScanA = K('pt-sort-scanA', SORT, 'scanA'); this.kScanB = K('pt-sort-scanB', SORT, 'scanB'); this.kScatter = K('pt-sort-scatter', SORT, 'scatter');
    this.kOrder = K('pt-order', GEO + `@group(0) @binding(0) var<uniform> g: GeoU; @group(0) @binding(1) var<storage, read> keys: array<vec2u>; @group(0) @binding(2) var<storage, read_write> order: array<u32>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x < g.maxTri) { order[id.x] = keys[id.x].y; } }`);
    this.kTree = K('pt-karras', GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> keys: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> bin: array<vec4u>;
fn delta(i: i32, j: i32) -> i32 { if (j < 0 || j >= i32(g.maxTri)) { return -1; } let a = keys[i].x; let b = keys[j].x; if (a == b) { return 32 + i32(countLeadingZeros(u32(i) ^ u32(j))); } return i32(countLeadingZeros(a ^ b)); }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = i32(id.x); if (id.x + 1u >= g.maxTri) { return; }
  let d = select(-1, 1, delta(i, i + 1) > delta(i, i - 1)); let dm = delta(i, i - d); var lm = 2; while (delta(i, i + lm * d) > dm) { lm *= 2; }
  var l = 0; for (var t = lm / 2; t >= 1; t /= 2) { if (delta(i, i + (l + t) * d) > dm) { l += t; } } let j = i + l * d; let dn = delta(i, j);
  var s = 0; var t = l; loop { t = (t + 1) / 2; if (delta(i, i + (s + t) * d) > dn) { s += t; } if (t <= 1) { break; } }
  let sp = i + s * d + min(d, 0); let a = min(i, j); let b = max(i, j); bin[i] = vec4u(u32(sp), u32(a), u32(b), 0u); }`);
    const BOX = GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> tri: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> box: array<vec4f>;
@group(0) @binding(3) var<storage, read> keys: array<vec2u>;
@compute @workgroup_size(128) fn leaf(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= g.maxTri) { return; } let o = (g.triBase + i) * 3u; var lo = vec3f(1e30); var hi = vec3f(-1e30);
  if ((keys[i].y >> 31u) == 0u) { let a = tri[o].xyz; let b = a + tri[o + 1u].xyz; let c = a + tri[o + 2u].xyz; lo = min(a, min(b, c)); hi = max(a, max(b, c)); }
  let q = (g.heap + i) * 2u; box[q] = vec4f(lo, 0.0); box[q + 1u] = vec4f(hi, 0.0); }
@compute @workgroup_size(128) fn up(@builtin(global_invocation_id) id: vec3u) { if (id.x >= g.count) { return; } let i = g.start + id.x; box[i * 2u] = min(box[i * 4u], box[i * 4u + 2u]); box[i * 2u + 1u] = max(box[i * 4u + 1u], box[i * 4u + 3u]); }`;
    this.kLeaf = K('pt-boxleaf', BOX, 'leaf'); this.kUp = K('pt-boxup', BOX, 'up');
    this.kEmit = K('pt-emit4', GEO + /* wgsl */`
@group(0) @binding(0) var<uniform> g: GeoU;
@group(0) @binding(1) var<storage, read> bin: array<vec4u>;
@group(0) @binding(2) var<storage, read> box: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> nodes: array<vec4f>;
struct Kid { lo: vec3f, a: u32, hi: vec3f, b: u32, node: u32, area: f32 }
fn kid(node: u32, a: u32, b: u32) -> Kid { var lo = vec3f(1e30); var hi = vec3f(-1e30); var l = a + g.heap; var r = b + 1u + g.heap;
  while (l < r) { if ((l & 1u) == 1u) { lo = min(lo, box[l * 2u].xyz); hi = max(hi, box[l * 2u + 1u].xyz); l++; } if ((r & 1u) == 1u) { r--; lo = min(lo, box[r * 2u].xyz); hi = max(hi, box[r * 2u + 1u].xyz); } l >>= 1u; r >>= 1u; }
  let e = max(hi - lo, vec3f(0.0)); return Kid(lo, a, hi, b, node, e.x * e.y + e.y * e.z + e.z * e.x); }
const LEAF = 3u;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i + 1u >= g.maxTri) { return; } let me = bin[i];
  if (i > 0u && me.z - me.y + 1u <= LEAF) { return; } // swallowed by a leaf
  var k: array<Kid, 4>; k[0] = kid(me.x, me.y, me.x); k[1] = kid(me.x + 1u, me.x + 1u, me.z); var n = 2u;
  while (n < 4u) { var bi = 9u; var ba = -1.0; for (var c = 0u; c < n; c++) { if (k[c].b - k[c].a + 1u > LEAF && k[c].area > ba) { ba = k[c].area; bi = c; } } if (bi == 9u) { break; }
    let m = bin[k[bi].node]; k[bi] = kid(m.x, m.y, m.x); k[n] = kid(m.x + 1u, m.x + 1u, m.z); n++; }
  var L: array<vec4f, 3>; var H: array<vec4f, 3>; var ch = vec4u(0xFFFFFFFFu);
  for (var c = 0u; c < 4u; c++) { var lo = vec3f(1e30); var hi = vec3f(-1e30); if (c < n && k[c].lo.x <= k[c].hi.x) { lo = k[c].lo; hi = k[c].hi; let q = k[c].b - k[c].a; if (q + 1u <= LEAF) { ch[c] = 0x80000000u | (q << 28u) | (k[c].a + g.triBase); } else { ch[c] = k[c].node + g.nodeBase; } }
    for (var a = 0u; a < 3u; a++) { L[a][c] = lo[a]; H[a][c] = hi[a]; } }
  let o = (g.nodeBase + i) * 8u; for (var a = 0u; a < 3u; a++) { nodes[o + a] = L[a]; nodes[o + 3u + a] = H[a]; } nodes[o + 6u] = bitcast<vec4f>(ch); }`);
  }
  /** Record a full rebuild for mesh `m` (see Scene.gpuMesh). */
  build(m, pool) {
    const { U, cap } = this, d = this.b.dummy, lo = m.bounds[0], ext = Math.max(...m.bounds[1].map((x, i) => x - lo[i]), 1e-9);
    const base = { triCount: m.triCount, maxTri: cap, triBase: m.triBase, nodeBase: m.nodeBase, posStride: m.posStride, nrmStride: m.nrmStride, lo, scale: 1024 / ext, heap: this.heap, groups: this.groups, flags: (m.src.idx ? 1 : 0) | (m.countBuffer ? 32 : 0), start: m.countOffset || 0, count: m.countDivisor || 1 };
    U.set(base); this.kMorton.over({ g: U, sPos: m.src.pos, sIdx: m.src.idx || d, keys: this.key.read, live: m.countBuffer || d }, cap);
    for (let shift = 0; shift < 30; shift += 4) { U.set({ shift }); const b = { g: U, kin: this.key.read, kout: this.key.write, hist: this.hist, hist2: this.hist2 }; this.kCount.run(b, this.groups); this.kScanA.run(b, Math.ceil(this.groups * 16 / 256)); this.kScanB.run(b); this.kScatter.run(b, this.groups); this.key.swap(); }
    const keys = this.key.read; this.kOrder.over({ g: U, keys, order: this.order }, cap); m.src.order = this.order; this.b.gather(m, pool);
    this.kTree.over({ g: U, keys, bin: this.bin }, cap); this.kLeaf.over({ g: U, tri: pool.tri, box: this.box, keys }, cap);
    for (let s = this.heap >> 1, c = Math.ceil(cap / 2); s >= 1; s >>= 1, c = Math.ceil(c / 2)) { U.set({ start: s, count: Math.min(c, s) }); this.kUp.over({ g: U, box: this.box }, Math.min(c, s)); }
    this.kEmit.over({ g: U, bin: this.bin, box: this.box, nodes: pool.nodes }, cap);
  }
  destroy() { for (const x of [this.key, this.hist, this.hist2, this.bin, this.box, this.order, this.U]) x.destroy(); }
}
