/**
 * iridescence.js — reflectance of a free water film as a colour table: u = thickness (0..range nm), v = cosine of incidence.
 * Airy summation over 96 wavelengths with water dispersion, weighted by CIE 1931 and normalised so that a perfect mirror is white. Needs core/gpu.js + core/wgsl.
 */
export const FILM_RANGE = 1600;
export function bakeFilmLUT(gpu, { width = 2048, height = 128 } = {}) {
  const lut = gpu.texture({ label: 'film-lut', size: [width, height], format: 'rgba16float' });
  gpu.kernel({ label: 'film-lut', code: /* wgsl */`
    #include <spectral>
    @group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>;
    @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { let s = vec2f(textureDimensions(dst)); let h = f32(id.x) / (s.x - 1.0) * ${FILM_RANGE}.0; let c = max(f32(id.y) / (s.y - 1.0), 0.004);
      var a = vec3f(0.0); var w = vec3f(0.0); for (var i = 0; i < 96; i++) { let l = 385.0 + (f32(i) + 0.5) / 96.0 * 330.0; let k = waveRGB(l); a += k * thinFilm(c, h, 1.0, 1.324 + 3046.0 / (l * l), 1.0, l); w += k; }
      textureStore(dst, id.xy, vec4f(max(a / w, vec3f(0.0)), 1.0)); }` }).over({ dst: lut }, width, height); return lut;
}
export const filmLutWGSL = /* wgsl */`
fn filmR(lut: texture_2d<f32>, smp: sampler, h: f32, c: f32) -> vec3f { let s = vec2f(textureDimensions(lut)); return textureSampleLevel(lut, smp, (vec2f(clamp(h / ${FILM_RANGE}.0, 0.0, 1.0), clamp(c, 0.0, 1.0)) * (s - 1.0) + 0.5) / s, 0.0).rgb; }
`;
