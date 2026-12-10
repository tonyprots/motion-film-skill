// papercraft / lib / paper-mechanisms.js — motion-film addition (not upstream xikhar/papercraft).
// Pop-up-book mechanisms beyond the single hinge, as pure functions of the world's time, so a film's seek() lands on the
// same frame in any order. Ideas and constants after Raymondbuilt/papercraft-scrollytelling (MIT: lib/popup-mechanisms.js
// WaveHinge, GateFold, VolvelleArc, PullTabRail, PaperWalker), rewritten for this kit's harness: no scroll, no dt
// integration, no Math.random. The book spread (bookSpread) is in paper-book.js.
//
//   import { mechanisms } from 'papercraft/lib/paper-mechanisms.js';
//   const M = mechanisms(H);                        // after createHarness, before H.start()
//   M.gate({ left, right, at: [x, z], t0: at('s2'), dur: 0.9 });
//   M.spin(lampHead, { axis: 'y', rpm: 9, t0: 12 });
//   M.beam({ at: [x, 6.2, z], length: 14, rpm: 9, t0: 12, glow: (t) => sm(13, 19, t) });
//   M.walker(fisher, { route: [{ t: 9, x: 2, z: 4 }, { t: 14, x: 6, z: 1 }], hop: 0.2 });
//   M.approach(H.hinges.filter(...), { ahead: 10.5 });   // pieces rise as the camera's focus comes near them
//
// Every mechanism registers one H.onStep hook; nothing to reset (they read the time, not a state).
import * as THREE from 'three';

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
/** A damped spring's step response at time tau >= 0 (0 -> 1 with overshoot): hz natural frequency, zeta damping. */
export function snap(tau, { hz = 1.5, zeta = 0.42 } = {}) {
  if (tau <= 0) return 0;
  const w = 2 * Math.PI * hz, wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * tau) * (Math.cos(wd * tau) + (zeta * w / wd) * Math.sin(wd * tau));
}
/** Eased progress of t over [t0, t1] (smoothstep). */
export const span = (t, t0, t1) => smooth((t - t0) / Math.max(1e-6, t1 - t0));

export function mechanisms(H) {
  const hooks = [];
  H.onStep((t) => { for (const f of hooks) f(t); });
  H.onRestart(() => { for (const f of hooks) f(0); });
  const flap = (node, size = 0.5, up = true) => { if (H.recordFlap) H.recordFlap({ size, up, pan: 0, distance: 0 }); };
  const cued = (t0, fn) => { let fired = false; H.onRestart(() => { fired = false; }); return (t) => { if (!fired && t >= t0) { fired = true; fn(t); } }; };

  /**
   * gate({ left, right, at, yaw, t0, dur, closed, open, spring }): gate fold / double doors. left and right are
   * Object3Ds (cards) whose hinge edge is their local x = 0, the left door extending to -x, the right to +x. They sit
   * on vertical pivots at at[0] -/+ gap/2: closed (default 1.46 rad, nearly shut toward the camera) until t0, then
   * swing to `open` (0.14 rad, nearly flat to the facade) over dur with the paper's overshoot. y: the pivots' height.
   * Returns { pivots: [L, R], angle(t) }.
   */
  function gate({ left = null, right = null, at = [0, 0], y = 0, yaw = 0, gap = 0, t0 = 0, dur = 1, closed = 1.46, open = 0.14, hz = 1.3, zeta = 0.5, parent = null, sound = 0.6 } = {}) {
    const root = new THREE.Group(); root.position.set(at[0], y, at[1]); root.rotation.y = yaw; (parent || H.scene).add(root);
    const mk = (node, side) => { const p = new THREE.Group(); p.position.x = side * gap / 2; root.add(p); if (node) p.add(node); return p; };
    const L = mk(left, -1), R = mk(right, 1);
    const angle = (t) => closed + (open - closed) * snap((t - t0) / Math.max(0.2, dur) * 1.2, { hz, zeta });
    const ding = cued(t0, () => flap(root, sound));
    hooks.push((t) => { const a = angle(t); L.rotation.y = -a; R.rotation.y = a; ding(t); });
    return { root, pivots: [L, R], angle };
  }

  /**
   * volvelle(node, { at, axis, from, to, t0, t1, wobble }): a disc on a brad (sun and moon wheel, dial, clock face,
   * compass rose): node turns about `axis` ('x' | 'y' | 'z' local) from `from` to `to` radians over [t0, t1]. Keep the
   * turning disc a separate card from its stand, centred on its own pivot (never rotate a picture of wheel + stand).
   */
  function volvelle(node, { from = 0.54, to = -0.54, t0 = 0, t1 = 1, axis = 'z', wobble = 0.015, wobbleHz = 0.11 } = {}) {
    hooks.push((t) => { node.rotation[axis] = from + (to - from) * span(t, t0, t1) + Math.sin(t * 2 * Math.PI * wobbleHz) * wobble; });
    return node;
  }

  /**
   * pullTab(node, { path, t0, t1, y, face }): a tab sliding in a slot (a cart on a rail, a boat across the bay, a
   * sun rising up a cut track): node rides the polyline `path` [[x, z], ...] over [t0, t1], easing in and out and
   * settling with a small stop at the end. face: turn to the direction of travel (+ faceOffset; a card seen in profile,
   * a boat or a cart, wants -PI/2 so its print faces the side, never edge-on to the camera).
   */
  function pullTab(node, { path, t0 = 0, t1 = 1, y = null, face = false, faceOffset = 0, settle = 0.02 } = {}) {
    const P = path.map(([x, z]) => new THREE.Vector2(x, z)), seg = [], y0 = y ?? node.position.y;
    let total = 0; for (let i = 1; i < P.length; i++) { const d = P[i].distanceTo(P[i - 1]); seg.push(d); total += d; }
    const at = (s) => { let i = 0; while (i < seg.length - 1 && s > seg[i]) { s -= seg[i]; i++; } const k = seg[i] ? clamp01(s / seg[i]) : 0; return [P[i].clone().lerp(P[i + 1], k), P[i + 1].clone().sub(P[i])]; };
    hooks.push((t) => {
      const u = span(t, t0, t1), over = t > t1 ? Math.exp(-(t - t1) * 6) * Math.sin((t - t1) * 18) * settle : 0;
      const [p, d] = at(Math.min(total, total * (u + over)));
      node.position.set(p.x, y0, p.y); if (face && d.lengthSq() > 0) node.rotation.y = Math.atan2(d.x, d.y) + faceOffset;
    });
    return node;
  }

  /**
   * walker(node, { route, hop, stride, waddle, face, doors }): a story pawn (a card figure or a small paper doll) that
   * hops along a timed route [{ t, x, z, y? }]: each leg eased (or linear: true on either end), a stop-motion hop per
   * stride of distance, a side-to-side waddle, turning toward where it goes. Standing still it stands still. doors:
   * [{ t0, t1 }] it is inside something (a doorway, a tunnel): hidden over [t0, t1] with a 0.15 s fade at each end
   * (its materials turn transparent). For a walking hero with legs use H.setHero; this is the pawn of a told route.
   */
  function walker(node, { route, hop = 0.22, stride = 0.9, waddle = 0.08, face = true, turn = 0.25, doors = [], groundY = null } = {}) {
    const R = route.map((p) => ({ y: 0, ...p })), lens = [0];
    for (let i = 1; i < R.length; i++) lens.push(lens[i - 1] + Math.hypot(R[i].x - R[i - 1].x, R[i].z - R[i - 1].z));
    const mats = []; node.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) { m.transparent = true; mats.push(m); } });
    const sample = (t) => {
      if (t <= R[0].t) return { ...R[0], s: 0 };
      const n = R.length - 1; if (t >= R[n].t) return { ...R[n], s: lens[n] };
      let i = 0; while (t > R[i + 1].t) i++;
      const a = R[i], b = R[i + 1], f = (t - a.t) / Math.max(1e-4, b.t - a.t), e = a.linear || b.linear ? f : smooth(f);
      return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, z: a.z + (b.z - a.z) * e, s: lens[i] + (lens[i + 1] - lens[i]) * e };
    };
    const alpha = (t) => { let a = 1; for (const d of doors) { const f = 0.15; if (t > d.t0 - f && t < d.t1 + f) a = Math.min(a, t < d.t0 ? (d.t0 - t) / f : t > d.t1 ? (t - d.t1) / f : 0); } return clamp01(a); };
    hooks.push((t) => {
      const p = sample(t), ph = Math.PI * p.s / stride, moving = Math.abs(sample(t + 0.05).s - p.s) > 1e-4;
      const gy = groundY ? groundY(p.x, p.z) : 0;
      node.position.set(p.x, gy + p.y + (moving ? Math.abs(Math.sin(ph)) * hop : 0), p.z);
      node.rotation.z = moving ? Math.sin(ph) * waddle : 0;
      if (face) { const a = sample(t - turn), b = sample(t + turn), dx = b.x - a.x, dz = b.z - a.z; if (dx * dx + dz * dz > 1e-6) node.rotation.y = Math.atan2(dx, dz); }
      const al = alpha(t); for (const m of mats) m.opacity = al; node.visible = al > 0.03;
    });
    return { node, sample };
  }

  /** spin(node, { axis, rpm, t0, ramp }): a windmill, a lighthouse lamp, a carousel, a waterwheel: turns from t0,
   *  spinning up over `ramp` seconds (the angle is the integral of the eased speed, so it never jumps). */
  function spin(node, { axis = 'y', rpm = 10, t0 = 0, ramp = 1.5, phase = 0 } = {}) {
    const w = rpm * 2 * Math.PI / 60;
    const angle = (t) => { const u = t - t0; if (u <= 0) return phase; if (u < ramp) return phase + w * u * u * u / (ramp * ramp) * (1 - u / (2 * ramp)); return phase + w * (ramp / 2 + (u - ramp)); };
    hooks.push((t) => { node.rotation[axis] = angle(t); });
    return { node, angle };
  }

  /**
   * beam({ at, length, spread, rpm, t0, glow, color }): a lighthouse's turning light as a vellum fan (translucent
   * tracing paper, never a glowing cone): two opposite wedges around a vertical axis at `at`, turning with spin.
   * glow(t) 0..1 sets its strength (tie it to the mood: dark by day, full at dusk and night). Returns the group.
   */
  function beam({ at = [0, 6, 0], length = 12, spread = 0.2, rpm = 8, t0 = 0, ramp = 2, glow = () => 1, color = '#fff1c8', opacity = 0.34, both = true, tilt = -0.06 } = {}) {
    const g = new THREE.Group(); g.position.set(...at); H.scene.add(g);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false });
    const fan = () => {
      const s = new THREE.Shape(); s.moveTo(0, 0);
      for (let i = 0; i <= 12; i++) { const a = -spread + (2 * spread * i) / 12; s.lineTo(Math.sin(a) * length, Math.cos(a) * length); }
      s.lineTo(0, 0);
      const geo = new THREE.ShapeGeometry(s); geo.rotateX(-Math.PI / 2 - tilt);   // lying out from the lamp, dipping a hair
      // fade along its length: alpha in vertex colours is not in MeshBasic, so a gradient texture over the fan
      const c = document.createElement('canvas'); c.width = 4; c.height = 128; const x = c.getContext('2d'), gr = x.createLinearGradient(0, 0, 0, 128);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = gr; x.fillRect(0, 0, 4, 128);
      const uv = geo.attributes.uv, pos = geo.attributes.position;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, 1 - Math.hypot(pos.getX(i), pos.getZ(i)) / length);
      mat.alphaMap = new THREE.CanvasTexture(c);
      return new THREE.Mesh(geo, mat);
    };
    const a = fan(); g.add(a); if (both) { const b = a.clone(); b.rotation.y = Math.PI; g.add(b); }
    a.renderOrder = 5;
    const sp = spin(g, { axis: 'y', rpm, t0, ramp });
    hooks.push((t) => { const k = clamp01(glow(t)); mat.opacity = opacity * k; g.visible = k > 0.01; });
    return { group: g, material: mat, angle: sp.angle };
  }

  /**
   * approach(hinges, { ahead, behind, focus, delayPerUnit }): a wave of rises that travels with the camera (the
   * scrollytelling "wave hinge"): each hinge lies flat until the camera's focus comes within `ahead` units of it along
   * the camera's way (measured on the page), then rises with H.fold; it folds down again `behind` units after the
   * focus passed it (behind: null keeps it standing). Use with a long glide over a long world: the viewer SEES each
   * piece flat before it stands (open ~75-80 % up the frame, inside the sharp band).
   */
  function approach(list, { ahead = 10.5, behind = null, focus = () => H.target, dir = null } = {}) {
    const up = new Map(); H.onRestart(() => up.clear());
    const fwd = new THREE.Vector3();
    hooks.push(() => {
      const f = focus(); if (dir) fwd.set(dir[0], 0, dir[1]).normalize(); else { H.camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize(); }
      for (const h of list) {
        const d = (h.x - f.x) * fwd.x + (h.z - f.z) * fwd.z;   // > 0: still ahead of the focus
        const want = d < ahead && (behind == null || d > -behind);
        if (want !== (up.get(h) || false)) { up.set(h, want); H.fold(h, want, 0); }
      }
    });
    return list;
  }

  return { gate, volvelle, pullTab, walker, spin, beam, approach, snap, span };
}
