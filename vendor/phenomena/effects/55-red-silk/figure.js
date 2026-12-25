/**
 * figure.js: a life-size standing figure as one signed distance function (metres, feet at y = 0, facing +Z).
 * The same WGSL serves as cloth collider and as the source of the visible sculpture, so silk and stone always agree.
 */
import { Isosurface } from '../../lib/mesh/index.js';

export const figureWGSL = /* wgsl */`
fn fgSmin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
fn fgSmax(a: f32, b: f32, k: f32) -> f32 { return -fgSmin(-a, -b, k); }
fn fgEll(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return select(k0 * (k0 - 1.0) / k1, -min(r.x, min(r.y, r.z)), k0 < 1e-4); }
// Capsule whose radius runs from ra to rb.
fn fgLimb(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 { let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - mix(ra, rb, h); }
fn fgRotX(p: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
fn fgRotY(p: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }

// Head, origin between the ears, face towards +Z, chin at y = -0.115, crown at y = 0.125.
fn figureHead(p: vec3f) -> f32 {
  let q = vec3f(abs(p.x), p.yz);
  var d = fgEll(p - vec3f(0.0, 0.040, -0.014), vec3f(0.074, 0.088, 0.096));                        // skull
  d = fgSmin(d, fgEll(p - vec3f(0.0, -0.020, 0.028), vec3f(0.060, 0.082, 0.062)), 0.035);          // face
  d = fgSmin(d, fgLimb(q, vec3f(0.050, -0.052, 0.004), vec3f(0.012, -0.096, 0.064), 0.013, 0.014), 0.04); // jaw line
  d = fgSmin(d, fgEll(q - vec3f(0.030, -0.052, 0.052), vec3f(0.024, 0.030, 0.026)), 0.030);        // cheeks
  d = fgSmin(d, length(p - vec3f(0.0, -0.098, 0.078)) - 0.013, 0.022);                             // chin
  d = fgSmin(d, fgEll(q - vec3f(0.039, -0.020, 0.053), vec3f(0.019, 0.016, 0.019)), 0.034);        // cheekbones
  d = fgSmin(d, fgLimb(q, vec3f(0.012, 0.024, 0.086), vec3f(0.044, 0.023, 0.064), 0.0065, 0.0050), 0.022); // brow
  d = fgSmax(d, -(fgEll(q - vec3f(0.031, 0.001, 0.103), vec3f(0.0205, 0.0135, 0.026))), 0.014);    // eye sockets
  d = fgSmin(d, fgEll(q - vec3f(0.0305, -0.001, 0.0700), vec3f(0.0160, 0.0110, 0.0135)), 0.005);   // closed lids
  d = fgSmin(d, fgLimb(p, vec3f(0.0, 0.020, 0.086), vec3f(0.0, -0.028, 0.112), 0.0055, 0.0080), 0.013);   // nose bridge and tip
  d = fgSmin(d, fgEll(q - vec3f(0.0095, -0.032, 0.094), vec3f(0.0062, 0.0058, 0.0090)), 0.008);    // nostrils
  d = fgSmin(d, fgEll(p - vec3f(0.0, -0.060, 0.070), vec3f(0.032, 0.022, 0.018)), 0.018);          // muzzle
  d = fgSmin(d, fgLimb(q, vec3f(0.005, -0.0555, 0.0925), vec3f(0.0250, -0.0610, 0.0765), 0.0056, 0.0022), 0.005); // upper lip
  d = fgSmin(d, fgLimb(q, vec3f(0.006, -0.0700, 0.0915), vec3f(0.0205, -0.0640, 0.0775), 0.0070, 0.0026), 0.005); // lower lip
  d = fgSmin(d, fgEll(p - vec3f(0.0, 0.012, -0.062), vec3f(0.066, 0.078, 0.066)), 0.03);         // hair gathered low at the back
  return fgSmin(d, fgEll(q - vec3f(0.074, -0.004, -0.004), vec3f(0.008, 0.026, 0.016)), 0.01);     // ears
}
// The same head as a stylised sculpture: planes instead of features, hair as one smooth mass. Holds up uncovered.
fn figureHeadPlain(p: vec3f) -> f32 {
  let q = vec3f(abs(p.x), p.yz);
  var d = fgSmin(fgEll(p - vec3f(0.0, 0.036, -0.014), vec3f(0.070, 0.086, 0.092)), fgEll(p - vec3f(0.0, -0.022, 0.028), vec3f(0.055, 0.084, 0.060)), 0.04);
  d = fgSmin(d, fgEll(p - vec3f(0.0, -0.082, 0.050), vec3f(0.030, 0.028, 0.032)), 0.045);
  d = fgSmax(d, -fgEll(q - vec3f(0.032, -0.004, 0.108), vec3f(0.022, 0.018, 0.026)), 0.022);
  d = fgSmin(d, fgLimb(p, vec3f(0.0, 0.026, 0.080), vec3f(0.0, -0.030, 0.104), 0.0045, 0.0070), 0.012);
  let hair = fgSmax(fgEll(p - vec3f(0.0, 0.042, -0.022), vec3f(0.079, 0.093, 0.099)), 0.62 * p.z - 0.45 * p.y - 0.012, 0.006);
  d = min(d, hair); d = fgSmin(d, fgEll(p - vec3f(0.0, -0.002, -0.118), vec3f(0.046, 0.040, 0.036)), 0.012);
  return d;
}
fn figureHand(p: vec3f, w: vec3f, dir: vec3f, side: vec3f) -> f32 { // w wrist, dir along the closed fingers, side towards the thumb
  let n = cross(dir, side); let q = vec3f(dot(p - w, side), dot(p - w, dir), dot(p - w, n));
  var d = fgEll(q - vec3f(0.0, 0.048, 0.0), vec3f(0.036, 0.058, 0.019));
  for (var i = 0; i < 4; i++) { let x = 0.023 - 0.0155 * f32(i); let l = 0.158 + 0.018 * sin(1.05 * f32(i) + 0.45) - 0.008 * f32(i); d = fgSmin(d, fgLimb(q, vec3f(x, 0.085, 0.0), vec3f(x * 0.72, l, -0.006 - 0.010 * f32(i)), 0.0112, 0.0088), 0.012); }
  return fgSmin(d, fgLimb(q, vec3f(0.024, 0.025, 0.0), vec3f(0.046, 0.090, 0.012), 0.0130, 0.0095), 0.016);
}
fn figureHeadSpace(p: vec3f) -> vec3f { return fgRotX(fgRotY(p - vec3f(0.006, 1.655, 0.030), -0.12), 0.16); }
fn figureBust(p: vec3f) -> f32 { return figureTorso(p, figureHead(figureHeadSpace(p))); }
fn figureTorso(p: vec3f, head: f32) -> f32 { // neck, shoulders and chest under a given head
  var d = head;
  d = fgSmin(d, fgLimb(p, vec3f(0.0, 1.45, -0.012), vec3f(0.004, 1.60, 0.012), 0.056, 0.049), 0.03);
  let q = vec3f(abs(p.x), p.yz);
  d = fgSmin(d, fgLimb(q, vec3f(0.02, 1.475, -0.02), vec3f(0.155, 1.425, -0.012), 0.040, 0.046), 0.05); // trapezius to shoulder
  d = fgSmin(d, fgLimb(q, vec3f(0.014, 1.437, 0.052), vec3f(0.140, 1.452, 0.020), 0.008, 0.008), 0.016); // collar bones
  d = fgSmin(d, fgEll(p - vec3f(0.0, 1.300, 0.0), vec3f(0.142, 0.180, 0.098)), 0.06);
  return fgSmin(d, fgEll(q - vec3f(0.070, 1.285, 0.084), vec3f(0.056, 0.056, 0.044)), 0.05);
}
fn figureArms(p: vec3f) -> f32 {
  // both arms swept back and out like wings, the left one higher
  let sL = vec3f(0.166, 1.428, -0.010); let eL = vec3f(0.390, 1.535, -0.095); let wL = vec3f(0.585, 1.715, -0.180);
  let sR = vec3f(-0.166, 1.420, -0.014); let eR = vec3f(-0.400, 1.330, -0.110); let wR = vec3f(-0.625, 1.350, -0.215);
  var a = fgSmin(fgLimb(p, sL, eL, 0.048, 0.036), fgLimb(p, eL, wL, 0.036, 0.024), 0.006);
  a = fgSmin(a, figureHand(p, wL, normalize(vec3f(0.88, 0.32, -0.30)), normalize(vec3f(0.00, 0.60, 0.75))), 0.018);
  var b = fgSmin(fgLimb(p, sR, eR, 0.048, 0.036), fgLimb(p, eR, wR, 0.036, 0.024), 0.006);
  b = fgSmin(b, figureHand(p, wR, normalize(vec3f(-0.86, -0.28, -0.42)), normalize(vec3f(-0.15, 0.70, 0.70))), 0.018);
  return min(a, b);
}
fn figureLower(p: vec3f) -> f32 {
  let q = vec3f(abs(p.x), p.yz);
  var d = fgEll(p - vec3f(0.0, 1.110, -0.002), vec3f(0.112, 0.160, 0.084));                          // waist
  d = fgSmin(d, fgEll(p - vec3f(0.006, 0.945, -0.008), vec3f(0.166, 0.120, 0.108)), 0.07);           // pelvis
  d = fgSmin(d, fgEll(q - vec3f(0.075, 0.905, -0.066), vec3f(0.078, 0.082, 0.066)), 0.04);
  let hA = vec3f(0.090, 0.900, 0.0); let kA = vec3f(0.080, 0.490, 0.010); let aA = vec3f(0.066, 0.085, -0.045);     // standing leg
  let hB = vec3f(-0.090, 0.900, 0.010); let kB = vec3f(-0.125, 0.520, 0.170); let aB = vec3f(-0.120, 0.110, 0.060);  // relaxed leg, knee forward
  d = fgSmin(d, fgLimb(p, hA, kA, 0.086, 0.052), 0.05); d = fgSmin(d, fgLimb(p, kA, aA, 0.050, 0.032), 0.03); d = fgSmin(d, fgEll(p - vec3f(0.074, 0.345, -0.030), vec3f(0.050, 0.120, 0.052)), 0.03);
  d = fgSmin(d, fgLimb(p, hB, kB, 0.086, 0.052), 0.05); d = fgSmin(d, fgLimb(p, kB, aB, 0.050, 0.032), 0.03); d = fgSmin(d, fgEll(p - vec3f(-0.122, 0.360, 0.108), vec3f(0.050, 0.120, 0.052)), 0.03);
  d = fgSmin(d, fgLimb(p, vec3f(0.066, 0.045, -0.050), vec3f(0.085, 0.022, 0.130), 0.036, 0.022), 0.03);
  return fgSmin(d, fgLimb(p, vec3f(-0.120, 0.060, 0.050), vec3f(-0.150, 0.022, 0.215), 0.034, 0.022), 0.03);
}
fn figureSDF(p: vec3f) -> f32 {
  let far = max(length(max(abs(p - vec3f(0.0, 0.90, -0.03)) - vec3f(0.84, 0.92, 0.32), vec3f(0.0))), 0.0); if (far > 0.12) { return far; } // cheap bound
  return fgSmin(fgSmin(figureTorso(p, figureHeadPlain(figureHeadSpace(p))), figureLower(p), 0.06), figureArms(p), 0.035);
}
`;

/** Triangle mesh of the figure (or of a box of it), `shrink` metres inside the collider surface. Returns { positions, normals, indices } on the CPU. */
export async function figureMesh(gpu, { min = [-0.86, -0.02, -0.38], max = [0.86, 1.86, 0.30], cell = 0.006, field = 'figureSDF(p)', shrink = 0 } = {}) {
  const dims = min.map((a, i) => Math.ceil((max[i] - a) / cell)), hi = min.map((a, i) => a + dims[i] * cell);
  const iso = new Isosurface(gpu, { dims, min, max: hi, lipschitz: 1.6, field: `${figureWGSL}\nfn isoField(p: vec3f) -> f32 { return ${field} + ${shrink.toFixed(5)}; }` });
  iso.run({}); gpu.flush(); await gpu.sync(); const m = await iso.readback(); iso.destroy(); return m;
}

