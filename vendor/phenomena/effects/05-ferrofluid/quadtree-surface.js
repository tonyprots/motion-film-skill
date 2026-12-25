/**
 * Ray tracing of a dynamic parametric surface. The grid topology is its own acceleration structure:
 * an implicit quadtree of bounding boxes over (cells x cells) quads, refitted on the GPU in well under a millisecond.
 * Fill `positions` ((cells+1)^2 vec4f: xyz + validity, quads with w <= 0 everywhere are holes), call refit(), include wgsl().
 * Standalone: needs only core/gpu.js.
 */
export class QuadtreeSurface {
  constructor(gpu, cells) {
    this.gpu = gpu; this.cells = cells; this.verts = cells + 1; this.leaf = cells / 2; this.levels = Math.log2(this.leaf) + 1;
    this.positions = gpu.buffer(this.verts ** 2 * 16); this.nodes = gpu.buffer(Math.ceil((4 * this.leaf ** 2 - 1) / 3) * 32); this.u = gpu.uniforms('QU', { level: 'u32' });
    const head = /* wgsl */`${this.u.wgsl}
const S = ${this.leaf}u; const V = ${this.verts}u;
@group(0) @binding(0) var<uniform> qu: QU; @group(0) @binding(1) var<storage, read> positions: array<vec4f>; @group(0) @binding(2) var<storage, read_write> nodes: array<vec4f>;
fn off(l: u32) -> u32 { let s = S >> l; return (4u * S * S - 4u * s * s) / 3u; }`;
    this.kl = gpu.kernel({ label: 'quadtreeLeaves', code: head + /* wgsl */`@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) { var lo = vec3f(1e9); var hi = vec3f(-1e9); var w = -1.0;
      for (var y = 0u; y < 3u; y++) { for (var x = 0u; x < 3u; x++) { let p = positions[(g.y * 2u + y) * V + g.x * 2u + x]; lo = min(lo, p.xyz); hi = max(hi, p.xyz); w = max(w, p.w); } }
      if (w <= 0.0) { lo = vec3f(1e9); hi = vec3f(-1e9); } let n = 2u * (g.y * S + g.x); nodes[n] = vec4f(lo, 0.0); nodes[n + 1u] = vec4f(hi, 0.0); }` });
    this.ku = gpu.kernel({ label: 'quadtreeRefit', code: head + /* wgsl */`@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) { let s = S >> qu.level; if (g.x >= s || g.y >= s) { return; } let a = off(qu.level - 1u); var lo = vec4f(1e9); var hi = vec4f(-1e9);
      for (var k = 0u; k < 4u; k++) { let n = 2u * (a + (g.y * 2u + (k >> 1u)) * s * 2u + g.x * 2u + (k & 1u)); lo = min(lo, nodes[n]); hi = max(hi, nodes[n + 1u]); } let m = 2u * (off(qu.level) + g.y * s + g.x); nodes[m] = lo; nodes[m + 1u] = hi; }` });
  }
  refit() { const b = { positions: this.positions, nodes: this.nodes }; this.kl.over({ ...b }, this.leaf, this.leaf); for (let l = 1; l < this.levels; l++) { this.u.set({ level: l }); this.ku.over({ ...b, qu: this.u }, this.leaf >> l, this.leaf >> l); } }
  /** WGSL for `trace_<name>(o, d, tmax) -> SurfHit` and `normal_<name>(hit)`. Bind <name>Pos and <name>Nodes. */
  wgsl(name, firstBinding) {
    return /* wgsl */`
@group(0) @binding(${firstBinding}) var<storage, read> ${name}Pos: array<vec4f>;
@group(0) @binding(${firstBinding + 1}) var<storage, read> ${name}Nodes: array<vec4f>;
fn tri_${name}(o: vec3f, d: vec3f, a: vec3f, b: vec3f, c: vec3f) -> vec3f { let e1 = b - a; let e2 = c - a; let p = cross(d, e2); let det = dot(e1, p); if (abs(det) < 1e-20) { return vec3f(-1.0); } let s = (o - a) / det; let u = dot(s, p); let q = cross(s, e1); let v = dot(d, q); if (u < -1e-5 || v < -1e-5 || u + v > 1.00001) { return vec3f(-1.0); } return vec3f(dot(e2, q), u, v); }
fn trace_${name}(o: vec3f, d: vec3f, tmax: f32) -> SurfHit {
  var best = SurfHit(tmax, vec2u(0u), vec2f(0.0), 0.0); let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9)); let near = select(0u, 1u, d.x < 0.0) | select(0u, 2u, d.z < 0.0);
  var st: array<u32, 40>; var sp = 1; st[0] = ${this.levels - 1}u << 26u;
  while (sp > 0) { sp--; let n = st[sp]; let l = n >> 26u; let y = (n >> 13u) & 8191u; let x = n & 8191u; let s = ${this.leaf}u >> l; let id = 2u * ((4u * ${this.leaf}u * ${this.leaf}u - 4u * s * s) / 3u + y * s + x);
    let lo = ${name}Nodes[id].xyz; let hi = ${name}Nodes[id + 1u].xyz; if (lo.x > hi.x) { continue; } let ta = (lo - 1e-5 - o) * inv; let tb = (hi + 1e-5 - o) * inv; let mn = min(ta, tb); let mx = max(ta, tb); let t0 = max(max(mn.x, mn.y), max(mn.z, 0.0)); if (t0 > min(min(mx.x, mx.y), min(mx.z, best.t))) { continue; }
    if (l > 0u) { for (var k = 0u; k < 4u; k++) { let c = near ^ (3u - k); st[sp] = ((l - 1u) << 26u) | ((y * 2u + (c >> 1u)) << 13u) | (x * 2u + (c & 1u)); sp++; } continue; }
    for (var k = 0u; k < 4u; k++) { let c = vec2u(x * 2u + (k & 1u), y * 2u + (k >> 1u)); let i = c.y * ${this.verts}u + c.x; let p00 = ${name}Pos[i]; let p10 = ${name}Pos[i + 1u]; let p01 = ${name}Pos[i + ${this.verts}u]; let p11 = ${name}Pos[i + ${this.verts + 1}u]; if (max(max(p00.w, p10.w), max(p01.w, p11.w)) <= 0.0) { continue; }
      let A = tri_${name}(o, d, p00.xyz, p10.xyz, p01.xyz); if (A.x > 0.0 && A.x < best.t) { best = SurfHit(A.x, c, A.yz, mix(mix(p00.w, p10.w, A.y), p01.w, A.z)); }
      let B = tri_${name}(o, d, p11.xyz, p01.xyz, p10.xyz); if (B.x > 0.0 && B.x < best.t) { best = SurfHit(B.x, c, vec2f(1.0) - B.yz, mix(mix(p11.w, p01.w, B.y), p10.w, B.z)); } } }
  return best; }
fn vn_${name}(c: vec2u) -> vec3f { let m = vec2i(${this.cells}); let i = vec2i(c); let l = max(i - 1, vec2i(0)); let h = min(i + 1, m); let V = ${this.verts}; return normalize(cross(${name}Pos[h.y * V + i.x].xyz - ${name}Pos[l.y * V + i.x].xyz, ${name}Pos[i.y * V + h.x].xyz - ${name}Pos[i.y * V + l.x].xyz)); }
// Smooth normal: bilinear blend of the four vertex normals.
fn normal_${name}(h: SurfHit) -> vec3f { return normalize(mix(mix(vn_${name}(h.cell), vn_${name}(h.cell + vec2u(1u, 0u)), h.uv.x), mix(vn_${name}(h.cell + vec2u(0u, 1u)), vn_${name}(h.cell + vec2u(1u, 1u)), h.uv.x), h.uv.y)); }
`; }
  destroy() { this.positions.destroy(); this.nodes.destroy(); this.u.destroy(); }
}
export const SURF_HIT = /* wgsl */`struct SurfHit { t: f32, cell: vec2u, uv: vec2f, w: f32 }\n`;
