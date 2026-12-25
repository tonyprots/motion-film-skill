import { liquidCommon, Batch } from '../../lib/liquid/index.js';

/**
 * Whitewater for large, fast water: spray/foam/bubble particles with stable identities, a drifting mist field and a wetness memory.
 * Generation follows Ihmsen et al. 2012 (trapped air, wave crests, kinetic energy). Works with any lib/liquid `Liquid`; knows nothing about rendering.
 * Read `P` (vec4f xyz, life) and `V` (vec3f velocity, u32 = float16 radius | random id << 16), `args` (draw-indirect block at byte 16), `mist` (3D texture, velocity.xyz + density), `wet` (f32 per solver cell).
 */
export const SPRAY_LAYOUT = 'struct SprayV { v: vec3f, u: u32 }';
export class Spray {
  constructor(gpu, liquid, { capacity = 1 << 20, params = {}, top = 8 } = {}) {
    Object.assign(this, { gpu, liquid, capacity, top }); liquid.needCurvature = true;
    this.params = { trapped: [2, 16], crest: [0.2, 0.7], energy: [3, 25], rateTrapped: 900, rateCrest: 500, life: [0.8, 5], radius: 0.004, spread: 0.6, drag: 0.5, buoyancy: 1.4, bubbleDrag: 0.8, perStep: 5, strand: 14, mistRate: 1.2, mistDecay: 0.25, wetDecay: 0.02, ...params };
    const B = (n, l) => gpu.buffer(n, { label: 'spray:' + l }), N = capacity; this.set = [0, 1].map(() => ({ P: B(N * 16, 'P'), V: B(N * 16, 'V') })); this.cur = 0; this.count = B(16, 'count'); this.next = B(16, 'next'); this.args = B(32, 'args'); this.wet = B(liquid.cells * 4, 'wet');
    this.md = liquid.dims.map((d) => Math.ceil(d / 2)); this.mistA = B(this.md[0] * this.md[1] * this.md[2] * 16, 'mistA'); this.mistT = [0, 1].map(() => gpu.texture({ label: 'spray:mist', size: this.md, dim: '3d', format: 'rgba16float' })); this.mc = 0;
    this.W = gpu.uniforms('Sp', { ta: 'vec2f', wc: 'vec2f', en: 'vec2f', rate: 'vec2f', life: 'vec2f', radius: 'f32', spread: 'f32', drag: 'f32', buoy: 'f32', bdrag: 'f32', cap: 'u32', per: 'f32', strand: 'f32', top: 'f32', mrate: 'f32', mdecay: 'f32', wdecay: 'f32', mdims: 'vec3u' });
    const code = /* wgsl */`${liquidCommon(liquid.U, liquid.solidWGSL)}
${this.W.wgsl}
${SPRAY_LAYOUT}
@group(0) @binding(1) var<uniform> W: Sp;
@group(0) @binding(2) var<storage, read> P: array<vec4f>;
@group(0) @binding(3) var<storage, read> Q: array<SprayV>;
@group(0) @binding(4) var<storage, read_write> PO: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> QO: array<SprayV>;
@group(0) @binding(6) var<storage, read> count: array<u32>;
@group(0) @binding(7) var<storage, read_write> next: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read> C: array<vec2f>;
@group(0) @binding(9) var<storage, read> Vg: array<vec4f>;
@group(0) @binding(10) var<storage, read> K: array<vec4f>;
@group(0) @binding(11) var<storage, read> pos: array<PosId>;
@group(0) @binding(12) var<storage, read> vel: array<VelC>;
@group(0) @binding(13) var<storage, read> aux: array<vec4f>;
@group(0) @binding(14) var<storage, read_write> args: array<u32>;
@group(0) @binding(15) var<uniform> LN: vec4u;
@group(0) @binding(16) var<storage, read_write> ma: array<atomic<i32>>;
@group(0) @binding(17) var msrc: texture_3d<f32>;
@group(0) @binding(18) var mdst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(19) var smp: sampler;
@group(0) @binding(20) var<storage, read_write> wet: array<f32>;
fn rho(x: vec3f) -> f32 { let gp = gridPos(x); if (any(gp < vec3f(0.0)) || any(gp > vec3f(L.dims))) { return 0.0; } let q = clamp(gp - 0.5, vec3f(0.0), vec3f(L.dims) - 2.01); let b = floor(q); let f = q - b; let i = cidx(vec3u(b)); let Y = L.dims.x; let Z = L.dims.x * L.dims.y;
  return mix(mix(mix(C[i].x, C[i + 1u].x, f.x), mix(C[i + Y].x, C[i + Y + 1u].x, f.x), f.y), mix(mix(C[i + Z].x, C[i + Z + 1u].x, f.x), mix(C[i + Y + Z].x, C[i + Y + Z + 1u].x, f.x), f.y), f.z); }
fn mac(x: vec3f) -> vec3f { var r = vec3f(0.0); let gp = gridPos(x); for (var c = 0u; c < 3u; c++) { var e = vec3f(0.5); e[c] = 0.0; let q = clamp(gp, vec3f(0.6), vec3f(L.dims) - 1.6) - e; let b = floor(q); let f = q - b; let i = cidx(vec3u(b)); let Y = L.dims.x; let Z = L.dims.x * L.dims.y;
    r[c] = mix(mix(mix(Vg[i][c], Vg[i + 1u][c], f.x), mix(Vg[i + Y][c], Vg[i + Y + 1u][c], f.x), f.y), mix(mix(Vg[i + Z][c], Vg[i + Z + 1u][c], f.x), mix(Vg[i + Y + Z][c], Vg[i + Y + Z + 1u][c], f.x), f.y), f.z); } return r; }
fn put(p: vec4f, v: vec3f, r: f32, id: u32) { let j = atomicAdd(&next[0], 1u); if (j < W.cap) { PO[j] = p; QO[j] = SprayV(v, (pack2x16float(vec2f(r * 64.0, 0.0)) & 0xffffu) | (id << 16u)); } }
// Drag relaxes spray towards a slow air stream; foam rides the surface; bubbles rise and follow the water.
@compute @workgroup_size(256) fn moveP(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= count[0]) { return; } var p = P[i]; let q = Q[i]; if (p.w <= 0.0 || any(p.xz <= L.lo.xz) || any(p.xz >= L.hi.xz) || p.y > W.top) { return; } var v = q.v; var r = unpack2x16float(q.u & 0xffffu).x / 64.0; let d = rho(p.xyz); let k = r / W.radius;
  if (d < 0.2) { v += L.gravity * L.dt; v *= exp(-W.drag * L.dt * (0.3 + 0.7 / k) * (1.0 + 0.06 * length(v))); p.w -= 0.3 * L.dt; } else { let u = mac(p.xyz); if (d < 0.85) { v = mix(u, v, 0.25); p.w -= L.dt * (0.25 + 0.2 / k); } else { v = mix(v, u, W.bdrag) - W.buoy * L.gravity * L.dt * min(1.5, 0.5 + 0.5 * k); p.w -= 0.4 * L.dt; } }
  var x = p.xyz + v * L.dt; let s = allSDF(x, L.time); if (s < r) { let n = allNormal(x, L.time, 0.1 * L.h); x += n * (r - s); let us = allVel(x, L.time); var w = v - us; let vn = dot(w, n); if (vn < 0.0) { w = (w - vn * n) * 0.8 - vn * n * 0.15; } v = us + w; }
  put(vec4f(x, p.w), v, r, q.u >> 16u); }
fn ph(x: f32, r: vec2f) -> f32 { return clamp((x - r.x) / (r.y - r.x), 0.0, 1.0); }
@compute @workgroup_size(256) fn birth(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= LN.x) { return; } let v = vel[i].v; let sp = length(v); let e = ph(0.5 * sp * sp, W.en); if (e <= 0.0) { return; } let x = pos[i].x - aux[i].xyz; let k = K[cidx(vec3u(clamp(gridPos(x), vec3f(0.0), vec3f(L.dims) - 1.0)))];
  let d = rho(x); let near = clamp((1.12 - d) * 3.0, 0.0, 1.0); let ta = ph(aux[i].w, W.ta) * near; var wc = 0.0; if (dot(v, k.xyz) > 0.6 * sp) { wc = ph(k.w, W.wc); }
  let room = clamp(1.0 - 1.05 * f32(count[0]) / f32(W.cap), 0.0, 1.0); let n = min(e * (W.rate.x * ta + W.rate.y * wc) * L.dt * room * room, W.per); if (n <= 0.0) { return; } var s = pcg(pos[i].id + pcg(L.step)); if (rand(&s) > n / W.strand) { return; } let m = u32(W.strand);
  // Water tears into ligaments, not dust: every event lays a short bent strand of drops along the motion that then stretches ballistically.
  let ax = v / max(sp, 1e-6); let q = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(ax.y) > 0.9); let t1 = normalize(cross(q, ax)); let t2 = cross(ax, t1); let a0 = rand3(&s); let th = 6.2831853 * a0.x; let off = (t1 * cos(th) + t2 * sin(th)) * sqrt(a0.y); let dir = normalize(ax + 0.9 * (rand3(&s) - 0.5)); let bend = (rand3(&s) - 0.5); let len = L.h * mix(0.4, 2.6, a0.z * a0.z); let dv = off * W.spread * sp * 0.4 + 0.10 * sp * (rand3(&s) - 0.5); let lf = rand(&s); let sz = rand(&s);
  for (var j = 0u; j < m; j++) { let u = (f32(j) + rand(&s)) / f32(m) - 0.5; let r = rand3(&s) - 0.5; let r2 = rand(&s); let y = pos[i].x + off * 0.6 * L.h + dir * u * len + bend * (4.0 * u * u) * len * 0.5 + r * L.h * 0.16; if (allSDF(y, L.time) < 0.0) { continue; }
    put(vec4f(y, mix(W.life.x, W.life.y, lf * lf) * (0.7 + 0.6 * r2)), v + dv + dir * u * sp * 0.16 + r * 0.05 * sp, W.radius * (0.45 + 1.0 * sz * sz + 1.6 * pow(r2, 6.0)), pcg(s) >> 16u); } }
@compute @workgroup_size(1) fn setArgs() { let n = min(atomicLoad(&next[0]), W.cap); atomicStore(&next[0], n); args[0] = (n + 255u) / 256u; args[1] = 1u; args[2] = 1u; args[3] = 0u; args[4] = 6u; args[5] = n; args[6] = 0u; args[7] = 0u; }
fn mi(c: vec3u) -> u32 { return c.x + W.mdims.x * (c.y + W.mdims.y * c.z); }
@compute @workgroup_size(256) fn mistSplat(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= count[0]) { return; } let x = P[i].xyz; let gp = gridPos(x); if (P[i].w <= 0.0 || any(gp < vec3f(1.0)) || any(gp >= vec3f(L.dims) - 1.0)) { return; } if (rho(x) > 0.3) { return; } let q = gp * 0.5 - 0.5; let b = floor(q); let f = q - b; let v = clamp(Q[i].v, vec3f(-30.0), vec3f(30.0));
  for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let c = vec3i(b) + vec3i(o); if (any(c < vec3i(0)) || any(c >= vec3i(W.mdims))) { continue; } let w3 = select(1.0 - f, f, o == vec3u(1u)); let w = w3.x * w3.y * w3.z; let j = mi(vec3u(c)) * 4u; atomicAdd(&ma[j], i32(w * v.x * 256.0)); atomicAdd(&ma[j + 1u], i32(w * v.y * 256.0)); atomicAdd(&ma[j + 2u], i32(w * v.z * 256.0)); atomicAdd(&ma[j + 3u], i32(w * 256.0)); } }
// Air dragged along by the spray carries the finest droplets: semi-Lagrangian advection, relaxation to the local spray velocity, slow settling.
@compute @workgroup_size(4, 4, 4) fn mistMove(@builtin(global_invocation_id) c: vec3u) { if (any(c >= W.mdims)) { return; } let cell = 2.0 * L.h; let x = (vec3f(c) + 0.5) * cell; let v0 = textureLoad(msrc, c, 0).xyz; let back = x - v0 * L.dt; let ext = vec3f(W.mdims) * cell; var m = textureSampleLevel(msrc, smp, back / ext, 0.0); if (back.x > ext.x || back.y > ext.y) { m = vec4f(0.0); }
  let j = mi(c) * 4u; let s = vec4f(f32(atomicLoad(&ma[j])), f32(atomicLoad(&ma[j + 1u])), f32(atomicLoad(&ma[j + 2u])), f32(atomicLoad(&ma[j + 3u]))) / 256.0; var v = m.xyz * exp(-1.2 * L.dt); v.y -= 0.25 * L.dt; if (s.w > 0.01) { v = mix(v, s.xyz / s.w * 0.75, 1.0 - exp(-s.w * 0.9 * L.dt * 20.0)); }
  let w = L.origin + x; let sd = allSDF(w, L.time); if (sd < cell) { let n = allNormal(w, L.time, 0.2 * L.h); let vn = dot(v, n); if (vn < 0.0) { v -= vn * n; } } let per = s.w / (cell * cell * cell); var a = m.w * exp(-W.mdecay * L.dt) + per * W.mrate * 1e-6 * L.dt; if (sd < -cell) { a = 0.0; } textureStore(mdst, c, vec4f(v, min(a, 8.0))); }
@compute @workgroup_size(4, 4, 4) fn wetMark(@builtin(global_invocation_id) c: vec3u) { if (any(c >= L.dims)) { return; } let i = cidx(c); let m = min(c / 2u, W.mdims - 1u); let j = mi(m) * 4u; let s = f32(atomicLoad(&ma[j + 3u])) / 256.0; wet[i] = min(1.0, max(wet[i] * exp(-W.wdecay * L.dt), smoothstep(0.05, 0.4, C[i].x)) + s * L.dt * 0.35); }`;
    this.k = {}; for (const e of ['moveP', 'birth', 'setArgs', 'mistSplat', 'mistMove', 'wetMark']) this.k[e] = gpu.kernel({ code, entry: e, label: 'spray:' + e });
  }
  get particles() { const b = this.set[this.cur]; return { P: b.P, V: b.V, count: this.count, args: this.args }; }
  get mist() { return this.mistT[this.mc]; }
  /** Call once after every liquid.step(). */
  step() {
    const { gpu, liquid: s, k, params: p } = this, a = this.set[this.cur], b = this.set[1 - this.cur], l = s.particles;
    this.W.set({ ta: p.trapped, wc: p.crest, en: p.energy, rate: [p.rateTrapped, p.rateCrest], life: p.life, radius: p.radius, spread: p.spread, drag: p.drag, buoy: p.buoyancy, bdrag: p.bubbleDrag, cap: this.capacity, per: p.perStep, strand: p.strand, top: this.top, mrate: p.mistRate, mdecay: p.mistDecay, wdecay: p.wetDecay, mdims: this.md });
    const B = { L: s.U, W: this.W, P: a.P, Q: a.V, PO: b.P, QO: b.V, count: this.count, next: this.next, C: s.C, Vg: s.Vb[0], K: s.K[0], pos: l.pos, vel: l.vel, aux: l.disp, args: this.args, LN: { buffer: s.nU }, ma: this.mistA, msrc: this.mistT[this.mc], mdst: this.mistT[1 - this.mc], smp: gpu.samplers.linear, wet: this.wet };
    gpu.clear(this.next); gpu.clear(this.mistA); const c = new Batch(gpu, 'spray'); c.indirect(k.mistSplat, B, this.args).over(k.mistMove, B, this.md).over(k.wetMark, B, s.dims).indirect(k.moveP, B, this.args).indirect(k.birth, B, l.args).run(k.setArgs, B); c.end(); gpu.copy(this.next, this.count, 16); this.cur = 1 - this.cur; this.mc = 1 - this.mc;
  }
  async stats() { return { spray: (await this.gpu.read(this.count, Uint32Array))[0] }; }
  destroy() { for (const b of this.set) { b.P.destroy(); b.V.destroy(); } this.mistT.forEach((t) => t.destroy()); for (const n of ['count', 'args', 'next', 'wet', 'mistA', 'W']) this[n].destroy(); }
}
