/** scene.js: the test section. A chrome sphere on a strut, a polished black floor, a long softbox overhead and a glowing honeycomb upstream. */
export const BALL = [0, 0, 0, 0.1];
export const FLOOR = -0.3;

export function createScene(gpu, vol) {
  const SU = gpu.uniforms('Room', { ball: 'vec4f', keyColor: 'vec3f', lamp: 'vec3f', lampColor: 'vec3f' });
  const pass = gpu.screen({ label: 'room', targets: ['rgba16float', 'rgba16float'], code: /* wgsl */`
#include <view>
#include <pbr>
${vol.wgsl({ group: 1 })}
${SU.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> room: Room;
struct Out { @location(0) c: vec4f, @location(1) d: vec4f }
struct Hit { t: f32, n: vec3f, id: i32 }   // 1 sphere, 2 strut, 3 floor, 4 back wall, 5 honeycomb, 6 ceiling, 7 front, 8 far end
const LO = vec3f(-0.62, ${FLOOR}, -0.95); const HI = vec3f(2.6, 0.62, 2.2);
fn rect(p: vec2f, c: vec2f, h: vec2f, f: f32) -> f32 { let q = smoothstep(h + f, h - f, abs(p - c)); return q.x * q.y; }
fn trace(o: vec3f, d: vec3f, skipBall: bool) -> Hit { var h = Hit(1e4, vec3f(0.0), 0);
  let q = select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let e = (select(LO, HI, q > vec3f(0.0)) - o) / q;
  if (e.x <= e.y && e.x <= e.z) { h = Hit(e.x, vec3f(-sign(q.x), 0.0, 0.0), select(5, 8, q.x > 0.0)); } else if (e.y <= e.z) { h = Hit(e.y, vec3f(0.0, -sign(q.y), 0.0), select(3, 6, q.y > 0.0)); } else { h = Hit(e.z, vec3f(0.0, 0.0, -sign(q.z)), select(4, 7, q.z > 0.0)); }
  // faired strut: an ellipse extruded from the floor to the sphere
  let k = vec2f(1.0 / 0.011, 1.0 / 0.0045); let a = d.xz * k; let b = o.xz * k; let A = dot(a, a); let B = dot(a, b); let D = B * B - A * (dot(b, b) - 1.0);
  if (D > 0.0) { let t = (-B - sqrt(D)) / A; let y = o.y + d.y * t; if (t > 1e-3 && t < h.t && y < -room.ball.w * 0.99) { let p = (o + d * t).xz * k * k; h = Hit(t, normalize(vec3f(p.x, 0.0, p.y)), 2); } }
  if (!skipBall) { let oc = o - room.ball.xyz; let b2 = dot(oc, d); let D2 = b2 * b2 - dot(oc, oc) + room.ball.w * room.ball.w; if (D2 > 0.0) { let t = -b2 - sqrt(D2); if (t > 1e-4 && t < h.t) { h = Hit(t, normalize(oc + d * t), 1); } } }
  return h; }
fn hexEdge(p: vec2f) -> f32 { let s = vec2f(1.0, 1.7320508); let a = (fract(p / s) - 0.5) * s; let b = (fract(p / s + 0.5) - 0.5) * s; let g = abs(select(b, a, dot(a, a) < dot(b, b))); return 0.5 - max(g.x, dot(g, s * 0.5)); }
// Radiance leaving the room's surfaces, without mirror reflections.
// blur: 0 = sharp honeycomb, 1 = its average.
fn surface(p: vec3f, d: vec3f, h: Hit, blur: f32) -> vec3f {
  let fall = room.keyColor / (1.0 + 5.0 * dot(p.xz - vec2f(0.25, -0.5), p.xz - vec2f(0.25, -0.5)));
  switch (h.id) {
    case 6: { return vec3f(0.0012, 0.0015, 0.002) + room.keyColor * (0.05 * exp(-1.5 * max(p.z + 0.35, 0.0)) * smoothstep(1.9, 0.2, abs(p.x - 0.35)) * smoothstep(-0.42, -0.2, p.z) + 0.5 * rect(p.xz, vec2f(0.25, -0.55), vec2f(0.85, 0.12), 0.012) + 0.035 * rect(p.xz, vec2f(0.2, 0.95), vec2f(0.7, 0.05), 0.01)); }
    case 4: { let seam = smoothstep(0.0, 0.004, abs(fract((p.x + 0.12) / 0.46) - 0.5) * 0.46); let v = smoothstep(${FLOOR}, 0.6, p.y); return room.keyColor * vec3f(0.0013, 0.0018, 0.0026) * (0.35 + 1.6 * v * v) * (0.35 + 0.65 * seam) * exp(-pow((p.x - 0.1) * 0.9, 2.0)); }
    case 5: { let q = p.zy / 0.021; let g = hexEdge(q); let c = max(-d.x, 0.0); let see = pow(c, 5.0); let r2 = dot(p.yz, p.yz); return vec3f(0.0015, 0.002, 0.003) + room.keyColor * mix(smoothstep(0.02, 0.09, g), 0.78, blur) * (0.03 + see) * exp(-r2 * 7.0) * 0.12; }
    case 3: { return fall * 0.0032 * volumeShadow(p, 0u) + room.lampColor * 0.004 * volumeShadow(p, 1u) / (0.03 + dot(room.lamp - p, room.lamp - p)); }
    case 2: { return fall * 0.012 * max(h.n.x * 0.3 + 0.4 - h.n.z * 0.6, 0.0) + room.lampColor * 0.02 * max(dot(h.n, normalize(room.lamp - p)), 0.0); }
    // the wall behind the camera: a grey card. With the glow on the ceiling it gives the chrome its silver sheen and a horizon
    case 7: { let g = smoothstep(-0.12, 0.62, p.y); return room.keyColor * (0.0006 + 0.02 * g * exp(-pow((p.x - 0.5) * 0.55, 2.0))); }
    default: { return vec3f(0.0008, 0.001, 0.0014); }
  } }
// The lamp is seen in reflections only; it stays out of the lens.
fn lampGlow(o: vec3f, d: vec3f, t: f32) -> vec3f { let l = room.lamp - o; let b = dot(l, d); if (b < 0.0 || b > t) { return vec3f(0.0); } let r = length(l - d * b); return room.lampColor * 40.0 * smoothstep(0.034, 0.02, r); }
// One mirror ray: smoke along the way, then the room, with one more bounce off the sphere or the floor.
fn bounce(p: vec3f, rd: vec3f, j: f32, skipBall: bool) -> vec3f { let h = trace(p, rd, skipBall); let m = volumeMarch(p, rd, 0.0, h.t, j); var c = lampGlow(p, rd, h.t); let q = p + rd * h.t;
  if (h.id == 1) { let r2 = reflect(rd, h.n); let h2 = trace(q + h.n * 1e-3, r2, true); c += 0.62 * surface(q + r2 * h2.t, r2, h2, 1.0); } else { c += surface(q, rd, h, 0.6); }
  if (h.id == 3) { let r2 = reflect(rd, h.n); let h2 = trace(q + h.n * 1e-3, r2, false); if (h2.id != 1) { c += (0.04 + 0.9 * pow(1.0 - abs(rd.y), 5.0)) * surface(q + r2 * h2.t, r2, h2, 1.0); } }
  return m.radiance + m.transmittance * c; }
@fragment fn fs(in: FsIn) -> Out { var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s)); let h = trace(r.o, r.d, false); let p = r.o + r.d * h.t; var c = vec3f(0.0);
  if (h.id == 1) { let F = fresnelSchlick(max(dot(h.n, -r.d), 0.0), vec3f(0.66, 0.68, 0.7)); let rough = 0.004; let n = normalize(h.n + (rand3(&s) - 0.5) * rough); c = F * bounce(p + h.n * 0.0015, reflect(r.d, n), rand(&s), true); }
  else { c = surface(p, r.d, h, 0.0);
    if (h.id == 3 || h.id == 2) { let rough = select(0.012, 0.10, h.id == 2); let n = normalize(h.n + (rand3(&s) - 0.5) * rough); let F = 0.04 + 0.96 * pow(1.0 - max(dot(h.n, -r.d), 0.0), 5.0); c += select(F, 0.5, h.id == 2) * bounce(p + h.n * 0.0015, reflect(r.d, n), rand(&s), false); } }
  return Out(vec4f(c, 1.0), vec4f(0.0, 0.0, 0.0, h.t)); }` });
  return { uniforms: SU, draw(binds, targets) { pass.full({ room: SU, ...binds, ...vol.binds }, targets); }, destroy() { SU.destroy(); } };
}
