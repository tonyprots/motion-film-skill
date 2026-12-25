/**
 * smoke-sheets.js — streak surfaces: smoke as thin sheets that are released from a closed curve and carried by any staggered 3D velocity field.
 * Opacity is mass / projected area, so a sheet fades where the flow stretches it and burns bright where it folds or turns edge-on.
 * Knows nothing about the scene. Needs core/gpu.js, a velocity texture (MAC layout of lib/fluid3d) and a camera (`view` chunk).
 */
const MAXL = 3, GROUP = 256;
const ROW = /* wgsl */`fn slot(i: u32) -> u32 { return (u.head + u.rows - i % u.rows) % u.rows; }`;

export class SmokeSheets {
  /** cols: points around each release curve; rows: release times kept; perStep: rows released per step; loops: number of nested curves; box {min,max}: region covered by the self-shadow grid. */
  constructor(gpu, { cols = 768, rows = 1024, perStep = 4, loops = 2, box, shadow = [64, 120, 64], source }) {
    Object.assign(this, { gpu, cols, rows, perStep, loops, box, shadow, head: 0, time: 0 }); this.stride = cols * loops; this.count = this.stride * rows;
    this.params = { mass: 1, streaks: 0.8, epsilon: 0.12, fadeEdge: 0.006, life: 1e9, sculpt: 0.6, phase: 0.5, shadowDensity: 5, fadeLow: -1e9, fadeHigh: -1e8 };
    this.cur = gpu.buffer(this.count * 16); this.old = gpu.buffer(this.count * 16); this.out = gpu.buffer(this.count * 32); this.grid = gpu.buffer(shadow[0] * shadow[1] * shadow[2] * 4);
    const T = (l) => gpu.texture({ label: l, size: shadow, format: 'rgba16float', dim: '3d' }); this.rho = T('sheets.rho'); this.light = T('sheets.light');
    this.U = gpu.uniforms('Sheet', { vmin: 'vec3f', h: 'f32', vn: 'vec3f', dt: 'f32', bmin: 'vec3f', alpha: 'f32', bmax: 'vec3f', time: 'f32', cols: 'u32', loops: 'u32', rows: 'u32', head: 'u32', perStep: 'u32', stride: 'u32', first: 'u32', lights: 'u32', mass: 'f32', streaks: 'f32', epsilon: 'f32', fadeEdge: 'f32', life: 'f32', sculpt: 'f32', phase: 'f32', shadowDensity: 'f32', fadeLow: 'f32', fadeHigh: 'f32', lp: `vec4f[${MAXL}]`, lc: `vec4f[${MAXL}]`, sn: 'vec3i' });
    const H = this.U.wgsl + '\n@group(0) @binding(0) var<uniform> u: Sheet;\n', S = 'struct Vtx { p: vec3f, tau: f32, n: vec3f, lit: u32 }\n';
    this.kAdvect = gpu.kernel({ label: 'sheets.advect', code: /* wgsl */`
#include <noise>
${H}${ROW}
@group(0) @binding(1) var<storage, read_write> cur: array<vec4f>; @group(0) @binding(2) var<storage, read_write> old: array<vec4f>; @group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var smp: sampler;
/** Position on the release curve. a in 0..1 around it, k = loop, t = time of release. */
${source}
fn velAt(p: vec3f) -> vec3f { let n = u.vn; let d = 1.0 / (n + 1.0); let x = (p - u.vmin) / u.h; let c = clamp(x, vec3f(0.5), n - 0.5); let f = clamp(x, vec3f(0.0), n) + 0.5;
  return vec3f(textureSampleLevel(vel, smp, vec3f(f.x, c.y, c.z) * d, 0.0).x, textureSampleLevel(vel, smp, vec3f(c.x, f.y, c.z) * d, 0.0).y, textureSampleLevel(vel, smp, vec3f(c.x, c.y, f.z) * d, 0.0).z); }
fn carry(p: vec3f, dt: f32) -> vec3f { let a = velAt(p); let b = velAt(p + a * dt * 0.5); let c = velAt(p + b * dt * 0.5); let d = velAt(p + c * dt); return p + (a + 2.0 * b + 2.0 * c + d) * dt / 6.0; }
@compute @workgroup_size(${GROUP}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
  let col = w.x * ${GROUP}u + l; let i = w.y; if (col >= u.stride || i >= u.rows) { return; } let id = slot(i) * u.stride + col; // i = 0 is the newest row
  if (i < u.perStep || u.first != 0u) { let f = 1.0 - (f32(i) + 0.5) / f32(u.perStep); let s = releasePoint(f32(col % u.cols) / f32(u.cols), col / u.cols, u.time - u.dt * (1.0 - f));
    if (u.first != 0u) { cur[id] = vec4f(s, 0.0); old[id] = vec4f(s, 0.0); return; }
    let p = carry(s, u.dt * (1.0 - f)); cur[id] = vec4f(p, 1.0); old[id] = vec4f(s - (p - s) * f / (1.0 - f), 1.0); return; } // extrapolated below the source: hidden by the age fade
  let p = cur[id]; old[id] = p; cur[id] = vec4f(carry(p.xyz, u.dt), p.w); }` });
    this.kShade = gpu.kernel({ label: 'sheets.shade', code: /* wgsl */`
#include <noise>
${H}${ROW}${S}
@group(0) @binding(1) var<storage, read> cur: array<vec4f>; @group(0) @binding(2) var<storage, read> old: array<vec4f>; @group(0) @binding(3) var<storage, read_write> dst: array<Vtx>;
@group(0) @binding(4) var<storage, read_write> grid: array<atomic<u32>>;
fn at(col: u32, i: u32) -> vec3f { let id = slot(i) * u.stride + col; return mix(old[id].xyz, cur[id].xyz, u.alpha); }
@compute @workgroup_size(${GROUP}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
  let col = w.x * ${GROUP}u + l; let i = w.y; if (col >= u.stride || i >= u.rows) { return; } let k = col / u.cols; let c = col % u.cols; let b = k * u.cols;
  let p = at(col, i); let pa = at(b + (c + 1u) % u.cols, i); let pb = at(b + (c + u.cols - 1u) % u.cols, i);  let i0 = max(i, 1u) - 1u; let i1 = min(i + 1u, u.rows - 1u); let pc = at(col, i1); let pd = at(col, i0);  let reach = max(max(distance(p, pa), distance(p, pb)), max(distance(p, pc), distance(p, pd)));
  // tangents over a wider stencil where the mesh is much finer than the flow: averages out the 8-bit filtering of the velocity texture
  let wc = max(u.cols / 256u, 1u); let wa = (at(b + (c + wc) % u.cols, i) - at(b + (c + u.cols - wc) % u.cols, i)) / f32(wc); let e0 = mix(wa, pa - pb, smoothstep(0.0012, 0.004, length(wa) * f32(wc)));
  let j0 = max(i, 3u) - 3u; let j1 = min(i + 3u, u.rows - 1u); let wb = (at(col, j1) - at(col, j0)) * 2.0 / f32(j1 - j0); let e1 = mix(wb, (pc - pd) * 2.0 / f32(i1 - i0), smoothstep(0.003, 0.008, length(wb) * 3.0));
  let hr = u.dt / f32(u.perStep); let age = u.alpha * u.dt - u.dt + hr * (f32(i) + 0.5); let born = u.time - u.dt + u.alpha * u.dt - age; // continuous in render time
  // uneven release: fine lines that follow the streaks
  let a = 6.2831853 * f32(c) / f32(u.cols); let ring = vec2f(cos(a), sin(a)); let s = vnoise(vec3f(ring * 11.0, born * 1.6 + f32(k) * 9.0)) * 0.5 + vnoise(vec3f(ring * 34.0, born * 2.3 + 40.0 + f32(k) * 9.0)) * 0.32 + vnoise(vec3f(ring * 3.0, born * 3.1 + 80.0)) * 0.45;
  var m = u.mass * max(1.0 + u.streaks * 2.0 * (s - 0.62), 0.05) * cur[slot(i) * u.stride + col].w;
  m *= smoothstep(0.0, 0.02, age) * smoothstep(u.fadeLow, u.fadeHigh, p.y) * smoothstep(1.0, 0.8, f32(i) / f32(u.rows)) * smoothstep(u.life, u.life * 0.5, age) * smoothstep(u.fadeEdge * 2.0, u.fadeEdge, reach);
  let q = min((p - u.bmin), (u.bmax - p)) / 0.03; m *= clamp(min(q.x, min(q.y, q.z)), 0.0, 1.0);
  let cell = hr * m / f32(u.cols); // mass carried by one mesh cell
  dst[i * u.stride + col] = Vtx(p, cell, cross(e0, e1) * 0.25, 0u);
  let g = (p - u.bmin) / (u.bmax - u.bmin) * vec3f(u.sn) - 0.5; let g0 = floor(g); let f = g - g0; let v = cell * 1e11;
  for (var n = 0u; n < 8u; n++) { let o = vec3u(n & 1u, (n >> 1u) & 1u, n >> 2u); let x = vec3i(g0) + vec3i(o); if (any(x < vec3i(0)) || any(x >= u.sn)) { continue; } let t = mix(1.0 - f, f, vec3f(o)); atomicAdd(&grid[u32(x.x + u.sn.x * (x.y + u.sn.y * x.z))], u32(v * t.x * t.y * t.z)); } }` });
    this.kRho = gpu.kernel({ label: 'sheets.rho', code: /* wgsl */`${H}
@group(0) @binding(4) var<storage, read_write> grid: array<atomic<u32>>; @group(0) @binding(5) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let i = vec3i(g); if (any(i >= u.sn)) { return; } let c = (u.bmax - u.bmin) / vec3f(u.sn);
  let m = f32(atomicExchange(&grid[u32(i.x + u.sn.x * (i.y + u.sn.y * i.z))], 0u)) * 1e-11; textureStore(dst, i, vec4f(m / (c.x * c.y * c.z), 0.0, 0.0, 0.0)); }` });
    this.kLight = gpu.kernel({ label: 'sheets.light', code: /* wgsl */`${H}
@group(0) @binding(4) var smp: sampler; @group(0) @binding(5) var rho: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let i = vec3i(g); if (any(i >= u.sn)) { return; } let e = u.bmax - u.bmin; let p = u.bmin + (vec3f(g) + 0.5) / vec3f(u.sn) * e; var r = vec4f(1.0);
  for (var k = 0u; k < u.lights; k++) { let d = normalize(u.lp[k].xyz - p); let ds = 0.004; var t = 0.0; for (var s = 0; s < 40; s++) { let x = (p + d * ds * (f32(s) + 1.0) - u.bmin) / e; if (any(x < vec3f(0.0)) || any(x > vec3f(1.0))) { break; } t += textureSampleLevel(rho, smp, x, 0.0).x; } r[k] = exp(-t * ds * u.shadowDensity); }
  textureStore(dst, i, r); }` });
    this.kLit = gpu.kernel({ label: 'sheets.lit', code: /* wgsl */`${H}${S} // light reaching each vertex, 10 bits per light
@group(0) @binding(3) var<storage, read_write> dst: array<Vtx>; @group(0) @binding(4) var smp: sampler; @group(0) @binding(5) var light: texture_3d<f32>;
@compute @workgroup_size(${GROUP}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) { let col = w.x * ${GROUP}u + l; if (col >= u.stride || w.y >= u.rows) { return; } let i = w.y * u.stride + col;
  let t = vec3u(clamp(textureSampleLevel(light, smp, (dst[i].p - u.bmin) / (u.bmax - u.bmin), 0.0).xyz, vec3f(0.0), vec3f(1.0)) * 1023.0 + 0.5); dst[i].lit = t.x | (t.y << 10u) | (t.z << 20u); }` });
    this.draws = gpu.raster({ label: 'sheets.draw', targets: [{ format: 'rgba16float', blend: 'add' }, { format: 'r16float', blend: 'add' }], cull: 'none', code: /* wgsl */`
#include <view>
#include <phase>
${H}${S}
@group(0) @binding(1) var<uniform> view: View; @group(0) @binding(2) var<storage, read> vtx: array<Vtx>;
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) mass: f32, @location(3) lit: vec3f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { // quad = cell of the sheet; corner order gives two triangles
  let c = i % 6u; let q = i / 6u; let col = q % u.stride; let row = q / u.stride; let du = u32(c == 1u || c == 2u || c == 4u); let dv = u32(c == 2u || c == 4u || c == 5u);
  let k = col / u.cols * u.cols; let id = (row + dv) * u.stride + k + (col - k + du) % u.cols; let v = vtx[id];
  let r0 = row * u.stride + k; let r1 = r0 + u.stride; let c0 = col - k; let c1 = (c0 + 1u) % u.cols; // drop cells torn apart by the flow: no mass, but they would cover many pixels
  if (min(min(vtx[r0 + c0].tau, vtx[r0 + c1].tau), min(vtx[r1 + c0].tau, vtx[r1 + c1].tau)) <= 0.0) { return V(vec4f(0.0, 0.0, 2.0, 1.0), vec3f(0.0), vec3f(0.0), 0.0, vec3f(0.0)); }
  
  var o: V; o.pos = view.viewProj * vec4f(v.p, 1.0); o.p = v.p; o.n = v.n * 1e6; o.mass = v.tau * 1e6;
  let e = normalize(v.p - view.eye); for (var j = 0u; j < u.lights; j++) { let d = u.lp[j].xyz - v.p; let q2 = dot(d, d); o.lit[j] = f32((v.lit >> (10u * j)) & 1023u) / 1023.0 / q2 * phaseHG(dot(e, d) / sqrt(q2), u.phase); } return o; }
struct O { @location(0) c: vec4f, @location(1) t: f32 }
@fragment fn fs(v: V) -> O {
  let toEye = normalize(view.eye - v.p); let A = length(v.n); let nv = dot(v.n, toEye); let N = v.n / max(A, 1e-9) * sign(nv);
  let area = sqrt(nv * nv + u.epsilon * u.epsilon * A * A); let tau = v.mass / max(area, 1e-9); // optical depth = mass / projected area, limited by the finite thickness of the sheet
  var L = vec3f(0.0);
  for (var k = 0u; k < u.lights; k++) { let l = normalize(u.lp[k].xyz - v.p); let w = clamp(dot(N, l) * 0.5 + 0.5, 0.0, 1.0); L += u.lc[k].rgb * v.lit[k] * mix(1.0, 2.6 * w * w * w, u.sculpt); }
  let z = dot(v.p - view.eye, view.fwd); let w = exp(-(z - view.focus) * 14.0); // nearer sheets win where the smoke is dense
  return O(vec4f(L * tau * w, tau * w), tau); }` });
    this.reset();
  }
  /** Shared by step/shade/draw. */
  set(o) { this.U.set({ cols: this.cols, loops: this.loops, rows: this.rows, head: this.head, perStep: this.perStep, stride: this.stride, bmin: this.box.min, bmax: this.box.max, sn: this.shadow, time: this.time, first: 0, ...this.params, ...o }); }
  reset() { this.head = 0; this.time = 0; this.set({ first: 1, dt: 1 / 60, vmin: this.box.min, vn: [1, 1, 1], h: 1 }); this.pending = true; }
  /** Advance all sheets by dt through `volume` = { velocity, min, size } (GasSolver.volume) and release new rows. */
  step(dt, volume, h) {
    const run = (first) => { this.set({ dt, vmin: volume.min, vn: volume.size, h, first }); this.kAdvect.run({ u: this.U, cur: this.cur, old: this.old, vel: volume.velocity, smp: this.gpu.samplers.linear }, Math.ceil(this.stride / GROUP), this.rows, 1); };
    if (this.pending) { run(1); this.pending = false; } this.head = (this.head + this.perStep) % this.rows; this.time += dt; this.dt = dt; run(0);
  }
  /** Interpolate between the last two steps (alpha 0..1), rebuild density and light. lights: up to 3 of { pos, color }. */
  shade(alpha, lights) {
    const pad = (f) => Array.from({ length: MAXL }, (_, i) => lights[i] ? [...f(lights[i]), 0] : [0, 0, 0, 0]);
    this.lit = { lights: lights.length, lp: pad((l) => l.pos), lc: pad((l) => l.color), alpha, dt: this.dt };
    this.set(this.lit); const u = this.U, smp = this.gpu.samplers.linear, n = this.shadow;
    this.kShade.run({ u, cur: this.cur, old: this.old, dst: this.out, grid: this.grid }, Math.ceil(this.stride / GROUP), this.rows, 1);
    this.kRho.over({ u, grid: this.grid, dst: this.rho }, n); this.kLight.over({ u, smp, rho: this.rho, dst: this.light }, n);
    this.kLit.run({ u, dst: this.out, light: this.light, smp }, Math.ceil(this.stride / GROUP), this.rows, 1);
  }
  /** Accumulate into an rgba16float target [radiance * w, w] and an r16float target [optical depth]. Resolve with `SmokeSheets.resolve`. */
  draw(view, targets) {
    this.set(this.lit); const p = this.gpu.pass(targets, { clear: [0, 0, 0, 0] });
    this.draws.draw(p, { u: this.U, view, vtx: this.out }, 6 * this.stride * (this.rows - 1)); p.end();
  }
  static resolve = /* wgsl */`
/** acc, tau: texels of the two targets. rgb = in-scattered light, a = transmittance. */
fn resolveSheets(acc: vec4f, tau: f32) -> vec4f { let T = exp(-tau); return vec4f(acc.rgb / max(acc.a, 1e-7) * (1.0 - T), T); }`;
  get bytes() { return this.count * 64 + this.shadow[0] * this.shadow[1] * this.shadow[2] * 20; }
  destroy() { for (const b of [this.cur, this.old, this.out, this.grid, this.rho, this.light, this.U]) b.destroy(); }
}
