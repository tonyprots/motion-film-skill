// A papercraft world for one stretch of the film. SKELETON: placeholder outlines and prints show the wiring only
// (pieces rise on the film's marks, one committed camera move, the paper sounds logged for the mix). Replace every
// piece with your world's own (vendor/papercraft/PAPERCRAFT.md sections 1-3, references/structures.md,
// procedural-art.md); keep the wiring. Import order: the bridge first, so a build error reaches the film's console.
import { at, DUR } from 'papercraft/bridge.js';
import * as P2 from 'papercraft/lib/paperkit-2d.js';
import { boxFold } from 'papercraft/lib/paperkit-3d.js';
import { glideSchedule, polarCameraPos, checkContinuity } from 'papercraft/lib/paper-motion.js';
import { createHarness } from 'papercraft/harness.js';

// autoOpen: false = nothing rises by itself: the cues below raise it on the film's marks. No hero: a film needs none.
const H = createHarness({ ground: '#d8d1bb', autoOpen: false, roam: true, crossTurn: 40, view: { pitch: 46, dist: 44, target: [0, 2, -4] } });
const { popup } = H, rnd = P2.rng(7), D = P2.draw2;
const plain = (c) => (P) => { P.gradient(P2.shade(c, 0.12), P2.shade(c, -0.14), 0.5); P.felt(0.5); P.innerShade(P2.shade(c, -0.5), { alpha: 0.25, blurPx: 8 }); };

// ---- placeholder pieces (yours come from your subject)
const tree = (s = 1) => P2.fromDrawing((g) => { D.rect(g, -0.28 * s, 0, 0.56 * s, 3 * s); D.ell(g, 0, 4.1 * s, 2.2 * s, 2.0 * s); }, { w: 5 * s, h: 6.4 * s });
const mound = (w, h) => P2.shape.mound(rnd, { w, h, lobes: 5, depth: 0.12 });
const ring = [];
for (let k = 0; k < 9; k++) {
  const a = (k / 9) * Math.PI * 2, r = 10 + (k % 3) * 2.5;
  ring.push(popup(tree(0.85 + 0.1 * (k % 3)), plain(['#7d8f5c', '#6f8a63', '#8c9a5e'][k % 3]), { x: Math.cos(a) * r, z: -4 + Math.sin(a) * r * 0.8, cross: true }));
}
const bushes = [];
for (let k = 0; k < 6; k++) bushes.push(popup(mound(3.6, 2.2), plain('#9aa16a'), { x: -14 + k * 5.6, z: 6 + (k % 2) * 2 }));
const house = popup(null, null, { node: boxFold({ paper: H.paper, w: 5, d: 4, wallH: 3.2, roofH: 2, paints: { front: plain('#c4744d'), gable: plain('#b5683f'), roof: plain('#7f5a42') }, print: H.cardOpts(0, -4) }), x: 0, z: -4, height: 5.2, solid: 2.6 });
H.printGround(({ washes }) => washes(['#d8d1bb', '#d2cab2', '#ddd6c2']));

// ---- the rises, on the film's voice marks: at('<mark>') is that mark on this world's clock. The skeleton uses local
// seconds (at(0) = the stretch's start) because it cannot know your marks: write at('s2.1') etc.
H.cue(at(0, 0.4), () => bushes.forEach((h, i) => H.fold(h, true, i * 0.07)));
H.cue(at(0, 1.0), () => ring.forEach((h, i) => H.fold(h, true, i * 0.06)));
H.cue(at(0, 2.0), () => H.fold(house));

// ---- one committed camera move over the stretch (PAPERCRAFT motion.md section 11: a film moves in every shot)
const glide = glideSchedule({ duration: DUR, fps: 60, holdStart: 0.4, easeIn: Math.min(2, DUR / 3), easeOut: Math.min(1.5, DUR / 4), holdEnd: 0.3 });
const cam = (t) => {
  const u = glide(t), tgt = [0, 2 + 0.6 * u, -4], azim = -0.35 + 0.6 * u, dist = 46 - 10 * u;
  return { tgt, yaw: azim, dist, pos: polarCameraPos({ target: tgt, azim, pitchDeg: 47 - 4 * u, dist, time: t }) };
};
const check = checkContinuity(cam, { duration: DUR, fps: 60 });
if (!check.ok) console.warn('papercraft: the camera path jumps', check.issues);
H.setCameraController((t, dt, ctx) => {
  const c = cam(t);
  ctx.target.set(...c.tgt); ctx.camera.position.set(...c.pos); ctx.camera.lookAt(ctx.target);
  ctx.fitShadow(ctx.lights, ctx.target);
});
H.start();
