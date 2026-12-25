export const hash = /* wgsl */`
fn pcg(x: u32) -> u32 { let s = x * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn pcg3(p: vec3u) -> vec3u { var v = p * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> vec3u(16u); v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
fn u2f(x: u32) -> f32 { return f32(x >> 8u) * (1.0 / 16777216.0); }
fn hash11(x: u32) -> f32 { return u2f(pcg(x)); }
fn hash31(p: vec3i) -> f32 { return u2f(pcg3(vec3u(p)).x); }
fn hash33(p: vec3i) -> vec3f { let h = pcg3(vec3u(p)); return vec3f(u2f(h.x), u2f(h.y), u2f(h.z)); }
fn hash22(p: vec2i) -> vec2f { return hash33(vec3i(p, 7)).xy; }
fn hash21(p: vec2i) -> f32 { return hash33(vec3i(p, 13)).x; }
// Sequential RNG: var s = seedPixel(px, frame); rand(&s)
fn seedPixel(px: vec2u, n: u32) -> u32 { return pcg(px.x + pcg(px.y + pcg(n))); }
fn rand(s: ptr<function, u32>) -> f32 { *s = *s * 747796405u + 2891336453u; let x = *s; let w = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u; return u2f((w >> 22u) ^ w); }
fn rand2(s: ptr<function, u32>) -> vec2f { let a = rand(s); return vec2f(a, rand(s)); }
fn rand3(s: ptr<function, u32>) -> vec3f { let a = rand2(s); return vec3f(a, rand(s)); }
// Interleaved gradient noise: cheap blue-ish per-pixel dither, animate with n.
fn ign(px: vec2f, n: u32) -> f32 { let p = px + 5.588238 * f32(n % 64u); return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }
`;
export const noise = /* wgsl */`
#include <hash>
fn quintic(t: vec3f) -> vec3f { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
fn vnoise(p: vec3f) -> f32 { let i = vec3i(floor(p)); let f = quintic(fract(p));
  return mix(mix(mix(hash31(i), hash31(i + vec3i(1,0,0)), f.x), mix(hash31(i + vec3i(0,1,0)), hash31(i + vec3i(1,1,0)), f.x), f.y), mix(mix(hash31(i + vec3i(0,0,1)), hash31(i + vec3i(1,0,1)), f.x), mix(hash31(i + vec3i(0,1,1)), hash31(i + vec3i(1,1,1)), f.x), f.y), f.z); }
fn gradAt(i: vec3i, f: vec3f, o: vec3i) -> vec4f { let g = normalize(hash33(i + o) * 2.0 - 1.0 + 1e-5); return vec4f(g, dot(g, f - vec3f(o))); }
// Gradient noise: xyz = analytic derivative, w = value in about [-1,1].
fn gnoised(p: vec3f) -> vec4f { let i = vec3i(floor(p)); let f = fract(p); let u = quintic(f); let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = gradAt(i, f, vec3i(0)); let b = gradAt(i, f, vec3i(1,0,0)); let c = gradAt(i, f, vec3i(0,1,0)); let d = gradAt(i, f, vec3i(1,1,0)); let e = gradAt(i, f, vec3i(0,0,1)); let g = gradAt(i, f, vec3i(1,0,1)); let h = gradAt(i, f, vec3i(0,1,1)); let k = gradAt(i, f, vec3i(1,1,1));
  let v = mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
  let dx = mix(mix(b.w - a.w, d.w - c.w, u.y), mix(g.w - e.w, k.w - h.w, u.y), u.z); let dy = mix(mix(c.w - a.w, d.w - b.w, u.x), mix(h.w - e.w, k.w - g.w, u.x), u.z); let dz = mix(mix(e.w - a.w, g.w - b.w, u.x), mix(h.w - c.w, k.w - d.w, u.x), u.y);
  return vec4f(v.xyz + du * vec3f(dx, dy, dz), v.w) * 1.5; }
fn gnoise(p: vec3f) -> f32 { return gnoised(p).w; }
fn fbm(p0: vec3f, oct: i32) -> f32 { var p = p0; var a = 0.5; var s = 0.0; for (var i = 0; i < oct; i++) { s += a * gnoise(p); p = vec3f(0.8 * p.y - 0.6 * p.z, -0.8 * p.x + 0.36 * p.y + 0.48 * p.z, 0.6 * p.x + 0.48 * p.y + 0.64 * p.z).yxz * 2.03 + 17.3; a *= 0.5; } return s; }
fn ridged(p0: vec3f, oct: i32) -> f32 { var p = p0; var a = 0.5; var s = 0.0; var w = 1.0; for (var i = 0; i < oct; i++) { var n = 1.0 - abs(gnoise(p)); n = n * n * w; w = clamp(n * 2.0, 0.0, 1.0); s += a * n; p = p.yzx * 2.07 + 11.7; a *= 0.5; } return s; }
// Divergence-free noise (curl of a vector potential).
fn curl(p: vec3f) -> vec3f { let a = gnoised(p); let b = gnoised(p + vec3f(31.4, 47.1, 12.7)); let c = gnoised(p + vec3f(-19.1, 73.3, 55.5)); return vec3f(c.y - b.z, a.z - c.x, b.x - a.y); }
fn curlFbm(p: vec3f, oct: i32) -> vec3f { var q = p; var a = 1.0; var s = vec3f(0.0); for (var i = 0; i < oct; i++) { s += a * curl(q); q = q * 2.03 + 9.1; a *= 0.5; } return s; }
// Worley: x = F1, y = F2 distances, z = cell id hash.
fn worley(p: vec3f) -> vec3f { let i = vec3i(floor(p)); let f = fract(p); var r = vec3f(9.0, 9.0, 0.0); for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec3i(x, y, z); let h = hash33(i + o); let d = vec3f(o) + h - f; let l = dot(d, d); if (l < r.x) { r = vec3f(l, r.x, fract(h.x * 57.0 + h.y * 13.0)); } else if (l < r.y) { r.y = l; } } } } return vec3f(sqrt(r.xy), r.z); }
`;
export const sampling = /* wgsl */`
#include <hash>
const PI = 3.14159265359; const TAU = 6.28318530718;
fn onb(n: vec3f) -> mat3x3f { let s = select(-1.0, 1.0, n.z >= 0.0); let a = -1.0 / (s + n.z); let b = n.x * n.y * a; return mat3x3f(vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n); }
fn diskSample(u: vec2f) -> vec2f { let r = sqrt(u.x); let a = TAU * u.y; return r * vec2f(cos(a), sin(a)); }
fn cosineDir(n: vec3f, u: vec2f) -> vec3f { let d = diskSample(u); return onb(n) * vec3f(d, sqrt(max(0.0, 1.0 - u.x))); }
fn sphereDir(u: vec2f) -> vec3f { let z = u.x * 2.0 - 1.0; let r = sqrt(max(0.0, 1.0 - z * z)); let a = TAU * u.y; return vec3f(r * cos(a), r * sin(a), z); }
fn coneDir(d: vec3f, cosMax: f32, u: vec2f) -> vec3f { let z = mix(cosMax, 1.0, u.x); let r = sqrt(max(0.0, 1.0 - z * z)); let a = TAU * u.y; return onb(d) * vec3f(r * cos(a), r * sin(a), z); }
fn fib(i: f32, n: f32) -> vec3f { let z = 1.0 - (2.0 * i + 1.0) / n; let r = sqrt(max(0.0, 1.0 - z * z)); let a = i * 2.39996322973; return vec3f(r * cos(a), z, r * sin(a)); }
`;
