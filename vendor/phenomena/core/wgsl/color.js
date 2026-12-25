export const color = /* wgsl */`
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn srgbToLinear(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
fn linearToSrgb(c: vec3f) -> vec3f { return select(1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
// Hex literal to linear, e.g. hex(0xFF8040u)
fn hex(h: u32) -> vec3f { return srgbToLinear(vec3f(f32((h >> 16u) & 255u), f32((h >> 8u) & 255u), f32(h & 255u)) / 255.0); }
fn xyzToRgb(c: vec3f) -> vec3f { return vec3f(dot(c, vec3f(3.2404542, -1.5371385, -0.4985314)), dot(c, vec3f(-0.9692660, 1.8760108, 0.0415560)), dot(c, vec3f(0.0556434, -0.2040259, 1.0572252))); }
// Blackbody chromaticity (linear sRGB, unit luminance), 1000K..40000K.
fn blackbody(T: f32) -> vec3f { let t = clamp(T, 1000.0, 40000.0); let u = (0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) / (1.0 + 8.42420235e-4 * t + 7.08145163e-7 * t * t); let v = (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) / (1.0 - 2.89741816e-5 * t + 1.61456053e-7 * t * t); let d = 2.0 * u - 8.0 * v + 4.0; let x = 3.0 * u / d; let y = 2.0 * v / d; return max(xyzToRgb(vec3f(x / y, 1.0, (1.0 - x - y) / y)), vec3f(0.0)); }
// Blackbody with physically plausible brightness growth, normalised to 1 at refT.
fn blackbodyHDR(T: f32, refT: f32) -> vec3f { return blackbody(T) * pow(max(T, 1.0) / refT, 4.0) * smoothstep(650.0, 1100.0, T); }
`;
export const spectral = /* wgsl */`
#include <color>
fn gaussW(x: f32, m: f32, a: f32, b: f32) -> f32 { let t = (x - m) * select(b, a, x < m); return exp(-0.5 * t * t); }
// CIE 1931 colour matching (Wyman et al. 2013), wavelength in nm.
fn cieXYZ(w: f32) -> vec3f { return vec3f(1.056 * gaussW(w, 599.8, 0.0264, 0.0323) + 0.362 * gaussW(w, 442.0, 0.0624, 0.0374) - 0.065 * gaussW(w, 501.1, 0.0490, 0.0382), 0.821 * gaussW(w, 568.8, 0.0213, 0.0247) + 0.286 * gaussW(w, 530.9, 0.0613, 0.0322), 1.217 * gaussW(w, 437.0, 0.0845, 0.0278) + 0.681 * gaussW(w, 459.0, 0.0385, 0.0725)); }
// Linear sRGB weight of a wavelength; may be negative out of gamut (sum first, clamp last). Averages to ~white over uniform 380-720 nm.
fn waveRGB(w: f32) -> vec3f { return xyzToRgb(cieXYZ(w)) * (340.0 / 106.9) * vec3f(0.830, 1.055, 1.102); }
fn sampleWave(u: f32) -> f32 { return mix(380.0, 720.0, u); }
// Cauchy / Sellmeier refractive index (nm).
fn iorBK7(w: f32) -> f32 { let l = w * 1e-3; let l2 = l * l; return sqrt(1.0 + 1.03961212 * l2 / (l2 - 0.00600069867) + 0.231792344 * l2 / (l2 - 0.0200179144) + 1.01046945 * l2 / (l2 - 103.560653)); }
fn iorDiamond(w: f32) -> f32 { let l = w * 1e-3; let l2 = l * l; return sqrt(1.0 + 4.3356 * l2 / (l2 - 0.011236) + 0.3306 * l2 / (l2 - 0.030625)); }
fn iorCauchy(w: f32, n: f32, b: f32) -> f32 { let l = w * 1e-3; return n + b * (1.0 / (l * l) - 1.0 / (0.5893 * 0.5893)); }
// Reflectance of a thin film (Airy summation, unpolarised). d in nm.
fn thinFilm(cosI: f32, d: f32, n0: f32, n1: f32, n2: f32, w: f32) -> f32 { let s1 = n0 / n1 * sqrt(max(0.0, 1.0 - cosI * cosI)); let c1 = sqrt(max(0.0, 1.0 - s1 * s1)); let s2 = n0 / n2 * sqrt(max(0.0, 1.0 - cosI * cosI)); if (s2 >= 1.0) { return 1.0; } let c2 = sqrt(1.0 - s2 * s2);
  let ph = 12.5663706 * n1 * d * c1 / w; let cp = cos(ph);
  let rs1 = (n0 * cosI - n1 * c1) / (n0 * cosI + n1 * c1); let rs2 = (n1 * c1 - n2 * c2) / (n1 * c1 + n2 * c2); let rp1 = (n1 * cosI - n0 * c1) / (n1 * cosI + n0 * c1); let rp2 = (n2 * c1 - n1 * c2) / (n2 * c1 + n1 * c2);
  let Rs = (rs1 * rs1 + rs2 * rs2 + 2.0 * rs1 * rs2 * cp) / (1.0 + rs1 * rs1 * rs2 * rs2 + 2.0 * rs1 * rs2 * cp); let Rp = (rp1 * rp1 + rp2 * rp2 + 2.0 * rp1 * rp2 * cp) / (1.0 + rp1 * rp1 * rp2 * rp2 + 2.0 * rp1 * rp2 * cp); return 0.5 * (Rs + Rp); }
`;
