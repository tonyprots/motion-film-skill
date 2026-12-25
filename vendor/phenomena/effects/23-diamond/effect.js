import { orbit, ease, lerp, Q, V } from '../../core/math.js';
import { brilliant, gemPose, gemWgsl, GEM_FIELDS } from './brilliant.js';
import { GemCaustics } from './caustics.js';

const LIGHTS = 32, FLOOR = [0, 1.5, 7], WALL = [0, 5, 9], WALL_Z = -9, BEAM = 0.85;
const shader = (gem, U) => /* wgsl */`
#include <view>
#include <hash>
#include <noise>
#include <spectral>
#include <pbr>
#include <studio>
${gem.wgsl}${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> gem: Gem;
@group(0) @binding(2) var<uniform> p: Room;
@group(0) @binding(3) var caustics: texture_2d_array<f32>;
@group(0) @binding(4) var smp: sampler;
${gemWgsl}
fn caustic(layer: i32, q: vec2f, box: vec3f) -> vec3f { let uv = (q - box.xy) / box.z * 0.5 + 0.5; let e = min(uv, 1.0 - uv); let k = smoothstep(0.0, 0.06, min(e.x, e.y)); if (k <= 0.0) { return vec3f(0.0); } return textureSampleLevel(caustics, smp, uv, layer, 0.0).rgb * k; }
// Everything above the floor: a dark room, two soft sources, and the small hard lights that make the fire.
fn sky(o: vec3f, d: vec3f) -> vec3f { var c = soft(o, d);
  for (var i = 0; i < p.count; i++) { let l = p.dirs[i]; let k = dot(d, l.xyz); if (k > l.w) { c += p.cols[i].rgb * smoothstep(l.w, mix(l.w, 1.0, 0.3), k); } }
  return c;
}
fn soft(o: vec3f, d: vec3f) -> vec3f { var c = vec3f(0.0);
  c += p.soft.x * vec3f(1.0, 0.95, 0.88) * softbox(d, normalize(p.softA), vec3f(0.0, 1.0, 0.0), p.sizes.xy, 0.22);
  c += p.soft.y * vec3f(0.72, 0.85, 1.0) * softbox(d, normalize(p.softB), vec3f(0.0, 1.0, 0.0), p.sizes.zw, 0.08);
  if (d.z < -1e-4) { let q = o + d * ((p.wallZ - o.z) / d.z); let g = q.xy - p.pool.xy; c += p.wall * (caustic(1, q.xy, p.wallBox) + p.pool.w * p.poolColor * exp(-dot(g, g) / (p.pool.z * p.pool.z))); }
  return c + p.ambient * (0.3 + 0.7 * max(d.y, 0.0));
}
// Honed slate: diffuse part. detail < 1 for rays that only see it through the stone.
fn slate(q: vec3f, u: vec2f, detail: bool) -> vec3f {
  var a = p.albedo; if (detail) { let n = fbm(q * vec3f(2.1, 1.0, 3.3), 4); let g = gnoise(q * 46.0); let s = gnoise(q * 150.0 + 7.0); a *= 1.0 + 0.5 * n + 0.25 * g + 0.2 * s; }
  let b = onb(p.dirs[0].xyz); let r = diskSample(u) * p.keyAngle; let l = normalize(p.dirs[0].xyz + b[0] * r.x + b[1] * r.y); let h = gemEnter(gemLocal(q), gemLocalDir(l)); let side = q - gem.pos - p.dirs[0].xyz * dot(q - gem.pos, p.dirs[0].xyz); // the key is a tight spot
  let pool = p.keyE * max(p.dirs[0].y, 0.0) * smoothstep(p.spot * 1.03, p.spot * 0.97, length(side)) * select(1.0, 0.0, h.t >= 0.0);
  let c = gem.pos - q; let occ = 1.0 - clamp(c.y / max(dot(c, c), 0.3) * 0.75, 0.0, 0.85);
  return a * (pool + caustic(0, q.xz, p.floorBox) + p.fill * occ * exp(-dot(q.xz, q.xz) * p.fillFall));
}
fn room(o: vec3f, d: vec3f, u: vec2f) -> vec3f {
  if (d.y >= -1e-4) { return sky(o, d); }
  let t = -o.y / d.y; let q = o + d * t; if (q.z < p.wallZ) { return sky(o, d); }
  let F = 0.04 + 0.96 * pow(1.0 + d.y, 5.0); return slate(q, u, false) + F * 0.8 * sky(q, vec3f(d.x, -d.y, d.z));
}
// Small lights in the rough slate, evaluated instead of sampled: no fireflies. The key only reaches the stone.
fn glints(q: vec3f, v: vec3f, rough: f32) -> vec3f { var c = vec3f(0.0); let a = rough * rough; for (var i = 1; i < p.count; i++) { let l = p.dirs[i].xyz; let h = normalize(l + v); c += p.cols[i].rgb * (2.0 * PI * (1.0 - p.dirs[i].w)) * dGGX(h.y, a) * vSmith(max(v.y, 0.001), max(l.y, 0.001), a) * fresnelDielectric(dot(v, h), 1.5) * max(l.y, 0.0); } return c; }
// Exact light tree inside the stone: one interior ray, and at each bounce the share that leaves is looked up in the room.
fn inside(x0: vec3f, v0: vec3f, T0: f32, ior: f32, u: vec2f, bounces: i32, hot: f32) -> vec3f {
  var x = x0; var v = v0; var T = T0; var L = vec3f(0.0);
  for (var j = 0; j < bounces; j++) {
    let g = gemExit(x, v); x += v * g.t; let F = fresnelDielectric(dot(v, g.n), 1.0 / ior); let q = T * (1.0 - F);
    if (q > 0.0015) { L += q * min(room(gemWorld(x), gemWorldDir(refract(v, -g.n, ior)), u), vec3f(hot)); }
    T *= F; if (T < 0.008) { break; } v = reflect(v, g.n); x -= g.n * 1e-5;
  }
  return L;
}
// What the outside of a facet mirrors. The lamps are left out (a flag in front of each, as a stills photographer would do): their glare would hide the inside.
fn sheen(o: vec3f, d: vec3f, u: vec2f) -> vec3f { if (d.y >= -1e-4) { return soft(o, d); } let q = o - d * (o.y / d.y); return slate(q, u, false) + (0.04 + 0.96 * pow(1.0 + d.y, 5.0)) * 0.8 * soft(q, vec3f(d.x, -d.y, d.z)); }
// The stone along one camera ray, for a few stratified wavelengths.
fn stone(o: vec3f, d: vec3f, h: GemHit, u: vec3f, waves: i32, bounces: i32, top: f32) -> vec3f {
  let e = o + d * h.t; let n = gemBevel(e, h); let nw = gemWorldDir(n); let c0 = min(dot(d, n), -1e-3); let dw = gemWorldDir(d); let ew = gemWorld(e);
  var sum = vec3f(0.0); let R0 = fresnelDielectric(c0, 2.417); let rw = reflect(dw, nw); sum += min(sheen(ew, rw, u.xy) * p.skin, vec3f(5.0)) * R0; let hot = select(top, 5.0, dot(n, h.n) < 0.99995); // a bent edge normal scatters: keep rare hits on the lamps from becoming specks
  for (var k = 0; k < waves; k++) { let w = sampleWave(fract(u.z + f32(k) / f32(waves))); let ior = gemIor(w); sum += waveRGB(w) / f32(waves) * inside(e, refract(d, n, 1.0 / ior), 1.0 - fresnelDielectric(c0, ior), ior, u.xy, bounces, hot); }
  return sum;
}
struct Out { @location(0) color: vec4f, @location(1) depth: vec4f }
@fragment fn fs(in: FsIn) -> Out {
  let px = vec2u(in.pos.xy); let r0 = hash33(vec3i(vec2i(px), i32(view.frame))); let r1 = hash33(vec3i(vec2i(px), i32(view.frame) + 7919)); let r2 = hash22(vec2i(px) + i32(view.frame) * 131); var acc = vec3f(0.0); var depth = 1e9;
  // Blur needs samples, sharpness does not: find the circle of confusion first and spend rays where the lens spreads them.
  let mid = (in.uv * 2.0 - 1.0) * vec2f(view.aspect, -1.0) * view.tanHalfFov; let md = normalize(view.fwd + view.right * mid.x + view.up * mid.y); let mh = gemEnter(gemLocal(view.eye), gemLocalDir(md));
  let slab = select(1e9, -view.eye.y / md.y, md.y < -1e-5); let wall = select(1e9, (p.wallZ - view.eye.z) / md.z, md.z < -1e-5);
  let mz = select(min(slab, wall), mh.t, mh.t > 0.0) * dot(md, view.fwd); let coc = view.aperture * abs(1.0 / mz - 1.0 / view.focus) * view.resolution.y / (2.0 * view.tanHalfFov); // radius in pixels
  let soften = smoothstep(1.0, 6.0, coc);
  let N = i32(round(f32(p.spp) * mix(1.0, p.blurRays, select(0.0, soften, mh.t > 0.0)))); let hot = p.clampI * mix(1.0, 0.4, soften);
  for (var s = 0; s < N; s++) {
    let k = f32(i32(view.sub) * N + s) + 0.5; let a = fract(vec4f(r0, r1.x) + k * vec4f(0.8812715, 0.7766393, 0.6844301, 0.6031687)); let b = vec3f(fract(r2 + k * vec2f(0.7548777, 0.5698403)), fract(r1.y + k * 0.5315553)); // R5 for pixel, lens and wavelength, R2 for the slate
    let g = sqrt(-2.0 * log(1.0 - a.x * 0.98)) * 0.42; let uv = (in.pos.xy + g * vec2f(cos(TAU * a.y), sin(TAU * a.y))) / view.resolution;
    let ndc = (uv * 2.0 - 1.0) * vec2f(view.aspect, -1.0) * view.tanHalfFov; let dir = view.fwd + view.right * ndc.x + view.up * ndc.y; let ln = diskSample(a.zw) * view.aperture; let lo = view.right * ln.x + view.up * ln.y;
    let o = view.eye + lo; let d = normalize(dir * view.focus - lo); let lp = gemLocal(o); let ld = gemLocalDir(d); let h = gemEnter(lp, ld); var c = vec3f(0.0); var t = 1e9;
    let tf = select(1e9, -o.y / d.y, d.y < -1e-5);
    if (h.t >= 0.0 && h.t < tf) { c = stone(lp, ld, h, b, p.waves, gem.bounces, hot); t = h.t; }
    else if (tf < 1e8 && (o + d * tf).z > p.wallZ) { t = tf; let q = o + d * tf; let rough = p.rough * (1.0 + 0.25 * fbm(q * 7.0, 3));
      let m = sampleVNDF(vec3f(-d.x, -d.z, -d.y), rough * rough, b.xy); let bump = gnoised(q * 30.0).xyz * p.bump; let nn = normalize(vec3f(m.x + bump.x, m.z, m.y + bump.z)); var rd = reflect(d, nn); rd.y = abs(rd.y);
      let F = fresnelDielectric(dot(d, nn), 1.5) * p.gloss; let rl = gemLocal(q); let rv = gemLocalDir(rd); let rh = gemEnter(rl, rv); var rc: vec3f; if (rh.t >= 0.0) { rc = stone(rl, rv, rh, b, 3, 9, 6.0); } else { rc = soft(q, rd); }
      c = slate(q, b.yz, true) + F * min(rc, vec3f(2.5)) + glints(q, -d, rough) * p.lamps; }
    else { c = sky(o, d); }
    acc += min(c, vec3f(p.clampI)); if (s == 0) { depth = t * dot(d, view.fwd); }
  }
  var out: Out; out.color = vec4f(acc / f32(N), 1.0); out.depth = vec4f(depth, coc, 0.0, 0.0); return out;
}`;
// Where the lens already blurs, a kernel a third of the blur circle wide changes nothing but the sampling noise.
const SMOOTH = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var aux: texture_2d<f32>;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let q = vec2i(in.pos.xy); let top = vec2i(textureDimensions(src)) - 1; let c = textureLoad(aux, q, 0).y; let r = min(c * 0.33, 3.0); if (r < 0.5) { return textureLoad(src, q, 0); }
  var sum = vec4f(0.0); var w = 0.0; let n = i32(ceil(r * 1.5));
  for (var y = -n; y <= n; y++) { for (var x = -n; x <= n; x++) { let k = clamp(q + vec2i(x, y), vec2i(0), top); let g = exp(-f32(x * x + y * y) / (r * r)) * smoothstep(0.35, 0.7, textureLoad(aux, k, 0).y / c); sum += g * textureLoad(src, k, 0); w += g; } }
  return sum / max(w, 1e-4);
}`;

const sun = (az, el, deg, power, color) => { const d = orbit([0, 0, 0], 1, az, el), a = deg * Math.PI / 180; return { d, a, e: V.mul(color, power), power, color }; };
const WHITE = [1, 0.96, 0.9], COOL = [0.82, 0.91, 1], WARM = [1, 0.8, 0.56];
// Small hard lights around the bench (azimuth, elevation, angular radius, irradiance, colour). The first is the key: a tight spot from behind.
// n lights of angular radius deg and radiance L spread around the bench
const ring = (n, el, off, deg, L, jitter, cols) => Array.from({ length: n }, (_, i) => sun(off + i * 360 / n + jitter * Math.sin(i * 7.3), el + jitter * 0.6 * Math.sin(i * 4.1 + 1), deg, L * Math.PI * (deg * Math.PI / 180) ** 2 * (0.7 + 0.3 * Math.sin(i * 2.7)), cols[i % cols.length]));
// The same around the axis of a stone leaning towards az 0, el 49: rings the crown gathers when seen face-up
const cone = (n, off, start, deg, L, cols) => ring(n, 90 - off, start, deg, L, 6, cols).map((l) => ({ ...l, d: Q.rot(Q.axis([1, 0, 0], 41 * Math.PI / 180), l.d) }));
const RIG = {
  hero: [sun(50, 48, 0.5, 100, WHITE), ...ring(7, 18, 12, 1.6, 30, 9, [WHITE, COOL, WARM]), ...ring(8, 40, 30, 1.8, 30, 9, [COOL, WHITE, WHITE]), ...ring(6, 64, 5, 2.4, 22, 9, [WHITE, WARM])],
  macro: [sun(50, 48, 0.5, 100, WHITE), ...cone(6, 28, 0, 1.3, 34, [WHITE, COOL, WARM]), ...cone(9, 42, 20, 2.0, 34, [WHITE, WHITE, COOL]), ...cone(9, 62, 5, 2.4, 26, [WARM, WHITE, COOL])],
};

export default {
  id: '23-diamond', number: 23, title: 'Diamond', category: 'Optics and light',
  summary: 'A brilliant-cut diamond turns on its point in a narrow beam. Every pixel sums the exact tree of internal reflections, wavelength by wavelength; forward-traced photons throw the spectrum on black slate.',
  techniques: ['Exact convex light tree (noise-free gem tracing)', 'Sellmeier dispersion with stratified wavelengths', 'Spectral photon-traced caustics', 'Photon beams in haze'],
  seed: 23,
  params: {
    fire: { label: 'Dispersion', value: 1, min: 0, max: 4, help: '1 is real diamond (0.044).' },
    spin: { label: 'Roll (deg/s)', value: 9, min: -60, max: 60 },
    crown: { label: 'Crown angle', value: 34.5, min: 25, max: 42, restart: true },
    pavilion: { label: 'Pavilion angle', value: 40.75, min: 36, max: 46, restart: true, help: 'A fraction of a degree decides whether light returns or leaks.' },
    beamAz: { label: 'Beam azimuth', value: 50, min: 0, max: 360 },
    beamEl: { label: 'Beam elevation', value: 48, min: 5, max: 85 },
    key: { label: 'Key beam', value: 1, min: 0, max: 4 },
    small: { label: 'Small lights', value: 1, min: 0, max: 4 },
    caustics: { label: 'Caustics', value: 1, min: 0, max: 4 },
    haze: { label: 'Haze', value: 1, min: 0, max: 5 },
    rough: { label: 'Slate roughness', value: 0.24, min: 0.03, max: 0.6 },
    bevel: { label: 'Edge polish', value: 0.0012, min: 0, max: 0.03 },
  },
  quality: { preview: { spp: 2, waves: 3, bounces: 10, photons: 19, beams: 14, map: 1024 }, high: { subframes: 4, spp: 4, waves: 3, bounces: 14, photons: 20, beams: 15, map: 1024 }, cinematic: { subframes: 16, spp: 7, blurRays: 1.7, waves: 3, bounces: 14, photons: 20, beams: 16, map: 1024 } },
  post: { exposure: 0.75, bloom: 0.04, bloomRadius: 0.5, vignette: 0.3, contrast: 1.12, saturation: 1.05, grain: 0.006, ca: 0 },
  film: ['hero', 'macro'],
  shots: {
    hero: { duration: 5, rig: 'hero', yaw: -20, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], lerp(7.6, 5.7, ease.inOut(u)), lerp(-16, 3, ease.inOut(u)), lerp(19, 12, ease.inOut(u))), target: [lerp(0.1, 0.35, u), 0.64, 0.7], fov: 30, focus: lerp(6.7, 4.85, ease.inOut(u)), aperture: 0.03 }) },
    macro: { duration: 4.5, rig: 'macro', yaw: -10, speed: 0.6, haze: 0, set: { softA: [1, 0.35, 0.5], soft: [5, 3, 0, 0], softB: [-0.6, 0.9, -0.7] }, camera: (t, { u }) => { const e = ease.inOut(u), target = [lerp(-0.25, 0.05, e), 0.86, 0.72]; return { eye: orbit(target, lerp(3.2, 4.3, e), lerp(-58, 4, e), lerp(18, 47, e)), target, fov: 20, roll: lerp(-14, 6, e), focus: lerp(2.95, 4.25, e), aperture: 0.045 }; }, post: (t) => ({ exposure: lerp(0.5, 0.95, ease.inOut(t / 4.5)) }) },
  },
  async create({ gpu, params, q, view, shot, width, height, seed }) {
    const cut = brilliant({ crown: params.crown, pavilion: params.pavilion, seed }), rig = RIG[shot.rig];
    const gem = gpu.uniforms('Gem', GEM_FIELDS, { planes: cut.planes });
    const U = gpu.uniforms('Room', { dirs: `vec4f[${LIGHTS}]`, cols: `vec4f[${LIGHTS}]`, soft: 'vec4f', sizes: 'vec4f', softA: 'vec3f', wallZ: 'f32', softB: 'vec3f', keyAngle: 'f32', pool: 'vec4f', poolColor: 'vec3f', count: 'i32', wall: 'vec3f', ambient: 'f32', albedo: 'vec3f', rough: 'f32', keyE: 'vec3f', spot: 'f32', fill: 'vec3f', fillFall: 'f32', floorBox: 'vec3f', bump: 'f32', wallBox: 'vec3f', gloss: 'f32', clampI: 'f32', lamps: 'f32', skin: 'f32', spp: 'i32', waves: 'i32', blurRays: 'f32' });
    const light = new GemCaustics(gpu, { gem, size: q.map, photons: 1 << q.photons, beams: 1 << q.beams, floor: FLOOR, wall: WALL, wallZ: WALL_Z });
    const depth = gpu.texture({ label: 'depth', size: [width, height], format: 'rg32float' }), raw = gpu.texture({ label: 'raw', size: [width, height] }), smooth = gpu.screen({ label: 'smooth', code: SMOOTH }), draw = gpu.screen({ label: 'diamond', code: shader(gem, U), targets: ['rgba16float', 'rg32float'] });
    let angle = 0, n = 0;
    return {
      update({ dt }) { angle += dt * params.spin * (shot.speed ?? 1); },
      render({ target }) {
        // The stone rests on its culet and girdle and rolls like a cone: no slipping, so the spin follows from how far the lean has travelled.
        const D = Math.PI / 180, lie = Math.atan2(cut.depth - 0.0225, 1), yaw = (shot.yaw || 0) * D + angle * D, rot = Q.mul(Q.mul(Q.axis([0, 1, 0], yaw), Q.axis([1, 0, 0], lie)), Q.axis([0, 1, 0], -angle * D / Math.cos(lie)));
        gem.set({ ...gemPose(Q, rot, V.add(V.mul(Q.rot(rot, [0, 1, 0]), cut.depth), [0, 0.012, 0])), bevel: params.bevel, fire: params.fire, bounces: q.bounces });
        const L = rig.map((l, i) => ({ ...l, ...(i ? {} : { d: orbit([0, 0, 0], 1, params.beamAz, params.beamEl) }), g: i ? params.small : params.key })), S = shot.set || {};
        light.update(L.slice(0, 1).map((l) => ({ dir: V.mul(l.d, -1), angle: l.a, radius: BEAM, source: 0.35, color: V.mul(l.e, l.g * params.caustics) })), n++ % 64);
        U.set({ dirs: L.map((l) => [...l.d, Math.cos(l.a)]), cols: L.map((l) => [...V.mul(l.e, l.g / (Math.PI * l.a * l.a)), 0]), count: L.length, soft: [4.5, 3, 0, 0], sizes: [0.2, 0.34, 0.07, 0.5], softA: [0.35, 1, 0.75], softB: [-1, 0.6, 0.35], keyAngle: L[0].a, keyE: V.mul(L[0].e, L[0].g), spot: BEAM,
          pool: [2, 0.8, 6.5, 0.4], poolColor: [0.55, 0.72, 1], wallZ: WALL_Z, wall: [0.05, 0.05, 0.055], ambient: 0.004, albedo: [0.045, 0.046, 0.05], rough: params.rough, fill: [0.25, 0.28, 0.34], fillFall: 0.03, floorBox: FLOOR, wallBox: WALL, bump: 0.0015, gloss: 1, clampI: 18, lamps: 0.06, skin: 0.28, spp: q.spp, blurRays: q.blurRays || 1, waves: q.waves, ...S });
        draw.full({ view, gem, p: U, caustics: light.map, smp: gpu.samplers.linear }, [raw, depth]); smooth.full({ src: raw, aux: depth }, target);
        light.drawBeams(target, { view, depth, gain: 0.0009 * params.haze * (shot.haze ?? 1) });
      },
      dispose() { light.destroy(); depth.destroy(); raw.destroy(); gem.destroy(); U.destroy(); },
    };
  },
};
