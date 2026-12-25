/**
 * curve-tracer.js: ray tracing of liquid threads and drops as smooth implicit curves.
 *
 * Node chains (position, signed squared radius) are read as cubic B-splines (curvature-continuous, so refraction shows no facets); interpolating the squared radius makes a drop an exact sphere
 * and lets a pinched neck close smoothly. A uniform grid with sorted lists is rebuilt on the GPU whenever nodes move; rays walk it with a
 * coarse occupancy level and sphere trace the blended field of the few curves in each cell. Works from outside and from inside the liquid.
 */
import { PrefixSum } from '../../lib/mpm/scan.js';

/** WGSL: `waterHit(o, d, tmax, sgn) -> WHit { t, n, hit }`. sgn = 1 outside, -1 inside the liquid. n points out of the liquid. */
export const tracerWGSL = (U, group = 1) => /* wgsl */`
${U.wgsl}
@group(${group}) @binding(0) var<uniform> W: Curves;
@group(${group}) @binding(1) var<storage, read> wNodes: array<vec4f>;
@group(${group}) @binding(2) var<storage, read> wStart: array<u32>;
@group(${group}) @binding(3) var<storage, read> wList: array<u32>;
@group(${group}) @binding(4) var<storage, read> wBlocks: array<u32>;
struct WHit { t: f32, hit: bool, n: vec3f }
fn wave(g: f32, k: f32) -> f32 { let a = g * k; return a - 6.2831853 * floor(a / 6.2831853); } // wrap before adding the fine part: keeps the normals free of float noise
fn wCurve(i: u32, p: vec3f) -> vec2f { // x: squared distance to the axis, y: field. Uniform cubic B-spline span i .. i + 1
  if (i >= W.drops) { let b = wNodes[i]; let v = p - b.xyz; let r2 = dot(v, v); return vec2f(r2, (r2 - b.w) / (sqrt(r2) + sqrt(max(b.w, 0.0)) + 1e-6)); }
  let a = wNodes[i - 1u]; let b = wNodes[i]; let c = wNodes[i + 1u]; let e = wNodes[i + 2u]; let c0 = (a + 4.0 * b + c) / 6.0; let c1 = (c - a) * 0.5; let c2 = (a - 2.0 * b + c) * 0.5; let c3 = (e - a + 3.0 * (b - c)) / 6.0;
  let ch = c1.xyz + c2.xyz + c3.xyz; var t = clamp(dot(p - c0.xyz, ch) / max(dot(ch, ch), 1e-14), 0.0, 1.0); var dq = vec4f(0.0);
  { let v = p - c0.xyz - t * ch; let r2 = dot(v, v); let far = sqrt(r2) - W.swell * sqrt(max(max(c0.w, c0.w + c1.w + c2.w + c3.w), max(max(b.w, c.w), 0.0))) - 0.2 * length(ch); if (far > W.blend + 0.3 * W.r0) { return vec2f(r2, far); } } // clearly outside: a chord bound is enough
  for (var k = 0; k < 3; k++) { let q = c0 + t * (c1 + t * (c2 + t * c3)); dq = c1 + t * (2.0 * c2 + 3.0 * t * c3); t = clamp(t + dot(p - q.xyz, dq.xyz) / max(dot(dq.xyz, dq.xyz), 1e-14), 0.0, 1.0); }
  let q = c0 + t * (c1 + t * (c2 + t * c3)); let v = p - q.xyz; let r2 = dot(v, v); let sl = 0.5 * dq.w; let l2 = max(dot(dq.xyz, dq.xyz), 1e-14);
  var f = (r2 - q.w) / max(2.0 * sqrt(r2 + min(sl * sl / l2, 1.2 * max(q.w, 0.0)) + 0.02 * W.r0 * W.r0), sqrt(r2) + sqrt(max(q.w, 0.0)));
  // surface relief: an elliptic (m = 2) wave that travels and turns with the flow, plus capillary ripples standing upstream of each crossing
  if (f > 0.5 * W.r0) { f -= (W.swell - 1.0) * 0.2 * W.r0; } else if (q.w > 0.0) { let r = sqrt(q.w); let x = f32(i % W.perCell) + t; let T = dq.xyz / sqrt(l2); let e1 = cross(T, W.axis); let e2 = cross(T, e1); let m = 1.0 / ((r2 + 0.15 * q.w) * (dot(e1, e1) + 0.02)); let u1 = dot(v, e1); let u2 = dot(v, e2);
    let g = f32(i) * W.waveK - W.phase; let pa = wave(g, 1.0) + t * W.waveK; let pb = wave(g, 0.61) + t * W.waveK * 0.61; let pc = wave(g, 0.83) + t * W.waveK * 0.83; let A = sin(pa) + 0.6 * sin(pb + 1.7); let B = cos(pc + 0.6); let cx = x / f32(W.perCell);
    f -= r * smoothstep(1.9, 1.15, r / W.r0) * (W.relief * m * ((u1 * u1 - u2 * u2) * A + 2.0 * u1 * u2 * B) + W.capillary * 6.0 * cx * exp(-5.0 * cx) * sin(cx * 34.0 + 0.4 * sin(pa))); }
  return vec2f(r2, f);
}
fn wBlend(a: f32, b: f32) -> f32 { let h = max(W.blend - abs(a - b), 0.0) / W.blend; return min(a, b) - h * h * W.blend * 0.25; }
var<private> wNear: array<u32, 32>;
// keep only the curves of a cell that the ray can touch
fn wCull(o: vec3f, d: vec3f, s: u32, e: u32) -> u32 { var n = 0u; for (var k = s; k < e; k++) { let i = wList[k]; let b = wNodes[i]; if (i >= W.drops) { let v = b.xyz - o; let w = v - d * dot(v, d); let r = sqrt(max(b.w, 0.0)) + W.blend; if (dot(w, w) < r * r && n < 32u) { wNear[n] = i; n++; } continue; } let c = wNodes[i + 1u]; let m = 0.5 * (b.xyz + c.xyz); let v = m - o; let w = v - d * dot(v, d); let r = sqrt(max(max(b.w, c.w), max(max(wNodes[i - 1u].w, wNodes[i + 2u].w), 0.0))) * W.swell + W.blend + 0.75 * distance(b.xyz, c.xyz); if (dot(w, w) < r * r && n < 32u) { wNear[n] = i; n++; } } return n; }
fn wField(p: vec3f, n: u32) -> f32 {
  var d = 1e3; var run = vec2f(1e9, 1e3); var last = 0xfffffff0u;
  for (var k = 0u; k < n; k++) { let i = wNear[k]; if (i != last + 1u || i >= W.drops) { d = wBlend(d, run.y); run = vec2f(1e9, 1e3); } last = i; let c = wCurve(i, p); if (c.y < run.y) { run = c; } }
  return wBlend(d, run.y);
}
fn waterHit(o: vec3f, d: vec3f, tmax: f32, sgn: f32) -> WHit {
  let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9)); let lo = W.origin; let hi = W.origin + vec3f(W.dims) * W.cell; let ta = (lo - o) * inv; let tb = (hi - o) * inv; let tn = min(ta, tb); let tf = max(ta, tb);
  var t = max(max(tn.x, max(tn.y, tn.z)), 0.0); let end = min(min(tf.x, min(tf.y, tf.z)), tmax); var r = WHit(end, false, vec3f(0.0)); let nudge = W.cell * 1e-3; let free = t + 0.15 * W.r0; var armed = false; // a ray that starts on the surface must first move off it
  // integer DDA (cells, and 4^3 blocks where nothing is stored): no epsilon stepping, so no ray can stall or slip between cells
  var c = clamp(vec3i(floor((o + d * t - lo) / W.cell)), vec3i(0), vec3i(W.dims) - 1); let up = d > vec3f(0.0); let sg = select(vec3i(-1), vec3i(1), up); let bd = (W.dims + 3u) / 4u;
  for (var it = 0; it < 400; it++) {
    if (t >= end || any(c < vec3i(0)) || any(c >= vec3i(W.dims))) { break; } let b = c / 4;
    if (wBlocks[u32(b.x) + bd.x * (u32(b.y) + bd.y * u32(b.z))] == 0u) { let q = (lo + vec3f(select(b, b + 1, up)) * 4.0 * W.cell - o) * inv; let tx = min(q.x, min(q.y, q.z)); var g = clamp(vec3i(floor((o + d * tx - lo) / W.cell)), b * 4, b * 4 + 3);
      g = select(g, select(b * 4 - 1, b * 4 + 4, up), q == vec3f(tx)); c = g; t = max(t, tx); continue; }
    let ci = u32(c.x) + W.dims.x * (u32(c.y) + W.dims.y * u32(c.z)); let s = wStart[ci]; let e = wStart[ci + 1u]; let q = (lo + vec3f(select(c, c + 1, up)) * W.cell - o) * inv; let tx = min(q.x, min(q.y, q.z)); let ex = max(tx, t) + nudge;
    let t0 = t; if (e > s) { let near = wCull(o, d, s, e); if (near > 0u) { var tp = t; var fp = 0.0; for (var k = 0; k < 64; k++) { let f = wField(o + d * t, near) * sgn;
        armed = armed || f > 2.0 * W.eps; if (!armed && t < free) { t += 2.0 * W.eps; if (t > ex) { break; } continue; }
        if (f < W.eps) { if (t >= end) { return r; }
          if (fp > 0.0 && f < 0.0) { var a = tp; var b = t; var fa = fp; var fb = f; for (var m = 0; m < 4; m++) { let c = mix(a, b, clamp(fa / (fa - fb), 0.05, 0.95)); let fc = wField(o + d * c, near) * sgn; if (fc > 0.0) { a = c; fa = fc; } else { b = c; fb = fc; } } t = b; }
          let x = o + d * t; let h = W.r0 * 0.1; let u = vec2f(1.0, -1.0); r.n = normalize(u.xyy * wField(x + u.xyy * h, near) + u.yyx * wField(x + u.yyx * h, near) + u.yxy * wField(x + u.yxy * h, near) + u.xxx * wField(x + u.xxx * h, near)); r.t = t; r.hit = true; return r; }
        tp = t; fp = f; t += max(f * 0.85, W.eps); if (t > ex) { break; } } } }
    t = max(tx, t0); c += select(vec3i(0), sg, q == vec3f(tx));
  }
  return r;
}
`;

export class CurveTracer {
  /** @param o { nodes: buffer, count, r0 (m), cell (m), min, max: world box, blend: neck radius between touching threads (m), drops: first node index that is a free sphere (vec4f position, squared radius), relief, capillary, waveK, perCell, axis: surface waves }; `U.set({ phase })` moves the waves */
  constructor(gpu, o) {
    this.gpu = gpu; this.nodes = o.nodes; const dims = [0, 1, 2].map((k) => Math.ceil((o.max[k] - o.min[k]) / o.cell / 4) * 4), n = (this.cells = dims[0] * dims[1] * dims[2]); this.count = o.count; this.capacity = Math.floor(o.capacity || o.count * 40); const nb = n / 64; this.dims = dims;
    this.U = gpu.uniforms('Curves', { origin: 'vec3f', cell: 'f32', dims: 'vec3u', r0: 'f32', eps: 'f32', blend: 'f32', count: 'u32', capacity: 'u32', drops: 'u32', perCell: 'u32', axis: 'vec3f', waveK: 'f32', phase: 'f32', relief: 'f32', capillary: 'f32', swell: 'f32' }, { origin: o.min, cell: o.cell, dims, r0: o.r0, eps: o.r0 * (o.eps || 0.012), blend: o.blend ?? o.r0 * 0.5, count: o.count, capacity: this.capacity, drops: o.drops ?? o.count, perCell: o.perCell || 7, axis: o.axis || [0.2, 0.95, 0.24], waveK: o.waveK ?? 0.55, relief: o.relief ?? 0.16, capillary: o.capillary ?? 0.05, swell: 1 + 1.7 * (o.relief ?? 0.16) + (o.capillary ?? 0.05) });
    this.start = gpu.buffer((n + 1) * 4, { label: 'curve cells' }); this.cursor = gpu.buffer((n + 1) * 4, { label: 'curve cursor' }); this.list = gpu.buffer(this.capacity * 4, { label: 'curve list' }); this.blocks = gpu.buffer(nb * 4, { label: 'curve blocks' }); this.scan = new PrefixSum(gpu, n + 1); this.memory = n * 8 + this.capacity * 4;
    const bin = (body) => /* wgsl */`${this.U.wgsl}
@group(0) @binding(0) var<uniform> W: Curves; @group(0) @binding(1) var<storage, read> nodes: array<vec4f>; @group(0) @binding(2) var<storage, read_write> cur: array<atomic<u32>>; @group(0) @binding(3) var<storage, read_write> list: array<u32>; @group(0) @binding(4) var<storage, read_write> blocks: array<atomic<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = g.x + 1u; if (i >= W.count || (i < W.drops && i + 2u >= W.drops)) { return; } let bd = (W.dims + 3u) / 4u;
  if (i >= W.drops) { let b = nodes[i]; if (!(b.w > 0.0)) { return; } let r = sqrt(b.w) + W.blend * 0.5; let lo = vec3i(floor((b.xyz - r - W.origin) / W.cell)); let hi = vec3i(floor((b.xyz + r - W.origin) / W.cell));
    for (var z = max(lo.z, 0); z <= min(hi.z, i32(W.dims.z) - 1); z++) { for (var y = max(lo.y, 0); y <= min(hi.y, i32(W.dims.y) - 1); y++) { for (var x = max(lo.x, 0); x <= min(hi.x, i32(W.dims.x) - 1); x++) { let k = u32(x) + W.dims.x * (u32(y) + W.dims.y * u32(z)); ${body} } } } return; }
  let n0 = nodes[i - 1u]; let n1 = nodes[i]; let n2 = nodes[i + 1u]; let n3 = nodes[i + 2u]; let a = (n0 + 4.0 * n1 + n2) / 6.0; let c = (n1 + 4.0 * n2 + n3) / 6.0; let m = max(max(a.w, c.w), max(n1.w, n2.w)); if (!(m > 0.0) || distance(a.xyz, c.xyz) > 6.0 * W.r0) { return; }
  let r = sqrt(m) * W.swell + W.blend * 0.5 + 0.05 * W.r0; let lo = vec3i(floor((min(min(a.xyz, c.xyz), min(n1.xyz, n2.xyz)) - r - W.origin) / W.cell)); let hi = vec3i(floor((max(max(a.xyz, c.xyz), max(n1.xyz, n2.xyz)) + r - W.origin) / W.cell)); let L = c.xyz - a.xyz; let l2 = max(dot(L, L), 1e-14); let sag = 0.5 * max(distance(n1.xyz, a.xyz), distance(n2.xyz, c.xyz));
  if (any(hi - lo > vec3i(24))) { return; }
  for (var z = max(lo.z, 0); z <= min(hi.z, i32(W.dims.z) - 1); z++) { for (var y = max(lo.y, 0); y <= min(hi.y, i32(W.dims.y) - 1); y++) { for (var x = max(lo.x, 0); x <= min(hi.x, i32(W.dims.x) - 1); x++) {
    let q = W.origin + (vec3f(vec3i(x, y, z)) + 0.5) * W.cell; let t = clamp(dot(q - a.xyz, L) / l2, 0.0, 1.0); let e = max(abs(q - a.xyz - L * t) - 0.5 * W.cell, vec3f(0.0)); if (dot(e, e) > (r + sag) * (r + sag)) { continue; }
    let k = u32(x) + W.dims.x * (u32(y) + W.dims.y * u32(z)); ${body} } } } }`;
    this.countK = gpu.kernel({ label: 'curves count', code: bin(`atomicAdd(&cur[k], 1u); let B = vec3u(vec3i(x, y, z)) / 4u; atomicStore(&blocks[B.x + bd.x * (B.y + bd.y * B.z)], 1u);`) });
    this.fillK = gpu.kernel({ label: 'curves fill', code: bin(`let s = atomicAdd(&cur[k], 1u); if (s < W.capacity) { list[s] = i; }`) });
    this.sortK = gpu.kernel({ label: 'curves sort', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(0) var<uniform> W: Curves; @group(0) @binding(1) var<storage, read_write> start: array<u32>; @group(0) @binding(2) var<storage, read_write> list: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) nw: vec3u) { let c = g.x + g.y * nw.x * 64u; if (c >= W.dims.x * W.dims.y * W.dims.z) { return; } let s = start[c]; let e = min(start[c + 1u], W.capacity); if (e <= s + 1u) { return; }
  for (var i = s + 1u; i < e; i++) { let v = list[i]; var j = i; while (j > s && list[j - 1u] > v) { list[j] = list[j - 1u]; j--; } list[j] = v; } }` });
    this.capK = gpu.kernel({ label: 'curves cap', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(0) var<uniform> W: Curves; @group(0) @binding(1) var<storage, read_write> start: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) nw: vec3u) { let c = g.x + g.y * nw.x * 64u; if (c < arrayLength(&start)) { start[c] = min(start[c], W.capacity); } }` });
  }
  /** Rebuild the grid from the current nodes. */
  build() {
    const g = this.gpu, n = this.cells, W = this.U, b = { W, nodes: this.nodes, list: this.list, blocks: this.blocks }, wide = (k, binds) => { const w = Math.ceil((n + 1) / 64), x = Math.min(w, 65535); k.run(binds, x, Math.ceil(w / x)); };
    g.clear(this.start); g.clear(this.blocks); this.countK.over({ ...b, cur: this.start }, this.count); this.scan.run(this.start); wide(this.capK, { W, start: this.start }); g.copy(this.start, this.cursor); this.fillK.over({ ...b, cur: this.cursor }, this.count); wide(this.sortK, { W, start: this.start, list: this.list });
  }
  get binds() { return { W: this.U, wNodes: this.nodes, wStart: this.start, wList: this.list, wBlocks: this.blocks }; }
  destroy() { for (const x of [this.start, this.cursor, this.list, this.blocks, this.U, this.scan]) x.destroy(); }
}
