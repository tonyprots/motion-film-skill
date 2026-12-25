import { liquidCommon } from './sim.js';
import { Batch } from './util.js';
/**
 * Spray, foam and bubbles (Ihmsen et al. 2012, "Unified spray, foam and air bubbles for particle-based fluids").
 * Generation from trapped air, wave crests and kinetic energy; type follows the local liquid density every step.
 */
export class Whitewater {
  constructor(gpu, liquid, o = {}) {
    this.gpu = gpu; this.liquid = liquid; liquid.needCurvature = true; this.capacity = o.capacity || 1 << 20;
    this.params = { trapped: [1.8, 14], crest: [0.2, 0.7], energy: [1.5, 12], rateTrapped: 2200, rateCrest: 1200, life: [1, 7], radius: liquid.h * 0.024, spread: 0.6, sprayDrag: 0.6, buoyancy: 1.6, bubbleDrag: 0.8, perStep: 6, ...(o.params || {}) };
    const n = this.capacity; this.buf = [0, 1].map(() => ({ P: gpu.buffer(n * 16, { label: 'ww:P' }), V: gpu.buffer(n * 16, { label: 'ww:V' }) })); this.cur = 0; this.count = gpu.buffer(16); this.args = gpu.buffer(32); this.next = gpu.buffer(16);
    this.W = gpu.uniforms('Ww', { ta: 'vec2f', wc: 'vec2f', en: 'vec2f', rate: 'vec2f', life: 'vec2f', radius: 'f32', spread: 'f32', drag: 'f32', buoy: 'f32', bdrag: 'f32', cap: 'u32', per: 'f32' });
    const code = /* wgsl */`${liquidCommon(liquid.U, liquid.solidWGSL)}
${this.W.wgsl}
@group(0) @binding(1) var<uniform> W: Ww;
@group(0) @binding(2) var<storage, read> P: array<vec4f>;   // xyz, remaining life
@group(0) @binding(3) var<storage, read> Q: array<vec4f>;   // velocity, radius (sign unused)
@group(0) @binding(4) var<storage, read_write> PO: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> QO: array<vec4f>;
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
fn rho(x: vec3f) -> f32 { let q = clamp(gridPos(x) - 0.5, vec3f(0.0), vec3f(L.dims) - 2.01); let b = floor(q); let f = q - b; let i = cidx(vec3u(b)); let Y = L.dims.x; let Z = L.dims.x * L.dims.y;
  return mix(mix(mix(C[i].x, C[i + 1u].x, f.x), mix(C[i + Y].x, C[i + Y + 1u].x, f.x), f.y), mix(mix(C[i + Z].x, C[i + Z + 1u].x, f.x), mix(C[i + Y + Z].x, C[i + Y + Z + 1u].x, f.x), f.y), f.z); }
fn mac(x: vec3f) -> vec3f { var r = vec3f(0.0); let gp = gridPos(x); for (var c = 0u; c < 3u; c++) { var e = vec3f(0.5); e[c] = 0.0; let q = clamp(gp, vec3f(0.6), vec3f(L.dims) - 1.6) - e; let b = floor(q); let f = q - b; let i = cidx(vec3u(b)); let Y = L.dims.x; let Z = L.dims.x * L.dims.y;
    r[c] = mix(mix(mix(Vg[i][c], Vg[i + 1u][c], f.x), mix(Vg[i + Y][c], Vg[i + Y + 1u][c], f.x), f.y), mix(mix(Vg[i + Z][c], Vg[i + Z + 1u][c], f.x), mix(Vg[i + Y + Z][c], Vg[i + Y + Z + 1u][c], f.x), f.y), f.z); } return r; }
fn put(p: vec4f, v: vec4f) { let j = atomicAdd(&next[0], 1u); if (j < W.cap) { PO[j] = p; QO[j] = v; } }
@compute @workgroup_size(256) fn moveW(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= count[0]) { return; } var p = P[i]; var q = Q[i]; if (p.w <= 0.0 || any(p.xyz <= L.lo) || any(p.xyz >= L.hi)) { return; } var v = q.xyz; let d = rho(p.xyz); let u = mac(p.xyz);
  if (d < 0.2) { v += L.gravity * L.dt; v *= exp(-W.drag * L.dt * (W.radius / q.w)); p.w -= 0.25 * L.dt; }
  else if (d < 0.85) { v = mix(u, v, 0.25); q.w = max(q.w, min(q.w * (1.0 + 2.5 * L.dt), 2.2 * W.radius)); p.w -= L.dt * (0.25 + 0.2 * W.radius / q.w); }
  else { v = mix(v, u, W.bdrag) - W.buoy * L.gravity * L.dt * min(1.5, 0.5 + 0.5 * q.w / W.radius); p.w -= 0.4 * L.dt; }
  var x = p.xyz + v * L.dt; let s = allSDF(x, L.time); if (s < q.w) { let n = allNormal(x, L.time, 0.1 * L.h); x += n * (q.w - s); let us = allVel(x, L.time); var r = v - us; let vn = dot(r, n); if (vn < 0.0) { r = (r - vn * n) * 0.85 - vn * n * 0.12; } v = us + r; }
  put(vec4f(x, p.w), vec4f(v, q.w)); }
fn ph(x: f32, r: vec2f) -> f32 { return clamp((x - r.x) / (r.y - r.x), 0.0, 1.0); }
@compute @workgroup_size(256) fn birth(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= LN.x) { return; } let v = vel[i].v; let sp = length(v); let e = ph(0.5 * sp * sp, W.en); if (e <= 0.0) { return; } let x = pos[i].x - aux[i].xyz; let k = K[cidx(vec3u(clamp(gridPos(x), vec3f(0.0), vec3f(L.dims) - 1.0)))];
  let d = rho(x); let near = clamp((1.12 - d) * 3.0, 0.0, 1.0); let ta = ph(aux[i].w, W.ta) * near; var wc = 0.0; if (dot(v, k.xyz) > 0.6 * sp) { wc = ph(k.w, W.wc); }
  let room = clamp(1.0 - 1.05 * f32(count[0]) / f32(W.cap), 0.0, 1.0); let n = min(e * (W.rate.x * ta + W.rate.y * wc) * L.dt * room * room, W.per); /* throttled near capacity, so later events still get particles */ if (n <= 0.0) { return; } var s = pcg(pos[i].id + pcg(L.step)); let m = u32(n + rand(&s)); if (m == 0u) { return; }
  let ax = v / max(sp, 1e-6); let q = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(ax.y) > 0.9); let t1 = normalize(cross(q, ax)); let t2 = cross(ax, t1);
  for (var j = 0u; j < m; j++) { let r = rand3(&s); let r2 = rand2(&s); let rr = 0.6 * L.h * sqrt(r.x); let th = 6.2831853 * r.y; let off = t1 * cos(th) + t2 * sin(th); let big = pow(r2.x, 5.0); let y = pos[i].x + off * rr + ax * (r.z - 0.5) * min(sp * L.dt, 2.0 * L.h); if (allSDF(y, L.time) < 0.0) { continue; }
    put(vec4f(y, mix(W.life.x, W.life.y, r2.y * r2.y)), vec4f(v * (1.0 + 0.12 * (r2.y - 0.35)) + off * rr / L.h * W.spread * sp * 0.35, W.radius * (0.45 + 2.2 * big))); } }
@compute @workgroup_size(1) fn setArgs() { let n = min(atomicLoad(&next[0]), W.cap); atomicStore(&next[0], n); args[0] = (n + 255u) / 256u; args[1] = 1u; args[2] = 1u; args[3] = 0u; args[4] = 6u; args[5] = n; args[6] = 0u; args[7] = 0u; }`;
    this.k = {}; for (const e of ['moveW', 'birth', 'setArgs']) this.k[e] = gpu.kernel({ code, entry: e, label: 'ww:' + e });
  }
  /** Current buffers: P {xyz, life}, V {velocity, radius}, args (draw-indirect block at byte 16: 6 vertices x count). */
  get particles() { const b = this.buf[this.cur]; return { P: b.P, V: b.V, count: this.count, args: this.args }; }
  /** Call once after every liquid.step(). */
  step() {
    const { gpu, liquid: s, k, params: p } = this, a = this.buf[this.cur], b = this.buf[1 - this.cur], l = s.particles;
    this.W.set({ ta: p.trapped, wc: p.crest, en: p.energy, rate: [p.rateTrapped, p.rateCrest], life: p.life, radius: p.radius, spread: p.spread, drag: p.sprayDrag, buoy: p.buoyancy, bdrag: p.bubbleDrag, cap: this.capacity, per: p.perStep });
    const B = { L: s.U, W: this.W, P: a.P, Q: a.V, PO: b.P, QO: b.V, count: this.count, next: this.next, C: s.C, Vg: s.Vb[0], K: s.K[0], pos: l.pos, vel: l.vel, aux: l.disp, args: this.args, LN: { buffer: s.nU } };
    gpu.clear(this.next); const c = new Batch(gpu, 'ww'); c.indirect(k.moveW, B, this.args).indirect(k.birth, B, l.args).run(k.setArgs, B); c.end(); gpu.copy(this.next, this.count, 16); this.cur = 1 - this.cur;
  }
  /** Alive secondary particles (GPU readback, diagnostics only). */
  async stats() { return { count: (await this.gpu.read(this.count, Uint32Array))[0], capacity: this.capacity }; }
  destroy() { for (const b of this.buf) { b.P.destroy(); b.V.destroy(); } for (const n of ['count', 'args', 'next', 'W']) this[n].destroy(); }
}
