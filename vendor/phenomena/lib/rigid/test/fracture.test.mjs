import * as F from '../fracture.js'; import * as C from '../convex.js';
const check = (n, f, V) => { let slab = 0, bad = 0, minr = 1e9, area = 0; for (const p of f.pieces) { const h = p.hull; if (h.nv - (h.ne) + h.nf !== 2) bad++; minr = Math.min(minr, h.inradius); }
  for (const b of f.bonds) area += b.area; let ia = 0; for (const p of f.pieces) for (const q of p.solid.faces) if (q.tag < 0) ia += C.faceArea(q) / 2;
  console.log(n.padEnd(16), 'pieces', f.pieces.length, 'bonds', f.bonds.length, 'vol err', ((f.volume - V) / V).toExponential(2), 'euler bad', bad, 'min inradius', minr.toFixed(5), 'bond/interior area', (area / (ia || 1)).toFixed(4)); };
const t = (l, fn) => { const a = performance.now(), r = fn(); console.log(`  ${l}: ${(performance.now() - a).toFixed(0)} ms`); return r; };
const m = C.massProperties(C.box([1, 2, 3], [5, 6, 7])); console.log('box I', m.inertia.map((x) => x.toFixed(6)).join(' '), 'expect 6.5 5 2.5', m.com);
check('box 1500', t('voronoi 1500', () => F.voronoi(C.box([4, 3, 0.4]), { count: 1500 })), 4.8);
check('clustered', F.voronoi(C.box([2, 2, 2]), { count: 400, clusters: 20 }), 8);
check('planar', F.voronoi(C.box([2, 2, 0.05]), { count: 200, planar: 'z' }), 0.2);
check('splinters', F.voronoi(C.box([0.1, 2, 0.1]), { count: 80, anisotropy: [1, 9, 1] }), 0.02);
check('window', F.voronoi([C.box([1, 3, .3], [-1.5, 0, 0]), C.box([1, 3, .3], [1.5, 0, 0]), C.box([2, 1, .3], [0, 1, 0]), C.box([2, 1, .3], [0, -1, 0])], { count: 300 }), .9 * 2 + .6 * 2);
const cyl = C.cylinder(0.5, 3, 24); check('column', F.voronoi(cyl, { count: 200 }), C.massProperties(cyl).volume);
const pts = []; for (let i = 0; i < 40; i++) { const z = 1 - (2 * i + 1) / 40, r = Math.sqrt(1 - z * z); pts.push([r * Math.cos(i * 2.4), z, r * Math.sin(i * 2.4)]); } const hu = C.hullOf(pts); check('hullOf', F.voronoi(hu, { count: 100 }), C.massProperties(hu).volume);
check('glass', t('glass', () => F.glass(C.box([2, 1.4, 0.008]), { impact: [0.1, 0.1], radials: 22 })), 2 * 1.4 * .008);
const g2 = C.prism(Array.from({ length: 48 }, (_, i) => [Math.cos(i / 48 * 6.2831853), Math.sin(i / 48 * 6.2831853)]), .01); check('glass disc', F.glass(g2, { impact: [.4, 0] }), C.massProperties(g2).volume);
check('bricks', t('bricks', () => F.bricks({ size: [3, 2, .1] })), 0.6);
