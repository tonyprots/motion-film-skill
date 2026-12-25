/** Shared demo set: an infinite surface that receives LightRig shadows and writes depth. */
export function createTable(gpu, { rig, floor, albedo, rough = 0.42, extra = '' }) {
  return gpu.raster({ label: 'table', targets: ['rgba16float'], depth: { compare: 'always' }, code: /* wgsl */`
#include <view>
#include <pbr>
#include <noise>
@group(0) @binding(0) var<uniform> view: View;
${rig.wgsl(0, 1)}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }
struct O { @location(0) c: vec4f, @builtin(frag_depth) z: f32 }
@fragment fn fs(@builtin(position) px: vec4f) -> O {
  var s = seedPixel(vec2u(px.xy), view.seed); let r = cameraRay(view, px.xy / view.resolution, vec2f(0.5)); var o: O; o.z = 1.0; let t = (${floor.toFixed(4)} - r.o.y) / r.d.y; if (t <= 0.0) { o.c = vec4f(0.002, 0.0022, 0.0026, 1.0); return o; }
  let p = r.o + r.d * t; let clip = view.viewProj * vec4f(p, 1.0); o.z = clamp(clip.z / clip.w, 0.0, 1.0); let lod = 1.0 - smoothstep(0.004, 0.03, t * view.tanHalfFov * 2.0 / view.resolution.y * 6.0);
  let g = p.xz; let big = fbm(vec3f(g * 1.3, 2.0), 4); let fine = fbm(vec3f(g * vec2f(9.0, 70.0), 7.0), 3) * lod; var alb = vec3f(${albedo.join(', ')}) * (1.0 + 0.5 * big + 0.55 * fine); let rough = clamp(${rough.toFixed(3)} + 0.2 * big + 0.22 * fine, 0.25, 0.9); ${extra}
  let n = normalize(vec3f(-0.03 * fine, 1.0, -0.10 * fine)); var c = vec3f(0.0); let fall = exp(-dot(p.xz, p.xz) * 0.03);
  for (var l = 0u; l < rigU.count; l++) { let L = rigDirTo(l, p); if (L.y <= 0.0) { continue; } c += rigColor(l, p) * brdf(n, -r.d, L, alb, 0.0, rough) * rigTransmittance(l, p, 0.0, rand(&s)); }
  o.c = vec4f(c * fall, 1.0); return o; }` });
}
