/**
 * motes.js — everything smaller than a sherd: porcelain crumbs and beads of molten gold. Paths are closed-form, so any time can be evaluated directly.
 * Each mote belongs to one crack node: it follows the same itinerary as the sherds and disappears into the crack as the metal arrives there.
 */
import { INSTANCE_FLOATS, shapes } from '../../lib/raster/index.js';
import { Q, V, sstep } from '../../core/math.js';
import { goalPose } from './assembly.js';
import { heatWGSL } from './porcelain.js';

const beadWGSL = heatWGSL + /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) { let skin = gnoised(in.local * 2.6 + vec3f(in.data.y * 50.0, in.time * 1.5, 0.0));
  (*s).albedo = vec3f(1.0, 0.70, 0.29); (*s).metallic = 1.0; (*s).roughness = 0.12; (*s).normal = bumpNormal(in.normal, skin.xyz * 0.05); (*s).emission = metalGlow(in.data.x * (1.0 - 0.35 * smoothstep(0.1, 0.5, skin.w))) * mat.glow; }`;

/** Splintered crumb: a squashed, irregular octahedron with flat faces. */
export function crumbMesh(rnd) {
  const m = shapes.polyhedron('octa', 1), P = m.positions.slice(), K = new Map();
  for (let i = 0; i < P.length; i += 3) { const k = [P[i], P[i + 1], P[i + 2]].map((x) => x.toFixed(3)).join(); let s = K.get(k); if (!s) K.set(k, s = [0.55 + 0.7 * rnd(), 0.3 + 0.35 * rnd(), 0.55 + 0.7 * rnd()]); for (let j = 0; j < 3; j++) P[i + j] *= s[j]; }
  return { positions: P, indices: m.indices, flat: true };
}

export class Motes {
  /**
   * r: SceneRenderer. nodes: crack nodes of fractureShell(). arrive(k): seconds at which mote k's node is flooded.
   * whirl: same function as for the sherds. beads: how many of the motes are gold.
   */
  constructor(r, { nodes, rnd, crumbs, beads, spread, arrive, whirl, scale = 1 }) {
    this.whirl = whirl; this.list = Array.from({ length: crumbs + beads }, (_, i) => {
      const gold = i >= crumbs, k = rnd.int(nodes.length), c = nodes[k].p, R = Math.hypot(c[0], c[2]), dust = rnd() < 0.55;
      const size = gold ? 0.0006 + 0.0062 * rnd() ** 5 : dust ? 0.00035 + 0.0004 * rnd() : 0.0009 + 0.0034 * rnd() ** 3;
      // the gold travels in a few twisted strands rather than as an even cloud
      const strand = rnd.int(5), along = rnd() ** 1.3, stray = 0.06 * (rnd() - 0.5), sweep = strand * 1.2566 + 2.6 * along + stray * 4;
      return { gold, size: size * scale, axis: rnd.sphere(), a: gold ? sweep : rnd() * 6.283, d: gold ? 0.03 + 0.5 * along + stray : 0.1 + 1.05 * Math.sqrt(rnd()), hop: 0.3 + rnd(), rate: 9 + 9 * rnd(), wait: gold ? 0.8 * along + 0.2 * rnd() : rnd(),
        g: { lock: arrive(k, rnd), travel: 1.6 + 1.6 * rnd(), a: Math.atan2(c[0], c[2]), r: R, y: c[1], ny: 0, r0: spread * (gold ? 0.08 + R + 0.4 * along + stray : 0.14 + R + 0.75 * rnd()), y0: gold ? 0.05 + 0.2 * strand + 0.35 * along + stray : 0.03 + 1.05 * rnd(), swing: gold ? sweep - Math.atan2(c[0], c[2]) + 3 : 1.5 + 2.5 * rnd(), speed: gold ? 1.1 : 0.8 + 0.8 * rnd(), gap: 0.012, phase: 6.28 * rnd(), tumble: 9 * (rnd() - 0.5), error: 0 } };
    });
    const make = (n, mesh, material) => ({ n, data: new Float32Array(Math.max(1, n) * INSTANCE_FLOATS), item: r.add({ mesh, material, instances: new Float32Array(Math.max(1, n) * INSTANCE_FLOATS), count: n, cull: false }) });
    this.bead = r.material({ wgsl: beadWGSL, uniforms: { glow: ['f32', 30], cooling: ['f32', 1] } });
    this.sets = [make(crumbs, crumbMesh(rnd), { albedo: [0.8, 0.79, 0.76], roughness: 0.6 }), make(beads, shapes.sphere({ segments: 16, rings: 10 }), this.bead)];
  }
  /** Position, spin and size factor of one mote in the assembly. */
  flying(m, t) { const o = goalPose(m.g, t, this.whirl); return { p: o.p, a: m.a + o.spin, s: 1 - sstep(m.g.lock - 0.12, m.g.lock, t), heat: 0.95 }; }
  /** Lying on the ground, dancing on the shaking floor, then lifting off. The gold wakes first: it heats up and rises before any sherd does. rise(delay): metres of lift clock. */
  lying(m, t, shake, rise) {
    const h = shake * 0.012 * m.hop * Math.abs(Math.sin(t * m.rate + m.a)), up = rise(m), f = 1 - 0.4 * up, y = m.size * (m.gold ? 0.95 : 0.4) + h * (1 - sstep(0, 0.1, up)) + up * (0.25 + 0.55 * m.hop), turn = m.a + (m.gold ? 2.4 : 0.5) * up;
    return { p: [m.d * f * Math.sin(turn), y, m.d * f * Math.cos(turn)], a: m.a + shake * 5 * Math.sin(t * m.rate * 0.5) + up * 9, s: 1, heat: sstep(0.15 + 0.9 * m.wait, 1.1 + 0.9 * m.wait, t) };
  }
  /** pose(mote, t) -> { p, a, s, heat }: one of the two above, or your own. */
  place(t, pose) {
    const crumbs = this.sets[0].n; this.list.forEach((m, i) => {
      const set = this.sets[m.gold ? 1 : 0], k = m.gold ? i - crumbs : i, o = pose(m, t), s = m.size * o.s; let q = Q.axis(m.axis, o.a), sy = s, sx = s;
      if (m.gold) { const v = V.mul(V.sub(o.p, pose(m, t - 0.01).p), 100), l = V.len(v), e = 1 + Math.min(1.6, l * 1.3); if (l > 1e-4) { const d = V.mul(v, 1 / l), c = [d[2], 0, -d[0]], n = V.len(c); q = n > 1e-5 ? Q.axis(V.mul(c, 1 / n), Math.acos(Math.max(-1, Math.min(1, d[1])))) : [0, 0, 0, 1]; } sy = s * e; sx = s / Math.sqrt(e); } // liquid beads draw out along their flight
      set.data.set([o.p[0], o.p[1], o.p[2], i, q[0], q[1], q[2], q[3], sx, sy, sx, i, 1, 1, 1, 1, o.heat, (i * 0.618) % 1, 0, 0], k * INSTANCE_FLOATS);
    }); for (const s of this.sets) if (s.n) s.item.setInstances(s.data, s.n);
  }
}
