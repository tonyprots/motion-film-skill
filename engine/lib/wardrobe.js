// Clothes for figure.js. A garment is data: which bones it hangs on, a distance field for each part, a cloth.
//   figure({ outfit: [tee({ color: '#E9E4DA' }), jeans(), sneakers()] })
// { key    - names the cut (not the colour): same key = same geometry
//   covers - slots this garment takes over from the ones under it: upperArm foreArm waist
//   bare   - skin that shows: upperArm foreArm shin
//   hair   - haircut to use under a hat
//   pieces(B) -> [{ on: bone, field | geo, mat, name, step, lo, hi, sym, trim, fine, when: 'stand' | 'sit', slot }] }
// B.torso(x, y, z) is the body of this very person: build on it (B.torso(...) - 0.01 is a layer 1 cm thick) and the cut follows any build.
// Coordinates and joints: figure.js. How to add a garment: references/figures.md.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { surface } from './surfaces.js';
import { J, SKINS } from './figure.js';
import { strand, onFront, onTop, sstep, len, bell, smin, smax, sph, ell, rcone, cap, rbox, torus, tube, clamp } from './sculpt.js';
const { sin, cos, abs, min, max, atan2 } = Math, memo = new Map(), once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };

// ---------- cloths: q is the rest pose, so the pattern and the seams move with the sleeve ----------
const LIB = /* glsl */`uniform vec4 uAx; uniform float uP;                                   // axis of the part (x, z), its radius; pattern number
  float ang(vec3 q){ return atan(q.x - uAx.x, q.z - uAx.y); }
  // Unrolls a sleeve or a leg around its axis. The torso is unrolled by x alone: by angle, stripes would fan out from the neck.
  vec2 un(vec3 q){ return vec2(uAx.w > .5 ? ang(q) * uAx.z : asin(clamp(q.x / .165, -.98, .98)) * .165, q.y); }
  float ln(float d, float w){ return 1. - smoothstep(w * .5, w, abs(d)); }                    // a line w wide
  float fd(float w){ return 1. - smoothstep(.45, 1., gPx / w); }                              // fades a mark w wide
  float dash(float s, float k){ float f = fract(s * k); return smoothstep(.12, .26, f) * (1. - smoothstep(.62, .76, f)); }
  float rib(vec3 q, float n){ return .5 - .5 * cos(ang(q) * n); }`;
const AXIS = { torso: [0, 0, 0.13, 0], thigh: [0.079, 0.002, 0.062, 1], shin: [0.08, 0, 0.05, 1], upperArm: [0.184, -0.008, 0.047, 1], foreArm: [0.206, -0.004, 0.042, 1], foot: [0.08, 0, 0.05, 1], head: [0, -0.004, 0.135, 1] };
const RAW = {
  // knitted cotton: fine columns, soft
  jersey: { rough: 0.92, sheen: 0.5, height: 'vec2 p = un(q); return (.5 + .5 * sin(p.x * 2400.)) * (.6 + .4 * sin(p.y * 2000.)) * .00016 * show(400.) + fine(q * 150., 2, 300.) * .0004;',
    paint: 'float b = fbr(q * 9., 3), s = fine(q * vec3(700., 260., 700.), 2, 900.); col = cA * (.88 + .2 * b) * (.86 + .28 * s);' },
  // fleece-backed jersey for hoodies: thicker, with stitched seams
  fleece: { rough: 0.95, sheen: 0.7, height: 'vec2 p = un(q); return (.5 + .5 * sin(p.x * 1700.)) * (.55 + .45 * sin(p.y * 1300.)) * .00022 * show(560.) + fine(q * 130., 2, 260.) * .0006;',
    paint: 'float b = fbr(q * 8., 3), s = fine(q * vec3(600., 240., 600.), 2, 800.); col = cA * (.86 + .22 * b) * (.82 + .36 * s);' },
  // shirting; pattern 0 plain, 1 stripes, 2 checks in the second colour
  poplin: { rough: 0.8, sheen: 0.25, height: 'return fine(q * 420., 2, 840.) * .00012 + fine(q * 60., 2, 120.) * .0004;',
    paint: `vec2 p = un(q); float b = fbr(q * 8., 3), v = 0.; if (uP > .5) { vec2 f = abs(fract(p * vec2(uP > 1.5 ? 28. : 62.)) - .5), k = 1. - smoothstep(vec2(uP > 1.5 ? .22 : .10), vec2(uP > 1.5 ? .24 : .14) + gPx * 40., f); v = uP > 1.5 ? (k.x + k.y) * .46 : k.x * .75; v = mix(uP > 1.5 ? .42 : .18, v, show(120.)); }
      col = mix(cA, cB, v) * (.9 + .16 * b) * (.94 + .12 * fine(q * 500., 1, 500.));` },
  // twill of jeans: diagonal, uneven yarn, worn on the thighs and knees
  denim: { rough: 0.88, sheen: 0.3, height: 'vec2 p = un(q); return (.5 + .5 * sin((p.x + p.y) * 2300.)) * .00026 * show(370.) + fine(q * 210., 2, 420.) * .0003;',
    paint: `vec2 p = un(q); float yarn = mix(.5, vn(vec3(p.x * 650., p.y * 26., 3.)), show(330.)), b = fbr(q * 10., 3), tw = mix(.5, .5 + .5 * sin((p.x + p.y) * 2300.), show(370.));
      col = cA * (.84 + .26 * yarn) * (.88 + .2 * b) * (.9 + .2 * tw); float ax = abs(q.x), leg = step(q.y, .47) * smoothstep(0., .04, q.z);
      col = mix(col, mix(cA, vec3(.52, .56, .62), .4) * (.8 + .4 * yarn), leg * .26 * (smoothstep(.1, 0., abs(q.y - .39)) + .7 * smoothstep(.06, 0., abs(q.y - .285))) * (.3 + 1.1 * b) * smoothstep(.055, .01, abs(ax - .08)));` },
  // suiting and trousers: fine twill of mixed yarns
  wool: { rough: 0.94, sheen: 0.4, height: 'vec2 p = un(q); return (.5 + .5 * sin((p.x - p.y) * 1900.)) * .00014 * show(300.) + fine(q * 260., 2, 520.) * .00028;',
    paint: 'float s = fine(q * vec3(520., 300., 520.), 2, 900.), b = fbr(q * 7., 3); col = mix(cA * .74, cA * 1.3, clamp(s * 1.5 - .25, 0., 1.)) * (.92 + .14 * b);' },
  // chunky knit: columns of V stitches
  knit: { rough: 1, sheen: 0.8, extra: 'float stitch(vec3 q){ vec2 p = un(q) * vec2(105., 135.); float u = fract(p.x) - .5, v = fract(p.y + abs(u) * 1.35) - .5; return (1. - pow(abs(abs(u) - .24) * 3.9, 2.)) * (1. - 1.7 * v * v); }',
    height: 'return stitch(q) * .0019 * show(330.) + fine(q * 420., 2, 840.) * .0003;', paint: 'float s = mix(.6, clamp(stitch(q), 0., 1.), show(330.)), b = fbr(q * 8., 3), f = fine(q * vec3(500., 500., 500.), 2, 900.); col = cA * (.6 + .5 * s) * (.9 + .14 * b) * (.88 + .22 * f);' },
  // quilted nylon: creases run to the stitched lines
  nylon: { rough: 0.44, sheen: 0, height: 'return fbr(q * vec3(34., 84., 34.), 3) * .0019 * show(84.);', paint: 'float b = fbr(q * 12., 3); col = cA * (.88 + .2 * b); rgh = .85 + .35 * b;' },
  leather: { rough: 0.42, sheen: 0, height: 'float s = show(700.); return (s > .01 ? smoothstep(0., .34, cells(q * 700.)) * .00012 * s : 0.) + fbr(q * 40., 2) * .0009;', paint: 'float b = fbr(q * 22., 3); col = cA * (.78 + .4 * b); rgh = 1.2 - .45 * b;' },
  rubber: { rough: 0.6, sheen: 0, height: 'return fine(q * 420., 2, 840.) * .00012;', paint: 'col = cA * (.92 + .12 * fbr(q * 30., 2)); rgh = .95 + .1 * fbr(q * 60., 2);' },
};
// marks: GLSL of one cut, seams and stitches. mh(q) returns relief in metres; mc(q, col) paints.
function cloth(kind, on, color, { second = color, pattern = 0, marks = null, rough } = {}) {
  const c = new THREE.Color(color).getHexString(), c2 = new THREE.Color(second).getHexString();
  return once(['cloth', kind, on, c, c2, pattern, marks?.id, rough].join(), () => {
    const r = RAW[kind], m = surface({ space: 'rest', physical: true, colors: [color, second], base: { vertexColors: true, roughness: rough ?? r.rough, ...(r.sheen ? { sheen: r.sheen, sheenRoughness: 0.6, sheenColor: new THREE.Color(color).lerp(new THREE.Color('#fff'), 0.3) } : {}) },
      extra: LIB + (r.extra || '') + `\nfloat mh(vec3 q){ float h = 0.; ${marks?.h || ''} return h; }\nvoid mc(vec3 q, inout vec3 col){ ${marks?.c || ''} }`,
      height: r.height.replace(/return ([^;]*);$/, 'return $1 + mh(q);'), paint: r.paint + ' mc(q, col);' });
    m.userData.u.uAx = { value: new THREE.Vector4(...(AXIS[on] || AXIS.torso)) }; m.userData.u.uP = { value: pattern }; return m;
  });
}
const plain = (kind, color, o) => once(kind + color, () => new THREE.MeshPhysicalMaterial({ color, ...o }));
const metal = c => plain('metal', c, { metalness: 0.9, roughness: 0.32 }), button = c => plain('button', c, { roughness: 0.25, clearcoat: 0.6, clearcoatRoughness: 0.2 }), cord = c => plain('cord', c, { roughness: 0.85, sheen: 0.5, sheenColor: new THREE.Color('#fff') });
const garment = (key, o) => ({ key, ...o });

// ---------- shared shapes ----------
const { shoulder: S, elbow: E, wrist: W, hip: HIP, knee: KN, ankle: AN } = J;
const buttons = (field, list, r) => () => mergeGeometries(list.map(([x, y]) => new THREE.SphereGeometry(r, 16, 10).scale(1, 1, 0.42).translate(x, y, onFront(field, x, y))));
const upper = (B, r1 = 0.0505, r2 = 0.0465, soft = 1) => (x, y, z) => {
  let d = rcone(x, y, z, ...S, ...E, r1, r2); if (B.lo) return d; d += soft * B.folds(x, y, z, 0.0014, 50);
  d += soft * 0.0028 * sin((y - E[1]) * 150 + (x - E[0]) * 90) * bell(y, E[1] + 0.035, 0.03) * sstep(-0.01, 0.03, z - E[2]); return d + soft * 0.002 * sin((y - 0.8) * 120 - x * 60) * bell(y, 0.79, 0.03) * sstep(0.19, 0.15, x);
};
// Long sleeve gathering above a cuff; cuff: height of the band, 0 - a plain open end; out - how much wider than the band the sleeve is
const lower = (B, { r1 = 0.0445, r2 = 0.036, cuff = 0.036, band = 0.031, soft = 1 } = {}) => (x, y, z) => {
  const top = W[1] + 0.008 + cuff; let d = rcone(x, y, z, ...E, W[0], W[1] + 0.05, W[2], r1, r2); d = smax(d, (cuff ? top - 0.004 : W[1] + 0.014) - y, cuff ? 0.007 : 0.004);
  if (!B.lo) { const a = atan2(x - W[0], z - W[2]); d += soft * 0.0024 * sin((y - W[1]) * 165 + sin(a * 2 + 1) * 1.7) * bell(y, top + 0.035, 0.03); d += soft * 0.0026 * sin((y - E[1]) * 150 - (x - E[0]) * 80) * bell(y, E[1] - 0.03, 0.03) * sstep(-0.01, 0.03, z - E[2]); }
  if (cuff) d = smin(d, tube(len(x - W[0], 0, z - W[2]) - band + 0.004, abs(y - W[1] - 0.006 - cuff / 2) - cuff / 2 + 0.004, 0.004), 0.004);
  return smax(d, -cap(x, y, z, W[0], W[1] - 0.03, W[2], W[0], W[1] + 0.012, W[2], 0.0215), 0.003); // open end: the hand goes into it
};
const sleeves = (B, mat, u, l) => [{ on: 'upperArm', field: u, mat: mat('upperArm') }, ...(l ? [{ on: 'foreArm', field: l, mat: mat('foreArm') }] : [])];
// Neckline: a round hole in the top and a band r thick that runs along the edge of the hole on the cloth itself, whatever the build.
// The band is a part of its own with a fine step and hides the cut.
const NZ = 0.005, neckline = (body, R, r) => (x, y, z) => len(len(x, 0, z - NZ) - R, body(x, y, z), 0) - r;
const ringPiece = (mat, f) => ({ on: 'torso', name: 'neck', sym: true, fine: true, step: 0.0032, lo: [-0.09, 0.8, -0.09], hi: [0.09, 0.93, 0.1], mat, field: f });
const hollow = (d, x, y, z, R) => smax(d, min(R - len(x, 0, z - NZ), y - 0.81), 0.004);
// Body of a top worn outside: hangs straight from the chest, `hem` is its lower edge, `ease` how far it stands off
const hanging = (B, hem, ease) => (x, y, z) => smax(B.torso(x, y, z) - ease - 0.0125 * sstep(0.68, 0.57, y) - (B.waist ? 0.012 * bell(y, 0.62, 0.06) : 0), hem - y, 0.006);
const STITCH = (d, along, k = 230) => `ln(${d}, .0013) * dash(${along}, ${k}.)`;

// ---------- tops ----------
export const tee = ({ color = '#E9E4DA', print = null } = {}) => {
  const M = { id: 'tee' + (print ? 1 : 0), h: 'float hem = step(q.y, .56) * step(.4, q.y); h -= hem * ln(q.y - .5325, .0022) * .0005 * fd(.0012);', c: print ? 'float pz = step(.03, q.z) * (1. - smoothstep(.0485, .0485 + max(gPx, .0008), length(q.xy - vec2(0., .752)))); float bars = step(.5, fract((q.y - .7035) * 82.)); col = mix(col, cB * (.92 + .1 * fine(q * 300., 2, 500.)), pz * bars);' : '' };
  const mat = on => cloth('jersey', on, color, { second: print || color, marks: on === 'torso' ? M : null });
  return garment('tee', { covers: ['waist'], bare: ['upperArm', 'foreArm'], pieces: B => { const hung = hanging(B, 0.522, 0.001), body = (x, y, z) => { let d = hung(x, y, z) + B.folds(abs(x), y, z, 0.0024, 34) * sstep(0.53, 0.62, y) * sstep(0.84, 0.76, y); if (!B.lo) d += 0.0022 * sin((y - 0.6) * 95 + 2.2 * sin(atan2(abs(x), z) * 2.5)) * bell(y, 0.61, 0.04); return d; }, neck = neckline(body, 0.058, 0.0062); return [ringPiece(mat('torso'), neck),
    { on: 'torso', sym: true, mat: mat('torso'), field: (x, y, z) => hollow(body(x, y, z), x, y, z, 0.058) },
    { on: 'upperArm', step: 0.0042, mat: mat('upperArm'), field: (x, y, z) => { const t = (S[1] - y) / (S[1] - E[1]); let d = rcone(x, y, z, ...S, ...E, 0.0485, 0.0565); if (!B.lo) d += B.folds(x, y, z, 0.0014, 40) + 0.002 * sin((y - 0.8) * 120 - x * 60) * bell(y, 0.79, 0.03); d = smax(d, (t - 0.72) * 0.186, 0.004); return smax(d, -rcone(x, y, z, S[0], S[1] - 0.09, S[2], E[0], E[1] - 0.02, E[2], 0.036, 0.0465), 0.004); } }]; } });
};
const shirtBody = (B, hem) => (x, y, z) => { const ax = abs(x), b = B.torso(x, y, z); let d = b;
  if (!B.lo) d += B.folds(ax, y, z, 0.0022, 34) * sstep(0.56, 0.64, y) * sstep(0.86, 0.78, y) + 0.0026 * sin((y - 0.6) * 95 + 2.2 * sin(atan2(ax, z) * 2.5)) * bell(y, 0.625, 0.03);
  if (hem) d -= 0.0125 * sstep(0.68, 0.57, y) + (B.waist ? 0.012 * bell(y, 0.62, 0.06) : 0);
  if (z > 0) { const k = hem ? 0.0125 * sstep(0.68, 0.57, y) : 0; d = smin(d, smax(b - k - 0.004, max(ax - 0.0135, y - 0.885), 0.004), 0.003); } // button band
  return smax(d + (hem ? 0 : 0.014 * sstep(0.585, 0.55, y)), (hem ? 0.505 + 0.03 * sstep(0.09, 0.15, ax) : 0.545) - y, 0.006); };
// The collar is a layer of the same cloth: a band around the neck and two leaves that lie on the shirt. The leaf is a solid
// layer over the body, not a thin shell: anything thinner than two steps of the grid comes out torn.
const collar = B => (x, y, z) => { const ax = abs(x), b = B.torso(x, y, z), yy = y - 0.012 * sstep(0.03, -0.05, z); let d = torus(x, yy, z, 0, 0.89, -0.004, 0.0555, 0.0075);
  if (z > -0.02) { const drop = 0.836 + (ax < 0.03 ? 0.5 * (0.03 - ax) : 0.8 * (ax - 0.03)); d = smin(d, smax(b - 0.0112, max(drop - y, y - 0.893, 0.003 + 0.25 * max(0, 0.89 - y) - ax), 0.003), 0.004); }
  else d = smin(d, smax(max(b - 0.0112, len(x, 0, z + 0.004) - 0.068), max(0.868 - y, y - 0.905), 0.003), 0.004);
  return d; };
export const shirt = ({ color = '#DDE5EE', second = '#5E7FA6', pattern = 'plain', rolled = false, tucked = true, buttons: bc = '#F2EEE4' } = {}) => {
  const pat = ['plain', 'stripe', 'check'].indexOf(pattern), P = { id: 'placket', h: 'h -= step(.02, q.z) * step(q.y, .88) * ln(abs(q.x) - .0118, .0018) * .0004 * fd(.0011);' }, mat = on => cloth('poplin', on, color, { second, pattern: pat, marks: on === 'torso' ? P : null });
  return garment(`shirt${+tucked}${+rolled}`, { covers: ['upperArm', 'foreArm', ...(tucked ? [] : ['waist'])], bare: rolled ? ['foreArm'] : [], pieces: B => { const f = shirtBody(B, !tucked), c = collar(B); return [
    { on: 'torso', sym: true, mat: mat('torso'), field: f }, { on: 'torso', name: 'collar', sym: true, mat: mat('torso'), step: 0.0027, lo: [-0.12, 0.8, -0.12], hi: [0.12, 0.93, 0.14], field: c },
    { on: 'torso', name: 'buttons', trim: true, mat: button(bc), geo: buttons(f, [0.842, 0.8, 0.758, 0.716, 0.674, 0.632, ...(tucked ? [] : [0.59, 0.548])].map(y => [0, y]), 0.0042) },
    ...sleeves(B, mat, upper(B, 0.0505, 0.0455), rolled ? (x, y, z) => { const k = (y - E[1]) / (W[1] - E[1]), cx = E[0] + (W[0] - E[0]) * k, cz = E[2] + (W[2] - E[2]) * k; return smin(rcone(x, y, z, E[0], E[1] + 0.004, E[2], E[0] + 0.004, E[1] - 0.03, E[2], 0.0415, 0.042), tube(len(x - cx, 0, z - cz) - 0.0405, abs(y - E[1] + 0.047) - 0.0135, 0.006), 0.004); } : lower(B, { cuff: 0.03, band: 0.0325 })),
  ]; } });
};
export const hoodie = ({ color = '#7C8A78', cords = '#E8E2D4', zip = false } = {}) => {
  const PK = { y: 0.632, h: 0.047, bot: 0.1, top: 0.072 }, pocket = `(max(abs(q.y - ${PK.y}) - ${PK.h}, (abs(q.x) - mix(${PK.bot}, ${PK.top}, (q.y - ${PK.y - PK.h}) / ${2 * PK.h})) * .955))`;
  const T = { id: 'hoodie' + +zip, h: `float fr = step(.03, q.z), band = step(q.y, .5455) * step(.45, q.y); h -= band * rib(q, 150.) * .0011 * fd(.0024) + ln(q.y - .548, .003) * .0007 * fd(.0014);
      h -= fr * ln(${pocket}, .0022) * .0007 * fd(.0011); float hz = step(q.z, -.07) * smoothstep(.765, .8, q.y); h -= hz * ln(q.x, .003) * .0009 * fd(.0014);${zip ? 'h += fr * step(q.y, .86) * (1. - smoothstep(.0035, .0045, abs(q.x))) * (.0012 + .0007 * step(.5, fract(q.y * 260.)) * show(260.));' : ''}`,
    c: `float st = step(.03, q.z) * ${STITCH(pocket + ' + .0045', 'q.x + q.y')} * step(abs(q.x), .09); col *= 1. + .3 * st * fd(.0011);${zip ? 'float zi = step(.03, q.z) * step(q.y, .86) * (1. - smoothstep(.0035, .0045, abs(q.x))); col = mix(col, vec3(.45, .46, .48) * (.6 + .4 * step(.5, fract(q.y * 260.))), zi);' : ''}` };
  const C = { id: 'ribcuff', h: `float s = q.y - ${W[1]}; h -= step(s, .0455) * rib(q, 46.) * .001 * fd(.0024);` }, mat = on => cloth('fleece', on, color, { marks: on === 'torso' ? T : on === 'foreArm' ? C : null });
  return garment('hoodie' + +zip, { covers: ['upperArm', 'foreArm', 'waist'], pieces: B => {
    const field = (x, y, z) => {
      const ax = abs(x); let d = B.torso(x, y, z) - 0.009 - 0.0125 * sstep(0.68, 0.57, y) - (B.waist ? 0.02 * bell(y, 0.625, 0.08) : 0) - 0.007 * bell(y, 0.585, 0.034);
      d = smax(d, 0.545 - y, 0.012); d = smin(d, smax(B.torso(x, max(y, 0.545), z) - 0.0165, abs(y - 0.529) - 0.0165, 0.007), 0.005); // blouse above the rib
      if (!B.lo) d += 0.0026 * sin((y - 0.55) * 125 + 1.3 * sin(atan2(x, z * 1.28) * 3 + 0.6)) * bell(y, 0.58, 0.028) + B.folds(x, y, z, 0.0015, 38) * sstep(0.62, 0.7, y) * (1 - sstep(0.72, 0.8, y));
      if (z > 0) { const t = (y - PK.y + PK.h) / (2 * PK.h), pd = max(abs(y - PK.y) - PK.h, (ax - PK.bot - (PK.top - PK.bot) * t) * 0.955) - 0.004; if (pd < 0.03) { const side = sstep(0.05, 0.075, ax) * sstep(PK.y + PK.h - 0.005, PK.y + PK.h - 0.03, y), off = 0.0042 + 0.0028 * (1 - (x / 0.1) ** 2) * bell(y, 0.626, 0.04) + 0.0024 * side * sstep(-0.012, 0, pd); d = smin(d, smax(smax(d - off, pd, 0.0025), 0.02 - z, 0.01), 0.0016); } }
      if (y > 0.69 && z < 0.13) { // hood: a roll around the neck, lower in front, and a sack on the back with an open edge
        const hy = y - 0.892, hz = z + 0.016; let ry = hy * 0.929 - hz * 0.371; const rz = hy * 0.371 + hz * 0.929; ry += 0.013 * Math.exp(-((x / 0.028) ** 2)) * sstep(0, 0.06, rz);
        let h = len(len(x / 1.08, 0, rz) - 0.075, ry, 0) - 0.024 + 0.0055 * clamp(rz / 0.074, -1, 1); h = smin(smin(h, ell(x, y, z, 0, 0.845, -0.108, 0.1, 0.08, 0.038), 0.03), rcone(x, y, z, 0, 0.81, -0.124, 0, 0.752, -0.13, 0.034, 0.011), 0.03);
        if (!B.lo) h += 0.0024 * sin(atan2(x, y - 0.74) * 7) * sstep(-0.09, -0.13, z) * sstep(0.9, 0.82, y) * sstep(0.755, 0.79, y); d = smin(d, smax(h, -ell(x, y, z, 0, 0.888, -0.084, 0.062, 0.032, 0.03), 0.008), 0.02);
      }
      return smax(d, -cap(x, y, z, 0, 0.86, 0, 0, 1, 0.012, 0.049), 0.01);
    };
    return [{ on: 'torso', sym: true, mat: mat('torso'), field, step: 0.0044 }, ...sleeves(B, mat, upper(B, 0.055, 0.051), lower(B, { r1: 0.0475, r2: 0.0425, band: 0.0325 })),
      { on: 'torso', name: 'cords', trim: true, mat: cord(cords), geo: () => mergeGeometries([1, -1].flatMap(s => { const p = [[0.029, 0.857], [0.0305, 0.83], [0.033, 0.8], [0.0345, 0.775], [0.035, 0.752 - 0.006 * s]].map(([x, y], i) => [x * s, y, onFront(field, x * s, y) + (i ? 0.0044 : 0.001)]), e = p[4]; return [strand(p, 0.0036, 0.0036, { flat: 0.7 }), strand([e, [e[0] + 0.0004 * s, e[1] - 0.016, e[2] + 0.0004]], 0.0045, 0.0043, { seg: 2, rad: 10 })]; })) }]; } });
};
export const sweater = ({ color = '#B9694A' } = {}) => {
  const T = { id: 'sweater', h: 'h -= step(q.y, .5445) * step(.45, q.y) * rib(q, 96.) * .0022 * fd(.004);' }, C = { id: 'knitcuff', h: `h -= step(q.y - ${W[1]}, .0475) * rib(q, 30.) * .002 * fd(.004);` }, mat = on => cloth('knit', on, color, { marks: on === 'torso' ? T : on === 'foreArm' ? C : null });
  return garment('sweater', { covers: ['upperArm', 'foreArm', 'waist'], pieces: B => { const body = (x, y, z) => { let d = B.torso(x, y, z) - 0.008 - 0.0125 * sstep(0.68, 0.57, y) - (B.waist ? 0.014 * bell(y, 0.62, 0.07) : 0) - 0.006 * bell(y, 0.58, 0.03); if (!B.lo) d += B.folds(abs(x), y, z, 0.0022, 30) * sstep(0.58, 0.66, y) * sstep(0.84, 0.76, y); d = smin(smax(d, 0.543 - y, 0.012), smax(B.torso(x, max(y, 0.545), z) - 0.0165, abs(y - 0.528) - 0.017, 0.007), 0.005); return d; };
    return [ringPiece(mat('torso'), neckline(body, 0.06, 0.0088)), { on: 'torso', sym: true, mat: mat('torso'), field: (x, y, z) => hollow(body(x, y, z), x, y, z, 0.06) },
    ...sleeves(B, mat, upper(B, 0.055, 0.0505), lower(B, { r1: 0.047, r2: 0.0415, cuff: 0.038, band: 0.0325 }))]; } });
};
// Open jacket with lapels; wear it over tee, shirt or sweater
export const blazer = ({ color = '#3E4654', buttons: bc = '#2A2622' } = {}) => {
  const M = { id: 'blazer', h: 'h -= step(q.z, -.05) * step(q.y, .86) * ln(q.x, .0026) * .0008 * fd(.0013);' }, mat = on => cloth('wool', on, color, { marks: on === 'torso' ? M : null });
  return garment('blazer', { covers: ['upperArm', 'foreArm', 'waist'], pieces: B => {
    const open = y => 0.004 + 0.27 * max(0, y - 0.672) + 0.05 * (1 - Math.sqrt(1 - clamp((0.532 - y) / 0.072, 0, 1) ** 2)), shell = (x, y, z) => B.torso(x, y, z) - 0.0125 * sstep(0.68, 0.57, y) - (B.waist ? 0.008 * bell(y, 0.62, 0.06) : 0);
    const field = (x, y, z) => { const ax = abs(x), b = shell(x, y, z), w = open(y); let d = b - 0.0157; if (!B.lo) d += B.folds(ax, y, z, 0.001, 26) * sstep(0.84, 0.74, y);
      d = smax(d, max(0.462 - y, z > 0 ? w - ax : -1, 0.0605 - len(x, 0, z + 0.004)), 0.004);
      if (z > 0) { const wide = 0.006 + 0.036 * sstep(0.672, 0.8, y), notch = 0.818 - 0.5 * (ax - w - 0.02); d = smin(d, smax(b - 0.0212, max(w - ax, ax - w - wide, y - notch, 0.462 - y), 0.003), 0.003); // lapel
        d = smin(d, smax(b - 0.0212, max(w - ax, notch + 0.007 - y, ax - w - 0.036 + 0.3 * (y - 0.82)), 0.003), 0.003);                                                                                     // collar leaf
        d = smin(d, smax(b - 0.0205, max(abs(ax - 0.1) - 0.031, abs(y - 0.574 - 0.1 * (ax - 0.1)) - 0.011), 0.002), 0.002); }                                                                                          // pocket flap
      return smin(d, smax(abs(len(x, 0, z + 0.004) - 0.0685) - 0.0056, max(abs(y - 0.886) - 0.018, z - 0.03), 0.004), 0.005); };
    return [{ on: 'torso', sym: true, mat: mat('torso'), field, step: 0.004, L: 2 }, { on: 'torso', name: 'buttons', trim: true, mat: button(bc), geo: buttons(field, [[0.021, 0.655], [0.021, 0.612]], 0.0062) }, ...sleeves(B, mat, upper(B, 0.0545, 0.05, 0.6), lower(B, { r1: 0.046, r2: 0.0385, cuff: 0, soft: 0.6 }))]; } });
};
// Quilted sleeveless jacket, open; over a hoodie it is too tight, over tee, shirt or sweater it fits
export const gilet = ({ color = '#2F5D62', zip = '#C9CDD0' } = {}) => {
  const mat = on => cloth('nylon', on, color); return garment('gilet', { covers: ['waist'], pieces: B => {
    const field = (x, y, z) => { const ax = abs(x), puff = abs(cos((y - 0.5) * 70)) ** 0.6; let d = B.torso(x, y, z) - 0.0135 * sstep(0.68, 0.57, y) - 0.021 - (B.waist ? 0.008 * bell(y, 0.62, 0.06) : 0) - 0.0072 * puff * (B.lo ? 0.7 : 1);
      d = smax(d, max(0.497 - y, z > 0 ? 0.012 + 0.09 * max(0, y - 0.6) - ax : -1, 0.064 - len(x, 0, z + 0.004), ax - 0.142 + 0.03 * bell(y, 0.8, 0.05)), 0.006);
      return smin(d, smax(abs(len(x, 0, z + 0.006) - 0.0725) - 0.0075, max(abs(y - 0.888 + 0.2 * z) - 0.0235, z > 0 ? 0.036 - ax : -1), 0.006), 0.007); };
    return [{ on: 'torso', sym: true, mat: mat('torso'), field, step: 0.0042, L: 2 }, { on: 'torso', name: 'zip', trim: true, mat: metal(zip), geo: () => mergeGeometries([1, -1].map(s => strand([0.51, 0.56, 0.62, 0.68, 0.74, 0.8].map(y => { const x = 0.0125 + 0.09 * max(0, y - 0.6); return [x * s, y, onFront((a, b, c) => B.torso(a, b, c) - 0.0135 * sstep(0.68, 0.57, b) - 0.0165, x * s, y)]; }), 0.0024, 0.0024, { flat: 0.6 }))) }]; } });
};

// ---------- bottoms ----------
const pelvisF = (x, y, z) => smin(ell(x, y, z * (1 + 0.3 * sstep(0.555, 0.49, y)), 0, 0.555, 0, 0.146, 0.088, 0.108), rcone(abs(x), y, z, 0.073, 0.53, 0, 0.078, 0.47, 0.001, 0.075, 0.0665), 0.03);
const thighF = (B, r2 = 0.055) => (x, y, z) => { let d = rcone(x, y, z, HIP[0], HIP[1] - 0.04, 0, ...KN, 0.07, r2); if (B.lo) return d; d += B.folds(x, y, z, 0.0013, 46) + 0.0022 * sin(y * 210 + x * 40) * bell(y, 0.315, 0.025) * sstep(0, -0.03, z); return d + 0.0018 * sin((y + (x - 0.08) * 0.8) * 160) * bell(y, 0.45, 0.03) * sstep(0.01, 0.05, z) * sstep(0.1, 0.05, x); };
const waistF = B => (x, y, z) => smax(B.torso(x, y, z) - 0.0085 + 0.0125 * sstep(0.575, 0.508, y), max(y - 0.607, 0.5 - y), 0.006);
const belt = (B, color) => [{ on: 'torso', name: 'belt', slot: 'waist', sym: true, step: 0.0044, lo: [-0.2, 0.56, -0.17], hi: [0.2, 0.62, 0.19], mat: cloth('leather', 'torso', color), field: (x, y, z) => smax(B.torso(x, y, z) - 0.0125, abs(y - 0.592) - 0.0125, 0.003) },
  { on: 'torso', name: 'buckle', slot: 'waist', trim: true, mat: metal('#C2BBAA'), geo: () => { const z = onFront((x, y, w) => B.torso(x, y, w) - 0.0125, 0, 0.592); return mergeGeometries([strand([[-0.017, 0.605, z], [0.017, 0.605, z]], 0.0022), strand([[-0.017, 0.579, z], [0.017, 0.579, z]], 0.0022), strand([[-0.0175, 0.605, z], [-0.0175, 0.579, z]], 0.0022), strand([[0.0175, 0.605, z], [0.0175, 0.579, z]], 0.0022), strand([[-0.0165, 0.592, z + 0.001], [0.004, 0.592, z + 0.001]], 0.0016)]); } }];
const trouserParts = (B, mat, { knee, hem, low, cuff }) => [
  { on: 'pelvis', sym: true, mat: mat('torso'), field: pelvisF }, { on: 'torso', name: 'waist', slot: 'waist', sym: true, step: 0.006, hi: [0.25, 0.64, 0.19], mat: mat('torso'), field: waistF(B) }, { on: 'thigh', mat: mat('thigh'), field: thighF(B, knee) },
  { on: 'shin', step: 0.005, mat: mat('shin'), field: (x, y, z) => { let d = rcone(x, y, z, ...KN, AN[0], low + 0.02, AN[2], knee, hem); if (!B.lo) d += 0.0021 * sin(y * 150 + atan2(x - 0.08, z) * 2) * bell(y, low + 0.055, 0.035) + B.folds(x, y, z, 0.0014, 52) * sstep(0.28, 0.2, y);
    d = smax(d, low - y, 0.004); if (cuff) d = smin(d, tube(len(x - AN[0], 0, z - AN[2]) - hem - 0.001, abs(y - low - 0.018) - 0.0145, 0.004), 0.003); return smax(d, -cap(x, y, z, AN[0], low - 0.05, AN[2], AN[0], low + 0.006, AN[2], hem - 0.0125), 0.003); } }];
export const jeans = ({ color = '#33507A', belt: bc = '#5A3B26', cuff = true } = {}) => {
  const legs = low => ({ id: 'jeans' + +cuff + low, h: `vec2 p = un(q); float a = ang(q), s = (a - 1.5708) * uAx.z, cf = ${cuff ? 'step(q.y, .1405)' : '0.'}; h -= ln(s, .0026) * .0008 * fd(.0013); h -= cf * ln(q.y - .14, .003) * .0008 * fd(.0015);`,
    c: `float a = ang(q), s = (a - 1.5708) * uAx.z, cf = ${cuff ? 'step(q.y, .1405)' : '0.'}; vec3 th = vec3(.66, .3, .06); col = mix(col, cA * 1.5 + vec3(.045, .05, .06), cf * .8); col = mix(col, th, (1. - cf) * ${STITCH('s - .0042', 'q.y', 240)} * .85 * fd(.001)); col = mix(col, th, ${STITCH(`q.y - ${cuff ? '.1335' : '.099'}`, 'a * .055', 240)} * .85 * fd(.001));` });
  const T = { id: 'jeanstop', h: 'h -= step(.02, q.z) * step(q.y, .58) * ln(q.x, .0026) * .0008 * fd(.0013);', c: `float ax = abs(q.x), pk = length(vec2(ax - .118, (q.y - .592) * 1.15)) - .046; col = mix(col, vec3(.66, .3, .06), step(.02, q.z) * step(q.y, .575) * max(${STITCH('pk', 'q.y + ax', 240)}, step(.47, q.y) * ${STITCH('ax - .016', 'q.y', 240)} * step(q.x, 0.)) * .85 * fd(.001));` };
  return garment('jeans' + +cuff, { pieces: B => [...trouserParts(B, on => cloth('denim', on, color, { marks: on === 'torso' ? T : legs(on === 'shin' ? 1 : 0) }), { knee: 0.055, hem: 0.0505, low: cuff ? 0.104 : 0.09, cuff }), ...belt(B, bc)] });
};
export const trousers = ({ color = '#6B6256', belt: bc = '#3A2A20' } = {}) => {
  const L = { id: 'crease', h: 'float a = ang(q); h += (ln(a * uAx.z, .003) * step(0., q.z) + ln((abs(a) - 3.1416) * uAx.z, .003)) * .0007 * fd(.0016); h -= ln((a - 1.5708) * uAx.z, .0022) * .0005 * fd(.0012);' }, T = { id: 'fly', h: 'float ax = abs(q.x); h -= step(.02, q.z) * step(q.y, .58) * ln(q.x, .0022) * .0006 * fd(.0012); h -= step(q.y, .578) * step(.5, q.y) * ln(ax - .108 - (.578 - q.y) * .45, .0024) * .0008 * fd(.0013);' };
  return garment('trousers', { pieces: B => [...trouserParts(B, on => cloth('wool', on, color, { marks: on === 'torso' ? T : L }), { knee: 0.0545, hem: 0.048, low: 0.082 }), ...belt(B, bc)] });
};
// A skirt is one bell for standing and another shape for sitting; the figure swaps them. hem - height of the lower edge
export const skirt = ({ color = '#4A5568', cloth: kind = 'wool', hem = 0.2, tights = null, belt: bc = null } = {}) => garment('skirt' + hem, { bare: tights ? [] : ['shin'], pieces: B => { const m = cloth(kind, 'torso', color, { marks: { id: 'plain' } }); return [
  { on: 'pelvis', name: 'stand', when: 'stand', sym: true, step: 0.007, lo: [-0.27, hem - 0.03, -0.25], hi: [0.27, 0.63, 0.25], mat: m, field: (x, y, z) => { const t = clamp((0.6 - y) / 0.57, 0, 1), a = atan2(x, z * 1.1), r = 0.111 + 0.02 * bell(y, 0.5, 0.09) + 0.085 * t ** 0.8 + (B.lo ? 0.003 : 0.0065) * t * cos(a * 11 + 0.8 * sin(a * 3)); return smax((len(x, 0, z * (1.28 - 0.18 * sstep(0, 0.3, t))) - r) * 0.88, max(y - 0.606, hem - y), 0.005); } },
  { on: 'pelvis', name: 'sit', when: 'sit', sym: true, step: 0.0068, lo: [-0.2, hem - 0.03, -0.17], hi: [0.2, 0.63, 0.43], mat: m, field: (x, y, z) => { const ax = abs(x), q = z - 0.29, k = clamp((0.54 - y) / 0.27, 0, 1), fold = B.lo ? 0 : 0.006 * k * sin(atan2(ax, q * 1.5 + 0.001) * 9 + 1); let d = smin(rcone(x, y, z * 1.2, 0, 0.5, 0, 0, 0.6, 0, 0.148, 0.112), cap(ax, y, z, 0.05, 0.535, 0.02, 0.074, 0.542, 0.285, 0.076), 0.05); d = smin(d, max(rbox(x, y, z, 0, 0.42, 0.298 + 0.012 * k, 0.142 + 0.02 * k, 0.24, 0.068 + 0.02 * k, 0.062) + fold, y - 0.56), 0.05); return smax(smax(d, y - 0.606, 0.008), hem + 0.03 - y, 0.008); } },
  { on: 'torso', name: 'band', slot: 'waist', sym: true, step: 0.0052, lo: [-0.2, 0.55, -0.17], hi: [0.2, 0.63, 0.19], mat: bc ? cloth('leather', 'torso', bc) : m, field: (x, y, z) => smax(B.torso(x, y, z) - 0.0115, abs(y - 0.594) - 0.016, 0.003) },
  ...(tights ? [{ on: 'shin', name: 'tights', mat: cloth('jersey', 'shin', tights), field: (x, y, z) => smin(rcone(x, y, z, ...KN, 0.08, 0.08, -0.004, 0.0445, 0.0265), ell(x, y, z, 0.082, 0.225, -0.014, 0.0375, 0.06, 0.0385), 0.03) }] : [])]; } });

// ---------- shoes ----------
const X0 = AN[0], plan = (u, z) => smin(smin(len(u, 0, z + 0.03) - 0.043, len(u - 0.002, 0, z - 0.056) - 0.0545, 0.05), len(u + 0.001, 0, z - 0.088) - 0.042, 0.04);
const vamp = (u, z) => 0.104 - 0.004 * sstep(-0.04, 0, z) - 0.031 * sstep(-0.005, 0.078, z) - 0.012 * sstep(0.078, 0.132, z) - 3.2 * u * u, HOLES = [0.06, 0.0465, 0.033, 0.0195, 0.006];
const sole = (color, thick = 0.034, out = 0.0044) => ({ on: 'foot', name: 'sole', step: 0.0042, hi: [0.16, 0.06, 0.18], ao: 0.6, mat: cloth('rubber', 'foot', color, { marks: { id: 'sole', h: 'float y = q.y - .006 * smoothstep(.075, .13, q.z); h -= ln(y - .0195, .0024) * .0007 * fd(.0012);', c: 'float y = q.y - .006 * smoothstep(.075, .13, q.z); col *= 1. - .22 * ln(y - .0195, .0024);' } }),
  field: (x, y, z) => { const u = x - X0, yy = y - 0.006 * sstep(0.075, 0.13, z); return smax(plan(u, z) - out - 0.0018 * sstep(0.02, 0, yy), max(-yy, yy - thick - 0.004 * sstep(-0.01, -0.06, z)), 0.005); } });
export const sneakers = ({ color = '#F1EEE7', sole: sc = '#FBFAF6', laces = '#FFFFFF', heel = color } = {}) => {
  const f = (x, y, z) => { const u = x - X0; let d = smax(plan(u, z), y - vamp(u, z), 0.024); d = smin(d, torus(u, y, z, 0, 0.1, -0.024, 0.041, 0.0118, 1.12), 0.012); d = smax(d, -ell(u, y, z, 0, 0.121, -0.022, 0.032, 0.028, 0.036), 0.008); const ty = y - 0.1, tz = z - 0.014; d = smin(d, rbox(u, ty * 0.878 - tz * 0.479, ty * 0.479 + tz * 0.878, 0, 0.004, 0, 0.021, 0.029, 0.0045, 0.0042), 0.008); return smax(smin(d, ell(u, y, z, 0, 0.098, -0.071, 0.01, 0.015, 0.006), 0.006), 0.026 - y, 0.006); };
  const M = { id: 'sneaker', h: `float u = q.x - .08, au = abs(u), tc = q.z - .074 - 6. * u * u, top = step(.03, q.y), ez = step(-.012, q.z) * step(q.z, .068) * step(.062, q.y); h -= (top * ln(tc, .0024) + ez * ln(au - .031, .0024) + step(q.z, -.02) * top * ln(q.z + .036 - 1.6 * (q.y - .03) * (q.y - .03), .0024)) * .0008 * fd(.0012);`,
    c: `float u = q.x - .08, au = abs(u), tc = q.z - .074 - 6. * u * u, top = step(.03, q.y); float hl = top * step(q.z + .036 - 1.6 * (q.y - .03) * (q.y - .03), 0.); col = mix(col, cB, hl); col *= 1. - .14 * top * ${STITCH('tc + .004', 'u', 300)} * fd(.0009);
      vec2 g = fract(vec2(u, q.z) / .0058) - .5; col *= 1. - .45 * (1. - smoothstep(.15, .26, length(g))) * step(.012, tc) * step(.05, q.y) * step(au, .03) * fd(.0012);
      float lv = 0., lh = 0.; for (int k = 0; k < 5; k++) { float d = length(vec2(au - .021, q.z - .06 + .0135 * float(k))); lv = max(lv, ln(d - .0029, .0017)); lh = max(lh, 1. - smoothstep(.0012, .0019, d)); } float t2 = step(.07, q.y); col = mix(mix(col, vec3(.42, .44, .48), lv * t2 * .85), vec3(.03), lh * t2);` };
  return garment('sneakers', { pieces: () => [{ on: 'foot', name: 'upper', ao: 0.6, aoD: 0.006, mat: cloth('leather', 'foot', color, { second: heel, marks: M, rough: 0.5 }), field: f, hi: [0.16, 0.16, 0.17] }, sole(sc), { on: 'foot', name: 'laces', trim: true, mat: cord(laces), geo: () => {
    const at = (u, z, up) => [X0 + u, onTop(f, X0 + u, z) + up, z], o = { flat: 0.55, out: [0, 1, 0], rad: 6 }, seg = (a, z0, b, z1, up) => strand([at(a, z0, 0.0009), at(a + (b - a) * 0.25, z0 + (z1 - z0) * 0.25, up), at(a + (b - a) * 0.75, z0 + (z1 - z0) * 0.75, up), at(b, z1, 0.0009)], 0.0024, 0.0024, { ...o, seg: 4 }), U = 0.021, G = [seg(-U, HOLES[0], U, HOLES[0], 0.0026)];
    for (let k = 0; k < 4; k++) G.push(seg(U, HOLES[k], -U, HOLES[k + 1], 0.0032), seg(-U, HOLES[k], U, HOLES[k + 1], 0.0048)); const zc = HOLES[4] + 0.004, c = at(0, zc, 0.006), r = (a, b, d) => [c[0] + a, c[1] + b, c[2] + d];
    for (const s of [1, -1]) G.push(strand([c, r(0.009 * s, 0.006, -0.003), r(0.022 * s, 0.006, 0.002), r(0.024 * s, 0.002, 0.012), r(0.011 * s, 0.002, 0.009), r(0.002 * s, 0.001, 0.002)], 0.0023, 0.0023, { ...o, seg: 5 }), strand([c, at(0.008 * s, zc + 0.012, 0.003), at(0.014 * s, zc + 0.026, 0.0028), at(0.016 * s, zc + 0.04, 0.0028)], 0.0023, 0.0023, { ...o, seg: 5 }));
    return mergeGeometries(G); } }] });
};
export const boots = ({ color = '#4A3022', sole: sc = '#1F1A17' } = {}) => {
  const M = { id: 'boot', h: 'float g = step(.082, q.y) * step(q.y, .15) * step(abs(q.z + .012 + .1 * (.15 - q.y)), .017) * step(.03, abs(q.x - .08)); h -= g * (.5 + .5 * sin(q.z * 1900.)) * .0008 * show(300.);', c: 'float g = step(.082, q.y) * step(q.y, .15) * step(abs(q.z + .012 + .1 * (.15 - q.y)), .017) * step(.03, abs(q.x - .08)); col = mix(col, vec3(.02, .018, .016), g * .85);' };
  return garment('boots', { pieces: () => [{ on: 'foot', name: 'upper', ao: 0.6, aoD: 0.006, mat: cloth('leather', 'foot', color, { marks: M }), field: (x, y, z) => { const u = x - X0; let d = smax(plan(u, z) + 0.001, y - vamp(u, z) + 0.004, 0.026); d = smin(d, smax(rcone(u, y, z * 1.06, 0, 0.07, -0.022, 0, 0.17, -0.016, 0.043, 0.041), y - 0.162, 0.005), 0.03); d = smax(d, -cap(u, y, z, 0, 0.15, -0.016, 0, 0.22, -0.016, 0.036), 0.004); return smax(d, 0.022 - y, 0.005); } }, sole(sc, 0.026, 0.0052)] });
};

// ---------- hats and extras ----------
export const beanie = ({ color = '#C2543C' } = {}) => garment('beanie', { hair: 'under', pieces: () => [{ on: 'head', sym: true, mat: cloth('knit', 'head', color, { marks: { id: 'beanie', h: 'h -= rib(q, 60.) * .0024 * fd(.004);' } }), field: (x, y, z) => { const t = y - 1.1 - 0.16 * z; let d = smax(ell(x, y, z + 0.008, 0, 1.075, 0, 0.134, 0.152, 0.141), -t, 0.006); d = smin(d, tube(len(x / 0.95, 0, z + 0.004) - 0.1365, abs(t - 0.026) - 0.021, 0.0065), 0.006); return smax(d, -ell(x, y, z + 0.006, 0, 1.06, 0, 0.122, 0.13, 0.128), 0.004); } }] });
export const lanyard = ({ color = '#D9573B', card = '#FBFAF6' } = {}) => garment('lanyard', { pieces: B => { const over = (x, y, z) => B.torso(x, y, z) - 0.0215, z0 = onFront(over, 0, 0.7); return [
  { on: 'torso', name: 'strap', trim: true, mat: cord(color), geo: () => mergeGeometries([1, -1].map(s => strand([[0.058, 0.905, -0.03], [0.064, 0.893, 0.02], ...[[0.055, 0.85], [0.036, 0.8], [0.016, 0.75], [0.002, 0.724]].map(([x, y]) => [x, y, onFront(over, x, y)])].map(p => [p[0] * s, p[1], p[2]]), 0.0046, 0.0046, { flat: 0.28, seg: 8 }))) },
  { on: 'torso', name: 'card', trim: true, cast: true, mat: button(card), geo: () => { const g = new THREE.BoxGeometry(0.058, 0.076, 0.003).rotateX(-0.05).translate(0, 0.682, z0 + 0.003); return g; } },
  { on: 'torso', name: 'print', trim: true, mat: button(color), geo: () => mergeGeometries([[0, 0.71, 0.058, 0.016], [-0.006, 0.684, 0.034, 0.005], [-0.011, 0.672, 0.024, 0.004]].map(([x, y, w, h]) => new THREE.BoxGeometry(w, h, 0.0012).rotateX(-0.05).translate(x, y, z0 + 0.0046 - (y - 0.682) * 0.05))) }]; } });

// ---------- a second set, to show that the figure does not know what it wears ----------
export const overalls = ({ color = '#4E5F73' } = {}) => garment('overalls', { covers: ['waist'], pieces: B => { const m = on => cloth('denim', on, color, { marks: { id: 'plain' } }), w = waistF(B), field = (x, y, z) => { const b = B.torso(x, y, z), ax = abs(x); let d = w(x, y, z); if (z > 0) { d = smin(d, smax(b - 0.0105, max(ax - 0.079 - 0.075 * sstep(0.68, 0.59, y), y - 0.772, 0.58 - y), 0.005), 0.004); d = smin(d, smax(b - 0.0145, max(ax - 0.044, y - 0.742, 0.672 - y), 0.003), 0.002); } return smin(d, smax(b - 0.0125, max(abs(ax - max(0, z > 0 ? 0.07 : 0.07 - 0.35 * (0.86 - y) * sstep(0.86, 0.8, y))) - 0.0145, 0.6 - y), 0.004), 0.003); };
  return [...trouserParts(B, m, { knee: 0.055, hem: 0.0505, low: 0.09 }).filter(p => p.name !== 'waist'), { on: 'torso', name: 'bib', sym: true, mat: m('torso'), field }, { on: 'torso', name: 'clasps', trim: true, mat: metal('#C9A25A'), geo: buttons(field, [[0.07, 0.757], [-0.07, 0.757]], 0.0088) }]; } });
export const waistcoat = ({ color = '#5A4634', buttons: bc = '#2A211B' } = {}) => garment('waistcoat', { covers: ['waist'], pieces: B => { const field = (x, y, z) => { const b = B.torso(x, y, z) - 0.0125 * sstep(0.62, 0.55, y), ax = abs(x); let r = max(y - 0.96, 0.073 - len(x, 0, z), 0.53 - (z > 0 ? 0.02 * bell(ax, 0.045, 0.03) : 0) - y, ax - 0.123 - 0.05 * sstep(0.74, 0.66, y)); if (z > 0) r = max(r, (0.38 * (y - 0.7) - ax) * 0.94); let d = smax(b - 0.013, r, 0.007); if (z > 0 && y < 0.72) d += 0.0032 * bell(x, -0.011, 0.0032); return z > 0 ? smin(d, smax(b - 0.0155, max(abs(ax - 0.078) - 0.026, abs(y - 0.632 - 0.12 * (ax - 0.078)) - 0.0055), 0.002), 0.002) : d; };
  return [{ on: 'torso', mat: cloth('wool', 'torso', color, { marks: { id: 'plain' } }), field }, { on: 'torso', name: 'buttons', trim: true, mat: button(bc), geo: buttons(field, [0.688, 0.655, 0.622, 0.589].map(y => [0.002, y]), 0.0062) }]; } });
export const flatCap = ({ color = '#5C5348' } = {}) => garment('flatCap', { hair: 'under', pieces: B => [{ on: 'head', sym: true, step: 0.0038, mat: cloth('wool', 'torso', color, { marks: { id: 'plain' } }), field: (x, y, z) => { const t = y - 1.158 + 0.2 * (z + 0.01), a = atan2(x, z + 0.012); let d = ell(x, t, z + 0.012, 0, 0.004, 0, 0.146, 0.05, 0.15) + (B.lo ? 0 : 0.0022) * (1 - abs(sin(a * 4))) ** 4 * sstep(0.02, 0.06, len(x, 0, z + 0.012)); d = smin(smin(d, sph(x, t, z + 0.012, 0, 0.055, 0, 0.009), 0.006), max(len(x / 0.125, (z + 0.002) / 0.133, 0) * 0.128 - 0.128, abs(y - 1.127 + 0.14 * z) - 0.018), 0.012); const bz = z - 0.115, by = y - 1.119 + 0.24 * bz + 2.2 * x * x; return smin(d, smax(ell(x, by, bz, 0, 0, 0, 0.088, 0.3, 0.068), abs(by) - 0.0055, 0.004), 0.006); } }] });

// ---------- work clothes: go last in the outfit ----------
// An apron: a bib with straps on the torso and a skirt panel that hangs from the pelvis in front of both legs.
export const apron = ({ color = '#C9773F' } = {}) => garment('apron', { pieces: B => {
  const bib = (x, y, z) => { const b = B.torso(x, y, z), ax = abs(x); let d = 1; if (z > 0) d = smax(b - 0.0175, max(ax - 0.082 - 0.09 * sstep(0.7, 0.58, y), y - 0.785, 0.5 - y), 0.005);
    d = smin(d, smax(b - 0.0165, max(abs(ax - (z > 0 ? 0.07 : 0.07 - 0.3 * (0.86 - y) * sstep(0.86, 0.8, y))) - 0.011, 0.6 - y), 0.004), 0.003); return smin(d, smax(b - 0.019, abs(y - 0.585) - 0.012, 0.004), 0.003); };
  const skirt = (x, y, z) => { const t = (0.6 - y) / 0.27, rx = 0.158 + 0.022 * t, rz = 0.122 + 0.03 * t + B.belly * 0.012, r = len(x / rx, 0, z / rz), d = (r - 1) * min(rx, rz) + 0.004 * sin(atan2(x, z) * 9) * sstep(0.1, 0.9, t); return smax(abs(d) - 0.0095, max(y - 0.6, 0.335 - y, 0.015 - z), 0.006); };
  return [{ on: 'torso', name: 'bib', sym: true, mat: cloth('poplin', 'torso', color, { marks: { id: 'plain' } }), field: bib }, { on: 'pelvis', name: 'panel', mat: cloth('poplin', 'torso', color, { marks: { id: 'plain' } }), field: skirt, step: 0.006, lo: [-0.21, 0.31, -0.02], hi: [0.21, 0.63, 0.19] }]; } });
// A soft white cook's hat: a band and a puffed crown.
export const cookHat = ({ color = '#F4EFE4' } = {}) => garment('cookHat', { hair: 'under', pieces: () => [{ on: 'head', step: 0.0045, hi: [0.19, 1.34, 0.21], mat: cloth('poplin', 'torso', color, { marks: { id: 'plain' } }), field: (x, y, z) => {
  const t = y - 1.125 - 0.16 * z, a = atan2(x, z), band = tube(len(x / 0.95, 0, z + 0.004) - 0.136, abs(t - 0.028) - 0.026, 0.006), puff = ell(x + 0.006, t, z + 0.012, 0, 0.098, 0, 0.158, 0.058, 0.155) + 0.0042 * sin(a * 12) * sstep(0.1, 0.05, t) * sstep(0.05, 0.1, len(x, 0, z));
  let d = smin(band, smax(puff, 0.045 - t, 0.01), 0.016); return smax(d, -ell(x, y, z + 0.006, 0, 1.06, 0, 0.123, 0.15, 0.129), 0.004); } }] });

// ---------- ready people: spread them into figure() and change what you like ----------
const H = (cut, color) => ({ cut, color });
export const LOOKS = [
  { face: 0, skin: SKINS[1], hair: H('side', '#4A3324'), height: 1.76, outfit: [tee({ color: '#EDE8DD' }), blazer({ color: '#46505F' }), trousers({ color: '#7A6E5E' }), sneakers()] },
  { face: 1, skin: SKINS[5], hair: H('afro', '#1D1512'), waist: true, height: 1.68, width: 0.95, outfit: [sweater({ color: '#D79A3C' }), jeans({ color: '#2B3F5C' }), boots()] },
  { face: 2, skin: SKINS[2], hair: H('slick', '#1F1A18'), beard: 'short', moustache: true, height: 1.8, width: 1.05, broad: 0.008, outfit: [hoodie({ color: '#5F7A6C' }), jeans(), sneakers({ color: '#3A3F45', heel: '#D9573B' })] },
  { face: 3, skin: SKINS[1], hair: H('bob', '#17130F'), waist: true, height: 1.63, width: 0.93, outfit: [shirt({ color: '#F1EFE9', second: '#7E95B5', pattern: 'stripe' }), skirt({ color: '#3F5F5B' }), boots({ color: '#2A2422' })] },
  { face: 4, skin: SKINS[0], hair: H('mop', '#A4602F'), height: 1.84, width: 0.95, outfit: [shirt({ color: '#D8A08A', second: '#7B3B36', pattern: 'check', rolled: true, tucked: false }), jeans({ color: '#5E7FA3', cuff: false }), sneakers({ heel: '#3D6B5C' })] },
  { face: 5, skin: SKINS[0], hair: H('lowBun', '#A79C90'), waist: true, belly: 0.9, height: 1.62, width: 1.06, glasses: { color: '#8B4A3B', shape: 'round' }, outfit: [shirt({ color: '#E8EEF0' }), gilet({ color: '#7A4B5E' }), trousers({ color: '#3C4048' }), sneakers({ color: '#D8D2C6' })] },
  { face: 6, skin: SKINS[3], hair: H('crop', '#1C1613'), beard: 'stubble', height: 1.86, width: 0.96, glasses: { color: '#1C1D22', shape: 'square' }, outfit: [tee({ color: '#30343B', print: '#E9C46A' }), jeans({ color: '#23262D', cuff: false }), lanyard(), sneakers()] },
  { face: 7, skin: SKINS[2], hair: H('long', '#3A241A'), waist: true, height: 1.72, width: 0.93, outfit: [tee({ color: '#F4F1EA' }), blazer({ color: '#A9533F' }), jeans({ color: '#3A5C86' }), boots({ color: '#6B4630' })] },
  { face: 8, skin: SKINS[6], hair: null, beard: 'goatee', moustache: true, height: 1.79, width: 1.1, broad: 0.012, belly: 0.6, outfit: [shirt({ color: '#C9D7E3', tucked: false, rolled: true }), trousers({ color: '#4B5140' }), boots()] },
  { face: 9, skin: SKINS[0], hair: H('knot', '#C99A55'), waist: true, height: 1.7, width: 0.9, outfit: [hoodie({ color: '#C9B7D6', zip: true }), jeans({ color: '#6F8FB0' }), sneakers({ heel: '#E0A93F' })] },
  { face: 10, skin: SKINS[4], hair: H('curly', '#2A1B14'), height: 1.7, width: 0.93, outfit: [tee({ color: '#E7E2D6' }), gilet({ color: '#D9732F' }), jeans(), beanie({ color: '#34495E' }), sneakers({ color: '#28505A' })] },
  { face: 11, skin: SKINS[1], hair: H('ring', '#C9C2B6'), beard: 'full', moustache: true, belly: 0.8, height: 1.73, width: 1.05, outfit: [sweater({ color: '#7D8CA3' }), trousers({ color: '#4A3F36' }), boots()] },
];
