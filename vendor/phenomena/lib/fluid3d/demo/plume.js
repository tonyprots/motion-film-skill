/** A thin warm smoke plume rises into a polished stone sphere; backlit. Units: metres (table-top scale). */
import { GasSolver, VolumeRenderer } from '../index.js';

const BALL = [0.006, 0.4, 0], R = 0.056;
export const SIZES = { preview: [80, 128, 80], high: [192, 256, 192], cinematic: [240, 320, 240] };
export function create({ gpu, params, q, quality, view }) {
  const size = q.grid || SIZES[quality] || SIZES.high, H = 0.86, voxel = H / size[1], w = voxel * size[0];
  const sim = new GasSolver(gpu, { size, voxel, min: [-w / 2, 0, -w / 2], open: true, detail: true, detailPeriod: 0.8, label: 'plume',
    params: { buoyancy: 1, weight: 0, ambientK: 293, vorticity: 0, turbulence: 0.05, turbulenceScale: 0.07, turbulenceSpeed: 0.5, turbulenceMask: 4, cooling: 0.12, dissipation: 0.3, ignition: 1e9, cycles: 3 },
    hooks: { uniforms: { ball: 'vec4f', heat: 'f32' },
      obstacle: 'fn gasObstacle(p: vec3f) -> Solid { return Solid(length(p - user.ball.xyz) - user.ball.w, vec3f(0.0)); }',
      emitter: /* wgsl */`fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { let c = vec3f(0.0, 0.05, 0.0); let d = length((p - c) * vec3f(1.0, 1.6, 1.0)); let m = smoothstep(0.024, 0.014, d); if (m <= 0.0) { return; }
        let flick = 0.85 + 0.25 * gnoise(vec3f(sim.time * 2.1, 3.0, 7.0)); let r = length(p.xz); let th = atan2(p.z, p.x); let ring = 0.12 + smoothstep(0.0055, 0.0015, abs(r - 0.0125)) * (0.75 + 0.5 * sin(3.0 * th + sim.time * 0.7)); (*g).density = mix((*g).density, ring, m); (*g).temperature = mix((*g).temperature, user.heat * flick, m); (*g).velocity = mix((*g).velocity, vec3f(0.05 * gnoise(vec3f(sim.time * 1.3, 0.0, 0.0)), 0.3 * flick, 0.05 * gnoise(vec3f(0.0, sim.time * 1.1, 4.0))), m); }` } });
  sim.user.set({ ball: [...BALL, R], heat: 60 }); sim.updateObstacle();
  const vol = new VolumeRenderer(gpu, { size: sim.size, label: 'plumeVol', params: { extinction: 4, albedo: [0.97, 0.97, 0.98], g1: 0.7, g2: -0.1, lobe: 0.25, octaves: 3, bounces: 2, shadowScale: 7, shadowTint: [0.8, 1, 1.3], skyTop: [0.012, 0.016, 0.024], skyHorizon: [0.01, 0.012, 0.016], skyBottom: [0.004, 0.004, 0.005], cubic: q.cubic ?? true, stepScale: q.stepScale ?? 0.8, detailErode: 0.8, detailWarp: 0.002, detailScale: 0.011, detailContrast: 0.6 } });
  const key = [-0.75, 0.4, -0.75], keyColor = [50, 40, 29], fill = [0.95, 0.15, -0.62], fillColor = [7, 15, 30]; vol.setLights([{ dir: key, color: keyColor }, { dir: fill, color: fillColor }]);
  const SU = gpu.uniforms('SU', { ball: 'vec4f', key: 'vec3f', keyColor: 'vec3f', fill: 'vec3f', fillColor: 'vec3f' });
  const n3 = (a) => a.map((x) => x / Math.hypot(...a));
  const scene = gpu.screen({ label: 'plume.scene', targets: ['rgba16float', 'rgba16float'], code: /* wgsl */`
    #include <view>
    #include <pbr>
    ${vol.wgsl({ group: 1 })}
    ${SU.wgsl}
    @group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> su: SU;
    struct Out { @location(0) c: vec4f, @location(1) d: vec4f }
    // two softboxes behind the subject and a dark room
    fn boxLight(d: vec3f, c: vec3f, k: f32) -> f32 { return smoothstep(k, k + 0.035, dot(d, c)); }
    fn env(d: vec3f) -> vec3f { return vec3f(0.006, 0.0075, 0.01) * (1.0 + d.y) + su.keyColor * 0.22 * boxLight(d, su.key, 0.93) + su.fillColor * 0.07 * boxLight(d, su.fill, 0.955); }
    fn back(d: vec3f) -> vec3f { let g = exp(-pow(length((d - vec3f(-0.12, 0.05, -0.99)) * vec3f(1.0, 1.0, 0.4)) * 3.0, 2.0)); return vec3f(0.0016, 0.002, 0.003) + vec3f(0.006, 0.007, 0.0095) * g; }
    fn cup(p: vec3f) -> f32 { let r = length(p.xz); let a = max(r - 0.03 - 0.012 * smoothstep(0.0, 0.035, p.y), p.y - 0.036); let hole = max(r - 0.027, 0.02 - p.y); return min(max(a, -hole), max(length(p.xz - su.ball.xz) - 0.0005, su.ball.y + su.ball.w - 0.001 - p.y)); }
    @fragment fn fs(in: FsIn) -> Out { var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s)); var o: Out; var col = back(r.d); var dist = 1e4; var n = vec3f(0.0); var alb = vec3f(0.0); var rough = 0.2;
      let oc = r.o - su.ball.xyz; let b = dot(oc, r.d); let c = dot(oc, oc) - su.ball.w * su.ball.w; let D = b * b - c; if (D > 0.0) { dist = -b - sqrt(D); let p = r.o + r.d * dist; n = normalize(p - su.ball.xyz); let v = fbm(p * 21.0 + 4.0, 6); let vein = smoothstep(0.05, 0.0, abs(v + 0.12 * gnoise(p * 60.0))); alb = mix(vec3f(0.006, 0.0065, 0.0075), vec3f(0.1, 0.09, 0.08), vein * 0.22); rough = mix(0.16, 0.3, vein); }
      var t = max(length(r.o) - 0.3, 0.0); for (var i = 0; i < 80; i++) { let d = cup(r.o + r.d * t); if (d < 0.0004) { if (t < dist) { dist = t; let p = r.o + r.d * t; let e = vec2f(0.0008, 0.0); n = normalize(vec3f(cup(p + e.xyy) - cup(p - e.xyy), cup(p + e.yxy) - cup(p - e.yxy), cup(p + e.yyx) - cup(p - e.yyx))); alb = vec3f(0.05, 0.03, 0.02); rough = 0.34; } break; } t += d * 0.8; if (t > dist || t > 20.0) { break; } }
      if (dist < 1e3) { let p = r.o + r.d * dist; let q = p + n * 0.006; let sk = volumeShadow(q, 0u); let sf = volumeShadow(q, 1u); col = su.keyColor * sk * brdf(n, -r.d, su.key, alb, 0.0, max(rough, 0.3)) + su.fillColor * sf * brdf(n, -r.d, su.fill, alb, 0.0, max(rough, 0.3));
        let F = fresnelSchlick(max(dot(n, -r.d), 0.0), vec3f(0.045)); let rd = reflect(r.d, normalize(n + (rand3(&s) - 0.5) * rough * 0.22)); let h = volumeMarch(p + n * 0.012, rd, 0.0, 1e9, rand(&s)); col += F * (h.radiance + h.transmittance * env(rd)); col += alb * volumeAmbient(q); }
      o.c = vec4f(col, 1.0); o.d = vec4f(0.0, 0.0, 0.0, dist); return o; }` });
  return { sim, vol, h: 1 / 120, scene(target, dist) { vol.params.extinction = params.smoke * 4; SU.set({ ball: [...BALL, R], key: n3(key), keyColor, fill: n3(fill), fillColor }); scene.full({ view, su: SU, ...vol.binds }, [target, dist]); }, dispose() { sim.destroy(); vol.destroy(); SU.destroy(); } };
}
