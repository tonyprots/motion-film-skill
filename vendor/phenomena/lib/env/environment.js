/** lib/env/environment.js — one-call environments: preset name or description in, EnvMap (prefiltered, SH, CDF) out. */
import { Atmosphere, ATMOSPHERE_DEFAULTS } from './atmosphere.js';
import { CloudLayer, CLOUD_DEFAULTS } from './clouds.js';
import { EnvMap, bakeEquirect } from './envmap.js';
import { bakeStudio, lightAtOrigin } from './studio.js';
import { PRESETS } from './presets.js';

/**
 * Bake an Atmosphere (and optional CloudLayer) to an equirect Tex. The sun disk is widened to at least `sunAngle` degrees (energy preserved),
 * and to at least one texel with a soft edge, so it keeps its energy at any map size and does not flicker while the sun moves. `sun: false` leaves it out: use that when you trace the sun as a separate light.
 */
export function bakeSky(gpu, atmosphere, clouds, { size = [2048, 1024], sun = true, sunAngle = 0.6, eye = [0, 2, 0], gain = 1, samples = 2, tex } = {}) {
  const texel = 2 * Math.PI / (tex ? tex.width : size[0]), a = Math.max(Math.max(sunAngle, atmosphere.params.sunAngle) * Math.PI / 180, texel), edge = Math.min(a, Math.max(texel, a * 0.1));
  const code = /* wgsl */`
    #include <${clouds ? 'clouds' : 'sky'}>
    #include <noise>
    struct SkyBakeU { eye: vec3f, gain: f32, sunA: f32, sun: f32, edge: f32, pad: f32 }
    @group(0) @binding(1) var<uniform> skyBake: SkyBakeU;
    fn radiance(d: vec3f) -> vec3f { var c = skyRadiance(d); if (d.y < 0.0) { let q = d.xz / max(-d.y, 0.004) * 1.6; let k = 1.0 / (1.0 + length(q) * 0.02); c *= max(1.0 + (0.9 * fbm(vec3f(q * 0.45, 1.0), 6) + 0.35 * fbm(vec3f(q * 0.05, 5.0), 4)) * mix(0.35, 1.0, k), 0.2); } let s = length(cross(d, skySunDir())); if (skyBake.sun > 0.0 && dot(d, skySunDir()) > 0.0) { let w = skyBake.sunA; c += skySunLight(skyBake.eye) * smoothstep(w + skyBake.edge, w - skyBake.edge, s) / (3.14159 * (w * w + 0.2 * skyBake.edge * skyBake.edge)) * skyBake.sun; }
      ${clouds ? 'let ci = cloudCirrus(skyBake.eye, d); c = c * ci.transmittance + ci.radiance; let cl = cloudMarch(skyBake.eye, d, 1e9, fract(52.98 * fract(dot(d.xz, vec2f(67.11, 583.7))))); c = c * cl.transmittance + cl.radiance;' : ''} return c * skyBake.gain; }`;
  const u = (gpu._skyBakeU ||= gpu.uniforms('SkyBakeU', { eye: 'vec3f', gain: 'f32', sunA: 'f32', sun: 'f32', edge: 'f32', pad: 'f32' })); u.set({ eye, gain, edge, sunA: a, sun: sun ? 1 : 0 });
  return bakeEquirect(gpu, { code, binds: { skyBake: u, ...atmosphere.binds, ...(clouds?.binds || {}) }, size, samples, tex, label: 'sky-bake' });
}

const lookup = (p) => { const d = typeof p === 'string' ? PRESETS[p] : p; if (!d) throw new Error(`Unknown environment preset "${p}" (have ${Object.keys(PRESETS).join(', ')})`); return d; };

/**
 * const env = createEnvironment(gpu, 'goldenHour', { rotation: 30 });  // then: { ...env.binds } + #include <env>
 * preset: a PRESETS key, a studio rig, or { kind:'sky', sky:{...Atmosphere params}, clouds:{...CloudLayer params}|undefined, gain }.
 * options: { size:[w,h] of the bake, exposure (stops), ...EnvMap options }. Pass `atmosphere`/`clouds` to reuse existing instances.
 */
export function createEnvironment(gpu, preset, { size = [2048, 1024], exposure = 0, atmosphere, clouds, sun = true, ...opts } = {}) {
  const p = lookup(preset), gain = (p.gain ?? 1) * 2 ** exposure; let raw, own;
  if (p.kind === 'sky') { const atm = atmosphere || (own = new Atmosphere(gpu)); atm.update({ ...ATMOSPHERE_DEFAULTS, ...p.sky }); const cl = p.clouds ? (clouds || (gpu._envClouds ||= new CloudLayer(gpu))).set({ ...CLOUD_DEFAULTS, ...p.clouds }) : null; raw = bakeSky(gpu, atm, cl, { size, gain, sun }); }
  else raw = bakeStudio(gpu, { ...p, gain }, { size });
  const env = new EnvMap(gpu, raw, { width: size[0], ...opts }); env.preset = p; gpu.flush(); gpu.device.queue.onSubmittedWorkDone().then(() => { raw.destroy(); own?.destroy(); }); return env;
}

/** The dominant light of a preset as { dir, irradiance:[r,g,b], angle }, in the units of createEnvironment (rotation in degrees and exposure must match). */
export function keyLight(preset, { rotation = 0, exposure = 0 } = {}) {
  const p = lookup(preset), g = (p.gain ?? 1) * 2 ** exposure; let best;
  if (p.kind === 'sky') { best = Atmosphere.sunLightOf(p.sky); best.irradiance = best.irradiance.map((c) => c * (p.keyScale ?? 1)); best.angle = (p.sky?.sunAngle ?? 0.268) * Math.PI / 180; } else { for (const l of p.lights) { const k = lightAtOrigin(l), y = k.irradiance[0] * 0.2126 + k.irradiance[1] * 0.7152 + k.irradiance[2] * 0.0722; if (!best || y > best.y) best = { ...k, y }; } }
  const r = rotation * Math.PI / 180, [x, y, z] = best.dir; return { dir: [x * Math.cos(r) + z * Math.sin(r), y, z * Math.cos(r) - x * Math.sin(r)], irradiance: best.irradiance.map((c) => c * g), angle: best.angle };
}
