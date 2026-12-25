import { ease, lerp } from '../../core/math.js';
import { Liquid, LiquidSurface } from '../../lib/liquid/index.js';
import { hallSolid, hallWGSL } from './hall.js';
import { Spray } from './spray.js';
import { Floater, CHAIR } from './floater.js';
import { FloodRenderer } from './flood-renderer.js';

const SCENE = /* wgsl */`
fn hallWet(p: vec3f, n: vec3f) -> f32 { return wetness(p, n); }
fn hallWater(p: vec3f, n: vec3f) -> vec3f { return waterTrans(lightAt(p + n * rn.lvox * 0.7)) * select(0.0, 1.0, floaterHit(p + n * 0.002, rn.sunDir, lagS()).x < 0.0); }
fn hallWaterAmb(p: vec3f) -> f32 { return exp(-lightAt(p).w); }
fn lagS() -> f32 { return L.dt * (1.0 - rn.lead); }
${hallWGSL}
fn hl() -> HallLight { return HallLight(rn.sunDir, rn.sunColor, rn.sky); }
fn floodSky(d: vec3f) -> vec3f { return hallSky(d, hl()); }
fn floodSun(p: vec3f) -> f32 { return hallSun(p, rn.sunDir); }
fn floodAmbient(p: vec3f) -> vec3f { return hallAmbient(p, vec3f(0.0), hl()) * vec3f(1.45, 1.55, 1.65); }
fn redWood(p: vec3f, n: vec3f, v: vec3f) -> vec3f { let g = fbm(p * vec3f(9.0, 30.0, 9.0), 3); let a = vec3f(0.46, 0.030, 0.018) * (0.75 + 0.5 * g); let s = floodSun(p) * waterTrans(lightAt(p + n * 0.05)) * rn.sunColor; let nl = max(dot(n, rn.sunDir), 0.0); let h = normalize(v + rn.sunDir); let sp = 0.04 * dGGX(max(dot(n, h), 0.0), 0.09) * vSmith(max(dot(n, v), 0.05), max(nl, 0.02), 0.09); return s * nl * (a / PI + sp) + (a + 0.05 * pow(1.0 - max(dot(n, v), 0.0), 4.0)) * hallAmbient(p, n, hl()) * exp(-lightAt(p).w); }
fn floodScene(o: vec3f, d: vec3f, tmax: f32, lod: i32) -> FloodHit { let h = hallHit(o, d); let c = floaterHit(o, d, lagS()); if (c.x > 0.0 && c.x < tmax && (h.t < 0.0 || c.x < h.t)) { return FloodHit(c.x, redWood(o + d * c.x, c.yzw, -d)); } if (h.t < 0.0 || h.t > 1e8) { return FloodHit(-1.0, vec3f(0.0)); } if (h.t > tmax) { return FloodHit(-1.0, vec3f(0.0)); } let p = o + d * h.t; return FloodHit(h.t, hallShade(p, h, hallMaterial(p, h, lod), -d, hl(), lod)); }
// Mirror normal and weight of polished or wet stone.
fn floodGloss(o: vec3f, d: vec3f, t: f32) -> vec4f { let h = hallHit(o, d); if (h.t < 0.0 || t < h.t - 0.001) { return vec4f(0.0); } let p = o + d * h.t; let m = hallMaterial(p, h, 0); let g = pow(1.0 - m.rough, 3.0) * 1.25; let c = max(dot(m.n, -d), 0.0); return vec4f(normalize(mix(h.n, m.n, 0.5)), g * (0.04 + 0.96 * pow(1.0 - c, 5.0)) * m.ao); }
`;
// Divergence-free gusts (sum of rotated ABC flows) that break up the inflow before it reaches the hall.
const INLET = /* wgsl */`fn gust(p: vec3f) -> vec3f { return vec3f(sin(p.z) + cos(p.y), sin(p.x) + cos(p.z), sin(p.y) + cos(p.x)); }
fn liquidForce(p: vec3f, v: vec3f, t: f32) -> vec3f { let w = smoothstep(1.0, -0.6, p.x); if (w <= 0.0) { return vec3f(0.0); } let q = p - vec3f(9.0, 0.0, 0.0) * t; return w * (3.0 * gust(q * 2.3 + 1.7) + 6.0 * gust(q.zxy * 4.9 + 0.4) + 14.0 * gust(q.yzx * 11.0 + 2.1)); }`;
const SOLID = { wgsl: `${hallSolid}\nfn solidSDF(p: vec3f, t: f32) -> f32 { return hallSolid(p); }` };
// Cell size at which the spray rates below were tuned; other resolutions rescale them so the amount of white water stays the same.
const REF = { hero: 0.07, impact: 0.034 };
const SHOTS = {
  hero: (q) => ({
    liquid: { min: [-2.3, 0, -4.4], max: [13.2, 4.6, 4.4], cell: q.cell, capacity: q.cap, dt: 1 / 150, maxSpeed: 24, open: { yMax: true, xMax: true }, solid: SOLID, params: { flip: 0.5, friction: 0.01 }, force: INLET },
    // The first surge: an upright, ragged wall whose top runs slightly ahead.
    fill: { wgsl: `fn fillSDF(p: vec3f) -> f32 { let r = 0.30 * sin(p.z * 2.1 + 0.6) + 0.22 * sin(p.y * 3.3 + p.z * 1.7) + 0.16 * sin(p.z * 6.1 - p.y * 4.0) + 0.1 * sin(p.y * 9.0 + p.z * 11.0); return max(max(p.x + 1.05 - 0.1 * p.y + r * 0.45, abs(p.z) - 1.9), p.y - 2.95 - 0.25 * sin(p.z * 2.7)); }`, velocity: [10, 0, 0] },
    emit: { shape: 'rect', position: [-2.24, 1.5, 0], radius: 1.5, height: 1.9 },
    // One great surge that settles into a steady torrent.
    surge: (e, t, k) => { const s = Math.exp(-Math.max(t - 0.35, 0) / 0.35); e.velocity = [k * lerp(5.5, 10, s), 0, 0]; e.height = lerp(1.0, 1.9, s); e.position = [-2.24, e.height * 0.8, 0]; },
    chair: { position: [5.2, 0.43, 0.25], yaw: 2.7 },
    spray: { rateTrapped: 590, rateCrest: 420, life: [0.5, 2.5] },
    look: { sunDir: [-0.24, 0.33, -0.91], sunColor: [37, 31, 24], sky: [1.6, 1.7, 1.9], cloud: 0.02, occlusion: 0.11, foamArea: 1.0e-4, hazeScale: 0.6 },
  }),
  impact: (q) => ({
    liquid: { min: [3.3, 0, -4.4], max: [8.9, 3.9, 0.4], cell: q.cell * 0.53, capacity: q.cap, dt: 1 / 500, maxSpeed: 22, open: { yMax: true, xMin: true, xMax: true, zMax: true }, solid: SOLID, params: { flip: 0.6, friction: 0.004, surfaceTension: 0.072 }, force: `fn liquidForce(p: vec3f, v: vec3f, t: f32) -> vec3f { return vec3f(0.0); }` },
    fill: { wgsl: `fn fillSDF(p: vec3f) -> f32 { let r = 0.10 * sin(p.z * 4.1 + 0.6) + 0.07 * sin(p.y * 6.3 + p.z * 3.7) + 0.05 * sin(p.z * 12.1 - p.y * 8.0); return max(max(p.x - 5.35 + 0.16 * p.y + r, p.z - 0.1 + 0.15 * sin(p.y * 5.0 + p.x * 4.0)), p.y - 1.2 - 0.12 * sin(p.z * 5.0 + 1.0) - 0.08 * sin(p.x * 6.0)); }`, velocity: [10, 0, 0] },
    emit: { shape: 'rect', position: [3.36, 0.6, -2.2], velocity: [10, 0, 0], radius: 2.15, height: 0.6 },
    chair: { position: [2, -40, 0] },
    spray: { rateTrapped: 500, rateCrest: 300, life: [0.6, 3], energy: [2, 20] }, look: { pointSize: 3, detailScale: 2, detail: 0.1, mist: 0.4, cloud: 0.02, foamArea: 7.8e-5, forward: 0.5, hazeScale: 0.4, sunDir: [-0.57, 0.46, -0.57], sky: [1.8, 1.9, 2.1] },
  }),
};
export default {
  id: '53-flood', number: 53, title: 'Flood', category: 'Fluids', summary: 'A wall of water bursts through the portal of a sunlit stone hall and breaks around its columns.',
  techniques: ['APIC/FLIP liquid', 'Whitewater', 'Drifting mist', 'Level-set refraction', 'Sun shafts'], seed: 53,
  params: {
    foam: { label: 'Aeration', value: 1, min: 0, max: 3 }, mist: { label: 'Mist', value: 1, min: 0, max: 3 }, haze: { label: 'Dust haze', value: 0.011, min: 0, max: 0.06 }, points: { label: 'Spray opacity', value: 0.5, min: 0, max: 1 }, size: { label: 'Drop size', value: 1, min: 0.4, max: 2.5 },
    speed: { label: 'Inflow speed (x)', value: 1, min: 0.5, max: 1.4, restart: true }, turbidity: { label: 'Turbidity', value: 1, min: 0.2, max: 4 },
  },
  quality: { preview: { cell: 0.11, cap: 9e5, surf: 1.5, spray: 4e5, subframes: 1 }, high: { cell: 0.075, cap: 3e6, surf: 2, spray: 1.5e6, subframes: 2 }, cinematic: { cell: 0.06, cap: 5e6, surf: 2, spray: 3e6, subframes: 16 } },
  post: { exposure: -0.25, bloom: 0.05, vignette: 0.3, contrast: 1.6, saturation: 1.1, grain: 0.01, ca: 0.0007 },
  film: ['hero', 'impact'],
  shots: {
    hero: { duration: 4.5, start: 0.09, prerollDt: 1 / 100, timeScale: (t) => lerp(0.31, 0.10, ease.inOut(Math.min(1, t / 4))), camera: (t, { u }) => { const e = ease.inOut(Math.min(1, u * 1.2)); return { eye: [lerp(8.9, 12.6, e), lerp(0.55, 1.05, e), lerp(-0.75, -0.3, e)], target: [0, lerp(2.3, 2.0, e), 0.15], fov: 50, near: 0.05, far: 80 }; } },
    impact: { duration: 4.6, start: 0.08, prerollDt: 1 / 100, timeScale: (t) => lerp(0.09, 0.027, ease.inOut(Math.min(1, t / 0.9))), camera: (t, { u }) => { const e = ease.inOut(u); return { eye: [lerp(8.62, 8.3, e), lerp(0.8, 1.0, e), lerp(-1.55, -1.2, e)], target: [6.0, lerp(1.55, 1.8, e), lerp(-2.4, -2.35, e)], fov: 47, near: 0.05, far: 80 }; } },
  },
  async create({ gpu, params, q, shotName }) {
    const S = SHOTS[shotName](q), liquid = new Liquid(gpu, S.liquid); if (S.fill) liquid.fill(S.fill); const jet = S.emit && liquid.addEmitter({ ...S.emit }); if (S.surge) S.surge(jet, 0, params.speed);
    const chair = new Floater(gpu, liquid, { boxes: CHAIR, ...S.chair });
    const surface = new LiquidSurface(gpu, liquid, { scale: q.surf, params: { isolate: [0.15, 0.4], calm: 0.35, detail: 0.3 } }), spray = new Spray(gpu, liquid, { capacity: q.spray, params: { ...S.spray, radius: REF[shotName] * 0.024, rateTrapped: S.spray.rateTrapped * (liquid.h / REF[shotName]) ** 3, rateCrest: S.spray.rateCrest * (liquid.h / REF[shotName]) ** 3 } }), rend = new FloodRenderer(gpu, { liquid, surface, spray, scene: chair.wgsl + SCENE, bindings: chair.bindings, ...S.render }); rend.set({ glow: [-1, 2.6, 0], ...S.look }); // the portal
    const base = { ...rend.params };
    return {
      lens: 'global',
      async update({ dt }) { liquid.advance(dt, () => { spray.step(); chair.step(); if (S.surge) S.surge(jet, liquid.time, params.speed); }); },
      async render({ target, view, sub }) {
        const p = params, T = []; const lap = async () => { if (q.log) { await gpu.sync(); T.push(performance.now()); } };
        rend.set({ foam: base.foam * p.foam, mist: base.mist * p.mist, haze: p.haze * (base.hazeScale ?? 1), pointAlpha: p.points, pointSize: base.pointSize * p.size, scattering: base.scattering.map((x) => x * p.turbidity) });
        await lap(); surface.build(); await lap(); rend.prepare({ sub }); await lap(); rend.render({ target, view }); await lap();
        if (q.log && sub === 0) console.log('[phx] surface, prepare, render ms: ' + T.slice(1).map((t, i) => (t - T[i]).toFixed(1)).join(' ') + ' ' + JSON.stringify({ ...(await liquid.stats()), ...(await spray.stats()) }));
      },
      dispose() { rend.destroy(); chair.destroy(); surface.destroy(); spray.destroy(); liquid.destroy(); },
    };
  },
};
