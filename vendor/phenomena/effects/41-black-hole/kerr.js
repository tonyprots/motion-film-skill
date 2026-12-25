/**
 * Kerr black-hole ray tracing chunk. Geometric units G = c = M = 1; spin axis +y; hole at the origin; horizon at 1 + sqrt(1 - a^2).
 *
 * Photons are integrated as a Hamiltonian system in Cartesian Kerr–Schild coordinates, where nothing is singular at the horizon or the poles:
 *   g^{mn} = eta^{mn} - f l^m l^n,  H = (p.p - 1 - f L^2) / 2,  L = 1 + l.p  (energy at infinity = 1)
 *   dx/ds = p - f L l,   dp/ds = L^2 grad(f) / 2 + f L grad(l.p)
 * A camera ray is the time reverse of the light that arrives, and time reversal flips the spin, hence `-a` in kerrTrace.
 *
 * The host shader supplies
 *   fn kerrMedium(x: vec3f, r: f32, lambda: f32, ds: f32, delay: f32) -> vec4f   emitted radiance (as seen from infinity), optical depth
 *   fn kerrMaxStep(x: vec3f, r: f32) -> f32                                       step limit that resolves the medium; <= 0 means "inside it": |value| is the step
 */
export const kerr = /* wgsl */`
struct KerrRay { color: vec3f, transmittance: f32, dir: vec3f, minR: f32 }
fn kerrRadius(x: vec3f, a: f32) -> f32 { let b = dot(x, x) - a * a; return sqrt(max(0.5 * (b + sqrt(b * b + 4.0 * a * a * x.y * x.y)), 1e-6)); }
struct KerrDeriv { dx: vec3f, dp: vec3f }
fn kerrDeriv(x: vec3f, p: vec3f, a: f32) -> KerrDeriv {
  let a2 = a * a; let b = dot(x, x) - a2; let ay = a2 * x.y * x.y; let root = sqrt(b * b + 4.0 * ay); let r2 = max(0.5 * (b + root), 1e-6); let r = sqrt(r2);
  let gr = (r2 * x + vec3f(0.0, a2 * x.y, 0.0)) / (r * max(root, 1e-6));
  let sg = r2 * r2 + ay; let f = 2.0 * r2 * r / sg;
  let gf = (6.0 * r2 / sg - 8.0 * r2 * r2 * r2 / (sg * sg)) * gr - vec3f(0.0, 4.0 * r2 * r * a2 * x.y / (sg * sg), 0.0);
  let q = 1.0 / (r2 + a2); let W = x.x * p.x + x.z * p.z; let J = x.x * p.z - x.z * p.x;
  let l = vec3f((r * x.x - a * x.z) * q, x.y / r, (r * x.z + a * x.x) * q); let L = 1.0 + dot(l, p);
  let gl = gr * (W * q - 2.0 * r * (r * W + a * J) * q * q - x.y * p.y / r2) + vec3f((r * p.x + a * p.z) * q, p.y / r, (r * p.z - a * p.x) * q);
  return KerrDeriv(p - f * L * l, 0.5 * L * L * gf + f * L * gl);
}
// Null momentum pointing along d at x.
fn kerrMomentum(x: vec3f, d: vec3f, a: f32) -> vec3f {
  let r = kerrRadius(x, a); let f = 2.0 * r * r * r / (r * r * r * r + a * a * x.y * x.y); let q = 1.0 / (r * r + a * a);
  let c = dot(vec3f((r * x.x - a * x.z) * q, x.y / r, (r * x.z + a * x.x) * q), d); let k = 1.0 - f * c * c;
  return d * (f * c + sqrt(max(f * f * c * c + k * (1.0 + f), 0.0))) / k;
}
// Redshift E_observed / E_emitted for gas on a prograde circular orbit; inside the ISCO the orbit is frozen at its ISCO value. lambda = L_axis / E of the photon.
fn kerrOmega(r: f32, a: f32) -> f32 { return 1.0 / (pow(r, 1.5) + a); }
fn kerrShift(r: f32, a: f32, lambda: f32) -> f32 { let s = pow(r, -1.5); return sqrt(max(1.0 - 3.0 / r + 2.0 * a * s, 0.03)) / (1.0 + a * s) / max(1.0 - kerrOmega(r, a) * lambda, 0.05); }

fn kerrTrace(o: vec3f, d: vec3f, spin: f32, jitter: f32, steps: i32, rFar: f32) -> KerrRay {
  let a = -spin; let horizon = 1.0 + sqrt(1.0 - a * a); var x = o; var p = kerrMomentum(o, d, a);
  let lambda = x.x * p.z - x.z * p.x; // conserved; sign already belongs to the arriving photon
  var col = vec3f(0.0); var T = 1.0; var minR = 1e9; var delay = -length(o); var captured = false; var inside = false; var crossings = 0; var r = kerrRadius(x, a);
  for (var i = 0; i < steps; i++) {
    minR = min(minR, r);
    if (r < horizon * 1.01) { captured = true; break; }
    if (r > rFar && dot(x, p) > 0.0) { break; }
    var h = clamp(0.13 * (r - horizon * 0.86), 0.02, 400.0); let m = kerrMaxStep(x, r); let now = m <= 0.0; h = min(h, abs(m));
    if (now && !inside) { h *= jitter; } inside = now;
    let k1 = kerrDeriv(x, p, a); let k2 = kerrDeriv(x + 0.5 * h * k1.dx, p + 0.5 * h * k1.dp, a);
    let k3 = kerrDeriv(x + 0.5 * h * k2.dx, p + 0.5 * h * k2.dp, a); let k4 = kerrDeriv(x + h * k3.dx, p + h * k3.dp, a);
    let side = x.y;
    x += h / 6.0 * (k1.dx + 2.0 * (k2.dx + k3.dx) + k4.dx); p += h / 6.0 * (k1.dp + 2.0 * (k2.dp + k3.dp) + k4.dp);
    r = kerrRadius(x, a); delay += h; if (side * x.y < 0.0) { crossings++; }
    if (now) { let s = kerrMedium(x, r, lambda, h, delay); let t = exp(-s.a);
      // images of order 2 and above are thinner than a pixel and would only alias
      col += T * s.rgb * (1.0 - t) * select(1.0, 0.08, crossings > 2); T *= t; if (T < 0.003) { T = 0.0; break; } }
  }
  if (captured || r < 3.2) { T = 0.0; }
  return KerrRay(col, T, normalize(p), minR);
}
`;
/** Innermost stable circular orbit of a prograde disk (Bardeen, Press & Teukolsky 1972). */
export function isco(a) { const z1 = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a)), z2 = Math.sqrt(3 * a * a + z1 * z1); return 3 + z2 - Math.sqrt((3 - z1) * (3 + z1 + 2 * z2)); }
