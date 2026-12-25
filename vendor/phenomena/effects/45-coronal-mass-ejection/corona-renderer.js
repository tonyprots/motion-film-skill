/**
 * corona-renderer.js: optically thin EUV rendering of field lines, condensations, coronal gas and the solar surface.
 * Emission is summed in three channels (171 A gold, 304 A amber, hot flare plasma), attenuated by cool matter in front, then mapped to colour.
 */
import { P } from './solar-field.js';
import { surfaceWGSL } from './sun-surface.js';
import { FP } from './draped-front.js';
const fsq = /* wgsl */`struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn { var o: FsIn; let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); o.pos = vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0); o.uv = p; return o; }`;
const ray = /* wgsl */`
fn rayDir(uv: vec2f) -> vec3f { let q = view.invViewProj * vec4f((uv * 2.0 - 1.0) * vec2f(1.0, -1.0), 1.0, 1.0); return normalize(q.xyz / q.w - view.eye); }
fn sphere(o: vec3f, d: vec3f, r: f32) -> vec2f { let b = dot(o, d); let q = o - d * b; let h = r * r - dot(q, q); if (h < 0.0) { return vec2f(1e9, -1e9); } let s = sqrt(h); return vec2f(-b - s, -b + s); }`;
const veil = /* wgsl */`
@group(0) @binding(9) var veilTex: texture_2d<f32>;
fn veil(px: vec2f, dist: f32) -> f32 { let v = textureLoad(veilTex, vec2i(px), 0); let m = v.y / max(v.x, 1e-4); return mix(1.0, exp(-v.x), smoothstep(m - 0.02, m + 0.01, dist) * step(1e-3, v.x)); }`;
const FMT = 'rgba16float', ADD = { format: FMT, blend: 'add' };
export class CoronaRenderer {
  constructor(gpu, { width, height, carpet = 60000, volumeSteps = 56, volumeScale = 0.5 }) {
    this.gpu = gpu; this.carpet = carpet; const tex = (label, s = 1, format = FMT) => gpu.texture({ label, size: [Math.ceil(width * s), Math.ceil(height * s)], format });
    this.sum = tex('emission'); this.depth = tex('depth', 1, 'depth32float'); this.veilT = tex('veil'); this.beadE = tex('bead-emission'); this.vol = tex('volume', volumeScale);
    const U = this.U = gpu.uniforms('Look', { gasCenter: 'vec3f', gasSize: 'f32', tone: 'f32', time: 'f32', loops: 'f32', hot: 'f32', surface: 'f32', core: 'f32', front: 'f32', corona: 'f32', streamers: 'f32', carpet: 'f32', width: 'f32', gasOn: 'f32', ropeLines: 'f32', prominence: 'f32', steps: 'i32' }, { steps: volumeSteps });
    const head = `#include <view>\n#include <noise>\n${U.wgsl}\n@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: Look;`;
    /* camera-facing ribbon vertex, never thinner than a pixel; brightness is conserved */
    const ribbon = /* wgsl */`
      struct Rib { p: vec3f, gain: f32 }
      fn ribbon(p: vec3f, tg: vec3f, side: f32, w: f32) -> Rib { let to = view.eye - p; let d = length(to); let v = to / d; let c = cross(tg, v); let s = length(c); let px = d * 2.0 * view.tanHalfFov / view.resolution.y; let wd = max(w, px * 0.8); return Rib(p + c / max(s, 1e-4) * side * wd, w / wd / max(s, 0.22)); }`;
    const VO = 'struct VO { @builtin(position) pos: vec4f, @location(0) x: f32, @location(1) e: vec3f, @location(2) dist: f32 };';
    this.strands = gpu.raster({ label: 'strands', targets: [ADD], topology: 'triangle-strip', depth: { write: false }, code: head + VO + ribbon + veil + /* wgsl */`
      @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> goal: array<vec4f>; @group(0) @binding(4) var<storage, read> state: array<vec4f>; @group(0) @binding(5) var<storage, read> props: array<vec4f>;
      @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) l: u32) -> VO { var o: VO; let i = vi / 2u; let k = l * ${P}u + i; let p = pos[k].xyz; let a = pos[k - min(i, 1u)].xyz; let b = pos[k + min(${P - 1}u - i, 1u)].xyz; let tg = normalize(b - a + 1e-7); let kink = select(1.0, smoothstep(0.55, 0.93, dot(normalize(p - a + 1e-9), normalize(b - p + 1e-9))), i > 0u && i < ${P - 1}u);
        let st = state[l]; let pr = props[l]; let h = max(length(p) - 1.0, 0.0); let s = pos[k].w; let rope = pr.w > 0.5; let open = 1.0 - st.w;
        let r = ribbon(p, tg, f32(vi & 1u) * 2.0 - 1.0, pr.z * u.width * (1.0 + 2.5 * min(h, 0.6)));
        let endK = l * ${P}u + ${P - 1}u; let settle = exp(-14.0 * distance(pos[endK].xyz, goal[endK].xyz) * st.w);
        var tex = 0.45 + 1.1 * smoothstep(-0.55, 0.75, gnoise(vec3f(s * 9.0 / pr.y * 0.1 + s * 5.0 - u.time * 0.5, pr.x * 91.0, f32(l) * 7.77)));
        let clock = max(st.z, 0.0); let hyd = exp(-h / pr.y);
        let tidy = mix(1.0, smoothstep(3.0, 1.3, st.y), st.w); var gold = pr.x * tidy * hyd * (0.55 + 1.6 * exp(-h / 0.011)) * tex * mix(1.0, 0.42 * exp(-h / 0.3), open) * select(1.0, 0.10, pr.w > 0.1 && pr.w < 0.5); var hot = pr.x * st.x * st.w * smoothstep(1.3, 0.5, st.y) * (0.7 + exp(-h / 0.02)) * tex * 3.0;
        gold *= 1.0 + min(u.hot, 1.0) * select(2.0, 13.0, pr.w > 0.1) * smoothstep(0.4, 2.2, clock) * exp(-clock * 0.1) * step(st.z, 90.0) * st.w;
        if (rope) { let x = f32(i) / ${P - 1}.0; gold = pr.x * u.ropeLines * tex / (1.0 + 2.0 * h); hot = gold * 0.4; } else { gold *= settle * u.loops; hot *= settle * u.hot; }
        o.pos = view.viewProj * vec4f(r.p, 1.0); o.x = f32(vi & 1u) * 2.0 - 1.0; o.e = vec3f(gold, 0.0, hot) * r.gain * kink; o.dist = distance(p, view.eye); if (length(p) < 0.9985) { o.e = vec3f(0.0); } return o; }
      @fragment fn fs(o: VO) -> @location(0) vec4f { let g = exp(-o.x * o.x * 3.2) - 0.04; return vec4f(o.e * g * veil(o.pos.xy, o.dist), 0.0); }` });
    /* loops draped over the shock: the leading edge of the eruption */
    this.draped = gpu.raster({ label: 'draped-front', targets: [ADD], topology: 'triangle-strip', depth: { write: false }, code: head + VO + ribbon + veil + /* wgsl */`
      @group(0) @binding(2) var<storage, read> front: array<vec4f>;
      @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) l: u32) -> VO { var o: VO; let i = vi / 2u; let k = l * ${FP}u + i; let c = front[k]; let tg = normalize(front[k + min(${FP - 1}u - i, 1u)].xyz - front[k - min(i, 1u)].xyz + 1e-7); let r = ribbon(c.xyz, tg, f32(vi & 1u) * 2.0 - 1.0, 0.0012 * u.width);
        let e = 0.085 * u.front * c.w * pow(max(length(c.xyz), 1.0), -0.45); o.pos = view.viewProj * vec4f(r.p, 1.0); o.x = f32(vi & 1u) * 2.0 - 1.0; o.e = vec3f(1.0, 0.12, 0.1) * e * r.gain; o.dist = distance(c.xyz, view.eye); return o; }
      @fragment fn fs(o: VO) -> @location(0) vec4f { return vec4f(o.e * (exp(-o.x * o.x * 3.2) - 0.04) * veil(o.pos.xy, o.dist), 0.0); }` });
    /* spicules and the magnetic carpet: tiny curved fibres rooted all over the surface */
    this.carpetP = gpu.raster({ label: 'carpet', targets: [ADD], topology: 'triangle-strip', depth: { write: false }, code: head + VO + ribbon + veil + /* wgsl */`
      @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) l: u32) -> VO { var o: VO; let h1 = hash33(vec3i(i32(l), 3, 1)); let h2 = hash33(vec3i(i32(l), 5, 2)); let h3 = hash33(vec3i(i32(l), 8, 3));
        let near = (l & 3u) != 0u; let z = 1.0 - h1.x * select(1.0, 0.16, near); let a = 6.2831853 * h1.y; let rr = sqrt(max(1.0 - z * z, 0.0)); var n = vec3f(rr * cos(a), z, rr * sin(a)); if (!near && h1.z > 0.5) { n.y = -n.y; }
        let knot = gnoise(n * 27.0) + 0.5 * gnoise(n * 63.0); let side = normalize(cross(n, h2 - 0.5 + 0.001)); let life = u.time * (0.16 + 0.2 * h2.x) + h2.y; let ph = fract(life); let grow = sin(3.14159 * ph);
        let len = (0.006 + 0.020 * h3.x * h3.x) * (0.35 + 0.65 * grow) * (1.0 + 0.7 * knot); let q = f32(vi / 2u) / 6.0; let lean = 0.35 + 0.9 * h3.y; let p = n * (1.0 + len * q * (1.0 - 0.25 * q * lean)) + side * len * lean * q * q;
        let tg = normalize(n * (1.0 - 0.5 * q * lean) + side * 2.0 * lean * q); let r = ribbon(p, tg, f32(vi & 1u) * 2.0 - 1.0, 0.00055 * (1.0 - 0.6 * q));
        let e = u.carpet * grow * (0.35 + 1.3 * smoothstep(-0.1, 0.8, knot)) * exp(-q * 2.2) * (0.3 + 1.4 * h2.z * h2.z); o.pos = view.viewProj * vec4f(r.p, 1.0); o.x = f32(vi & 1u) * 2.0 - 1.0; o.e = vec3f(0.35, 1.0, 0.0) * e * r.gain; o.dist = distance(p, view.eye); return o; }
      @fragment fn fs(o: VO) -> @location(0) vec4f { return vec4f(o.e * (exp(-o.x * o.x * 3.2) - 0.04) * veil(o.pos.xy, o.dist), 0.0); }` });
    /* condensations: streaks that follow their field line; drawn once as opacity and once as emission */
    this.beads = gpu.raster({ label: 'beads', targets: [ADD, ADD], topology: 'triangle-strip', depth: { write: false }, code: head + ribbon + /* wgsl */`
      struct Bead { line: f32, s: f32, v: f32, age: f32, amp: f32, len: f32, rnd: f32, mode: f32 }
      struct BO { @builtin(position) pos: vec4f, @location(0) x: vec2f, @location(1) e: vec4f, @location(2) dist: f32 }; struct Out { @location(0) veil: vec4f, @location(1) e: vec4f };
      @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> beads: array<Bead>; @group(0) @binding(4) var<storage, read> state: array<vec4f>; @group(0) @binding(5) var<storage, read> free: array<vec4f>;
      fn on(line: u32, x: f32) -> vec3f { let q = clamp(x, 0.0, 1.0) * ${P - 1}.0; let i = min(u32(q), ${P - 2}u); let f = q - f32(i); let k = line * ${P}u; let a = pos[k + max(i, 1u) - 1u].xyz; let b = pos[k + i].xyz; let c = pos[k + i + 1u].xyz; let d = pos[k + min(i + 2u, ${P - 1}u)].xyz; return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a))); }
      @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) k: u32) -> BO { var o: BO; let b = beads[k]; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); if (b.s <= 0.0 || b.s >= 1.0 || b.age < 0.0) { return o; }
        let line = u32(b.line); let L = max(state[line].y, 0.01); let q = f32(vi / 2u) / 7.0 * 2.0 - 1.0; let rain = b.mode > 0.5; let hl = select(b.len, b.len * (0.6 + min(abs(b.v) * 9.0, 4.0)), rain) / L; let x = b.s + q * hl; var e = b.amp * select(u.prominence, 1.0, rain); var p = on(line, x); var tg = normalize(on(line, x + 0.004) - on(line, x - 0.004) + 1e-7); let fr = free[2u * k]; if (!rain && fr.w > 0.5) { let v = free[2u * k + 1u].xyz; e *= 0.5; tg = normalize(v + 1e-6); p = fr.xyz + tg * q * b.len * (0.8 + 3.0 * min(length(v) * 2.0, 1.5)); }
        let w = select(0.0008 + 0.0011 * b.rnd * b.rnd, 0.0004 + 0.0004 * b.rnd, rain) * (1.0 + select(1.6, 0.0, rain) * min(length(p) - 1.0, 0.8)); let r = ribbon(p, tg, f32(vi & 1u) * 2.0 - 1.0, w); let h = length(p) - 1.0;
        let thin = select(1.0 / (1.0 + 1.3 * max(h - 0.05, 0.0)), 1.0, rain); e *= thin * smoothstep(0.0, 0.25, b.age + select(1.0, 0.0, rain));
        o.pos = view.viewProj * vec4f(r.p, 1.0); o.x = vec2f(f32(vi & 1u) * 2.0 - 1.0, q * select(1.0, sign(b.v + 1e-6), rain)); o.dist = distance(p, view.eye); let glow = select(0.0, 0.8 * exp(-h / 0.006), rain); o.e = vec4f(vec3f(0.10 + glow, 1.0 + glow, 0.0) * mix(0.25, 2.2, fract(b.rnd * 7.31)), select(0.85, 0.5, rain)) * e * r.gain * u.core; return o; }
      @fragment fn fs(o: BO) -> Out { let along = select(exp(-o.x.y * o.x.y * 2.6) - 0.074, 0.0, abs(o.x.y) >= 1.0); let g = max(exp(-o.x.x * o.x.x * 2.6) - 0.074, 0.0) * along * 1.15; return Out(vec4f(o.e.w * g, o.e.w * g * o.dist, 0.0, 0.0), vec4f(o.e.xyz * g, 0.0)); }` });
    this.volume = gpu.screen({ label: 'corona-volume', targets: [FMT], code: head + ray + /* wgsl */`
      @group(0) @binding(2) var gas: texture_3d<f32>; @group(0) @binding(3) var smp: sampler;
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { let d = rayDir(in.uv); let o = view.eye; let far = max(1.9, select(1.0, 1.0 + u.gasSize, u.gasOn > 0.5)); let b = sphere(o, d, far); if (b.y < 0.0) { return vec4f(0.0); } let s = sphere(o, d, 1.0); var t0 = max(b.x, 0.0); var t1 = b.y; if (s.x > 0.0 && s.x < 1e8) { t1 = s.x; }
        // uniform samples, centred on the closest approach where the corona is densest
        let tc = clamp(-dot(o, d), t0, t1); var e = vec3f(0.0); let n = f32(u.steps); let j = ign(in.pos.xy, view.seed); let la = tc - t0; let lb = t1 - tc; 
        for (var i = 0; i < u.steps; i++) { let x = (f32(i) + j) / n * 2.0 - 1.0; let l = select(lb, la, x < 0.0); let t = tc + sign(x) * x * x * l; let dt = 2.0 * abs(x) * l * 2.0 / n; let p = o + d * t; let r = length(p); let h = r - 1.0; if (h < 0.0) { continue; } let dir = p / r;
          let st = 0.55 + 0.9 * smoothstep(-0.35, 0.6, gnoise(dir * 3.3 + 3.0) + 0.45 * gnoise(dir * 11.0) + 0.2 * gnoise(dir * 37.0)); let sheet = smoothstep(0.0, 0.75, gnoise(dir * vec3f(2.3, 3.1, 2.3) + 8.0) + 0.35 * gnoise(dir * 9.0 + 1.0)) * (0.7 + 0.6 * gnoise(dir * 31.0)); var q = 1.0; var extra = 0.0; var cavity = 1.0;
          if (u.gasOn > 0.5) { let vox = 1.0 / f32(textureDimensions(gas).x); let g = (p - u.gasCenter) / u.gasSize + 0.5 + (hash33(vec3i(vec2i(in.pos.xy), i * 64 + i32(view.seed & 63u))) - 0.5) * vox * 1.4; if (all(g > vec3f(0.01)) && all(g < vec3f(0.99))) { let v = textureSampleLevel(gas, smp, g, 0.0); let od = normalize(p - vec3f(0.0, 1.0, 0.0)); let ahead = textureSampleLevel(gas, smp, g + od * vox * 2.5, 0.0).x; let rim = max(v.x - max(ahead, 1.0), 0.0);
            // only a breath of gas between the draped loops, thinner in some sectors than in others
            let cover = 0.12 + smoothstep(-0.35, 0.8, gnoise(od * 2.1 + 11.0) + 0.5 * gnoise(od * 5.0)); extra = (0.9 * rim * rim + 0.035 * max(v.x - 1.05, 0.0)) * cover * pow(r, -1.0); cavity = clamp(v.x, 0.05, 1.0); q = min(v.x * v.x, 3.0); } }
          let base = u.corona * (1.15 * exp(-h / 0.045) + 0.17 * exp(-h / 0.22)) * st * cavity * q + u.streamers * sheet * pow(r, -4.5) * cavity * q; e += vec3f(base + u.front * extra, base * 0.22 + u.front * extra * 0.1, u.front * extra * 0.12) * dt; }
        return vec4f(e, 1.0); }` });
    this.surface = gpu.raster({ label: 'sun-surface', targets: [FMT], depth: { compare: 'always' }, code: head + fsq + ray + veil + /* wgsl */`
      @group(0) @binding(2) var surfCube: texture_cube<f32>; @group(0) @binding(3) var surfPatch: texture_2d<f32>; @group(0) @binding(4) var smp: sampler; @group(0) @binding(5) var gas: texture_3d<f32>;
      ${surfaceWGSL}
      struct O { @location(0) c: vec4f, @builtin(frag_depth) z: f32 };
      @fragment fn fs(in: FsIn) -> O { let d = rayDir(in.uv); let s = sphere(view.eye, d, 1.0); if (s.x < 0.0 || s.x > 1e8) { return O(vec4f(0.0), 1.0); } let n = normalize(view.eye + d * s.x); let mu = max(-dot(n, d), 0.0); let px = s.x * 2.0 * view.tanHalfFov / view.resolution.y / max(mu, 0.18);
        let m = sunMap(n, px); let b = abs(m.x); let ar = smoothstep(0.02, 0.16, b); let umbra = smoothstep(0.42, 0.8, b); let pen = smoothstep(0.2, 0.4, b) * (1.0 - umbra);
        let slow = gnoise(n * 9.0 + 2.0) * 0.5 + gnoise(n * 23.0 + vec3f(u.time * 0.05)) * 0.35; let fib = 0.5 + 0.5 * tanh(m.y * 1.7); let coarse = 0.5 + 0.5 * tanh(m.w * 1.6);
        // granulation: cells that are only visible up close
        let gk = smoothstep(0.0011, 0.0003, px); var gr = 0.0; if (gk > 0.0) { let w = worley(n * 620.0 + vec3f(0.0, u.time * 0.15, 0.0)); gr = (smoothstep(0.0, 0.35, w.y - w.x) - 0.6) * gk; }
        let boil = gnoise(n * 150.0 + vec3f(0.0, u.time * 0.35, 0.0)); let net = max(m.z, 0.0);
        var q = 0.03 + 0.26 * pow(fib, 2.6) * (0.35 + coarse) + 0.13 * pow(coarse, 3.0) + 0.42 * net * net * (0.4 + fib); q *= 1.0 + 0.55 * slow + 0.3 * boil + 0.35 * gr;
        let moss = ar * (0.25 + 1.5 * pow(fib, 2.5) * (0.5 + coarse) + 0.5 * max(boil, 0.0)); q = mix(q + moss * 0.8, 0.10 + 0.42 * pow(fib, 1.6), pen) ; q = mix(q, 0.018 + 0.03 * fib, umbra);
        var wave = 0.0; if (u.gasOn > 0.5) { let g = (n * 1.03 - u.gasCenter) / u.gasSize + 0.5; if (all(g > vec3f(0.02)) && all(g < vec3f(0.98))) { wave = clamp(textureSampleLevel(gas, smp, g, 0.0).x - 1.0, -0.6, 2.0); } }
        q *= 1.0 + 1.6 * wave; let limb = 0.62 + 0.55 / (mu + 0.42); let e = vec3f(q * 0.75 + max(wave, 0.0) * 0.05, q * 0.6, 0.0) * limb * u.surface; let c = view.viewProj * vec4f(view.eye + d * s.x, 1.0); return O(vec4f(e * veil(in.pos.xy, s.x), 1.0), c.z / c.w); }` });
    this.join = gpu.screen({ label: 'volume-add', targets: [ADD], code: veil + `@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @fragment fn fs(in: FsIn) -> @location(0) vec4f { let v = veil(in.pos.xy, 1e6); return vec4f(textureSampleLevel(src, smp, in.uv, 0.0).rgb * mix(1.0, v, 0.6), 0.0); }` });
    this.prime = gpu.raster({ label: 'sphere-depth', targets: [FMT, FMT], depth: { compare: 'always' }, code: `#include <view>\n@group(0) @binding(0) var<uniform> view: View;` + fsq + ray + `struct O { @location(0) a: vec4f, @location(1) b: vec4f, @builtin(frag_depth) z: f32 }; @fragment fn fs(in: FsIn) -> O { let d = rayDir(in.uv); let s = sphere(view.eye, d, 1.0); if (s.x < 0.0 || s.x > 1e8) { return O(vec4f(0.0), vec4f(0.0), 1.0); } let c = view.viewProj * vec4f(view.eye + d * s.x, 1.0); return O(vec4f(0.0), vec4f(0.0), c.z / c.w); }` });
    this.addBeads = gpu.screen({ label: 'bead-add', targets: [ADD], code: `@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var veilTex: texture_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { let t = textureLoad(veilTex, vec2i(in.pos.xy), 0).x; return vec4f(textureLoad(src, vec2i(in.pos.xy), 0).rgb * (1.0 - exp(-t)) / max(t, 1e-3) * mix(1.0, 0.3, smoothstep(0.8, 6.0, t)), 0.0); /* thick clumps absorb their own light */ }` });
    this.grade = gpu.screen({ label: 'euv-colour', targets: [FMT], code: `#include <color>\n${U.wgsl}` + /* wgsl */`
      @group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var<uniform> u: Look;
      // gentle log response per channel (EUV images span > 4 decades), then a colour that bleaches with intensity
      fn resp(x: f32) -> f32 { return log(1.0 + x * u.tone) / u.tone; }
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { let e = textureLoad(src, vec2i(in.pos.xy), 0).rgb; let a = resp(e.x); let b = resp(e.y); let h = resp(e.z);
        let gold = mix(vec3f(1.0, 0.36, 0.045), vec3f(1.0, 0.60, 0.19), smoothstep(0.05, 1.1, a)); let amber = mix(vec3f(0.85, 0.115, 0.012), vec3f(1.0, 0.33, 0.07), smoothstep(0.05, 0.9, b)); return vec4f(a * gold + b * amber + h * vec3f(1.0, 0.62, 0.25), 1.0); }` });
  }
  /** scene: { lines, props, beads: [FieldBeads], surface: SunSurface, gas: SheathGas, front?: DrapedFront, look } */
  render(target, view, { lines, props, beads, surface, gas, front, look }) {
    const g = this.gpu, smp = g.samplers.linear; this.U.set({ ...look, gasCenter: gas.center, gasSize: gas.size }); const c = { view, u: this.U, smp, veilTex: this.veilT, gas: gas.tex };
    // 1. sphere depth + opacity and emission of cool matter, 2. coronal gas, 3. surface, fibres and strands seen through the veil, 4. colour
    let p = g.pass([this.veilT, this.beadE], { depth: this.depth }); this.prime.draw(p, c, 3);
    for (const b of beads) this.beads.draw(p, { ...c, pos: lines.pos, state: lines.state, beads: b.buffer, free: b.free }, 16, b.count); p.end();
    this.volume.full(c, this.vol);
    p = g.pass(this.sum, { depth: this.depth }); this.surface.draw(p, { ...c, surfCube: surface.cube, surfPatch: surface.patch }, 3); this.carpetP.draw(p, c, 14, this.carpet);
    this.strands.draw(p, { ...c, pos: lines.pos, goal: lines.goal, state: lines.state, props }, P * 2, lines.count); if (front && look.front > 0) this.draped.draw(p, { ...c, front: front.pos }, FP * 2, front.count); p.end();
    this.join.full({ src: this.vol, smp, veilTex: this.veilT }, this.sum, { load: true });
    this.addBeads.full({ src: this.beadE, veilTex: this.veilT }, this.sum, { load: true }); this.grade.full({ src: this.sum, u: this.U }, target);
  }
  destroy() { for (const t of [this.sum, this.depth, this.veilT, this.vol, this.beadE, this.U]) t.destroy(); }
}
