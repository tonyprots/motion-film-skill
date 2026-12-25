/** surface.js — draws baked crust (vertex records of lobes.js / plate.js): from above into the light map, and for the camera with basalt glass shading. */
import { crustWgsl } from './crust.js';
import { VERT } from './lobes.js';
import { glowWgsl } from './glow.js';

/** Blue hour: deep zenith, pale band at the horizon, a last ember of dusk behind the flow. */
export const duskWgsl = /* wgsl */`
fn dusk(d: vec3f, blur: f32) -> vec3f { let y = max(d.y, 0.0); let w = 0.09 + 0.5 * blur; let low = exp(-y / w); let az = dot(normalize(d.xz + 1e-5), normalize(vec2f(-0.35, -1.0)));
  var c = mix(vec3f(0.020, 0.052, 0.135), vec3f(0.060, 0.135, 0.270), exp(-y / (0.32 + blur))); c += vec3f(0.055, 0.105, 0.190) * low * (0.35 + 0.65 * smoothstep(-0.4, 1.0, az)) / (1.0 + 3.0 * blur); c += vec3f(0.30, 0.13, 0.055) * exp(-y / (0.03 + 0.35 * blur)) * smoothstep(0.2, 1.0, az) / (1.0 + 5.0 * blur); return c; }
`;
export class CrustRenderer {
  constructor(gpu, { depthFormat = 'depth32float' } = {}) {
    this.gpu = gpu; this.U = gpu.uniforms('Surf', { lo: 'vec3f', glow: 'f32', hi: 'vec3f', rows: 'u32', cols: 'u32', sky: 'f32', detail: 'f32', fog: 'f32', sheen: 'f32', first: 'u32', seams: 'f32', skinScale: 'f32', key: 'vec3f', keyDir: 'vec3f' });
    const common = this.U.wgsl + VERT + crustWgsl + glowWgsl + duskWgsl + /* wgsl */`
      #include <view>
      #include <noise>
      #include <pbr>
      @group(0) @binding(0) var<uniform> u: Surf; @group(0) @binding(1) var<storage, read> verts: array<Vert>; @group(0) @binding(2) var<uniform> view: View; @group(0) @binding(3) var pSky: texture_3d<f32>; @group(0) @binding(4) var pLava: texture_3d<f32>; @group(0) @binding(5) var smp: sampler; @group(0) @binding(6) var top: texture_2d<f32>;
      struct V2F { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) n: vec3f, @location(2) mat: vec3f, @location(3) heat: vec2f }
      fn fetchV(l: u32, j: i32, i: i32) -> Vert { return verts[(l * u.rows + u32(clamp(j, 0, i32(u.rows) - 1))) * u.cols + u32(clamp(i, 0, i32(u.cols) - 1))]; }
      fn assemble(id: u32, inst: u32) -> V2F { let j = i32(id / u.cols); let i = i32(id % u.cols); let l = inst + u.first; let v = fetchV(l, j, i); let jj = max(j, 1); let a = fetchV(l, jj + 1, i).pos - fetchV(l, jj - 1, i).pos; let b = fetchV(l, jj, i + 1).pos - fetchV(l, jj, i - 1).pos; let c = cross(a, b); var o: V2F; o.world = v.pos; o.n = c / max(length(c), 1e-12); o.mat = v.mat; o.heat = vec2f(v.temp, v.relief); return o; }
      @vertex fn vsTop(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> V2F { var o = assemble(id, inst); let q = (o.world - u.lo) / (u.hi - u.lo); o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.z * 2.0, 1.0 - clamp(q.y, 0.0, 1.0), 1.0); return o; }
      @fragment fn fsTop(in: V2F) -> @location(0) vec4f { return vec4f(planck3(in.heat.x) * u.glow, in.world.y); }
      @vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> V2F { var o = assemble(id, inst); o.pos = view.viewProj * vec4f(o.world, 1.0); return o; }
      // Fine relief in material space, faded out before it can alias. Returns height (m) in w and gradient in xyz.
      fn oct(p: vec3f, f: vec3f, amp: f32, px: f32) -> vec4f { let fade = smoothstep(0.55, 0.18, px * max(f.x, max(f.y, f.z))); if (fade <= 0.0) { return vec4f(0.0); } let n = gnoised(p * f); return vec4f(n.xyz * f, n.w) * amp * fade; }
      @fragment fn fs(in: V2F) -> @location(0) vec4f {
        let toEye = view.eye - in.world; let dist = length(toEye); let v = toEye / dist; var n = normalize(in.n); if (dot(n, v) < 0.0) { n = normalize(n - v * dot(n, v) * 1.02); }
        let px = 2.0 * view.tanHalfFov * dist / view.resolution.y; let m = in.mat; var T = in.heat.x; let relief = in.heat.y; let cold = smoothstep(1180.0, 850.0, T);
        // drawn-out glass threads along the flow, blisters, and sub-millimetre grain
        var g = oct(m + 3.1, vec3f(28.0, 260.0, 260.0), 0.00030, px) + oct(m + 7.7, vec3f(70.0, 620.0, 620.0), 0.00013, px); g += oct(m, vec3f(170.0), 0.00042, px) * cold + oct(m, vec3f(420.0), 0.00022, px) * cold + oct(m, vec3f(1100.0), 0.00008, px) * cold + oct(m, vec3f(2600.0), 0.000035, px) * cold;
        let gr = g.xyz * u.detail; n = normalize(n - (gr - n * dot(gr, n)));
        let mott = gnoise(m * 26.0 + 5.0); let mott2 = gnoise(m * vec3f(60.0, 130.0, 130.0) + 9.0);
        // fine temperature structure: skin tears into darker flakes as it freezes
        let hotSkin = smoothstep(1418.0, 1330.0, T) * smoothstep(640.0, 900.0, T); let ms = m * u.skinScale; let flake = gnoise(ms * vec3f(20.0, 58.0, 58.0) + 1.2 * vec3f(mott, mott2, mott) + 13.0) + 0.5 * gnoise(ms * vec3f(8.0, 13.0, 13.0) + 71.0) + 0.3 * mott2; let grow = mix(0.62, -0.75, smoothstep(1360.0, 1030.0, T)); T -= 300.0 * smoothstep(grow - 0.05, grow + 0.16, flake) * hotSkin; T += (45.0 * mott + 30.0 * gnoise(m * vec3f(9.0, 120.0, 120.0) + 33.0) + 60.0 * gnoise(m * vec3f(16.0, 34.0, 34.0) + 57.0)) * smoothstep(1421.0, 1385.0, T) * smoothstep(640.0, 900.0, T); // frozen flakes spread as the skin cools
        // seams between crust plates stay open to the interior while the skin is young
        let wv = m * vec3f(5.0, 7.0, 7.0) + 0.35 * vec3f(mott, mott2, -mott); let seam = smoothstep(0.050, 0.008, abs(gnoise(wv + 40.0))) * smoothstep(-0.05, 0.3, gnoise(m * 4.0 + 60.0)); T += u.seams * seam * max(1240.0 - T, 0.0) * smoothstep(620.0, 880.0, T) * 0.9;
        let cav = mix(0.30, 1.0, smoothstep(0.12, 0.62, relief));
        // short-range occlusion from the height map, where the probe grid is too coarse
        var occ = 0.0; let size = u.hi - u.lo; let mp = size.x / f32(textureDimensions(top).x); let ang = 2.39996 * f32(view.sub) + 6.2831853 * ign(in.pos.xy, 0u); for (var i = 0; i < 6; i++) { let a = ang + f32(i) * 1.0472; let r = mp * (2.5 + 14.0 * f32((i * 2) % 3) / 2.0); let o = vec2f(cos(a), sin(a)) * r; let h = textureSampleLevel(top, smp, (in.world.xz + o - u.lo.xz) / size.xz, 0.0).a; let slope = (h - in.world.y - dot(-n.xz / max(n.y, 0.3), o)) / r; occ += clamp(slope * 0.75, 0.0, 1.0); }
        let ao = cav * (1.0 - 0.78 * smoothstep(0.0, 0.85, occ / 6.0));
        let pr = probeAt(pSky, pLava, smp, u.lo, u.hi, in.world + n * size.y * 0.035); let inBox = all(in.world > u.lo + 0.02) && all(in.world < u.hi - 0.02); var sh = pr; if (!inBox) { sh = Probe(vec4f(0.0, 0.28, 0.0, 0.5), vec4f(0.0)); }
        let lavaTint = vec3f(1.0, 0.17, 0.018);
        // basalt glass: black body colour, silver-blue sheen from a thin vesicular film, rougher where flakes have spalled
        let spall = smoothstep(0.15, 0.45, gnoise(m * vec3f(34.0, 48.0, 48.0) + 21.0)) * cold; let rough = clamp(mix(0.34, 0.50, cold) + 0.12 * mott2 + 0.18 * spall, 0.22, 0.85) ; let alb = mix(vec3f(0.020, 0.019, 0.020), vec3f(0.036, 0.034, 0.034), spall) * (1.0 + 0.4 * mott);
        let nv = max(dot(n, v), 0.02); let R = reflect(-v, n); let f0 = mix(vec3f(0.050, 0.054, 0.062), vec3f(0.035), spall) * u.sheen * mix(0.45, 1.0, cold); let spec = envBRDF(f0, rough, nv);
        let skyIrr = dusk(normalize(n + vec3f(0.0, 0.35, 0.0)), 1.0) * shIrr(sh.sky, n) * 2.0; let skyRef = dusk(normalize(vec3f(R.x, abs(R.y) * 0.9 + 0.05, R.z)), rough * 0.75) * clamp(shDir(sh.sky, R) * 1.35, 0.0, 1.0);
        var c = (alb * skyIrr + spec * skyRef) * u.sky * ao; c += (alb * 1.6 * shIrr(sh.lava, n) + spec * 0.8 * shDir(sh.lava, R)) * lavaTint * ao;
        // twilight arch: a broad soft source low behind the flow, widened roughness stands in for its size
        let kl = u.keyDir; let kv = clamp(shDir(sh.sky, kl) * 1.5 - 0.15, 0.0, 1.0); c += u.key * kv * ao * ao * brdf(n, v, kl, alb, 0.0, clamp(rough + 0.10 + 0.25 * smoothstep(3.4, 6.0, dist), 0.3, 0.8)) * mix(1.7, 0.4, spall) * mix(1.0, 0.45, smoothstep(3.6, 6.5, dist));
        c += planck3(T) * u.glow * mix(0.82, 1.0, nv);
        let air = 1.0 - exp(-max(dist - 1.0, 0.0) * u.fog); c = mix(c, dusk(-v, 0.35) * 0.55 * u.sky, air);
        return vec4f(c, 1.0); }`;
    const depth = { format: depthFormat, write: true, compare: 'less' };
    this.top = gpu.raster({ label: 'crust-top', code: common, vs: 'vsTop', fs: 'fsTop', targets: ['rgba16float'], depth }); this.main = gpu.raster({ label: 'crust', code: common, vs: 'vs', fs: 'fs', targets: ['rgba16float'], depth });
  }
  /** groups: [{ verts, index, indexCount, rows, cols, count }] */
  drawTop(pass, groups, field, look) { for (const m of groups) { this.U.set({ lo: field.min, hi: field.max, rows: m.rows, cols: m.cols, first: 0, ...look }); this.top.drawIndexed(pass, { u: this.U, verts: m.verts }, m.index, m.indexCount, m.count); } }
  draw(pass, groups, field, view, look) { const s = this.gpu.samplers.linear; for (const m of groups) { this.U.set({ lo: field.min, hi: field.max, rows: m.rows, cols: m.cols, first: 0, ...look }); this.main.drawIndexed(pass, { u: this.U, verts: m.verts, view, pSky: field.sky, pLava: field.lava, smp: s, top: field.map }, m.index, m.indexCount, m.count); } }
}
