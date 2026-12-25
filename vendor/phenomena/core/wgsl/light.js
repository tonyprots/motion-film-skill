export const pbr = /* wgsl */`
#include <sampling>
fn fresnelSchlick(c: f32, f0: vec3f) -> vec3f { return f0 + (1.0 - f0) * pow(clamp(1.0 - c, 0.0, 1.0), 5.0); }
// Exact dielectric Fresnel; eta = n_transmitted / n_incident.
fn fresnelDielectric(cosI: f32, eta: f32) -> f32 { let c = abs(cosI); let g2 = eta * eta - 1.0 + c * c; if (g2 < 0.0) { return 1.0; } let g = sqrt(g2); let a = (g - c) / (g + c); let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0); return 0.5 * a * a * (1.0 + b * b); }
fn dGGX(nh: f32, a: f32) -> f32 { let a2 = a * a; let d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
fn vSmith(nv: f32, nl: f32, a: f32) -> f32 { let a2 = a * a; return 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2) + 1e-6); }
// Cook-Torrance + Lambert, already multiplied by n.l. a = roughness^2.
fn brdf(n: vec3f, v: vec3f, l: vec3f, albedo: vec3f, metal: f32, rough: f32) -> vec3f { let nl = dot(n, l); if (nl <= 0.0) { return vec3f(0.0); } let nv = max(dot(n, v), 1e-4); let h = normalize(v + l); let a = max(rough * rough, 0.002); let f0 = mix(vec3f(0.04), albedo, metal); let F = fresnelSchlick(max(dot(v, h), 0.0), f0); return (F * dGGX(max(dot(n, h), 0.0), a) * vSmith(nv, nl, a) + (1.0 - F) * (1.0 - metal) * albedo / PI) * nl; }
// Visible-normal GGX sampling (Heitz 2018). ve/return in tangent space (z = normal).
fn sampleVNDF(ve: vec3f, a: f32, u: vec2f) -> vec3f { let vh = normalize(vec3f(a * ve.x, a * ve.y, ve.z)); let l2 = vh.x * vh.x + vh.y * vh.y; let t1 = select(vec3f(1.0, 0.0, 0.0), vec3f(-vh.y, vh.x, 0.0) / sqrt(max(l2, 1e-12)), l2 > 1e-9); let t2 = cross(vh, t1); let r = sqrt(u.x); let ph = TAU * u.y; let p1 = r * cos(ph); let s = 0.5 * (1.0 + vh.z); let p2 = mix(sqrt(max(0.0, 1.0 - p1 * p1)), r * sin(ph), s); let nh = p1 * t1 + p2 * t2 + sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2)) * vh; return normalize(vec3f(a * nh.x, a * nh.y, max(1e-6, nh.z))); }
fn smithG1(nv: f32, a: f32) -> f32 { let a2 = a * a; return 2.0 * nv / (nv + sqrt(a2 + (1.0 - a2) * nv * nv)); }
// Split-sum environment BRDF approximation (Karis).
fn envBRDF(f0: vec3f, rough: f32, nv: f32) -> vec3f { let r = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04); let a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y; let ab = vec2f(-1.04, 1.04) * a + r.zw; return f0 * ab.x + ab.y; }
`;
export const phase = /* wgsl */`
fn phaseHG(c: f32, g: f32) -> f32 { let g2 = g * g; return 0.0795774715 * (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5); }
fn phaseDual(c: f32, g1: f32, g2: f32, w: f32) -> f32 { return mix(phaseHG(c, g1), phaseHG(c, g2), w); }
fn phaseRayleigh(c: f32) -> f32 { return 0.0596831 * (1.0 + c * c); }
// Multiple-scattering octave approximation (Wrenninge/Hillaire). od = optical depth to the light.
fn multiScatter(od: f32, c: f32, g1: f32, g2: f32, w: f32) -> f32 { var a = 1.0; var b = 1.0; var k = 1.0; var s = 0.0; for (var i = 0; i < 4; i++) { s += b * exp(-od * a) * phaseDual(c, g1 * k, g2 * k, w); a *= 0.42; b *= 0.55; k *= 0.55; } return s; }
`;
export const studio = /* wgsl */`
// Procedural studio lighting: black void, key softbox, cool rim strip, warm kicker, faint gradient floor bounce. HDR, linear.
fn softbox(d: vec3f, c: vec3f, up: vec3f, size: vec2f, feather: f32) -> f32 { let z = dot(d, c); if (z <= 0.0) { return 0.0; } let r = normalize(cross(up, c)); let u = cross(c, r); let p = abs(vec2f(dot(d, r), dot(d, u)) / z); let q = smoothstep(size + feather, size - feather, p); return q.x * q.y; }
fn studioEnv(d: vec3f) -> vec3f { var c = mix(vec3f(0.012, 0.013, 0.016), vec3f(0.05, 0.055, 0.07), smoothstep(-0.3, 1.0, d.y));
  c += vec3f(1.0, 0.96, 0.9) * 9.0 * softbox(d, normalize(vec3f(-0.6, 0.75, 0.45)), vec3f(0.0, 1.0, 0.0), vec2f(0.55, 0.3), 0.06);
  c += vec3f(0.55, 0.75, 1.0) * 6.0 * softbox(d, normalize(vec3f(0.9, 0.25, -0.5)), vec3f(0.0, 1.0, 0.0), vec2f(0.12, 0.8), 0.04);
  c += vec3f(1.0, 0.6, 0.35) * 1.6 * softbox(d, normalize(vec3f(-0.7, 0.05, -0.8)), vec3f(0.0, 1.0, 0.0), vec2f(0.4, 0.25), 0.12); return c; }
`;
