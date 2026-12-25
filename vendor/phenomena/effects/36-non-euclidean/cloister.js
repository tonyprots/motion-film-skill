/**
 * cloister.js: the building. One Romanesque travertine bay with bronze fittings, as a distance field in the cube [-1,1]^3 that joins
 * itself through all six faces (arches on four sides, an oculus above and a stepped well below). Works in any curvature.
 * An arch can be swapped for a round moon gate, which fits onto itself after a quarter turn. Visitors walk with a procedural gait.
 * Map result: x = distance, y = material (0 travertine, 1 pavement, 2 bronze, 3 lamp glass, 4 coat, 5 skin, 6 felt and trousers, 7 moon gate).
 */
export const cloister = /* wgsl */`
#include <noise>
#include <sdf>
const DOOR = 0.76; const ORDER = 0.825; const ROOM = 0.905; const CROWN = 0.905; const WELL = 0.40; const FLOOR = -0.9; const RISER = 0.029;
const LAMP_Y = -0.02;
var<private> gFigure: bool; var<private> gFigureAt: vec4f; var<private> gStride: f32; // is a visitor in this room; x, z, heading, stride; phase of the walk
var<private> gGates: u32; // bit per side (+x, -x, +z, -z): this opening is a moon gate
fn sideBit(axis: i32, s: f32) -> u32 { return 1u << (u32(axis) + select(0u, 1u, s < 0.0)); }
fn archD(w: f32, y: f32, r: f32) -> f32 { return select(abs(w), length(vec2f(w, y)), y > 0.0) - r; }
// Pavement with three round steps down to the well: exact unions of rings, so the risers stay crisp.
fn pavingD(r: f32, y: f32) -> f32 {
  let a = max(y - FLOOR, 0.72 - r); let b = max(y - FLOOR + RISER, 0.65 - r); let c = max(y - FLOOR + 2.0 * RISER, 0.58 - r);
  return min(min(a, b), min(c, max(y - FLOOR + 3.0 * RISER, WELL - r)));
}
fn figureD(u: vec3f) -> vec2f {
  // metres, feet on the paving, +z is where the visitor is going; gFigureAt.w = size of the stride (0 stands still)
  let c = cos(gFigureAt.z); let s = sin(gFigureAt.z); let q0 = (u - vec3f(gFigureAt.x, FLOOR - 0.001, gFigureAt.y)) * 4.5; var p = vec3f(c * q0.x - s * q0.z, q0.y, s * q0.x + c * q0.z);
  let lo = length(p - vec3f(0.0, 0.92, 0.0)); if (lo > 1.5) { return vec2f((lo - 1.15) / 4.5, 4.0); }
  let amp = gFigureAt.w; let ph = gStride; var legs = 1e3; var thighs = 1e3; var arms = 1e3; var hands = 1e3;
  p.y += 0.022 * amp * (0.5 - 0.5 * cos(2.0 * ph)); // the hips drop when the legs are apart
  for (var i = 0; i < 2; i++) {
    let sd = f32(i) * 2.0 - 1.0; let a = ph + f32(i) * PI; let th = amp * 0.42 * sin(a); let kn = th - amp * (0.10 + 0.85 * pow(max(cos(a), 0.0), 1.5));
    let hip = vec3f(0.085 * sd, 0.93, 0.0); let knee = hip + 0.45 * vec3f(0.0, -cos(th), sin(th)); let ank = knee + 0.41 * vec3f(0.0, -cos(kn), sin(kn));
    let ft = clamp(kn * 0.8, -0.9, 0.35); let toe = vec3f(0.0, sin(ft), cos(ft));
    let thigh = sdCapsule(p, hip, knee, 0.066); thighs = min(thighs, thigh); legs = min(legs, min(max(thigh, p.y - 0.6), sdCapsule(p, knee, ank, 0.052)));
    legs = min(legs, max(sdCapsule(p, ank + vec3f(0.012 * sd, -0.018, 0.0) - toe * 0.045, ank + vec3f(0.025 * sd, -0.022, 0.0) + toe * 0.15, 0.042), -(p.y - 0.003)));
    let sw = -amp * 0.38 * sin(a) + 0.04; let el = sw + 0.18 + amp * 0.22; let sh = vec3f(0.172 * sd, 1.375, -0.005); let elb = sh + vec3f(0.045 * sd, -0.27 * cos(sw), 0.27 * sin(sw)); let wr = elb + vec3f(-0.008 * sd, -0.24 * cos(el), 0.24 * sin(el));
    arms = min(arms, smin(sdCapsule(p, sh, elb, 0.054), sdCapsule(p, elb, wr, 0.044), 0.03));
    hands = min(hands, length((p - wr - vec3f(0.0, -0.065 * cos(el), 0.065 * sin(el))) * vec3f(1.6, 0.8, 1.0)) - 0.043);
  }
  // overcoat: elliptical in section, waisted, flared at the hem, which trails behind the stride
  let hem = clamp((p.y - 0.50) / 0.90, 0.0, 1.0); let fl = (1.0 - hem) * (1.0 - hem); let cz = p.z + 0.015 + amp * fl * (0.05 + 0.035 * sin(2.0 * ph)); let ang = atan2(p.x, cz);
  let rad = mix(0.262, 0.168, smoothstep(0.0, 0.58, hem)) + 0.040 * smoothstep(0.62, 0.95, hem) + 0.013 * sin(ang * 6.0 + p.y * 2.5) * fl; let e = vec2f(p.x, cz * mix(1.02, 1.42, smoothstep(0.0, 0.6, hem)));
  var coat = smax((length(e) - rad) * 0.7, max(0.50 - p.y, p.y - 1.40), 0.012); coat = smin(coat, max(thighs - 0.016, 0.505 - p.y), 0.07); coat = max(coat, -max(p.y - 0.62, length(e) - rad + 0.022)); // open below, so the legs come out of cloth
  coat = max(coat, -max(abs(p.x) - 0.007, max(p.y - 0.82, cz)));
  let ax = vec3f(abs(p.x), p.yz); coat = smin(coat, sdCapsule(ax, vec3f(0.0, 1.432, -0.012), vec3f(0.155, 1.378, -0.005), 0.058), 0.10); coat = smin(coat, arms, 0.028);
  coat = min(coat, max(abs(length(e) - rad - 0.004) - 0.006, abs(p.y - 1.03) - 0.022));
  coat = smin(coat, max(abs(length(vec2f(p.x, p.z * 1.05 + 0.012)) - 0.078 - 0.10 * (p.y - 1.45)) - 0.011, abs(p.y - 1.475) - 0.042 + 0.2 * max(p.z, 0.0)), 0.014); // turned-up collar
  // head: cranium, jaw, nose, neck
  let h = p - vec3f(0.0, 1.655, 0.012); var skin = (length(h * vec3f(1.18, 0.98, 0.95)) - 0.094) * 0.85; skin = smin(skin, (length((h - vec3f(0.0, -0.062, 0.026)) * vec3f(1.12, 1.0, 1.0)) - 0.058) * 0.9, 0.045);
  skin = smin(skin, sdCapsule(h, vec3f(0.0, -0.012, 0.094), vec3f(0.0, -0.036, 0.108), 0.009), 0.018); skin = smin(skin, sdCapsule(p, vec3f(0.0, 1.42, -0.015), vec3f(0.0, 1.58, 0.0), 0.052), 0.02); skin = min(skin, hands);
  // felt hat: oval brim dipped at the front, tapered crown with a crease
  let hp = vec3f(p.x, p.y - 1.708 + 0.07 * (p.z - 0.01), p.z - 0.008); let hr = length(hp.xz * vec2f(1.13, 0.96)); let brim = smax(hr - 0.158, abs(hp.y - 1.1 * max(hr - 0.10, 0.0) * abs(hp.x) + 0.6 * max(hr - 0.10, 0.0) * max(hp.z, 0.0)) - 0.004, 0.005);
  let crown = smax(hr - 0.106 + 0.20 * max(hp.y, 0.0), abs(hp.y - 0.052) - 0.056 + 0.022 * smoothstep(0.045, 0.0, abs(hp.x)) + 0.10 * max(-hp.z, 0.0), 0.02); let hat = smin(brim, crown, 0.012) * 0.75;
  if (skin < min(coat, min(hat, legs))) { return vec2f(skin * 0.21, 5.0); }
  if (hat < min(coat, legs)) { return vec2f(hat * 0.21, 6.0); }
  return select(vec2f(coat * 0.20, 4.0), vec2f(legs * 0.21, 6.0), legs < coat);
}
// Moon gate: a round opening that fits onto itself after any quarter turn, so the hall behind it may stand on its side. a = across, y = up, x = towards the wall.
const GATE = 0.70;
fn gateD(a: f32, y: f32, x: f32) -> f32 {
  let r = length(vec2f(a, y)); var d = max(GATE - r, 0.958 - x);
  d = min(d, length(vec2f(r - GATE - 0.026, x - 0.956)) - 0.026); d = min(d, length(vec2f(r - GATE - 0.072, x - 0.957)) - 0.011);
  // four small steps climb to the opening
  for (var i = 0; i < 4; i++) { let k = f32(i); d = min(d, max(y - (FLOOR + 0.044 * (k + 1.0)), max(0.80 + 0.042 * k - x, abs(a) - 0.40 + 0.035 * k))); }
  return max(d, r * -1.0 + GATE);
}
fn map(u: vec3f) -> vec2f {
  var x = abs(u.x); var z = abs(u.z); if (z > x) { let t = x; x = z; z = t; } // nearest wall is x = 1, arch centred on z = 0
  let y = u.y; let r = length(u.xz);
  // masonry is the complement of the voids: groin-vaulted room, two receding arch orders, oculus
  let groin = min(max(archD(z, y, ROOM), x - ROOM), max(archD(x, y, ROOM), z - ROOM));
  let door = archD(z, y, DOOR); let order = max(archD(z, y, ORDER), x - 0.945);
  let void0 = min(groin, min(door, order)); let ocu = max(r - WELL, abs(y) * -1.0 + 0.2);
  var stone = -min(void0, ocu);
  let shell = -void0;
  // impost band and plinth: the same wall, swollen
  if (y < 0.1) {
    stone = min(stone, max(shell - 0.022, abs(y + 0.028) - 0.013)); stone = min(stone, max(shell - 0.012, abs(y + 0.055) - 0.02));
    stone = min(stone, max(shell - 0.020, y - (FLOOR + 0.085))); stone = min(stone, max(shell - 0.011, y - (FLOOR + 0.115)));
  }
  // continuous roll: colonnette below the springing, moulding above it
  stone = min(stone, length(vec2f(archD(z, y, ORDER - 0.036), x - 0.970)) - 0.021);
  stone = min(stone, length(vec2f(archD(z, y, ORDER), x - ROOM + 0.004)) - 0.011);
  // groin ribs, falling into corner shafts
  stone = min(stone, max(max(shell - 0.030, (x - z) * 0.7071 - 0.034), WELL + 0.03 - r));
  let rimr = r - WELL; stone = min(stone, length(vec2f(rimr - 0.03, y - CROWN + 0.012)) - 0.03);
  var res = vec2f(stone, 0.0);
  let gate = gGates != 0u && (gGates & select(sideBit(2, u.z), sideBit(0, u.x), abs(u.x) >= abs(u.z))) != 0u;
  if (gate) { let g = gateD(z, y, x); if (g < res.x) { res = vec2f(g, 7.0); } }
  let fl = pavingD(r, y); if (fl < res.x) { res = vec2f(fl, 1.0); }
  // bronze: tie rods across the arches, lanterns, oculus grille, balustrade
  var br = select(length(vec2f(x - 1.0, y)) - 0.0055, 1.0, gate);
  let lp = vec3f(x - 1.0, y - LAMP_Y + 0.12, z); let lr = length(lp.xz);
  if (gate) {} else if (length(lp) < 0.2) {
    br = min(br, max(lr - 0.0022, abs(lp.y - 0.08) - 0.045));
    br = min(br, max(lr - 0.030 + max(lp.y - 0.038, 0.0) * 1.3, abs(lp.y - 0.045) - 0.010)); br = min(br, max(lr - 0.028, abs(lp.y + 0.040) - 0.005));
    let cage = vec2f(abs(lp.x), abs(lp.z)); br = min(br, max(length(cage - vec2f(0.0185)) - 0.0022, abs(lp.y) - 0.04));
    let gl = max(lr - 0.017, abs(lp.y) - 0.034); if (gl < res.x) { res = vec2f(gl, 3.0); }
  } else { br = min(br, length(lp) - 0.1); }
  if (y > 0.6) {
    let an = atan2(u.z, u.x); let k = 0.7853982; let am = (an - k * round(an / k)); let sp = abs(r * sin(am));
    var g = max(max(sp - 0.0065, abs(y - 0.93) - 0.014), r - WELL); g = min(g, max(abs(r - 0.20) - 0.0065, abs(y - 0.93) - 0.014));
    g = min(g, max(abs(r - WELL) - 0.008, abs(y - 0.93) - 0.02)); br = min(br, g);
  }
  else { br = min(br, 0.905 - y); }
  let by = FLOOR - 3.0 * RISER;
  if (y < -0.6) {
    let rr = r - 0.475; let hr = 0.225; var b = length(vec2f(rr, y - by - hr)) - 0.0095; b = min(b, length(vec2f(rr, y - by - hr + 0.04)) - 0.004); b = min(b, length(vec2f(rr, y - by - 0.03)) - 0.005);
    if (abs(rr) < 0.05) {
      let k = 0.1047198; let an = atan2(u.z, u.x); let am = an - k * round(an / k); let bp = vec2f(r * cos(am) - 0.475, r * sin(am));
      b = min(b, max(length(bp) - 0.0032 - 0.003 * smoothstep(0.02, 0.0, abs(y - by - 0.11)), y - by - hr));
      let k2 = 0.7853982; let a2 = an - k2 * round(an / k2); let bq = vec2f(r * cos(a2) - 0.475, r * sin(a2)); b = min(b, max(length(bq) - 0.0085, y - by - hr - 0.012));
      b = min(b, length(vec3f(bq, y - by - hr - 0.022)) - 0.016);
    } else { b = min(b, abs(rr) - 0.03); }
    br = min(br, b);
  } else { br = min(br, y + 0.735); }
  if (br < res.x) { res = vec2f(br, 2.0); }
  if (gFigure) { let f = figureD(u); if (f.x < res.x) { res = f; } }
  return res;
}
fn mapNormal(p: vec3f, e: f32) -> vec3f { let k = vec2f(1.0, -1.0); return normalize(k.xyy * map(p + k.xyy * e).x + k.yyx * map(p + k.yyx * e).x + k.yxy * map(p + k.yxy * e).x + k.xxx * map(p + k.xxx * e).x); }

struct Surface { albedo: vec3f, rough: f32, metal: f32, bump: vec3f, emit: vec3f, spec: f32 }
const COAT = vec3f(0.155, 0.013, 0.011);
const TRAVERTINE = vec3f(0.60, 0.55, 0.475);
fn band(x: f32, w: f32, fw: f32) -> f32 { return smoothstep(w + fw, w - fw * 0.5, abs(x)) * min(1.0, 2.0 * w / (fw + 1e-5)); }
fn meanAlbedo(m: f32) -> vec3f { if (m < 0.5) { return TRAVERTINE; } if (m < 1.5) { return vec3f(0.42, 0.36, 0.29); } return vec3f(0.12, 0.08, 0.05); }
// fw = pixel footprint in chart units: detail fades out before it can alias.
fn surface(u: vec3f, n: vec3f, m: f32, fw: f32, room: f32) -> Surface {
  var s = Surface(TRAVERTINE, 0.62, 0.0, vec3f(0.0), vec3f(0.0), 1.0);
  if (m < 0.5 || m > 6.5) {
    var x = abs(u.x); var z = abs(u.z); if (z > x) { let t = x; x = z; z = t; }
    let off = vec3f(room * 17.0, room * 5.0, 3.0);
    // ashlar: courses on the piers, voussoirs around the arches
    let onArch = u.y > 0.0; let ad = archD(z, u.y, DOOR);
    var c = vec2f(0.0); var cell = vec2f(0.13, 0.30); var ring = onArch && x > ROOM - 0.02 && ad < 0.115;
    if (ring) { c = vec2f(atan2(z * sign(u.x * u.z + 1e-9), u.y) * 0.75, 0.0); cell = vec2f(0.112, 10.0); }
    else if (onArch && x < ROOM - 0.02) { let tun = archD(z, u.y, ROOM); let along = select(u.x, u.z, abs(u.z) > abs(u.x)); let w = select(u.z, u.x, abs(u.z) > abs(u.x)); c = vec2f(atan2(u.y, w) * ROOM, along); cell = vec2f(0.1145, 0.27); }
    else { let along = select(u.x, u.z, abs(n.x) > abs(n.z)); c = vec2f(u.y + 0.9, along); }
    if (m > 6.5 && x > 0.928 && length(vec2f(z, u.y)) < GATE + 0.082) { c = vec2f(atan2(select(u.x, u.z, abs(u.x) > abs(u.z)), u.y) * GATE, 0.0); cell = vec2f(0.1374447, 10.0); ring = true; }
    let row = floor(c.x / cell.x); let cc = vec2f(c.x / cell.x, c.y / cell.y + 0.5 * fract(row * 0.5) * 2.0); let f = (fract(cc) - 0.5) * cell; let ed = cell * 0.5 - abs(f);
    let joint = max(band(ed.x, 0.0016, fw), select(band(ed.y, 0.0013, fw), 0.0, ring));
    let id = hash33(vec3i(vec2i(floor(cc)), i32(room * 97.0) + i32(ring) * 5 + i32(sign(n.x) * 2.0 + sign(n.z))));
    let q = u + off + (id - 0.5) * 2.0;
    // sedimentary bedding: thin, wavy, nearly horizontal layers plus elongated pits
    let warp = gnoise(q * 3.1) * 0.05; let ly = (q.y + warp) * 38.0;
    let bed = gnoise(vec3f(q.x * 2.3, ly, q.z * 2.3)) * smoothstep(0.02, 0.004, fw) + 0.7 * gnoise(vec3f(q.x * 1.1, ly * 0.31, q.z * 1.1 + 7.0));
    let cloud = fbm(q * 2.2 + 31.0, 3);
    let pw = q + 0.02 * vec3f(0.0, gnoise(q * 17.0), 0.0); let pn = 0.75 * gnoise(vec3f(pw.x * 31.0, pw.y * 95.0, pw.z * 31.0)) + 0.6 * gnoise(vec3f(pw.x * 83.0, pw.y * 230.0, pw.z * 83.0)) + 0.35 * gnoise(pw * vec3f(210.0, 420.0, 210.0));
    let pit = smoothstep(0.50, 0.74, pn + bed * 0.22 + cloud * 0.45) * smoothstep(0.0055, 0.0015, fw);
    var a = TRAVERTINE * (0.90 + 0.26 * (id.x - 0.5)) * mix(vec3f(1.0), vec3f(1.06, 0.97, 0.86), id.y);
    a *= 1.0 + 0.17 * bed; a = mix(a, a * vec3f(0.90, 0.76, 0.60), smoothstep(-0.1, 0.55, cloud) * 0.55);
    // age: grime under the impost, rising damp, soot on the crown
    let damp = smoothstep(0.35, 0.0, u.y - FLOOR + 0.12 * cloud) * 0.28; a *= 1.0 - damp;
    a *= mix(1.0, 0.58, pit); a *= mix(1.0, 0.36, joint);
    s.albedo = a; s.rough = clamp(0.56 + 0.15 * cloud + 0.25 * pit - 0.1 * id.z, 0.3, 0.95);
    let g = gnoised(vec3f(q.x * 9.0, q.y * 44.0, q.z * 9.0)); s.bump = g.xyz * vec3f(1.0, 2.4, 1.0) * 0.035 * smoothstep(0.012, 0.002, fw) + (id - 0.5) * 0.022;
    s.spec = 1.0 - 0.9 * max(pit, joint);
  } else if (m < 1.5) {
    // polished paving: cream marble slabs, serpentine and porphyry inlay, stone steps
    let r = length(u.xz); let q = u + room * 13.0; let v = fbm(q * 6.0 + 1.7 * fbm(q * 3.0, 2), 4); let vein = pow(1.0 - abs(v) * 1.6, 7.0);
    let cream = vec3f(0.63, 0.56, 0.46) * (0.94 + 0.3 * v); let green = vec3f(0.050, 0.085, 0.066) * (1.0 + 1.3 * v) + 0.10 * vein * vec3f(0.7, 1.0, 0.8); let porph = vec3f(0.115, 0.042, 0.038) * (1.0 + 1.1 * v);
    s.rough = 0.17 + 0.10 * abs(fbm(q * 4.0, 3)); var a = cream; let g = 2.0 / 7.0; let c = (fract((u.xz + 1.0) / g) - 0.5) * g; let id = hash33(vec3i(vec2i(floor((u.xz + 1.0) / g)), 5));
    if (r > 0.815) { a *= 0.88 + 0.24 * id.x; let dia = abs(c.x) + abs(c.y); a = mix(a, porph, smoothstep(0.052 + fw, 0.052 - fw, dia)); a = mix(a, green, band(dia - 0.076, 0.008, fw)); let e = g * 0.5 - max(abs(c.x), abs(c.y)); a = mix(a, green, smoothstep(0.013 + fw, 0.013 - fw, e)); }
    else if (r > 0.735) { let k = 0.1308997; let an = atan2(u.z, u.x); let t = (an / k); let tri = abs(fract(t) - 0.5) * 2.0; let h = (r - 0.745) / 0.06; a = mix(cream, green, smoothstep(-0.03, 0.03, h - tri)); a = mix(a, porph, step(0.808, r) + step(r, 0.742)); }
    else { a = TRAVERTINE * (0.95 + 0.3 * v); s.rough = 0.56; let k = 0.3926991; let an = atan2(u.z, u.x); let am = (an - k * round(an / k)) * r; a *= 1.0 - 0.6 * band(am, 0.0015, fw); }
    let wear = fbm(vec3f(u.xz * 1.6, room), 3); s.rough += 0.10 * smoothstep(0.0, 0.5, wear); a *= 1.0 - 0.13 * smoothstep(-0.1, 0.5, wear);
    s.albedo = a; s.bump = gnoised(q * 11.0).xyz * 0.0025;
  } else if (m < 2.5) {
    let v = fbm(u * 31.0, 3); let pat = smoothstep(-0.05, 0.55, v); s.metal = 1.0 - 0.6 * pat; s.albedo = mix(vec3f(0.50, 0.345, 0.19), vec3f(0.10, 0.078, 0.048), pat); s.rough = 0.23 + 0.22 * pat;
  } else if (m < 3.5) { s.emit = vec3f(1.0, 0.52, 0.20); s.albedo = vec3f(0.0); }
  else {
    let c = cos(gFigureAt.z); let t = sin(gFigureAt.z); let g0 = (u - vec3f(gFigureAt.x, FLOOR, gFigureAt.y)) * 4.5; let f = vec3f(c * g0.x - t * g0.z, g0.y, t * g0.x + c * g0.z);
    if (m < 4.5) { let g = gnoised(vec3f(f.x * 7.0, f.y * 2.6 + f.x * 2.0, f.z * 7.0)); s.albedo = COAT * (1.0 + 0.35 * gnoise(f * 60.0)); s.rough = 0.85; s.spec = 0.35; s.bump = g.xyz * vec3f(0.16, 0.05, 0.16) + 0.05 * gnoised(f * vec3f(19.0, 6.0, 19.0)).xyz; }
    else if (m < 5.5) { let hair = f.y > 1.56 + 0.02 * gnoise(f * 40.0) && f.z < 0.03; s.albedo = select(vec3f(0.42, 0.25, 0.17), vec3f(0.022, 0.015, 0.011), hair); s.rough = 0.5; }
    else { s.albedo = vec3f(0.016, 0.015, 0.017); s.rough = 0.8; s.spec = 0.4; }
  }
  return s;
}
`;
