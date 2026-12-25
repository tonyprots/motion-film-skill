/** Watchmaker's parts: procedural meshes, a non-overlapping spill layout and the "clockwork vortex" animation. No renderer knowledge. */
import { shapes, INSTANCE_FLOATS } from '../index.js';
import { Q, V, clamp } from '../../../core/math.js';
const TAU = Math.PI * 2, { radial, lathe, merge, tube, roundedBox, sphere } = shapes;

function gearRim({ teeth, r = 1, depth = 0.13, inner, height, bevel = 0.014 }) {
  const angles = [], rad = new Map(), P = [[0, r - depth], [0.12, r - depth * 0.97], [0.24, r - depth * 0.4], [0.36, r], [0.6, r], [0.72, r - depth * 0.4], [0.84, r - depth * 0.97]];
  for (let t = 0; t < teeth; t++) for (const [f, q] of P) { const a = (t + f) / teeth * TAU; angles.push(a); rad.set(a, q); } return radial({ outer: (a) => rad.get(a), inner, height, bevel, angles, crease: 28 });
}
const hex = (r) => (a) => r * Math.cos(Math.PI / 6) / Math.cos(((a % (TAU / 6)) + TAU / 6) % (TAU / 6) - Math.PI / 6);
export const PARTS = {
  wheel: { r: 1.02, h: 0.16, mesh: () => { const spokes = []; for (let k = 0; k < 5; k++) { const a = k / 5 * TAU; spokes.push({ mesh: roundedBox({ size: [0.56, 0.1, 0.1], radius: 0.022, steps: 2 }), offset: [Math.cos(a) * 0.44, 0, -Math.sin(a) * 0.44], rotateY: a }); }
    return merge(gearRim({ teeth: 44, inner: 0.68, height: 0.13, depth: 0.1 }), radial({ outer: 0.22, inner: 0.075, height: 0.16, bevel: 0.016, segments: 48 }), ...spokes); } },
  pinion: { r: 0.52, h: 0.26, mesh: () => merge({ mesh: gearRim({ teeth: 18, r: 0.5, depth: 0.1, inner: 0.13, height: 0.16, bevel: 0.012 }), offset: [0, -0.05, 0] }, { mesh: radial({ outer: 0.24, inner: 0.1, height: 0.13, bevel: 0.014, segments: 48 }), offset: [0, 0.065, 0] }) },
  washer: { r: 0.42, h: 0.07, mesh: () => radial({ outer: 0.42, inner: 0.22, height: 0.07, bevel: 0.012, segments: 64 }) },
  nut: { r: 0.36, h: 0.22, mesh: () => radial({ outer: hex(0.36), inner: 0.17, height: 0.22, bevel: 0.022, segments: 72 }) },
  ball: { r: 0.2, h: 0.4, mesh: () => sphere({ radius: 0.2, segments: 40, rings: 20 }) },
  bolt: { r: 0.46, h: 0.44, side: 0.22, mesh: () => { const prof = [[0, -0.45], [0.085, -0.45]]; for (let k = 0; k < 13; k++) prof.push([0.108, -0.43 + k * 0.05], [0.084, -0.405 + k * 0.05]); prof.push([0.1, 0.24], [0, 0.24]); return merge(lathe(prof, { segments: 20, crease: 20 }), { mesh: radial({ outer: hex(0.22), height: 0.17, bevel: 0.02, segments: 48 }), offset: [0, 0.32, 0] }); } },
  spring: { r: 0.46, h: 0.44, side: 0.22, mesh: () => tube((t) => { const a = t * TAU * 7.5; return [0.185 * Math.cos(a), (t - 0.5) * 0.84, 0.185 * Math.sin(a)]; }, { radius: 0.032, segments: 190, sides: 9 }) },
  jewel: { r: 0.24, h: 0.17, mesh: () => lathe([[0.05, -0.085], [0.2, -0.085], [0.235, -0.05], [0.24, 0], [0.225, 0.04], [0.17, 0.072], [0.1, 0.085], [0.07, 0.07], [0.05, 0.03], [0.05, -0.085]], { segments: 56, crease: 24 }) },
};
const BRASS = [0.86, 0.62, 0.3], STEEL = [0.56, 0.57, 0.58], ROSE = [0.9, 0.55, 0.4], BLUED = [0.05, 0.085, 0.24], DARK = [0.13, 0.135, 0.15];
const FINISH = { wheel: [BRASS, BRASS, BRASS, ROSE, STEEL], pinion: [STEEL, STEEL, BRASS, DARK], washer: [STEEL, DARK, BRASS], nut: [STEEL, BRASS, DARK], ball: [STEEL], bolt: [BLUED, BLUED, STEEL], spring: [BLUED, STEEL], jewel: [[1, 1, 1]] };
const MIX = [['wheel', 0.15, 0.55, 1.75], ['pinion', 0.17, 0.6, 1.2], ['washer', 0.13, 0.6, 1.25], ['nut', 0.13, 0.55, 1.05], ['ball', 0.13, 0.45, 1.3], ['bolt', 0.14, 0.65, 1.15], ['spring', 0.07, 0.7, 1.15], ['jewel', 0.08, 0.6, 1.3]];

/** Dart-throwing layout without overlaps; small parts also land on top of the flat wheels. `keep(x, z)` may veto a spot. */
export function spill(rnd, { count = 6000, radius = 42, focusBias = 0.62, keep = () => true, fixed = [] } = {}) {
  const out = [], cell = 2, grid = new Map(), near = (x, z, r) => { const cx = Math.floor(x / cell), cz = Math.floor(z / cell); for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const e of grid.get((cx + i) * 4096 + cz + j) || []) if ((e.p[0] - x) ** 2 + (e.p[2] - z) ** 2 < (e.R + r) ** 2) return true; return false; };
  const put = (type, s, x, y, z) => { const P = PARTS[type], yaw = Q.axis([0, 1, 0], rnd() * TAU); let q, h; if (P.side) { q = Q.mul(yaw, Q.axis([0, 0, 1], Math.PI / 2 + (type === 'bolt' ? 0.17 : 0))); h = (type === 'bolt' ? 0.158 : P.side) * s; } else { q = yaw; h = P.h / 2 * s; } const e = { type, s, R: P.r * s, p: [x, y + h, z], q, color: rnd.pick(FINISH[type]), rough: type === 'ball' ? 0.09 : rnd.range(0.16, 0.36), wear: type === 'ball' ? 0.05 : rnd(), seed: rnd(), axis: rnd.sphere(), u: rnd(), v: rnd() }; out.push(e); return e; };
  const file = (e) => { const k = Math.floor(e.p[0] / cell) * 4096 + Math.floor(e.p[2] / cell); let g = grid.get(k); if (!g) grid.set(k, (g = [])); g.push(e); };
  for (const f of fixed) { const e = put(f.type, f.s, f.x, f.y || 0, f.z); if (f.color) e.color = { BRASS, STEEL, ROSE, BLUED, DARK }[f.color]; e.wear = 0.2; if (!f.y) file(e); }
  for (let pass = 0; pass < 3; pass++) for (let tries = 0, want = count * [0.12, 0.4, 0.8][pass]; tries < 90000 && out.length < want; tries++) {
    let r = rnd(), type; for (const m of MIX) { type = m; if ((r -= m[1]) < 0) break; } if (pass === 0 && type[0] !== 'wheel') continue;
    const s = rnd.range(type[2], type[3]) * (pass === 2 ? 0.75 : 1), a = rnd() * TAU, d = radius * rnd() ** focusBias, x = Math.cos(a) * d, z = Math.sin(a) * d, R = PARTS[type[0]].r * s; if (!keep(x, z, R)) continue; if (near(x, z, R * (pass === 2 ? 0.96 : 1.02))) continue;
    file(put(type[0], s, x, 0, z));
  }
  for (const e of out.filter((e) => e.type === 'wheel' && e.s > 0.9)) if (rnd() < 0.55) { const a = rnd() * TAU, t = rnd.pick(['jewel', 'nut', 'washer', 'pinion']), s = rnd.range(0.5, 0.75), d = 0.83 * e.s * rnd.range(0.2, 0.6); put(t, s, e.p[0] + Math.cos(a) * d, e.p[1] + e.s * 0.072, e.p[2] + Math.sin(a) * d); }
  return out;
}

/** Pack one part type into the renderer's instance layout at time t. `lift` null = at rest, else { t0, speed, center:[x,z], height }. */
export function pose(list, out, t, lift) {
  const s5 = (x) => { x = clamp(x); return x * x * x * (x * (x * 6 - 15) + 10); };
  list.forEach((e, i) => {
    let p = e.p, q = e.q;
    if (lift) {
      const dx = p[0] - lift.center[0], dz = p[2] - lift.center[1], rho = Math.hypot(dx, dz), tau = t - lift.t0 - rho / lift.speed - e.v * 0.35;
      if (tau > 0) {
        const joins = rho < 19 && e.u < 0.86 - rho * 0.02;
        if (joins) { // spiral into a flared column
          const h = ((e.u * 7.31 + e.seed) % 1) ** 0.9, R = 2.3 + 6.5 * h * h + 1.1 * (e.v - 0.5) * (0.6 + h), k = s5(tau / 3.8), spin = 0.55 * (tau - 1.6 * (1 - Math.exp(-tau / 1.6))), a0 = Math.atan2(dz, dx);
          let da = (h * 5.2 + (e.seed > 0.5 ? Math.PI : 0) + 0.5 * (e.v - 0.5) - a0) % TAU; if (da < 0) da += TAU; // always unwind the same way, so the gathering reads as one rotation
          const a = a0 + da * k + spin + 0.55 * rho / lift.speed * k, r = rho + (R - rho) * k, y = p[1] + (0.9 + h * lift.height - p[1]) * s5(tau / (2.6 + 1.6 * h)) + 0.2 * k * Math.sin(tau * 0.8 + e.seed * 20);
          p = [lift.center[0] + r * Math.cos(a), y, lift.center[1] + r * Math.sin(a)]; const sp = (0.5 + 1.6 * e.v) * (tau - 1.1 * (1 - Math.exp(-tau / 1.1))); q = Q.mul(Q.axis(e.axis, sp), q);
        } else { const amp = 0.55 * Math.exp(-rho * 0.045) * (0.4 + e.u), T = 2 * Math.sqrt(2 * amp / 9.8), b = (x, A) => { const D = 2 * Math.sqrt(2 * A / 9.8); return x < 0 || x > D ? 0 : 4 * A * (x / D) * (1 - x / D); }, y = b(tau, amp) + b(tau - T, amp * 0.2) + b(tau - T * 1.447, amp * 0.04); p = [p[0], p[1] + y, p[2]]; q = Q.mul(Q.axis([e.axis[0], 0, e.axis[2]], 0.5 * y), q); }
      }
    }
    const o = i * INSTANCE_FLOATS; out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; out[o + 3] = e.seed; out[o + 4] = q[0]; out[o + 5] = q[1]; out[o + 6] = q[2]; out[o + 7] = q[3]; out[o + 8] = out[o + 9] = out[o + 10] = e.s; out[o + 11] = i; out[o + 12] = e.color[0]; out[o + 13] = e.color[1]; out[o + 14] = e.color[2]; out[o + 15] = 1; out[o + 16] = e.rough; out[o + 17] = e.wear; out[o + 18] = 0; out[o + 19] = 0;
  });
  return out;
}
