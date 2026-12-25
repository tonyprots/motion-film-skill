/**
 * flash.js — turns a leader tree (dbm.js) into a complete ground flash: fractal channel geometry, the current/luminosity history of
 * every node (stepped leader, return stroke, dart leaders, re-strokes, continuing current) and a small set of moving point-light
 * intensities that lights the surroundings. All times are real seconds; slow motion is the caller's business.
 * Standalone: core/gpu.js, core/math.js.
 */
import { V } from '../../core/math.js';

/** Random midpoint displacement; keeps the end points. */
function fractal(a, b, levels, rough, rng, out) {
  if (!levels) { out.push(b); return; }
  const L = V.dist(a, b), d = V.norm(V.sub(b, a)); let o = rng.sphere(); o = V.sub(o, V.mul(d, V.dot(o, d))); const m = V.mad(V.lerp(a, b, 0.5 + rng.range(-0.1, 0.1)), o, L * rough);
  fractal(a, m, levels - 1, rough, rng, out); fractal(m, b, levels - 1, rough, rng, out);
}

export class Flash {
  /**
   * @param tree result of growLeader   @param o.leader seconds from first step to contact   @param o.strokes [{ t: seconds after contact, amp }]
   * @param o.continuing 0..1 continuing current after the last stroke, `o.tail` its duration (s)   @param o.origin ground contact point in the world
   */
  constructor(gpu, tree, { rng, origin = [0, 0, 0], leader = 0.01, strokes = [{ t: 0, amp: 1 }], continuing = 0.25, tail = 0.12, levels = 4, rough = 0.17, lights = 40, speed = 1e8 }) {
    Object.assign(this, { gpu, tree, leader, strokes, continuing, tail, speed });
    const off = V.sub(origin, tree.pos[tree.contact]); this.pos = tree.pos.map((p) => V.add(p, [off[0], 0, off[2]])); const n = this.count = this.pos.length;
    let top = 0; for (let i = 0; i < n; i++) top = Math.max(top, tree.main[i] ? 0 : tree.load[i]); this.weight = Float32Array.from(tree.load, (l, i) => (tree.main[i] ? 1 : 0.06 + 0.5 * Math.min(1, (l + 12) / (top + 12)) ** 0.55));
    // geometry
    const seg = []; for (let i = 1; i < n; i++) { const p = tree.parent[i], pts = []; fractal(this.pos[p], this.pos[i], levels, rough, rng, pts); let a = this.pos[p]; pts.forEach((b, k) => { seg.push(...a, k / pts.length, ...b, (k + 1) / pts.length, p, i, tree.birth[p], tree.birth[i]); a = b; }); }
    this.segments = seg.length / 12; this.segBuf = gpu.buffer(new Float32Array(seg)); this.lum = new Float32Array(n); this.lumBuf = gpu.buffer(this.lum);
    // lights: evenly spaced along the main channel, farthest-point clusters over the branches, the rest inside the cloud
    this.lights = lights; const inCloud = Math.round(lights * 0.2), onMain = Math.round(lights * 0.3), centre = []; const mains = [...tree.main.keys()].filter((i) => tree.main[i]).sort((a, b) => tree.toGround[a] - tree.toGround[b]);
    for (let k = 0; k < onMain; k++) centre.push(this.pos[mains[Math.floor((k + 0.5) / onMain * mains.length)]]);
    const far = new Float32Array(n).fill(1e9); const relax = (c) => { for (let i = 0; i < n; i++) far[i] = Math.min(far[i], V.dist(this.pos[i], c)); }; centre.forEach(relax);
    while (centre.length < lights - inCloud) { let b = 0; for (let i = 0; i < n; i++) if (far[i] > far[b]) b = i; centre.push(this.pos[b]); relax(this.pos[b]); }
    this.owner = Int32Array.from(this.pos, (p) => { let b = 0, d = 1e9; for (let k = 0; k < centre.length; k++) { const e = V.dist(p, centre[k]); if (e < d) { d = e; b = k; } } return b; });
    this.length = Float32Array.from(this.pos, (p, i) => (i ? V.dist(p, this.pos[tree.parent[i]]) : 0));
    // the part of the flash nobody sees directly: channels spreading through the charge layer above the root
    this.cloudFirst = centre.length; for (let k = 0; k < inCloud; k++) { const a = rng() * 6.283, r = 180 + 330 * k; centre.push(V.add(this.pos[0], [Math.cos(a) * r, rng.range(250, 900), Math.sin(a) * r * 0.8])); }
    this.centres = centre; this.power = new Float32Array(lights); this.flicker = Array.from({ length: inCloud }, () => [rng.range(0.3, 1), rng.range(0, 0.035), rng() * 6.28]);
  }
  /** Channel luminosity of node i at `t` seconds after ground contact (negative = leader phase). 1 = peak of the first return stroke. */
  luminosity(i, t) {
    const T = this.tree, w = this.weight[i], tb = (T.birth[i] - 1) * this.leader; let L = 0;
    if (t >= tb && t < 0.002) { const a = t - tb; L = (0.0013 * w ** 0.6 + 0.022 * Math.exp(-a / (0.011 * this.leader)) + 0.004 * Math.exp(-a / (0.06 * this.leader))) * (t < 0 ? 1 : Math.exp(-t / 0.0004)); }
    if (t < 0 && !(this.strokes.length > 1)) return L;
    const s = T.toGround[i] / this.speed; let k = 0;
    for (const S of this.strokes) {
      const a = t - S.t - s; const last = k === this.strokes.length - 1;
      if (T.main[i]) {
        // dart leader: a bright dart that runs down the old channel in 1.5 ms before each re-stroke
        if (k && a < 0 && a > -0.0022) { const q = (a + 0.0022) / 0.0022, h = 1 - T.toGround[i] / T.toGround[0], b = q - h; if (b > 0) L += 0.012 * Math.exp(-b * 9) + 0.003; }
        if (a >= 0) L += S.amp * (0.8 * Math.exp(-a / 0.0011) + 0.16 * Math.exp(-a / 0.007) + 0.04 * Math.exp(-a / 0.03));
        if (last && a >= 0) L += this.continuing * 0.12 * Math.max(0, 1 - a / this.tail) ** 1.5 * (1 + 0.5 * Math.sin(a * 310) * Math.exp(-a * 12) + 0.35 * Math.sin(a * 127 + 1));
      } else if (!k && a >= 0) L += S.amp * w * (0.72 * Math.exp(-a / 0.001) + 0.2 * Math.exp(-a / 0.006) + 0.05 * Math.exp(-a / 0.02));
      k++;
    }
    return L;
  }
  /** Upload node luminosities and gather the light powers (lum x metres) for time t. */
  update(t) {
    this.t = t; this.grow = 1 + Math.min(0, t) / this.leader; const P = this.power.fill(0), L = this.lum; let mainL = 0, mainN = 0;
    for (let i = 0; i < this.count; i++) { const l = (L[i] = this.luminosity(i, t)); P[this.owner[i]] += l * this.length[i]; if (this.tree.main[i]) { mainL += l; mainN++; } }
    mainL /= mainN || 1; const run = this.tree.toGround[0] / this.speed;
    this.flicker.forEach(([a, d, ph], k) => { let s = 0; for (const S of this.strokes) { const x = t - S.t - run - d * 0.12; if (x > 0) s += S.amp * (0.6 * Math.exp(-x / 0.003) + 0.25 * Math.exp(-x / 0.018)); } const pre = 0.0028 * (0.6 + 0.4 * Math.sin(t * 2100 + ph) * Math.sin(t * 730 + ph * 3)); P[this.cloudFirst + k] = a * 330 * (s + pre + mainL * 0.25); });
    this.gpu.write(this.lumBuf, L); return this;
  }
  destroy() { this.segBuf.destroy(); this.lumBuf.destroy(); }
}

/** Vertex/fragment source for the channel: camera-facing capsules with an energy-conserving minimum width. Draw with a `max` blend so joints never double up. */
export const channelWGSL = /* wgsl */`
struct Seg { a: vec4f, b: vec4f, k: vec4f }
@group(1) @binding(0) var<storage, read> segs: array<Seg>;
@group(1) @binding(1) var<storage, read> lum: array<f32>;
struct ChV { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) q: vec2f, @location(1) @interpolate(flat) len: f32, @location(2) l: f32, @location(3) @interpolate(flat) core: f32, @location(4) @interpolate(flat) e: f32 }
// radius: channel radius (m); halo: skirt radius in pixels; grow: 0..1 leader progress
fn channelVertex(v: View, vi: u32, ii: u32, radius: f32, halo: f32, grow: f32, flip: f32) -> ChV {
  var o: ChV; let s = segs[ii]; let ba = mix(s.k.z, s.k.w, s.a.w); let bb = mix(s.k.z, s.k.w, s.b.w); o.pos = vec4f(0.0, 0.0, -1.0, 1.0);
  if (min(ba, bb) > grow) { return o; } var A = s.a.xyz; var B = s.b.xyz; if (ba > grow) { A = mix(B, A, (grow - bb) / (ba - bb)); } else if (bb > grow) { B = mix(A, B, (grow - ba) / (bb - ba)); }
  A.y *= flip; B.y *= flip; let ca = v.viewProj * vec4f(A, 1.0); let cb = v.viewProj * vec4f(B, 1.0); if (ca.w < 1.0 || cb.w < 1.0) { return o; }
  let hr = v.resolution * 0.5; let pa = ca.xy / ca.w * hr; let pb = cb.xy / cb.w * hr; let d = pb - pa; let len = length(d); let t = select(vec2f(1.0, 0.0), d / max(len, 1e-5), len > 1e-4); let nn = vec2f(-t.y, t.x);
  let corner = array<vec2f, 6>(vec2f(0.0, -1.0), vec2f(1.0, -1.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0))[vi];
  let px = v.resolution.y * 0.5 / v.tanHalfFov; let r = radius * px / (0.5 * (ca.w + cb.w)); o.core = max(r, 0.62); o.e = min(r / o.core, 1.0); let R = o.core * 2.5 + halo * v.resolution.y / 1080.0;
  let end = corner.x * 2.0 - 1.0; let P = select(pa, pb, corner.x > 0.5) + t * end * R + nn * corner.y * R; let w = select(ca, cb, corner.x > 0.5);
  o.q = vec2f(select(-R, len + R, corner.x > 0.5), corner.y * R); o.len = len; let f = mix(s.a.w, s.b.w, corner.x); o.l = mix(lum[u32(s.k.x)], lum[u32(s.k.y)], f); o.pos = vec4f(P / hr, w.z / w.w, 1.0); return o; }
// Returns x = core coverage, y = skirt
fn channelProfile(i: ChV, halo: f32) -> vec2f { let d = length(vec2f(i.q.x - clamp(i.q.x, 0.0, i.len), i.q.y)); let g = exp(-d * d / (i.core * i.core)); let h = max(halo, 1.0); let x = d / h; return vec2f(g * i.e, max(0.0, 1.0 / (1.0 + 14.0 * x * x) - 1.0 / 15.0)); }
`;
