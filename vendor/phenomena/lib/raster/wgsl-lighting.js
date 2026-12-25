/**
 * lib/raster/wgsl-lighting.js — lights and soft shadows as a WGSL chunk. No scene or material knowledge:
 * the same chunk is used by the surface shader, by the fog, and by any outside shader (particles, volumes) through `renderer.lighting`.
 * Uses bind group 2.
 */
export const MAX_LIGHTS = 16, MAX_SHADOW_VIEWS = 24;

export const LIGHT_FIELDS = {
  pos: `vec4f[${MAX_LIGHTS}]`,    // xyz, kind (0 directional, 1 spot, 2 point)
  dir: `vec4f[${MAX_LIGHTS}]`,    // xyz = direction of travel, w = source radius (m), or tan(angular radius) for directional
  color: `vec4f[${MAX_LIGHTS}]`,  // rgb, range (0 = infinite)
  cone: `vec4f[${MAX_LIGHTS}]`,   // cosOuter, cosInner, first shadow layer (-1 none), volumetric gain
  sh: `vec4f[${MAX_LIGHTS}]`,     // near, far, texel size (m per m of distance, or m for directional), max penumbra radius (m)
  vp: `mat4x4f[${MAX_SHADOW_VIEWS}]`,
  count: 'u32', shadowRes: 'f32', blockerTaps: 'i32', shadowTaps: 'i32',
};

/** @param {string} struct WGSL of the `Lights` uniform struct */
export const lightingWGSL = (struct) => /* wgsl */`
#include <sampling>
${struct}
@group(2) @binding(0) var<uniform> lights: Lights;
@group(2) @binding(1) var shadowMap: texture_depth_2d_array;
@group(2) @binding(2) var shadowSmp: sampler_comparison;

// irradiance: at normal incidence, before shadowing. size: tangent of the angular radius of the source.
struct LightSample { dir: vec3f, dist: f32, irradiance: vec3f, size: f32 }
fn lightSample(i: u32, p: vec3f) -> LightSample {
  let kind = lights.pos[i].w; let col = lights.color[i];
  if (kind < 0.5) { return LightSample(-lights.dir[i].xyz, 1e4, col.rgb, lights.dir[i].w); }
  let d = lights.pos[i].xyz - p; let r = lights.dir[i].w; let dist = max(length(d), 1e-4); let l = d / dist;
  var e = 1.0 / max(dist * dist, max(r * r, 1e-4));
  if (col.w > 0.0) { let q = dist / col.w; let win = clamp(1.0 - q * q * q * q, 0.0, 1.0); e *= win * win; }
  if (kind < 1.5) { let c = clamp((dot(-l, lights.dir[i].xyz) - lights.cone[i].x) / max(lights.cone[i].y - lights.cone[i].x, 1e-4), 0.0, 1.0); e *= c * c * (3.0 - 2.0 * c); }
  return LightSample(l, dist, col.rgb * e, r / dist);
}
// World point -> (uv, depth, layer) in light i's shadow map. Layer < 0 when outside.
fn shadowCoord(i: u32, p: vec3f) -> vec4f {
  var layer = i32(lights.cone[i].z);
  if (lights.pos[i].w > 1.5) { let d = p - lights.pos[i].xyz; let a = abs(d); var f = 0; if (a.x >= a.y && a.x >= a.z) { f = select(1, 0, d.x > 0.0); } else if (a.y >= a.z) { f = select(3, 2, d.y > 0.0); } else { f = select(5, 4, d.z > 0.0); } layer += f; }
  let h = lights.vp[layer] * vec4f(p, 1.0); if (h.w <= 0.0) { return vec4f(0.0, 0.0, 0.0, -1.0); } let n = h.xyz / h.w;
  if (any(abs(n.xy) > vec2f(1.0)) || n.z > 1.0) { return vec4f(0.0, 0.0, 0.0, -1.0); }
  return vec4f(n.x * 0.5 + 0.5, 0.5 - n.y * 0.5, n.z, f32(layer));
}
// Depth value -> distance from the light plane in metres.
fn shadowMetres(i: u32, z: f32) -> f32 { let n = lights.sh[i].x; let f = lights.sh[i].y; if (lights.pos[i].w < 0.5) { return n + z * (f - n); } return n * f / max(f - z * (f - n), 1e-6); }
fn shadowTap(c: vec4f) -> f32 { if (c.w < 0.0) { return 1.0; } return textureSampleCompareLevel(shadowMap, shadowSmp, c.xy, i32(c.w), c.z); }
fn shadowDepth(c: vec4f) -> f32 { let n = i32(lights.shadowRes); return textureLoad(shadowMap, clamp(vec2i(c.xy * lights.shadowRes), vec2i(0), vec2i(n - 1)), i32(c.w), 0); }
// One hardware-filtered tap: for fog and particles. 1 = lit.
fn shadowHard(i: u32, p: vec3f) -> f32 { if (lights.cone[i].z < 0.0) { return 1.0; } let c = shadowCoord(i, p + lightSample(i, p).dir * 0.01); return shadowTap(c); }
// PCSS (Fernando 2005) with rotated Vogel disks. Offsets slide along the receiver plane, so wide penumbrae need no large bias.
fn shadowSoft(i: u32, p0: vec3f, n: vec3f, ls: LightSample, s: ptr<function, u32>) -> f32 {
  if (lights.cone[i].z < 0.0) { return 1.0; }
  let dirLight = lights.pos[i].w < 0.5; let l = ls.dir; let nl = clamp(dot(n, l), 0.0, 1.0);
  let texel = lights.sh[i].z * select(ls.dist, 1.0, dirLight);
  let p = p0 + n * texel * (0.6 + 2.0 * sqrt(1.0 - nl * nl)) + l * texel * 0.75;
  let f = onb(l); let slide = 1.0 / max(nl, 0.12); let maxR = lights.sh[i].w;
  let search = clamp(select(lights.dir[i].w * 3.0, maxR, dirLight), texel, maxR);
  let c0 = shadowCoord(i, p); if (c0.w < 0.0) { return 1.0; }
  let rot = TAU * rand(s); let jit = rand(s); let nb = lights.blockerTaps; var zb = 0.0; var hits = 0.0; let zr = shadowMetres(i, c0.z);
  for (var k = 0; k < nb; k++) {
    let r = sqrt((f32(k) + jit) / f32(nb)) * search; let a = f32(k) * 2.39996323 + rot; var o = f[0] * (cos(a) * r) + f[1] * (sin(a) * r);
    o -= l * clamp(dot(n, o) * slide, -4.0 * r, 4.0 * r); let c = shadowCoord(i, p + o); if (c.w < 0.0) { continue; }
    let z = shadowDepth(c); if (z < c.z) { zb += shadowMetres(i, z); hits += 1.0; }
  }
  if (hits < 0.5) { return 1.0; } zb /= hits;
  let pen = select(lights.dir[i].w * max(zr - zb, 0.0) / max(zb, 0.02), lights.dir[i].w * max(zr - zb, 0.0), dirLight);
  let rad = clamp(pen, texel * 1.2, maxR); let nt = lights.shadowTaps; var lit = 0.0; let rot2 = TAU * rand(s); let jit2 = rand(s);
  for (var k = 0; k < nt; k++) {
    let r = sqrt((f32(k) + jit2) / f32(nt)) * rad; let a = f32(k) * 2.39996323 + rot2; var o = f[0] * (cos(a) * r) + f[1] * (sin(a) * r);
    o -= l * clamp(dot(n, o) * slide, -4.0 * r, 4.0 * r); lit += shadowTap(shadowCoord(i, p + o));
  }
  return lit / f32(nt);
}
// Metres of material between p and the surface facing the light (0 when lit or unshadowed). Drives translucency.
fn shadowThickness(i: u32, p: vec3f, n: vec3f, s: ptr<function, u32>) -> f32 {
  if (lights.cone[i].z < 0.0) { return 0.0; } let ls = lightSample(i, p); let f = onb(ls.dir); let texel = lights.sh[i].z * select(ls.dist, 1.0, lights.pos[i].w < 0.5);
  var d = 0.0; for (var k = 0; k < 4; k++) { let o = diskSample(rand2(s)) * texel * 3.0; let c = shadowCoord(i, p - n * texel + f[0] * o.x + f[1] * o.y); if (c.w >= 0.0) { d += max(shadowMetres(i, c.z) - shadowMetres(i, shadowDepth(c)), 0.0); } } return d * 0.25;
}
`;
