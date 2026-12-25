/** lib/mesh/gpumesh.js — meshes on the GPU: one storage layout shared by uploaded meshes and extracted isosurfaces. */
import { smoothNormals } from './normals.js';
import { bounds, positionGroups } from './topology.js';

/** Base: { positions: array<vec4f>, normals: array<vec4f>, indices: array<u32> } storage buffers, drawn by vertex pulling. */
export class GpuMesh {
  /** Upload a CPU mesh. Missing normals are computed. positions.w = `attribute[i]` or 1. Optional uvs become `uvs: array<vec2f>`. */
  constructor(gpu, mesh, { attribute, label = 'mesh' } = {}) {
    if (!mesh.normals) mesh = smoothNormals({ ...mesh }); const n = mesh.positions.length / 3, P = new Float32Array(n * 4), N = new Float32Array(n * 4); for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) { P[i * 4 + k] = mesh.positions[i * 3 + k]; N[i * 4 + k] = mesh.normals[i * 3 + k]; } P[i * 4 + 3] = attribute ? attribute[i] : 1; }
    this.gpu = gpu; this.vertexCount = n; this.indexCount = mesh.indices.length; this.triangleCount = this.indexCount / 3; this.positions = gpu.buffer(P, { label: label + '.positions' }); this.normals = gpu.buffer(N, { label: label + '.normals' }); this.indices = gpu.buffer(mesh.indices, { label: label + '.indices' }); if (mesh.uvs) this.uvs = gpu.buffer(mesh.uvs, { label: label + '.uvs' }); this.bounds = bounds(mesh); this.source = mesh; this.attribute = attribute;
  }
  /** Replace positions (and normals) from the CPU, same vertex count and indices. Omitted normals are recomputed. Submits pending work first, so call it outside a render pass. */
  update({ positions, normals, attribute }) {
    const n = this.vertexCount; if (positions.length !== n * 3) throw new Error(`GpuMesh.update: ${positions.length / 3} vertices given, ${n} expected`); if (attribute) this.attribute = attribute; const P = (this._p ||= new Float32Array(n * 4)), N = (this._n ||= new Float32Array(n * 4));
    for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) P[i * 4 + k] = positions[i * 3 + k]; P[i * 4 + 3] = this.attribute ? this.attribute[i] : 1; } this.gpu.flush(); this.gpu.write(this.positions, P); this.bounds = bounds({ positions });
    if (normals) { for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) N[i * 4 + k] = normals[i * 3 + k]; this.gpu.write(this.normals, N); } else this.computeNormals(); return this;
  }
  /**
   * Recompute `normals` on the GPU from the current `positions` buffer (angle weighted), after a compute shader or update() has moved vertices.
   * uv seams stay smooth and hard edges stay hard: vertices share faces when they coincided and had the same normal in the uploaded mesh.
   */
  computeNormals() {
    const g = this.gpu, n = this.vertexCount;
    if (!this._off) {
      const { positions: P, normals: N, indices: I } = this.source, { remap, count } = positionGroups(P, bounds(this.source).diagonal * 1e-6), rep = new Uint32Array(n), reps = Array.from({ length: count }, () => []);
      for (let v = 0; v < n; v++) { const L = reps[remap[v]], a = v * 3; let r = L.find((w) => N[a] * N[w * 3] + N[a + 1] * N[w * 3 + 1] + N[a + 2] * N[w * 3 + 2] > 0.999); if (r === undefined) L.push((r = v)); rep[v] = r; }
      const size = new Uint32Array(n); for (const i of I) size[rep[i]]++; const start = new Uint32Array(n + 1); for (let v = 0; v < n; v++) start[v + 1] = start[v] + size[v]; const at = start.slice(), corners = new Uint32Array(I.length); I.forEach((v, c) => { corners[at[rep[v]]++] = c; });
      const range = new Uint32Array(n * 2); for (let v = 0; v < n; v++) { range[v * 2] = start[rep[v]]; range[v * 2 + 1] = start[rep[v] + 1]; } this._off = g.buffer(range); this._cor = g.buffer(corners);
    }
    const k = (g._meshNormals ||= g.kernel({ label: 'mesh.normals', code: /* wgsl */`
      @group(0) @binding(0) var<storage, read> positions: array<vec4f>; @group(0) @binding(1) var<storage, read> indices: array<u32>; @group(0) @binding(2) var<storage, read> range: array<vec2u>; @group(0) @binding(3) var<storage, read> corners: array<u32>; @group(0) @binding(4) var<storage, read_write> normals: array<vec4f>;
      @compute @workgroup_size(64) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) { let v = (w.x + w.y * 32768u) * 64u + li; if (v >= arrayLength(&range)) { return; } let r = range[v]; var s = vec3f(0.0);
        for (var i = r.x; i < r.y; i++) { let c = corners[i]; let f = c - c % 3u; let p = positions[indices[c]].xyz; let a = positions[indices[f + (c + 1u) % 3u]].xyz - p; let b = positions[indices[f + (c + 2u) % 3u]].xyz - p; let x = cross(a, b); let l = length(x); if (l > 0.0) { s += x / l * atan2(l, dot(a, b)); } }
        let l = length(s); if (l > 1e-12) { normals[v] = vec4f(s / l, normals[v].w); } }` })), groups = Math.ceil(n / 64);
    k.run({ positions: this.positions, indices: this.indices, range: this._off, corners: this._cor, normals: this.normals }, Math.min(groups, 32768), Math.ceil(groups / 32768)); return this;
  }
  /** Resources by their conventional WGSL names. */
  get binds() { return { positions: this.positions, normals: this.normals, indices: this.indices, ...(this.uvs ? { uvs: this.uvs } : {}) }; }
  /** Indexed draw. In the vertex shader @builtin(vertex_index) is already the vertex id: positions[vi]. */
  draw(pass, raster, binds, instances = 1) { raster.drawIndexed(pass, { ...this.binds, ...binds }, this.indices, this.indexCount, instances); }
  /** Non-indexed draw: the vertex shader pulls indices[vi] itself, so vi % 3 is the triangle corner (barycentrics, wireframe). */
  drawPulled(pass, raster, binds, instances = 1) { raster.draw(pass, { ...this.binds, ...binds }, this.indexCount, instances); }
  destroy() { for (const b of [this.positions, this.normals, this.indices, this.uvs, this._off, this._cor]) b?.destroy(); }
}

/** Exclusive prefix sum over vec4u elements: scan.run(src, dst); the grand total lands in scan.total (one vec4u). Records commands only. */
export class GpuScan {
  constructor(gpu, count) {
    this.gpu = gpu; this.count = count; this.sizes = [count]; while (this.sizes.at(-1) > 1) this.sizes.push(Math.ceil(this.sizes.at(-1) / 256)); if (this.sizes.length === 1) this.sizes.push(1);
    this.sums = this.sizes.slice(1).map((n) => gpu.buffer(n * 16, { label: 'scan.sums' })); this.scans = this.sizes.slice(1, -1).map((n) => gpu.buffer(n * 16, { label: 'scan.level' })); this.zero = gpu.buffer(new Uint32Array(4)); this.total = this.sums.at(-1);
    this.U = this.sizes.slice(0, -1).map((n) => gpu.uniforms('ScanU', { n: 'u32' }, { n }));
    const head = this.U[0].wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: ScanU; @group(0) @binding(1) var<storage, read> src: array<vec4u>; @group(0) @binding(2) var<storage, read_write> dst: array<vec4u>; @group(0) @binding(3) var<storage, read> parent: array<vec4u>;
      var<workgroup> a: array<vec4u, 256>; var<workgroup> b: array<vec4u, 256>;`;
    this.reduce = gpu.kernel({ label: 'scan.reduce', code: head + /* wgsl */`
      @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32, @builtin(workgroup_id) g: vec3u) {
        if (id.x < u.n) { a[li] = src[id.x]; } else { a[li] = vec4u(0u); }
        for (var s = 128u; s > 0u; s >>= 1u) { workgroupBarrier(); if (li < s) { a[li] += a[li + s]; } }
        workgroupBarrier(); if (li == 0u) { dst[g.x] = a[0]; } }` });
    this.down = gpu.kernel({ label: 'scan.down', code: head + /* wgsl */`
      @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32, @builtin(workgroup_id) g: vec3u) {
        if (li == 0u) { a[0] = parent[g.x]; } else if (id.x <= u.n) { a[li] = src[id.x - 1u]; } else { a[li] = vec4u(0u); }
        for (var k = 0u; k < 4u; k++) { let s = 1u << (2u * k); // two Hillis-Steele steps per pass (span s and 2s) through a and b
          workgroupBarrier(); if (li >= s) { b[li] = a[li] + a[li - s]; } else { b[li] = a[li]; }
          workgroupBarrier(); if (li >= 2u * s) { a[li] = b[li] + b[li - 2u * s]; } else { a[li] = b[li]; } }
        workgroupBarrier(); if (id.x < u.n) { dst[id.x] = a[li]; } }` });
  }
  run(src, dst) {
    const L = this.sizes.length - 1; for (let l = 0; l < L; l++) this.reduce.over({ u: this.U[l], src: l ? this.sums[l - 1] : src, dst: this.sums[l] }, this.sizes[l]);
    for (let l = L - 1; l >= 0; l--) this.down.over({ u: this.U[l], src: l ? this.sums[l - 1] : src, dst: l ? this.scans[l - 1] : dst, parent: l === L - 1 ? this.zero : this.scans[l] }, this.sizes[l]);
  }
  destroy() { for (const b of [...this.sums, ...this.scans, this.zero]) b.destroy(); this.U.forEach((u) => u.destroy()); }
}
