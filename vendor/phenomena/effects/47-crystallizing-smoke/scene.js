/** scene.js — the picture: a dark studio with off-camera light panels, wet black stone, smoke (volume march) and crystals (deterministic refraction paths). */
export const SCENE_FIELDS = { panelPos: 'vec4f[4]', panelU: 'vec4f[4]', panelColor: 'vec4f[4]', backdrop: 'vec3f', sigma: 'f32', tint: 'vec3f', milk: 'f32', bands: 'vec3f', spectral: 'f32', paths: 'i32', floorY: 'f32', wallZ: 'f32', frost: 'f32', veil: 'f32' };
export const sceneWgsl = ({ volume, crystals, solid, U }) => /* wgsl */`
#include <view>
#include <pbr>
${volume}
${crystals}
${solid}
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> sc: Scene;

// The studio seen from p along d: a dim cool backdrop and four soft rectangular panels. The lens never sees a panel directly, only in glass.
fn backdrop(p: vec3f, d: vec3f) -> vec3f { var c = sc.backdrop * 0.12 * (0.6 + 0.4 * d.y);
  if (d.z < -1e-3) { let q = p + d * ((sc.wallZ - p.z) / d.z); let e = (q.xy - vec2f(0.1, 0.75)) * vec2f(0.55, 0.75); c += sc.backdrop * exp(-dot(e, e) * 1.1); } return c; }
fn wall(p: vec3f, d: vec3f, blur: f32) -> vec3f { var c = backdrop(p, d);
  for (var i = 0; i < 4; i++) { let o = sc.panelPos[i].xyz; let u = sc.panelU[i].xyz; let n = normalize(vec3f(0.0, 0.6, 0.0) - o); let v = cross(n, u); let k = dot(d, n); if (k >= -1e-4) { continue; }
    let t = dot(o - p, n) / k; if (t <= 0.0) { continue; } let q = p + d * t - o; let e = 0.05 + blur * t; let x = abs(dot(q, u)) - sc.panelPos[i].w; let y = abs(dot(q, v)) - sc.panelU[i].w;
    c += sc.panelColor[i].rgb * (1.0 - smoothstep(-e, e, x)) * (1.0 - smoothstep(-e, e, y)); }
  return c; }
fn floorGloss(p: vec3f) -> f32 { return 0.03 + 0.06 * smoothstep(-0.2, 0.5, fbm(vec3f(p.x * 3.1, 0.0, p.z * 3.1), 3)); }
fn surround(p: vec3f, d: vec3f, blur: f32) -> vec3f { if (d.y < -1e-3) { let t = (sc.floorY - p.y) / d.y; let q = p + d * t; if (q.z > sc.wallZ) { let r = reflect(d, vec3f(0.0, 1.0, 0.0)); let F = fresnelSchlick(-d.y, vec3f(0.045)).x; return sc.backdrop * 0.05 + F * wall(q, r, blur + 0.05); } } return wall(p, d, blur); }
// Direct and multiply scattered light reaching a point inside the sculpture, scattered towards the viewer.
fn glow(p: vec3f, d: vec3f) -> vec3f { let c = clamp(p, vol.boxMin, vol.boxMax); var L = volumeAmbient(p) * 0.6;
  for (var i = 0u; i < 2u; i++) { let l = volLightDir(i, p); let e = vol.lightColor[i].rgb / (l.w * l.w + vol.lightColor[i].w * vol.lightColor[i].w); let od = volShadowOD(c, i); L += e * (exp(-od) * phaseHG(dot(d, l.xyz), 0.55) + 0.045 * exp(-od * 0.3)); } return L; }
// How much of the studio is visible from p through the rest of the cluster.
fn openSky(p: vec3f) -> f32 { let q = clamp(p, vol.boxMin, vol.boxMax); return exp(-0.35 * min(volShadowOD(q, 0u), volShadowOD(q, 1u))); }

// Light gathered along d inside the solid: the smoke that froze here is still here. Fresh solid is white with fine grains, then clears.
struct Inner { color: vec3f, through: vec3f }
fn inner(p: vec3f, d: vec3f, l: f32, jitter: f32) -> Inner { var r = Inner(vec3f(0.0), vec3f(1.0)); let steps = i32(clamp(ceil(l / 0.012), 1.0, 7.0)); let dl = l / f32(steps);
  for (var j = 0; j < steps; j++) { let q = p + d * dl * (f32(j) + jitter); let f = textureSampleLevel(frozenField, volSmp, volUvw(q), 0.0).x; let age = max(sol.now - solArrival(q), 0.0);
    let mu = sc.milk * f * f + sc.frost * exp(-age * sc.veil) + 1.5; let T = exp(-mu * dl); r.color += r.through * (1.0 - T) * glow(q, d) * vec3f(0.97, 0.985, 1.0); r.through *= T * exp(-sc.tint * sc.sigma * dl); }
  return r; }
fn ripple(w: vec3f) -> vec3f { return vec3f(gnoise(w * 45.0), gnoise(w.yzx * 45.0), gnoise(w.zxy * 45.0)) * 0.03; }

// Follows one ray through glass and air. s, h: what the ray meets first.
fn glassPath(ro: vec3f, rd: vec3f, s0: SolHit, h0: CryHit, jitter: f32) -> vec3f {
  var o = ro; var d = rd; var thr = vec3f(1.0); var col = vec3f(0.0); let ior = sc.spectral; var at = 0; var s = s0; var h = h0;
  for (var seg = 0; seg < sc.paths; seg++) {
    if (at == 0) { // in air
      let hs = s.id >= 0; let hc = h.id >= 0; if (!hs && !hc) { break; }
      if (hc && (!hs || h.t <= s.t)) { if (h.inside) { at = 2; continue; }
        let p = o + d * h.t; let k = cryRecs[h.id]; let w = cryLocalP(h.chunk, p) - k.root; let a = dot(w, k.axis) / k.radius; let u = dot(w, k.side) / k.radius; let axis = cryWorldD(h.chunk, k.axis); let prism = 1.0 - smoothstep(0.02, 0.3, abs(dot(h.normal, axis)));
        var n = normalize(h.normal + axis * gnoise(vec3f(a * 7.0, k.seed * 91.0, u * 0.6)) * 0.05 * prism + ripple(w + k.seed)); if (dot(n, d) > -0.02) { n = h.normal; } // growth striations
        let F = fresnelDielectric(dot(n, d), ior); col += thr * F * mix(volumeAmbient(p), surround(p, reflect(d, n), 0.03), openSky(p + n * 0.01)); thr *= 1.0 - F; d = normalize(refract(d, n, 1.0 / ior)); o = p + d * 2e-6; at = 2; continue; }
      if (s.leaving) { at = 1; continue; }
      let p = o + d * s.t; var n = normalize(s.normal + ripple(p)); if (dot(n, d) > -0.02) { n = s.normal; } let F = fresnelDielectric(min(dot(n, d), -0.001), ior);
      col += thr * F * mix(volumeAmbient(p), surround(p, reflect(d, n), 0.02), openSky(p + n * 0.012)); thr *= 1.0 - F; d = normalize(refract(d, n, 1.0 / ior)); o = p + d * 3e-5; at = 1; s = solNext(o, d, 1e3); continue; }
    if (at == 1) { // in the solid
      if (s.id < 0 || !s.leaving) { at = 0; h = cryTrace(o, d, 1e3); continue; }
      let m = inner(o, d, s.t, jitter); col += thr * m.color; thr *= m.through; let p = o + d * s.t; if (max(thr.r, max(thr.g, thr.b)) < 0.02) { return col; }
      let nx = cryTrace(p + d * 3e-5, d, 1e3); if (nx.inside) { o = p + d * 3e-5; h = nx; at = 2; continue; } // buried in a crystal: one solid, nothing bends
      let F = fresnelDielectric(dot(s.normal, d), 1.0 / ior); if (F > 0.6) { d = reflect(d, -s.normal); o = p - s.normal * 5e-5; s = solNext(o, d, 1e3); continue; }
      col += thr * F * volumeAmbient(p); thr *= 1.0 - F; d = normalize(refract(d, -s.normal, ior)); o = p + d * 3e-5; at = 0; h = cryTrace(o, d, 1e3); s = solNext(o, d, 1e3); continue; }
    // in a crystal
    let sp = cryInside(h, o, d); let l = max(sp.t1, 0.0); let m = inner(o, d, l, jitter); col += thr * m.color; thr *= m.through; let p = o + d * l; let q = p + d * 3e-5; if (max(thr.r, max(thr.g, thr.b)) < 0.02) { return col; }
    let nx = cryTrace(q, d, 1e3); if (nx.inside) { h = nx; o = q; continue; } let ns = solNext(q, d, 1e3); if (ns.leaving) { s = ns; o = q; at = 1; continue; }
    if (sp.t1 < 0.0) { at = 0; o = q; h = nx; s = ns; continue; }
    let F = fresnelDielectric(dot(sp.n1, d), 1.0 / ior); if (F > 0.6) { d = reflect(d, -sp.n1); o = p; continue; }
    col += thr * F * volumeAmbient(p); thr *= 1.0 - F; d = normalize(refract(d, -sp.n1, ior)); o = p + d * 3e-5; at = 0; h = cryTrace(o, d, 1e3); s = solNext(o, d, 1e3); }
  if (at != 0) { return col + thr * glow(o, d) * 0.5; }
  // leave towards the room, through whatever smoke is on the way
  let v = volumeMarch(o, d, 0.0, 1e9, jitter); return col + thr * (v.radiance + v.transmittance * surround(o, d, 0.01)); }

@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), 7u); let a = rand2(&s); let i = f32(view.sub + view.frame * view.subCount); let ray = cameraRay(view, in.uv, fract(a + i * vec2f(0.7548777, 0.5698403)));
  let jitter = fract(ign(in.pos.xy, 0u) + i * 0.618034); let h = cryTrace(ray.o, ray.d, 1e3); let s0 = solNext(ray.o, ray.d, 1e3); let tGlass = min(select(1e9, h.t, h.id >= 0), select(1e9, s0.t, s0.id >= 0)); var tFloor = 1e9; if (ray.d.y < 0.0) { tFloor = (sc.floorY - ray.o.y) / ray.d.y; if (ray.o.z + ray.d.z * tFloor < sc.wallZ) { tFloor = 1e9; } }
  var col: vec3f; var tEnd = 1e9;
  if (tGlass < tFloor) { tEnd = tGlass; col = glassPath(ray.o, ray.d, s0, h, jitter); }
  else if (tFloor < 1e8) { tEnd = tFloor; let p = ray.o + ray.d * tFloor; let g = floorGloss(p); let nn = vec3f(gnoise(p * 40.0), 0.0, gnoise(p.zyx * 43.0 + 9.0)) * 0.004 + (vec3f(rand2(&s), 0.0).xzy - vec3f(0.5, 0.0, 0.5)) * g * 0.25; let n = normalize(vec3f(0.0, 1.0, 0.0) + nn); let r = reflect(ray.d, n); let F = fresnelSchlick(dot(n, -ray.d), vec3f(0.05)).x;
    let q = p + vec3f(0.0, 1e-4, 0.0); let hr = cryTrace(q, r, 1e3); let sr = solNext(q, r, 1e3); var rc: vec3f; if (hr.id >= 0 || sr.id >= 0) { rc = glassPath(q, r, sr, hr, jitter); } else { let v = volumeMarch(q, r, 0.0, 1e9, jitter); rc = v.radiance + v.transmittance * backdrop(q, r); }
    var lit = volumeAmbient(p) * 3.0; for (var j = 0u; j < 2u; j++) { let l = volLightDir(j, p); lit += vol.lightColor[j].rgb / (l.w * l.w + 0.1) * max(l.y, 0.0) * volumeShadow(p, j) * 0.32; } col = F * rc + vec3f(0.0025, 0.003, 0.0035) * lit; col = mix(col, backdrop(ray.o, ray.d), smoothstep(3.5, 6.0, tFloor)); }
  else { col = backdrop(ray.o, ray.d); }
  let v = volumeMarch(ray.o, ray.d, 0.0, tEnd, jitter); col = v.radiance + v.transmittance * col;
  return vec4f(max(col, vec3f(0.0)) * sc.bands, 1.0); }
`;
