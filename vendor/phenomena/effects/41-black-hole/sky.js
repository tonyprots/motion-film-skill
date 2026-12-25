/**
 * Sky — a night sky built for gravitational lensing.
 *  - The diffuse Milky Way (bulge, star clouds, dust rifts) is baked once into an equirect map with mips.
 *  - Stars are analytic points. Each is drawn through the ray bundle's screen-space Jacobian, so it stays a pixel-sharp point however strongly the
 *    image is stretched, and its flux follows the lensing magnification (the approach of James et al. 2015, reduced to a 2x2 Jacobian).
 */
export const skyWgsl = /* wgsl */`
fn skyUV(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) / 6.28318530718 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / 3.14159265359); }
// Footprint of a pixel on the sky: covariance of a star image = pixel filter carried through the lens map + the star's own small disk.
struct Bundle { t: vec3f, b: vec3f, inv: mat2x2f, gain: f32, size: f32 }
fn bundle(d: vec3f, dx: vec3f, dy: vec3f, pixel: f32) -> Bundle {
  let t = normalize(cross(d, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(d.y) > 0.9))); let b = cross(d, t); let x = vec2f(dot(dx, t), dot(dx, b)); let y = vec2f(dot(dy, t), dot(dy, b));
  let s = 0.3 * pixel * pixel; let f = 0.42; let xx = f * (x.x * x.x + y.x * y.x) + s; let yy = f * (x.y * x.y + y.y * y.y) + s; let xy = f * (x.x * x.y + y.x * y.y); let det = xx * yy - xy * xy;
  return Bundle(t, b, mat2x2f(vec2f(yy, -xy), vec2f(-xy, xx)) * (1.0 / det), 0.72 * pixel * pixel / sqrt(det), sqrt(max(xx, yy)));
}
fn faceDir(face: i32, uv: vec2f) -> vec3f { let t = tan(uv * 0.785398); let s = select(-1.0, 1.0, (face & 1) == 0); if (face < 2) { return normalize(vec3f(s, t.x, t.y)); } if (face < 4) { return normalize(vec3f(t.x, s, t.y)); } return normalize(vec3f(t.x, t.y, s)); }
// One layer of stars: n x n cells per cube face, at most one star each. density in 0..1 thins them.
fn starLayer(d: vec3f, b: Bundle, n: f32, seed: i32, density: f32) -> vec3f {
  let m = abs(d); var face = 4; var uv = d.xy / m.z; if (m.x >= m.y && m.x >= m.z) { face = 0; uv = d.yz / m.x; } else if (m.y >= m.z) { face = 2; uv = d.xz / m.y; }
  face += select(1, 0, d[face / 2] > 0.0); uv = atan(uv) / 0.785398; let g = (uv * 0.5 + 0.5) * n; let i0 = vec2i(floor(g)); var c = vec3f(0.0);
  let fade = 1.0 - smoothstep(0.12, 0.3, b.size * n / 1.57); if (fade <= 0.0) { return c; }
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let i = i0 + vec2i(x, y); if (any(i < vec2i(0)) || any(i >= vec2i(i32(n)))) { continue; }
    let h = hash33(vec3i(i, seed * 8 + face)); let k = hash33(vec3i(i, seed * 8 + face + 4096)); if (k.x > density) { continue; }
    let e = faceDir(face, (vec2f(i) + h.xy) / n * 2.0 - 1.0) - d; let w = vec2f(dot(e, b.t), dot(e, b.b)); let r2 = dot(w, b.inv * w); if (r2 > 24.0) { continue; }
    let flux = min(pow(max(h.z, 1e-4), -0.72) - 0.92, 60.0); // dN/dF of a uniform star population, truncated
    let hue = mix(mix(3200.0, 6500.0, k.y), 13000.0, k.y * k.y * k.z);
    c += mix(vec3f(1.0), blackbody(hue), 0.8) * flux * exp(-0.5 * r2);
  } }
  return c * b.gain * fade;
}`;
export function bakeSky(gpu, { width = 4096, seed = 0 } = {}) {
  const tex = gpu.texture({ label: 'milky-way', size: [width, width / 2], format: 'rgba16float', mips: true });
  gpu.screen({ label: 'bake-sky', code: /* wgsl */`
    #include <noise>
    #include <color>
    const S = ${seed.toFixed(1)};
    @fragment fn fs(in: FsIn) -> @location(0) vec4f {
      let a = (in.uv.x - 0.5) * 6.28318530718; let t = in.uv.y * 3.14159265359; let d = vec3f(sin(t) * cos(a), cos(t), sin(t) * sin(a));
      let core = normalize(vec3f(0.3, 0.1, -1.0)); let tilt = vec3f(-0.62, 0.78, 0.0); let pole = normalize(tilt - core * dot(tilt, core));
      let warp = 0.16 * vec3f(fbm(d * 2.3 + S, 4), fbm(d * 2.3 + 31.0 + S, 4), fbm(d * 2.3 + 57.0 + S, 4)); let q = d + warp;
      let lat = dot(q, pole); let toCore = max(dot(d, core), 0.0);
      let bulge = exp(-pow(length(vec2f(lat * 1.35, acos(clamp(dot(d, core), -1.0, 1.0)) * 0.7)) * 2.6, 2.0));
      let band = exp(-pow(abs(lat) * mix(6.5, 4.0, toCore), 1.6)) * (0.3 + 0.7 * toCore * toCore);
      let clouds = pow(clamp(0.52 + 0.95 * fbm(q * 5.0 + 3.0, 8), 0.0, 1.5), 2.0);
      let rift = exp(-pow((lat - 0.03 * sin(a * 3.0)) * 13.0, 2.0)); let web = ridged(q * 4.2 + 8.0, 8);
      let dust = exp(-3.6 * smoothstep(0.3, 1.0, web * (0.55 + 0.9 * rift) + 0.45 * rift) * (0.25 + band + bulge));
      let glow = (band * 0.75 + bulge * 1.1) * clouds;
      let hue = mix(vec3f(0.62, 0.74, 1.0), vec3f(1.0, 0.85, 0.74), clamp(bulge * 1.3 + 0.35 * toCore, 0.0, 1.0));
      let red = mix(vec3f(1.0, 0.58, 0.36), vec3f(1.0), dust); // interstellar reddening at dust edges
      let neb = pow(max(fbm(d * 7.0 + 77.0, 6), 0.0), 3.0) * band * 3.0;
      return vec4f(glow * dust * hue * red * 0.05 + neb * vec3f(0.05, 0.012, 0.016) + vec3f(0.00035, 0.0004, 0.0006), clamp((band + bulge) * clouds * dust, 0.0, 1.0));
    }` }).full({}, tex.view({ mip: 0 })); gpu.mips(tex); return tex;
}
