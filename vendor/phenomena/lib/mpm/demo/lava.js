/** Incandescent lava with a cooling crust: shades a SurfaceVolume by its temperature channel. Demo-side code. */
export const lavaShader = (surf, rock) => /* wgsl */`
#include <view>
#include <pbr>
#include <noise>
#include <color>
@group(0) @binding(0) var<uniform> view: View;
${surf.wgsl(1, 0)}
${rock}
fn glow(T: f32) -> vec3f { return blackbody(max(T * 0.9, 1000.0)) * pow(max(T, 1.0) / 1450.0, 7.0) * smoothstep(720.0, 1150.0, T) * 1.9; }
fn sky(d: vec3f) -> vec3f { return mix(vec3f(0.030, 0.026, 0.028), vec3f(0.016, 0.026, 0.05), smoothstep(0.0, 0.7, d.y)); }
fn rockN(p: vec3f, h: f32) -> vec3f { let k = vec2f(1.0, -1.0); return normalize(k.xyy * colliderSDF(p + k.xyy * h) + k.yyx * colliderSDF(p + k.yyx * h) + k.yxy * colliderSDF(p + k.yxy * h) + k.xxx * colliderSDF(p + k.xxx * h)); }
fn moon(p: vec3f, n: vec3f, v: vec3f, a: vec3f, r: f32) -> vec3f { let l = normalize(vec3f(-0.35, 0.7, -0.62)); let s = select(0.0, 1.0, surfTrace(p + n * 0.012, l, 0.0, 3.0, 1.0) < 0.0); return brdf(n, v, l, a, 0.0, r) * vec3f(0.62, 0.78, 1.0) * 1.5 * s + a * sky(n) * 1.6; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = seedPixel(vec2u(in.pos.xy), view.seed); let ray = cameraRay(view, in.uv, rand2(&s)); let ro = ray.o; let rd = ray.d;
  var tr = 0.0; var hit = false; for (var i = 0; i < 180; i++) { let d = colliderSDF(ro + rd * tr); if (d < 0.0004 * (1.0 + tr)) { hit = true; break; } tr += d * 0.75; if (tr > 9.0) { break; } } if (!hit) { tr = 1e3; }
  let tl = surfTrace(ro, rd, 0.0, min(tr, 9.0), 1.0); let v = -rd; var c = sky(rd);
  if (tl >= 0.0) { let p = ro + rd * tl; var n = surfNormal(p); let T = surfTemp(p); let crust = smoothstep(1400.0, 1220.0, T);
    let q = p * vec3f(38.0, 38.0, 38.0); let g = gnoised(q).xyz * 0.35 + gnoised(q * 2.7).xyz * 0.25 + gnoised(q * 7.1).xyz * 0.12; let cr = ridged(p * 21.0, 4); n = normalize(n + g * crust * 0.55);
    // plates of crust insulate; the cracks between them show the hotter interior
    let Te = T + crust * (240.0 * smoothstep(0.55, 0.85, cr) - 330.0 * (1.0 - cr)); c = glow(Te) * (0.35 + 0.65 * pow(max(dot(n, v), 0.0), 0.5)); c += moon(p, n, v, vec3f(0.028, 0.026, 0.026), mix(0.3, 0.6, crust)); }
  else if (hit) { let p = ro + rd * tr; var n = rockN(p, 0.004); let w = p * 26.0; n = normalize(n + 0.5 * gnoised(w).xyz + 0.35 * gnoised(w * 3.3).xyz + 0.2 * gnoised(w * 9.0).xyz); let a = vec3f(0.05, 0.046, 0.044) * (0.8 + 0.9 * fbm(p * 14.0, 5));
    c = moon(p, n, v, a, 0.75); // one-bounce light from the lava: cosine-sampled rays into the volume
    for (var i = 0; i < 2; i++) { let d = cosineDir(n, rand2(&s)); let t = surfTrace(p + n * 0.008, d, 0.0, 1.2, 1.0); if (t >= 0.0) { c += a * glow(surfTemp(p + n * 0.008 + d * t)) * 0.5; } } c = mix(c, sky(rd), smoothstep(2.6, 6.0, tr)); }
  return vec4f(c, 1.0); }`;
