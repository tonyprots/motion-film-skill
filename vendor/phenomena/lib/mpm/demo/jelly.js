/** Translucent gel shading for a SurfaceVolume: dielectric boundary, coloured absorption, single scattering, coloured shadows on a ceramic table. Demo-side code, not part of the library API. */
export const jellyShader = (surf, U) => /* wgsl */`
#include <view>
#include <pbr>
#include <noise>
#include <color>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: JellyU;
${surf.wgsl(1, 0)}
const LDIR = vec3f(-0.52, 0.62, -0.587); // back-left softbox
fn box(d: vec3f, c: vec3f, s: vec2f, f: f32) -> f32 { let z = dot(d, c); if (z <= 0.0) { return 0.0; } let r = normalize(cross(vec3f(0.0, 1.0, 0.0), c)); let w = cross(c, r); let p = abs(vec2f(dot(d, r), dot(d, w)) / z); let q = smoothstep(s + f, s - f, p); return q.x * q.y; }
fn fillEnv(d: vec3f) -> vec3f { var c = mix(vec3f(0.020, 0.017, 0.016), vec3f(0.045, 0.05, 0.06), smoothstep(-0.1, 0.9, d.y));
  c += vec3f(0.65, 0.8, 1.0) * 3.0 * box(d, normalize(vec3f(0.95, 0.42, 0.1)), vec2f(0.16, 0.5), 0.05); c += vec3f(1.0, 0.8, 0.62) * 0.7 * box(d, normalize(vec3f(-0.5, 0.5, 0.9)), vec2f(0.5, 0.35), 0.2); return c; }
fn env(d: vec3f) -> vec3f { return fillEnv(d) + vec3f(1.0, 0.95, 0.88) * 13.0 * box(d, normalize(LDIR), vec2f(0.34, 0.24), 0.05); }
fn sigma(c: vec3f) -> vec3f { return -log(clamp(c, vec3f(0.004), vec3f(0.98))) * u.density; }
fn jellyAlb(p: vec3f) -> vec3f { return surfColor(p); }
// Transmittance from p to the light through any gel on the way (straight line)
fn lightT(p: vec3f, d: vec3f, inside: bool) -> vec3f { var T = vec3f(1.0); var q = p; var ins = inside; for (var i = 0; i < 4; i++) { if (ins) { var t = surfTrace(q, d, 0.0, 1.0, -1.0); if (t < 0.0) { t = 0.02; } T *= exp(-sigma(jellyAlb(q + d * t * 0.5)) * t) * 0.93; q += d * (t + 0.0015); ins = false; } else { let t = surfTrace(q, d, 0.0005, 1.0, 1.0); if (t < 0.0) { break; } q += d * (t + 0.0015); ins = true; } } return T; }
fn table(p: vec3f, rd: vec3f, s: ptr<function, u32>) -> vec3f {
  let r = length(p.xz - vec2f(0.0)); let n0 = fbm(vec3f(p.xz * 26.0, 1.0), 5); let alb = mix(vec3f(0.075, 0.066, 0.058), vec3f(0.13, 0.115, 0.10), clamp(0.5 + n0, 0.0, 1.0)); let rough = 0.32 + 0.16 * n0;
  let n = normalize(vec3f(0.0, 1.0, 0.0) + 0.018 * vec3f(gnoise(p * 210.0), 0.0, gnoise(p * 210.0 + 31.0)));
  let L = normalize(normalize(LDIR) + (rand3(s) - 0.5) * vec3f(0.5, 0.36, 0.5)); let T = lightT(p + n * 0.0008, L, false); var c = brdf(n, -rd, normalize(LDIR), alb, 0.0, 0.6) * vec3f(1.0, 0.95, 0.88) * 4.6 * T;
  let k = cosineDir(n, rand2(s)); let t = surfTrace(p + n * 0.0008, k, 0.0005, 0.4, 1.0); if (t < 0.0) { c += alb * vec3f(0.085, 0.085, 0.09); } else { c += alb * jellyAlb(p + k * (t + 0.003)) * 0.10; }
  let v = -rd; let h = onb(n) * sampleVNDF(transpose(onb(n)) * v, rough * rough, rand2(s)); let rr = reflect(rd, h); if (rr.y > 0.0) { let F = fresnelSchlick(max(dot(v, h), 0.0), vec3f(0.04)).x; let q = surfTrace(p + n * 0.0008, rr, 0.0005, 0.4, 1.0); if (q < 0.0) { c += F * fillEnv(rr); } else { let hp = p + rr * q; c += F * jellyAlb(hp) * (0.1 + 0.9 * max(surfNormal(hp).y, 0.0)) * 0.3; } }
  return mix(fillEnv(normalize(vec3f(rd.x, 0.0, rd.z))), c, smoothstep(1.5, 0.2, r)); }
fn world(ro: vec3f, rd: vec3f, s: ptr<function, u32>) -> vec3f { if (rd.y < -1e-4) { let t = -ro.y / rd.y; if (t > 0.0) { return table(ro + rd * t, rd, s); } } return env(rd); }
fn radiance(ro0: vec3f, rd0: vec3f, s: ptr<function, u32>) -> vec3f {
  var ro = ro0; var rd = rd0; var T = vec3f(1.0); var L = vec3f(0.0); var inside = false; let eta = 1.36; let ld = normalize(LDIR);
  for (var b = 0; b < 9; b++) { let tf = select(1e3, -ro.y / rd.y, rd.y < -1e-5); 
    var t = surfTrace(ro, rd, 0.0, min(tf, 4.0), select(1.0, -1.0, inside));
    if (!inside) { if (t < 0.0) { return L + T * world(ro, rd, s); } }
    else { let leaves = t >= 0.0; if (!leaves) { t = min(tf, 0.03); }
      let col = jellyAlb(ro + rd * t * 0.5); let sg = sigma(col); let ss = u.scatter;
      // one scattering event drawn along the segment: the milky glow of gelatine
      let ts = -log(1.0 - rand(s) * (1.0 - exp(-ss * t))) / ss; let sp = ro + rd * ts; let jl = normalize(ld + (rand3(s) - 0.5) * 0.4); let ph = 0.09 + 0.12 * pow(max(dot(rd, jl), 0.0), 3.0);
      L += T * exp(-sg * ts) * (1.0 - exp(-ss * t)) * (lightT(sp, jl, true) * vec3f(1.0, 0.95, 0.88) * 9.0 * ph + 0.10 * mix(col, vec3f(1.0), 0.15)); T *= exp(-(sg + ss) * t);
      if (!leaves) { return L + T * table(ro + rd * t, rd, s) * 0.8; } }
    let p = ro + rd * t; var n = surfNormal(p); if (inside) { n = -n; } if (dot(n, rd) > -0.001) { n = normalize(n - rd * (dot(n, rd) + 0.02)); }
    let ci = -dot(n, rd); let F = fresnelDielectric(ci, select(eta, 1.0 / eta, inside)); let e = 0.0012;
    if (b == 0) { let r = reflect(rd, n); L += T * F * world(p + n * e, r, s); T *= 1.0 - F; let q = refract(rd, n, 1.0 / eta); rd = q; ro = p + q * e; inside = true; continue; }
    if (rand(s) < F) { rd = reflect(rd, n); ro = p + rd * e; } else { rd = refract(rd, n, select(1.0 / eta, eta, inside)); ro = p + rd * e; inside = !inside; }
    if (max(T.x, max(T.y, T.z)) < 0.01) { break; } }
  return L; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = seedPixel(vec2u(in.pos.xy), view.seed); var c = vec3f(0.0); for (var i = 0; i < u.spp; i++) { let o = (rand2(&s) - 0.5) / view.resolution; let r = cameraRay(view, in.uv + o, rand2(&s)); c += min(radiance(r.o, r.d, &s), vec3f(12.0)); } return vec4f(c / f32(u.spp), 1.0); }`;
