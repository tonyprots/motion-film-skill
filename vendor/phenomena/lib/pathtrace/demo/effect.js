/** Product still life proving lib/pathtrace: dispersive brilliant-cut gems, brushed and polished metal, a carved wax ammonite, on a dark lacquered sweep. */
import { ease, drift, Q } from '../../../core/math.js';
import { PathTracer, Scene, Environment, geometry as G } from '../index.js';

// Dim studio: near-black room, a long cool strip high behind, a faint warm wall. The keys are real area lights.
const STUDIO = /* wgsl */`
#include <studio>
fn env(d: vec3f) -> vec3f { var c = mix(vec3f(0.006, 0.006, 0.007), vec3f(0.022, 0.024, 0.03), smoothstep(-0.2, 1.0, d.y));
  c += vec3f(1.0, 0.97, 0.92) * 3.2 * softbox(d, normalize(vec3f(0.35, 0.3, 1.0)), vec3f(0.0, 1.0, 0.0), vec2f(0.1, 0.34), 0.03); // white cards behind the camera: what the facets mirror
  c += vec3f(0.8, 0.9, 1.0) * 2.4 * softbox(d, normalize(vec3f(-0.55, 0.5, 0.9)), vec3f(0.0, 1.0, 0.0), vec2f(0.22, 0.12), 0.03);
  c += vec3f(1.0, 0.72, 0.45) * 0.16 * softbox(d, normalize(vec3f(-0.8, 0.15, 0.6)), vec3f(0.0, 1.0, 0.0), vec2f(0.5, 0.4), 0.35); return c; }`;

// Procedural finish. Material ids are fixed by creation order: 0 sweep, 1 brushed steel, 2 gold, 3 wax.
const HOOK = /* wgsl */`
#include <noise>
fn ptMaterial(s: ptr<function, PtSurface>, h: PtPoint) {
  if (h.mat == 0u) { // lacquer: very slight orange peel, dust-dulled patches
    let n = fbm(h.p * 5.4, 3); let up = smoothstep(0.0, 0.35, h.p.y); (*s).coatRoughness = mix(0.17 + 0.06 * n, 0.6, up); (*s).coat = 1.0 - up; (*s).normal = ptBump((*s).normal, gnoised(h.p * 34.0).xyz, 0.002 * (1.0 - up));
  } else if (h.mat == 1u) { // turned steel: concentric scratches on faces, lathe lines on the wall
    let c = select(h.op.y * 1.0, length(h.op.xz), abs(h.n.y) > 0.7); let fine = gnoise(vec3f(c * 900.0, 0.5, 0.0)); let mid = gnoise(vec3f(c * 210.0, 3.5, atan2(h.op.z, h.op.x) * 0.8)); let wide = gnoise(vec3f(c * 26.0, 8.5, 1.0));
    let radial = select(vec3f(0.0, 1.0, 0.0), normalize(vec3f(h.p.x - h.p.x + h.op.x, 0.0, h.op.z) + 1e-6), abs(h.n.y) > 0.7);
    (*s).normal = normalize((*s).normal + radial * (0.02 * fine + 0.014 * mid)); (*s).roughness = clamp(0.27 + 0.05 * mid + 0.04 * wide, 0.12, 0.6); (*s).tangent = cross(h.n, radial);
  } else if (h.mat == 2u) { let n = fbm(h.op * 7.0, 4); (*s).roughness = 0.13 + 0.05 * n; }
  else if (h.mat == 3u) { // wax: pigment settles in the grooves, bloom on the ribs
    let n = fbm(h.op * 5.0, 4); let f = gnoised(h.op * 46.0); (*s).albedo = clamp((*s).albedo * (1.0 + 0.1 * n), vec3f(0.0), vec3f(0.98)); (*s).coatRoughness = clamp(0.36 + 0.16 * n + 0.05 * f.w, 0.15, 0.8); (*s).normal = ptBump((*s).normal, f.xyz, 0.018);
  }
}`;
const facet = (scene) => scene.mesh(G.brilliant());

export default {
  id: 'pathtrace-demo', title: 'Path-traced still life', category: 'Library', seed: 3,
  summary: 'Dispersive gems, brushed steel, polished gold and subsurface wax, path traced in a compute shader.', techniques: ['Path tracing', 'SAH BVH4', 'Hero wavelength dispersion', 'Random-walk subsurface'],
  params: {
    dispersion: { label: 'Abbe number', value: 17, min: 8, max: 80, help: 'Lower splits colour more. Real diamond is 55.' }, ior: { label: 'Gem IOR', value: 2.1, min: 1.4, max: 2.65 }, key: { label: 'Key light', value: 1, min: 0, max: 3 }, wax: { label: 'Wax depth', value: 1, min: 0.1, max: 4 },
    bounces: { label: 'Bounces', value: 5, min: 1, max: 12, step: 1 }, denoise: { label: 'Denoise', value: true },
  },
  quality: { preview: { subframes: 1, spp: 4 }, high: { subframes: 4, spp: 8 }, cinematic: { subframes: 8, spp: 8 } },
  post: { exposure: 0.45, bloom: 0.03, bloomRadius: 0.5, vignette: 0.3, contrast: 1.16, saturation: 1.12, grain: 0.012, halation: 0.01 },
  film: ['hero', 'gem', 'wax'],
  shots: {
    hero: { duration: 6, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [0.5 - 0.42 * k, 0.36 - 0.05 * k, 1.3 - 0.1 * k], target: [0.015, 0.125, 0.0], fov: 23, aperture: 0.007, focus: 1.2 - 0.1 * k }; } },
    gem: { duration: 5, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [0.42 - 0.2 * k, 0.25 - 0.04 * k, 0.72], target: [0.125, 0.062, 0.19], fov: 19, aperture: 0.004, focus: 0.6 - 0.02 * k }; } },
    wax: { duration: 5, camera: (t, { u }) => ({ eye: [-0.62 + 0.2 * u, 0.24, 0.72], target: [-0.15, 0.16, -0.1], fov: 23, aperture: 0.006, focus: 0.9 }) },
  },
  async create({ gpu, params, q, width, height, shotName }) {
    const scene = new Scene(gpu);
    const lacquer = scene.material({ type: 'plastic', albedo: [0.024, 0.027, 0.034], roughness: 0.2 }), steel = scene.material({ type: 'conductor', metal: 'aluminium', tint: [0.8, 0.81, 0.83], roughness: 0.27, anisotropy: 0.85 }), gold = scene.material({ type: 'conductor', metal: 'gold', roughness: 0.12 }), wax = scene.material({ type: 'subsurface', albedo: [0.9, 0.62, 0.34], radius: [0.0060, 0.0026, 0.0011], roughness: 0.36, ior: 1.44 });
    const gem = scene.material({ type: 'glass', ior: params.ior, abbe: params.dispersion, attenuationColor: [0.97, 0.98, 1.0], attenuationDistance: 0.1 }), ruby = scene.material({ type: 'glass', ior: 1.77, abbe: 40, attenuationColor: [0.75, 0.02, 0.05], attenuationDistance: 0.02 });
    scene.add(scene.mesh(G.sweep({ width: 8, depth: 1.5, front: 3, radius: 0.9, height: 3 })), { material: lacquer });
    const puck = scene.mesh(G.lathe(G.puckProfile(0.19, 0.06, 0.004), 256)), small = scene.mesh(G.lathe(G.puckProfile(0.085, 0.1, 0.003), 256)); scene.add(puck, { material: steel, position: [-0.17, 0, -0.1] }); scene.add(small, { material: steel, position: [0.2, 0, -0.14] });
    const shellGeo = G.ammonite({ nu: 1500, nv: 100 }), rot = Q.mul(Q.axis([0, 1, 0], 0.42), Q.mul(Q.axis([1, 0, 0], -0.1), Q.axis([0, 0, 1], -0.5))); let low = 0; for (let i = 0; i < shellGeo.positions.length; i += 3) low = Math.min(low, Q.rot(rot, shellGeo.positions.subarray(i, i + 3))[1]);
    scene.add(scene.mesh(shellGeo), { material: wax, position: [-0.17, 0.0595 - low * 0.155, -0.1], scale: 0.155, rotation: rot });
    const b = facet(scene), R = 0.072, tilt = 40.75 * Math.PI / 180, s = Math.sin(tilt), c = Math.cos(tilt); // a loose brilliant rests on pavilion and girdle: rotate one pavilion main onto the floor
    const main = scene.add(b, { material: gem }), red = scene.add(b, { material: ruby }), melee = [[-0.02, 0.29, 0.016, 0.7], [0.285, 0.215, 0.013, 2.4], [-0.09, 0.22, 0.01, 4.1]].map((m) => ({ m, i: scene.add(b, { material: gem }) }));
    const rest = (r, x, z, yaw, y0 = 0) => ({ position: [x, y0 + r * (0.995 * s + 0.025 * c), z], scale: r, rotation: Q.mul(Q.axis([0, 1, 0], yaw), Q.axis([0, 0, 1], -tilt)) });
    scene.add(scene.mesh(G.torus(0.046, 0.0042, 320, 48, 1.5)), { material: gold, position: [0.2, 0.1 + 0.0063, -0.14] }); red.set({ position: [0.2, 0.1 + 0.031, -0.14], scale: 0.036, rotation: Q.axis([0.3, 1, 0.1], 0.2) });
    const key = scene.light({ position: [-1.05, 0.85, 0.12], target: [0, 0.08, 0], size: [0.55, 0.4], color: [1, 0.93, 0.84], intensity: 17, feather: 0.25, falloff: 0.6 });
    const rim = scene.light({ position: [0.55, 0.75, -1.05], target: [-0.05, 0.1, 0], size: [0.9, 0.16], color: [0.72, 0.86, 1], intensity: 26, feather: 0.3 }), spark = scene.light({ type: 'sphere', position: [0.65, 0.95, 0.35], radius: 0.05, color: [1, 0.95, 0.88], intensity: 210 }); scene.light({ position: [0.1, 1.5, 0.1], target: [0, 0, 0], up: [0, 0, 1], size: [1.1, 0.7], color: [0.9, 0.95, 1], intensity: 1.6, feather: 0.4 });
    scene.light({ position: [-0.35, 0.5, -0.75], target: [-0.1, 0.75, -1.5], size: [0.9, 0.4], color: [0.62, 0.78, 1], intensity: 6 }); // pool of light on the backdrop, separates the silhouettes
    const pt = new PathTracer(gpu, { scene, width, height, env: new Environment(gpu, { wgsl: STUDIO }), hook: HOOK, specBounces: 20, clamp: 30, blades: 7 });
    return {
      pt, scene, materials: { wax, gem, ruby, steel, lacquer },
      async render(f) {
        const t = f.t, D = f.t; gem.def.abbe === params.dispersion && gem.def.ior === params.ior || gem.set({ abbe: params.dispersion, ior: params.ior }); wax.def.radiusScale === params.wax || wax.set({ radiusScale: params.wax });
        const yaw = shotName === 'gem' ? 0.5 + 0.12 * D : 0.5 + 0.05 * D; main.set(rest(R, 0.12, 0.17, yaw)); for (const { m, i } of melee) i.set(rest(m[2], m[0], m[1], m[3]));
        const a = shotName === 'wax' ? -0.5 + 0.22 * D : 0.06 * D; key.set({ position: [-1.05 + 0.3 * a, 0.85, 0.12 + 0.3 * a], intensity: 17 * params.key }); rim.set({ position: [0.55 - (shotName === 'wax' ? 0.45 * a + 0.25 : 0), 0.75, -1.05] }); spark.set({ position: [0.65 - 0.05 * D, 0.95, 0.35] });
        await pt.render({ ...f, spp: q.spp, bounces: params.bounces, denoise: params.denoise }); if (f.sub === f.subCount - 1) console.log(`[phx] ${pt.stats.samples} spp, last pass ${(1000 * q.spp / pt.stats.ms).toFixed(0)} spp/s`);
      }, dispose() { pt.destroy(); scene.destroy(); },
    };
  },
};
