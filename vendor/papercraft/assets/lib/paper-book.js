// papercraft / lib / paper-book.js — motion-film addition (not upstream xikhar/papercraft).
// A pop-up book on the table: a hardcover whose spread opens from closed (theta = 0) to flat (theta = PI) as a pure
// function of the world's time; pieces on either page rise as the spread passes their angle, and V-folds across the
// gutter stand up exactly as rigid card would (closed-form linkage, no iteration, so seek() is exact in any order).
// Kinematics after the-greenman/wonder (pageFrame, V-fold), a-nom-ali/popup-book (src/engine/geometry.ts solveVFold,
// evaluateSpread: pages as two hinges on the spine, the ridge as the next hinge) and cjialouluo/interactive-storytelling-
// book (the book's build: boards, page block, the spread angle driving every strip). Rewritten for this kit.
//
//   import { book as paperBook } from 'papercraft/lib/paper-book.js';
//   const B = paperBook(H, { w: 18, d: 24, cover: '#2f5f6e', title: (P) => { ... } });
//   B.open(at('open'), 1.8);                                   // the cover swings over; theta(t) from here on
//   const h = H.popup(pts, paint, { parent: B.right, x: 5, z: -2 });   // a card on the right page (page coords)
//   B.rise([h, ...], { from: 60, to: 165 });                   // they stand as the spread passes 60..165 degrees
//   B.vfold({ z: -4, alpha: 58, pts, paint });                 // a centrepiece across the gutter (pts: the whole outline,
//                                                              //  x = 0 on the ridge; it is cut in two along x = 0)
//
// Frame: the spine runs along the book's z (toward the camera = +z), the right page lies on x > 0 and never moves, the
// left page turns about the spine and lies on x < 0 when open. B.right / B.left are groups on each page's surface (y = 0
// there), origin on the spine: pieces' x, z are page coordinates. B.theta(t) is the spread angle; B.timeAt(rad) the
// first time it reaches that angle.
import * as THREE from 'three';
import { makeCard, paperMaterial, clipHalf } from './paperkit-3d.js';
import { snap } from './paper-mechanisms.js';

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const rad = (d) => (d * Math.PI) / 180;

/**
 * vfoldFrame(theta, alpha): the symmetric 90-degree V-fold across the gutter at spread angle theta (radians). Spine
 * s = +z, right page along +x, left page along l = (cos theta, sin theta, 0); each panel is glued along a line at
 * alpha from the spine and meets the other on the ridge, at right angles to its glue line. Returns unit vectors
 * { gR, gL, v } (glue lines and ridge, in the book's frame). theta = PI: the ridge is vertical; theta = 0: everything
 * lies flat between the pages. Rigid: |gR.v| = |gL.v| = 0 at every angle.
 */
export function vfoldFrame(theta, alpha) {
  const ca = Math.cos(alpha), sa = Math.sin(alpha), ch = Math.cos(theta / 2), sh = Math.sin(theta / 2);
  const gR = new THREE.Vector3(sa, 0, ca);
  const gL = new THREE.Vector3(sa * Math.cos(theta), sa * Math.sin(theta), ca);
  const v = new THREE.Vector3(ca * ch, ca * sh, -sa * ch).normalize();
  return { gR, gL, v };
}

export function book(H, { x = 0, z = 0, yaw = 0, w = 16, d = 22, board = 0.22, block = 0.5, margin = 0.45, gap = 0.05,
  cover = '#3f6f78', cloth = null, edge = '#efe6d2', paintR = null, paintL = null, title = null, stock = '#f7f0e0', sound = 1 } = {}) {
  const root = new THREE.Group(); root.name = 'book'; root.position.set(x, 0, z); root.rotation.y = yaw; H.scene.add(root);
  const pageTop = board + block, print = H.cardOpts(0, 0, 1, true);
  const clothMat = paperMaterial({ color: cloth || cover, map: H.paper.map, normalMap: H.paper.normalMap, normalScale: 0.6 });
  const edgeMat = paperMaterial({ color: edge, map: H.paper.map, normalMap: H.paper.normalMap, normalScale: 0.3 });
  const shadowy = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };
  const rect = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  // a flat printed sheet lying face up in a group (card y -> -z, so a page's paint has its top away from the camera)
  const sheet = (pts, paint, parent) => {
    const c = makeCard(pts, { ...print, paint: paint || ((P) => { P.fill?.(stock); P.felt?.(0.4); }), contact: null, folds: [] });
    c.rotation.x = -Math.PI / 2; c.position.y = 0.004; parent.add(c); return c;
  };

  // the right half: board, page block, page; its surface group
  const R = new THREE.Group(); root.add(R);
  R.add(shadowy(new THREE.Mesh(new THREE.BoxGeometry(w + margin, board, d + 2 * margin).translate((w + margin) / 2, board / 2, 0), clothMat)));
  R.add(shadowy(new THREE.Mesh(new THREE.BoxGeometry(w, block, d).translate(w / 2 + 0.04, board + block / 2, 0), edgeMat)));
  const right = new THREE.Group(); right.position.y = pageTop; R.add(right);
  sheet(rect(0, w, -d / 2, d / 2), paintR, right);

  // the left half turns about the spine, a hair above the right page (the pieces lie between when closed)
  const Lp = new THREE.Group(); Lp.position.y = pageTop + gap; root.add(Lp);
  Lp.add(shadowy(new THREE.Mesh(new THREE.BoxGeometry(w + margin, board, d + 2 * margin).translate(-(w + margin) / 2, -block - board / 2, 0), clothMat)));
  Lp.add(shadowy(new THREE.Mesh(new THREE.BoxGeometry(w, block, d).translate(-w / 2 - 0.04, -block / 2, 0), edgeMat)));
  const left = new THREE.Group(); Lp.add(left);
  sheet(rect(-w, 0, -d / 2, d / 2), paintL, left);
  if (title) {   // the cover's outside, upright to a camera at +z when the book is closed
    const c = makeCard(rect(0, w + margin, -d / 2 - margin, d / 2 + margin), { ...print, paint: title, contact: null, folds: [] });
    c.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)));
    c.position.y = -block - board - 0.006; Lp.add(c);
  }
  // the spine: a cloth strip under the gutter
  R.add(shadowy(new THREE.Mesh(new THREE.BoxGeometry(0.5, board * 0.9, d + 2 * margin).translate(0, board * 0.45, 0), clothMat)));

  // the spread angle: a schedule of moves, each an eased spring from the angle it starts at
  const moves = [];   // { t0, dur, to }
  const theta = (t) => {
    let th = 0;
    for (const m of moves) {
      if (t < m.t0) break;
      const from = th, s = snap((t - m.t0) / Math.max(0.2, m.dur) * 1.15, { hz: 1.05, zeta: 0.55 });
      if (m.to > from) {   // opening: the cover lands on the table and bounces once off it
        const k = s <= 1 ? s : 1 - (s - 1) * 0.6;
        th = from + (m.to - from) * k;
      } else th = from + (m.to - from) * Math.min(1, s);
    }
    return Math.min(Math.PI, Math.max(0, th));
  };
  const timeAt = (a, after = 0) => { for (let t = after; t < after + 600; t += 1 / 240) if (theta(t) >= a) return t; return Infinity; };
  const apply = (th) => { Lp.rotation.z = th - Math.PI; for (const f of follow) f(th); };
  const follow = [];
  const B = { root, right, left, leftHalf: Lp, pageTop, w, d, theta, timeAt,
    open(t0, dur = 1.8) { moves.push({ t0, dur, to: Math.PI }); moves.sort((a, b) => a.t0 - b.t0); H.cue(t0, () => H.recordFlap?.({ size: sound, up: true })); return B; },
    close(t0, dur = 1.6) { moves.push({ t0, dur, to: 0 }); moves.sort((a, b) => a.t0 - b.t0); H.cue(t0, () => H.recordFlap?.({ size: sound, up: false })); return B; },
    /** the pieces stand one by one as the spread passes from..to degrees (in list order, or sorted by key) */
    rise(list, { from = 60, to = 165, after = 0, key = null } = {}) {
      const L = key ? [...list].sort((a, b) => key(a) - key(b)) : list;
      L.forEach((h, i) => { const a = rad(from + (to - from) * (L.length > 1 ? i / (L.length - 1) : 0)); const t = timeAt(a, after); if (Number.isFinite(t)) H.cue(t, () => H.fold(h, true, 0)); });
      return L;
    },
    /** fold them flat as the spread closes past from..to degrees (from > to) */
    fall(list, { from = 150, to = 40, after = 0 } = {}) {
      list.forEach((h, i) => { const a = rad(from + (to - from) * (list.length > 1 ? i / (list.length - 1) : 0)); let t = after; for (; t < after + 600; t += 1 / 240) if (theta(t) <= a) break; H.cue(t, () => H.fold(h, false, 0)); });
      return list;
    },
    /**
     * vfold({ z, alpha, pts, paint, back }): a centrepiece standing across the gutter on a symmetric V-fold: pts is the
     * whole outline (x = 0 on the ridge, y up from the page), cut in two along x = 0; each half is glued along a line at
     * alpha degrees from the spine (60-75: nearly facing the camera; 30-45: a deep V). The halves meet on the ridge at
     * z (page coords), the V opening toward +z. Returns { group, R, L }.
     */
    vfold({ z: z0 = 0, alpha = 64, pts, paint, back = 'kraft', ...o } = {}) {
      const al = rad(alpha), g = new THREE.Group(); g.position.set(0, pageTop + gap / 2, z0); root.add(g);
      const half = (side) => makeCard(clipHalf(pts, side), { ...print, paint, back, folds: ['bottom'], ...o });
      const cR = half(1), cL = half(-1); g.add(cR, cL);
      const m = new THREE.Matrix4(), X = new THREE.Vector3(), Z = new THREE.Vector3();
      follow.push((th) => {
        const { gR, gL, v } = vfoldFrame(th, al);
        // the right half: card x along its glue line, card y along the ridge; its print faces the V's open side
        X.copy(gR); Z.crossVectors(X, v); m.makeBasis(X, v, Z); cR.quaternion.setFromRotationMatrix(m);
        X.copy(gL).negate(); Z.crossVectors(X, v); m.makeBasis(X, v, Z); cL.quaternion.setFromRotationMatrix(m);
      });
      return { group: g, R: cR, L: cL };
    },
  };
  H.onStep((t) => apply(theta(t)));
  H.onRestart(() => apply(theta(0)));
  apply(0);
  return B;
}
