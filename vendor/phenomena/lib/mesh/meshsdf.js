/**
 * lib/mesh/meshsdf.js — GPU mesh → signed distance volume.
 * Exact triangle distances within two cells of the surface, triangle ids propagated by jump flooding (Rong & Tan 2006), distance always measured to the stored triangle.
 * Sign: signed ray crossings accumulated along x, y and z (winding numbers) with symbolic tie-breaking; the majority of the three axes wins.
 */
import { bounds } from './topology.js';
import { GpuScan } from './gpumesh.js';
const v3 = (x) => (x?.length ? Array.from(x) : [x, x, x]);

/** Grid with cubic cells around a mesh (or {min,max}). resolution = samples along the longest axis; padding in cells. dims are rounded up to multiples of 4. */
export function fitGrid(mesh, { resolution = 128, padding = 4 } = {}) {
  const b = mesh.positions && ArrayBuffer.isView(mesh.positions) ? bounds(mesh) : mesh.bounds || mesh, size = b.max.map((x, k) => x - b.min[k]), cell = Math.max(...size) / Math.max(1, resolution - 2 * padding), dims = size.map((s) => Math.min(resolution, Math.ceil((s / cell + 2 * padding) / 4) * 4)), c = b.max.map((x, k) => (x + b.min[k]) / 2);
  return { dims, cell, min: c.map((x, k) => x - dims[k] * cell / 2), max: c.map((x, k) => x + dims[k] * cell / 2) };
}
/** WGSL: closest squared distance and point-triangle distance, usable on their own. */
export const triangleDistance = /* wgsl */`
fn closestTri(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
  let ab = b - a; let ac = c - a; let ap = p - a; let d1 = dot(ab, ap); let d2 = dot(ac, ap); if (d1 <= 0.0 && d2 <= 0.0) { return a; }
  let bp = p - b; let d3 = dot(ab, bp); let d4 = dot(ac, bp); if (d3 >= 0.0 && d4 <= d3) { return b; } let vc = d1 * d4 - d3 * d2; if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) { return a + ab * (d1 / max(d1 - d3, 1e-20)); }
  let cp = p - c; let d5 = dot(ab, cp); let d6 = dot(ac, cp); if (d6 >= 0.0 && d5 <= d6) { return c; } let vb = d5 * d2 - d1 * d6; if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) { return a + ac * (d2 / max(d2 - d6, 1e-20)); }
  let va = d3 * d6 - d5 * d4; if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) { return b + (c - b) * ((d4 - d3) / max(d4 - d3 + d5 - d6, 1e-20)); }
  let k = 1.0 / max(va + vb + vc, 1e-30); return a + ab * (vb * k) + ac * (vc * k); }
fn triDist(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> f32 { return distance(p, closestTri(p, a, b, c)); }
`;

export class MeshSDF {
  /** dims/min/max as from fitGrid(). Cells must be cubic. `texture` (r32float, 3D) holds world-unit distances, negative inside, sampled at texel centres: uv = (p - min) / (max - min). */
  constructor(gpu, { dims, min, max, signed = true, label = 'meshSDF' }) {
    this.gpu = gpu; this.dims = v3(dims); this.min = v3(min); this.max = v3(max); this.cell = (this.max[0] - this.min[0]) / this.dims[0]; this.signed = signed; this.label = label; const n = (this.count = this.dims[0] * this.dims[1] * this.dims[2]);
    if (this.dims.some((d, k) => Math.abs((this.max[k] - this.min[k]) / d / this.cell - 1) > 1e-3)) throw new Error('MeshSDF needs cubic cells; use fitGrid()'); this.texture = gpu.texture({ label, size: this.dims, format: 'r32float', dim: '3d' });
    const U = (this.U = gpu.uniforms('SdfU', { lo: 'vec3f', cell: 'f32', dims: 'vec3u', tris: 'u32', step: 'i32', axis: 'u32', signed: 'u32' })); U.set({ lo: this.min, cell: this.cell, dims: this.dims, signed: signed ? 1 : 0 });
    const head = U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: SdfU; @group(0) @binding(1) var<storage, read> positions: array<vec4f>; @group(0) @binding(2) var<storage, read> indices: array<u32>;
      fn vtx(i: u32) -> vec3f { return (positions[indices[i]].xyz - u.lo) / u.cell - 0.5; } // voxel units, integers are sample centres
      fn vid(p: vec3u) -> u32 { return p.x + u.dims.x * (p.y + u.dims.y * p.z); }` + triangleDistance;
    // Every triangle is scan-converted over grid columns: along its dominant axis for the distance band, along x, y and z for the crossings.
    // Triangles covering up to 64 columns run in one invocation; larger ones are cut into 8×8-column tiles, one workgroup each, so that a 12-triangle box does not serialise a whole volume.
    const setup = /* wgsl */`
      struct Rect { lo: vec2i, hi: vec2i };
      fn axis2(q: vec3f, ax: u32) -> vec2f { return vec2f(q[(ax + 1u) % 3u], q[(ax + 2u) % 3u]); }
      fn bandAxis(n: vec3f) -> u32 { let m = abs(n); var ax = 0u; if (m.y > m.x) { ax = 1u; } if (m.z > m[ax]) { ax = 2u; } return ax; }
      fn rectOf(a: vec3f, b: vec3f, c: vec3f, ax: u32, pad: i32) -> Rect { let hi = vec2i(i32(u.dims[(ax + 1u) % 3u]), i32(u.dims[(ax + 2u) % 3u])) - 1; let l = axis2(min(a, min(b, c)), ax); let h = axis2(max(a, max(b, c)), ax); return Rect(max(vec2i(floor(l)) - pad, vec2i(0)), min(vec2i(ceil(h)) + pad, hi)); }
      fn columns(r: Rect) -> i32 { if (any(r.hi < r.lo)) { return 0; } let s = r.hi - r.lo + 1; return s.x * s.y; }`;
    this.kTiles = gpu.kernel({ label: label + '.tiles', code: head + setup + /* wgsl */`
      @group(0) @binding(3) var<storage, read_write> tiles: array<vec4u>;
      fn need(r: Rect) -> u32 { if (columns(r) <= 64) { return 0u; } let t = vec2u(r.hi - r.lo) / 8u + 1u; return t.x * t.y; }
      @compute @workgroup_size(64) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) { let t = (w.x + w.y * 32768u) * 64u + li; if (t >= arrayLength(&tiles)) { return; } if (t >= u.tris) { tiles[t] = vec4u(0u); return; }
        let a = vtx(t * 3u); let b = vtx(t * 3u + 1u); let c = vtx(t * 3u + 2u); let n = cross(b - a, c - a); var o = vec4u(0u, need(rectOf(a, b, c, 0u, 0)), need(rectOf(a, b, c, 1u, 0)), need(rectOf(a, b, c, 2u, 0))); let ax = bandAxis(n); if (abs(n[ax]) >= 1e-12) { o.x = need(rectOf(a, b, c, ax, 2)); } tiles[t] = o; }` });
    this.kArgs = gpu.kernel({ label: label + '.tileArgs', code: `@group(0) @binding(0) var<storage, read> total: array<vec4u>; @group(0) @binding(1) var<storage, read_write> ind: array<vec4u>; @compute @workgroup_size(1) fn main() { for (var k = 0u; k < 4u; k++) { let n = total[0][k]; ind[k] = vec4u(min(n, 32768u), (n + 32767u) / 32768u, 1u, 0u); } }` });
    // prep(t) and column(i, j) come from the pass; `sel` picks the column of the tile scan.
    const mains = (sel, rect, prep, call) => ({ small: /* wgsl */`
      @compute @workgroup_size(64) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) { let t = (w.x + w.y * 32768u) * 64u + li; if (t >= u.tris) { return; } let a = vtx(t * 3u); let b = vtx(t * 3u + 1u); let c = vtx(t * 3u + 2u); let n = cross(b - a, c - a); ${prep}
        let r = ${rect}; let k = columns(r); if (k == 0 || k > 64) { return; } for (var j = r.lo.y; j <= r.hi.y; j++) { for (var i = r.lo.x; i <= r.hi.x; i++) { ${call} } } }`, large: /* wgsl */`
      @group(0) @binding(8) var<storage, read> scan: array<vec4u>; @group(0) @binding(9) var<storage, read> total: array<vec4u>;
      @compute @workgroup_size(8, 8) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_id) l: vec3u) { let q = w.x + w.y * 32768u; let sel = ${sel}; if (q >= total[0][sel]) { return; }
        var t = 0u; var end = u.tris; while (end - t > 1u) { let m = (t + end) >> 1u; if (scan[m][sel] <= q) { t = m; } else { end = m; } } // last triangle whose first tile is <= q
        let a = vtx(t * 3u); let b = vtx(t * 3u + 1u); let c = vtx(t * 3u + 2u); let n = cross(b - a, c - a); ${prep}
        let r = ${rect}; let e = q - scan[t][sel]; let nx = u32(r.hi.x - r.lo.x) / 8u + 1u; let i = r.lo.x + i32((e % nx) * 8u + l.x); let j = r.lo.y + i32((e / nx) * 8u + l.y); if (i > r.hi.x || j > r.hi.y) { return; } ${call} }` });
    const band = (id) => { const m = mains('0u', 'rectOf(a, b, c, ax, 2)', 'let ax = bandAxis(n); if (abs(n[ax]) < 1e-12) { return; }', 'column(t, a, b, c, n, ax, i, j);'), pre = head + setup + /* wgsl */`
      @group(0) @binding(3) var<storage, ${id ? 'read' : 'read_write'}> dist: array<${id ? 'u32' : 'atomic<u32>'}>; ${id ? '@group(0) @binding(4) var<storage, read_write> ids: array<atomic<u32>>;' : ''}
      fn column(t: u32, a: vec3f, b: vec3f, c: vec3f, n: vec3f, ax: u32, i: i32, j: i32) { let ux = (ax + 1u) % 3u; let vx = (ax + 2u) % 3u; let d = a[ax] - ((f32(i) - a[ux]) * n[ux] + (f32(j) - a[vx]) * n[vx]) / n[ax]; let k0 = i32(floor(clamp(d, -8.0, 4096.0)));
        let l = max(i32(floor(min(a[ax], min(b[ax], c[ax])))) - 2, 0); let h = min(i32(ceil(max(a[ax], max(b[ax], c[ax])))) + 2, i32(u.dims[ax]) - 1);
        for (var k = max(k0 - 4, l); k <= min(k0 + 5, h); k++) { var q: vec3i; q[ux] = i; q[vx] = j; q[ax] = k; let r = triDist(vec3f(q), a, b, c); if (r < 2.0) { let z = u32(r * 1048576.0); let v = vid(vec3u(q)); ${id ? 'if (dist[v] == z) { atomicMin(&ids[v], t); }' : 'atomicMin(&dist[v], z);'} } } }`; const n = label + (id ? '.bandId' : '.band'); return [gpu.kernel({ label: n, code: pre + m.small }), gpu.kernel({ label: n + 'Tiled', code: pre + m.large })]; };
    this.kDist = band(false); this.kId = band(true);
    this.kFill = gpu.kernel({ label: label + '.fill', code: U.wgsl + `@group(0) @binding(0) var<uniform> u: SdfU; @group(0) @binding(1) var<storage, read_write> buf: array<u32>; @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (all(id < u.dims)) { buf[id.x + u.dims.x * (id.y + u.dims.y * id.z)] = 0xffffffffu; } }` });
    this.kFlood = gpu.kernel({ label: label + '.flood', code: head + /* wgsl */`
      @group(0) @binding(3) var<storage, read> src: array<u32>; @group(0) @binding(4) var<storage, read_write> dst: array<u32>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (any(id >= u.dims)) { return; } let p = vec3f(id); var best = src[vid(id)]; var bd = 1e30; if (best != 0xffffffffu) { bd = triDist(p, vtx(best * 3u), vtx(best * 3u + 1u), vtx(best * 3u + 2u)); }
        var last = best; for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let q = vec3i(id) + vec3i(x, y, z) * u.step; if (any(q < vec3i(0)) || any(q >= vec3i(u.dims))) { continue; } let t = src[vid(vec3u(q))]; if (t == 0xffffffffu || t == best || t == last) { continue; } last = t; let d = triDist(p, vtx(t * 3u), vtx(t * 3u + 1u), vtx(t * 3u + 2u)); if (d < bd || (d == bd && t < best)) { bd = d; best = t; } } } }
        dst[vid(id)] = best; }` });
    { const m = mains('u.axis + 1u', 'rectOf(a, b, c, ax, 0)', 'let ax = u.axis; if (n[ax] == 0.0) { return; }', 'column(a, b, c, n, ax, i, j);'), pre = head + setup + /* wgsl */`
      @group(0) @binding(3) var<storage, read_write> crossings: array<atomic<i32>>;
      // Which side of ab is p on? Endpoints in canonical order so both triangles of an edge agree bit for bit; a zero is resolved as if p were moved by (e, e²).
      fn side(a0: vec2f, b0: vec2f, p: vec2f) -> i32 { let sw = b0.y < a0.y || (b0.y == a0.y && b0.x < a0.x); let a = select(a0, b0, sw); let b = select(b0, a0, sw); let e = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x); var s = select(-1, 1, e > 0.0); if (e == 0.0) { s = select(-1, 1, a.y == b.y); } return select(s, -s, sw); }
      fn column(a: vec3f, b: vec3f, c: vec3f, n: vec3f, ax: u32, i: i32, j: i32) { let ux = (ax + 1u) % 3u; let vx = (ax + 2u) % 3u; let a2 = axis2(a, ax); let b2 = axis2(b, ax); let c2 = axis2(c, ax); let p = vec2f(f32(i), f32(j)); let s = side(a2, b2, p); if (side(b2, c2, p) != s || side(c2, a2, p) != s) { return; }
        let d = a[ax] - ((p.x - a2.x) * n[ux] + (p.y - a2.y) * n[vx]) / n[ax]; let k = max(i32(floor(clamp(d, -8.0, 4096.0))) + 1, 0); if (k >= i32(u.dims[ax])) { return; } var q: vec3u; q[ux] = u32(i); q[vx] = u32(j); q[ax] = u32(k); atomicAdd(&crossings[vid(q)], s); }`; this.kCross = [gpu.kernel({ label: label + '.cross', code: pre + m.small }), gpu.kernel({ label: label + '.crossTiled', code: pre + m.large })]; }
    this.kWind = gpu.kernel({ label: label + '.wind', code: U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: SdfU; @group(0) @binding(1) var<storage, read> crossings: array<i32>; @group(0) @binding(2) var<storage, read_write> votes: array<u32>;
      @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { let ax = u.axis; let ux = (ax + 1u) % 3u; let vx = (ax + 2u) % 3u; if (id.x >= u.dims[ux] || id.y >= u.dims[vx]) { return; } var q: vec3u; q[ux] = id.x; q[vx] = id.y; var s = 0; for (var k = 0u; k < u.dims[ax]; k++) { q[ax] = k; let v = q.x + u.dims.x * (q.y + u.dims.y * q.z); s += crossings[v]; if (s != 0) { votes[v] += 1u; } } }` });
    this.kOut = gpu.kernel({ label: label + '.resolve', code: head + /* wgsl */`
      @group(0) @binding(3) var<storage, read> src: array<u32>; @group(0) @binding(4) var<storage, read> votes: array<u32>; @group(0) @binding(5) var sdfOut: texture_storage_3d<r32float, write>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (any(id >= u.dims)) { return; } let t = src[vid(id)]; var d = 1e6; if (t != 0xffffffffu) { d = triDist(vec3f(id), vtx(t * 3u), vtx(t * 3u + 1u), vtx(t * 3u + 2u)) * u.cell; } if (u.signed == 1u && votes[vid(id)] >= 2u) { d = -d; } textureStore(sdfOut, id, vec4f(d)); }` });
  }
  *_steps(mesh, triangles) {
    const g = this.gpu, b = { u: this.U, positions: mesh.positions, indices: mesh.indices }, tris = triangles ?? mesh.triangleCount, size = this.count * 4; if (!tris) throw new Error('MeshSDF: triangle count unknown; pass { triangles }'); this.a ||= g.buffer(size); this.b ||= g.buffer(size); this.c ||= g.buffer(size); this.U.set({ tris });
    const groups = Math.ceil(tris / 64), gx = Math.min(groups, 32768), gy = Math.ceil(groups / 32768); this.kFill.over({ u: this.U, buf: this.c }, this.dims); this.kFill.over({ u: this.U, buf: this.a }, this.dims);
    if (!this.tiles || this.tileCap < tris) { if (this.tiles) g.flush(); this._dropTiles(); const n = (this.tileCap = this.tiles === undefined ? tris : Math.ceil(tris * 1.25)); this.tiles = g.buffer(n * 16); this.tileScan = g.buffer(n * 16); this.scan = new GpuScan(g, n); this.ind = g.buffer(64); }
    const cap = Math.ceil(this.tileCap / 64); this.kTiles.run({ ...b, tiles: this.tiles }, Math.min(cap, 32768), Math.ceil(cap / 32768)); this.scan.run(this.tiles, this.tileScan); this.kArgs.run({ total: this.scan.total, ind: this.ind }); const T = { scan: this.tileScan, total: this.scan.total }, both = ([small, large], x, at) => { small.run(x, gx, gy); large.indirect({ ...x, ...T }, this.ind, at * 16); };
    both(this.kDist, { ...b, dist: this.c }, 0); yield; both(this.kId, { ...b, dist: this.c, ids: this.a }, 0); yield; const N = Math.max(...this.dims), steps = [1]; for (let s = 2 ** Math.ceil(Math.log2(N) - 1); s >= 1; s /= 2) steps.push(s); steps.push(1);
    for (const step of steps) { this.U.set({ step }); this.kFlood.over({ ...b, src: this.a, dst: this.b }, this.dims); [this.a, this.b] = [this.b, this.a]; yield; }
    g.clear(this.b); if (this.signed) for (let axis = 0; axis < 3; axis++) { const [ux, vx] = [(axis + 1) % 3, (axis + 2) % 3]; g.clear(this.c); this.U.set({ axis }); both(this.kCross, { ...b, crossings: this.c }, axis + 1); this.kWind.over({ u: this.U, crossings: this.c, votes: this.b }, this.dims[ux], this.dims[vx]); yield; }
    this.kOut.over({ ...b, src: this.a, votes: this.b, sdfOut: this.texture }, this.dims);
  }
  /** Record a rebuild into gpu.enc (every frame is fine for ≤ 128³). mesh: GpuMesh, or { positions: array<vec4f> buffer, indices: buffer } with { triangles }. After it, `ids` holds the nearest triangle per voxel. */
  run(mesh, { triangles } = {}) { for (const _ of this._steps(mesh, triangles)); return this; }
  /** Same, submitted in slices so that large grids never hold the GPU for long; then frees scratch memory unless keepScratch. */
  async build(mesh, { triangles, keepScratch = false } = {}) { for (const _ of this._steps(mesh, triangles)) await this.gpu.sync(); await this.gpu.sync(); if (!keepScratch) this.releaseScratch(); return this; }
  /** Nearest triangle id per voxel, array<u32>, x fastest (valid after run() or build({keepScratch:true})). */
  get ids() { return this.a; }
  releaseScratch() { for (const k of ['a', 'b', 'c']) { this[k]?.destroy(); this[k] = null; } this._dropTiles(); }
  _dropTiles() { if (!this.tiles) return; for (const k of ['tiles', 'tileScan', 'scan', 'ind']) { this[k].destroy(); this[k] = null; } }
  /** Await the volume as Float32Array, x fastest. */
  async readback() { const [w, h, d] = this.dims, bpr = Math.ceil(w * 4 / 256) * 256, b = this.gpu.buffer(bpr * h * d); this.gpu.enc.copyTextureToBuffer({ texture: this.texture.handle }, { buffer: b, bytesPerRow: bpr, rowsPerImage: h }, [w, h, d]); const r = await this.gpu.read(b); b.destroy(); if (bpr === w * 4) return r; const o = new Float32Array(w * h * d); for (let i = 0; i < h * d; i++) o.set(r.subarray(i * bpr / 4, i * bpr / 4 + w), i * w); return o; }
  destroy() { this.releaseScratch(); this.texture.destroy(); this.U.destroy(); }
}
