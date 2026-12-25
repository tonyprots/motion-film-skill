/** embers.js — burning fragments carried by a GasSolver: glowing embers (streaks) and tumbling shards. Seen through the smoke by marching it once per particle. */
import { Fireball } from './fireball.js';

const STATE = /* wgsl */`struct Ember { pos: vec3f, heat: f32, vel: vec3f, size: f32 }`;
export class Embers {
  /** count embers, the first `shards` of them drawn as solid plates. burst: seconds over which they are born; origin/spread: launch volume; speed m/s. */
  constructor(gpu, { fireball, count = 20000, shards = 220, burst = 0.22, spread = 2.2, speed = 34, size = 1, lift = 0.35, origin = [0, 1.4, 0] }) {
    this.gpu = gpu; this.fireball = fireball; this.count = count; this.shards = shards; this.state = gpu.buffer(32 * count); this.o = { burst, spread, speed, size, lift, origin }; this.first = true;
    this.U = gpu.uniforms('EU', { origin: 'vec3f', h: 'f32', lo: 'vec3f', time: 'f32', hi: 'vec3f', burst: 'f32', spread: 'f32', speed: 'f32', size: 'f32', lift: 'f32', shards: 'f32', advance: 'f32', streak: 'f32', gain: 'f32' });
    this.move = gpu.kernel({ label: 'embers.move', code: /* wgsl */`
      #include <noise>
      #include <sampling>
      ${this.U.wgsl}${STATE}
      @group(0) @binding(0) var<uniform> u: EU; @group(0) @binding(1) var<storage, read_write> e: array<Ember>; @group(0) @binding(2) var vel: texture_3d<f32>; @group(0) @binding(3) var smp: sampler; @group(0) @binding(4) var field: texture_3d<f32>;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let i = i32(g.x); if (g.x >= arrayLength(&e)) { return; } let a = hash33(vec3i(i, 1, 7)); let b = hash33(vec3i(i, 2, 7)); let c = hash33(vec3i(i, 3, 7)); let solid = f32(i) < u.shards;
        let born = a.x * a.x * u.burst; var q = e[g.x]; if (u.time < born) { e[g.x] = Ember(vec3f(0.0, -99.0, 0.0), 0.0, vec3f(0.0), 0.0); return; }
        if (q.size == 0.0) { var d = sphereDir(b.xy); d.y = abs(d.y) * (0.5 + u.lift) + 0.1 * b.z; d = normalize(d); q.pos = u.origin + d * u.spread * (0.4 + 0.6 * b.z); q.vel = d * u.speed * (0.3 + 0.9 * c.x * c.x + select(0.0, 0.25, solid)); q.heat = 1500.0 + 700.0 * c.y; q.size = u.size * select(0.003 + 0.017 * c.z * c.z * c.z * c.z, 0.04 + 0.16 * c.z * c.z, solid); }
        let uvw = (q.pos - u.lo) / (u.hi - u.lo); let inside = all(uvw > vec3f(0.0)) && all(uvw < vec3f(1.0)); var wind = vec3f(0.0); var hot = 0.0; if (inside) { wind = textureSampleLevel(vel, smp, uvw, 0.0).xyz; hot = textureSampleLevel(field, smp, uvw, 0.0).y; }
        let tau = select(0.12 + 14.0 * q.size, 1.6 + 9.0 * q.size, solid); let k = 1.0 - exp(-u.h / tau); q.vel += (wind + 1.4 * curl(q.pos * 0.9 + u.time * 0.4) - q.vel) * k; q.vel.y -= 9.81 * u.h; q.pos += q.vel * u.h;
        let cool = (0.5 + 1.6 * b.x) * select(1.0, 1.2, solid); q.heat = max(q.heat * exp(-cool * u.h), min(hot + 250.0, 1900.0) * select(1.0, 0.6, solid));
        if (q.pos.y < 0.02) { q.pos.y = 0.02; q.vel = vec3f(q.vel.x * 0.5, abs(q.vel.y) * 0.3, q.vel.z * 0.5); q.heat *= 0.8; } e[g.x] = q; }` });
    const common = /* wgsl */`
      #include <view>
      #include <noise>
      #include <color>
      ${this.U.wgsl}${STATE}
      ${Fireball.coneWgsl(0, 4)}
      @group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: EU; @group(0) @binding(2) var<storage, read> e: array<Ember>; @group(0) @binding(3) var dist: texture_2d<f32>; @group(0) @binding(7) var<storage, read> fireInfo: FireInfo;
      fn seen(p: vec3f) -> f32 { let d = p - view.eye; let L = length(d); return fireCone(view.eye, d / L, 0.004, L).a; }
      fn hidden(px: vec4f, d: f32) -> bool { return textureLoad(dist, vec2i(px.xy), 0).a < d - 0.05; }`;
    this.glow = gpu.raster({ label: 'embers', targets: [{ format: 'rgba16float', blend: 'add' }], code: common + /* wgsl */`
      struct V { @builtin(position) p: vec4f, @location(0) c: vec3f, @location(1) q: vec3f, @location(2) d: f32 }
      @vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> V { var o: V; o.p = vec4f(2.0, 2.0, 2.0, 1.0); let k = e[i + u32(u.shards)]; if (k.size <= 0.0 || k.heat < 560.0) { return o; }
        let p = k.pos + k.vel * u.advance; let a = view.viewProj * vec4f(p, 1.0); let b = view.viewProj * vec4f(p - k.vel * u.streak, 1.0); if (a.w < 0.1 || b.w < 0.1) { return o; } let R = view.resolution * 0.5; let A = a.xy / a.w * R; let B = b.xy / b.w * R; let ab = A - B; let L = length(ab); let t = select(vec2f(1.0, 0.0), ab / L, L > 1e-3); let n = vec2f(-t.y, t.x);
        let r = k.size / (a.w * view.tanHalfFov) * R.y; let w = max(r, 0.75); let e2 = w * 2.0; let s = f32(v32(v).x); let y = f32(v32(v).y); let P = mix(B - t * e2, A + t * e2, s) + n * y * e2; o.p = vec4f(P / R, a.z / a.w, 1.0); o.q = vec3f(mix(-e2, L + e2, s), y * e2, L) / w; o.d = a.w;
        let flick = 0.75 + 0.5 * hash11(i); let T = k.heat + 293.0; o.c = blackbody(T * 1.25) * pow(T / 1700.0, 4.0) * u.gain * flick * (r * r) / (w * w) * (2.0 * w / (2.0 * w + L)) * seen(p) ; if (max(o.c.r, o.c.g) < 1e-4) { o.p = vec4f(2.0, 2.0, 2.0, 1.0); } return o; }
      fn v32(v: u32) -> vec2i { let q = array<vec2i, 6>(vec2i(0,-1), vec2i(1,-1), vec2i(1,1), vec2i(0,-1), vec2i(1,1), vec2i(0,1)); return q[v]; }
      @fragment fn fs(o: V) -> @location(0) vec4f { if (hidden(o.p, o.d)) { discard; } let x = o.q.x - clamp(o.q.x, 0.0, o.q.z); let r2 = x * x + o.q.y * o.q.y; return vec4f(o.c * exp(-r2 * 1.6), 0.0); }` });
    this.solid = gpu.raster({ label: 'shards', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], depth: true, code: common + /* wgsl */`
      struct V { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) l: vec3f, @location(3) @interpolate(flat) k: vec3f, @location(4) d: f32 }
      @vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> V { var o: V; o.p = vec4f(2.0, 2.0, 2.0, 1.0); let k = e[i]; if (k.size <= 0.0) { return o; } let f = v / 6u; let c = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1))[v % 6u]; let s = select(-1.0, 1.0, (f & 1u) == 1u); let ax = f / 2u; var q = vec3f(c, s); var n = vec3f(0.0, 0.0, s); if (ax == 1u) { q = vec3f(s, c); n = vec3f(s, 0.0, 0.0); } else if (ax == 2u) { q = vec3f(c.x, s, c.y); n = vec3f(0.0, s, 0.0); }
        let h = hash33(vec3i(i32(i), 5, 1)); let g = hash33(vec3i(i32(i), 6, 1)); q *= vec3f(1.0, 0.35 + 0.5 * h.x, 0.08 + 0.1 * h.y) * k.size; q.x += q.y * (h.z - 0.5) * 1.2; q.y *= 1.0 + 0.6 * (g.x - 0.5) * sign(q.x);
        let axis = normalize(h - 0.5 + 1e-3); let an = (u.time + u.advance) * (4.0 + 14.0 * g.y) * select(1.0, 0.0, k.pos.y < 0.03) + 6.28 * g.z; let cs = cos(an); let sn = sin(an); let P = q * cs + cross(axis, q) * sn + axis * dot(axis, q) * (1.0 - cs); o.n = n * cs + cross(axis, n) * sn + axis * dot(axis, n) * (1.0 - cs); let p = k.pos + k.vel * u.advance; o.w = p + P; o.l = q / k.size; o.p = view.viewProj * vec4f(o.w, 1.0); o.d = o.p.w; o.k = vec3f(k.heat, seen(p), f32(i)); return o; }
      @fragment fn fs(o: V) -> @location(0) vec4f { let rag = 1.0 - max(abs(o.l.x), abs(o.l.y) * 1.6) + 0.55 * gnoise(vec3f(o.l.xy * 2.3, o.k.z * 7.1)) + 0.2 * gnoise(vec3f(o.l.xy * 7.0, o.k.z)); if (hidden(o.p, o.d) || o.k.y < 0.004 || rag < 0.12) { discard; } let n = normalize(o.n); let to = fireInfo.centre - o.w; let r2 = dot(to, to) + 0.3 * fireInfo.radius * fireInfo.radius; let E = fireInfo.intensity / r2 * max(dot(n, normalize(to)) * 0.8 + 0.2, 0.0); let edge = smoothstep(0.5, 0.12, rag + 0.2 * gnoise(o.l * 5.0 + o.k.z)); let T = o.k.x * mix(0.4, 0.85, edge) + 293.0;
        let c = vec3f(0.05, 0.045, 0.04) * (E * 0.318 + vec3f(0.12, 0.15, 0.2)) + blackbody(T * 1.25) * pow(T / 1700.0, 4.0) * smoothstep(750.0, 1150.0, T) * u.gain * 0.06; return vec4f(c, 1.0) * o.k.y; }` });
  }
  step(h) { const { sim } = this.fireball; this.U.set({ ...this.o, h, time: sim.time, lo: sim.min, hi: sim.max, shards: this.shards }); this.move.over({ u: this.U, e: this.state, vel: sim.vel.read, field: sim.phi.read, smp: this.gpu.samplers.linear }, this.count); }
  render({ view, target, distance, advance, streak, gain = 60 }) {
    this.depth ||= this.gpu.texture({ label: 'shardDepth', size: target.size, format: 'depth32float' }); this.U.set({ time: this.fireball.sim.time, advance, streak, gain }); const b = { view, u: this.U, e: this.state, dist: distance, ...this.fireball.coneBinds };
    if (this.shards) { const p = this.gpu.pass(target, { load: true, depth: this.depth }); this.solid.draw(p, b, 36, this.shards); p.end(); }
    const p = this.gpu.pass(target, { load: true }); this.glow.draw(p, b, 6, this.count - this.shards); p.end();
  }
  destroy() { this.state.destroy(); this.U.destroy(); this.depth?.destroy(); }
}
