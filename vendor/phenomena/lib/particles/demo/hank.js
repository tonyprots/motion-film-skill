/** Procedural silk hank: threads plied into 7 cords, the cords twisted along a breathing trefoil knot. One compute dispatch per sub-frame. Units: 1 = 10 cm. */
export function createHank(gpu, { strands, points }) {
  const pts = gpu.buffer(strands * points * 16), U = gpu.uniforms('HankU', { strands: 'u32', points: 'u32', time: 'f32', radius: 'f32', fray: 'f32', loosen: 'f32' }, { strands, points });
  const k = gpu.kernel({ label: 'hank', code: /* wgsl */`
#include <noise>
${U.wgsl}
@group(0) @binding(0) var<storage, read_write> pts: array<vec4f>; @group(0) @binding(1) var<uniform> u: HankU;
fn knot(a: f32) -> vec3f { let r = 1.02 + 0.44 * cos(3.0 * a); let w = 0.03 * sin(u.time * 0.5 + a * 2.0); return vec3f(r * cos(2.0 * a), 0.40 * sin(3.0 * a) + w, r * sin(2.0 * a)); }
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let s = g.x + g.y * 32768u; if (s >= u.strands) { return; } let h = vec4f(hash11(s * 4u), hash11(s * 4u + 1u), hash11(s * 4u + 2u), hash11(s * 4u + 3u)); let h2 = vec3f(hash11(s + 900001u), hash11(s + 1900001u), hash11(s + 2900001u));
  let cord = f32(s % 7u); let len = mix(1.1, 2.4, h.x); let start = h.y * 6.2831853; let loose = pow(h2.x, 90.0 / max(u.loosen, 0.05)); let rr = sqrt(mix(0.25, 1.0, h.z)); let hot = 0.35 + 0.65 * h2.y;
  for (var i = 0u; i < u.points; i++) {
    let f = f32(i) / f32(u.points - 1u); let a = start + (f - 0.5) * len; let e = 0.004; let C = knot(a); let T = normalize(knot(a + e) - knot(a - e));
    let n0 = vec3f(cos(3.0 * a) * cos(2.0 * a), sin(3.0 * a), cos(3.0 * a) * sin(2.0 * a)); let N = normalize(n0 - T * dot(n0, T)); let B = cross(T, N);
    let tw = a * 5.0 + u.time * 0.12; let ca = 6.2831853 * cord / 7.0 + tw + 0.35 * sin(a * 3.0 + cord); let swell = 1.0 + 0.16 * gnoise(vec3f(cos(a) * 2.0, sin(a) * 2.0, cord * 3.1)); let cr = select(0.158, 0.0, cord == 6.0) * swell;
    let ta = 6.2831853 * h.w + a * 11.0 + cord; let end = pow(abs(2.0 * f - 1.0), 6.0); var r = 0.079 * rr * swell * (1.0 + 0.09 * gnoise(vec3f(a * 5.0, ta, cord)));
    let q = C * 3.2 + vec3f(h2.z * 40.0, h2.y * 17.0, 0.0); let wander = curl(q * vec3f(0.6) + vec3f(0.0, u.time * 0.05, 0.0)) * 0.10 * loose + curl(C * 9.0 + f32(s % 61u) * 3.7) * 0.0032 * hot;
    r += end * end * 0.03 * h2.z * u.fray; var p = C + (N * cos(ca) + B * sin(ca)) * cr + (N * cos(ta) + B * sin(ta)) * r + wander + (N * (h2.y - 0.5) + B * (h2.z - 0.5)) * loose * 0.3 * (0.4 + end);
    p.y = max(p.y, -0.655 + 0.004 * h.x); pts[s * u.points + i] = vec4f(p, u.radius * mix(0.8, 1.2, h2.y) * smoothstep(0.0, 0.02, min(f, 1.0 - f))); }
}` });
  return { pts, strands, points, floor: -0.66, step(o) { U.set(o); k.run({ pts, u: U }, Math.ceil(Math.min(strands, 32768) / 64), Math.ceil(strands / 32768)); }, destroy() { pts.destroy(); U.destroy(); } };
}
