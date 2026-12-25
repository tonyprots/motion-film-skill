/** light-grid.js — self-shadowing for millions of thread points: splat their cross-section into a 3D grid, then march every cell toward the key light and the sky. */
export class LightGrid {
  /** @param {object} o { size: cells per side, extent: half size of the cube in world units } */
  constructor(gpu, { size = 128, extent = 14 } = {}) {
    this.gpu = gpu; this.size = size; this.extent = extent; const n3 = [size, size, size];
    this.cells = gpu.buffer(size ** 3 * 4); this.raw = gpu.texture({ size: n3, format: 'rgba16float', label: 'silk-density' }); this.tex = gpu.texture({ size: n3, format: 'rgba16float', label: 'silk-light' });
    this.U = gpu.uniforms('GridU', { dir: 'vec3f', extent: 'f32', n: 'i32', stride: 'u32', points: 'u32', lines: 'u32', width: 'f32' }, { extent, n: size });
    const head = this.U.wgsl + '@group(0) @binding(0) var<uniform> g: GridU;\n';
    this.kSplat = gpu.kernel({ label: 'grid-splat', code: head + /* wgsl */`
@group(0) @binding(1) var<storage, read_write> cells: array<atomic<u32>>; @group(0) @binding(2) var<storage, read> pos: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { let line = id.y * g.stride; if (id.x + 1u >= g.points || line >= g.lines) { return; } let k = line * g.points + id.x; let a = pos[k].xyz; let d = pos[k + 1u].xyz - a; let cell = 2.0 * g.extent / f32(g.n); let m = min(length(d), 1.5) * 0.5 * g.width * f32(g.stride) / (cell * cell) * 4096.0;
  for (var h = 0; h < 2; h++) { let q = ((a + d * (0.25 + 0.5 * f32(h))) / g.extent * 0.5 + 0.5) * f32(g.n) - 0.5; let b = floor(q); let f = q - b;
    for (var j = 0; j < 8; j++) { let o = vec3i(j & 1, (j >> 1) & 1, j >> 2); let c = vec3i(b) + o; if (any(c < vec3i(0)) || any(c >= vec3i(g.n))) { continue; } let w = mix(1.0 - f, f, vec3f(o)); atomicAdd(&cells[c.x + g.n * (c.y + g.n * c.z)], u32(m * w.x * w.y * w.z + 0.5)); } } }` });
    this.kResolve = gpu.kernel({ label: 'grid-resolve', code: head + /* wgsl */`
@group(0) @binding(1) var<storage, read> cells: array<u32>; @group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { let c = vec3i(id); if (any(c >= vec3i(g.n))) { return; } var s = 0.0; var k = array(0.07, 0.24, 0.38, 0.24, 0.07);
  for (var z = -2; z < 3; z++) { for (var y = -2; y < 3; y++) { for (var x = -2; x < 3; x++) { let q = clamp(c + vec3i(x, y, z), vec3i(0), vec3i(g.n - 1)); s += f32(cells[q.x + g.n * (q.y + g.n * q.z)]) * k[x + 2] * k[y + 2] * k[z + 2]; } } } textureStore(dst, c, vec4f(s / 4096.0)); }` });
    this.kMarch = gpu.kernel({ label: 'grid-march', code: head + /* wgsl */`
@group(0) @binding(1) var raw: texture_3d<f32>; @group(0) @binding(2) var smp: sampler; @group(0) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
fn tau(c: vec3f, d: vec3f, first: f32) -> f32 { var t = first; var s = 0.0; for (var i = 0; i < 40; i++) { let h = 1.0 + 0.045 * t; let q = (c + d * (t + 0.5 * h)) / f32(g.n); if (any(q < vec3f(0.0)) || any(q > vec3f(1.0))) { break; } s += textureSampleLevel(raw, smp, q, 0.0).x * h; t += h; } return s; }
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (any(id >= vec3u(u32(g.n)))) { return; } let c = vec3f(id) + 0.5;
  var sky = 0.0; for (var i = 0; i < 5; i++) { let a = f32(i) * 1.2566; let d = select(normalize(vec3f(cos(a), 0.75, sin(a))), vec3f(0.0, 1.0, 0.0), i == 4); sky += exp(-0.7 * tau(c, d, 2.0)); }
  textureStore(dst, id, vec4f(tau(c, g.dir, 2.5), sky / 5.0, 0.0, 1.0)); }` });
  }
  /** positions: vec4f buffer, lines*points long. width: thread width in world units. dir: toward the light. Every `stride`-th thread is splatted, weighted for the ones it stands for. */
  update({ positions, lines, points, width, dir, stride = 2 }) {
    this.U.set({ dir, stride, points, lines, width }); const g = this.U, n = this.size; this.gpu.clear(this.cells);
    this.kSplat.over({ g, cells: this.cells, pos: positions }, points, Math.ceil(lines / stride)); this.kResolve.over({ g, cells: this.cells, dst: this.raw }, n, n, n); this.kMarch.over({ g, raw: this.raw, smp: this.gpu.samplers.linear, dst: this.tex }, n, n, n);
  }
  destroy() { for (const r of [this.cells, this.raw, this.tex, this.U]) r.destroy(); }
}
