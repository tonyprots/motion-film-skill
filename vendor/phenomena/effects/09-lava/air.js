/** air.js — everything between crust and lens: sky backdrop, refractive heat shimmer above hot skin, and thin volcanic fume lit from below. */
import { glowWgsl } from './glow.js';
import { duskWgsl } from './surface.js';
export class HotAir {
  constructor(gpu) {
    this.U = gpu.uniforms('Air', { lo: 'vec3f', shimmer: 'f32', hi: 'vec3f', smoke: 'f32', scale: 'f32', sky: 'f32', top: 'f32' }); this.gpu = gpu;
    this.screen = gpu.screen({ label: 'hot-air', targets: ['rgba16float'], code: this.U.wgsl + glowWgsl + duskWgsl + /* wgsl */`
      #include <view>
      #include <noise>
      @group(0) @binding(0) var<uniform> a: Air; @group(0) @binding(1) var<uniform> view: View; @group(0) @binding(2) var src: texture_2d<f32>; @group(0) @binding(3) var zbuf: texture_depth_2d; @group(0) @binding(4) var top: texture_2d<f32>; @group(0) @binding(5) var pSky: texture_3d<f32>; @group(0) @binding(6) var pLava: texture_3d<f32>; @group(0) @binding(7) var smp: sampler;
      fn heatAt(p: vec3f, lod: f32) -> vec2f { let uv = (p.xz - a.lo.xz) / (a.hi.xz - a.lo.xz); if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec2f(0.0, -1.0); } let c = textureSampleLevel(top, smp, uv, lod); return vec2f(c.r, c.a); }
      fn backdrop(d: vec3f) -> vec3f { let x = atan2(d.x, -d.z); var c = dusk(vec3f(d.x, max(d.y, 0.0), d.z), 0.0); let b = fbm(vec3f(x * 3.0, d.y * 22.0, 3.0), 4); c *= 1.0 + 0.30 * b * smoothstep(0.0, 0.12, d.y);
        for (var i = 0; i < 2; i++) { let f = f32(i); let h = mix(0.030, 0.012, f) + mix(0.016, 0.010, f) * fbm(vec3f(x * mix(5.0, 9.0, f) + 4.0 * f, 1.0 + f, 0.0), 4); c = mix(c, mix(vec3f(0.050, 0.075, 0.125), vec3f(0.020, 0.032, 0.058), f), smoothstep(0.0035, -0.0035, d.y - h)); } return c * a.sky * 0.62; }
      @fragment fn fs(in: FsIn) -> @location(0) vec4f {
        let ray = cameraRay(view, in.uv, vec2f(0.5)); let res = view.resolution; var z = textureLoad(zbuf, vec2i(in.pos.xy), 0); var dist = 1e4; if (z < 1.0) { dist = distance(worldFromDepth(view, in.uv, z), view.eye); }
        // shimmer: optical path deviation gathered along the ray through rising hot parcels
        var bend = vec2f(0.0); let t0 = max(view.focus * 0.25, 0.1); let t1 = min(dist, view.focus * 1.9);
        for (var i = 0; i < 5; i++) { let t = mix(t0, max(t1, t0), (f32(i) + 0.5) / 5.0); let p = ray.o + ray.d * t; let h = heatAt(p, 4.0); if (h.y < -0.5) { continue; } let above = p.y - h.y; let k = min(h.x * 0.6, 1.0) * exp(-max(above, 0.0) / (0.16 * a.scale)); let q = p / a.scale; let n = vec3f(q.x * 26.0, q.y * 15.0 - view.time * 6.0, q.z * 12.0); bend += k * vec2f(gnoise(n), gnoise(n + 31.7)); }
        let uv = clamp(in.uv + bend * a.shimmer * 0.0011, vec2f(0.001), vec2f(0.999)); let px = vec2i(uv * res); let zz = textureLoad(zbuf, px, 0);
        var c = textureSampleLevel(src, smp, uv, 0.0).rgb; if (z >= 1.0 || zz >= 1.0) { let edge = select(0.0, 1.0, zz >= 1.0); c = mix(c, backdrop(cameraRay(view, uv, vec2f(0.5)).d), edge); }
        // fume
        if (a.smoke > 0.0) { let N = 10; let n0 = view.focus * 0.55; let n1 = min(dist, view.focus * 2.6); let j = fract(ign(in.pos.xy, 0u) + 0.618034 * f32(view.sub)); var tr = 1.0; var l = vec3f(0.0); if (n1 > n0) { let ds = (n1 - n0) / f32(N);
            for (var i = 0; i < N; i++) { let p = ray.o + ray.d * (n0 + (f32(i) + j) * ds); if (any(p < a.lo) || any(p.xz > a.hi.xz)) { continue; } let q = p / a.scale; let ab = p.y - heatAt(p, 3.0).y; if (ab < 0.0) { continue; } let src0 = min(heatAt(p + vec3f(-0.12, 0.0, 0.05) * ab * 1.5, 4.0).x * 1.6 + 0.10, 1.0);
              let rise = vec3f(view.time * 0.05, -view.time * 0.30, 0.0); let w = 0.35 * vec3f(gnoise(q * 3.0 + rise), gnoise(q * 3.0 + rise + 9.0), gnoise(q * 3.0 + rise + 21.0)); let n = fbm((q + w) * vec3f(6.0, 2.8, 6.0) + rise * 2.8, 4);
              let den = a.smoke * src0 * smoothstep(0.02, 0.45, n + 0.12) * exp(-ab / (0.30 * a.scale)) * smoothstep(0.0, 0.03 * a.scale, ab) / a.scale; let pr = probeAt(pSky, pLava, smp, a.lo, a.hi, min(p, a.hi - 0.01)); let e = 1.0 - exp(-den * ds); l += tr * e * (dusk(vec3f(0.0, 0.6, -0.8), 0.6) * a.sky * 1.5 * pr.sky.w * 2.0 + vec3f(1.0, 0.20, 0.03) * pr.lava.w * 0.9); tr *= 1.0 - e; } }
          c = c * tr + l; }
        return vec4f(c, 1.0); }` });
  }
  run({ src, depth, target, view, field, ...o }) { this.U.set({ lo: field.min, hi: field.max, ...o }); this.screen.full({ a: this.U, view, src, zbuf: depth.view({ aspect: 'depth-only' }), top: field.map, pSky: field.sky, pLava: field.lava, smp: this.gpu.samplers.linear }, target); }
}
