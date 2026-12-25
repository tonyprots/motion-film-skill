/**
 * tube-surface.js: a closed tube with a sculpted cross-section that carries a height field. Needs core/gpu.js and lib/mesh/curves.js.
 * The same surface is available as a displaced grid (raster), and as an analytic field for ray marching: point -> (along, around, distance).
 */
import { frames } from '../../lib/mesh/index.js';

export class TubeSurface {
  /** points: closed curve, ns even samples. radius(s, th) in metres, s in 0..1, th in radians. grid: resolution of the nearest-point volume. */
  constructor(gpu, points, { nt = 160, radius, grid = 96, detail = 1 }) {
    const ns = points.length, F = frames(points, { closed: true }), L = F[0].length, n = ns * nt; Object.assign(this, { gpu, ns, nt, length: L, detail, grid });
    const curve = new Float32Array(ns * 12), geo = new Float32Array(n * 4), relief = new Float32Array(n), R = new Float32Array(n);
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; let rmax = 0;
    for (let i = 0; i < ns; i++) {
      const f = F[i], a = F[(i + ns - 1) % ns], b = F[(i + 1) % ns], k = [0, 1, 2].map((q) => (b.t[q] - a.t[q]) / (2 * L / ns)); let mean = 0;
      for (let j = 0; j < nt; j++) { const r = radius(i / ns, j / nt * 2 * Math.PI); R[j * ns + i] = r; mean += r / nt; rmax = Math.max(rmax, r); }
      curve.set([...f.p, mean], i * 12); curve.set([...f.t, 0], i * 12 + 4); curve.set([...f.n, 0], i * 12 + 8);
      for (let j = 0; j < nt; j++) { const c = j * ns + i, th = j / nt * 2 * Math.PI, e = [0, 1, 2].map((q) => f.n[q] * Math.cos(th) + f.b[q] * Math.sin(th)), r = R[c];
        relief[c] = r - mean; geo.set([f.p[1] + e[1] * r, e[1], L / ns * Math.max(0.35, 1 - r * (k[0] * e[0] + k[1] * e[1] + k[2] * e[2])), r], c * 4); }
      for (let q = 0; q < 3; q++) { mn[q] = Math.min(mn[q], f.p[q]); mx[q] = Math.max(mx[q], f.p[q]); }
    }
    const pad = rmax + 0.12; this.min = mn.map((x) => x - pad); this.max = mx.map((x) => x + pad); this.geo = geo; this.relief = relief; this.points = F;
    this.curveBuf = gpu.buffer(curve); this.radiusBuf = gpu.buffer(R); this.near = gpu.buffer(grid ** 3 * 4);
    const U = ns * detail, V = nt * detail, idx = new Uint32Array(U * V * 6); let o = 0; // the grid, `detail` quads per cell; the seams are doubled so uv stays continuous
    for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) { const a = j * (U + 1) + i, b = a + 1, c = a + U + 1, d = c + 1; idx[o++] = a; idx[o++] = b; idx[o++] = d; idx[o++] = a; idx[o++] = d; idx[o++] = c; }
    this.indices = gpu.buffer(idx); this.indexCount = idx.length;
    gpu.kernel({ label: 'tubeNearest', code: /* wgsl */`
@group(0) @binding(0) var<storage, read> curve: array<vec4f>; @group(0) @binding(1) var<storage, read_write> near: array<u32>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = ${v3(this.min)} + (vec3f(g) + 0.5) / ${grid}.0 * (${v3(this.max)} - ${v3(this.min)}); var best = 1e9; var id = 0u;
  for (var i = 0u; i < ${ns}u; i++) { let c = curve[i * 3u]; let d = distance(p, c.xyz) - c.w; if (d < best) { best = d; id = i; } }
  near[(g.z * ${grid}u + g.y) * ${grid}u + g.x] = id; }` }).over({ curve: this.curveBuf, near: this.near }, [grid, grid, grid]); gpu.flush();
  }
  get surface() { return { ns: this.ns, nt: this.nt, length: this.length, geo: this.geo, relief: this.relief }; }
  binds(height) { return { tubeCurve: this.curveBuf, tubeRadius: this.radiusBuf, tubeNear: this.near, tubeHeight: height }; }
  /**
   * WGSL. tubeVertex(i) -> world position of grid vertex i. tubeFine(uv) -> smooth height, radius and derivatives (bicubic B-spline). tubeNormal(uv, f).
   * tubeHit(p) -> TubeHit { uv, d, dir }: signed distance estimate including the liquid. uv is in cells. dry: thickness that is invisible.
   */
  wgsl(group, first, dry) {
    const b = (k) => `@group(${group}) @binding(${first + k})`;
    return /* wgsl */`
${b(0)} var<storage, read> tubeCurve: array<vec4f>; ${b(1)} var<storage, read> tubeRadius: array<f32>; ${b(2)} var<storage, read> tubeNear: array<u32>; ${b(3)} var<storage, read> tubeHeight: array<f32>;
const TNS = ${this.ns}; const TNT = ${this.nt}; const TDRY = ${dry.toFixed(6)}; const TLO = ${v3(this.min)}; const THI = ${v3(this.max)}; const TCELL = ${(this.length / this.ns).toFixed(7)}; const TTH = ${(2 * Math.PI / this.nt).toFixed(8)};
fn tubeAt(i: i32, j: i32) -> vec2f { let k = ((j + TNT) % TNT) * TNS + (i + 2 * TNS) % TNS; return vec2f(tubeHeight[k], tubeRadius[k]); }
struct Tri { p: vec3f, r: f32, t: vec3f, n: vec3f };
fn tubeFrame(s: f32) -> Tri { let f = floor(s); let a = u32((i32(f) + 2 * TNS) % TNS) * 3u; let b = u32((i32(f) + 1 + 2 * TNS) % TNS) * 3u; let u = s - f; var o: Tri; let q = mix(tubeCurve[a], tubeCurve[b], u); o.p = q.xyz; o.r = q.w; o.t = normalize(mix(tubeCurve[a + 1u].xyz, tubeCurve[b + 1u].xyz, u)); let n = mix(tubeCurve[a + 2u].xyz, tubeCurve[b + 2u].xyz, u); o.n = normalize(n - o.t * dot(n, o.t)); return o; }
fn bs(f: f32) -> vec4f { let g = 1.0 - f; return vec4f(g * g * g, 3.0 * f * f * f - 6.0 * f * f + 4.0, 3.0 * g * g * g - 6.0 * g * g + 4.0, f * f * f) / 6.0; }
fn bd(f: f32) -> vec4f { let g = 1.0 - f; return vec4f(-g * g, 3.0 * f * f - 4.0 * f, -3.0 * g * g + 4.0 * g, f * f) * 0.5; }
struct Fine { h: f32, r: f32, dh: vec2f, dr: vec2f };                       // derivatives per cell
fn tubeFine(uv: vec2f) -> Fine { let c = floor(uv); let f = uv - c; let wx = bs(f.x); let wy = bs(f.y); let dx = bd(f.x); let dy = bd(f.y); var o: Fine; for (var j = 0; j < 4; j++) { for (var i = 0; i < 4; i++) { let s = tubeAt(i32(c.x) + i - 1, i32(c.y) + j - 1); let w = wx[i] * wy[j]; let g = vec2f(dx[i] * wy[j], wx[i] * dy[j]); o.h += w * s.x; o.r += w * s.y; o.dh += g * s.x; o.dr += g * s.y; } } return o; }
fn tubeOffset(h: f32) -> f32 { return max(h - TDRY, 0.0); }
fn tubePoint(uv: vec2f, rho: f32) -> vec3f { let f = tubeFrame(uv.x); let th = uv.y * TTH; return f.p + (f.n * cos(th) + cross(f.t, f.n) * sin(th)) * rho; }
fn tubeNormalOf(uv: vec2f, rho: f32, d: vec2f) -> vec3f { let f = tubeFrame(uv.x); let g = tubeFrame(uv.x + 1.0); let th = uv.y * TTH; let b = cross(f.t, f.n); let e = f.n * cos(th) + b * sin(th); let e2 = b * cos(th) - f.n * sin(th); let st = max(1.0 + rho * dot(g.t - f.t, -e) / TCELL, 0.3); return normalize(e - e2 * (d.y / (TTH * rho)) - f.t * (d.x / (TCELL * st))); }
fn tubeVertexUV(i: u32) -> vec2f { let U = ${ns_(this)}u; return vec2f(f32(i % U), f32(i / U)) / ${this.detail}.0; }
struct TubeHit { uv: vec2f, d: f32, h: f32, dir: vec3f };
fn tubeHit(p: vec3f) -> TubeHit {
  var o: TubeHit; let q = clamp(p, TLO, THI); let out = distance(p, q); if (out > 0.02) { o.d = out + 0.02; return o; }
  let g = vec3u(clamp((q - TLO) / (THI - TLO) * ${this.grid}.0, vec3f(0.0), vec3f(${this.grid - 1}.0))); var s = f32(tubeNear[(g.z * ${this.grid}u + g.y) * ${this.grid}u + g.x]);
  for (var k = 0; k < 2; k++) { let i = u32((i32(round(s)) + 2 * TNS) % TNS) * 3u; let c = tubeCurve[i].xyz; let t = tubeCurve[i + 1u].xyz; let v = p - c; s = round(s) + clamp(dot(v, t) / TCELL, -7.0, 7.0); }
  let f = tubeFrame(s); let v = p - f.p; let l = length(v); o.dir = v / max(l, 1e-6);
  if (l - f.r > 0.1) { o.d = l - f.r - 0.07; return o; }
  o.uv = vec2f(s, atan2(dot(v, cross(f.t, f.n)), dot(v, f.n)) / TTH + f32(TNT)); let c = floor(o.uv); let w = o.uv - c; let i = i32(c.x); let j = i32(c.y);
  let m = mix(mix(tubeAt(i, j), tubeAt(i + 1, j), w.x), mix(tubeAt(i, j + 1), tubeAt(i + 1, j + 1), w.x), w.y); o.h = m.x; o.d = l - m.y - tubeOffset(m.x); return o; }
`;
  }
  /** Draw the displaced grid inside an open pass; the vertex shader calls tubeVertexUV(vertex_index). */
  draw(pass, raster, binds) { raster.drawIndexed(pass, binds, this.indices, this.indexCount); }
  destroy() { for (const b of [this.curveBuf, this.radiusBuf, this.near, this.indices]) b.destroy(); }
}
const ns_ = (t) => t.ns * t.detail + 1;
const v3 = (v) => `vec3f(${v.map((x) => x.toFixed(6)).join(', ')})`;
