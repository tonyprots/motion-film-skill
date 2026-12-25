/** 54 Living Gold: a sheet of liquid gold creeps over a dark stone knot standing in black water, and swallows it. */
import { torusKnot, curve } from '../../lib/mesh/index.js';
import '../../lib/env/materials.js';
import { fbm3 } from '../../lib/mesh/index.js';
import { ease, lerp } from '../../core/math.js';
import { ThinFilm } from './thin-film.js';
import { TubeSurface } from './tube-surface.js';
import { hallWGSL } from './hall.js';

const TAU = Math.PI * 2, H0 = 0.0015, DRY = 0.0026;
const wrap = (x) => x - Math.round(x); // signed distance on a circle of circumference 1

export default {
  id: '54-living-gold', number: 54, title: 'Living Gold', category: 'Fluids',
  summary: 'Liquid gold creeps over a dark stone knot, pushes fingers ahead of itself, swallows stray beads and closes over the stone.',
  techniques: ['Thin-film (lubrication) equation', 'Contact-line fingering', 'Disjoining pressure', 'Ray-marched interreflection'], seed: 54,
  params: {
    drive: { label: 'Will to spread', value: 1, min: 0, max: 2, restart: true, help: 'Force that pulls the gold along the stone.' },
    gravity: { label: 'Gravity', value: 1, min: 0, max: 2, restart: true },
    tension: { label: 'Surface tension', value: 1, min: 0.3, max: 2, restart: true },
    angle: { label: 'Contact angle', value: 60, min: 10, max: 90, restart: true },
    inlet: { label: 'Film thickness', value: 0.021, min: 0.01, max: 0.03 },
    surge: { label: 'Surges', value: 0.22, min: 0, max: 0.6 },
    beads: { label: 'Stray beads', value: 90, min: 0, max: 200, step: 1, restart: true },
    wells: { label: 'Wells', value: 6, min: 1, max: 9, step: 1, restart: true, help: 'Places on the stone where the gold rises.' },
    rough: { label: 'Gold roughness', value: 0.03, min: 0.005, max: 0.3 },
    polish: { label: 'Stone polish', value: 0.62, min: 0, max: 1 },
  },
  quality: { preview: { ns: 768, nt: 80, detail: 2 }, high: { ns: 1536, nt: 160, detail: 1, subframes: 4 }, cinematic: { ns: 1536, nt: 160, detail: 2, subframes: 48 } },
  post: { exposure: 0.2, bloom: 0.035, vignette: 0.3, contrast: 1.06, grain: 0.008, ca: 0.0006 },
  film: ['hero', 'macro'],
  shots: {
    hero: { duration: 5, start: 0.6, params: { wells: 3, drive: 1.3 }, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: [lerp(1.25, 0.25, e), lerp(0.3, 0.6, e), lerp(3.95, 3.35, e)], target: [-0.16, 0.92, 0], fov: 34, aperture: 0.024, focus: lerp(3.78, 3.12, e) }; } },
    macro: { duration: 4.5, start: 1.5, timeScale: 0.5, params: { beads: 170 }, camera: (t, { u }) => ({ eye: [0.5 - 0.06 * u, 1.93 - 0.06 * u, 0.98], target: [-0.2 + 0.06 * u, 1.62, 0.3], fov: 30, aperture: 0.010 }) },
  },
  async create({ gpu, params, q, width, height, shotName, rng: makeRng }) {
    const { ns, nt } = q, rng = makeRng(), knot = torusKnot({ p: 2, q: 3, radius: 0.62, tube: 0.27 });
    const pts = curve((t) => { const [x, y, z] = knot(t), c = Math.cos(0.52), s = Math.sin(0.52); return [x * c - z * s, 0.86 + x * s + z * c, -y]; }, { samples: ns, closed: true });
    const tube = new TubeSurface(gpu, pts, { nt, detail: q.detail, radius: (s, th) => (0.165 + 0.02 * Math.cos(TAU * 3 * s)) * (1 + 0.075 * Math.cos(3 * th + TAU * 5 * s) + 0.012 * Math.cos(6 * th + TAU * 10 * s)) });
    // Where the gold comes from and which way it wants to go.
    const n = ns * nt, F = tube.points, drive = new Float32Array(n), source = new Float32Array(n), wet = new Float32Array(n), h = new Float32Array(n).fill(H0), L = tube.length;
    const lane = (th, s) => Math.max(0.25, 0.95 + 2.6 * fbm3(Math.cos(th) * 1.25 + 3, Math.sin(th) * 1.25, s * 14, 1)); // some paths around the tube pull harder: they become fingers
    for (let i = 0; i < ns; i++) { const d = wrap(i / ns * params.wells) / params.wells;
      for (let j = 0; j < nt; j++) { const th = j / nt * TAU, c = j * ns + i, f = F[i], e = [0, 1, 2].map((k) => f.p[k] + 0.17 * (f.n[k] * Math.cos(th) + f.b[k] * Math.sin(th)));
        drive[c] = -(lane(th, i / ns) + 0.6 * fbm3(e[0] * 7, e[1] * 7, e[2] * 7, 2)); source[c] = 30 * Math.exp(-(((d * L + 0.28 * fbm3(e[0] * 5, e[1] * 5 + 7, e[2] * 5, 3)) / 0.09) ** 2)); wet[c] = 1 + 0.5 * fbm3(e[0] * 14 + 9, e[1] * 14, e[2] * 14, 3); } }
    const cs = L / ns; for (let b = 0; b < params.beads; b++) { const si = rng() * ns, tj = rng() * nt, r = 0.014 + 0.03 * rng() ** 2, ct = TAU * 0.17 / nt, ri = Math.ceil(r / cs), rj = Math.ceil(r / ct);
      for (let j = -rj; j <= rj; j++) for (let i = -ri; i <= ri; i++) { const u2 = ((i * cs) ** 2 + (j * ct) ** 2) / (r * r); if (u2 < 1) { const c = ((Math.floor(tj) + j + nt) % nt) * ns + (Math.floor(si) + i + ns) % ns; h[c] = Math.max(h[c], H0 + 0.55 * r * (1 - u2)); } } }
    const W = 1350, film = new ThinFilm(gpu, tube.surface, { h0: H0, tension: 0.055 * params.tension, gravity: 190 * params.gravity, angle: params.angle, hmax: 0.03, drive: drive.map((x) => x * W * params.drive), source, wet, initial: h });
    const depth = gpu.texture({ size: [width, height], format: 'depth32float' }), D = gpu.uniforms('Look', { rough: 'f32', polish: 'f32', bokeh: 'f32' });
    const code = /* wgsl */`
#include <view>
#include <materials>
${D.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> look: Look;
${tube.wgsl(0, 2, DRY)}
${hallWGSL}
const GOLD = vec3f(1.0, 0.72, 0.315);
fn goldMask(h: f32) -> f32 { return smoothstep(DRY0, DRY0 + 0.0008, h); }
const DRY0 = ${DRY};
fn fres(c: f32, f0: vec3f) -> vec3f { return f0 + (1.0 - f0) * pow(clamp(1.0 - c, 0.0, 1.0), 5.0); }
struct March { t: f32, hit: TubeHit };
fn march(o: vec3f, d: vec3f, t0: f32) -> March { var m: March; var t = t0; m.t = -1.0;
  let b = dot(o - vec3f(0.0, 0.9, 0.0), d); let c = dot(o - vec3f(0.0, 0.9, 0.0), o - vec3f(0.0, 0.9, 0.0)) - 1.7; let disc = b * b - c; if (disc < 0.0) { return m; } let far = -b + sqrt(disc); t = max(t, -b - sqrt(disc));
  for (var i = 0; i < 56; i++) { if (t > far) { break; } m.hit = tubeHit(o + d * t); if (m.hit.d < 0.0008 + 0.0006 * t) { m.t = t; return m; } t += max(m.hit.d * 0.8, 0.0015); } return m; }
fn shadow(o: vec3f, d: vec3f, far: f32, k: f32) -> f32 { var t = 0.02; var s = 1.0; for (var i = 0; i < 36; i++) { let h = tubeHit(o + d * t).d; s = min(s, 0.5 + 0.5 * h / (k * t)); if (s <= 0.0 || t > far) { break; } t += clamp(h * 0.8, 0.012, 0.25); } s = max(s, 0.0); return s * s * (3.0 - 2.0 * s); }
fn occlusion(p: vec3f, n: vec3f) -> f32 { var a = 0.0; var w = 1.0; for (var i = 1; i < 6; i++) { let d = 0.035 * f32(i * i) * 0.5; a += w * max(d - max(tubeHit(p + n * d).d, 0.0), 0.0) / d; w *= 0.62; } return clamp(1.0 - 0.5 * a, 0.0, 1.0); }
fn stoneLight(p: vec3f, n: vec3f, soft: bool) -> vec3f { var e = vec3f(0.035, 0.038, 0.045) * (0.6 + 0.4 * n.y); for (var i = 0; i < HALL_LIGHTS; i++) { let l = hallLight(i); let v = l[0] - p; let r2 = dot(v, v); let d = v / sqrt(r2); let c = saturate((dot(n, d) + 0.12) / 1.12); if (c <= 0.0) { continue; } var s = 1.0; if (soft) { s = shadow(p + n * 0.01, d, 2.4, 0.16); } e += l[1] * c * max(dot(l[2], -d), 0.0) / r2 * s; } return e / PI; }
fn skinNormal(uv: vec2f) -> vec3f { let f = tubeFine(uv); return tubeNormalOf(uv, f.r + tubeOffset(f.h), f.dr + f.dh * goldMask(f.h)); }
// What a ray leaving the sculpture finally sees, following up to three mirror bounces between golden strands.
// soft: cone angle, width: cone width at o0. Curved metal opens the cone, which blurs what could only alias.
fn trace(o0: vec3f, d0: vec3f, soft: f32, width: f32) -> vec3f { var o = o0; var d = d0; var thr = vec3f(1.0); var s = soft; var w = width;
  for (var k = 0; k < 3; k++) { let m = march(o, d, 0.004); if (m.t < 0.0) { return thr * min(hall(o, d, s), vec3f(select(2.5, 50.0, k == 0))); } // firefly limit after a bounce
    let wy = select(1e9, -o.y / d.y, d.y < 0.0); if (wy < m.t) { return thr * hall(o, d, s); }
    let f = tubeFine(m.hit.uv); let rho = f.r + tubeOffset(f.h); let p = o + d * m.t; let g = goldMask(f.h); let n = tubeNormalOf(m.hit.uv, rho, f.dr + f.dh * g);
    if (g < 0.5) { return thr * (0.05 * stoneLight(p, n, false) * 0.6 + fres(max(dot(n, -d), 0.0), vec3f(0.04)) * hall(p, reflect(d, n), 0.25) * 0.5); }
    thr *= fres(max(dot(n, -d), 0.0), GOLD); o = p + n * 0.006; d = reflect(d, n); w += s * m.t; let c = min(w / TCELL, 6.0); s = min(s + 0.03 + length(skinNormal(m.hit.uv + vec2f(c, 0.0)) - n) + length(skinNormal(m.hit.uv + vec2f(0.0, c)) - n), 1.0); }
  return thr * vec3f(0.05); }
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { let uv = tubeVertexUV(i); let f = tubeFine(uv); var o: VO; o.uv = uv; o.pos = view.viewProj * vec4f(tubePoint(uv, f.r + tubeOffset(f.h)), 1.0); return o; }
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let f = tubeFine(in.uv); let g = goldMask(f.h); let rho = f.r + tubeOffset(f.h); let p = tubePoint(in.uv, rho);
  let v = normalize(view.eye - p); let gn = tubeNormalOf(in.uv, f.r, f.dr); var n = tubeNormalOf(in.uv, rho, f.dr + f.dh * g); let far = distance(view.eye, p); let gap = max(1.0, look.bokeh * abs(1.0 / view.focus - 1.0 / far) * view.resolution.y / (2.0 * view.tanHalfFov)); let dpx = dpdx(p); let dpy = dpdy(p); let du = dpdx(in.uv) * gap; let dv = dpdy(in.uv) * gap; // pixel footprint, or the gap between lens samples when out of focus
  if (p.y < 0.0) { discard; } let nv = dot(n, v); if (nv < 0.02) { n = normalize(n + v * (0.02 - nv)); } var c = vec3f(0.0);
  if (g < 1.0) { let fp = matFootprint(distance(view.eye, p), 2.0 * view.tanHalfFov / view.resolution.y, max(dot(gn, v), 0.1)); let s = matDarkStone(p * 1.6, gn, fp * 1.6, look.polish);
    let ao = occlusion(p, gn); let e = stoneLight(p, s.normal, true) + SUNC * 9.0 * max(dot(s.normal, -SUN), 0.0) * sunBeam(p) * shadow(p + gn * 0.01, -SUN, 2.4, 0.03); let r = reflect(-v, s.normal); let sp = hall(p, r, 0.12 + s.rough * 0.5) * fres(max(dot(s.normal, v), 0.0), vec3f(0.045)) * ao * smoothstep(-0.1, 0.2, dot(r, gn));
    let q = p + gn * 0.045; let near = tubeHit(q); let lit = GOLD * vec3f(1.0, 0.8, 0.6) * smoothstep(0.045, 0.01, near.d) * smoothstep(${DRY}, 0.012, near.h) * 0.25; // light thrown back by gold close by
    c = 1.5 * s.albedo * (e * mix(0.55, 1.0, ao) + lit) + sp; }
  if (g > 0.0) { let spread = min(1.2 * (length(skinNormal(in.uv + du) - n) + length(skinNormal(in.uv + dv) - n)), 0.6); // how far the mirror turns across this pixel
    let r = reflect(-v, n); let F = fres(max(dot(n, v), 0.0), GOLD); c = mix(c, F * trace(p + n * 0.004, r, look.rough + spread, 0.5 * (length(dpx) + length(dpy)) * gap), g); }
  c += haze(view.eye, -v, distance(view.eye, p), ign(in.pos.xy, view.seed)); return vec4f(c, 1.0); }
struct BO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vsBack(@builtin(vertex_index) i: u32) -> BO { var o: BO; let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); o.pos = vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0); o.uv = p; return o; }
struct FO { @location(0) c: vec4f, @builtin(frag_depth) z: f32 };
@fragment fn fsBack(in: BO) -> FO { let r = cameraRay(view, in.uv, vec2f(0.5)); var o: FO; o.z = 1.0; /* fill the gaps between lens samples */ let blur = look.bokeh * abs(1.0 / view.focus - 0.1); let xi = ign(in.pos.xy, view.seed); let t = select(1e9, -r.o.y / r.d.y, r.d.y < 0.0); let p = r.o + r.d * t;
  if (t > 1e8 || p.z < -HW.z || abs(p.x) > HW.x) { o.c = vec4f(hall(r.o, r.d, blur) + haze(r.o, r.d, 15.0, xi), 1.0); return o; }
  // black water: slow long ripples, damped with distance
  let k = 1.0 / (1.0 + 0.12 * t * t); let w = vec3f(p.x * 1.6, view.time * 0.22, p.z * 2.6); let a = gnoised(w); let b = gnoised(w * vec3f(3.7, 2.0, 3.7) + 7.0); let n = normalize(vec3f(-(a.x * 0.030 + b.x * 0.008) * k, 1.0, -(a.z * 0.030 + b.z * 0.008) * k));
  let d = reflect(r.d, n); let F = 0.02 + 0.98 * pow(1.0 - max(dot(-r.d, n), 0.0), 5.0); o.c = vec4f(vec3f(0.0012, 0.0016, 0.002) + max(F, 0.03) * trace(p, vec3f(d.x, max(d.y, 0.002), d.z), 0.01 + blur, t * blur) + haze(r.o, r.d, t, xi), 1.0);
  let q = view.viewProj * vec4f(p, 1.0); o.z = clamp(q.z / q.w, 0.0, 1.0); return o; }`;
    const body = gpu.raster({ code, depth: true, label: 'gold' }), back = gpu.raster({ code, vs: 'vsBack', fs: 'fsBack', depth: { compare: 'always' }, label: 'hall' });
    return { lens: 'global',
      async update({ dt, time }) { await film.update(dt, params.inlet * (1 + params.surge * Math.sin(time * 5.2) * Math.sin(time * 2.1 + 1))); },
      render({ target, view, camera, subCount }) {
        D.set({ rough: params.rough, polish: params.polish, bokeh: subCount > 1 ? (camera.aperture || 0) * 2.2 / Math.sqrt(subCount) : 0 }); const b = { view, look: D, ...tube.binds(film.height) }, pass = gpu.pass(target, { depth });
        back.draw(pass, b, 3); tube.draw(pass, body, b); pass.end(); },
      dispose() { for (const x of [tube, film, depth, D]) x.destroy(); } };
  },
};
