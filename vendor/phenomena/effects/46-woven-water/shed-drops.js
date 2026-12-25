/**
 * shed-drops.js: droplets that swell on a liquid thread, detach and fall.
 *
 * Slot k is born at the times (k + m n) / rate. While young it hangs from a host node and grows (the tracer blends it into the thread, so it
 * reads as a pendant drop); then it leaves with the velocity of its host and flies under gravity and Stokes-like drag until its life ends.
 * Writes vec4f(position, squared radius) into nodes[first ..], the format CurveTracer reads as spheres. No scene knowledge.
 */
export class ShedDrops {
  /** @param o { nodes: buffer (vec4f), hosts: node count to pick from, first: slot offset in nodes, count, chain: nodes per thread of the first family, edge: 0..1 share born at thread ends, floor, sphere: [x,y,z,r] } */
  constructor(gpu, o) {
    this.o = o; this.gpu = gpu; this.state = gpu.buffer(o.count * 32, { label: 'shed drops' });
    this.U = gpu.uniforms('Drops', { sphere: 'vec4f', gravity: 'vec3f', dt: 'f32', time: 'f32', rate: 'f32', radius: 'f32', grow: 'f32', life: 'f32', edge: 'f32', floorY: 'f32', on: 'f32', count: 'u32', hosts: 'u32', first: 'u32', chain: 'u32' },
      { count: o.count, hosts: o.hosts, first: o.first, chain: o.chain, edge: o.edge ?? 0.6, floorY: o.floor ?? -1e3, sphere: o.sphere || [0, 0, 0, 0] });
    this.step = gpu.kernel({ label: 'shed drops', code: /* wgsl */`#include <hash>
${this.U.wgsl}
struct Drop { p: vec4f, v: vec4f } // p.w = age (s, 0 = unborn), v.w = relative size
@group(0) @binding(0) var<uniform> D: Drops; @group(0) @binding(1) var<storage, read_write> s: array<Drop>; @group(0) @binding(2) var<storage, read_write> nodes: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let k = g.x; if (k >= D.count) { return; } var d = s[k]; let n = f32(D.count);
  let turn = floor((D.time * D.rate - f32(k)) / n); let h = hash33(vec3i(i32(k), i32(turn), 17)); let h2 = hash33(vec3i(i32(k), i32(turn), 91));
  var host = u32(h.x * f32(D.hosts)); if (h.y < D.edge) { let e = u32(h2.x * 5.0) + 2u; host = (host / D.chain) * D.chain + select(e, D.chain - 1u - e, h2.y < 0.5); } host = clamp(host, 2u, D.hosts - 3u); let H = nodes[host];
  if (D.on > 0.5 && turn >= 0.0 && turn != floor(((D.time - D.dt) * D.rate - f32(k)) / n) && H.w > 0.0) { d.p = vec4f(H.xyz, 1e-6); d.v = vec4f(vec3f(0.0), 0.35 + 0.75 * h.z * h.z); }
  if (d.p.w <= 0.0) { nodes[D.first + k] = vec4f(0.0, 0.0, 0.0, -1.0); s[k] = d; return; }
  d.p.w += D.dt; let size = d.v.w * D.radius; let f = clamp(d.p.w / D.grow, 0.0, 1.0); let r = size * sqrt(f);
  if (f < 1.0 && H.w > 0.0) { let q = H.xyz + normalize(D.gravity) * (sqrt(H.w) * 0.55 + r * 0.9 * f); d.v = vec4f((q - d.p.xyz) / max(D.dt, 1e-5), d.v.w); if (d.p.w < 3.0 * D.dt || dot(d.v.xyz, d.v.xyz) > 9.0) { d.v = vec4f(vec3f(0.0), d.v.w); } d.p = vec4f(q, d.p.w); }
  else { var v = d.v.xyz + D.gravity * D.dt - d.v.xyz * D.dt * 0.35 * D.radius / size; var p = d.p.xyz + v * D.dt; let c = p - D.sphere.xyz; let l = length(c); let R = D.sphere.w + size * 0.7;
    if (D.sphere.w > 0.0 && l < R) { p = D.sphere.xyz + c / l * R; v -= c / l * min(dot(v, c / l), 0.0); v *= 1.0 - min(6.0 * D.dt, 1.0); } d.p = vec4f(p, d.p.w); d.v = vec4f(v, d.v.w); }
  let end = smoothstep(D.life, D.life * 0.92, d.p.w); if (d.p.y < D.floorY || end <= 0.0) { d.p.w = 0.0; }
  nodes[D.first + k] = vec4f(d.p.xyz, r * r * end); s[k] = d; }` });
  }
  /** s: { rate (1/s), radius (m), grow (s), life (s), gravity, on } */
  update(dt, s, time) {
    this.U.set({ dt, time, rate: s.rate ?? 200, radius: s.radius ?? 0.003, grow: s.grow ?? 0.12, life: s.life ?? 2, gravity: s.gravity || [0, -9.81, 0], on: s.on === false ? 0 : 1 });
    this.step.over({ D: this.U, s: this.state, nodes: this.o.nodes }, this.o.count);
  }
  destroy() { this.state.destroy(); this.U.destroy(); }
}
