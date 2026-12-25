/** lib/raster/wgsl-screen.js — screen-space passes: GTAO, reflection tracing, edge-aware filter, volumetric fog, composition. */
const camera = (cam) => /* wgsl */`
#include <pbr>
${cam}
@group(0) @binding(0) var<uniform> cam: Cam;
fn worldAt(uv: vec2f, z: f32) -> vec3f { let p = cam.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, z, 1.0); return p.xyz / p.w; }
fn linZ(d: f32) -> f32 { return cam.near * cam.far / (cam.far - d * (cam.far - cam.near)); }
`;

/** Ground-truth ambient occlusion with bent normals (Jimenez et al. 2016; bent normal integral from XeGTAO). Output: bent normal, visibility. */
export const gtaoWGSL = (cam, u) => camera(cam) + /* wgsl */`
${u}
@group(0) @binding(1) var<uniform> A: AoU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let d = textureLoad(depthTex, px, 0); let n = textureLoad(normalTex, px, 0).xyz; if (d >= 1.0) { return vec4f(0.0, 1.0, 0.0, 1.0); }
  let P0 = worldAt(in.uv, d); let v = normalize(cam.eye - P0); let z = linZ(d); let P = P0 + (n * 0.0015 + v * 0.0008) * z;
  let rpx = clamp(A.radius * A.pxPerRad / z, 3.0, A.maxPx); let rw = rpx * z / A.pxPerRad;
  var s = seedPixel(vec2u(px), cam.seed); let rot = rand(&s); var ao = 0.0; var bent = vec3f(0.0);
  for (var i = 0; i < A.slices; i++) {
    let phi = (f32(i) + rot) * PI / f32(A.slices); let om = vec2f(cos(phi), sin(phi)); let dir = cam.right * om.x + cam.up * om.y;
    let od = normalize(dir - v * dot(dir, v)); let axis = normalize(cross(od, v)); let pn = n - axis * dot(n, axis); let pl = max(length(pn), 1e-5);
    let sg = select(-1.0, 1.0, dot(od, pn) >= 0.0); let cn = clamp(dot(pn, v) / pl, 0.0, 1.0); let na = sg * acos(cn);
    var hz = vec2f(cos(na + PI * 0.5), cos(na - PI * 0.5)); let low = hz; let j = rand(&s);
    for (var k = 0; k < A.steps; k++) {
      let t = (f32(k) + j) / f32(A.steps); let off = om * vec2f(1.0, -1.0) * (t * t * rpx + 1.2);
      for (var e = 0; e < 2; e++) {
        let q = px + vec2i(round(off * select(1.0, -1.0, e == 1))); if (any(q < vec2i(0)) || any(q >= vec2i(cam.resolution))) { continue; }
        let qd = textureLoad(depthTex, q, 0); if (qd >= 1.0) { continue; } let dl = worldAt((vec2f(q) + 0.5) / cam.resolution, qd) - P; let len = length(dl);
        let w = clamp((1.0 - len / rw) * 2.5, 0.0, 1.0); let c = mix(low[e], dot(dl / max(len, 1e-6), v), w); hz[e] = max(hz[e], c);
      }
    }
    let h0 = na + max(-acos(clamp(hz.y, -1.0, 1.0)) - na, -PI * 0.5); let h1 = na + min(acos(clamp(hz.x, -1.0, 1.0)) - na, PI * 0.5); let sn = sin(na);
    ao += pl * 0.25 * ((cn + 2.0 * h0 * sn - cos(2.0 * h0 - na)) + (cn + 2.0 * h1 * sn - cos(2.0 * h1 - na)));
    let t0 = (6.0 * sin(h0 - na) - sin(3.0 * h0 - na) + 6.0 * sin(h1 - na) - sin(3.0 * h1 - na) + 16.0 * sn - 3.0 * (sin(h0 + na) + sin(h1 + na))) / 12.0;
    let t1 = (-cos(3.0 * h0 - na) - cos(3.0 * h1 - na) + 8.0 * cn - 3.0 * (cos(h0 + na) + cos(h1 + na))) / 12.0; bent += (od * t0 + v * t1) * pl;
  }
  ao = pow(clamp(ao / f32(A.slices), 0.0, 1.0), A.power); return vec4f(normalize(bent + n * 1e-3), ao);
}`;

/**
 * Stochastic reflections. Rays are drawn from the GGX visible-normal distribution and marched through a depth buffer.
 * On the mirror plane they are marched through the depth of the mirrored render, so off-screen and hidden sides reflect correctly at any roughness.
 * Output: radiance (premultiplied by confidence), confidence.
 */
export const reflectWGSL = (cam, u) => camera(cam) + /* wgsl */`
${u}
@group(0) @binding(1) var<uniform> R: ReflU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var weightTex: texture_2d<f32>;
@group(0) @binding(5) var colorTex: texture_2d<f32>;
@group(0) @binding(6) var mirDepth: texture_depth_2d;
@group(0) @binding(7) var mirColor: texture_2d<f32>;
@group(0) @binding(8) var envSpecular: texture_2d<f32>;
@group(0) @binding(11) var envSmp: sampler;
@group(0) @binding(12) var linSmp: sampler;
fn envRadiance(d0: vec3f, rough: f32) -> vec3f { let d = vec3f(cam.envRot.x * d0.x - cam.envRot.y * d0.z, d0.y, cam.envRot.y * d0.x + cam.envRot.x * d0.z); return textureSampleLevel(envSpecular, envSmp, vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989), rough * (cam.envMips - 1.0)).rgb * cam.envGain; }
// Returns uv, metres along the ray, 1 on hit. NDC depth is linear in screen space, so uv and z are simply interpolated.
fn march(vp: mat4x4f, dt: texture_depth_2d, o: vec3f, dir: vec3f, maxD: f32, steps: i32, jit: f32, thick: f32) -> vec4f {
  let h0 = vp * vec4f(o, 1.0); var h1 = vp * vec4f(o + dir * maxD, 1.0); let mw = cam.near * 1.05; if (h0.w < mw) { return vec4f(0.0); }
  var total = maxD; if (h1.w < mw) { let k = (h0.w - mw) / (h0.w - h1.w); h1 = mix(h0, h1, k); total *= k; }
  let a = h0.xyz / h0.w; var dl = h1.xyz / h1.w - a; var s = 1.0;
  for (var k = 0; k < 2; k++) { if (a[k] + dl[k] > 1.0) { s = min(s, (1.0 - a[k]) / dl[k]); } else if (a[k] + dl[k] < -1.0) { s = min(s, (-1.0 - a[k]) / dl[k]); } } dl *= max(s, 0.0);
  let sz = vec2f(textureDimensions(dt)); var lo = 0.0; var hi = -1.0;
  for (var i = 0; i < steps; i++) {
    let u = (f32(i) + jit) / f32(steps); let t = u * mix(u, 1.0, 0.35); let p = a + dl * t; let ds = textureLoad(dt, vec2i(clamp(vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5) * sz, vec2f(0.0), sz - 1.0)), 0);
    if (p.z > ds) { if (thick > 1e6 || linZ(p.z) - linZ(ds) < thick + (linZ(p.z) - linZ(a.z + dl.z * lo)) * 1.0) { hi = t; break; } } lo = t;
  }
  if (hi < 0.0) { let e = a + dl; return vec4f(e.x * 0.5 + 0.5, 0.5 - e.y * 0.5, maxD, 0.0); }
  for (var i = 0; i < 7; i++) { let t = 0.5 * (lo + hi); let p = a + dl * t; let ds = textureLoad(dt, vec2i(clamp(vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5) * sz, vec2f(0.0), sz - 1.0)), 0); if (p.z > ds) { hi = t; } else { lo = t; } }
  let p = a + dl * hi; let uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); let ds = textureLoad(dt, vec2i(clamp(uv * sz, vec2f(0.0), sz - 1.0)), 0);
  if (thick < 1e6 && linZ(p.z) - linZ(ds) > thick) { return vec4f(uv, 0.0, 0.0); }
  let ta = hi * max(s, 0.0); return vec4f(uv, total * ta * h0.w / max((1.0 - ta) * h1.w + ta * h0.w, 1e-6), 1.0);
}
fn lodFor(rough: f32, dist: f32, total: f32, width: f32) -> f32 { let px = rough * rough * dist / total * width * R.lodScale; return clamp(log2(max(px, 1.0)), 0.0, 5.0); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let d = textureLoad(depthTex, px, 0); if (d >= 1.0) { return vec4f(0.0); }
  let w = textureLoad(weightTex, px, 0).rgb; let nr = textureLoad(normalTex, px, 0); let rough = nr.w; if (max(w.r, max(w.g, w.b)) < 0.004) { return vec4f(0.0); }
  let P = worldAt(in.uv, d); let v = normalize(cam.eye - P); let n = nr.xyz; let dist = length(cam.eye - P);
  let planar = R.planar > 0.5 && abs(dot(P, R.plane.xyz) - R.plane.w) < R.tolerance && dot(n, R.plane.xyz) > 0.6;
  let fade = 1.0 - smoothstep(R.maxRough * 0.75, R.maxRough, rough); if (!planar && (R.ssr < 0.5 || fade <= 0.0)) { return vec4f(0.0); }
  let b = onb(n); let ve = vec3f(dot(v, b[0]), dot(v, b[1]), max(dot(v, b[2]), 1e-3)); let a = max(rough * rough, 0.0004);
  var s = seedPixel(vec2u(px) + 4099u, cam.seed); var sum = vec4f(0.0); let N = R.samples;
  for (var i = 0; i < N; i++) {
    var u = rand2(&s); u.x *= 0.9; let h = b * sampleVNDF(ve, a, u); var l = reflect(-v, h); var c = vec3f(0.0); var conf = 0.0;
    if (planar) {
      let up = dot(l, R.plane.xyz); if (up < 0.02) { l = normalize(l + R.plane.xyz * (0.02 - up) * 1.5); } let o = P + R.plane.xyz * (R.plane.w - dot(P, R.plane.xyz) + 0.0005 * dist);
      let m = march(R.mirVP, mirDepth, o, l, R.maxDist * 4.0, R.planarSteps, rand(&s), 1e9);
      let q = textureSampleLevel(mirColor, linSmp, m.xy, lodFor(rough, m.z, dist + m.z, cam.resolution.x) * m.w); c = q.rgb; if (m.w < 0.5) { c += envRadiance(l, rough) * (1.0 - textureLoad(mirColor, vec2i(clamp(m.xy, vec2f(0.0), vec2f(0.9999)) * vec2f(textureDimensions(mirColor))), 0).a); } conf = 1.0;
    } else {
      if (dot(l, n) < 0.01) { continue; } let m = march(R.viewProj, depthTex, P + n * 0.004 * dist, l, R.maxDist, R.ssrSteps, rand(&s), R.thickness);
      if (m.w > 0.5) { let hn = textureLoad(normalTex, vec2i(m.xy * cam.resolution), 0).xyz; let e = min(m.xy, 1.0 - m.xy); conf = fade * smoothstep(0.0, 0.06, min(e.x, e.y)) * (1.0 - smoothstep(-0.05, 0.25, dot(hn, l))); c = textureSampleLevel(colorTex, linSmp, m.xy, lodFor(rough, m.z, dist + m.z, cam.resolution.x)).rgb; }
    }
    let lum = max(c.r, max(c.g, c.b)); c *= min(1.0, R.clampLum / max(lum, 1e-4)); sum += vec4f(c * conf, conf);
  }
  return sum / f32(N);
}`;

/** Joint bilateral 5x5 filter, used when few sub-frames are averaged. */
export const filterWGSL = (cam, u) => camera(cam) + /* wgsl */`
${u}
@group(0) @binding(1) var<uniform> F: FilU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var src: texture_2d<f32>;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let c0 = textureLoad(src, px, 0); let d = textureLoad(depthTex, px, 0); if (d >= 1.0) { return c0; } let z = linZ(d); let nr = textureLoad(normalTex, px, 0);
  let r = F.stepPx * select(1.0, clamp(nr.w * 5.0 - 0.15, 0.0, 1.0), F.byRough > 0.5); if (r < 0.25) { return c0; } var s = vec4f(0.0); var ws = 0.0;
  for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
    let q = clamp(px + vec2i(round(vec2f(f32(x), f32(y)) * r)), vec2i(0), vec2i(cam.resolution) - 1); let qz = linZ(textureLoad(depthTex, q, 0)); let qn = textureLoad(normalTex, q, 0);
    let w = exp(-f32(x * x + y * y) * 0.35 - abs(qz - z) / (z * 0.012 * r + 1e-4)) * pow(max(dot(qn.xyz, nr.xyz), 0.0), 24.0); let c = textureLoad(src, q, 0); let k = w * select(1.0, 1.0 / (1.0 + max(c.r, max(c.g, c.b))), F.byRough > 0.5); s += c * k; ws += k;
  } } return s / max(ws, 1e-6);
}`;

/** Ray-marched participating medium with shadowed single scattering. Output premultiplied: in-scattering, 1 - transmittance. */
export const fogWGSL = (cam, u, lighting, hook) => camera(cam) + /* wgsl */`
#include <phase>
#include <noise>
${u}
${lighting}
@group(0) @binding(1) var<uniform> fog: FogU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(9) var envIrradiance: texture_2d<f32>;
@group(0) @binding(12) var linSmp: sampler;
${hook || 'fn fogDensity(p: vec3f, time: f32) -> f32 { return 1.0; }'}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ip = vec2i(in.uv * vec2f(textureDimensions(depthTex))); let d = textureLoad(depthTex, ip, 0); let P = worldAt(in.uv, d); let ray = P - cam.eye; let len = length(ray); let dir = ray / len;
  var t0 = cam.near; let t1 = min(select(len, fog.maxDist, d >= 1.0), fog.maxDist); let dn = dot(dir, cam.clip.xyz); if (fog.clipOn > 0.5) { t0 = max(t0, (cam.clip.w - dot(cam.eye, cam.clip.xyz)) / max(dn, 1e-4)); }
  if (t1 <= t0) { return vec4f(0.0); }
  var s = seedPixel(vec2u(in.pos.xy) + 977u, cam.seed); let n = fog.steps; let j = rand(&s); var T = vec3f(1.0); var S = vec3f(0.0); var tp = t0;
  let amb = (textureSampleLevel(envIrradiance, linSmp, vec2f(0.5, 0.02), 0.0).rgb + textureSampleLevel(envIrradiance, linSmp, vec2f(0.5, 0.5), 0.0).rgb) * 0.5 * cam.envGain * fog.ambient + fog.glow;
  for (var i = 0; i < n; i++) {
    let u1 = (f32(i) + 1.0) / f32(n); let te = t0 + (t1 - t0) * u1 * mix(u1, 1.0, 0.5); let dt = te - tp; let p = cam.eye + dir * (tp + dt * j); tp = te;
    let dens = fog.density * exp(-max(p.y - fog.height, 0.0) * fog.falloff) * max(fogDensity(p, cam.time), 0.0); if (dens < 1e-7) { continue; }
    var li = amb; for (var k = 0u; k < lights.count; k++) { let vol = lights.cone[k].w; if (vol <= 0.0) { continue; } let ls = lightSample(k, p); let e = max(ls.irradiance.r, max(ls.irradiance.g, ls.irradiance.b)); if (e < 1e-6) { continue; } li += min(ls.irradiance, vec3f(fog.maxLight)) * vol * shadowHard(k, p) * phaseDual(dot(dir, ls.dir), fog.g, -0.15, 0.2); }
    let st = dens * (1.0 + fog.absorb); let tr = exp(-st * dt); S += T * li * fog.color * dens * (1.0 - tr) / st; T *= tr;
  }
  return vec4f(S, 1.0 - T.g);
}`;

/** base + env, optionally with traced reflections, plus the background. */
export const composeWGSL = (cam, u, background) => camera(cam) + /* wgsl */`
#include <noise>
#include <color>
${u}
@group(0) @binding(1) var<uniform> C: CompU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var baseTex: texture_2d<f32>;
@group(0) @binding(4) var envTex: texture_2d<f32>;
@group(0) @binding(5) var weightTex: texture_2d<f32>;
@group(0) @binding(6) var reflTex: texture_2d<f32>;
@group(0) @binding(8) var envSpecular: texture_2d<f32>;
@group(0) @binding(11) var envSmp: sampler;
fn envBackground(d0: vec3f, blur: f32) -> vec3f { let d = vec3f(cam.envRot.x * d0.x - cam.envRot.y * d0.z, d0.y, cam.envRot.y * d0.x + cam.envRot.x * d0.z); return textureSampleLevel(envSpecular, envSmp, vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989), blur * (cam.envMips - 1.0)).rgb * cam.envGain; }
${background || 'fn background(d: vec3f) -> vec3f { return C.bgColor + envBackground(d, C.bgBlur) * C.bgEnv; }'}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let d = textureLoad(depthTex, px, 0); if (d >= 1.0) { return vec4f(max(background(normalize(worldAt(in.uv, 1.0) - cam.eye)), vec3f(0.0)) * C.showBg, 1.0); }
  let base = textureLoad(baseTex, px, 0).rgb; let env = textureLoad(envTex, px, 0).rgb; if (C.useRefl < 0.5) { return vec4f(base + env, 1.0); }
  let r = textureLoad(reflTex, px, 0); return vec4f(base + env * (1.0 - r.a) + r.rgb * textureLoad(weightTex, px, 0).rgb, 1.0);
}`;

/** Depth-aware 3x3 upsample of the fog buffer, blended premultiplied. */
export const fogApplyWGSL = (cam) => camera(cam) + /* wgsl */`
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var fogTex: texture_2d<f32>;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let fs = vec2f(textureDimensions(fogTex)); let ds = vec2f(textureDimensions(depthTex)); let z = linZ(textureLoad(depthTex, vec2i(in.uv * ds), 0)); let c = in.uv * fs - 0.5; let b = floor(c); var s = vec4f(0.0); var w = 0.0;
  for (var y = -1; y <= 2; y++) { for (var x = -1; x <= 2; x++) { let q = clamp(vec2i(b) + vec2i(x, y), vec2i(0), vec2i(fs) - 1); let qz = linZ(textureLoad(depthTex, vec2i((vec2f(q) + 0.5) / fs * ds), 0)); let o = vec2f(q) - c; let k = exp(-dot(o, o) * 0.8) / (0.02 + abs(qz - z) / z); s += textureLoad(fogTex, q, 0) * k; w += k; } }
  return s / w;
}`;
export const REFL_FIELDS = { viewProj: 'mat4x4f', mirVP: 'mat4x4f', plane: 'vec4f', planar: 'f32', tolerance: 'f32', ssr: 'f32', maxRough: 'f32', maxDist: 'f32', thickness: 'f32', clampLum: 'f32', lodScale: 'f32', samples: 'i32', ssrSteps: 'i32', planarSteps: 'i32' };
export const FOG_FIELDS = { color: 'vec3f', density: 'f32', glow: 'vec3f', height: 'f32', falloff: 'f32', g: 'f32', maxDist: 'f32', ambient: 'f32', absorb: 'f32', maxLight: 'f32', clipOn: 'f32', steps: 'i32' };
export const COMP_FIELDS = { bgColor: 'vec3f', bgBlur: 'f32', bgEnv: 'f32', showBg: 'f32', useRefl: 'f32' };
export const AO_FIELDS = { radius: 'f32', maxPx: 'f32', pxPerRad: 'f32', power: 'f32', slices: 'i32', steps: 'i32' };
export const FILTER_FIELDS = { stepPx: 'f32', byRough: 'f32' };
/**
 * Lens gap filler. N sub-frames sample the lens at N points, which shows as N ghosts when defocus is large. Each sub-frame is therefore
 * blurred by the small disc one lens sample stands for (full circle of confusion / sqrt N), with foreground spill. In-focus pixels are untouched.
 */
export const lensWGSL = (cam, u) => camera(cam) + /* wgsl */`
${u}
@group(0) @binding(1) var<uniform> L: LensU;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(4) var src: texture_2d<f32>;
@group(0) @binding(12) var linSmp: sampler;
fn coc(z: f32) -> f32 { return min(L.scale * abs(1.0 / L.focus - 1.0 / z), L.maxPx); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let c0 = textureLoad(src, px, 0); let z = linZ(textureLoad(depthTex, px, 0)); let c = coc(z); let hi = vec2i(cam.resolution) - 1;
  var s = seedPixel(vec2u(px) + 31337u, cam.seed); let rot = TAU * rand(&s); let j = rand(&s); const N = 14; let lod = clamp(log2(c * 0.42), 0.0, 5.0); // tap spacing, so small highlights stay smooth
  var own = textureSampleLevel(src, linSmp, in.uv, lod); if (c < 0.6) { own = c0; } var w = 1.0; var fg = vec3f(0.0); var fa = 0.0;
  for (var i = 0; i < N; i++) {
    let r = sqrt((f32(i) + j) / f32(N)); let a = f32(i) * 2.39996323 + rot; let d = vec2f(cos(a), sin(a)) * r;
    if (c > 0.6) { let q = clamp(vec2i(in.pos.xy + d * c), vec2i(0), hi); let zs = linZ(textureLoad(depthTex, q, 0)); if (coc(zs) >= r * c * 0.8 - 0.5) { own += textureSampleLevel(src, linSmp, (in.pos.xy + d * c) / cam.resolution, lod); w += 1.0; } }
    let q = clamp(vec2i(in.pos.xy + d.yx * L.nearPx), vec2i(0), hi); let zs = linZ(textureLoad(depthTex, q, 0)); let cs = coc(zs);
    if (zs < z * 0.97 - 0.02 && zs < L.focus && cs > c * 1.2 && cs > r * L.nearPx && cs > 0.7) { let k = L.nearPx * L.nearPx / (cs * cs); fg += textureSampleLevel(src, linSmp, (in.pos.xy + d.yx * L.nearPx) / cam.resolution, clamp(log2(cs * 0.42), 0.0, 5.0)).rgb * k; fa += k; }
  }
  own /= w; if (fa <= 0.0) { return vec4f(own.rgb, 1.0); } return vec4f(mix(own.rgb, fg / fa, min(fa / f32(N), 1.0)), 1.0);
}`;
export const LENS_FIELDS = { scale: 'f32', focus: 'f32', maxPx: 'f32', nearPx: 'f32' };
