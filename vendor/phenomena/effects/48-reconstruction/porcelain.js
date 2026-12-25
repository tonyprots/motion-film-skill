/**
 * porcelain.js — GPU half of the broken vase, for lib/raster: glazed blue-and-white sherds and molten-to-solid gold seams.
 * Geometry comes from shell-fracture.js, poses (position + quaternion per sherd) and flow times from assembly.js or your own code.
 */

/** Temperature and colour of metal `age` seconds after the front arrived. */
export const heatWGSL = /* wgsl */`
fn metalHeat(age: f32) -> f32 { return select(0.0, 1.0 / (1.0 + pow(max(age, 0.0) / mat.cooling, 2.4)), age > 0.0); } // radiative cooling, 1 = just poured
fn metalGlow(h: f32) -> vec3f { let t = clamp(h, 0.0, 1.0); return mix(vec3f(1.0, 0.075, 0.004), vec3f(1.0, 0.36, 0.055), t) * pow(t, 2.4); }
`;
const sherdDecl = /* wgsl */`
@group(1) @binding(1) var<storage, read> poses: array<vec4f>;
@group(1) @binding(2) var<storage, read> centers: array<vec4f>;
@group(1) @binding(3) var<storage, read> vAux: array<vec4f>;
@group(1) @binding(4) var<storage, read> flow: array<f32>;
@group(1) @binding(5) var paint: texture_2d<f32>;
@group(1) @binding(6) var paintSmp: sampler;
`;
const sherdWGSL = heatWGSL + /* wgsl */`
fn transform(v: ptr<function, Vertex>, I: Instance) {
  let x = vAux[(*v).index]; let s = u32(x.x); let q = poses[2u * s + 1u]; (*v).world = poses[2u * s].xyz + quatRotate(q, (*v).position - centers[s].xyz); (*v).worldNormal = quatRotate(q, (*v).normal); (*v).axis = quatRotate(q, vec3f(0.0, 1.0, 0.0));
  (*v).data = vec4f(x.y, x.z, select(1e5, flow[u32(max(x.w, 0.0))], x.w >= 0.0), centers[s].w); (*v).seed = x.x;
}
fn material(in: Frag, s: ptr<function, Surface>) {
  let kind = in.data.x; let p = in.local; let age = in.time - in.data.z;
  let dye = textureSample(paint, paintSmp, vec2f(in.uv.x + mat.turn, 1.0 - in.uv.y)).r; // sampled here: derivatives need uniform control flow
  if (kind < 1.5) { // glaze over white body, cobalt painted between the two
    let coarse = gnoised(p * 38.0); let fine = gnoised(p * 160.0); let fg = detailFade(in.footprint, 0.006);
    var body = vec3f(0.80, 0.835, 0.83) * (1.0 + 0.025 * coarse.w);
    if (kind < 0.5) {
      var ink = 1.0 - dye; let pool = 0.86 + 0.3 * gnoise(p * 95.0) + 0.16 * gnoise(p * 420.0) * detailFade(in.footprint, 0.0024); // "heaped and piled" cobalt
      ink = ink * pool; body *= exp(-ink * mat.cobalt * vec3f(4.0, 2.75, 1.5)); let iron = smoothstep(0.35, 0.6, gnoise(p * 900.0)) * smoothstep(0.75, 1.0, ink) * detailFade(in.footprint, 0.0011); body = mix(body, vec3f(0.035, 0.03, 0.045), iron * 0.55);
    }
    let speck = smoothstep(0.62, 0.72, gnoise(p * 310.0 + 9.0)) * detailFade(in.footprint, 0.003); body *= 1.0 - 0.3 * speck * step(0.2, coarse.w);
    (*s).albedo = body; (*s).roughness = 0.5; (*s).clearcoat = 1.0; (*s).clearcoatRoughness = 0.055 + 0.03 * coarse.w;
    let relief = coarse.xyz * 0.0085 + fine.xyz * 0.006 * fg; (*s).coatNormal = bumpNormal(in.normal, relief); (*s).normal = in.normal; // orange-peel undulation of the glaze
    (*s).translucency = vec3f(0.34, 0.24, 0.14) * mat.translucence * body; (*s).scatterDistance = 0.006;
    if (kind > 0.5) { (*s).occlusion = mix(1.0, 0.18, smoothstep(-0.3, 0.2, in.time - in.data.w) * step(in.data.w, 9e4)); } // once seated, the inside of the vase only sees itself
    // tiny chips along the broken rim
    let chip = in.data.y - 0.0009 * max(gnoise(p * 260.0) + 0.35 * gnoise(p * 70.0), -0.2); if (chip < 0.0) { (*s).albedo = vec3f(0.78, 0.75, 0.70); (*s).clearcoat = 0.0; (*s).roughness = 0.85; }
    // light of the fresh metal on the glaze next to it
    let h = metalHeat(age); if (h > 0.004 && kind < 0.5) { let d = max(in.data.y - 0.001, 0.0) / 0.0032; (*s).emission = body * metalGlow(h) * mat.glow * 0.16 / (1.0 + d * d * (1.0 + 0.5 * d)) * smoothstep(0.0088, 0.0030, in.data.y); }
  } else if (kind < 2.5) { // biscuit fracture: sugary, matt, a line of glass at both skins
    let g = gnoised(p * 520.0); let g2 = gnoised(p * 1500.0); let f1 = detailFade(in.footprint, 0.002); let f2 = detailFade(in.footprint, 0.0007); let t = in.uv.y;
    (*s).albedo = vec3f(0.80, 0.77, 0.715) * (0.93 + 0.12 * gnoise(p * 120.0) + 0.1 * g2.w * f2); (*s).roughness = 0.82; (*s).normal = bumpNormal(in.normal, g.xyz * 0.16 * f1 + g2.xyz * 0.15 * f2);
    let skin = max(smoothstep(0.075, 0.05, t), smoothstep(0.925, 0.95, t)); (*s).albedo = mix((*s).albedo, vec3f(0.62, 0.69, 0.68), skin); (*s).roughness = mix((*s).roughness, 0.12, skin);
    // metal already wets the edge shortly before contact
    let wet = smoothstep(-mat.yearn, -0.12 * mat.yearn, in.time - in.data.w + 0.18 * gnoise(p * 60.0)) * step(-1.0, in.data.w); if (wet > 0.0) { let m = smoothstep(0.0, 0.5, wet * 1.5 - 0.5 + 0.6 * gnoise(p * 210.0)); (*s).albedo = mix((*s).albedo, vec3f(1.0, 0.72, 0.30), m); (*s).metallic = m; (*s).roughness = mix((*s).roughness, 0.3, m); (*s).emission = metalGlow(wet * (0.75 + 0.25 * gnoise(p * 90.0 + in.time))) * mat.glow * 0.4 * m; }
  } else { (*s).albedo = mix(vec3f(0.78, 0.80, 0.79), vec3f(0.42, 0.27, 0.15), 0.55 * smoothstep(0.35, 0.95, sin(3.14159 * in.data.y) + 0.35 * gnoise(p * 60.0))); (*s).roughness = 0.3; (*s).clearcoat = 1.0; } // glaze runs thin on the lip
}`;

const seamDecl = /* wgsl */`
struct Node { p: vec3f, sherd: f32, n: vec3f, time: f32, b: vec3f, d: f32, }
@group(1) @binding(1) var<storage, read> poses: array<vec4f>;
@group(1) @binding(2) var<storage, read> centers: array<vec4f>;
@group(1) @binding(3) var<storage, read> nodes: array<Node>;
@group(1) @binding(4) var<storage, read> segs: array<u32>;
`;
const ACROSS = 10;
const seamFetch = /* wgsl */`
fn fetchVertex(v: ptr<function, Vertex>) {
  let q = (*v).index / 6u; let k = (*v).index % 6u; let seg = q / ${ACROSS}u; let col = q % ${ACROSS}u; let end = select(0u, 1u, k == 1u || k == 2u || k == 4u); let side = select(0u, 1u, k == 2u || k == 4u || k == 5u);
  let n = nodes[segs[2u * seg + end]]; let c = f32(col + side) / ${ACROSS}.0 * 2.0 - 1.0; let age = (*v).time - n.time; let run = age * mat.speed; // metres behind the front
  let fill = sqrt(clamp(run / 0.0035, 0.0, 1.0)); let swell = 1.0 + 0.55 * exp(-pow((run - 0.0045) / 0.0035, 2.0)) + 0.25 * exp(-run / 0.02);
  let wob = 0.85 + 0.45 * gnoise(n.p * 60.0) + 0.12 * gnoise(n.p * 230.0 + 4.0); let W = mat.width * wob * swell * fill * (1.0 + 0.10 * gnoise(n.p * 300.0 + c * 0.6)); let H = W * 0.52;
  let lift = H * (1.0 - c * c) + 0.00015 - 0.004 * (1.0 - step(0.0001, fill)); (*v).position = n.p + n.b * c * W + n.n * lift; (*v).normal = normalize(n.n + n.b * c * 0.95); (*v).uv = vec2f(c, n.d); (*v).data = vec4f(age, n.sherd, run, H); (*v).axis = n.b;
}`;
const seamWGSL = heatWGSL + /* wgsl */`
fn transform(v: ptr<function, Vertex>, I: Instance) { let s = u32((*v).data.y); let q = poses[2u * s + 1u]; (*v).world = poses[2u * s].xyz + quatRotate(q, (*v).position - centers[s].xyz); (*v).worldNormal = quatRotate(q, (*v).normal); (*v).axis = quatRotate(q, (*v).axis); }
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.local; let h = metalHeat(in.data.x); let molten = smoothstep(0.25, 0.75, h); let f1 = detailFade(in.footprint, 0.0016); let f2 = detailFade(in.footprint, 0.0005);
  let lac = gnoised(p * 620.0); let hammer = gnoised(p * 210.0); let grain = gnoised(p * 2100.0); let ripple = gnoised(p * 330.0 + vec3f(0.0, in.time * 5.0, 0.0));
  (*s).albedo = mix(vec3f(1.0, 0.73, 0.30), vec3f(1.0, 0.62, 0.20), smoothstep(-0.2, 0.5, gnoise(p * 70.0))); (*s).metallic = 1.0; (*s).roughness = mix(0.27 + 0.1 * lac.w * f1, 0.08, molten);
  (*s).normal = bumpNormal(in.normal, mix(hammer.xyz * 0.06 + (lac.xyz * 0.035 * f1 + grain.xyz * 0.06 * f2), ripple.xyz * 0.09, molten)); // cold: brushed by hand; hot: a trembling skin
  // a skin of oxide rides on the stream: dark rafts and threads carried downstream, thickening as the metal cools
  let ride = (in.uv.y - in.time * mat.speed * 0.45) * 260.0; let raft = gnoise(vec3f(ride, in.uv.x * 2.2, 3.0 + in.time * 0.6)) + 0.6 * gnoise(vec3f(ride * 2.7, in.uv.x * 5.0, 9.0));
  let crust = smoothstep(0.75 - 0.75 * smoothstep(0.98, 0.35, h), 1.0 - 0.6 * smoothstep(0.98, 0.35, h), raft + 0.35) * mix(0.4, 1.0, f1); let edge = in.uv.x * in.uv.x; // limb darkening: the rim of the stream chills first
  (*s).emission = metalGlow(h * (1.0 - 0.42 * crust) * (1.0 - 0.4 * edge)) * mat.glow * mix(0.45, 1.25, (1.0 - edge) * (1.0 - edge) * (0.75 + 0.5 * smoothstep(-0.4, 0.5, raft))); (*s).roughness += 0.25 * crust * molten;
}`;

export class PorcelainVase {
  /** r: SceneRenderer. f: result of fractureShell(). paint: Tex (red = 1 - cobalt). */
  constructor(gpu, r, f, paint, { turn = 0 } = {}) {
    this.gpu = gpu; this.f = f; const n = f.sherds.length; this.poses = gpu.buffer(n * 32); this.centers = gpu.buffer(n * 16); this.aux = gpu.buffer(f.aux); this.flow = gpu.buffer(f.nodes.length * 4); this.nodeData = new Float32Array(f.nodes.length * 12); this.nodes = gpu.buffer(this.nodeData.byteLength); this.lock = new Float32Array(n);
    const seg = []; for (const c of f.chains) for (let i = c.first; i + 1 < c.first + c.count; i++) seg.push(i, i + 1); this.segs = gpu.buffer(new Uint32Array(seg));
    const shared = { poses: this.poses, centers: this.centers };
    this.sherd = r.material({ wgsl: sherdWGSL, declarations: sherdDecl, bindings: { ...shared, vAux: this.aux, flow: this.flow, paint, paintSmp: gpu.samplers.repeat }, uniforms: { turn: ['f32', turn], cobalt: ['f32', 1.5], translucence: ['f32', 1], glow: ['f32', 30], cooling: ['f32', 0.9], yearn: ['f32', 0.5] } });
    this.gold = r.material({ wgsl: seamWGSL, declarations: seamDecl, bindings: { ...shared, nodes: this.nodes, segs: this.segs }, uniforms: { width: ['f32', 0.0016], speed: ['f32', 0.35], glow: ['f32', 30], cooling: ['f32', 0.9] }, cull: 'none' });
    r.add({ mesh: f.mesh, material: this.sherd, bounds: 50, cull: false }); r.add({ mesh: { count: seg.length / 2 * ACROSS * 6, fetch: seamFetch }, material: this.gold, cull: false, castShadow: false });
  }
  /** lock[] per sherd, flow[] per crack node (seconds). */
  setSchedule(lock, flow, speed) {
    const { sherds, nodes, chains } = this.f, D = this.nodeData, C = new Float32Array(sherds.length * 4); sherds.forEach((s, i) => C.set([...s.center, lock[i]], 4 * i)); this.gpu.write(this.centers, C); this.gpu.write(this.flow, Float32Array.from(flow));
    for (const c of chains) for (let i = c.first; i < c.first + c.count; i++) {
      const n = nodes[i], L = (k) => nodes[Math.min(c.first + c.count - 1, Math.max(c.first, k))].p, a = L(i - 2), b = L(i + 2), t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], m = n.n, x = [m[1] * t[2] - m[2] * t[1], m[2] * t[0] - m[0] * t[2], m[0] * t[1] - m[1] * t[0]], l = Math.hypot(...x) || 1; // smooth centre line, so the metal bridges the jagged crack
      const p = [0, 1, 2].map((k) => 0.4 * n.p[k] + 0.3 * (L(i - 1)[k] + L(i + 1)[k])); D.set([...p, n.sherds.reduce((s, k) => (lock[k] < lock[s] ? k : s)), ...m, flow[i], ...x.map((k) => k / l), n.d], 12 * i);
    }
    this.gpu.write(this.nodes, D); this.gold.set({ speed });
  }
  setPoses(data) { this.gpu.write(this.poses, data); }
  set({ width, cobalt, glow, cooling, translucence, yearn }) { this.sherd.set({ cobalt, glow, cooling, translucence, yearn }); this.gold.set({ width, glow, cooling }); }
  destroy() { for (const b of [this.poses, this.centers, this.aux, this.flow, this.nodes, this.segs]) b.destroy(); }
}

