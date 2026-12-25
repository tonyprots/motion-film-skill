/** Layered opaque BSDF (diffuse / metal / coat / translucency / subsurface entry), rough dielectric, thin walls, thin films. Tangent space, z = shading normal. */
export const bsdf = (F) => /* wgsl */`
struct PtMat { a: vec4f, b: vec4f, c: vec4f, d: vec4f, e: vec4f, f: vec4f, g: vec4f, h: vec4f, i: vec4f, j: vec4f }
// a albedo,kind | b emission,flags | c eta,roughness | d k,anisotropy | e coat,coatRoughness,coatIor,film(nm) | f ior,cauchyB,filmIor,metal | g sigmaA,phaseG | h sigmaS,priority | i sssRadius,sssWeight | j translucency,-,film table layer,film table range (nm)
const PT_THIN = 1u; const PT_TSHADOW = 2u; const PT_HOOK = 4u;
@group(0) @binding(5) var<storage, read> ptMats: array<PtMat>;
@group(0) @binding(6) var ptLut: texture_3d<f32>;
@group(0) @binding(7) var ptLinear: sampler;

/** Live surface description: the material hook edits this. */
struct PtSurface { albedo: vec3f, roughness: f32, normal: vec3f, metal: f32, emission: vec3f, coat: f32, tangent: vec3f, coatRoughness: f32, anisotropy: f32, film: f32, translucency: f32, subsurface: f32 }
struct PtBounce { wi: vec3f, pdf: f32, w: vec3f, delta: bool, enter: u32 } // enter: 0 reflect, 1 transmit, 2 subsurface
struct PtLobes { ec: vec3f, avg: vec3f, coatS: vec3f, pc: f32, pm: f32, pd: f32, pt: f32, ps: f32, ax: f32, ay: f32, ac: f32, em: f32 }

fn ptLutAt(mu: f32, alpha: f32, eta: f32) -> vec4f { return textureSampleLevel(ptLut, ptLinear, vec3f(clamp(mu, 0.0, 1.0) * (31.0 / 32.0) + 0.5 / 32.0, sqrt(alpha) * (15.0 / 16.0) + 0.5 / 16.0, (log(eta) * 0.45511961 + 0.5) * (31.0 / 32.0) + 0.5 / 32.0), 0.0); }
fn ptFresnel(c0: f32, eta: f32) -> f32 { let c = min(abs(c0), 1.0); let g2 = eta * eta - 1.0 + c * c; if (g2 < 0.0) { return 1.0; } let g = sqrt(g2); let a = (g - c) / (g + c); let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0); return clamp(0.5 * a * a * (1.0 + b * b), 0.0, 1.0); }
fn ptFresnelC(c0: f32, eta: vec3f, k: vec3f) -> vec3f { let c = clamp(c0, 0.0, 1.0); let c2 = c * c; let s2 = 1.0 - c2; let e2 = eta * eta; let k2 = k * k; let t0 = e2 - k2 - s2; let ab = sqrt(t0 * t0 + 4.0 * e2 * k2); let t1 = ab + c2; let a = sqrt(max(0.5 * (ab + t0), vec3f(0.0))); let t2 = 2.0 * a * c; let rs = (t1 - t2) / (t1 + t2); let t3 = c2 * ab + s2 * s2; let t4 = t2 * s2; return 0.5 * (rs * (t3 - t4) / (t3 + t4) + rs); }
fn ptD(h: vec3f, ax: f32, ay: f32) -> f32 { let q = vec2f(h.x / ax, h.y / ay); let s = dot(q, q) + h.z * h.z; return 0.31830989 / (ax * ay * s * s); }
fn ptG1(w: vec3f, ax: f32, ay: f32) -> f32 { let z = abs(w.z); let q = vec2f(w.x * ax, w.y * ay); return 2.0 * z / (z + sqrt(dot(q, q) + z * z)); }
// Visible normals via spherical caps (Dupuy & Benyoub 2023)
fn ptVndf(wo: vec3f, ax: f32, ay: f32, u: vec2f) -> vec3f { let v = normalize(vec3f(wo.x * ax, wo.y * ay, wo.z)); let ph = 6.28318530718 * u.x; let z = (1.0 - u.y) * (1.0 + v.z) - v.z; let s = sqrt(clamp(1.0 - z * z, 0.0, 1.0)); let h = vec3f(s * cos(ph), s * sin(ph), z) + v; return normalize(vec3f(h.x * ax, h.y * ay, max(h.z, 1e-9))); }
fn ptVpdf(wo: vec3f, h: vec3f, ax: f32, ay: f32) -> f32 { return ptG1(wo, ax, ay) * abs(dot(wo, h)) * ptD(h, ax, ay) / max(abs(wo.z), 1e-6); }
fn ptMax3(c: vec3f) -> f32 { return max(c.x, max(c.y, c.z)); }
fn ptFrame(n: vec3f, t0: vec3f) -> mat3x3f { var t = t0 - n * dot(n, t0); let l = dot(t, t); if (l < 1e-12) { return onb(n); } t = t / sqrt(l); return mat3x3f(t, cross(n, t), n); }

// Fresnel of each interface. Thin-film colours come from a table (film.js) over view angle and thickness, looked up once per vertex.
${F.film ? /* wgsl */`@group(0) @binding(14) var ptFilmTex: texture_2d_array<f32>;
var<private> ptFilmR: vec3f;
fn ptSetFilm(mi: u32, s: PtSurface, front: bool, c: f32) { let q = ptMats[mi].j; ptFilmR = textureSampleLevel(ptFilmTex, ptLinear, vec2f(c, clamp(s.film / q.w, 0.0, 1.0)) * (63.0 / 64.0) + 0.5 / 64.0, i32(q.z) + select(1, 0, front), 0.0).rgb; }` : ''}
fn ptMetalF(mi: u32, s: PtSurface, c: f32) -> vec3f {
  ${F.film ? 'if (s.film > 0.0 && s.coat <= 0.0) { if (ptMats[mi].c.x > 0.0) { return s.albedo * ptFilmR; } return ptFilmR; }' : ''}
  if (ptMats[mi].c.x > 0.0) { return s.albedo * ptFresnelC(c, ptMats[mi].c.xyz, ptMats[mi].d.xyz); } return s.albedo + (1.0 - s.albedo) * pow(clamp(1.0 - c, 0.0, 1.0), 5.0);
}
fn ptCoatF(mi: u32, s: PtSurface, c: f32) -> vec3f { ${F.film ? 'if (s.film > 0.0) { return ptFilmR; }' : ''} return vec3f(ptFresnel(c, ptMats[mi].e.z)); }

fn ptLobesOf(mi: u32, s: PtSurface, wo: vec3f) -> PtLobes {
  var L: PtLobes; let a = max(s.roughness * s.roughness, 0.001); let as2 = sqrt(1.0 - 0.95 * clamp(s.anisotropy, 0.0, 1.0)); L.ax = max(a * as2, 0.001); L.ay = min(a / as2, 1.0); L.ac = max(s.coatRoughness * s.coatRoughness, 0.001); L.coatS = vec3f(1.0);
  if (s.coat > 0.0) { let e = ptLutAt(wo.z, L.ac, ptMats[mi].e.z); L.coatS = ${F.film ? 'select(vec3f(1.0), ptCoatF(mi, s, wo.z) / max(ptFresnel(wo.z, ptMats[mi].e.z), 1e-4), s.film > 0.0)' : 'vec3f(1.0)'}; L.ec = min(s.coat * e.x * L.coatS, vec3f(0.995)); L.avg = min(s.coat * e.z * L.coatS, vec3f(0.98)); }
  let base = 1.0 - L.ec; let dif = (1.0 - s.metal) * luma(base * s.albedo); L.em = ptLutAt(wo.z, L.ay, 1.0).w; if (s.anisotropy > 0.0) { L.em = 0.5 * (L.em + ptLutAt(wo.z, L.ax, 1.0).w); }
  L.pc = luma(L.ec); if (s.metal > 0.0) { L.pm = s.metal * luma(base * ptMetalF(mi, s, wo.z)); }
  L.ps = select(0.0, (1.0 - s.metal) * luma(base) * s.subsurface, ${!!F.sss}); L.pt = dif * s.translucency * (1.0 - s.subsurface); L.pd = dif * (1.0 - s.translucency) * (1.0 - s.subsurface);
  let sum = L.pc + L.pm + L.pd + L.pt + L.ps; if (sum > 1e-9) { let k = 1.0 / sum; L.pc *= k; L.pm *= k; L.pd *= k; L.pt *= k; L.ps *= k; } return L;
}
// f * cos in rgb, pdf in w (subsurface entry excluded: it is not a surface reflection)
fn ptOpaqueEval(mi: u32, s: PtSurface, L: PtLobes, wo: vec3f, wi: vec3f) -> vec4f {
  var f = vec3f(0.0); var pdf = 0.0; let c = abs(wi.z); if (c < 1e-6) { return vec4f(0.0); } let lam = c * 0.31830989;
  if (L.pd + L.pt > 0.0) { var k = (1.0 - s.metal) * (1.0 - s.subsurface) * lam * s.albedo; if (s.coat > 0.0) { let e = ptLutAt(c, L.ac, ptMats[mi].e.z).x; k *= (1.0 - L.ec) * (1.0 - min(s.coat * e * L.coatS, vec3f(0.995))) / (1.0 - L.avg); } if (wi.z > 0.0) { f += k * (1.0 - s.translucency); pdf += L.pd * lam; } else { f += k * s.translucency; pdf += L.pt * lam; } }
  if (wi.z <= 0.0) { return vec4f(f, pdf); } let h = normalize(wo + wi); let oh = max(dot(wo, h), 0.0);
  if (L.pm > 0.0) { let G1 = ptG1(wo, L.ax, L.ay); let D = ptD(h, L.ax, L.ay); let q = G1 * D / (4.0 * wo.z); let Fr = ptMetalF(mi, s, oh); f += s.metal * (1.0 - L.ec) * Fr * (1.0 + Fr * (1.0 - L.em) / L.em) * q * ptG1(wi, L.ax, L.ay); pdf += L.pm * q; }
  if (L.pc > 0.0) { let q = ptG1(wo, L.ac, L.ac) * ptD(h, L.ac, L.ac) / (4.0 * wo.z); f += s.coat * ptCoatF(mi, s, oh) * q * ptG1(wi, L.ac, L.ac); pdf += L.pc * q; }
  return vec4f(f, pdf);
}
fn ptOpaqueSample(mi: u32, s: PtSurface, L: PtLobes, wo: vec3f, ul: f32, u: vec2f) -> PtBounce {
  var r: PtBounce; if (L.pc + L.pm + L.pd + L.pt + L.ps <= 0.0) { return r; } var x = ul;
  if (x < L.ps) { r.enter = 2u; r.w = (1.0 - s.metal) * (1.0 - L.ec) * s.subsurface / L.ps; r.pdf = 1.0; return r; } x -= L.ps;
  if (x < L.pd + L.pt) { let d = diskSample(u); r.wi = vec3f(d, sqrt(max(1e-6, 1.0 - u.x))); if (x >= L.pd) { r.wi.z = -r.wi.z; r.enter = 1u; } }
  else { x -= L.pd + L.pt; var h: vec3f; if (x < L.pm) { h = ptVndf(wo, L.ax, L.ay, u); } else { h = ptVndf(wo, L.ac, L.ac, u); } r.wi = reflect(-wo, h); if (r.wi.z <= 0.0) { return PtBounce(); } }
  let e = ptOpaqueEval(mi, s, L, wo, r.wi); r.pdf = e.w; if (e.w > 0.0) { r.w = e.xyz / e.w; } return r;
}
// Dielectric. eta = n_transmitted / n_incident; wo.z > 0. Radiance is not scaled by 1/eta^2: it cancels between entry and exit.
fn ptGlassF(mi: u32, s: PtSurface, c: f32, ni: f32, nt: f32, thin: bool) -> vec3f {
  let f = ptFresnel(c, select(nt / ni, ptMats[mi].f.x, thin)); ${F.film ? 'if (s.film > 0.0) { return select(ptFilmR, vec3f(1.0), f >= 1.0); }' : ''} return vec3f(select(f, 2.0 * f / (1.0 + f), thin));
}
fn ptGlassEval(mi: u32, s: PtSurface, a: f32, wo: vec3f, wi: vec3f, ni: f32, nt: f32, thin: bool) -> vec4f {
  let eta = nt / ni; let e = ptLutAt(wo.z, a, select(eta, 1.0, thin)); let ms = 1.0 / max(select(e.x + e.y, e.w, thin), 0.05); let g = ptG1(wo, a, a); let gi = ptG1(wi, a, a);
  if (wi.z > 0.0 || thin) { let w2 = vec3f(wi.xy, abs(wi.z)); let h = normalize(wo + w2); let Fr = ptGlassF(mi, s, dot(wo, h), ni, nt, thin); let R = clamp(luma(Fr), 0.0, 1.0); let q = g * ptD(h, a, a) / (4.0 * wo.z); if (wi.z > 0.0) { return vec4f(Fr * q * gi * ms, R * q); } return vec4f((1.0 - Fr) * s.albedo * q * gi * ms, (1.0 - R) * q); }
  var h = -normalize(wo + eta * wi); if (h.z < 0.0) { h = -h; } let oh = dot(wo, h); let ih = dot(wi, h); if (oh <= 0.0 || ih >= 0.0) { return vec4f(0.0); } let Fr = ptGlassF(mi, s, oh, ni, nt, false); let R = clamp(luma(Fr), 0.0, 1.0); let den = oh + eta * ih;
  let q = g * oh * ptD(h, a, a) / wo.z * eta * eta * abs(ih) / max(den * den, 1e-12); return vec4f((1.0 - Fr) * s.albedo * q * gi * ms, (1.0 - R) * q);
}
fn ptGlassSample(mi: u32, s: PtSurface, a: f32, wo: vec3f, ni: f32, nt: f32, thin: bool, ul: f32, u: vec2f) -> PtBounce {
  var r: PtBounce; let eta = nt / ni; let smth = a < 0.0009; var h = vec3f(0.0, 0.0, 1.0); if (!smth) { h = ptVndf(wo, a, a, u); }
  let oh = dot(wo, h); let Fr = ptGlassF(mi, s, oh, ni, nt, thin); let R = clamp(luma(Fr), 0.0, 1.0); var w: vec3f;
  if (ul < R) { r.wi = reflect(-wo, h); if (r.wi.z <= 0.0) { return PtBounce(); } w = Fr / R; r.pdf = R; }
  else { r.enter = 1u; w = (1.0 - Fr) * s.albedo / max(1.0 - R, 1e-6); r.pdf = 1.0 - R; if (thin) { r.wi = reflect(-wo, h); r.wi.z = -max(abs(r.wi.z), 1e-5); } else { r.wi = refract(-wo, h, 1.0 / eta); if (dot(r.wi, r.wi) < 0.5) { r.enter = 0u; r.wi = reflect(-wo, h); } else if (r.wi.z >= 0.0) { return PtBounce(); } } }
  if (smth) { r.delta = true; r.w = w; return r; }
  let e = ptLutAt(wo.z, a, select(eta, 1.0, thin)); r.w = w * ptG1(r.wi, a, a) / max(select(e.x + e.y, e.w, thin), 0.05); r.pdf = max(ptGlassEval(mi, s, a, wo, r.wi, ni, nt, thin).w, 1e-9); return r;
}
/** Tilt a normal by the gradient of a height field (world units). For use in material hooks. */
fn ptBump(n: vec3f, grad: vec3f, strength: f32) -> vec3f { return normalize(n - strength * (grad - dot(grad, n) * n)); }
`;
/** Directional albedo tables: x = cos, y = sqrt(alpha), z = log ior ratio. rgba = reflect, transmit, cosine-average of reflect, metal (F=1). */
export const lutKernel = (bsdfCode) => /* wgsl */`
#include <sampling>
#include <color>
${bsdfCode}
@group(0) @binding(0) var ptOut: texture_storage_3d<rgba16float, write>;
fn albedoAt(mu: f32, a: f32, eta: f32, N: u32) -> vec3f { let wo = vec3f(sqrt(max(0.0, 1.0 - mu * mu)), 0.0, mu); var s = vec3f(0.0);
  for (var i = 0u; i < N; i++) { let u = vec2f((f32(i) + 0.5) / f32(N), f32(reverseBits(i)) * 2.3283064e-10); let h = ptVndf(wo, a, a, u.yx); let c = dot(wo, h); let F = ptFresnel(c, eta); let r = reflect(-wo, h); if (r.z > 0.0) { let g = ptG1(r, a, a); s += vec3f(F * g, 0.0, g); } let t = refract(-wo, h, 1.0 / eta); if (t.z < 0.0) { s.y += (1.0 - F) * ptG1(t, a, a); } } return s / f32(N); }
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (any(id >= vec3u(32u, 16u, 32u))) { return; }
  let mu = max(f32(id.x) / 31.0, 0.004); let r = f32(id.y) / 15.0; let a = max(r * r, 0.001); let eta = exp((f32(id.z) / 31.0 - 0.5) / 0.45511961); let e = albedoAt(mu, a, eta, 512u);
  var av = 0.0; for (var i = 0u; i < 16u; i++) { let m = (f32(i) + 0.5) / 16.0; av += 2.0 * m * albedoAt(m, a, eta, 64u).x / 16.0; } textureStore(ptOut, id, vec4f(e.x, e.y, av, e.z)); }`;
