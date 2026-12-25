/** Material close-ups: relief-marched ground plane plus a ball of the same material, ambient from an EnvMap and one soft key light. */
import '../index.js';
export const FIELDS = { tile: 'vec4f', eye: 'vec3f', knob: 'f32', target_: 'vec3f', aspect: 'f32', key: 'vec3f', keyAngle: 'f32', keyE: 'vec3f', tanH: 'f32', offset: 'vec3f', hmax: 'f32', ball: 'vec4f', focus: 'f32', aperture: 'f32', scale: 'f32', bg: 'f32' };
const CALL = ['matAsphalt(p, n, fp, g.knob)', 'matConcrete(p, n, fp, g.knob)', 'matDarkStone(p, n, fp, g.knob)', 'matSand(p, n, fp, g.knob)', 'matBrushedMetal(p, n, fp, vec3f(1.0, 0.0, 0.02), mix(vec3f(0.56, 0.57, 0.58), vec3f(0.91, 0.92, 0.92), g.knob))', 'matRustedSteel(p, n, fp, g.knob)', 'matWood(p, n, fp, g.knob)', 'matMarble(p, n, fp, g.knob)', 'matPlaster(p, n, fp, g.knob)', 'matSoilMoss(p, n, fp, g.knob)'];
export const macroShader = (U, id) => /* wgsl */`
#include <view>
#include <surface>
#include <intersect>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> g: MacU;
fn mat(p: vec3f, n: vec3f, fp: f32) -> Surface { return ${CALL[id]}; }
fn hgt(p: vec3f, fp: f32) -> f32 { return mat(vec3f(p.x, 0.0, p.z) + g.offset, vec3f(0.0, 1.0, 0.0), fp).height; }
fn shadow(p: vec3f, l: vec3f, fp: f32, j: f32) -> f32 { let tm = (g.hmax - p.y) / max(l.y, 0.02); if (tm <= 0.0 || g.hmax < 0.002) { return 1.0; } for (var i = 0; i < 14; i++) { let f = (f32(i) + j) / 14.0; let q = p + l * (tm * f * f + 0.0002); if (hgt(q, max(fp, 0.0012)) > q.y + 0.00015) { return 0.0; } } return 1.0; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let px = g.tile.zw * view.resolution; let uv = (in.uv - g.tile.xy) / g.tile.zw; if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { discard; }
  let f = normalize(g.target_ - g.eye); let r = normalize(cross(f, vec3f(0.0, 1.0, 0.0))); let u = cross(r, f); let jt = (rand2(&s) + rand2(&s) - 1.0) / px * 2.0; let q = (uv * 2.0 - 1.0) * vec2f(1.0, -1.0) + jt; var d = f + (r * q.x * g.aspect + u * q.y) * g.tanH; let foc = g.eye + d * g.focus; let le = diskSample(rand2(&s)) * g.aperture; let o = g.eye + r * le.x + u * le.y; d = normalize(foc - o);
  let pa = 2.0 * g.tanH / px.y; let key = coneDir(g.key, cos(g.keyAngle), rand2(&s)); var c = envSample(d, g.bg);
  var t = 1e9; let sp = hitSphere(o, d, g.ball.xyz, g.ball.w); if (g.ball.w > 0.0 && sp.x < sp.y && sp.x > 0.0) { t = sp.x; } var ground = false;
  if (d.y < -0.001) { let ta = max((g.hmax - o.y) / d.y, 0.0); let tb = (-g.hmax - o.y) / d.y; if (ta < t && ta < 9.0) {
    let mf = max(matFootprint(ta, pa, -d.y), 0.0006); let dt = (tb - ta) / 40.0; var a = ta; var st = dt; var x = tb; for (var i = 0; i < 48; i++) { let m = a + st; let w = o + d * m; if (w.y < hgt(w, mf)) { x = m; if (st < dt * 0.03) { break; } st *= 0.5; } else { a = m; if (a >= tb) { break; } if (st < dt) { st = max(st * 0.5, dt * 0.02); if (x - a < dt * 0.03) { break; } } } } if (x < t) { t = x; ground = true; } } }
  if (t < 1e8) {
    let p = o + d * t; var n = vec3f(0.0, 1.0, 0.0); var mp = vec3f(p.x, 0.0, p.z) + g.offset; if (!ground) { n = (p - g.ball.xyz) / g.ball.w; mp = p + g.offset + 3.0; } let fp = matFootprint(t, pa, max(dot(n, -d), 0.0)); let S = mat(mp, n, fp); var A = S; var sh = 1.0;
    if (ground) { let sb = hitSphere(p, key, g.ball.xyz, g.ball.w); if (g.ball.w > 0.0 && sb.x < sb.y && sb.y > 0.0) { sh = 0.0; } else { sh = shadow(p + S.normal * 0.0002, key, fp, rand(&s)); } if (g.ball.w > 0.0) { let w = g.ball.xyz - p; let l2 = dot(w, w); A.ao *= 1.0 - 0.92 * mtSat(g.ball.w * g.ball.w / l2 * max(w.y / sqrt(l2), 0.0)); } }
    else { sh = smoothstep(-0.02, 0.1, dot(n, key)); A.ao *= 0.6 + 0.4 * smoothstep(-1.0, 0.3, n.y); }
    c = surfaceEnv(A, -d) + surfaceDirect(S, -d, key) * g.keyE * sh; }
  let e = abs(uv - 0.5) * px; let gap = select(1.0, 0.0, g.tile.z < 0.99 && (e.x > px.x * 0.5 - 1.5 || e.y > px.y * 0.5 - 1.5)); return vec4f(min(c, vec3f(100.0)) * gap, 1.0);
}`;
