/** lib/raster/wgsl-surface.js — WGSL for geometry fetch, the material/vertex hook structs and the physically based surface shading. */
export const CAM_FIELDS = { viewProj: 'mat4x4f', invViewProj: 'mat4x4f', eye: 'vec3f', time: 'f32', mainEye: 'vec3f', seed: 'u32', clip: 'vec4f', resolution: 'vec2f', near: 'f32', far: 'f32', right: 'vec3f', subCount: 'f32', up: 'vec3f', aoOn: 'f32', envRot: 'vec2f', envGain: 'f32', envMips: 'f32' };
export const OBJ_FIELDS = { model: 'mat4x4f', tint: 'vec4f', data: 'vec4f' };

/** Fields every material has; user uniforms are appended to the same struct (`mat`). */
export const MATERIAL_BASE = {
  albedo: ['vec3f', [0.8, 0.8, 0.8]], roughness: ['f32', 0.5], emission: ['vec3f', [0, 0, 0]], metallic: ['f32', 0], sheen: ['vec3f', [0, 0, 0]], sheenRoughness: ['f32', 0.4],
  translucency: ['vec3f', [0, 0, 0]], scatterDistance: ['f32', 0.05], clearcoat: ['f32', 0], clearcoatRoughness: ['f32', 0.05], anisotropy: ['f32', 0], ior: ['f32', 1.5], opacity: ['f32', 1],
};

export const hookStructs = /* wgsl */`
struct Instance { position: vec3f, seed: f32, rotation: vec4f, scale: vec3f, id: f32, tint: vec4f, data: vec4f }
struct Vertex { position: vec3f, normal: vec3f, uv: vec2f, index: u32, instance: u32, world: vec3f, worldNormal: vec3f, tint: vec4f, data: vec4f, seed: f32, time: f32, axis: vec3f }
struct Frag { world: vec3f, normal: vec3f, local: vec3f, localNormal: vec3f, uv: vec2f, tint: vec4f, data: vec4f, instance: u32, axis: vec3f, viewDir: vec3f, front: bool, pixel: vec2f, footprint: f32, time: f32 }
struct Surface { albedo: vec3f, metallic: f32, normal: vec3f, roughness: f32, emission: vec3f, opacity: f32, sheen: vec3f, sheenRoughness: f32, translucency: vec3f, scatterDistance: f32, clearcoat: f32, clearcoatRoughness: f32, coatNormal: vec3f, anisotropy: f32, tangent: vec3f, ior: f32, occlusion: f32 }
`;

export const quatWGSL = /* wgsl */`
fn quatRotate(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn quatAxis(ax: vec3f, a: f32) -> vec4f { return vec4f(ax * sin(a * 0.5), cos(a * 0.5)); }
fn quatMul(a: vec4f, b: vec4f) -> vec4f { return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
`;

export const surfaceHelpers = /* wgsl */`
// Tilt normal n by the world-space gradient of a height field (metres per metre).
fn bumpNormal(n: vec3f, grad: vec3f) -> vec3f { return normalize(n - (grad - n * dot(grad, n))); }
// Fade for procedural detail of the given wavelength (m): 1 when resolved, 0 when below about two pixels.
fn detailFade(footprint: f32, wavelength: f32) -> f32 { return 1.0 - smoothstep(0.25, 0.6, footprint / wavelength); }
// Water film: w 0 dry, about 0.5 damp (dark, porous), 1 standing water (flat mirror over a dark base). flatN = undisturbed water normal.
fn applyWetness(s: ptr<function, Surface>, w: f32, porosity: f32, flatN: vec3f) { let damp = smoothstep(0.0, 0.5, w); let film = smoothstep(0.45, 0.95, w);
  (*s).albedo *= mix(1.0, 0.35, damp * porosity); (*s).roughness = mix((*s).roughness, min((*s).roughness, 0.28), damp); (*s).roughness = mix((*s).roughness, 0.035, film); (*s).normal = normalize(mix((*s).normal, flatN, film)); (*s).ior = mix((*s).ior, 1.333, film); }
`;

/** Image-based + direct lighting. Needs lightingWGSL and `cam`. */
export const shadingWGSL = /* wgsl */`
#include <pbr>
@group(0) @binding(8) var envSpecular: texture_2d<f32>;
@group(0) @binding(9) var envIrradiance: texture_2d<f32>;
@group(0) @binding(10) var dfgTex: texture_2d<f32>;
@group(0) @binding(11) var envSmp: sampler;
@group(0) @binding(12) var linSmp: sampler;
fn envUv(d0: vec3f) -> vec2f { let d = vec3f(cam.envRot.x * d0.x - cam.envRot.y * d0.z, d0.y, cam.envRot.y * d0.x + cam.envRot.x * d0.z); return vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989); }
fn envRadiance(d: vec3f, rough: f32) -> vec3f { return textureSampleLevel(envSpecular, envSmp, envUv(d), rough * (cam.envMips - 1.0)).rgb * cam.envGain; }
fn envIrr(d: vec3f) -> vec3f { return textureSampleLevel(envIrradiance, envSmp, envUv(d), 0.0).rgb * cam.envGain; } // irradiance / pi
fn dfg(nv: f32, rough: f32) -> vec3f { return textureSampleLevel(dfgTex, linSmp, vec2f(nv, rough), 0.0).rgb; }

fn dAniso(at: f32, ab: f32, th: f32, bh: f32, nh: f32) -> f32 { let a2 = at * ab; let d = vec3f(ab * th, at * bh, a2 * nh); let b2 = a2 / max(dot(d, d), 1e-12); return a2 * b2 * b2 / PI; }
fn vAniso(at: f32, ab: f32, tv: f32, bv: f32, nv: f32, tl: f32, bl: f32, nl: f32) -> f32 { return 0.5 / max(nl * length(vec3f(at * tv, ab * bv, nv)) + nv * length(vec3f(at * tl, ab * bl, nl)), 1e-6); }
fn dCharlie(nh: f32, a: f32) -> f32 { let s = sqrt(max(1.0 - nh * nh, 1e-6)); return (2.0 + 1.0 / a) * pow(s, 1.0 / a) / TAU; }
// Direction to the point of a spherical source nearest the mirror direction (Karis 2013).
fn sourceDir(l: vec3f, r: vec3f, size: f32) -> vec3f { let c = dot(l, r) * r - l; return normalize(l + c * clamp(size / max(length(c), 1e-5), 0.0, 1.0)); }
fn specOcclusion(nv: f32, ao: f32, rough: f32) -> f32 { return clamp(pow(nv + ao, exp2(-16.0 * rough - 1.0)) - 1.0 + ao, 0.0, 1.0); }
fn aoTint(ao: f32, alb: vec3f) -> vec3f { let a = 2.0404 * alb - 0.3324; let b = -4.7951 * alb + 0.6417; let c = 2.7552 * alb + 0.6903; return max(vec3f(ao), ((ao * a + b) * ao + c) * ao); }

struct Shaded { base: vec3f, env: vec3f, weight: vec3f }
// base = everything except the mirror lobe of the environment; env = that lobe; weight = its reflectance (so a traced radiance can replace it).
fn shadeSurface(in: Frag, s: Surface, ao0: vec4f, rng: ptr<function, u32>) -> Shaded {
  let n = s.normal; let v = in.viewDir; let nv = clamp(dot(n, v), 1e-3, 1.0); let metal = clamp(s.metallic, 0.0, 1.0);
  let rough = clamp(s.roughness, 0.03, 1.0); let a = rough * rough; let fi = (s.ior - 1.0) / (s.ior + 1.0); let f0 = mix(vec3f(fi * fi), s.albedo, metal);
  let e = dfg(nv, rough); let comp = 1.0 + f0 * (1.0 / max(e.x + e.y, 0.05) - 1.0); let eSpec = min((f0 * e.x + e.y) * comp, vec3f(1.0));
  let sheenOn = max(s.sheen.r, max(s.sheen.g, s.sheen.b)); let eSheen = dfg(nv, s.sheenRoughness).z * sheenOn; let under = 1.0 - min(eSheen, 1.0);
  let kd = s.albedo * (1.0 - metal) * (1.0 - eSpec) * under;
  let t = normalize(s.tangent - n * dot(s.tangent, n) + 1e-6); let b = cross(n, t); let at = max(a * (1.0 + s.anisotropy), 0.001); let ab = max(a * (1.0 - s.anisotropy), 0.001);
  let cc = clamp(s.clearcoat, 0.0, 1.0); let cn = s.coatNormal; let cnv = clamp(dot(cn, v), 1e-3, 1.0); let cr = clamp(s.clearcoatRoughness, 0.03, 1.0); let coatT = 1.0 - cc * (0.04 + 0.96 * pow(1.0 - cnv, 5.0));
  let r = reflect(-v, n); let trans = max(s.translucency.r, max(s.translucency.g, s.translucency.b));
  var o: Shaded; var sum = vec3f(0.0); var coat = vec3f(0.0);
  for (var i = 0u; i < lights.count; i++) {
    let ls = lightSample(i, in.world); if (max(ls.irradiance.r, max(ls.irradiance.g, ls.irradiance.b)) < 1e-6) { continue; }
    let nl = dot(n, ls.dir); let gl = dot(in.normal, ls.dir);
    if (nl > 0.0 && gl > -0.1) {
      let sh = shadowSoft(i, in.world, in.normal, ls, rng) * smoothstep(-0.1, 0.05, gl); if (sh > 0.0) {
        let e0 = ls.irradiance * sh; var c = kd / PI * nl;
        let l = sourceDir(ls.dir, r, ls.size); let h = normalize(v + l); let snl = max(dot(n, l), 1e-4); let nh = clamp(dot(n, h), 0.0, 1.0); let vh = clamp(dot(v, h), 0.0, 1.0);
        let an = clamp(a + ls.size * 0.5, 0.0, 1.0); let widen = a / an; // energy normalisation for the source size
        c += under * comp * fresnelSchlick(vh, f0) * dAniso(at, ab, dot(t, h), dot(b, h), nh) * widen * widen * vAniso(at, ab, dot(t, v), dot(b, v), nv, dot(t, l), dot(b, l), snl) * snl;
        if (sheenOn > 0.0) { let h2 = normalize(v + ls.dir); let sa = max(s.sheenRoughness * s.sheenRoughness, 0.01); c += s.sheen * dCharlie(clamp(dot(n, h2), 0.0, 1.0), sa) / (4.0 * (nl + nv - nl * nv)) * nl; }
        sum += c * e0;
        if (cc > 0.0) { let l2 = sourceDir(ls.dir, reflect(-v, cn), ls.size); let h2 = normalize(v + l2); let cnl = clamp(dot(cn, l2), 0.0, 1.0); let ca = cr * cr; let cw = ca / clamp(ca + ls.size * 0.5, 0.0, 1.0); coat += e0 * cc * (0.04 + 0.96 * pow(1.0 - clamp(dot(v, h2), 0.0, 1.0), 5.0)) * dGGX(clamp(dot(cn, h2), 0.0, 1.0), ca) * cw * cw * vSmith(cnv, cnl + 1e-4, ca) * cnl; }
      }
    }
    if (trans > 0.0) { // wrapped back transmission with shadow-map thickness (Jensen-style, Barre-Brisebois lobe)
      let thick = shadowThickness(i, in.world, in.normal, rng); let att = exp(-thick / max(s.scatterDistance * (0.35 + s.translucency), vec3f(1e-4)));
      let wrap = clamp(0.35 - gl, 0.0, 1.35) / 1.35; let fwd = pow(clamp(dot(v, -normalize(ls.dir + n * 0.35)), 0.0, 1.0), 6.0) * 1.5; sum += ls.irradiance * s.translucency * att * (wrap + fwd) / PI * (1.0 - metal);
    }
  }
  let ao = min(ao0.w, s.occlusion); let bent = normalize(mix(n, ao0.xyz, 0.8)); let so = specOcclusion(nv, ao, rough);
  sum += kd * envIrr(bent) * aoTint(ao, s.albedo); sum += s.sheen * eSheen / max(sheenOn, 1e-4) * envIrr(bent) * ao;
  if (trans > 0.0) { sum += s.translucency * (1.0 - metal) * 0.5 * (envIrr(-n) + envIrr(n)) * mix(ao, 1.0, 0.5) * 0.5; }
  // stretch the lookup direction for anisotropy, pull it to the normal for rough lobes
  let an = clamp(s.anisotropy, -1.0, 1.0); let ax = select(t, b, an >= 0.0); let bn = normalize(mix(n, normalize(cross(cross(ax, v), ax)), abs(an) * clamp(5.0 * rough, 0.0, 1.0))); let rb = normalize(mix(reflect(-v, bn), n, a * a * 0.6));
  let wSpec = eSpec * under; let lSpec = envRadiance(rb, rough) * so;
  sum += s.emission;
  if (cc > 0.02) {
    let ec = dfg(cnv, cr); let wc = vec3f(cc * (0.04 * ec.x + ec.y)); o.base = (sum + wSpec * lSpec) * coatT + coat; o.weight = wc; o.env = wc * envRadiance(reflect(-v, cn), cr) * specOcclusion(cnv, ao, cr);
  } else { o.base = sum; o.weight = wSpec; o.env = wSpec * lSpec; }
  return o;
}
`;

const stride = (l) => (l === 'vec4' ? 4 : 3);
/**
 * Full surface module for one material and one geometry layout.
 * Entry points: vs, fsAlpha (shadow cut-out), fsPre (normal target), fsMain (3 targets), fsOne (single target: mirror and blended).
 */
export function surfaceModule({ lighting, cam, obj, mat, geo, wgsl = '', decl = '', alphaTest, doubleSided, variantClip }) {
  const has = (n) => new RegExp(`fn\\s+${n}\\s*\\(`).test(wgsl);
  const st = stride(geo.layout), fetch = geo.fetch || `
fn fetchVertex(v: ptr<function, Vertex>) { let i = (*v).index;
  (*v).position = vec3f(vPos[i * ${st}u], vPos[i * ${st}u + 1u], vPos[i * ${st}u + 2u]);
  ${geo.normals ? `(*v).normal = vec3f(vNrm[i * ${st}u], vNrm[i * ${st}u + 1u], vNrm[i * ${st}u + 2u]);` : ''}
  ${geo.uvs ? '(*v).uv = vec2f(vUv[i * 2u], vUv[i * 2u + 1u]);' : ''} }`;
  const flat = !geo.normals && !geo.fetch || geo.flat;
  return /* wgsl */`
#include <noise>
#include <color>
${cam}
${obj}
${mat}
${hookStructs}
${lighting}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<uniform> obj: Obj;
@group(0) @binding(2) var<storage, read> vPos: array<f32>;
@group(0) @binding(3) var<storage, read> vNrm: array<f32>;
@group(0) @binding(4) var<storage, read> vUv: array<f32>;
@group(0) @binding(5) var<storage, read> instances: array<Instance>;
@group(0) @binding(6) var<storage, read> visibleIds: array<u32>;
@group(0) @binding(7) var aoTex: texture_2d<f32>;
@group(1) @binding(0) var<uniform> mat: Mat;
${quatWGSL}
${surfaceHelpers}
${shadingWGSL}
// Object-space direction -> world (default instancing; not valid with a custom transform hook).
fn localToWorldDir(f: Frag, d: vec3f) -> vec3f { let I = instances[f.instance]; let m = obj.model; return normalize(mat3x3f(m[0].xyz, m[1].xyz, m[2].xyz) * quatRotate(I.rotation, d * I.scale) + vec3f(1e-9)); }
${decl}
${wgsl}
${fetch}
struct VOut { @invariant @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) uv: vec2f, @location(3) local: vec3f, @location(4) localNormal: vec3f, @location(5) tint: vec4f, @location(6) data: vec4f, @location(7) @interpolate(flat) instance: u32, @location(8) axis: vec3f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var v: Vertex; v.index = vi; v.instance = ${geo.cull ? 'visibleIds[ii]' : 'ii'}; v.time = cam.time; v.normal = vec3f(0.0, 1.0, 0.0); let I = instances[v.instance];
  v.tint = I.tint * obj.tint; v.data = I.data + obj.data; v.seed = I.seed; fetchVertex(&v);
  ${has('deform') ? 'deform(&v);' : ''}
  ${has('transform') ? 'v.world = v.position; v.worldNormal = v.normal; v.axis = vec3f(0.0, 1.0, 0.0); transform(&v, I);' : `v.world = I.position + quatRotate(I.rotation, v.position * I.scale); v.worldNormal = quatRotate(I.rotation, v.normal / max(abs(I.scale), vec3f(1e-9))); v.axis = quatRotate(I.rotation, vec3f(0.0, 1.0, 0.0));`}
  let m = obj.model; let m3 = mat3x3f(m[0].xyz, m[1].xyz, m[2].xyz); let cof = mat3x3f(cross(m3[1], m3[2]), cross(m3[2], m3[0]), cross(m3[0], m3[1]));
  let w = m3 * v.world + m[3].xyz; var o: VOut; o.pos = cam.viewProj * vec4f(w, 1.0); o.world = w; o.normal = normalize(cof * v.worldNormal); o.uv = v.uv; o.local = v.position; o.localNormal = v.normal; o.tint = v.tint; o.data = v.data; o.instance = v.instance; o.axis = normalize(m3 * v.axis); return o;
}
fn surfaceAt(i: VOut, front: bool, dx: vec3f, dy: vec3f, f: ptr<function, Frag>) -> Surface {
  let v = normalize(cam.eye - i.world); var n = ${flat ? 'normalize(cross(dx, dy)); if (dot(n, v) < 0.0) { n = -n; }' : `normalize(i.normal); ${doubleSided ? 'if (!front) { n = -n; }' : ''}`}
  *f = Frag(i.world, n, i.local, i.localNormal, i.uv, i.tint, i.data, i.instance, normalize(i.axis), v, front, i.pos.xy, max(length(dx), length(dy)), cam.time);
  var t = cross((*f).axis, n); if (dot(t, t) < 1e-4) { t = cross(vec3f(0.31, 0.2, 0.93), n); }
  var s = Surface(mat.albedo * i.tint.rgb, mat.metallic, n, mat.roughness, mat.emission, mat.opacity * i.tint.a, mat.sheen, mat.sheenRoughness, mat.translucency, mat.scatterDistance, mat.clearcoat, mat.clearcoatRoughness, n, mat.anisotropy, normalize(t), mat.ior, 1.0);
  ${has('material') ? 'material(*f, &s);' : ''}
  // keep the shading normal in the visible hemisphere
  let nv = dot(s.normal, v); if (nv < 0.02) { s.normal = normalize(s.normal + v * (0.02 - nv)); } return s;
}
// Geometric specular antialiasing (Tokuyoshi & Kaplanyan 2019)
fn filterRough(r: f32, dnx: vec3f, dny: vec3f) -> f32 { let k = min(0.5 * (dot(dnx, dnx) + dot(dny, dny)), 0.18); return sqrt(sqrt(clamp(r * r * r * r + k, 0.0, 1.0))); }
@fragment fn fsAlpha(i: VOut, @builtin(front_facing) front: bool) { let dx = dpdx(i.world); let dy = dpdy(i.world); var f: Frag; let s = surfaceAt(i, front, dx, dy, &f); if (s.opacity < ${(alphaTest || 0.5).toFixed(3)}) { discard; } }
@fragment fn fsPre(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let dx = dpdx(i.world); let dy = dpdy(i.world); var f: Frag; let s = surfaceAt(i, front, dx, dy, &f); let dnx = dpdx(f.normal); let dny = dpdy(f.normal);
  ${alphaTest ? `if (s.opacity < ${alphaTest.toFixed(3)}) { discard; }` : ''}
  if (s.clearcoat > 0.02) { return vec4f(s.coatNormal, filterRough(s.clearcoatRoughness, dnx, dny)); } return vec4f(s.normal, filterRough(s.roughness, dnx, dny));
}
struct Out { @location(0) base: vec4f, @location(1) env: vec4f, @location(2) weight: vec4f }
@fragment fn fsMain(i: VOut, @builtin(front_facing) front: bool) -> Out {
  let dx = dpdx(i.world); let dy = dpdy(i.world); var f: Frag; var s = surfaceAt(i, front, dx, dy, &f); let dnx = dpdx(f.normal); let dny = dpdy(f.normal); s.roughness = filterRough(s.roughness, dnx, dny); s.clearcoatRoughness = filterRough(s.clearcoatRoughness, dnx, dny);
  var rng = seedPixel(vec2u(i.pos.xy), cam.seed); var ao = vec4f(s.normal, 1.0); if (cam.aoOn > 0.5) { ao = textureLoad(aoTex, vec2i(i.pos.xy), 0); }
  let r = shadeSurface(f, s, ao, &rng); return Out(vec4f(min(r.base, vec3f(6e4)), 1.0), vec4f(min(r.env, vec3f(6e4)), 1.0), vec4f(r.weight, 1.0));
}
@fragment fn fsOne(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let dx = dpdx(i.world); let dy = dpdy(i.world); var f: Frag; var s = surfaceAt(i, front, dx, dy, &f); let dnx = dpdx(f.normal); let dny = dpdy(f.normal); s.roughness = filterRough(s.roughness, dnx, dny); s.clearcoatRoughness = filterRough(s.clearcoatRoughness, dnx, dny);
  ${variantClip ? 'if (dot(cam.clip.xyz, i.world) < cam.clip.w) { discard; }' : ''}
  ${alphaTest ? `if (s.opacity < ${alphaTest.toFixed(3)}) { discard; }` : ''}
  var rng = seedPixel(vec2u(i.pos.xy), cam.seed); let r = shadeSurface(f, s, vec4f(s.normal, 1.0), &rng);
  ${variantClip ? 'return vec4f(min(r.base + r.env, vec3f(6e4)), 1.0);' : 'return vec4f(min(r.base * s.opacity + r.env, vec3f(6e4)), clamp(s.opacity + dot(r.weight, vec3f(0.333)) * (1.0 - s.opacity), 0.0, 1.0));'}
}`;
}
