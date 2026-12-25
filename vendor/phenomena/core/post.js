/**
 * core/post.js — cinematic finishing: energy-conserving bloom, halation, anamorphic streaks, filmic tone mapping (AgX/ACES/neutral),
 * colour grade, vignette, chromatic aberration, grain. Input: linear HDR texture. Output: any 8-bit display texture. Standalone (needs only core/gpu.js).
 */
export const POST_DEFAULTS = {
  exposure: 0,          // stops
  bloom: 0.03,          // 0..1 fraction of energy scattered
  bloomRadius: 0.55,    // 0..1 how much weight goes to the widest lobes
  halation: 0.0,        // red-orange film halation around highlights
  streak: 0.0,          // anamorphic horizontal streak
  streakTint: [0.45, 0.65, 1.0],
  tonemap: 'agx',       // 'agx' | 'aces' | 'neutral' | 'linear'
  contrast: 1.0, saturation: 1.0, temperature: 0, tint: 0, // temperature/tint in about -1..1
  lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1],       // after tone mapping, display-referred
  vignette: 0.25, ca: 0.0015, grain: 0.018, sharpen: 0.0,
};
const LEVELS = 8;
export class Post {
  constructor(gpu, width, height, outFormat = 'rgba8unorm') {
    this.gpu = gpu; this.width = width; this.height = height;
    const h = { targets: ['rgba16float'] }, B = '@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var<uniform> b: BU;';
    this.bu = gpu.uniforms('BU', { texel: 'vec2f', first: 'f32', radius: 'f32', dir: 'vec2f', stretch: 'f32' });
    this.down = gpu.screen({ ...h, label: 'bloomDown', code: this.bu.wgsl + B + /* wgsl */`
      fn t(uv: vec2f) -> vec3f { let c = min(max(textureSampleLevel(src, smp, uv, 0.0).rgb, vec3f(0.0)), vec3f(4000.0)); return c; }
      fn kw(c: vec3f) -> vec3f { if (b.first > 0.5) { return c / (1.0 + 0.05 * max(c.r, max(c.g, c.b))); } return c; }
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { let u = in.uv; let p = b.texel; var s = kw(t(u)) * 0.125;
        s += (kw(t(u + p * vec2f(-1.0, -1.0))) + kw(t(u + p * vec2f(1.0, -1.0))) + kw(t(u + p * vec2f(-1.0, 1.0))) + kw(t(u + p))) * 0.125;
        s += (kw(t(u + p * vec2f(-2.0, 0.0))) + kw(t(u + p * vec2f(2.0, 0.0))) + kw(t(u + p * vec2f(0.0, -2.0))) + kw(t(u + p * vec2f(0.0, 2.0)))) * 0.0625;
        s += (kw(t(u + p * vec2f(-2.0, -2.0))) + kw(t(u + p * vec2f(2.0, -2.0))) + kw(t(u + p * vec2f(-2.0, 2.0))) + kw(t(u + p * 2.0))) * 0.03125; return vec4f(s, 1.0); }` });
    this.up = gpu.screen({ label: 'bloomUp', targets: [{ format: 'rgba16float', blend: 'add' }], code: this.bu.wgsl + B + /* wgsl */`
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = vec3f(0.0); let p = b.texel; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0; s += w * textureSampleLevel(src, smp, in.uv + p * vec2f(f32(x), f32(y)), 0.0).rgb; } } return vec4f(s * b.radius, 1.0); }` });
    this.streakP = gpu.screen({ ...h, label: 'streak', code: this.bu.wgsl + B + /* wgsl */`
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = vec3f(0.0); var w = 0.0; for (var i = -8; i <= 8; i++) { let k = exp(-f32(i * i) * 0.045); var c = textureSampleLevel(src, smp, in.uv + b.dir * f32(i) * b.stretch, 0.0).rgb; if (b.first > 0.5) { let l = max(c.r, max(c.g, c.b)); c *= smoothstep(1.5, 6.0, l); } s += c * k; w += k; } return vec4f(s / w, 1.0); }` });
    this.fu = gpu.uniforms('FU', { gradeA: 'vec4f', lift: 'vec4f', gamma: 'vec4f', gain: 'vec4f', streakTint: 'vec4f', fx: 'vec4f', res: 'vec2f', bloom: 'f32', bloomNorm: 'f32', halation: 'f32', streak: 'f32', sharpen: 'f32', tonemap: 'u32', frame: 'u32' });
    this.final = gpu.screen({ label: 'final', targets: [outFormat], code: this.fu.wgsl + /* wgsl */`
      #include <hash>
      #include <color>
      @group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var<uniform> f: FU; @group(0) @binding(3) var blm: texture_2d<f32>; @group(0) @binding(4) var hal: texture_2d<f32>; @group(0) @binding(5) var stk: texture_2d<f32>;
      fn agxCurve(x: vec3f) -> vec3f { let x2 = x * x; let x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
      fn agx(c0: vec3f) -> vec3f { let mi = mat3x3f(vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051), vec3f(0.0784335999999992, 0.878468636469772, 0.0784336), vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
        let mo = mat3x3f(vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438), vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241), vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));
        var c = mi * c0; c = clamp((log2(max(c, vec3f(1e-10))) + 12.47393) / 16.5, vec3f(0.0), vec3f(1.0)); c = agxCurve(c); let l = luma(c); c = pow(max(c, vec3f(0.0)), vec3f(1.22)); let l2 = luma(c); c = l2 + 1.28 * (c - l2); c = mo * c; return pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(2.2)); }
      fn aces(x: vec3f) -> vec3f { let a = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777)) * x; let r = (a * (a + 0.0245786) - 0.000090537) / (a * (0.983729 * a + 0.4329510) + 0.238081); return clamp(mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602)) * r, vec3f(0.0), vec3f(1.0)); }
      fn neutral(c0: vec3f) -> vec3f { let sc = 0.76; let x = min(c0.r, min(c0.g, c0.b)); let o = select(0.04, x - 6.25 * x * x, x < 0.08); var c = c0 - o; let p = max(c.r, max(c.g, c.b)); if (p < sc) { return c; } let d = 1.0 - sc; let np = 1.0 - d * d / (p + d - sc); c *= np / p; let g = 1.0 - 1.0 / (0.15 * (p - np) + 1.0); return mix(c, vec3f(np), g); }
      fn fetch(uv: vec2f) -> vec3f { return textureSampleLevel(src, smp, uv, 0.0).rgb; }
      @fragment fn fs(in: FsIn) -> @location(0) vec4f {
        let d = in.uv - 0.5; let ca = f.fx.y * dot(d, d) * 4.0; var c: vec3f;
        if (f.fx.y > 0.0) { c = vec3f(fetch(in.uv + d * ca).r, fetch(in.uv).g, fetch(in.uv - d * ca).b); } else { c = fetch(in.uv); }
        if (f.sharpen > 0.0) { let p = 1.0 / f.res; let n = (fetch(in.uv + vec2f(p.x, 0.0)) + fetch(in.uv - vec2f(p.x, 0.0)) + fetch(in.uv + vec2f(0.0, p.y)) + fetch(in.uv - vec2f(0.0, p.y))) * 0.25; let k = (c - n) / (1.0 + max(c, n)); c = max(c + k * f.sharpen * (1.0 + c), vec3f(0.0)); }
        c = mix(c, textureSampleLevel(blm, smp, in.uv, 0.0).rgb * f.bloomNorm, f.bloom);
        let h = textureSampleLevel(hal, smp, in.uv, 0.0).rgb; c += luma(h) * vec3f(1.0, 0.22, 0.05) * f.halation;
        c += textureSampleLevel(stk, smp, in.uv, 0.0).rgb * f.streakTint.rgb * f.streak;
        c *= exp2(f.gradeA.x); c *= vec3f(1.0 + 0.18 * f.gradeA.w, 1.0 + 0.1 * f.lift.w, 1.0 - 0.18 * f.gradeA.w);
        let asp = f.res.x / f.res.y; let vd = d * vec2f(mix(1.0, asp, 0.5), 1.0); let cs = 1.0 / (1.0 + dot(vd, vd) * 2.2); c *= mix(1.0, cs * cs, f.fx.x);
        c = max(c, vec3f(0.0));
        if (f.tonemap == 0u) { c = agx(c); } else if (f.tonemap == 1u) { c = aces(c); } else if (f.tonemap == 2u) { c = neutral(c); }
        c = linearToSrgb(clamp(c, vec3f(0.0), vec3f(1.0)));
        c = pow(max(c * f.gain.rgb + f.lift.rgb * (1.0 - c), vec3f(0.0)), 1.0 / f.gamma.rgb);
        c = mix(vec3f(luma(c)), c, f.gradeA.z); c = clamp(c, vec3f(0.0), vec3f(1.0)); let sc = c * c * (3.0 - 2.0 * c); c = mix(c, sc, f.gradeA.y - 1.0);
        let r = hash33(vec3i(vec2i(in.pos.xy), i32(f.frame))); let g = (r.x + r.y - 1.0); let r2 = hash33(vec3i(vec2i(in.pos.xy), i32(f.frame) + 7919)); let lum = luma(c);
        c += (mix(vec3f(g), r2 + r.zxy - 1.0, 0.25)) * f.fx.z * mix(0.45, 1.0, 1.0 - abs(2.0 * lum - 0.8)) ;
        c += (r2 + r - 1.0) / 255.0; return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0); }` });
    this.chain = []; for (let i = 0; i < LEVELS; i++) this.chain.push(gpu.texture({ label: 'bloom' + i, size: [Math.max(2, width >> (i + 1)), Math.max(2, height >> (i + 1))], format: 'rgba16float' }));
    this.st = [0, 1].map(() => gpu.texture({ size: [Math.max(2, width >> 3), Math.max(2, height >> 2)], format: 'rgba16float' }));
  }
  /** src: Tex (linear HDR), out: Tex or view in outFormat. */
  run(src, out, opts = {}, frame = 0) {
    const o = { ...POST_DEFAULTS, ...opts }, g = this.gpu, s = g.samplers.linear; let prev = src;
    for (let i = 0; i < LEVELS; i++) { this.bu.set({ texel: [1 / prev.width, 1 / prev.height], first: i === 0 ? 1 : 0 }); this.down.full({ src: prev, smp: s, b: this.bu }, this.chain[i]); prev = this.chain[i]; }
    // streak before the upsample pollutes the chain
    if (o.streak > 0) { let a = this.chain[2]; for (let i = 0; i < 3; i++) { this.bu.set({ first: i === 0 ? 1 : 0, dir: [1 / this.st[0].width, 0], stretch: [1, 4, 14][i] * 0.6 }); this.streakP.full({ src: a, smp: s, b: this.bu }, this.st[i % 2]); a = this.st[i % 2]; } }
    let norm = 1, w = 1; const r = 0.35 + 0.9 * o.bloomRadius;
    for (let i = LEVELS - 1; i > 0; i--) { this.bu.set({ texel: [1 / this.chain[i].width, 1 / this.chain[i].height], radius: r }); this.up.full({ src: this.chain[i], smp: s, b: this.bu }, this.chain[i - 1], { load: true }); }
    for (let i = 1; i < LEVELS; i++) { w *= r; norm += w; }
    const v3 = (a, x) => [...a.slice(0, 3), x];
    this.fu.set({ gradeA: [o.exposure, o.contrast, o.saturation, o.temperature], lift: v3(o.lift, o.tint), gamma: v3(o.gamma, 0), gain: v3(o.gain, 0), streakTint: v3(o.streakTint, 0), fx: [o.vignette, o.ca, o.grain, 0], res: [this.width, this.height], bloom: o.bloom, bloomNorm: 1 / norm, halation: o.halation, streak: o.streak, sharpen: o.sharpen, tonemap: { agx: 0, aces: 1, neutral: 2, linear: 3 }[o.tonemap] ?? 0, frame });
    this.final.full({ src, smp: s, f: this.fu, blm: this.chain[0], hal: this.chain[2], stk: this.st[0] }, out);
  }
}
