/** lib/pathtrace/materials.js — material definitions, measured-metal presets and GPU packing. Colours are linear RGB. */
/** Complex index of refraction at roughly 630 / 532 / 465 nm: [n rgb, k rgb]. */
export const METALS = {
  gold: [[0.143, 0.375, 1.442], [3.983, 2.386, 1.603]], silver: [[0.155, 0.117, 0.138], [4.828, 3.123, 2.147]], copper: [[0.200, 0.924, 1.102], [3.913, 2.453, 2.142]],
  aluminium: [[1.657, 0.880, 0.521], [9.224, 6.270, 4.837]], brass: [[0.444, 0.527, 1.094], [3.695, 2.765, 1.829]], iron: [[2.911, 2.950, 2.585], [3.089, 2.932, 2.767]],
  steel: [[2.757, 2.512, 2.231], [3.867, 3.396, 3.009]], titanium: [[2.741, 2.542, 2.267], [3.814, 3.435, 3.039]], chromium: [[3.107, 3.181, 2.323], [3.331, 3.329, 3.135]], platinum: [[2.376, 2.085, 1.845], [4.266, 3.715, 3.137]], mercury: [[2.0733, 1.5523, 1.0606], [5.3383, 4.6510, 3.8628]],
};
METALS.aluminum = METALS.aluminium;
/** Refractive index and Abbe number of common dielectrics. Lower Abbe = stronger dispersion. */
export const GLASSES = { glass: [1.5168, 64], crown: [1.5168, 64], flint: [1.62, 36], denseFlint: [1.785, 25.7], crystal: [1.6, 32], diamond: [2.417, 55], sapphire: [1.77, 72], ruby: [1.77, 72], zircon: [1.95, 39], quartz: [1.458, 68], water: [1.333, 55], ice: [1.31, 60], acrylic: [1.49, 57], moissanite: [2.65, 22], amber: [1.54, 45] };
/** Transmittance `color` reached after `distance` metres -> absorption coefficient. */
export const absorption = (color, distance) => color.map((c) => -Math.log(Math.min(0.9999, Math.max(1e-4, c))) / distance);

const DEF = {
  type: 'plastic', albedo: [0.8, 0.8, 0.8], roughness: 0.3, emission: [0, 0, 0], metal: 0, eta: [0, 0, 0], k: [0, 0, 0], anisotropy: 0, coat: 0, coatRoughness: 0.05, coatIor: 1.5, film: 0, filmIor: 1.33,
  ior: 1.5, cauchy: 0, thin: false, sigmaA: [0, 0, 0], sigmaS: [0, 0, 0], g: 0, priority: 0, subsurface: 0, radius: [0.01, 0.005, 0.003], translucency: 0, transparentShadow: false, hook: true,
};
const v3 = (x) => (typeof x === 'number' ? [x, x, x] : x);
export class Material {
  constructor(scene, id, def) { this.scene = scene; this.id = id; this.def = {}; this.set(def); }
  /** Change any property; takes effect at the next render. */
  set(d) {
    const u = (this.def = { ...this.def, ...d }), t = u.type || 'plastic', m = { ...DEF, ...u, type: t };
    if (t === 'conductor') { m.metal = u.metalness ?? 1; m.albedo = v3(u.albedo ?? u.tint ?? 1); const p = METALS[u.metal || (u.albedo && !u.eta ? '' : 'steel')]; if (u.eta) { m.eta = v3(u.eta); m.k = v3(u.k ?? 0); } else if (p) [m.eta, m.k] = p; else m.eta = [0, 0, 0]; }
    else if (t === 'plastic') { m.metal = 0; m.coat = u.coat ?? 1; m.coatRoughness = u.coatRoughness ?? m.roughness; m.coatIor = u.coatIor ?? u.ior ?? 1.5; }
    else if (t === 'diffuse') { m.metal = 0; m.coat = u.coat ?? 0; }
    else if (t === 'subsurface') { m.metal = 0; m.subsurface = u.subsurface ?? 1; m.coat = u.coat ?? 1; m.coatRoughness = u.coatRoughness ?? m.roughness; m.coatIor = u.coatIor ?? u.ior ?? 1.45; }
    else if (t === 'emissive') { m.metal = 0; m.coat = 0; m.albedo = v3(u.albedo ?? 0); }
    else if (t === 'glass') { m.albedo = v3(u.albedo ?? 1); m.roughness = u.roughness ?? 0; const p = typeof u.preset === 'string' ? GLASSES[u.preset] : null; m.ior = u.ior ?? p?.[0] ?? 1.5; const abbe = u.abbe ?? p?.[1] ?? 0; m.cauchy = abbe && !m.thin ? (m.ior - 1) / (abbe * 1.9103) : 0; if (u.attenuationColor) m.sigmaA = absorption(v3(u.attenuationColor), u.attenuationDistance ?? 1); }
    else throw new Error(`pathtrace: unknown material type "${t}" (plastic, diffuse, conductor, glass, subsurface, emissive)`);
    m.filmMax = u.filmMax ?? Math.max(1, m.film * 2);
    if (typeof m.metal !== 'number') m.metal = 0;
    m.emission = v3(m.emission).map((x) => x * (u.emissionStrength ?? 1)); m.albedo = v3(m.albedo); m.radius = v3(m.radius).map((r) => r * (u.radiusScale ?? 1)); m.sigmaA = v3(m.sigmaA); m.sigmaS = v3(m.sigmaS); this.m = m; this.scene.matDirty = true; return this;
  }
  pack(F, U, o) {
    const m = this.m, glass = m.type === 'glass'; F.set(m.albedo, o); U[o + 3] = glass ? 1 : 0; F.set(m.emission, o + 4); U[o + 7] = (m.thin ? 1 : 0) | (m.transparentShadow ? 2 : 0) | (m.hook ? 4 : 0);
    F.set(m.eta, o + 8); F[o + 11] = m.roughness; F.set(m.k, o + 12); F[o + 15] = m.anisotropy; F.set([m.coat, m.coatRoughness, m.coatIor, m.film, m.ior, m.cauchy, m.filmIor, m.metal], o + 16);
    F.set(m.sigmaA, o + 24); F[o + 27] = m.g; F.set(m.sigmaS, o + 28); F[o + 31] = m.priority; F.set(m.radius, o + 32); F[o + 35] = m.subsurface; F.set([m.translucency, 0, this.filmLayer || 0, m.filmMax], o + 36);
  }
  get features() { const m = this.m, media = m.type === 'glass' && Math.max(...m.sigmaS) > 0; return { sss: m.subsurface > 0, film: m.film > 0, media, disperse: m.type === 'glass' && m.cauchy !== 0, tshadow: m.transparentShadow }; }
}
