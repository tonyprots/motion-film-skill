/** Camera/time uniform shared by every effect. Fields must match VIEW_FIELDS. */
export const VIEW_FIELDS = { viewProj: 'mat4x4f', invViewProj: 'mat4x4f', view: 'mat4x4f', proj: 'mat4x4f', prevViewProj: 'mat4x4f', eye: 'vec3f', time: 'f32', right: 'vec3f', aspect: 'f32', up: 'vec3f', tanHalfFov: 'f32', fwd: 'vec3f', focus: 'f32', resolution: 'vec2f', jitter: 'vec2f', aperture: 'f32', dt: 'f32', frame: 'u32', sub: 'u32', seed: 'u32', subCount: 'u32', near: 'f32', far: 'f32' };
export const view = /* wgsl */`
struct View {
${Object.entries(VIEW_FIELDS).map(([k, t]) => `  ${k}: ${t},`).join('\n')}
}
struct Ray { o: vec3f, d: vec3f }
// uv: 0..1, (0,0) top-left. lens: two uniform randoms (use rand2) for depth of field, vec2f(0.5) for pinhole.
fn cameraRay(v: View, uv: vec2f, lens: vec2f) -> Ray {
  let ndc = (uv * 2.0 - 1.0) * vec2f(1.0, -1.0) + v.proj[2].xy; // proj[2].xy = -(jitter + lens:'global' shear): rays match rasterised geometry exactly
  let dir = v.fwd + v.right * (ndc.x * v.aspect * v.tanHalfFov) + v.up * (ndc.y * v.tanHalfFov);
  let r = v.aperture * sqrt(max(abs(lens.x * 2.0 - 1.0), 0.0)) * select(1.0, 0.0, all(lens == vec2f(0.5)));
  let a = 6.28318530718 * lens.y;
  let off = (v.right * cos(a) + v.up * sin(a)) * r;
  let p = v.eye + dir * v.focus;
  return Ray(v.eye + off, normalize(p - v.eye - off));
}
// World position from uv and a [0,1] depth-buffer value.
fn worldFromDepth(v: View, uv: vec2f, depth: f32) -> vec3f { let p = v.invViewProj * vec4f((uv * 2.0 - 1.0) * vec2f(1.0, -1.0), depth, 1.0); return p.xyz / p.w; }
fn linearDepth(v: View, d: f32) -> f32 { return v.near * v.far / (v.far - d * (v.far - v.near)); }
`;
