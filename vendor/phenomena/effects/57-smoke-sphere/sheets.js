/**
 * sheets.js: draws smoke sheets from transported inlet labels (see tunnel.js) through lib/fluid3d's VolumeRenderer.
 * The pattern lives in label space: concentric tubes of radius k * spacing around the axis. It is prefiltered with the local label
 * gradient, so a sheet thinner than a cell fades towards its average instead of aliasing.
 */
import { VolumeRenderer } from '../../lib/fluid3d/index.js';
import { labelWgsl } from './tunnel.js';

export class SheetRenderer {
  constructor(gpu, { size, params = {} }) {
    const hooks = {
      uniforms: { spacing: 'f32', thickness: 'f32', count: 'f32', strands: 'f32', strandDepth: 'f32', front: 'f32', speed: 'f32', now: 'f32', linger: 'f32', texel: 'vec3f' },
      resources: '@group(2) @binding(0) var labTex: texture_3d<f32>; @group(2) @binding(1) var labSmp: sampler;',
      common: /* wgsl */`${labelWgsl}
fn labAt(u: vec3f) -> vec2f { return tunnelLabel(textureSampleLevel(labTex, labSmp, u, 0.0)).xy; }
// line of half-width w every unit of x, blurred by b, area preserving
fn sheetLine(x: f32, w: f32, b: f32) -> f32 { let e = sqrt(w * w + b * b); let f = fract(x) - 0.5; let k = 1.0 / (e * e); let s = exp(-f * f * k) + exp(-(f - 1.0) * (f - 1.0) * k) + exp(-(f + 1.0) * (f + 1.0) * k); return mix(s * w / e, 1.7725 * w, smoothstep(0.5, 0.8, e)); }`,
      material: /* wgsl */`fn volMaterial(p: vec3f, s: vec4f) -> Medium {
  var m = Medium(vec3f(0.0), 0.0, vec3f(0.0)); if (s.x < 0.03) { return m; }
  let l = tunnelLabel(s); let r = length(l.xy); if (r > volUser.count * volUser.spacing) { return m; }
  let u = (p - vol.boxMin) / (vol.boxMax - vol.boxMin); let e = volUser.texel; let n = l.xy / max(r, 1e-4); let t = vec2f(-n.y, n.x);
  let gx = labAt(u + vec3f(e.x, 0.0, 0.0)) - labAt(u - vec3f(e.x, 0.0, 0.0)); let gy = labAt(u + vec3f(0.0, e.y, 0.0)) - labAt(u - vec3f(0.0, e.y, 0.0)); let gz = labAt(u + vec3f(0.0, 0.0, e.z)) - labAt(u - vec3f(0.0, 0.0, e.z));
  let gr = 0.5 * length(vec3f(dot(gx, n), dot(gy, n), dot(gz, n))); let gt = 0.5 * length(vec3f(dot(gx, t), dot(gy, t), dot(gz, t)));
  let wob = gnoise(vec3f(l.xy * 26.0, l.z * 2.3)); let sheet = sheetLine(r / volUser.spacing, volUser.thickness, 0.45 * gr / volUser.spacing);
  let cut = mix(volUser.front, 1.0, smoothstep(0.35, -0.25, l.y / max(r, 1e-4)));
  let lag = volUser.now - l.z - (p.x - vol.boxMin.x) / volUser.speed; let fresh = exp(-max(lag - 0.3 * volUser.linger, 0.0) / volUser.linger);
  let per = volUser.strands / 6.2831853; let strand = sheetLine(atan2(l.y, l.x) * per + 0.5 * wob, 0.13, 0.45 * gt * per / max(r, 0.004)) * 2.6;
  let k = sheet * mix(1.0, strand, volUser.strandDepth) * (1.0 + 0.55 * wob);
  m.extinction = vol.extinction * k * cut * fresh * smoothstep(0.03, 0.6, s.x) * smoothstep(volUser.count, volUser.count - 0.15, r / volUser.spacing); m.scatter = m.extinction * vol.albedo; return m; }`,
    };
    this.vol = new VolumeRenderer(gpu, { size, hooks, label: 'sheets', params });
    hooks.binds = { labTex: this.vol.tex, labSmp: gpu.samplers.linear }; this.vol.user.set({ texel: size.map((s) => 1 / s) });
  }
  /** Uniforms: spacing (m), thickness (fraction of spacing), count (tubes), strands (threads per tube), strandDepth 0..1, front (density at +z side), speed (m/s), now (solver time + 2), linger (s). */
  set(u) { this.vol.user.set(u); }
  destroy() { this.vol.destroy(); }
}
