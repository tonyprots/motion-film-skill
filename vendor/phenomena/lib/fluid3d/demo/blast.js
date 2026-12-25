/** Fuel-air explosion on tarmac at dusk: combustion, expansion, soot, dust skirt, fire-lit smoke, wet-ground reflections. Units: metres. */
import { GasSolver, VolumeRenderer } from '../index.js';

const emitter = /* wgsl */`
// Six unequal fuel pockets, released over the first fifth of a second and thrown outwards.
fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {
  if (sim.time > user.burst) { return; }
  let n = gnoise(p * 0.9 + 3.7) * 0.75 + gnoise(p * 2.1 + 11.0) * 0.4;
  for (var k = 0; k < 6; k++) {
    let h = hash33(vec3i(k, 5, 91)); let a = (f32(k) + 0.8 * h.x) * 1.0472; let r = select(1.5 + 0.9 * h.y, 0.0, k == 0);
    let c = vec3f(cos(a) * r, 1.1 + 1.3 * h.z, sin(a) * r); let R = (0.85 + 0.75 * h.y) * user.power;
    let d = length(p - c) - R - 0.55 * n; if (d > 0.0) { continue; } let m = smoothstep(0.0, -0.45, d);
    (*g).fuel = max((*g).fuel, m); (*g).temperature = max((*g).temperature, m * 1500.0);
    let dir = normalize(vec3f(c.x, 1.7 + 1.6 * h.y, c.z) + 0.8 * (p - c)); (*g).velocity = mix((*g).velocity, dir * (15.0 + 14.0 * h.x) * user.power, m); }
  // the blast wave lifts loose dust off the ground in a skirt
  let q = length(p.xz); let s = smoothstep(5.2, 3.6, q + 1.2 * n) * smoothstep(1.2, 2.6, q) * smoothstep(0.75, 0.2, p.y); if (s > 0.0) { (*g).extra = max((*g).extra, 0.8 * s * clamp(0.6 + n, 0.0, 1.0)); (*g).velocity += vec3f(p.x, 0.22 * q, p.z) / q * s * 180.0 * dt; }
}`;
const material = /* wgsl */`
// soot is dark, dust is pale: the extra channel carries dust
fn volMaterial(p: vec3f, s: vec4f) -> Medium { var m = volDefaultMaterial(s); let d = max(s.w, 0.0) * volUser.dust; m.extinction += d; m.scatter += d * vec3f(0.62, 0.52, 0.42); return m; }`;

export const SIZES = { preview: [96, 112, 96], high: [160, 176, 160], cinematic: [208, 224, 208] };
export function create({ gpu, params, q, quality, view }) {
  const size = q.grid || SIZES[quality] || SIZES.high, W = 26, voxel = W / size[0];
  const sim = new GasSolver(gpu, { size, voxel, min: [-W / 2, 0, -W / 2], open: { '-y': false }, detail: true, detailPeriod: 1.6, label: 'blast',
    params: { buoyancy: 1.55, weight: 0.02, vorticity: 5, turbulence: 9, turbulenceScale: 2.2, turbulenceSpeed: 1.1, turbulenceMask: 2.5, burnRate: 3.2, ignition: 420, heat: 1300, soot: 15, expansion: 8.5, cooling: 0.2, radiativeCooling: 0.36, radiativeRef: 1500, dissipation: 0.03, extraDissipation: 0.12, cycles: 3, wind: [1.2, 0, 0.3], drag: 0.03 },
    hooks: { emitter, uniforms: { power: 'f32', burst: 'f32' } } });
  sim.user.set({ power: params.power, burst: 0.2 });
  const vol = new VolumeRenderer(gpu, { size: sim.size, label: 'blastVol', hooks: { material, uniforms: { dust: 'f32' } },
    params: { extinction: 2.6, albedo: [0.42, 0.39, 0.37], g1: 0.55, g2: -0.25, lobe: 0.4, octaves: 3, bounces: 3, shadowDetail: q.shadowDetail ?? 2, fire: 9, fireRef: 1750, fireOpacity: 0.5, fireSoot: 0.3, fireChroma: 1.45, fireStart: 480, fireFull: 1100, skyTop: [0.05, 0.075, 0.125], skyHorizon: [0.2, 0.15, 0.13], skyBottom: [0.02, 0.018, 0.017],
      cubic: q.cubic ?? true, stepScale: q.stepScale ?? 0.8, detailErode: 0.55, detailWarp: 0.16, detailScale: 0.55, detailContrast: 0.35 } });
  vol.user.set({ dust: 1.1 }); const sun = [-0.75, 0.42, -0.35], sunColor = [4.6, 3.2, 2.4]; vol.setLights([{ dir: sun, color: sunColor }]);
  const SU = gpu.uniforms('SU', { sun: 'vec3f', t: 'f32', sunColor: 'vec3f' });
  const scene = gpu.screen({ label: 'blast.scene', targets: ['rgba16float', 'rgba16float'], code: /* wgsl */`
    #include <view>
    #include <sdf>
    ${vol.wgsl({ group: 1 })}
    ${SU.wgsl}
    @group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> su: SU;
    struct Out { @location(0) c: vec4f, @location(1) d: vec4f }
    fn sky(d: vec3f) -> vec3f { let y = max(d.y, 0.0); var c = mix(vec3f(0.22, 0.17, 0.16), vec3f(0.028, 0.05, 0.09), 1.0 - exp(-y * 4.2)); c += vec3f(0.6, 0.27, 0.11) * exp(-y * 11.0) * pow(max(dot(normalize(d.xz + 1e-5), normalize(su.sun.xz)), 0.0), 3.0);
      let cl = fbm(vec3f(d.xz / (y + 0.13) * 0.55, 2.0), 5); c = mix(c, c * 0.5 + vec3f(0.05, 0.032, 0.03), smoothstep(0.02, 0.45, cl) * smoothstep(0.02, 0.2, y)); return c * 0.55; }
    fn box(p: vec3f, c: vec3f, b: vec3f, a: f32) -> f32 { var q = p - c; q = vec3f(cos(a) * q.x - sin(a) * q.z, q.y, sin(a) * q.x + cos(a) * q.z); let e = abs(q) - b; let rib = 0.03 * smoothstep(-0.3, 0.3, sin(q.x * 22.0)) * step(0.0, e.z + 0.15); return length(max(e, vec3f(0.0))) + min(max(e.x, max(e.y, e.z)), 0.0) + rib; }
    fn map(p: vec3f) -> f32 { return min(min(box(p, vec3f(-14.5, 1.3, -11.0), vec3f(3.05, 1.3, 1.22), 0.35), box(p, vec3f(-13.6, 3.9, -11.3), vec3f(3.05, 1.3, 1.22), 0.22)), min(box(p, vec3f(15.5, 1.3, -9.5), vec3f(3.05, 1.3, 1.22), -0.6), box(p, vec3f(10.5, 1.3, -18.0), vec3f(3.05, 1.3, 1.22), 0.1))); }
    fn shade(p: vec3f, n: vec3f, alb: vec3f) -> vec3f { var sh = volumeShadow(p + n * 0.05, 0u); var t = 0.06; var k = 1.0; for (var i = 0; i < 28; i++) { let d = map(p + n * 0.04 + su.sun * t); k = min(k, 14.0 * d / t); if (k < 0.01 || t > 14.0) { break; } t += clamp(d, 0.05, 1.5); } sh *= clamp(k, 0.0, 1.0); let ao = clamp(0.25 + 0.75 * map(p + n * 0.9) / 0.9, 0.0, 1.0); let fc = vec3f(0.0, 3.5 + 2.2 * su.t, 0.0); let J = volumeAmbient(p + n * 0.25); let l = normalize(fc - p); return alb * (su.sunColor * 0.3183 * max(dot(n, su.sun), 0.0) * sh + J * ao * (0.35 + 1.9 * max(dot(n, l), 0.0))); }
    @fragment fn fs(in: FsIn) -> Out { var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s)); var o: Out; var col = sky(r.d); var dist = 1e4;
      let tg = select(1e4, -r.o.y / r.d.y, r.d.y < -1e-4); var t = 5.0; var hit = false; for (var i = 0; i < 90; i++) { let d = map(r.o + r.d * t); if (d < 0.004) { hit = true; break; } t += d * 0.85; if (t > min(tg, 90.0)) { break; } }
      if (hit) { dist = t; let p = r.o + r.d * t; let e = vec2f(0.01, 0.0); let n = normalize(vec3f(map(p + e.xyy) - map(p - e.xyy), map(p + e.yxy) - map(p - e.yxy), map(p + e.yyx) - map(p - e.yyx))); let g = fbm(p * vec3f(0.7, 0.35, 0.7), 4); let alb = mix(select(vec3f(0.06, 0.085, 0.1), vec3f(0.2, 0.06, 0.035), p.x > 0.0), vec3f(0.09, 0.05, 0.035), smoothstep(0.05, 0.4, g)); col = shade(p, n, alb); }
      else if (tg < 400.0) { dist = tg; let p = r.o + r.d * tg; let big = fbm(p * 0.13 + 5.0, 4); let g = fbm(p * 1.3, 5); let fine = gnoise(p * 19.0) * exp(-tg * 0.03);
        let scorch = smoothstep(8.5, 1.5, length(p.xz) + 3.0 * g) * smoothstep(0.0, 0.25, su.t); var alb = vec3f(0.085, 0.082, 0.08) * (1.0 + 0.3 * g + 0.3 * big + 0.35 * fine) * (1.0 - 0.7 * scorch); let wet = smoothstep(0.16, 0.24, fbm(p * vec3f(0.17, 0.0, 0.26) + 2.0, 4) + 0.03 * g) * smoothstep(0.35, 0.0, scorch); let ln = smoothstep(0.09, 0.05, abs(abs(p.x + 1.0) - 4.6)) * step(fract(p.z * 0.125), 0.6) * smoothstep(-0.25, 0.15, g); alb = mix(alb, vec3f(0.34, 0.32, 0.27), ln * (1.0 - scorch)); alb *= 1.0 - 0.55 * wet;
        var n = normalize(vec3f(gnoise(p * 7.0), 14.0, gnoise(p * 7.0 + 9.0))); col = shade(p, n, max(alb, vec3f(0.004)));
        if (wet > 0.02 && tg < 90.0) { let j = (rand3(&s) - 0.5) * 0.012; n = normalize(vec3f(gnoise(p * 2.3), 0.0, gnoise(p * 2.3 + 5.0)) * 0.003 + vec3f(j.x, 1.0, j.z)); let rd = reflect(r.d, n); let F = 0.02 + 0.98 * pow(1.0 - max(rd.y, 0.0), 5.0); let h = volumeMarch(p, rd, 0.0, 1e9, rand(&s)); col = mix(col, h.radiance + h.transmittance * sky(rd), F * wet); }
      }
      if (dist < 1e4) { let f = 1.0 - exp(-dist * 0.0035); col = mix(col, vec3f(0.14, 0.095, 0.08) * 0.55, f); }
      o.c = vec4f(col, 1.0); o.d = vec4f(0.0, 0.0, 0.0, dist); return o; }` });
  return { sim, vol, h: 1 / 60, scene(target, dist, time) { vol.params.fire = params.fire; vol.params.extinction = params.smoke * 2.6; SU.set({ sun: sun.map((x) => x / Math.hypot(...sun)), sunColor, t: time }); scene.full({ view, su: SU, ...vol.binds }, [target, dist]); }, dispose() { sim.destroy(); vol.destroy(); SU.destroy(); } };
}
