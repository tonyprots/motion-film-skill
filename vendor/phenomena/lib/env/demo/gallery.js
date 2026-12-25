/** Preset gallery: a small path tracer (GGX + Lambert, environment importance sampling with MIS) with chrome, diffuse and brushed-gold spheres. */
import '../index.js';
export const FIELDS = { tile: 'vec4f', eye: 'vec3f', bgLod: 'f32', target_: 'vec3f', aspect: 'f32', tanH: 'f32', spp: 'u32', pad: 'vec2f' };
export const galleryShader = (U) => /* wgsl */`
#include <view>
#include <env>
#include <intersect>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> g: GalU;
struct Hit { t: f32, n: vec3f, m: i32 }
fn scene(o: vec3f, d: vec3f) -> Hit {
  var h = Hit(1e9, vec3f(0.0), -1); let c = array<vec4f, 3>(vec4f(-0.56, 0.5, 0.0, 0.5), vec4f(0.56, 0.5, 0.0, 0.5), vec4f(0.04, 0.19, 0.66, 0.19));
  for (var i = 0; i < 3; i++) { let s = hitSphere(o, d, c[i].xyz, c[i].w); let t = select(s.y, s.x, s.x > 1e-4); if (s.x <= s.y && t > 1e-4 && t < h.t) { h = Hit(t, normalize(o + d * t - c[i].xyz), i); } }
  let t = -o.y / d.y; if (t > 1e-4 && t < h.t) { let p = o + d * t; if (length(p.xz) < 1.62) { h = Hit(t, vec3f(0.0, 1.0, 0.0), 3); } }
  let tc = hitCyl(o, d, 1.62); if (tc > 1e-4 && tc < h.t) { let p = o + d * tc; if (p.y < 0.0 && p.y > -0.09) { h = Hit(tc, normalize(vec3f(p.x, 0.0, p.z)), 3); } } return h;
}
fn hitCyl(o: vec3f, d: vec3f, r: f32) -> f32 { let a = dot(d.xz, d.xz); let b = dot(o.xz, d.xz); let c = dot(o.xz, o.xz) - r * r; let q = b * b - a * c; if (q < 0.0) { return -1.0; } return (-b - sqrt(q)) / a; }
fn occluded(o: vec3f, d: vec3f) -> bool { return scene(o, d).m >= 0; }
fn tracePath(o0: vec3f, d0: vec3f, s: ptr<function, u32>) -> vec3f {
  var o = o0; var d = d0; var thr = vec3f(1.0); var L = vec3f(0.0); var pb = -1.0;
  for (var b = 0; b < 5; b++) {
    let h = scene(o, d); if (h.m < 0) { if (b == 0) { return envSample(d, g.bgLod); } let e = envRadiance(d); L += thr * e * select(envMis(pb, envPdf(d)), 1.0, pb < 0.0); break; }
    let p = o + d * h.t + h.n * 2e-4; let v = -d; let n = h.n; var al = vec3f(0.5); var me = 0.0; var ro = 0.9; if (h.m == 0) { al = vec3f(0.95, 0.95, 0.955); me = 1.0; ro = 0.0; } else if (h.m == 2) { al = vec3f(1.0, 0.71, 0.33); me = 1.0; ro = 0.34; } else if (h.m == 3) { al = vec3f(0.10, 0.10, 0.105); ro = 0.38; }
    if (ro < 0.05) { d = reflect(d, n); o = p; thr *= fresnelSchlick(dot(v, n), al); pb = -1.0; continue; }
    let a = ro * ro; let M = onb(n); let nv = max(dot(n, v), 1e-3); let ps = select(clamp(0.25 + 0.5 * pow(1.0 - nv, 3.0), 0.0, 1.0), 1.0, me > 0.5);
    let k = envImportance(rand2(s)); if (dot(k.dir, n) > 0.0 && !occluded(p, k.dir)) { let hh = normalize(v + k.dir); let pd = ps * dGGX(dot(n, hh), a) * smithG1(nv, a) / (4.0 * nv) + (1.0 - ps) * dot(n, k.dir) / PI; L += thr * brdf(n, v, k.dir, al, me, ro) * k.radiance / k.pdf * envMis(k.pdf, pd); }
    var l: vec3f; if (rand(s) < ps) { let m = M * sampleVNDF(v * M, a, rand2(s)); l = reflect(-v, m); } else { l = cosineDir(n, rand2(s)); } if (dot(l, n) <= 0.0) { break; }
    let hh = normalize(v + l); pb = ps * dGGX(dot(n, hh), a) * smithG1(nv, a) / (4.0 * nv) + (1.0 - ps) * dot(n, l) / PI; thr *= brdf(n, v, l, al, me, ro) / max(pb, 1e-6); o = p; d = l;
  } return L;
}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let px = g.tile.zw * view.resolution; let uv = (in.uv - g.tile.xy) / g.tile.zw; if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { discard; }
  let f = normalize(g.target_ - g.eye); let r = normalize(cross(f, vec3f(0.0, 1.0, 0.0))); let u = cross(r, f); var c = vec3f(0.0);
  for (var i = 0u; i < g.spp; i++) { let j = (rand2(&s) + rand2(&s) - 1.0) / px * 2.0; let q = (uv * 2.0 - 1.0) * vec2f(1.0, -1.0) + j; c += min(tracePath(g.eye, normalize(f + r * q.x * g.aspect * g.tanH + u * q.y * g.tanH), &s), vec3f(14.0)); }
  let gap = 1.0 - step(0.5, max(smoothstep(px.x * 0.5 - 2.0, px.x * 0.5 - 1.0, abs(uv.x - 0.5) * px.x), smoothstep(px.y * 0.5 - 2.0, px.y * 0.5 - 1.0, abs(uv.y - 0.5) * px.y)) * step(g.tile.z, 0.99)); return vec4f(c / f32(g.spp) * gap, 1.0);
}`;
