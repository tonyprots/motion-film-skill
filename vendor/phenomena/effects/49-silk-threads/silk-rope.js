/**
 * silk-rope.js — GPU fibre generator: tens of thousands of silk filaments laid into yarns, yarns into seven cords, cords into a rope that follows
 * any centreline (see rope-rod.js). Filaments are attached to the material of the rope: they slide, turn and flatten with it.
 * One compute dispatch per sub-frame. Output `pts`: vec4f(xyz, radius), strand after strand.
 */
export const CORDS = 7, YARNS = 19;
export class SilkRope {
  constructor(gpu, { strands, points, nodes }) {
    Object.assign(this, { gpu, strands, points, nodes }); this.pts = gpu.buffer(strands * points * 16); this.line = gpu.buffer(nodes * 32); this.near = gpu.buffer(nodes * 16);
    this.U = gpu.uniforms('RopeU', { strands: 'u32', points: 'u32', nodes: 'u32', seg: 'f32', start: 'f32', end: 'f32', reach: 'f32', radius: 'f32', cord: 'f32', lay: 'f32', turn: 'f32', loosen: 'f32', slack: 'f32', time: 'f32', bloom: 'f32', bloomAt: 'f32', bloomWidth: 'f32', unwind: 'f32', draw: 'f32' }, { strands, points, nodes });
    this.k = gpu.kernel({ label: 'silk-rope', code: /* wgsl */`
#include <hash>
${this.U.wgsl}
@group(0) @binding(0) var<storage, read_write> pts: array<vec4f>; @group(0) @binding(1) var<uniform> u: RopeU; @group(0) @binding(2) var<storage, read> line: array<vec4f>; @group(0) @binding(3) var<storage, read> near: array<vec4f>;
struct Fr { c: vec3f, t: vec3f, n: vec3f, b: vec3f }
fn L(i: i32) -> vec3f { return line[u32(clamp(i, 0, i32(u.nodes) - 1)) * 2u].xyz; }
fn frameAt(s: f32) -> Fr { // C2 cubic B-spline through the (already smooth) nodes
  let x = clamp(s / u.seg, 1.0, f32(u.nodes) - 2.01); let i = i32(x); let f = x - f32(i); let a = L(i - 1); let b = L(i); let c = L(i + 1); let d = L(i + 2); let g = 1.0 - f; let f2 = f * f; let f3 = f2 * f;
  var o: Fr; o.c = (g * g * g * a + (3.0 * f3 - 6.0 * f2 + 4.0) * b + (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) * c + f3 * d) / 6.0; o.t = normalize(-g * g * a + (3.0 * f2 - 4.0 * f) * b + (-3.0 * f2 + 2.0 * f + 1.0) * c + f2 * d);
  let n = mix(line[u32(i) * 2u + 1u].xyz, line[u32(i) * 2u + 3u].xyz, f); o.n = normalize(n - o.t * dot(n, o.t)); o.b = cross(o.t, o.n); return o; }
// Smooth random curve in the material coordinate, one per strand
fn wander(s: f32, h: vec3f, k: f32) -> vec3f { return sin(vec3f(1.0, 1.31, 0.83) * s * k + h * 6.2831853) * 0.6 + sin(vec3f(2.3, 1.9, 2.71) * s * k + h.yzx * 25.13) * 0.4; }
// Where two parts of the rope press together their fibres share the space up to the plane halfway between the centrelines.
fn press(p0: vec3f, c: vec3f, s: f32, R: f32) -> vec3f { var p = p0; let list = near[u32(clamp(s / u.seg + 0.5, 0.0, f32(u.nodes) - 1.0))];
  for (var k = 0; k < 4; k++) { let j = i32(list[k]); if (j < 0) { break; } var best = 1e9; var o = vec3f(0.0);
    for (var m = j - 5; m < j + 5; m++) { let a = L(m); let ab = L(m + 1) - a; let q = a + ab * saturate(dot(p - a, ab) / max(dot(ab, ab), 1e-9)); let d = dot(p - q, p - q); if (d < best) { best = d; o = q; } }
    let oc = o - c; let l = max(length(oc), 1e-4); let dir = oc / l; let x = dot(p - c, dir); p -= dir * max(R - 0.485 * l, 0.0) * pow(clamp(x / R, 0.0, 1.3), 2.0); }
  return p; }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let id = g.x + g.y * 32768u; if (id >= u.strands) { return; } let h = vec4f(hash11(id * 4u), hash11(id * 4u + 1u), hash11(id * 4u + 2u), hash11(id * 4u + 3u)); let h2 = vec4f(hash11(id + 900001u), hash11(id + 1900001u), hash11(id + 2900001u), hash11(id + 3900001u));
  let cord = f32(id % ${CORDS}u); let yarn = f32((id / ${CORDS}u) % ${YARNS}u); let span = u.end - u.start;
  let fly = h2.x < 0.012 * u.loosen; let fuzz = h2.x < 0.12 * u.loosen; let len = u.reach * mix(0.7, 1.25, h.x) * select(1.0, 0.75, fly);
  let core = cord == 6.0; let drawn = select(0.0, u.draw, core); let s0 = u.start + span * h.y; let wide = 1.0 + 0.16 * u.slack; let R0 = u.cord;
  let ya = yarn * 2.39996323; let yr = sqrt((yarn + 0.35) / ${YARNS}.0) * 0.80; let fr = sqrt(h.z) * 0.24; let fa0 = h.w * 6.2831853;
  for (var i = 0u; i < u.points; i++) {
    let f = f32(i) / f32(u.points - 1u); let s = s0 + (f - 0.5) * len; let F = frameAt(s - drawn); let e = 2.0 * f - 1.0; let tip = e * e * e * e * e * e;
    let z = (s - drawn - u.bloomAt) / u.bloomWidth; let b = u.bloom * exp(-z * z); let untwist = u.unwind * u.bloomWidth * tanh(z);
    let A = u.lay * s - untwist + u.turn; let ca = 6.2831853 * cord / 6.0 + A + 0.10 * sin(s * 1.7 + cord * 2.1); let swell = wide * (1.0 + 0.07 * sin(s * 2.3 + cord * 1.9) + 0.05 * sin(s * 5.1 + cord * 4.7));
    let cr = select(2.0 * R0, 0.0, core) * wide * (1.0 + b * (2.7 + 0.35 * sin(cord * 2.7))); let ta = ya + cord - 1.35 * A; let tb = fa0 + 9.0 * s;
    var q = (vec2f(cos(ta), sin(ta)) * yr + vec2f(cos(tb), sin(tb)) * fr) * R0 * swell; let er = vec2f(cos(ca), sin(ca)); let et = vec2f(-er.y, er.x);
    if (!core) { // an opened cord fans out into a veil: wide around the axis, thin across it
      let fan = dot(q, et) * (1.0 + b * 1.1) + b * R0 * (h2.w - 0.5) * 1.8; let deep = dot(q, er) * (1.0 + b * 0.5) - 0.35 * fan * fan / max(cr, R0) + b * R0 * 0.9 * (h2.y - 0.5) + b * R0 * 0.35 * sin(3.0 * s + 5.0 * fan / R0 * 0.3 - 1.1 * u.time + cord); q = er * deep + et * fan; }
    q += er * cr; var p3 = F.n * q.x + F.b * q.y;
    let w = wander(s, h2.yzw, 5.0 + 6.0 * h2.z); p3 += w * R0 * (0.045 + b * 0.05 + select(0.0, 0.10 + 0.25 * h2.w * h2.w, fuzz) * (0.35 + 0.65 * u.slack));
    p3 *= 1.0 + tip * 0.10 * h2.w;
    p3 = press(F.c + p3, F.c, s - drawn, 3.0 * R0) - F.c;
    if (fly) { let arch = sin(3.14159265 * min(f * mix(1.0, 0.62, step(0.55, h2.w)), 1.0)); let out = normalize(F.n * cos(fa0 + A) + F.b * sin(fa0 + A)); let amp = mix(0.25, 1.0, h.z * h.z) * R0 * 4.2 * (0.35 + 0.65 * u.slack); let air = wander(s * 0.6 + u.time * 0.10, h2.wyz, 2.2 + 2.0 * h2.z); p3 += (out * (0.75 + 0.3 * air.x) + air * 0.5) * amp * arch; }
    pts[id * u.points + i] = vec4f(F.c + p3, u.radius * mix(0.8, 1.2, h2.y) * smoothstep(0.0, 0.02, min(f, 1.0 - f))); }
}` });
  }
  /** Upload the centreline: 8 floats per node (position, 0, normal, 0) and 4 contact nodes per node (-1 = none). */
  setLine(nodes, contacts) { this.gpu.flush(); this.gpu.write(this.line, nodes); this.gpu.write(this.near, contacts); }
  /** seg: node spacing; start/end: stretch of rope that carries fibres; reach: mean filament length; radius: filament; cord: cord radius (rope radius = 3 cords); lay, turn, loosen, slack, bloom*, unwind, draw: see README. */
  update(o) { this.U.set(o); this.k.run({ pts: this.pts, u: this.U, line: this.line, near: this.near }, Math.ceil(Math.min(this.strands, 32768) / 64), Math.ceil(this.strands / 32768)); }
  destroy() { for (const x of [this.pts, this.line, this.near, this.U]) x.destroy(); }
}
