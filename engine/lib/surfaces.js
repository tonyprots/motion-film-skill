// Procedural materials for three.js worlds (WebGL2): wood, brick, plaster, metal, stone, cloth, paper. No image files.
//   surface(recipe) - a MeshStandardMaterial painted by GLSL: colour, roughness, metalness and real relief;
//   materials()     - ready recipes; every one takes its own colours, and recolouring does not add a shader.
// Read references/surfaces.md first. Light and environment decide more than the recipe: see scene-light.js.
import * as THREE from 'three';
import { noiseTex, NOISE } from './scene-light.js';

const LIB = /* glsl */`${NOISE}
  float gPx; // size of a screen pixel on the surface, metres
  float show(float freq){ return 1. - smoothstep(.35, .9, gPx * freq); }       // fades a pattern of that frequency before it gets finer than a pixel
  vec4 rnd(vec3 p){ ivec3 i = ivec3(floor(p)); i += (i.yzx >> 6) * ivec3(29, 37, 43); // four stable random numbers per cell
    return vec4(texelFetch(tN, i & 63, 0).r, texelFetch(tN, (i + ivec3(17, 5, 31)) & 63, 0).r, texelFetch(tN, (i + ivec3(41, 23, 11)) & 63, 0).r, texelFetch(tN, (i + ivec3(7, 53, 19)) & 63, 0).r); }
  // vn lies on a grid along the axes: as fine relief it reads as knitting or a maze of right angles. These two turn the grid,
  // fbr once more for every octave. Use them for everything visible close up.
  const mat3 TURN = mat3(.36, .48, -.8, -.8, .6, 0., .48, .64, .6);
  float vr(vec3 p){ return vn(TURN * p); }
  float fbr(vec3 p, int o){ float a = .5, s = 0., w = 0.; for (int i = 0; i < 6; i++){ if (i >= o) break; p = TURN * p * 2.03 + 11.7; s += a * vn(p); w += a; a *= .5; } return s / w; }
  // fbr that fades to its average and, once faded, is not computed at all. Prefer it to fbr(..) * show(..)
  float fine(vec3 p, int o, float freq){ float s = show(freq); return s > .01 ? mix(.5, fbr(p, o), s) : .5; }
  // The card blends texels in 1/256 steps. On a broad relief (tall and wide against a pixel) they show as a fine square net:
  // there use this one, blended in the shader. Eight reads instead of one.
  float vp(vec3 p){ vec3 b = floor(p), f = p - b; f = f * f * (3. - 2. * f); ivec3 i = ivec3(b); ivec2 e = ivec2(0, 1);
    #define T(o) texelFetch(tN, (i + o) & 63, 0).r
    return mix(mix(mix(T(e.xxx), T(e.yxx), f.x), mix(T(e.xyx), T(e.yyx), f.x), f.y), mix(mix(T(e.xxy), T(e.yxy), f.x), mix(T(e.xyy), T(e.yyy), f.x), f.y), f.z); }
  float cells(vec3 p){ p = TURN * p; vec3 b = floor(p - .5); float d1 = 9., d2 = 9.;  // 0 on the borders of irregular cells: leather, cracks
    for (int i = 0; i < 8; i++){ vec3 c = b + vec3(i & 1, (i >> 1) & 1, i >> 2), k = p - c - .5 - (rnd(c).xyz - .5) * .8; float d = dot(k, k); if (d < d1) { d2 = d1; d1 = d; } else d2 = min(d2, d); }
    return sqrt(d2) - sqrt(d1); }
  vec2 wall(vec3 q, vec3 n){ n = abs(n); return n.y > .7 ? q.xz : vec2(n.x > n.z ? q.z : q.x, q.y); } // unrolls a pattern on walls and floors
`;
const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };

// space  'world'  - one pattern runs through neighbouring objects (walls, floors); swims on anything that moves
//        'object' - the pattern belongs to the object
//        'rest'   - geometry attribute 'rest', written by sculpt(): seams and prints of a moving part (figure.js)
//        'grain'  - x runs along the longest side of each part; survives mergeStatic. For wood and brushed metal
// height GLSL body of float height(vec3 q, vec3 n): relief in metres. It is evaluated at three points, so keep it short
// paint  GLSL statements: read q (position, metres), n (normal), h (height here), tone (0..1, one per part), cA cB cC;
//        write col, rgh (multiplies roughness), met (0..1)
// extra  GLSL functions shared by height and paint
export function surface({ base = {}, physical = false, space = 'world', colors = [], height = null, relief = 1, paint = '', extra = '' }) {
  const m = new (physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({ roughness: 0.8, metalness: 0, ...base });
  const u = { tN: { value: noiseTex() }, uRelief: { value: relief } };
  ['cA', 'cB', 'cC'].forEach((k, i) => { u[k] = { value: new THREE.Color(colors[i] ?? colors[0] ?? '#ffffff') }; });
  m.userData.u = u; m.userData.grain = space === 'grain';
  const key = 'surface' + hash([physical, space, height, paint, extra].join('|'));
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nout vec3 vQ; out vec3 vQN; flat out float vTone;' + (space === 'grain' ? ' in vec4 aGrain;' : space === 'rest' ? ' in vec3 rest;' : ''))
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        { mat4 mm = modelMatrix;
          #ifdef USE_INSTANCING
            mm = modelMatrix * instanceMatrix;
          #endif
          vTone = .5; vQN = ${space === 'world' ? 'normalize(mat3(mm) * objectNormal)' : 'objectNormal'}; vQ = ${space === 'world' ? '(mm * vec4(transformed, 1.)).xyz' : space === 'rest' ? 'rest' : 'transformed'};
          ${space === 'grain' ? 'if (aGrain.w > 1.5) { vQ = aGrain.xyz; vTone = aGrain.w - 2.; }' : ''} }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nin vec3 vQ; in vec3 vQN; flat in float vTone; uniform float uRelief; uniform vec3 cA, cB, cC;\n${LIB}\n${extra}
        float height(vec3 q, vec3 n){ ${height || 'return 0.;'} }\nfloat gRgh = 1., gMet = -1.;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        gPx = max(length(dFdx(vQ)), length(dFdy(vQ)));
        { vec3 q = vQ, n = normalize(vQN), col = cA; float tone = vTone, rgh = 1., met = -1., h = height(q, n);
          ${paint}
          diffuseColor.rgb *= col; gRgh = rgh; gMet = met; }`)
      // no sharper than the normal varies inside a pixel: a thin curved edge stops sparkling
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(max(roughnessFactor * gRgh, length(fwidth(normalize(vNormal))) * 1.6), .04, 1.);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nif (gMet >= 0.) metalnessFactor = gMet;');
    // The height is computed anew one pixel to the right and one up. Taking dFdx of the height itself is cheaper,
    // but works in blocks of 2x2 pixels: joints get teeth and cloth gets lumps.
    if (height) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 q = vQ, n = normalize(vQN), sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
          float h0 = height(q, n), det = dot(sx, r1) * faceDirection;
          vec3 g = sign(det) * ((height(q + dFdx(vQ), n) - h0) * r1 + (height(q + dFdy(vQ), n) - h0) * r2) * uRelief, nn = abs(det) * normal - g;
          if (dot(nn, nn) > 1e-24) normal = normalize(nn); }`);
  };
  m.customProgramCacheKey = () => key;
  return m;
}

// ---------- recipes ----------
const std = (roughness, o) => ({ roughness, ...o });
const COURSES = (w, h, gap) => /* glsl */`
  const vec2 BS = vec2(${w.toFixed(3)}, ${h.toFixed(3)});
  vec2 cell(vec2 p, out vec2 f){ p /= BS; float row = floor(p.y); p.x += mod(row, 2.) * .5; f = fract(p); return vec2(floor(p.x), row); }
  float edge(vec2 f){ vec2 d = min(f, 1. - f) * BS; return min(d.x, d.y); }
  // soft edge of a block, w metres wide; wob makes it uneven, as cut and worn stone is
  float worn(vec2 f, float wob, float w){ return 1. - smoothstep(0., w, edge(f) + wob); }
  // the joint gets wider and paler as pixels grow, then dissolves into the average colour
  float joint(vec2 f){ return (1. - smoothstep(${(gap * 0.5).toFixed(4)}, ${(gap * 0.95).toFixed(4)} + gPx, edge(f))) * (1. - smoothstep(${(gap * 0.9).toFixed(4)}, ${(gap * 3.6).toFixed(4)}, gPx)); }
`;
export const RECIPES = {
  // Boards 18 cm wide, each with its own tone and heart. Layers are rings around the heart: flames on the wide side,
  // straight lines on the edge, arcs on the end.
  wood: ([a = '#8E6743', b = '#C9A67A'] = [], { roughness = 0.5 } = {}) => ({ space: 'grain', colors: [a, b], base: std(roughness),
    extra: /* glsl */`const float PW = .18;
      float rings(vec3 q, out vec4 r, out float w, out float seam){ float pl = floor(q.y / PW + .5); r = rnd(vec3(pl + 7., floor(vTone * 61.), 5.)); q.y -= pl * PW;
        seam = (1. - smoothstep(.0008, .0022 + gPx, PW * .5 - abs(q.y))) * show(60.); q.x += r.x * 9.; w = fbm(vec3(q.x * .9, q.yz * 14.), 3);
        float d = length(q.yz + vec2((r.y - .5) * .13, .05 + .16 * r.z)) + q.x * .01 + .03 * fbm(vec3(q.x * .8, q.yz * 4.) + r.w * 9., 3) + .004 * w, f = fract(d * 62.);
        return mix(.5, smoothstep(0., .72, f) * (1. - smoothstep(.86, 1., f)), show(75.)); }`,
    height: 'float s = show(200.); vec2 y = q.yz; float seam = (1. - smoothstep(.0006, .0024 + gPx, .09 - abs(q.y - floor(q.y / .18 + .5) * .18))) * show(60.); return (s > .01 ? (vn(vec3(q.x * 6., y * 260.)) * .00022 - smoothstep(.70, .86, vn(vec3(q.x * 14., y * 420.))) * .0003) * s : 0.) - seam * .0012;',
    paint: /* glsl */`vec4 r; float w, seam, ring = rings(q, r, w, seam), s = show(200.), fine = mix(.5, vn(vec3(q.x * 6., q.yz * 260.)), s), pore = s > .01 ? smoothstep(.70, .86, vn(vec3(q.x * 14., q.yz * 420.))) * s : 0.;
      col = mix(cB, cA, clamp(ring * .46 + w * .5 - .02, 0., 1.)) * (.92 + .16 * fine) * (.86 + .22 * r.w + .08 * tone) * (1. - .3 * pore) * (1. - .55 * seam); rgh = .82 + .28 * ring + .2 * pore;` }),
  // End-grain blocks, a hard-wearing workshop or museum floor
  blocks: ([a = '#94765B', b = '#C2A583'] = [], { roughness = 0.62 } = {}) => ({ colors: [a, b], base: std(roughness), extra: COURSES(0.125, 0.08, 0.004),
    height: 'vec2 f; cell(wall(q, n), f); float s = show(260.); return -worn(f, 0., .005 + gPx) * .0011 * show(70.) + (s > .01 ? vr(q * 260.) * .00016 * s : 0.);',
    paint: /* glsl */`vec2 f, id = cell(wall(q, n), f); vec4 r = rnd(vec3(id, 7.)); float jf = 1. - smoothstep(.008, .035, gPx), j = joint(f), big = fbm(q * .9, 4), mid = fbr(q * 5., 2);
      // a block is sawn from a thick log: its heart lies outside, the rings are arcs
      float an = r.x * 6.283, d = length((f - .5) * BS + vec2(cos(an), sin(an)) * (.06 + .12 * r.y)) + (fine(q * 22., 2, 90.) - .5) * .012, k = fract(d * (130. + 90. * r.z));
      float ring = mix(.5, smoothstep(0., .75, k) * (1. - smoothstep(.85, 1., k)), show(260.)), sp = show(420.), pore = sp > .01 ? smoothstep(.62, .8, vr(q * 420.)) * sp : 0., oil = smoothstep(.55, .72, fbm(q * 1.4 + 9., 4));
      col = mix(cA, cB, clamp(mix(.5, r.w, .25 + .75 * jf) * .8 + .1 - (ring - .5) * .34 * jf, 0., 1.)) * (1. + (r.z - .5) * .2 * jf) * (.78 + .4 * big) * (.9 + .2 * mid) * (1. - .22 * pore) * (1. - .28 * oil) * (1. - .45 * j); rgh = 1. - .4 * oil + .18 * mid + .1 * ring;` }),
  brick: ([a = '#A8654F', b = '#7C4A3C', c = '#BDB4A6'] = [], { roughness = 0.95 } = {}) => ({ colors: [a, b, c], base: std(roughness),
    extra: COURSES(0.26, 0.078, 0.011) + 'float gap(vec3 q, vec2 f){ return worn(f, (fine(q * 34., 2, 70.) - .5) * .0055 - .0045, .004 + gPx); }',
    height: 'vec2 f, p = wall(q, n), id = cell(p, f); float g = gap(q, f), s = fine(q * 55., 2, 110.); return -g * .0045 + (rnd(vec3(id, 3.)).z * .002 + s * .0026) * (1. - g) + g * s * .0016;',
    paint: /* glsl */`vec2 f, id = cell(wall(q, n), f); vec4 r = rnd(vec3(id, 3.)); float jf = 1. - smoothstep(.006, .026, gPx), big = fbm(q * .7, 4), s = fine(q * 55., 2, 110.), fire = fbr(q * 7. + r.xyz * 9., 2);
      col = mix(mix(cA, cB, .45), mix(cA, cB, clamp(r.x * .6 + .35 * step(.86, r.y) + (fire - .5) * .9, 0., 1.)), .35 + .65 * jf) * (.80 + .34 * big) * (.7 + .6 * s);
      col *= 1. - .3 * smoothstep(.62, .74, s) * jf; col = mix(col, cC * (.7 + .5 * s), gap(q, f) * .85 * (1. - smoothstep(.010, .040, gPx)));` }),
  // Trowel strokes: long, bent, slightly polished where the blade pressed
  plaster: ([a = '#EFE6D8'] = [], { roughness = 0.95 } = {}) => ({ colors: [a], base: std(roughness),
    extra: 'float strokes(vec3 q){ q += .16 * vp(q * 2.3 + 5.); return vp(TURN * q * vec3(2.6, 7., 2.6)) * .68 + vp(q.zxy * vec3(6., 6., 19.) + 9.) * .32; }',
    height: 'float s = show(40.); return (s > .01 ? mix(.5, strokes(q), s) : .5) * .0085 + (fine(q * 130., 2, 260.) - .5) * .00045;',
    paint: 'float big = fbm(q * 1.3, 4), t = h / .0085; col = cA * (.88 + .16 * big) * (.92 + .16 * t); rgh = 1.05 - .3 * smoothstep(.5, .72, t);' }),
  // chips: 0 - fresh paint, 1 - badly worn; the second colour shows through
  enamel: ([a = '#3F6B5C', b = '#6C6761'] = [], { roughness = 0.35, chips = 0 } = {}) => ({ space: 'object', colors: [a, b], base: std(roughness),
    extra: `float chip(vec3 q){ return smoothstep(${(0.86 - chips * 0.24).toFixed(3)}, ${(0.88 - chips * 0.24).toFixed(3)}, fbm(q * 9. + 4., 4)) * ${chips > 0 ? '1.' : '0.'}; }
      float brush(vec3 q){ return mix(.5, vn(q * vec3(190., 5., 190.) + vn(q * 6.) * 3.), show(190.)); }`,
    height: 'return (brush(q) * .00016 + fine(q * 60., 2, 120.) * .00022) - chip(q) * .0005;',
    paint: 'float big = fbr(q * 4., 3), b = brush(q), c = chip(q); col = mix(cA * (.88 + .22 * big) * (.96 + .08 * b), cB * (.8 + .4 * fbr(q * 40., 2)), c); rgh = .7 + .6 * big + .2 * b + c * .9;' }),
  // Brushed along the long side of each part
  brushed: ([a = '#D6D8DA'] = [], { roughness = 0.36 } = {}) => ({ space: 'grain', colors: [a], base: std(roughness, { metalness: 1 }),
    paint: 'float s = mix(.5, vn(vec3(q.x * 2., q.yz * 420.)), show(250.)), big = fbm(q * 3.1 + tone * 9., 3); col = cA * (.9 + .14 * s) * (.88 + .22 * big); rgh = .8 + .36 * s + .35 * big; met = 1.;' }),
  // Turned on a lathe: the scratches run around the object's y axis
  brass: ([a = '#E4C98F', b = '#A98C55'] = [], { roughness = 0.34 } = {}) => ({ space: 'object', colors: [a, b], base: std(roughness, { metalness: 1 }),
    paint: 'float p = fbr(q * 9., 5), s = mix(.5, vn(vec3(q.x * 9., q.y * 380., q.z * 9.)), show(380.)); col = mix(cA, cB, smoothstep(.35, .75, p) * .4) * (.94 + .12 * s); rgh = .74 + .42 * p + .2 * s; met = 1.;' }),
  castIron: ([a = '#5F6264'] = [], { roughness = 0.5 } = {}) => ({ space: 'object', colors: [a], base: std(roughness, { metalness: 0.35 }),
    height: 'return fine(q * 75., 3, 200.) * .0011;', paint: 'float big = fbr(q * 5., 3), s = mix(.5, h / .0011, .9); col = cA * (.8 + .35 * big) * (.85 + .3 * s); rgh = .75 + .45 * big + .3 * s;' }),
  // Irregular grains 3 mm across with creases between them, worn smooth on the high places
  leather: ([a = '#8E6B4C'] = [], { roughness = 0.62 } = {}) => ({ space: 'object', colors: [a], base: std(roughness),
    extra: 'float grains(vec3 q){ float s = show(330.); return s > .01 ? mix(.8, smoothstep(0., .34, cells(q * 330. + (fbr(q * 90., 2) - .5) * 1.6)), s) : .8; }',
    height: 'return grains(q) * .00032 + fbr(q * 26., 2) * .0010;',
    paint: 'float b = fbr(q * 6., 4), g = grains(q); col = cA * (.72 + .5 * b) * (.68 + .4 * g); rgh = 1.25 - .35 * g - .25 * b;' }),
  // Plain weave, threads 1.6 mm: every thread has its own thickness and tone, which is what the eye still sees from afar
  cloth: ([a = '#66708A', b = '#3E465A'] = [], { roughness = 1 } = {}) => ({ space: 'object', colors: [a, b], base: std(roughness, { sheen: 0.5, sheenRoughness: 0.6, sheenColor: new THREE.Color(a) }), physical: true,
    extra: `vec2 weave(vec2 p){ p *= 620.; vec2 i = floor(p), f = fract(p) - .5; bool up = mod(i.x + i.y, 2.) < .5; vec2 k = up ? f : f.yx; float id = up ? i.x : i.y + 37.5, al = up ? p.y : p.x;
        float slub = vn(vec3(id * 3.7, al * .05, id * 1.9)); return vec2((1. - 4. * k.x * k.x * (1.25 - .5 * slub)) * (.55 + .45 * cos(k.y * 3.1416)), slub); }
      float yarn(vec2 p){ return (vn(vec3(p.x * 150., p.y * 5., 2.)) + vn(vec3(p.x * 5., p.y * 150., 8.))) * .5; }`,
    height: 'return weave(wall(q, n)).x * .0005 * show(620.) + yarn(wall(q, n)) * .0004 * show(150.);',
    paint: 'vec2 w = mix(vec2(.55, .5), weave(wall(q, n)), show(620.)); float b = fbr(q * 5., 3), y = mix(.5, yarn(wall(q, n)), show(150.)); col = mix(cB, cA, clamp(w.x * .75 + (w.y - .5) * .7 + (y - .5) * .62 + .15, 0., 1.)) * (.86 + .28 * b);' }),
  paper: ([a = '#FBF9F4'] = [], { roughness = 0.92 } = {}) => ({ space: 'object', colors: [a], base: std(roughness),
    height: 'return fine(q * 330., 2, 660.) * .00007 + fbr(q * 11., 2) * .00035;',
    paint: 'float s = show(700.), t = mix(.5, fbr(q * 14., 4), .7), f = s > .01 ? smoothstep(.72, .9, vr(q * vec3(700., 90., 240.))) * s : 0.; col = cA * (.955 + .07 * t) * (1. - .07 * f);' }),
  // Veins are bent planes that run right through the slab, swell and die out; thin ones cross them. A level line of noise
  // (abs(noise - .5)) will not do: it always closes into loops, like a coast on a map.
  marble: ([a = '#F3F2EF', b = '#8F979B'] = [], { roughness = 0.24 } = {}) => ({ colors: [a, b], base: std(roughness),
    extra: 'float sheet(vec3 q, vec3 dir, float freq, float bend, out float id){ float p = dot(q, dir) * freq + bend; id = floor(p); return abs(p - id - .5) / freq; }', // metres to the vein
    paint: /* glsl */`float i1, i2, w = fbr(q * 1.8, 5), w2 = fbr(q * 3.4 + 5., 5), m = smoothstep(.36, .66, fbr(q * 2.3 + 7., 2));
      float v1 = sheet(q, vec3(.83, .52, .2), 4.4, (w - .5) * 2.5, i1), v2 = sheet(q, vec3(-.38, .9, .22), 5.6, (w2 - .5) * 1.7, i2), k1 = .35 + .65 * rnd(vec3(i1, 3., 1.)).x, k2 = rnd(vec3(i2, 9., 4.)).y;
      float vein = (1. - smoothstep(0., mix(.0018, .017, m * w2 * 1.6) + gPx, v1)) * k1, halo = (1. - smoothstep(0., .085, v1)) * k1 * m, thin = (1. - smoothstep(0., .0016 + gPx, v2)) * k2 * smoothstep(.42, .62, w);
      col = mix(cA, cB, clamp(vein * (.6 + .4 * m) + halo * (.2 + .6 * w2) + thin * .7, 0., 1.)) * (.93 + .12 * w); rgh = 1. + vein * .5;` }),
  slate: ([a = '#5E686E'] = [], { roughness = 0.55 } = {}) => ({ colors: [a], base: std(roughness),
    height: 'return fbm(q * vec3(6., 24., 6.), 3) * .003 * show(40.);', paint: 'float f = fbm(q * vec3(2., 7., 2.), 5); col = cA * (.72 + .55 * f); rgh = .8 + .4 * f;' }),
  stone: ([a = '#C9BDB4', b = '#9A8B86', c = '#6F6660'] = [], { roughness = 0.82 } = {}) => ({ colors: [a, b, c], base: std(roughness), extra: COURSES(0.72, 0.36, 0.008) + 'float pit(vec3 q){ return smoothstep(.71, .82, fine(q * vec3(34., 80., 34.), 2, 110.)); }\n float seam(vec3 q, vec2 f, float w){ return edge(f) < .014 + gPx ? worn(f, (fine(q * 28., 2, 60.) - .5) * .0035, w + gPx) : 0.; }',
    height: 'vec2 f; cell(wall(q, n), f); return -seam(q, f, .0095) * .0042 - pit(q) * .0009 + fine(q * 60., 2, 130.) * .0011 + fine(q * 9., 2, 30.) * .004;',
    paint: 'vec2 f, id = cell(wall(q, n), f); vec4 r = rnd(vec3(id, 2.)); float s = fine(q * 60., 2, 130.), b = fbr(q * vec3(1.4, 4., 1.4) + r.xyz * 5., 4); col = mix(cB, cA, clamp(s * .5 + b * .8 - .1 + (r.x - .5) * .8, 0., 1.)) * (.92 + .16 * r.y); col = mix(col, cC, clamp(seam(q, f, .0075) * .75 + pit(q) * .35, 0., 1.)); rgh = .9 + .25 * s;' }),
  snow: ([a = '#F9FBFF'] = [], { roughness = 0.92 } = {}) => ({ colors: [a], base: std(roughness),
    height: 'return vp(q * 1.7) * .03 + fine(q * 9., 2, 30.) * .008 + fine(q * 95., 2, 200.) * .0011;',
    paint: 'float s = show(420.), g = s > .01 ? step(.965, rnd(floor(TURN * q * 420.)).x) * s : 0.; col = cA * (.93 + .08 * fbm(q * .6, 4)) * (1. + .12 * g); rgh = 1. - .75 * g;' }),
};
// make('wood', ['#5b3a22', '#8a6038'], { roughness: .4 }) - the same call returns the same material
const cache = new Map();
export function make(name, colors, o) {
  const k = JSON.stringify([name, colors, o]);
  if (!cache.has(k)) { const m = surface(RECIPES[name](colors, o)); m.name = name; cache.set(k, m); }
  return cache.get(k);
}
export const materials = () => Object.fromEntries(Object.keys(RECIPES).map(n => [n, make(n)]));
