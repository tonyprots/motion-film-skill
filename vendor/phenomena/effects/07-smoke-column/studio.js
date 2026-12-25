/** studio.js — the set: polished black stone, a small dark bowl, an incense stick with a live ember, and a gelled backdrop. */
import { SmokeSheets } from './smoke-sheets.js';
export const studioWgsl = (U) => /* wgsl */`
#include <view>
#include <noise>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: Studio;
@group(0) @binding(2) var acc: texture_2d<f32>; @group(0) @binding(3) var tau: texture_2d<f32>; 
${SmokeSheets.resolve}
/** Dark plaster wall 1.1 m behind the set, washed from both sides by the spill of the gels. */
fn backdrop(o: vec3f, d: vec3f) -> vec3f { if (d.z > -0.02) { return vec3f(0.0004, 0.0005, 0.0007); } let p = o + d * (-1.1 - o.z) / d.z; let a = p.xy - vec2f(-0.50, 0.34); let b = p.xy - vec2f(0.60, 0.24);
  let tex = 0.75 + 0.5 * fbm(vec3f(p.xy * vec2f(5.0, 3.0), 0.0), 4); return (u.teal * 0.085 * exp(-dot(a, a) * 4.5) + u.violet * 0.065 * exp(-dot(b, b) * 4.0) + vec3f(0.0010, 0.0013, 0.0018)) * tex * smoothstep(-0.1, 0.25, p.y); }
/** Environment for reflections: two tall strip boxes and the backdrop. */
fn strips(o: vec3f, d: vec3f) -> vec3f { let a = atan2(d.x, -d.z); let v = smoothstep(-0.15, 0.1, d.y) * smoothstep(0.95, 0.75, d.y);
  return backdrop(o, d) + v * (u.teal * 2.6 * smoothstep(0.24, 0.17, abs(a + 1.5)) + u.violet * 3.0 * smoothstep(0.24, 0.17, abs(a - 1.6)) + vec3f(0.5, 0.55, 0.7) * 0.5 * smoothstep(0.1, 0.05, abs(a - 0.25)) * smoothstep(0.5, 0.6, d.y)); }
const BOWL = vec3f(0.0, 0.013, 0.0);
fn map(p: vec3f) -> vec2f { // distance, material: 1 bowl, 2 stick, 3 ash
  let q = p - BOWL; let r = length(q.xz); let outer = length(vec3f(q.x, q.y * 1.35, q.z)) - 0.021; let b = max(outer * 0.8, max(-p.y, p.y - 0.0245)) - 0.0008;
  let ash = p.y > u.tip - 0.010; let rs = select(0.0011, 0.0014 + 0.00025 * gnoise(p * 2400.0), ash); let s = length(p - vec3f(0.0, clamp(p.y, 0.0, u.tip - rs), 0.0)) - rs;
  return select(vec2f(b, 1.0), vec2f(s * 0.7, select(2.0, 3.0, ash)), s * 0.7 < b); }
fn nrm(p: vec3f) -> vec3f { let e = 0.00012; let h = vec2f(e, 0.0); return normalize(vec3f(map(p + h.xyy).x - map(p - h.xyy).x, map(p + h.yxy).x - map(p - h.yxy).x, map(p + h.yyx).x - map(p - h.yyx).x)); }
fn still(o: vec3f, d: vec3f) -> vec4f { // rgb, hit
  let b = o + d * max(dot(vec3f(0.0, 0.06, 0.0) - o, d), 0.0); if (length(b.xz) > 0.03) { return vec4f(0.0); }
  var t = max(dot(vec3f(0.0, 0.06, 0.0) - o, d) - 0.12, 0.0); var m = vec2f(1.0); for (var i = 0; i < 90; i++) { m = map(o + d * t); if (m.x < 0.00006 || t > 4.0) { break; } t += m.x; }
  if (m.x > 0.0004) { return vec4f(0.0); } let p = o + d * t; let n = nrm(p); let r = reflect(d, n); let f = 0.04 + 0.96 * pow(1.0 - max(dot(n, -d), 0.0), 5.0);
  let l1 = max(n.x * -0.95 + n.y * 0.3, 0.0); let l2 = max(n.x * 0.95 + n.y * 0.25, 0.0); let diff = u.teal * l1 + u.violet * l2 * 1.2;
  if (m.y < 1.5) { return vec4f(diff * 0.012 + strips(p, r) * (f + 0.05) * 0.3, 1.0); }
  if (m.y < 2.5) { return vec4f(diff * vec3f(0.10, 0.07, 0.05) * 1.4 + strips(p, r) * f * 0.25, 1.0); }
  let e = smoothstep(0.0045, 0.0005, abs(p.y - (u.tip - 0.0045))) * u.ember; return vec4f(diff * 0.35 + vec3f(0.9, 0.10, 0.012) * e * (0.3 + 1.4 * vnoise(p * 1300.0 + vec3f(0.0, view.time * 0.8, 0.0))), 1.0); }
fn scene(o: vec3f, d: vec3f) -> vec3f { let s = still(o, d); return select(backdrop(o, d), s.rgb, s.a > 0.5); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let r = cameraRay(view, in.uv, vec2f(0.5)); let px = vec2i(in.pos.xy); var c: vec3f; let s = still(r.o, r.d); let t = -r.o.y / r.d.y;
  if (s.a > 0.5) { c = s.rgb; } else if (r.d.y < -1e-4 && r.o.z + r.d.z * t > -0.55) { // polished stone
    let p = r.o + r.d * t; let n = normalize(vec3f(gnoise(p * 60.0) * 0.004, 1.0, gnoise(p * 60.0 + 9.0) * 0.004)); let q = reflect(r.d, n); let f = 0.05 + 0.95 * pow(1.0 - max(-r.d.y, 0.0), 5.0);
    let e = scene(p, q); let fall = exp(-dot(p.xz, p.xz) * 2.2);
    c = e * f + (u.teal * exp(-6.0 * dot(p.xz - vec2f(-0.35, 0.0), p.xz - vec2f(-0.35, 0.0))) + u.violet * exp(-6.0 * dot(p.xz - vec2f(0.35, 0.0), p.xz - vec2f(0.35, 0.0)))) * 0.045 * (0.6 + 0.8 * fbm(p * 30.0, 4)) * fall;
  } else { c = backdrop(r.o, r.d); }
  var k = vec4f(0.0); for (var j = 0; j < u.ss * u.ss; j++) { let q = px * u.ss + vec2i(j % u.ss, j / u.ss); k += resolveSheets(textureLoad(acc, q, 0), textureLoad(tau, q, 0).x); } k /= f32(u.ss * u.ss);
  return vec4f(c * k.a + k.rgb, 1.0); }
`;
