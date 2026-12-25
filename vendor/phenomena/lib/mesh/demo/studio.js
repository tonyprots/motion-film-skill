/** Demo renderer: vertex-pulled meshes in a studio. Area-light shadow maps; ambient, bounce and reflections are traced through a distance volume. */
import { M, V, halton } from '../../../core/math.js';
const K = 4, RECTS = 3;
export class Studio {
  constructor(gpu, { width, height, center = [0, 0.5, 0], radius = 2, shadowSize = 2048, rays = 4 }) {
    this.gpu = gpu; this.center = center; this.radius = radius; this.depth = gpu.texture({ size: [width, height], format: 'depth32float' }); this.shadow = gpu.texture({ size: [shadowSize, shadowSize, K], format: 'depth32float', array: true });
    this.U = gpu.uniforms('Studio', { light: `mat4x4f[${K}]`, lpos: `vec4f[${K}]`, rc: `vec4f[${RECTS}]`, ru: `vec4f[${RECTS}]`, rv: `vec4f[${RECTS}]`, rl: `vec4f[${RECTS}]`, albedo: 'vec4f[24]', surf: 'vec4f[24]', vlo: 'vec3f', vscale: 'f32', vhi: 'vec3f', floorY: 'f32', floorCol: 'vec3f', cellW: 'f32', ambient: 'f32', bounce: 'f32', time: 'f32', mode: 'u32' });
    this.LU = gpu.uniforms('LightU', { m: 'mat4x4f' });
    const vsShadow = this.LU.wgsl + `@group(0) @binding(0) var<uniform> l: LightU; @group(0) @binding(1) var<storage, read> positions: array<vec4f>;`;
    this.shadowIdx = gpu.raster({ label: 'shadow', fs: null, targets: [], depth: { bias: 2, slope: 2 }, code: vsShadow + `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return l.m * vec4f(positions[i].xyz, 1.0); }` });
    const code = this.U.wgsl + /* wgsl */`
      #include <view>
      #include <pbr>
      #include <noise>
      #include <color>
      @group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> s: Studio; @group(0) @binding(2) var<storage, read> positions: array<vec4f>; @group(0) @binding(3) var<storage, read> normals: array<vec4f>; @group(0) @binding(4) var<storage, read> indices: array<u32>;
      @group(0) @binding(5) var vol: texture_3d<f32>; @group(0) @binding(6) var smp: sampler; @group(0) @binding(7) var shadowTex: texture_depth_2d_array; @group(0) @binding(8) var cmp: sampler_comparison;
      struct VO { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) bary: vec3f, @location(3) @interpolate(flat) id: u32 };
      fn emitV(v: u32, bary: vec3f) -> VO { var o: VO; let q = positions[v]; o.p = q.xyz; o.n = normals[v].xyz; o.bary = bary; o.id = u32(q.w + 0.5); o.pos = view.viewProj * vec4f(q.xyz, 1.0); return o; }
      @vertex fn vs(@builtin(vertex_index) i: u32) -> VO { return emitV(i, vec3f(1.0)); }
      @vertex fn vsPull(@builtin(vertex_index) i: u32) -> VO { var b = vec3f(0.0); b[i % 3u] = 1.0; let v = indices[i]; if (s.surf[u32(positions[v].w + 0.5)].w < 0.0) { if (i % 6u < 3u) { b.y += 9.0; } else { b.z += 9.0; } } return emitV(v, b); } // negative wire width: quads, hide the diagonal
      @vertex fn vsFloor(@builtin(vertex_index) i: u32) -> VO { let c = array<vec2f, 6>(vec2f(-1.0), vec2f(-1.0, 1.0), vec2f(1.0), vec2f(-1.0), vec2f(1.0), vec2f(1.0, -1.0)); var o: VO; let q = c[i] * 40.0; o.p = vec3f(q.x, s.floorY, q.y); o.n = vec3f(0.0, 1.0, 0.0); o.bary = vec3f(1.0); o.id = 23u; o.pos = view.viewProj * vec4f(o.p, 1.0); return o; }
      fn volume(p: vec3f) -> f32 { return textureSampleLevel(vol, smp, (p - s.vlo) / (s.vhi - s.vlo), 0.0).r * s.vscale; }
      fn volNormal(p: vec3f) -> vec3f { let e = s.cellW; return normalize(vec3f(volume(p + vec3f(e, 0.0, 0.0)) - volume(p - vec3f(e, 0.0, 0.0)), volume(p + vec3f(0.0, e, 0.0)) - volume(p - vec3f(0.0, e, 0.0)), volume(p + vec3f(0.0, 0.0, e)) - volume(p - vec3f(0.0, 0.0, e))) + 1e-9); }
      // Distance to the first hit, or -1. Rays are clipped to the volume's box.
      fn trace(o: vec3f, d: vec3f, steps: i32) -> f32 { let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let a = (s.vlo + s.cellW * 0.6 - o) * inv; let b = (s.vhi - s.cellW * 0.6 - o) * inv; let mn = min(a, b); let mx = max(a, b); var t = max(max(mn.x, max(mn.y, mn.z)), 0.0); let end = min(mx.x, min(mx.y, mx.z)); if (t >= end) { return -1.0; }
        for (var i = 0; i < steps; i++) { let h = volume(o + d * t); if (h < s.cellW * 0.25) { return t; } t += max(h * 0.95, s.cellW * 0.3); if (t > end) { return -1.0; } } return -1.0; }
      fn rect(k: u32, o: vec3f, d: vec3f, npb: f32) -> vec3f { let u = s.ru[k].xyz; let v = s.rv[k].xyz; let n = normalize(cross(u, v)); let dn = dot(d, n); if (dn > -1e-4) { return vec3f(0.0); } let t = dot(s.rc[k].xyz - o, n) / dn; if (t <= 0.0) { return vec3f(0.0); } let q = o + d * t - s.rc[k].xyz; let c = abs(vec2f(dot(q, u) / dot(u, u), dot(q, v) / dot(v, v))); let m = smoothstep(vec2f(1.0), vec2f(0.88), c); let npl = ${K}.0 * t * t / (-dn * area(k)); return s.rl[k].rgb * m.x * m.y * npb / (npb + npl); }
      fn backdrop(d: vec3f) -> vec3f { let h = d.y; return mix(vec3f(0.021, 0.019, 0.018), vec3f(0.0035, 0.004, 0.005), smoothstep(-0.05, 0.42, h)) * (1.0 - 0.45 * smoothstep(0.1, 0.9, abs(d.x))); }
      fn env(o: vec3f, d: vec3f, npb: f32) -> vec3f { var c = mix(vec3f(0.035, 0.032, 0.03), vec3f(0.11, 0.12, 0.135), smoothstep(-0.2, 1.0, d.y)) * s.ambient; if (d.y < 0.0) { c = s.floorCol * 0.09 * s.ambient; } if (npb > 0.0) { for (var k = 0u; k < ${RECTS}u; k++) { c += rect(k, o, d, npb); } } return c; }
      fn area(k: u32) -> f32 { return 4.0 * length(cross(s.ru[k].xyz, s.rv[k].xyz)); }
      // Cheap shading of a secondary hit.
      fn hitShade(p: vec3f, col: vec3f) -> vec3f { let n = volNormal(p); let l = s.rc[0].xyz - p; let r2 = dot(l, l); let ld = l / sqrt(r2); let e = max(dot(n, ld), 0.0) * 4.0 * length(cross(s.ru[0].xyz, s.rv[0].xyz)) / r2 * 0.32; return col * s.bounce * (s.rl[0].rgb * e * 0.45 + 0.05 * s.ambient); }
      var<private> baryWidth: vec3f;
      struct Mat { alb: vec3f, rough: f32, metal: f32, n: vec3f };
      fn material(in: VO, n0: vec3f) -> Mat { var m: Mat; let id = min(in.id, 23u); m.alb = s.albedo[id].rgb; m.rough = s.surf[id].x; m.metal = s.surf[id].y; m.n = n0; let p = in.p;
        if (id == 23u) { m.alb = s.floorCol; let f = fbm(p * vec3f(3.0, 1.0, 3.0), 4); m.rough = clamp(0.6 + 0.2 * f, 0.35, 0.95); m.alb *= 1.0 + 0.25 * fbm(p * 11.0, 3); return m; }
        if (s.mode == 1u) { // field shot: glazed outside, bare iron-red clay where the lattice has been cut
          let p = in.p - vec3f(0.0, 0.74, 0.0); let q = p / vec3f(0.98, 0.8, 0.9); let depth = 1.0 - length(q); let cut = smoothstep(0.055, 0.12, depth + 0.018 * gnoise(p * 9.0)); let speck = smoothstep(0.62, 0.72, gnoise(p * 70.0)) * 0.6; let glaze = mix(vec3f(0.74, 0.70, 0.62), vec3f(0.50, 0.53, 0.47), smoothstep(-0.3, 0.5, fbm(p * 2.3, 4))) * (1.0 - speck);
          let clay = mix(vec3f(0.21, 0.075, 0.04), vec3f(0.36, 0.15, 0.08), 0.5 + fbm(p * 13.0, 4)); m.alb = mix(glaze, clay, cut); m.rough = mix(0.24 + 0.1 * fbm(p * 6.0, 3), 0.72, cut); let core = smoothstep(0.02, -0.01, length(p - vec3f(0.0, 0.02, 0.0)) - 0.31); m.alb = mix(m.alb, vec3f(0.78, 0.50, 0.24), core); m.metal = core; m.rough = mix(m.rough, 0.26, core);
          let g = gnoised(p * 46.0).xyz * 0.018 * cut + gnoised(p * 7.0).xyz * 0.012 * (1.0 - core); m.n = normalize(n0 - (g - n0 * dot(g, n0))); return m; }
        let tex = s.surf[id].z; let f = fbm(p * 8.0, 4); m.rough = clamp(m.rough + tex * 0.35 * f, 0.08, 1.0); m.alb *= 1.0 + tex * 0.45 * fbm(p * 19.0, 4); let g = gnoised(p * 55.0).xyz * 0.035 * tex; m.n = normalize(n0 - (g - n0 * dot(g, n0)));
        if (s.surf[id].w != 0.0) { let fw = baryWidth; let w = abs(s.surf[id].w); let e = smoothstep(fw * (w - 0.6), fw * (w + 0.6), in.bary); let line = 1.0 - min(e.x, min(e.y, e.z)); m.alb = mix(m.alb, vec3f(0.018, 0.017, 0.016), line * 0.9); m.rough = mix(m.rough, 0.7, line); } return m; }
      // Light and VNDF sampling combined with the balance heuristic (Veach 1995), so any roughness and light size stays clean. nl/nb = samples per technique.
      fn pdfB(n: vec3f, v: vec3f, l: vec3f, a: f32) -> f32 { let h = normalize(v + l); let nv = max(dot(n, v), 0.02); return smithG1(nv, a) * dGGX(max(dot(n, h), 0.0), a) / (4.0 * nv); }
      fn direct(n: vec3f, v: vec3f, l: vec3f, f0: vec3f, a: f32, kd: vec3f, pl: f32, nl: f32, nb: f32) -> vec3f { let h = normalize(v + l); let c = max(dot(n, l), 0.0); let sp = fresnelSchlick(max(dot(v, h), 0.0), f0) * dGGX(max(dot(n, h), 0.0), a) * vSmith(max(dot(n, v), 1e-3), c, a); return (kd / PI + sp * (nl * pl) / (nl * pl + nb * pdfB(n, v, l, a))) * c; }
      fn shade(in: VO, front: bool) -> vec4f {
        var rs = seedPixel(vec2u(in.pos.xy), view.seed); let v = normalize(view.eye - in.p); var ng = normalize(in.n); if (in.id != 23u && dot(ng, v) < 0.0) { ng = normalize(ng - v * dot(ng, v) * 1.02); } let m = material(in, ng); let n = m.n; let p = in.p; let f0 = mix(vec3f(0.04), m.alb, m.metal); let nv = max(dot(n, v), 1e-3); let F = fresnelSchlick(nv, f0); let kd = (1.0 - m.metal) * (1.0 - F) * m.alb;
        var c = vec3f(0.0); let o = p + ng * s.cellW * 1.4; let a = max(m.rough * m.rough, 0.004); let sr = select(${Math.max(1, rays >> 1)}, ${rays * 2}, m.rough < 0.4); let nb = f32(sr);
        for (var k = 0; k < ${K}; k++) { let l = s.lpos[k].xyz - p; let r2 = dot(l, l); let ld = l / sqrt(r2); let nl = dot(n, ld); let g = max(-dot(ld, normalize(cross(s.ru[0].xyz, s.rv[0].xyz))), 0.0) * area(0u) / r2; if (g <= 0.0 || nl <= 0.0 || dot(ng, ld) <= 0.0) { continue; }
          let q = s.light[k] * vec4f(p + ng * (0.005 + 0.011 * (1.0 - nl)), 1.0); let uv = q.xy / q.w * vec2f(0.5, -0.5) + 0.5; var sh = 0.0; let ph = TAU * rand(&rs); let R = 7.0 / f32(textureDimensions(shadowTex).x); for (var j = 0; j < 4; j++) { let b = ph + f32(j) * 1.5708; sh += textureSampleCompareLevel(shadowTex, cmp, uv + vec2f(cos(b), sin(b)) * R * (0.25 + 0.25 * f32(j)), k, q.z / q.w - 0.0001) * 0.25; }
          c += direct(n, v, ld, f0, a, kd, 1.0 / g, ${K}.0, nb) * s.rl[0].rgb * g * sh / f32(${K}); }
        for (var k = 1u; k < ${RECTS}u; k++) { for (var j = 0; j < ${K}; j++) { let r = rand2(&rs); let l = s.rc[k].xyz + s.ru[k].xyz * (r.x * 2.0 - 1.0) + s.rv[k].xyz * ((f32(j) + r.y) * ${2 / K} - 1.0) - p; let r2 = dot(l, l); let ld = l / sqrt(r2); let g = max(-dot(ld, normalize(cross(s.ru[k].xyz, s.rv[k].xyz))), 0.0) * area(k) / r2; if (g <= 0.0 || dot(n, ld) <= 0.0 || dot(ng, ld) <= 0.0) { continue; } if (trace(o, ld, 32) >= 0.0) { continue; } c += direct(n, v, ld, f0, a, kd, 1.0 / g, ${K}.0, nb) * s.rl[k].rgb * g / f32(${K}); } }
        let lim = ${rays}; for (var j = 0; j < lim; j++) { let d = cosineDir(n, rand2(&rs)); let t = trace(o, d, 26); var e: vec3f; if (t >= 0.0) { e = hitShade(o + d * t, mix(m.alb, vec3f(0.35), 0.5)); } else { e = env(p, d, 0.0); if (d.y < 0.0 && in.id != 23u) { e += s.floorCol * s.bounce * 0.35; } } c += kd * e / f32(lim); }
        let B = onb(n); let ve = transpose(B) * v;
        for (var j = 0; j < sr; j++) { let h = sampleVNDF(vec3f(ve.xy, max(ve.z, 0.02)), a, rand2(&rs)); let d = B * reflect(-ve, h); if (dot(d, ng) <= 0.0) { continue; } let fr = fresnelSchlick(max(dot(ve, h), 0.0), f0) * smithG1(max(dot(d, n), 1e-3), a); let t = trace(o, d, 40); var e: vec3f; if (t >= 0.0) { e = hitShade(o + d * t, vec3f(0.55, 0.5, 0.45)); } else { e = env(p, d, nb * pdfB(n, v, d, a)); } c += min(fr * e, vec3f(12.0)) / f32(sr); }
        if (in.id == 23u) { let w = smoothstep(1.8, 7.5, length(p.xz - vec2f(0.0, 1.2))); c = mix(c, backdrop(-v), w); } return vec4f(c, 1.0); }
      @fragment fn fs(in: VO, @builtin(front_facing) front: bool) -> @location(0) vec4f { baryWidth = fwidth(in.bary); return shade(in, front); }
      @fragment fn fsBack(@builtin(position) q: vec4f) -> @location(0) vec4f { let r = cameraRay(view, q.xy / view.resolution, vec2f(0.5)); return vec4f(backdrop(r.d), 1.0); }
      @vertex fn vsBack(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 1.0, 1.0); }`;
    const base = { targets: ['rgba16float'], code }; this.drawIdx = gpu.raster({ ...base, label: 'mesh', cull: 'back', depth: true }); this.drawPull = gpu.raster({ ...base, label: 'meshPulled', vs: 'vsPull', cull: 'back', depth: true }); this.drawFloor = gpu.raster({ ...base, label: 'floor', vs: 'vsFloor', depth: true }); this.back = gpu.raster({ ...base, label: 'backdrop', vs: 'vsBack', fs: 'fsBack', depth: { write: false, compare: 'always' } });
  }
  /** rects: [{center, u, v, radiance}] — the first is the shadow-casting key. volume: {texture, min, max, cell, scale}. */
  render({ target, view, sub, subCount, mesh, pulled, volume, rects, materials = [], floor = [0.12, 0.11, 0.1], floorY = 0, ambient = 1, bounce = 1, mode = 0, time = 0 }) {
    const g = this.gpu, k = rects[0], pts = [], mats = []; for (let i = 0; i < K; i++) { const j = sub * K + i + 1, a = halton(j, 2) * 2 - 1, b = halton(j, 3) * 2 - 1, p = V.mad(V.mad(k.center, k.u, a), k.v, b), d = V.dist(p, this.center), fov = 2 * Math.asin(Math.min(0.95, this.radius / d)); pts.push([...p, 1]); mats.push(Array.from(M.mul(M.perspective(fov, 1, Math.max(0.05, d - this.radius), d + this.radius), M.lookAt(p, this.center)))); }
    for (let i = 0; i < K; i++) { this.LU.set({ m: mats[i] }); const p = g.pass(null, { depth: this.shadow.view({ layer: i }) }); const b = { l: this.LU, positions: mesh.positions }; mesh.draw(p, this.shadowIdx, b); p.end(); }
    const pad = (x, w = 0) => [...x, w]; const fill = (f) => Array.from({ length: 24 }, (_, i) => f(materials[i] || { albedo: [0.5, 0.5, 0.5], rough: 0.5 }));
    this.U.set({ light: mats, lpos: pts, rc: rects.map((r) => pad(r.center)), ru: rects.map((r) => pad(r.u)), rv: rects.map((r) => pad(r.v)), rl: rects.map((r) => pad(r.radiance)), albedo: fill((m) => pad(m.albedo)), surf: fill((m) => [m.rough, m.metal || 0, m.texture || 0, m.wire || 0]), vlo: volume.min, vhi: volume.max, vscale: volume.scale || 1, cellW: volume.cell, floorCol: floor, floorY, ambient, bounce, mode, time });
    const b = { view, s: this.U, vol: volume.texture, smp: g.samplers.linear, shadowTex: this.shadow, cmp: g.samplers.shadow }, p = g.pass(target, { clear: [0, 0, 0, 1], depth: this.depth }); this.back.draw(p, b, 3); pulled ? mesh.drawPulled(p, this.drawPull, b) : mesh.draw(p, this.drawIdx, b); this.drawFloor.draw(p, { ...b, positions: mesh.positions, normals: mesh.normals, indices: mesh.indices }, 6); p.end();
  }
  destroy() { this.depth.destroy(); this.shadow.destroy(); this.U.destroy(); this.LU.destroy(); }
}
