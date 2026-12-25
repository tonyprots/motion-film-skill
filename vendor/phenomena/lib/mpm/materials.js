/**
 * lib/mpm/materials.js — constitutive models (WGSL) and their JS parameter blocks.
 * Every constructor returns a plain descriptor { model, density, ... } in SI units; pass them in `new MPM(gpu, { materials: { name: descriptor } })`.
 */
import { svdWGSL } from './svd.js';
export const MODEL = { fluid: 0, neoHookean: 1, corotated: 2, snow: 3, sand: 4, viscoplastic: 5 };
export const MAX_MATERIALS = 8;
export const lame = (E, nu) => ({ mu: E / (2 * (1 + nu)), lambda: E * nu / ((1 + nu) * (1 - 2 * nu)) });

export const materials = {
  /** Weakly compressible liquid (Tait equation of state). `soundSpeed` should be ~10x the fastest flow speed. */
  fluid: (o = {}) => ({ model: 'fluid', density: 1000, soundSpeed: 25, gamma: 7, viscosity: 0.01, tension: 0, relax: 10, ...o }),
  /** Hyperelastic solid. model 'neoHookean' (cheap, no SVD) or 'corotated' (fixed corotated, survives inversion). `damping` = Kelvin-Voigt viscosity, Pa s. */
  elastic: (o = {}) => ({ model: 'neoHookean', density: 1000, E: 2e4, nu: 0.4, damping: 0, ...o }),
  /** Stomakhin et al. 2013. */
  snow: (o = {}) => ({ model: 'snow', density: 400, E: 1.4e5, nu: 0.2, thetaC: 0.025, thetaS: 0.0075, hardening: 10, maxHardening: 8, ...o }),
  /** Drucker-Prager (Klar et al. 2016) with volume correction (Tampubolon et al. 2017). Angles in degrees; `cohesion` in Pa; `hardening` = Klar's [h1, h2, h3] in degrees. */
  sand: (o = {}) => ({ model: 'sand', density: 1600, E: 3.5e5, nu: 0.3, friction: 35, cohesion: 0, hardening: null, ...o }),
  /** Elasto-viscoplastic Hencky solid: von Mises yield + Perzyna flow, optional hardening, temperature laws and tearing. All of the following are presets of it. */
  viscoplastic: (o = {}) => ({ model: 'viscoplastic', density: 1500, E: 1e5, nu: 0.35, yield: 1e3, viscosity: 0, hardening: 0, tear: 0, tearRate: 60, Tref: 300, viscosityT: 0, yieldT: 0, viscosityMax: 1e7, ...o }),
  clay: (o = {}) => materials.viscoplastic({ density: 1800, E: 3e5, nu: 0.4, yield: 2.5e3, viscosity: 40, ...o }),
  metal: (o = {}) => materials.viscoplastic({ density: 7800, E: 2e7, nu: 0.33, yield: 2e5, hardening: 4e5, ...o }),
  /** Honey, tar, dough: Maxwell fluid; steady shear stress is exactly 2*viscosity*strain-rate, for any viscosity, without a viscous time-step limit. */
  viscous: (o = {}) => materials.viscoplastic({ density: 1400, E: 6e4, nu: 0.45, yield: 0, viscosity: 60, ...o }),
  /** Stretchy goo that flows slowly and rips once stretched past `tear` (principal stretch). */
  viscoelastic: (o = {}) => materials.viscoplastic({ density: 1100, E: 2.5e4, nu: 0.42, yield: 0, viscosity: 6e3, tear: 1.9, ...o }),
  /** Temperature-dependent Bingham fluid. viscosity(T) = viscosity * exp(-viscosityT (T - Tref)), same law for yield. Kelvin. Use with `heat`. */
  lava: (o = {}) => materials.viscoplastic({ density: 2600, E: 4e5, nu: 0.42, yield: 60, viscosity: 80, Tref: 1420, viscosityT: 0.014, yieldT: 0.012, viscosityMax: 1e6, diffusivity: 1e-5, cooling: 0.08, ...o }),
};

/** Longitudinal wave speed used for the CFL limit. */
export function waveSpeed(m) {
  if (m.model === 'fluid') return m.soundSpeed * 1.35;
  const { mu, lambda } = lame(m.E, m.nu); return Math.sqrt((lambda + 2 * mu) / m.density * (m.model === 'snow' ? Math.sqrt(m.maxHardening) : 1));
}
/** Pack a descriptor into 4 vec4f. */
export function packMaterial(m) {
  const id = MODEL[m.model]; if (id == null) throw new Error(`Unknown MPM model "${m.model}"`); const L = m.E ? lame(m.E, m.nu) : { mu: 0, lambda: 0 }, a = new Float32Array(16);
  if (id === 0) a.set([0, m.density, m.viscosity, m.density * m.soundSpeed ** 2, m.gamma, m.tension, m.relax, 0]);
  else { a.set([id, m.density, L.mu, L.lambda]);
    if (id <= 2) a[4] = m.damping; else if (id === 3) a.set([m.thetaC, m.thetaS, m.hardening, m.maxHardening], 4);
    else if (id === 4) { const h = m.hardening; a.set([m.friction, m.cohesion / (3 * L.lambda + 2 * L.mu), 0, h ? 1 : 0, ...(h || [0, 0, 0]), 0], 4); }
    else a.set([m.yield, m.viscosity > 0 ? m.viscosity : 0, m.hardening, m.tear > 1 ? Math.log(m.tear) : 0, m.Tref, m.viscosityT, m.yieldT, m.viscosityMax], 4); }
  a[12] = m.diffusivity || 0; a[13] = m.cooling || 0; a[14] = m.tearRate || 0; return a;
}

export const constitutiveWGSL = /* wgsl */`
${svdWGSL}
const M_FLUID = 0u; const M_NEOHOOKEAN = 1u; const M_COROTATED = 2u; const M_SNOW = 3u; const M_SAND = 4u; const M_VISCOPLASTIC = 5u;
fn sum3(v: vec3f) -> f32 { return v.x + v.y + v.z; }
fn uDut(U: mat3x3f, d: vec3f) -> mat3x3f { return mat3x3f(U[0] * d.x, U[1] * d.y, U[2] * d.z) * transpose(U); }
fn diag3(a: f32) -> mat3x3f { return mat3x3f(vec3f(a, 0.0, 0.0), vec3f(0.0, a, 0.0), vec3f(0.0, 0.0, a)); }
// F: trial elastic deformation in, projected one out. aux.x = J (fluid) | Jp (snow) | volume correction (sand) | plastic strain (viscoplastic); aux.y = hardening state (sand) | damage. Returns Kirchhoff stress, Pa.
fn constitutive(id: u32, F: ptr<function, mat3x3f>, aux: ptr<function, vec2f>, C: mat3x3f, T: f32, rho: f32, open: f32, dt: f32) -> mat3x3f {
  let m0 = mats.m[id * 4u]; let m1 = mats.m[id * 4u + 1u]; let model = u32(m0.x); let mu = m0.z; let la = m0.w;
  if (model == M_FLUID) {
    var J = (*aux).x * (1.0 + dt * (C[0].x + C[1].y + C[2].z));
    // Volume control: the density measured on the grid feeds back as a target divergence, which removes the drift of the integrated J
    J *= 1.0 + dt * m1.z * open * clamp(1.0 - rho, -0.3, 0.3); J = clamp(J, 0.5, 1.0 + m1.y); (*aux).x = J;
    let p = la / m1.x * (pow(J, -m1.x) - 1.0); return diag3(-J * p) + (C + transpose(C)) * (mu * J);
  }
  if (model == M_NEOHOOKEAN) {
    let J = max(determinant(*F), 0.02); let b = (*F) * transpose(*F);
    return b * mu + diag3(-mu + la * log(J)) + (C + transpose(C)) * m1.x;
  }
  let S = svd3(*F); var s = S.s;
  if (model == M_COROTATED) { let J = s.x * s.y * s.z; return uDut(S.U, 2.0 * mu * (s - 1.0) * s + la * (J - 1.0) * J) + (C + transpose(C)) * m1.x; }
  if (model == M_SNOW) {
    let q = clamp(s, vec3f(1.0 - m1.x), vec3f(1.0 + m1.y)); s = max(s, vec3f(0.05)); let Jp = clamp((*aux).x * (s.x * s.y * s.z) / (q.x * q.y * q.z), 0.4, 4.0); (*aux).x = Jp;
    *F = udvt(S.U, q, S.V); let h = clamp(exp(m1.z * (1.0 - Jp)), 0.0, m1.w); let J = q.x * q.y * q.z;
    return uDut(S.U, h * (2.0 * mu * (q - 1.0) * q + la * (J - 1.0) * J));
  }
  var e = log(max(s, vec3f(0.05)));
  if (model == M_SAND) {
    let m2 = mats.m[id * 4u + 2u]; let vc = min((*aux).x, max(-log(max(rho, 0.02)), 0.0));
    e += vc / 3.0 - m1.y; var tr = sum3(e); let q = (*aux).y; // m1.y shifts the cone apex: cohesion
    if (tr >= 0.0) { (*aux).x = tr; (*aux).y = q + length(e); e = vec3f(m1.y); }
    else { (*aux).x = 0.0; var phi = m1.x; if (m1.w > 0.5) { phi += (m2.x * q - m2.z) * exp(-m2.y * q); }
      let sp = sin(radians(phi)); let alpha = 0.81649658 * 2.0 * sp / (3.0 - sp); let dev = e - tr / 3.0; let len = max(length(dev), 1e-12);
      let dg = len + (3.0 * la + 2.0 * mu) / (2.0 * mu) * tr * alpha; if (dg > 0.0) { let k = min(dg / len, 1.0); e -= dev * k; (*aux).y = q + min(dg, len); } e += m1.y; }
    *F = udvt(S.U, exp(e), S.V); return uDut(S.U, 2.0 * mu * e + la * sum3(e));
  }
  // viscoplastic
  let m2 = mats.m[id * 4u + 2u]; let m3 = mats.m[id * 4u + 3u]; var tr = sum3(e); var dev = e - tr / 3.0; let dl = length(dev); let D = (*aux).y; let dT = T - m2.x;
  let sy = 0.81649658 * (m1.x * exp(clamp(-m2.z * dT, -20.0, 12.0)) + m1.z * (*aux).x) * (1.0 - D); let st = 2.0 * mu * dl;
  if (st > sy) { var sn = sy; if (m1.y > 0.0) { let eta = min(m1.y * exp(clamp(-m2.y * dT, -20.0, 16.0)), m2.w) * (1.0 - 0.98 * D); sn = sy + (st - sy) / (1.0 + mu * dt / eta); }
    let k = sn / st; if (m1.w <= 0.0) { (*aux).x += 0.81649658 * dl * (1.0 - k); } dev *= k; }
  if (m1.w > 0.0) { let emax = max(e.x, max(e.y, e.z)); if (emax > m1.w) { (*aux).y = min(D + m3.z * dt * (emax / m1.w), 1.0); } if (D >= 1.0) { tr = min(tr, 0.0); } }
  tr = clamp(tr, -1.5, 0.7); e = dev + tr / 3.0; *F = udvt(S.U, exp(e), S.V);
  return uDut(S.U, 2.0 * mu * (1.0 - D) * dev + (la + 2.0 / 3.0 * mu) * select(tr, tr * (1.0 - D), tr > 0.0));
}
`;
