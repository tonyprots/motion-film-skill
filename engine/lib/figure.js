// A person sculpted in code: skeleton, head, hands, hair, pose. No clothes here: they come from wardrobe.js or from you.
//   figure({ face, skin, hair, outfit, ... }) -> { root, parts, pose }   y = 0 is the floor, the face looks to +z.
// Read references/figures.md first. Geometry is built once per page and shared: build people behind the loading screen.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { surface } from './surfaces.js';
import { sculpt, build, gradient, onFront, mirrorX, strand, clamp, sstep, len, bell, smin, cmin, smax, sph, ell, rcone, cap, rbox } from './sculpt.js';
const { sin, cos, sqrt, abs, min, max, atan2, floor, round, PI } = Math;

// ---------- skeleton: rest pose, model metres (the figure is 1.28 tall, `height` scales it) ----------
export const J = {
  hip: [0.078, 0.53, 0], knee: [0.08, 0.29, 0.004], ankle: [0.08, 0.085, -0.004], pelvis: [0, 0.52, 0],
  shoulder: [0.168, 0.85, -0.006], elbow: [0.198, 0.665, -0.012], wrist: [0.212, 0.49, 0.004], neck: [0, 0.905, -0.004],
};
const LEG = 1.2, ARM = 0.9, FLAT = 1.28, TALL = 1.28; // legs longer than sculpted, sleeves thinner, torso flattened front to back
const BONES = { // joint the part turns around, stretch, default box and step for sculpt()
  torso: { j: J.pelvis, lo: [-0.26, 0.42, -0.2], hi: [0.26, 0.96, 0.2], step: 0.0046 },
  pelvis: { j: J.pelvis, k: [0.97, 1, 1], lo: [-0.2, 0.36, -0.16], hi: [0.2, 0.65, 0.16], step: 0.0075 },
  thigh: { j: J.hip, k: [0.98, LEG, 1], lo: [0, 0.2, -0.11], hi: [0.18, 0.57, 0.11], step: 0.0062, pair: true },
  shin: { j: J.knee, k: [1, LEG, 1], lo: [0, 0.04, -0.11], hi: [0.17, 0.37, 0.11], step: 0.0058, pair: true },
  foot: { j: J.ankle, lo: [0, -0.01, -0.1], hi: [0.16, 0.24, 0.18], step: 0.0036, pair: true },
  upperArm: { j: J.shoulder, k: [ARM, 1, ARM], lo: [0.08, 0.59, -0.1], hi: [0.29, 0.94, 0.1], step: 0.0055, pair: true },
  foreArm: { j: J.elbow, lo: [0.11, 0.44, -0.09], hi: [0.29, 0.74, 0.09], step: 0.005, pair: true },
  head: { j: J.neck, lo: [-0.17, 0.92, -0.2], hi: [0.17, 1.26, 0.21], step: 0.0042 },
};
const COARSE = 2.1; // step of a distant figure

// The torso every garment follows. waist: narrower waist and shoulders; belly: 0..1; broad: shoulders, metres.
function bodyOf({ waist = false, belly = 0, broad = 0 }, lo) {
  const w = 0.137 + broad;
  const torso = waist ? (x, y, z) => {
    const zz = z * FLAT; let d = smin(rcone(x, y, zz, 0, 0.5, 0, 0, 0.605, 0, 0.142, 0.109), rcone(x, y, zz, 0, 0.625, 0, 0, 0.775, -0.004, 0.109, 0.128), 0.03);
    d = smin(d, rcone(abs(x), y, zz, 0, 0.846, -0.01, w - 0.008, 0.82, -0.01, 0.05, 0.047), 0.06); d = smin(d, ell(x, y, z, 0, 0.758, 0.05, 0.098, 0.052, 0.068), 0.05);
    if (belly) d = smin(d, ell(x, y, z, 0, 0.62, 0.02, 0.13 * belly, 0.1, 0.105), 0.06);
    return smin(d, rcone(x, y, z, 0, 0.84, -0.008, 0, 0.862, -0.004, 0.06, 0.052), 0.03);
  } : (x, y, z) => {
    const zz = z * FLAT; let d = smin(rcone(x, y, zz, 0, 0.52, 0, 0, 0.785, -0.008, 0.139, 0.138), rcone(abs(x), y, zz, 0, 0.846, -0.01, w, 0.817, -0.01, 0.056, 0.052), 0.065);
    if (belly) d = smin(d, ell(x, y, z, 0, 0.638, 0.034 * belly, 0.128, 0.105, 0.108 + 0.004 * belly), 0.05);
    return smin(d, rcone(x, y, z, 0, 0.84, -0.008, 0, 0.862, -0.004, 0.066, 0.054), 0.03);
  };
  // soft folds; a - depth, f - folds per metre
  const folds = lo ? () => 0 : (x, y, z, a, f) => { const t = atan2(x, z); return a * sin(y * f + sin(t * 3) * 1.4) * cos(t * 2 + y * 9); };
  return { J, lo, torso, folds, waist, belly, key: `${+waist}_${belly}_${broad}` };
}

// ---------- faces ----------
// scale of the head; neck width; jaw width; sq 2 = oval, 2.5 = square; long chin; cheek, bone (cheekbone), corner (of the jaw), ridge (brow);
// nose [width, length, bridge: + hump - snub, tip]; eye: x, y, r, sy (openness of the cut), tilt, open and low (lids), iris; mouth [width, smile, fullness]; brow [thickness, height, tilt]
const face = (scale, o, eye, nose, mouth, brow) => ({ scale, neck: 0.9, jaw: 0.92, sq: 2.2, cheek: 0.5, bone: 0.3, corner: 0.2, ridge: 0.6, ear: 1, lash: 0.6, ...o, long: 0.9 + 0.6 * ((o.long ?? 1.04) - 1), eye: { x: 0.042, y: 1.055, r: 0.018, sy: 0.9, tilt: 0.02, iris: 'brown', ...eye, open: (eye.open ?? 0.62) + 0.08, low: (eye.low ?? 0.56) - 0.02 }, nose, mouth: [mouth[0] * 1.25, mouth[1] * 0.95, mouth[2]], brow });
export const FACES = [
  face([0.95, 1.04, 0.98], { neck: 0.93, sq: 2.25, long: 1.08, corner: 0.3, ridge: 0.8 }, { x: 0.041, sy: 0.92, open: 0.7, low: 0.62 }, [1, 1.15, 0.2, 1], [1.15, 1.1, 1], [1.15, 0, 0]),
  face([0.92, 1.01, 0.95], { neck: 0.8, jaw: 0.88, sq: 2.1, cheek: 0.6, corner: 0.12, ridge: 0.3, lash: 1.6 }, { x: 0.0435, r: 0.0202, sy: 0.88, tilt: 0.12, open: 0.64, low: 0.58, iris: 'dark' }, [0.95, 0.9, -0.2, 0.95], [1.08, 1.2, 1.55], [0.85, -0.002, 0.05]),
  face([1.0, 1.03, 1.0], { neck: 1, jaw: 0.99, sq: 2.4, long: 1.12, bone: 0.45, corner: 0.5, ridge: 1.1 }, { r: 0.0168, sy: 0.8, tilt: 0.05, open: 0.6, low: 0.52, iris: 'hazel' }, [1.25, 1.35, 0.4, 1.12], [1.2, 0.7, 1], [1.6, -0.004, -0.06]),
  face([1.0, 0.99, 0.96], { neck: 0.84, jaw: 0.92, sq: 2.25, long: 1.0, cheek: 0.6, bone: 0.7, ridge: 0.3, lash: 1.2 }, { r: 0.0172, sy: 0.72, tilt: 0.12, low: 0.5, iris: 'dark' }, [1.05, 0.8, -0.2, 0.95], [1.05, 1.0, 1.2], [0.95, 0.002, 0.05]),
  face([0.89, 1.07, 0.95], { neck: 0.86, jaw: 0.95, sq: 2.15, long: 1.05, ridge: 0.5 }, { x: 0.043, r: 0.0194, sy: 0.94, tilt: 0.05, iris: 'blue' }, [0.8, 1.0, -0.2, 0.85], [1.05, 1.5, 0.9], [1.05, -0.002, 0.02]),
  face([1.02, 0.97, 1.0], { neck: 0.92, jaw: 0.98, sq: 2.1, long: 1.0, cheek: 0.75, bone: 0, corner: 0, ridge: 0.3, lash: 1.2 }, { x: 0.039, r: 0.0185, sy: 0.92, tilt: -0.05, open: 0.66, iris: 'grey' }, [1.1, 0.95, -0.15, 1.1], [1.12, 1.3, 1.15], [0.95, 0.001, -0.05]),
  face([0.92, 1.08, 0.97], { neck: 0.86, jaw: 0.91, sq: 2.35, long: 1.12, cheek: 0.15, bone: 0.55, corner: 0.35, ridge: 0.9 }, { x: 0.0405, r: 0.0168, sy: 0.86, tilt: 0, low: 0.54, iris: 'hazel' }, [0.9, 1.35, 0.1, 0.92], [1.0, 0.8, 0.85], [1.2, 0.002, -0.03]),
  face([0.9, 1.07, 0.98], { neck: 0.8, jaw: 0.87, long: 1.08, cheek: 0.25, bone: 0.65, corner: 0.15, ridge: 0.5, lash: 1.4 }, { x: 0.0415, r: 0.0188, sy: 0.84, tilt: 0.09, low: 0.55, iris: 'dark' }, [0.85, 1.3, 0.5, 0.88], [1.05, 0.9, 1.35], [1.15, -0.001, 0.02]),
  face([1.04, 1.0, 1.04], { neck: 1.12, jaw: 1.07, sq: 2.45, long: 1.03, corner: 0.6, ridge: 1.2, ear: 1.15 }, { r: 0.0165, sy: 0.88, low: 0.52, iris: 'dark' }, [1.45, 1.05, 0, 1.25], [1.3, 1.0, 1.35], [1.5, -0.002, -0.02]),
  face([0.9, 1.03, 0.94], { neck: 0.78, jaw: 0.8, sq: 2.1, long: 1.0, cheek: 0.55, bone: 0.35, corner: 0, ridge: 0.2, lash: 1.6 }, { x: 0.0425, r: 0.0194, sy: 0.92, tilt: 0.08, open: 0.57, low: 0.62, iris: 'green' }, [0.7, 0.85, -0.9, 0.78], [1.02, 1.3, 1.4], [0.75, 0.002, 0.03]),
  face([0.93, 0.96, 0.95], { neck: 0.8, jaw: 0.88, sq: 2.15, long: 0.94, cheek: 0.7, bone: 0, corner: 0, ridge: 0.3, ear: 1.2 }, { x: 0.0415, r: 0.0197, sy: 0.96, tilt: 0, low: 0.64, iris: 'brown' }, [0.85, 0.8, -0.8, 0.95], [1.3, 1.45, 0.85], [0.95, 0.004, 0.03]),
  face([0.99, 1.02, 1.03], { neck: 0.95, jaw: 0.97, sq: 2.3, long: 1.06, cheek: 0.6, bone: 0.4, ridge: 1.3 }, { x: 0.0395, r: 0.0155, sy: 0.88, tilt: -0.09, open: 0.6, low: 0.48, iris: 'grey' }, [1.35, 1.4, 0.6, 1.3], [1.08, 1.0, 0.8], [1.8, 0, -0.08]),
];
const EYE_R = 0.0196, NOSE_Y = 1.031, MOUTH_Y = 0.992, WHO = new Map();
function headOf(id) {
  if (WHO.has(id)) return WHO.get(id); const f = FACES[id], E = f.eye;
  const base = (x, y, z) => { // skull, jaw, chin, cheeks
    if (y < 0.985) y = 0.985 - (0.985 - y) / f.long; const ax = abs(x) / (1.03 + (f.jaw - 0.99) * sstep(1.065, 0.945, y) - 0.03 * sstep(0.99, 1.05, y)); let d = ell(ax, y, z, 0, 1.062, -0.004, 0.114, 0.126, 0.121);
    const q = f.sq, jx = ax / 0.087, jy = abs(y - 1.003) / 0.08, jz = abs(z - 0.03) / 0.092; if ((max(jx, jy, jz) - 1) * 0.082 < d + 0.085) d = cmin(d, ((jx ** q + jy ** q + jz ** q) ** (1 / q) - 1) * 0.082, 0.085);
    d = cmin(d, ell(ax, y, z, 0, 0.953, 0.066, 0.043 + 0.012 * f.corner, 0.029, 0.036), 0.055);
    if (f.cheek) d = cmin(d, ell(ax, y, z, 0.055, 1.014, 0.08, 0.037 * f.cheek, 0.032 * f.cheek, 0.031 * f.cheek), 0.055);
    if (f.bone) d = cmin(d, cap(ax, y, z, 0.06, 1.024, 0.078, 0.092, 1.034, 0.034, 0.0165 * f.bone), 0.05);
    if (f.corner) d = cmin(d, sph(ax, y, z, 0.066, 0.972, 0.026, 0.021 * f.corner), 0.055);
    return cmin(d, cap(ax, y, z, 0, 1.083, 0.099 + 0.004 * f.ridge, 0.068, 1.085, 0.077 + 0.004 * f.ridge, 0.0115), 0.06);
  };
  const eye = { x: E.x, y: E.y, z: onFront(base, E.x, E.y) - 0.6 * E.r }, NZ = onFront(base, 0, NOSE_Y), MZ = onFront(base, 0, MOUTH_Y), [nw, nl, nb, nt] = f.nose, tip = NZ + 0.0085 * nl, [mw, , mf] = f.mouth, ear = f.ear;
  const far = (x, y, z, cx, cy, cz, R, d, k) => len(x - cx, y - cy, z - cz) - R > abs(d) + k; // details are computed only near them
  const field = (x, y, z) => {
    const ax = abs(x); let d = base(x, y, z);
    if (!far(ax, y, z, eye.x, eye.y, eye.z, E.r + 0.004, d, 0.008)) { const c = cos(E.tilt), n = sin(E.tilt), ex = ax - eye.x, ey = y - eye.y, r = E.r + 0.0014; d = smax(d, -ell(ex * c + ey * n, ey * c - ex * n, z - eye.z, 0, 0, 0, r, r * E.sy, r), 0.007); }
    if (!far(x, y, z, 0, 1.046, NZ + 0.004, 0.042, d, 0.014)) {
      d = cmin(d, rcone(x, y, z, 0, 1.07, NZ - 0.004, 0, NOSE_Y + 0.006, tip - 0.001, 0.0066 * (0.6 + 0.4 * nw), 0.0088 * (0.5 + 0.5 * nw)), 0.024);
      if (nb > 0) d = cmin(d, sph(x, y, z, 0, NOSE_Y + 0.021, NZ + 0.0053 * nl, 0.0072 * (0.7 + 0.5 * nb)), 0.02);
      d = cmin(d, sph(x, y, z, 0, NOSE_Y - 0.003 * max(nb, 0) + 0.004 * max(-nb, 0), tip, 0.0108 * nt), 0.015);
      d = cmin(d, ell(ax, y, z, 0.0112 * nw, NOSE_Y - 0.0055, NZ + 0.0015, 0.0072 * (0.5 + 0.5 * nw), 0.0066, 0.0078), 0.011);
    }
    if (!far(x, y, z, 0, MOUTH_Y, MZ - 0.002, 0.034, d, 0.005)) d = smin(smin(d, ell(x, y, z, 0, MOUTH_Y + 0.0056, MZ - 0.0016, 0.017 * mw, 0.0042, 0.003 * mf), 0.004), ell(x, y, z, 0, MOUTH_Y - 0.006, MZ - 0.0022, 0.014 * mw, 0.0048, 0.0034 * mf), 0.005);
    if (!far(ax, y, z, 0.114, 1.04, -0.012, 0.042 * ear, d, 0.008)) {
      const ux = ax - 0.108, uz = z + 0.012, uy = y - 1.043, u = ux * 0.955 + uz * 0.296, w = uz * 0.955 - ux * 0.296;
      let e = smin(ell(u, uy, w, 0.006 * ear, 0, -0.003, 0.0095, 0.031 * ear, 0.02 * ear), ell(u, uy, w, 0.0045, -0.025, 0, 0.006, 0.0085, 0.0075), 0.006);
      d = smin(d, smax(e, -ell(u, uy, w, 0.0145 * (0.6 + 0.4 * ear), 0.002, -0.002, 0.0062, 0.019 * ear, 0.0115 * ear), 0.004), 0.008);
    }
    return smin(d, rcone(x, y, z, 0, 0.84, -0.01, 0, 0.98, -0.004, 0.046 * f.neck, 0.05 * f.neck), 0.016);
  };
  const o = { id, f, base, field, eye, NZ, MZ }; WHO.set(id, o); return o;
}
const LID = EYE_R + 0.0015, lidF = (x, y, z) => smax(abs(len(x, y, z) - LID) - 0.0011, -y, 0.001); // half a shell, turned by blinking

// ---------- hands: from the wrist down -y, palm to -x, thumb to +z ----------
const FINGER = [ // root, three bones, radii, spread
  [[0.0005, -0.056, 0.0142], [0.02, 0.0128, 0.0105], [0.0061, 0.0056, 0.0051], 0.07], [[0.0008, -0.0585, 0.0046], [0.022, 0.0138, 0.0112], [0.0063, 0.0058, 0.0052], 0],
  [[0.0005, -0.0575, -0.0048], [0.021, 0.0132, 0.0108], [0.006, 0.0055, 0.005], -0.06], [[0, -0.0535, -0.0138], [0.0165, 0.0102, 0.0092], [0.0054, 0.0049, 0.0045], -0.15]];
export const HANDS = { // f: bend of every joint, radians; th: thumb; ab: thumb away from the palm; sp: spread
  rest: { f: [[0.5, 0.72, 0.42], [0.6, 0.8, 0.46], [0.68, 0.84, 0.5], [0.76, 0.86, 0.5]], th: [0.3, 0.42, 0.32], ab: -0.05, sp: 0.4 },
  point: { f: [[0.04, 0.04, 0.03], [1.45, 1.7, 0.9], [1.5, 1.7, 0.9], [1.45, 1.65, 0.85]], th: [0.75, 0.55, 0.35], ab: -0.1, sp: 0.6 },
  open: { f: [[0.06, 0.08, 0.05], [0.05, 0.07, 0.05], [0.07, 0.09, 0.06], [0.1, 0.1, 0.07]], th: [0.05, 0.08, 0.08], ab: 0.75, sp: 1.9 },
  type: { f: [[0.3, 0.55, 0.3], [0.32, 0.58, 0.3], [0.34, 0.58, 0.32], [0.36, 0.55, 0.32]], th: [0.15, 0.2, 0.15], ab: 0.3, sp: 1 },
  hold: { f: [[0.75, 0.8, 0.4], [0.78, 0.84, 0.42], [0.8, 0.86, 0.44], [0.84, 0.86, 0.46]], th: [0.12, 0.2, 0.2], ab: 0.7, sp: 0.5 },
};
function handOf(name) {
  const H = HANDS[name], groups = [], tips = [];
  const chain = (p, n, dir, L, R) => { const S = []; for (let k = 0; k < n; k++) { const v = dir(k), l = len(...v), q = p.map((c, i) => c + v[i] / l * L[k]); S.push([...p, ...q, R[k], R[k + 1] ?? R[k] * 0.92]); p = q; } tips.push(p);
    const c = [0, 1, 2].map(i => S.reduce((a, s) => a + s[i] + s[i + 3], 0) / (2 * n)); groups.push({ S, c, R: max(...S.map(s => max(len(s[0] - c[0], s[1] - c[1], s[2] - c[2]), len(s[3] - c[0], s[4] - c[1], s[5] - c[2])) + s[6])) }); };
  FINGER.forEach(([root, L, R, sp], i) => { let a = 0; const s = sp * H.sp; chain(root, 3, k => { a += H.f[i][k]; return [-sin(a), -cos(a) * cos(s), cos(a) * sin(s)]; }, L, R); });
  { const A = [-0.18, -0.7, 0.62 + 0.3 * H.ab], B = [-0.88, -0.12, -0.42], a = len(...A), b = len(...B); let t = 0; chain([-0.0035, -0.015, 0.0155], 3, k => { if (k) t += H.th[k - 1] * (k === 1 ? 1.5 : 1); return A.map((v, i) => v / a * cos(t) + B[i] / b * sin(t)); }, [0.022, 0.0165, 0.014], [0.0084, 0.0069, 0.0061, 0.0056]); }
  const cg = cos(0.35), sg = sin(0.35), W = J.wrist;
  const field = (X, Y, Z) => {
    const rx = X - W[0], rz = Z - W[2], x = rx * cg + rz * sg, y = Y - W[1], z = rz * cg - rx * sg;
    let d = smin(rbox(x, y, z, -0.0005, -0.034, 0.0002, 0.0098, 0.0235, 0.0205, 0.0085), cap(x * 1.25, y, z, 0, 0.03, 0, 0, -0.006, 0, 0.0165), 0.012);
    d = smin(smin(d, ell(x, y, z, -0.0045, -0.024, 0.0125, 0.0085, 0.017, 0.0095), 0.008), ell(x, y, z, -0.004, -0.041, -0.013, 0.0068, 0.016, 0.0068), 0.006);
    for (const [b, , r] of FINGER) d = smin(d, sph(x, y, z, b[0] + 0.0035, b[1] + 0.003, b[2], r[0] * 0.95), 0.004);
    for (const g of groups) if (len(x - g.c[0], y - g.c[1], z - g.c[2]) - g.R < d + 0.01) for (const s of g.S) d = smin(d, rcone(x, y, z, ...s), 0.004);
    return d;
  };
  const T = tips.map(p => [p[0] * cg - p[2] * sg + W[0], p[1] + W[1], p[0] * sg + p[2] * cg + W[2]]);
  return { field, color(x, y, z) { let w = 0; for (const t of T) w = max(w, 1 - len(x - t[0], y - t[1], z - t[2]) / 0.011); return SKIN.clone().lerp(BLUSH, 0.28 * w * w).toArray(); } };
}

// ---------- hair: a smooth dark base and hundreds of tapering locks growing out of it ----------
// u - volume before the cut; out - the hairline (negative inside); dir - where a lock lies; n, len, w - number, length, width;
// fr - extra locks along the edge; jit - untidiness; lift - volume; free - how far tips leave the head; rec - the base stops this far behind the line; root - how far past the line a root may stand
const line = (o, x, y, z) => o[0] + o[1] * sstep(-0.06, 0.12, z) - 0.02 * sstep(0.06, 0.12, abs(x)) * sstep(-0.02, 0.06, z) - y;
const aroundEar = (x, y, z) => -ell(abs(x), y, z, 0.13, 1.043, -0.012, 0.03, 0.038, 0.027);
const egg = (x, y, z, e) => ell(x, y, z, 0, 1.05 + e[0], -0.002, e[1], e[2], e[3]);
const front = (x, y, z, top) => top - y - 4 * max(0, 0.05 - z);
const pulled = (c, r, top, rise = 0.22) => ({ // drawn back into a bun: c, r
  u: (x, y, z) => smin(smin(egg(x, y, z, [0.003, 0.1235, 0.1385, 0.1315]), ell(x, y, z, ...top), 0.04), sph(x, y, z, ...c, r), 0.012),
  out: (x, y, z) => max(line([0.985, 0.135], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.137 - 9 * x * x)),
  dir: (x, y, z) => { const f = sstep(0, 0.09, z), dx = (c[0] - x) * (1 - 0.5 * f), dy = c[1] - y + rise * f, dz = c[2] - z, l = len(dx, dy, dz), w = sstep(r * 1.5, r * 1.05, l); return [dx / l * (1 - w) + w * (dy + dz) / l, dy / l * (1 - w) - w * dx / l, dz / l * (1 - w) - w * dx / l]; },
  n: 960, len: [0.055, 0.095], w: 0.0056, jit: 0.08, lift: 0.0035, free: 0.02, rec: 0.008 });
const beardOf = (H, u, top, o) => ({ c: [0, 0.99, 0.02], beard: true, u, out: (x, y, z) => { const ax = abs(x); return max(y - (top + 0.6 * max(0, ax - 0.045) + 0.004 * sin(ax * 170)), 0.004 - z, -ell(ax, y, z, 0, MOUTH_Y - 0.001, H.MZ, 0.027, 0.0115, 0.03)); }, dir: (x, y, z) => [-0.25 * x / 0.08, -1, 0.33 * sstep(0.02, 0.09, z)], fr: 130, rec: 0.005, ...o });
const CUTS = {
  under: () => ({ u: (x, y, z) => egg(x, y, z, [0.004, 0.1225, 0.132, 0.129]), out: (x, y, z) => max(line([0.984, 0.145], x, y, z), aroundEar(x, y, z), y - 1.122 + (z < 0 ? 0.36 : 0.14) * z), dir: (x, y, z) => [0.15 * x / 0.12, -1, -0.45 * sstep(-0.05, 0.05, z)], n: 330, len: [0.028, 0.055], w: 0.0062, jit: 0.28, lift: 0.003, free: 0.25 }),
  slick: () => ({ u: (x, y, z) => smin(egg(x, y, z, [0.006, 0.123, 0.133, 0.13]), ell(x, y, z, 0, 1.163, -0.004, 0.088, 0.034, 0.098), 0.045), out: (x, y, z) => max(line([0.985, 0.158], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.132 - 0.5 * max(0, abs(x) - 0.03) + 0.012 * bell(abs(x), 0.05, 0.018))),
    dir: (x, y, z) => { const k = sstep(1.09, 1.15, y); return [0.35 * x / 0.12, -0.75 * (1 - k) - 0.1 + 1.6 * sstep(0.02, 0.08, z) * k, -1]; }, n: 700, len: [0.05, 0.1], w: 0.0056, jit: 0.12, lift: 0.005, free: 0.05, rec: 0.008 }),
  mop: () => ({ u: (x, y, z) => smin(smin(egg(x, y, z, [0.008, 0.124, 0.134, 0.13]), ell(x, y, z, 0.03, 1.164, 0.046, 0.074, 0.032, 0.06), 0.04), ell(x, y, z, -0.05, 1.152, 0.044, 0.05, 0.028, 0.054), 0.06), out: (x, y, z) => max(line([0.99, 0.15], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.118 - 0.12 * x - 0.5 * max(0, abs(x) - 0.055))),
    dir: (x, y, z) => { const k = sstep(1.1, 1.16, y), f = sstep(-0.04, 0.08, z); return [k * (0.9 + 0.3 * f) + 0.1 * x / 0.12, k * 1.15 - 1, k * (0.75 * f - 0.5 * (1 - f)) - 0.25 * (1 - k)]; }, n: 980, len: [0.045, 0.095], w: 0.0066, jit: 0.3, lift: 0.009, free: 0.4, rec: 0.012 }),
  ring: () => ({ u: (x, y, z) => egg(x, y, z, [0, 0.1235, 0.13, 0.129]), out: (x, y, z) => max(line([0.985, 0.12], x, y, z), aroundEar(x, y, z), max(y - 1.1 + 0.35 * max(0, z) - 0.003 * sin(x * 61 + z * 47) * sin(x * 143 + 1), z - 0.034)), dir: x => [0.4 * x / 0.12, -0.7, -0.7], n: 560, len: [0.026, 0.05], w: 0.006, jit: 0.34, lift: 0.007, free: 0.6 }),
  crop: () => ({ u: (x, y, z) => smin(egg(x, y, z, [0.004, 0.1235, 0.1385, 0.1325]), ell(x, y, z, 0, 1.158, 0.02, 0.08, 0.03, 0.08), 0.04), out: (x, y, z) => max(line([0.995, 0.15], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.133 - 0.42 * max(0, abs(x) - 0.052))),
    dir: (x, y, z) => { const k = sstep(1.13, 1.17, y); return [0.5 * x / 0.12, k - 1, k * 1.1 - 0.35 * (1 - k)]; }, n: 820, len: [0.022, 0.04], w: 0.0054, jit: 0.24, lift: 0.005, free: 0.3, rec: 0.001, root: 0.001 }),
  curly: () => ({ u: (x, y, z) => smin(egg(x, y, z, [0.01, 0.126, 0.137, 0.132]), ell(x, y, z, 0.01, 1.168, 0.03, 0.088, 0.036, 0.078), 0.045) + 0.0035 * sin(x * 105 + 1) * sin(y * 98) * sin(z * 102 + 2), out: (x, y, z) => max(line([1, 0.14], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.123 + 0.006 * sin(x * 95) - 0.4 * max(0, abs(x) - 0.05))),
    dir: CURL, n: 760, len: [0.03, 0.052], w: 0.0058, jit: 0.9, lift: 0.013, free: 0.35, rec: 0.01 }),
  afro: () => ({ u: (x, y, z) => egg(x, y, z, [0.03, 0.158, 0.162, 0.156]) + 0.004 * sin(x * 82 + 1) * sin(y * 78) * sin(z * 80 + 2), out: (x, y, z) => max(line([0.99, 0.125], x, y, z), -ell(abs(x), y, z, 0.135, 1.035, 0.006, 0.05, 0.04, 0.034), front(x, y, z, 1.122 + 0.004 * sin(x * 95) - 0.4 * max(0, abs(x) - 0.055))),
    dir: CURL, n: 1250, len: [0.03, 0.05], w: 0.0062, jit: 0.9, lift: 0.012, free: 0.4, rec: 0.008 }),
  side: () => ({ u: (x, y, z) => smin(egg(x, y, z, [0.004, 0.1235, 0.1385, 0.1325]), ell(x, y, z, 0.022, 1.162, 0.03, 0.078, 0.03, 0.075), 0.04), out: (x, y, z) => max(line([0.985, 0.152], x, y, z), aroundEar(x, y, z), front(x, y, z, 1.136 - 0.1 * x - 0.45 * max(0, abs(x) - 0.045))),
    dir: (x, y, z) => { const k = sstep(1.1, 1.155, y), s = x > -0.05 ? 1 : -1; return [k * s + 0.1 * x / 0.12, k - 1, -0.45 * (1 - k) - 0.35 * k]; }, n: 700, len: [0.05, 0.09], w: 0.0052, jit: 0.07, lift: 0.004, free: 0.03, rec: 0.009 }),
  bun: () => pulled([0, 1.196, -0.066], 0.044, [0, 1.158, 0.016, 0.104, 0.05, 0.1]), knot: () => pulled([0, 1.196, -0.045], 0.036, [0, 1.162, 0.014, 0.088, 0.042, 0.09]),
  lowBun: () => pulled([0, 1.02, -0.146], 0.04, [0, 1.154, 0.012, 0.1, 0.038, 0.1], 0.36),
  bob: () => HANG(0.962, 0), long: () => HANG(0.872, 1),
};
const CURL = (x, y, z) => [sin(y * 88 + z * 60), sin(z * 84 + x * 66 + 2) - 0.25, sin(x * 90 + y * 58 + 4)];
const HANG = (end, l) => ({ u: (x, y, z) => { const d = smin(egg(x, y, z, [0.006, 0.128, 0.141, 0.1345]), ell(abs(x), y, z, 0.092, 1, -0.012, 0.04, 0.066, 0.076), 0.05); return l ? smin(d, ell(x, y, z, 0, 0.965, -0.075, 0.118, 0.13, 0.06), 0.05) : d; },
  out: (x, y, z) => max(end + 0.1 * max(0, z) + (l ? 1.1 * max(0, z + 0.02) : 0) - y, -ell(x, y, z, 0, 1.03, 0.14, 0.1, 0.098, 0.118), 0.03 - len(x, 0, z) + 0.05 * sstep(1, 0.96, y) - sstep(1.02, 1.06, y)),
  dir: (x, y, z) => { const k = sstep(1.08, 1.15, y), dx = x + 0.008, dz = z + 0.03, m = len(dx, dz, 0.004); return [k * dx / m + x * (1 - k), -1 + 0.6 * k, k * dz / m - 0.05]; }, n: 900 + 350 * l, len: [0.06, 0.1], w: 0.0058, jit: 0.09, lift: 0.004, free: 0.05, rec: 0.006 });
const BEARDS = {
  short: H => beardOf(H, (x, y, z) => smin(H.base(x, y, z) - 0.0075, ell(x, y, z, 0, 0.944 - 0.05 * (H.f.long - 1), 0.066, 0.042, 0.036, 0.036), 0.03), 0.984, { n: 620, len: [0.026, 0.058], w: 0.0048, jit: 0.26, lift: 0.005, free: 0.7 }),
  full: H => beardOf(H, (x, y, z) => smin(H.base(x, y, z) - 0.0095, ell(x, y, z, 0, 0.915, 0.074, 0.058, 0.064, 0.04), 0.04), 0.985, { n: 680, len: [0.036, 0.074], w: 0.0054, jit: 0.24, lift: 0.006, free: 0.6 }),
  goatee: H => ({ ...beardOf(H, (x, y, z) => smin(H.base(x, y, z) - 0.0045, ell(x, y, z, 0, 0.948 - 0.05 * (H.f.long - 1), 0.08, 0.02, 0.022, 0.018), 0.025), 0, { fr: 40, n: 300, len: [0.016, 0.032], w: 0.0036, jit: 0.16, lift: 0.003, free: 0.35, rec: 0.003 }), c: [0, 0.965, 0.045], out: (x, y, z) => max(len(x / 0.027, (y - 0.95) / 0.03, 0) * 0.027 - 0.027 + 0.0015 * sin(x * 400), 0.05 - z) }),
};
export const HAIR = Object.keys(CUTS), BEARD = [...Object.keys(BEARDS), 'stubble'];
const random = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function lockSet() {
  const P = [], N = [], C = [], S = [], I = [];
  return { add(pts, nrm, w0, flat, tone, id, rad, root, shade = 0.6) { // rest = (across, along, number): fine hairs are drawn by the shader
    const n = pts.length, b0 = P.length / 3; let b = [1, 0, 0];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1), p = pts[i], q = nrm[i], a = pts[max(0, i - 1)], e = pts[min(n - 1, i + 1)], T = [e[0] - a[0], e[1] - a[1], e[2] - a[2]], c = [q[1] * T[2] - q[2] * T[1], q[2] * T[0] - q[0] * T[2], q[0] * T[1] - q[1] * T[0]], l = len(...c); if (l > 1e-7) b = c.map(v => v / l);
      const w = w0 * (t < 0.35 ? root + (1 - root) * sstep(0, 0.35, t) : max(0.05, 1 - 0.95 * ((t - 0.35) / 0.65) ** 1.5)), k = tone * (shade + (1 - shade) * sstep(0, 0.45, t));
      for (let r = 0; r < rad; r++) { const A = r / rad * 2 * PI + 0.3, ca = cos(A), sa = sin(A), m = [0, 1, 2].map(j => b[j] * ca * 0.42 + q[j] * (sa * 0.7 + 1)), ml = len(...m) || 1; // half of the normal is the head's: the highlight lies softly
        for (let j = 0; j < 3; j++) { P.push(p[j] + (b[j] * ca + q[j] * sa * flat) * w); N.push(m[j] / ml); C.push(k); } S.push(ca, t, id); }
      if (i) for (let r = 0; r < rad; r++) { const s = (r + 1) % rad, o = b0 + (i - 1) * rad, u = b0 + i * rad; I.push(o + r, u + r, o + s, o + s, u + r, u + s); }
    }
  }, done: () => build(P, N, I, { color: C, rest: S }) };
}
function growLocks(o, H, lo) {
  const c = o.c || [0, 1.055, 0], rnd = random(round(o.n * 7 + o.w * 1e6)), B = lockSet(), edgeN = lo ? 0 : o.fr ?? 420, n = lo ? round(o.n * 0.38) : o.n + edgeN, wide = lo ? 1.6 : 1, seg = lo ? 4 : 6;
  // past the hairline the volume sinks to the skin: tips lie on the forehead instead of hanging in the air
  const G = (x, y, z) => { const u = o.u(x, y, z), k = sstep(-0.012, 0.016, o.out(x, y, z)); return k > 0 ? u + (max(H.base(x, y, z), u) - u) * k * 0.85 : u; };
  for (let i = 0, made = 0; made < n && i < n * 40; i++) {
    const y = 1 - 2 * ((i * 0.754877666) % 1), a = i * 2.399963, r = sqrt(1 - y * y), d = [r * cos(a), y, r * sin(a)]; let R = 0.24;
    for (let k = 0; k < 40; k++) { const q = G(c[0] + d[0] * R, c[1] + d[1] * R, c[2] + d[2] * R); if (q < 4e-4) break; R -= q * 0.8; if (R < 0.03) break; }
    let p = [c[0] + d[0] * R, c[1] + d[1] * R, c[2] + d[2] * R]; const e0 = o.out(...p), fringe = made >= n - edgeN;
    // The last ones are down: thin, short, pointed at the root, they cross the line at random depths, so the line is never a row of teeth.
    if (R < 0.03 || (fringe ? e0 > (o.root ?? 0.0035) || e0 < -0.02 || (!o.beard && p[2] < -0.02) : e0 > -0.003)) continue; made++;
    const edge = sstep(-0.02, 0, e0), L = (o.len[0] + (o.len[1] - o.len[0]) * rnd() ** 1.4) * (1 - 0.45 * edge) * (fringe ? 0.8 : 1), layer = rnd() * (fringe ? 0.5 : 1), up = o.lift * (0.35 + 0.65 * rnd()) * (fringe ? 0.45 : 1);
    const jx = o.jit * (1.1 * sin(p[0] * 61 + p[2] * 43 + 1.3) * sin(p[1] * 57 - p[2] * 38) + 0.9 * (rnd() - 0.5)), jy = (rnd() - 0.5) * 2 * o.jit, bend = (rnd() - 0.5) * 2 * o.jit, pts = [], nrm = [];
    for (let s = 0; s <= seg; s++) {
      const t = s / seg, m = gradient(G, ...p, 0.0015), h = -0.0022 + layer * 0.0022 + up * sin(min(1, t * 1.3) * PI * 0.62) - 0.0015 * t * t * (1 - o.free), g = G(...p), stick = s ? 1 - o.free * t * t : 1;
      p = p.map((v, k) => v - m[k] * (g - h) * stick); const hb = H.base(...p), clear = s ? 0.0012 : -0.0012; if (hb < clear) { const q = gradient(H.base, ...p, 0.0015); p = p.map((v, k) => v + q[k] * (clear - hb)); }
      pts.push(p); nrm.push(m); let v = o.dir(...p); const vl = len(...v), w = jx + bend * t * 1.4; v = v.map(q => q / vl);
      v = [v[0] + (m[1] * v[2] - m[2] * v[1]) * w, v[1] + (m[2] * v[0] - m[0] * v[2]) * w, v[2] + (m[0] * v[1] - m[1] * v[0]) * w];
      const dt = (v[0] * m[0] + v[1] * m[1] + v[2] * m[2]) * (1 - 0.5 * o.free * t); v = v.map((q, k) => q - m[k] * dt); const q = len(...v) || 1; p = p.map((k, j) => k + v[j] / q * L / seg); p[1] += jy * 0.0006 * t;
    }
    B.add(pts, nrm, o.w * wide * (0.55 + 0.75 * rnd()) * (fringe ? 0.42 : 1), 0.42, 0.74 + 0.5 * rnd() ** 1.5, made % 97, 4, edge > 0.3 ? 0.05 : 0.28, edge > 0.3 ? 0.85 : 0.6);
  }
  return B.done();
}
function moustache(H, lo) {
  const B = lockSet(), rnd = random(771), n = lo ? 14 : 96;
  for (const s of [1, -1]) for (let i = 0; i < n; i++) { const q = rnd(), v = rnd(), x0 = 0.0015 + 0.02 * q, L = (0.02 + 0.012 * rnd()) * (1 - 0.35 * q), pts = [], nrm = [];
    for (let k = 0; k <= 5; k++) { const t = k / 5, x = x0 + L * t, y = 1.0098 - 0.0035 * v - 0.012 * t * (0.5 + 0.5 * v) - 0.004 * q + (rnd() - 0.5) * 0.0006, z = onFront(H.base, x * s, y) + (0.0045 + 0.0035 * v) * (1 - 0.6 * t * t); pts.push([x * s, y, z]); nrm.push(gradient(H.base, x * s, y, z, 0.002)); }
    B.add(pts, nrm, 0.0027 * (lo ? 1.8 : 1) * (0.7 + 0.6 * rnd()), 0.6, 0.75 + 0.45 * rnd(), i, 4, 0.65); }
  return B.done();
}
function brows(H, lo) {
  const [w, up, tl] = H.f.brow, dx = H.eye.x - 0.042, B = lockSet(), rnd = random(379), n = lo ? 14 : 44, at = u => { const x = 0.018 + 0.046 * u + dx; return [x, 1.0935 + 0.0075 * sin(PI * (0.15 + 0.75 * u)) + up + tl * (x - 0.042) * 0.5]; };
  for (const s of [1, -1]) for (let i = 0; i < n; i++) { const u = i / n * 0.86, [x0, y0] = at(u), [x1, y1] = at(min(1, u + 0.16 + 0.1 * rnd())), v = (rnd() - 0.5) * 0.0052 * w * (1 - 0.55 * u), rise = 0.003 * (1 - u) * w * rnd(), pts = [], nrm = [];
    for (let k = 0; k <= 3; k++) { const t = k / 3, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t + v * (1 - 0.6 * t) + rise * t, z = onFront(H.field, x * s, y) + 0.0008 + 0.0012 * w * sin(PI * t) * rnd(); pts.push([x * s, y, z]); nrm.push(gradient(H.base, x * s, y, z, 0.002)); }
    B.add(pts, nrm, 0.0019 * w * (lo ? 2.6 : 1) * (0.7 + 0.6 * rnd()), 0.5, 0.75 + 0.4 * rnd(), i, 4, 0.65); }
  return B.done();
}
function lashes(s, k) {
  const R = LID + 0.0019, p = Array.from({ length: 9 }, (_, i) => { const a = (-1.25 + 2.5 * i / 8) * s; return [R * sin(a), -0.0003, R * cos(a)]; }), e = p[s > 0 ? 8 : 0], tail = [e[0] + 0.0022 * s, e[1] + 0.0012, e[2] - 0.0008];
  if (s > 0) p.push(tail); else p.unshift(tail); return strand(p, (s > 0 ? 0.0007 : 0.0013) * k, (s > 0 ? 0.0013 : 0.0007) * k, { flat: 0.7, out: [0, 1, 0], seg: 4, rad: 6 });
}

// ---------- skin, eyes, hair colour ----------
export const SKINS = ['#F9BDA3', '#F2A98C', '#E29A79', '#C87E5E', '#A6684D', '#84533E', '#694234'];
const SKIN = new THREE.Color('#F1CDB9'), BLUSH = new THREE.Color('#F0786A'), WHITE = new THREE.Color('#ffffff'), LIDS = SKIN.clone().lerp(BLUSH, 0.1).toArray();
const skinPaint = H => (x, y, z) => { const c = SKIN.clone(), ax = abs(x), b = max(0, 1 - len(ax - 0.064, y - 1.006, (z - 0.096) * 1.4) / 0.044);
  c.lerp(BLUSH, b * b * 0.42); c.lerp(BLUSH, 0.42 * max(0, 1 - len(x, y - NOSE_Y, z - H.NZ - 0.012) / 0.02)); return c.lerp(BLUSH, 0.22 * sstep(0.1, 0.12, ax) * sstep(0.98, 1.02, y) * sstep(1.08, 1.06, y)).toArray(); };
const memo = new Map(), once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
const WRAP = 'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );';
function skinMat(tone, hair, H) {
  return once(['skin', tone, hair, H.id].join(), () => {
    const c = new THREE.Color(tone), k = new THREE.Color(c.r / SKIN.r, c.g / SKIN.g, c.b / SKIN.b), h = new THREE.Color(hair).multiplyScalar(0.6);
    const m = surface({ space: 'rest', physical: true, colors: [k, h], base: { vertexColors: true, roughness: 0.62, sheen: 0.3, sheenRoughness: 0.6, sheenColor: c.clone().lerp(new THREE.Color('#ffb59c'), 0.4), clearcoat: 0 },
      extra: 'in float vHair; uniform vec4 uFace;', height: 'return fine(q * 700., 2, 1400.) * .0001;',
      // the mouth is drawn, not cut: a line that gets wider and paler with distance, darker lips, a shadow under them, nostrils
      paint: /* glsl */`col = cA * (.97 + .06 * fine(q * 60., 2, 120.)); rgh = 1. + .16 * (fine(q * 240., 2, 480.) - .5);
        if (q.y > .95 && q.y < 1.05 && q.z > .05 && abs(q.x) < .045) { float x = q.x / uFace.x, ax = abs(x), dy = q.y - ${MOUTH_Y} - .0064 * uFace.y * x * x / .000441, w = max(.0012, gPx * 1.1), k = smoothstep(.0235, .015, ax);
          float l = max((1. - smoothstep(w * .45, w, abs(dy) * (1.6 - .6 * k))) * smoothstep(.026, .02, ax) * min(1., .0026 / w), (1. - smoothstep(.0006, .002, length(vec2(ax - .0222, dy - .0003)))) * .7);
          float up = 1. - smoothstep(.75, 1., length(vec2(x / .0185, (dy - .0032) / .0036))), lw = 1. - smoothstep(.7, 1., length(vec2(x / .0155, (dy + .0047) / .0047)));
          col *= mix(vec3(1.), vec3(.84, .54, .5), .7 * up + .55 * lw) * (1. - .12 * (1. - smoothstep(.6, 1., length(vec2(x / .014, (dy + .0108) / .0028)))));
          col *= mix(vec3(1.), vec3(.2, .09, .09), l * .9); rgh *= 1. - .25 * lw;
          col *= mix(vec3(1.), vec3(.6, .45, .42), (1. - smoothstep(.35, 1., length(vec2((abs(q.x) - .006 * uFace.z) / .0029, (q.y - ${(NOSE_Y - 0.0105).toFixed(4)}) / .0019)))) * step(.08, q.z)); }
        // roots: the skin takes the colour of the hair before the first lock, unevenly
        if (vHair > .001) { float r = smoothstep(.22, .8, vHair + (mix(.5, vr(q * vec3(900., 500., 900.)), show(900.)) - .5) * .55 * (1. - vHair)); vec3 bare = max(diffuseColor.rgb, vec3(.05)); col = mix(col, cB / bare, r * .92); rgh = mix(rgh, 1.5, r); }` });
    m.userData.u.uFace = { value: new THREE.Vector4(...H.f.mouth.slice(0, 2), H.f.nose[0], 0) };
    const inner = m.onBeforeCompile; m.onBeforeCompile = sh => { inner(sh);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nin float aHair; out float vHair;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvHair = aHair;');
      // light goes a little past the terminator, red the farthest: a cheap stand-in for light travelling inside the skin
      const L = THREE.ShaderChunk.lights_physical_pars_fragment; if (!L.includes(WRAP)) console.warn('figure.js: this three.js lights skin differently, soft terminator is off');
      sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_pars_fragment>', L.replace(WRAP, `{ vec3 sw = vec3(.42, .32, .27); reflectedLight.directDiffuse += saturate((vec3(dot(geometryNormal, directLight.direction)) + sw) / (1. + sw)) * directLight.color * BRDF_Lambert(material.diffuseContribution) * (1. - F); }`)); };
    const key = m.customProgramCacheKey() + 'skin'; m.customProgramCacheKey = () => key; return m;
  });
}
const lockMat = color => once('lock' + color, () => { const c = new THREE.Color(color), light = min(1, (c.r + c.g + c.b) * 0.8);
  return surface({ space: 'rest', physical: true, colors: [c.clone().multiplyScalar(1.12)], base: { vertexColors: true, roughness: 0.5, sheen: 0.35, sheenRoughness: 0.45, sheenColor: c.clone().lerp(new THREE.Color('#c9a27c'), 0.12 + 0.4 * light) },
    extra: 'float hairs(vec3 q){ float k = q.x * 7. + vn(vec3(q.x * 2., q.y * 5., q.z)) * 1.6; return (.5 + .5 * sin(k * 2. + q.z * 4.1)) * .6 + (.5 + .5 * sin(k * 5.3 + q.z * 9.7)) * .4; }',
    height: 'return hairs(q) * .0005 * (1. - smoothstep(.04, .16, gPx));', paint: 'col = cA * mix(1., .62 + .7 * hairs(q), 1. - smoothstep(.04, .16, gPx)); float far = smoothstep(.06, .3, gPx); col *= mix(1., .78 / max(vColor.r, .3), far); rgh = 1. + .7 * far;' }); }); // far: a lock is a couple of pixels wide, its own tone would flicker
const plain = (k, o) => once(k + o.color, () => new THREE.MeshPhysicalMaterial(o));
const IRIS = { brown: ['#7A4E28', '#5E3A1E', '#3B2413', '196,140,80'], dark: ['#4A2E1A', '#38220F', '#22140A', '140,95,55'], blue: ['#7FA6C4', '#5A84A8', '#2F4C68', '205,225,240'], hazel: ['#8A6A34', '#6B5A30', '#3E3418', '214,178,100'], green: ['#7C9460', '#5C7A4C', '#33482C', '205,215,150'], grey: ['#93A2AA', '#73858F', '#414E57', '220,228,232'] };
const irisMap = tone => once('iris' + tone, () => { // the pole of the sphere looks forward: rows of the picture are rings of the eye
  const [c1, c2, c3, li] = IRIS[tone], W = 512, H = 256, c = document.createElement('canvas'), g = c.getContext('2d'), rnd = random(7); c.width = W; c.height = H;
  const fill = (y0, y1, stops, a = y0, b = y1) => { const l = g.createLinearGradient(0, y0, 0, y1); stops.forEach(([p, s]) => l.addColorStop(p, s)); g.fillStyle = l; g.fillRect(0, a, W, b - a); }, yI = H * 0.172, yP = H * 0.068;
  fill(0, H, [[0, '#F2ECE6'], [0.35, '#ECE4DD'], [0.6, '#DCD2CC'], [1, '#B9AEA9']]); fill(yP, yI, [[0, '#3A2414'], [0.35, c1], [0.8, c2], [1, c3]], 0, yI);
  for (let i = 0; i < 1400; i++) { const x = rnd() * W, l = 0.4 + rnd() * 0.6; g.strokeStyle = rnd() < 0.5 ? `rgba(${li},${0.12 + rnd() * 0.22})` : `rgba(30,16,8,${0.1 + rnd() * 0.22})`; g.lineWidth = 0.6 + rnd() * 1.4; g.beginPath(); g.moveTo(x, yP); g.lineTo(x + (rnd() - 0.5) * 3, yP + (yI - yP) * l); g.stroke(); }
  fill(yI - 9, yI + 3, [[0, 'rgba(22,12,6,0)'], [0.7, 'rgba(22,12,6,0.85)'], [1, 'rgba(22,12,6,0)']]); fill(0, yP + 3, [[0, '#050404'], [0.85, '#070505'], [1, 'rgba(7,5,5,0)']]);
  for (const [u, w, y0, y1, a] of [[0.86, 0.15, 0.04, 0.1, 0.95], [0.38, 0.08, 0.08, 0.115, 0.3]]) { g.fillStyle = `rgba(255,250,240,${a})`; g.beginPath(); g.ellipse(u * W, (y0 + y1) / 2 * H, w * W / 2, (y1 - y0) / 2 * H, 0, 0, 7); g.fill(); } // painted highlights: the look stays alive in flat light
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
});

// ---------- the figure ----------
// face 0..11 or a FACES entry pushed by you; skin - any colour (SKINS); hair { cut, color } or null; beard: BEARD; moustache;
// glasses: { color, shape: 'round' | 'square' }; height - metres; width - overall build; waist, belly, broad - see bodyOf; seed - idle stance;
// outfit - garments from wardrobe.js, inner to outer; lo - for people farther than about 6 m
export function figure({ face: id = 0, skin = SKINS[1], hair = { cut: 'crop', color: '#3A2A22' }, beard = null, moustache: tache = false, glasses = null, height = 1.72, width = 1, waist = false, belly = 0, broad = 0, seed = id, outfit = [], lo = false } = {}) {
  const H = headOf(id), B = bodyOf({ waist, belly, broad }, lo), color = hair?.color || '#3A2A22', skinM = skinMat(skin, color, H), locks = lockMat(color), root = new THREE.Group(), bones = {}, tag = lo ? 'lo' : '';
  const mesh = (g, m, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; return o; }, pivot = (p, parent) => { const g = new THREE.Group(); g.position.set(...p); parent.add(g); return g; }, sub = (a, b) => a.map((v, i) => v - b[i]);
  const fit = pivot([0, 0, 0], root), body = pivot([0, 0, 0], fit), up = (LEG - 1) * (J.hip[1] - J.ankle[1]), pelvis = pivot([0, J.pelvis[1] + up, 0], body), torso = pivot([0, 0, 0], pelvis), K = height / TALL, sole = waist ? 0.87 : 0.95, sunk = J.ankle[1] * (1 - sole) * K; // feet are scaled around the ankle: the figure comes down so that the soles stand on y = 0
  fit.scale.set(K * width, K, K * width); fit.position.y = -sunk;
  const legs = [1, -1].map(s => { const f = p => [p[0] * s, p[1] * LEG, p[2]], hip = pivot([J.hip[0] * s, J.hip[1] - J.pelvis[1], 0], pelvis), knee = pivot(f(sub(J.knee, J.hip)), hip), ankle = pivot(f(sub(J.ankle, J.knee)), knee); ankle.scale.setScalar(sole); return { s, hip, knee, ankle }; });
  const arms = [1, -1].map(s => { const f = p => [p[0] * s, p[1], p[2]], sh = pivot([(J.shoulder[0] - (waist ? 0.027 : 0.017) + broad) * s, J.shoulder[1] - J.pelvis[1] - (waist ? 0.03 : 0.026), J.shoulder[2]], torso), el = pivot(f(sub(J.elbow, J.shoulder)), sh), wr = pivot(f(sub(J.wrist, J.elbow)), el); wr.scale.setScalar(1.1); return { s, sh, el, wr }; });
  const neck = pivot([0, J.neck[1] - J.pelvis[1] + 0.002 + 0.07 * (H.f.long - 1), J.neck[2]], torso), head = pivot([0, 0, 0], neck); head.scale.set(H.f.scale[0] / width, H.f.scale[1], H.f.scale[2] / width);
  Object.assign(bones, { torso: [torso], pelvis: [pelvis], thigh: legs.map(l => l.hip), shin: legs.map(l => l.knee), foot: legs.map(l => l.ankle), upperArm: arms.map(a => a.sh), foreArm: arms.map(a => a.el), head: [head] });

  // One piece of the body or of a garment: a field (sculpted, cached) or ready geometry, both in rest-pose coordinates.
  const shape = (key, p, s = 1) => { const b = BONES[p.on]; return once(['geo', key, p.on, tag, s].join('|'), () => {
    if (s < 0) return mirrorX(shape(key, p)); let g = p.field ? sculpt(p.field, p.lo || b.lo, p.hi || b.hi, (p.step || b.step) * (lo && !p.fine ? COARSE : 1), { ao: 0.75, aoD: 0.008, rest: true, ...p }) : p.geo().clone(); return g.translate(-b.j[0], -b.j[1], -b.j[2]); }); };
  const put = (key, p) => bones[p.on].map((bone, i) => { const o = mesh(shape(key, p, p.both || !i ? 1 : -1), p.mat, p.cast ?? !!p.field), b = BONES[p.on]; if (b.k) o.scale.set(...b.k); bone.add(o); return o; });

  // ---------- body ----------
  const covered = new Map(outfit.flatMap(g => (g.covers || []).map(c => [c, g]))), bare = new Set(outfit.flatMap(g => (g.bare || []).filter(b => (covered.get(b) || g) === g))), W = J.wrist, E = J.elbow, S = J.shoulder, flesh = { ao: 0.4, aoD: 0.006, color: () => SKIN.toArray(), mat: skinM };
  if (bare.has('foreArm')) put('body.foreArm', { on: 'foreArm', field: (x, y, z) => smin(rcone(x, y, z, ...E, W[0], W[1] + 0.004, W[2], 0.0335, 0.0185), ell(x, y, z, E[0] + 0.004, E[1] - 0.05, E[2], 0.034, 0.055, 0.033), 0.02), ...flesh });
  if (bare.has('upperArm')) put('body.upperArm', { on: 'upperArm', field: (x, y, z) => rcone(x, y, z, ...S, ...E, 0.041, 0.0368), ...flesh });
  if (bare.has('shin')) put('body.shin', { on: 'shin', field: (x, y, z) => smin(rcone(x, y, z, ...J.knee, 0.08, 0.08, -0.004, 0.044, 0.026), ell(x, y, z, 0.082, 0.225, -0.014, 0.037, 0.06, 0.038), 0.03), ...flesh });
  const cut = hair && (outfit.find(g => g.hair)?.hair || hair.cut), grown = [cut && [cut, CUTS[cut](H)], beard && beard !== 'stubble' && [beard, BEARDS[beard](H)]].filter(Boolean), shadow = beard === 'stubble' ? BEARDS.short(H) : null;
  const headG = once(['headx', id, cut, beard, tag].join('|'), () => {
    const g0 = shape('head' + id, { on: 'head', field: H.field, lo: [-0.16, 0.82, -0.15], hi: [0.16, 1.2, 0.18], step: 0.0035, sym: true, ao: 0.7, aoD: 0.005, color: skinPaint(H) }), g = new THREE.BufferGeometry(), r = g0.attributes.rest, a = new Float32Array(r.count); g.setIndex(g0.index);
    for (let i = 0; i < a.length; i++) { const p = [r.getX(i), r.getY(i), r.getZ(i)]; for (const [, o] of grown) a[i] = max(a[i], sstep(0.007, -0.011, o.out(...p)) * sstep(0.03, 0.014, abs(o.u(...p)))); if (shadow) a[i] = max(a[i], 0.42 * sstep(0.006, -0.012, shadow.out(...p)) * sstep(0.916, 0.945, p[1]) * sstep(0.004, 0.05, p[2])); }
    for (const k in g0.attributes) g.setAttribute(k, g0.attributes[k]); g.setAttribute('aHair', new THREE.BufferAttribute(a, 1)); g.boundingSphere = g0.boundingSphere; return g; });
  const faceM = mesh(headG, skinM); faceM.receiveShadow = lo; head.add(faceM);
  const rootM = plain('root', { color: '#' + (c => c.multiplyScalar(0.5 + 0.35 * min(1, (c.r + c.g + c.b) * 0.8)))(new THREE.Color(color)).getHexString(), vertexColors: true, roughness: 0.85 });
  for (const [k, o] of grown) {
    const own = o.beard ? k + id : k, box = o.beard ? { lo: [-0.14, 0.83, -0.03], hi: [0.14, 1.06, 0.16] } : { lo: [-0.18, 0.86, -0.2], hi: [0.18, 1.26, 0.2] };
    put('hair.base.' + own, { on: 'head', ...box, field: (x, y, z) => smax(o.u(x, y, z) + 0.0028, o.out(x, y, z) + 0.006 + (o.rec || 0) * sstep(0, 0.06, z), 0.007), step: 0.0052, ao: 0.5, aoD: 0.006, mat: rootM, cast: false });
    put('hair.locks.' + own + (o.beard ? '' : '.' + id), { on: 'head', geo: () => growLocks(o, H, lo), mat: locks, cast: !o.beard });
  }
  if (tache) put('moustache' + id, { on: 'head', geo: () => moustache(H, lo), mat: locks });
  put('brows' + id, { on: 'head', geo: () => brows(H, lo), mat: locks });

  // ---------- eyes ----------
  const at = p => sub(p, J.neck), eye = H.f.eye, holds = [1, -1].map(s => { const h = pivot(at([H.eye.x * s, H.eye.y, H.eye.z]), head), k = eye.r / EYE_R; h.rotation.z = eye.tilt * s; h.scale.set(k, k * eye.sy, k); return h; });
  const eyeM = lo ? plain('bead', { color: '#16171D', roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03 }) : plain('eye' + eye.iris, { color: '#ffffff', map: irisMap(eye.iris), envMapIntensity: 0.9, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03 });
  const eyes = holds.map(h => { const g = pivot([0, 0, 0], h); g.add(mesh(once('ball' + tag, () => lo ? new THREE.SphereGeometry(0.0175, 16, 12).scale(0.9, 1.08, 0.75).translate(0, 0, EYE_R - 0.009) : new THREE.SphereGeometry(EYE_R, 40, 28).rotateX(PI / 2)), eyeM, false)); return g; }), lids = [];
  if (!lo) { const lid = once('lid', () => sculpt(lidF, [-0.03, -0.03, -0.03], [0.03, 0.03, 0.03], 0.001, { color: () => LIDS, ao: 0.2, aoD: 0.003, rest: true })), lashM = plain('lash', { color: '#24170F', roughness: 0.7 });
    [1, -1].forEach((s, i) => { const g = pivot([0, 0, 0], holds[i]); g.add(mesh(lid, skinM, false), mesh(once('lash' + s + H.f.lash, () => lashes(s, H.f.lash)), lashM, false)); lids.push(g); const l = pivot([0, 0, 0], holds[i]); l.rotation.set(eye.low, 0, PI); l.add(mesh(lid, skinM, false)); }); }
  if (glasses) put(['glasses', id, glasses.shape].join('.'), { on: 'head', mat: plain('frame', { color: glasses.color || '#1A1B22', roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.3 }), geo: () => {
    const y = 1.054, x = 0.0425, q = glasses.shape === 'square' ? 0.62 : 1, z = max(onFront(H.field, x, y) + 0.012, H.eye.z + eye.r + 0.009), mid = max(onFront(H.field, 0, 1.066) + 0.0035, z + 0.002), out = [];
    for (const s of [1, -1]) { const p = Array.from({ length: 40 }, (_, i) => { const a = i / 40 * 2 * PI, c = cos(a), n = sin(a); return new THREE.Vector3(s * x + 0.03 * Math.sign(c) * abs(c) ** q, y + 0.0262 * Math.sign(n) * abs(n) ** q, z); }), t = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(p, true), 72, 0.003, 8, true); t.deleteAttribute('uv');
      out.push(t, strand([[0.0725 * s, y + 0.008, z], [0.1 * s, y + 0.01, z - 0.03], [0.119 * s, y + 0.008, 0], [0.118 * s, y - 0.004, -0.03]], 0.0028, 0.0024, { seg: 5 })); }
    out.push(strand([[-0.0135, y + 0.006, z], [-0.007, y + 0.011, mid], [0.007, y + 0.011, mid], [0.0135, y + 0.006, z]], 0.0028, 0.0028)); return mergeGeometries(out); } });

  // ---------- hands ----------
  const handG = (k, s) => { const h = lo ? 'rest' : k, g = once(['hand', h, tag].join('|'), () => { const o = handOf(h); return sculpt(o.field, [0.14, 0.36, -0.08], [0.3, 0.53, 0.1], lo ? 0.0074 : 0.0028, { color: o.color, ao: 0.6, aoD: 0.004, rest: true }).translate(-W[0], -W[1], -W[2]); }); return s > 0 ? g : once(['handm', h, tag].join('|'), () => mirrorX(g)); };
  const setHand = (a, k) => { if (a.k !== k) { a.k = k; a.hand.geometry = handG(k, a.s); } };
  for (const a of arms) { a.k = 'rest'; a.hand = mesh(handG('rest', a.s), skinM); a.wr.add(a.hand); }

  // ---------- clothes ----------
  // `sit` pieces replace `stand` pieces when the person sits: a skirt cannot be bent by the joints.
  const swap = { stand: [], sit: [] }; let sitting = false;
  for (const g of outfit) for (const p of g.pieces(B)) { const over = covered.get(p.slot || p.on); if ((lo && p.trim) || (over && over !== g)) continue; const list = put([g.key, p.name || '', p.on === 'torso' ? B.key : ''].join('.'), p); if (p.when) { swap[p.when].push(...list); if (p.when === 'sit') list.forEach(o => { o.visible = false; }); } }

  // ---------- pose ----------
  // Every value 0..1 unless said otherwise. t - seconds: breathing, blinking, glances. walk - phase of the step, radians, swing - its size.
  // sit: put the seat top at `seat` metres. arms: { r, l } - [shoulder x, y, z, elbow x, elbow z] in radians added on top; hands: { r, l } - HANDS.
  // reach: { r, l } - [x, y, z, k]: the palm at a point of the world; set root.position and rotation before pose().
  const R = legs[1], L = legs[0], AR = arms[1], AL = arms[0], idle = n => ((Math.imul(seed + 3, n) >>> 3) % 97) / 97, lean = (idle(2654435761) - 0.5) * 0.075, narrow = swap.sit.length > 0, seat = (J.hip[1] - 0.2 - 0.075) * K - sunk;
  const glance = k => { let h = Math.imul(k + 11, 2654435761); h = Math.imul(h ^ (h >>> 15), 2654435761); return (((h ^ (h >>> 13)) >>> 0) / 4294967296 - 0.5); };
  function pose({ walk = 0, swing = 0, wave = 0, crouch = 0, lookUp = 0, turn = 0, armsUp = 0, sit = 0, type = 0, point = 0, t = null, arms: extra = null, reach: goals = null, hands = null } = {}) {
    const sw = sin(walk) * swing, k = max(0, 1 - swing * 3) * (1 - sit) * (1 - crouch), a = lean * k * (t == null ? 1 : 0.75 + 0.25 * sin(t * 0.31 + seed * 1.7)), free = a > 0 ? R : L, pace = narrow ? 0.62 : 1;
    const thigh = q => (-q * 0.55 * pace - crouch * 0.9) * (1 - sit) - 1.5 * sit, bend = q => (max(0, sin(walk * 1 + q)) * 0.75 * swing * (narrow ? 0.45 : 1) + crouch * 1.5) * (1 - sit) + 1.52 * sit;
    R.hip.rotation.set(thigh(sw), -(0.12 + 0.08 * idle(77)) * k, -a * 1.3); L.hip.rotation.set(thigh(-sw), (0.14 + 0.08 * idle(91)) * k, -a * 1.3); R.knee.rotation.x = bend(0.6); L.knee.rotation.x = bend(0.6 + PI); R.ankle.rotation.x = L.ankle.rotation.x = -crouch * 0.6 * (1 - sit);
    free.hip.rotation.x -= 0.14 * k; free.knee.rotation.x += 0.2 * k; free.ankle.rotation.x -= 0.06 * k;
    body.position.y = abs(cos(walk)) * 0.022 * swing - crouch * 0.1 - (0.2 + up) * sit; pelvis.position.x = 0.3 * a; pelvis.rotation.set(0, sw * 0.12, a);
    torso.rotation.set(0.05 * swing + crouch * 0.35 - 0.06 * sit + 0.1 * type, -sw * 0.18, -a * 1.7);
    const hang = 0.04 + 0.05 * k, el = q => -0.25 - 0.25 * swing - max(0, q) * 0.4 - 0.62 * sit;
    AR.sh.rotation.set(sw * 0.5 - 0.42 * sit + (0.22 * idle(41) - 0.06) * k, 0, -hang - armsUp * 2.55); AL.sh.rotation.set(-sw * 0.5 - 0.42 * sit + (0.22 * idle(43) - 0.06) * k, 0, hang + armsUp * 2.55); AR.el.rotation.set(el(sw) - 0.45 * idle(13) * k, 0, (0.03 + 0.12 * idle(17)) * k); AL.el.rotation.set(el(-sw) - 0.45 * idle(29) * k, 0, -(0.03 + 0.12 * idle(31)) * k); AR.wr.rotation.set(0, 0, 0); AL.wr.rotation.set(0, 0, 0);
    if (type) for (const A of [AR, AL]) { const s = A.s, tap = t == null ? 0 : sin(t * (7 + s) + s) * 0.03; A.sh.rotation.set(mix(A.sh.rotation.x, -0.62, type), 0, mix(A.sh.rotation.z, 0.1 * s, type)); A.el.rotation.set(mix(A.el.rotation.x, -1.12, type), 0, -0.34 * s * type); A.wr.rotation.set((0.2 + tap) * type, -1.2 * s * type, 0); }
    if (wave) { AR.sh.rotation.set(-0.15 * wave, 0, -0.1 - 2.35 * wave); AR.el.rotation.set(0, 0, -wave * (0.45 + sin((t ?? 0) * 7) * 0.3)); AR.wr.rotation.set(0, -0.6 * wave, 0); }
    if (point) { AR.sh.rotation.set(-1.52 * point, 0, -0.04 - 0.42 * point); AR.el.rotation.set(-0.12 * point, 0, 0); }
    if (extra) for (const [A, e] of [[AR, extra.r], [AL, extra.l]]) if (e) { A.sh.rotation.x += e[0]; A.sh.rotation.y += e[1] * A.s; A.sh.rotation.z += e[2] * A.s; A.el.rotation.x += e[3]; A.el.rotation.z += (e[4] || 0) * A.s; }
    if (goals) for (const [A, g] of [[AR, goals.r], [AL, goals.l]]) if (g) reach(A, g);
    neck.rotation.set(-lookUp * 0.38 - crouch * 0.2 + 0.12 * type, turn * 0.9 + (t == null ? 0 : 0.05 * sin(t * 0.43 + seed * 2)), lookUp * 0.08 + (idle(53) - 0.5) * 0.08);
    if (!lo) { setHand(AR, hands?.r || (point > 0.5 ? 'point' : wave > 0.35 || armsUp > 0.45 ? 'open' : type > 0.5 ? 'type' : 'rest')); setHand(AL, hands?.l || (armsUp > 0.45 ? 'open' : type > 0.5 ? 'type' : 'rest')); }
    if (narrow && sitting !== sit >= 0.5) { sitting = !sitting; swap.sit.forEach(o => { o.visible = sitting; }); swap.stand.forEach(o => { o.visible = !sitting; }); }
    let blink = 0; if (t != null) {
      const ph = (t + 0.37 + seed * 0.7) % 3.9; blink = ph < 0.16 ? 1 - abs(ph - 0.08) / 0.08 : 0; torso.scale.set(1 + sin(t * 1.9 + seed) * 0.006, 1 + sin(t * 1.9 + seed) * 0.008, 1);
      const n = (t + 1.3 + seed) / 2.3, i = floor(n), e = clamp((n - i) * 25, 0, 1); if (!lo) for (const g of eyes) g.rotation.set(mix(glance(i + 16), glance(i + 17), e) * 0.08, mix(glance(i - 1), glance(i), e) * 0.16, 0); // short jumps, as living eyes do
    }
    if (lo) eyes.forEach(e => { e.scale.y = 1 - blink * 0.9; }); else lids.forEach(l => { l.rotation.x = -eye.open + blink * (eye.open + 0.85); });
  }
  const mix = (a, b, t) => a + (b - a) * t;
  // The palm goes to a point of the world: [x, y, z] or [x, y, z, k], k = 0..1 how far the arm has left its own pose. Out of reach - the arm is straight.
  const PALM = 0.075, Q = [0, 0, 0].map(() => new THREE.Quaternion()), v = Array.from({ length: 6 }, () => new THREE.Vector3());
  function reach(A, [x, y, z, k = 1]) {
    if (k <= 0) return; const [goal, elbow, hint, up, fore, w] = v; torso.updateWorldMatrix(true, false); torso.worldToLocal(goal.set(x, y, z)).sub(A.sh.position); up.copy(A.el.position); fore.copy(A.wr.position); fore.setLength(fore.length() + PALM);
    const a = up.length(), b = fore.length(), D = clamp(goal.length(), abs(a - b) + 0.01, (a + b) * 0.998), m = (a * a - b * b + D * D) / (2 * D); goal.setLength(D); w.copy(goal).normalize(); hint.set(A.s * 0.45, -1, -0.5); hint.addScaledVector(w, -hint.dot(w)).normalize(); elbow.copy(w).multiplyScalar(m).addScaledVector(hint, Math.sqrt(max(a * a - m * m, 0)));
    Q[0].setFromUnitVectors(up.normalize(), w.copy(elbow).normalize()); w.copy(goal).sub(elbow).normalize().applyQuaternion(Q[2].copy(Q[0]).invert()); Q[1].setFromUnitVectors(fore.normalize(), w); A.sh.quaternion.slerp(Q[0], k); A.el.quaternion.slerp(Q[1], k);
  }
  // A point `off` metres in front of the palm, in the world: a thing in the hand stands here. Call after pose().
  const palm = (side, off = 0, out = new THREE.Vector3()) => { const A = side === 'l' ? AL : AR; A.wr.updateWorldMatrix(true, false); out.copy(A.wr.position).setLength(PALM / A.wr.scale.x); out.x -= A.s * off / K / A.wr.scale.x; return A.wr.localToWorld(out); };
  pose(); return { root, pose, palm, seat, height, parts: { body, pelvis, torso, neck, head, eyes, armR: AR.sh, armL: AL.sh, elbowR: AR.el, elbowL: AL.el, handR: AR.wr, handL: AL.wr, legR: R.hip, legL: L.hip } };
}
