import { track, ease, sstep, V } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { SilkFlow } from './flow.js';
import { LightGrid } from './light-grid.js';
import { ThreadRenderer } from './thread-renderer.js';
import { Dusk } from './dusk.js';

// Radiance leaving every point of every thread: anisotropic silk, lit by a low key through the shadow grid, plus the open sky.
const shade = (U) => /* wgsl */`
#include <view>
#include <hash>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: SilkU; @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read_write> col: array<vec2u>; @group(0) @binding(4) var grid: texture_3d<f32>; @group(0) @binding(5) var smp: sampler;
fn wave(x: f32, s: u32) -> f32 { let i = floor(x); let f = x - i; let k = u32(i32(i) + 4096); return mix(hash11(k * 31u + s), hash11(k * 31u + 31u + s), f * f * (3.0 - 2.0 * f)); }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { if (g.x >= u.points || g.y >= u.lines) { return; } let N = u.points; let i = g.y * N + g.x; let p = pos[i].xyz;
  let rib = g.y / u.threads; let th = g.y % u.threads; let l0 = select(g.y, g.y - 1u, th > 0u); let l1 = select(g.y, g.y + 1u, th + 1u < u.threads);
  let run = pos[g.y * N + min(g.x + 1u, N - 1u)].xyz - pos[g.y * N + max(g.x, 1u) - 1u].xyz; let T = normalize(run + 1e-7); let ac = pos[l1 * N + g.x].xyz - pos[l0 * N + g.x].xyz; let nn = cross(T, ac); let nl = length(nn); let toEye = view.eye - p; let D = length(toEye); let E = toEye / D;
  var n = select(E, nn / max(nl, 1e-9), nl > 1e-7); n = select(n, -n, dot(n, E) < 0.0); let L = u.key;
  let gl = textureSampleLevel(grid, smp, p / u.extent * 0.5 + 0.5, 0.0); let sh = exp(-u.shadow * gl.x); let sky = gl.y;
  let r = rib * 13u + 5u; let h0 = hash11(r); let h1 = hash11(r + 1u); let h2 = hash11(r + 2u); let s = (f32(th) + 0.5) / f32(u.threads);
  // silk: interference tint moves between rose, pearl and cyan with the viewing angle and the weave of each ribbon
  let nv = clamp(dot(n, E), 0.0, 1.0); let ph = 6.2831853 * (u.film * (0.35 + 0.65 * nv) + 0.3 * h1 + 0.12 * s + 0.035 * length(p) + 0.03 * p.y); let q = cos(ph);
  let pearl = vec3f(0.93, 0.87, 0.84); var tint = mix(pearl, select(vec3f(0.20, 0.70, 0.86), vec3f(1.0, 0.44, 0.50), q > 0.0), u.iridescence * smoothstep(0.1, 1.0, abs(q)));
  // yarn: brightness varies from thread to thread and drifts along with the material.
  // Near a saddle the points crowd together, so the pattern fades to its mean there
  let x = f32(g.x); let open = smoothstep(0.03, 0.35, length(run)); let yarn = 0.45 + mix(0.375, 0.75 * hash11(g.y * 7u + 3u), 0.35 + 0.65 * open) + mix(0.125, 0.5 * wave(x / 23.0 + 40.0 * h2, g.y * 5u + 11u) * wave(x / 90.0, rib * 9u + 2u), open);
  let nl0 = dot(n, L); let front = max(nl0, 0.0); let back = max(-nl0, 0.0); let H = normalize(L + E); let th2 = dot(T, H); let sinH = sqrt(max(1.0 - th2 * th2, 0.0)); let sinL = sqrt(max(1.0 - pow(dot(T, L), 2.0), 0.0));
  let spec = pow(sinH, 90.0) * (0.35 + 0.65 * sinL); let sheen = pow(1.0 - nv, 3.0);
  let forward = pow(max(dot(-E, L), 0.0), 6.0);
  let key = u.keyColor * sh * yarn; var c = key * (tint * (0.30 * sinL + 0.55 * front + 0.5 * back) + mix(tint, vec3f(1.0), 0.5) * spec * 1.6 * u.gloss + tint * forward * 1.3);
  c += tint * yarn * (u.skyColor * (0.25 + 0.75 * sky) * (0.55 + 0.45 * n.y) + u.bounce * (0.5 - 0.5 * n.y) * (0.4 + 0.6 * sky)) * (1.0 + sheen);
  // travelling pulses: the tracer particles themselves, bright beads that ride each trajectory
  let bead = pow(wave(x / 5.0 + 977.0 * h0, g.y * 3u + 71u), 26.0); c += mix(tint, vec3f(1.0), 0.4) * bead * open * u.beads * (0.25 + 0.75 * sh) * u.keyColor;
  let fly = pos[i].w * pos[i].w; c = mix(c, tint * u.keyColor * yarn * 0.75, 0.8 * fly); // in mid-flight between two forms: loose, gauzy, lit from all sides
  let air = exp(-D * u.haze); c = c * air + u.mist * (1.0 - air);
  let ends = smoothstep(0.0, 60.0, x) * smoothstep(0.0, 60.0, f32(N) - 1.0 - x); let edge = 0.6 + 0.4 * smoothstep(0.0, 0.12, min(s, 1.0 - s));
  // where a thread is drawn out, the same silk covers a longer distance
  let thin = clamp(u.reach / max(length(run), 1e-5), 0.0, 1.0);
  let alpha = ends * edge * (0.25 + 1.5 * h2 * h2) * thin * (1.0 - 0.72 * fly);
  col[i] = vec2u(pack2x16float(c.rg * u.exposure), pack2x16float(vec2f(c.b * u.exposure, alpha))); }`;

const WATER = -13; // height of the lake under the attractor

export default {
  id: '52-strange-attractor', number: 52, title: 'Strange Attractor', category: 'Mathematical and abstract',
  summary: 'Silk carried by chaos: thousands of threads, millions of points, each tracing a chaotic differential equation. The equations change while the camera is inside them, and the same threads weave a new form.',
  techniques: ['Material lines advected by blended chaotic ODEs (RK4)', 'Slab-ordered transparency for thread segments', 'Analytic, noise-free thread depth of field', '3D self-shadow and sky-occlusion grid', 'Anisotropic silk shading'],
  params: {
    rate: { label: 'Flow rate (orbits per s)', value: 0.3, min: 0, max: 1.5 },
    morph: { label: 'Morph (offset)', value: 0, min: 0, max: 1, help: 'Added to the shot\'s own timing; 1 = the second system.' },
    opacity: { label: 'Silk opacity', value: 0.4, min: 0.1, max: 4 },
    width: { label: 'Thread thickness', value: 0.012, min: 0.003, max: 0.05 },
    iridescence: { label: 'Iridescence', value: 0.7, min: 0, max: 1 },
    film: { label: 'Interference order', value: 1.3, min: 0, max: 4 },
    gloss: { label: 'Silk gloss', value: 1, min: 0, max: 3 },
    shadow: { label: 'Self-shadow depth', value: 0.6, min: 0, max: 4 },
    beads: { label: 'Tracer beads', value: 2, min: 0, max: 10 },
    key: { label: 'Key light', value: 0.65, min: 0, max: 4 },
    aperture: { label: 'Aperture scale', value: 1, min: 0, max: 4 },
    ripple: { label: 'Water ripple', value: 0.05, min: 0, max: 0.3 },
  },
  quality: { preview: { ribbons: 40, threads: 48, points: 1000, slabs: 4, grid: 64 }, high: { ribbons: 72, threads: 64, points: 1000, slabs: 8, grid: 128, subframes: 4 }, cinematic: { ribbons: 72, threads: 64, points: 1000, slabs: 8, grid: 128, subframes: 16 } },
  post: { exposure: 0, bloom: 0.05, bloomRadius: 0.6, vignette: 0.25, contrast: 1.15, saturation: 1.05, grain: 0.008, ca: 0.0008 },
  film: ['hero', 'inside'],
  shots: {
    hero: {
      duration: 5, from: 'dadras', to: 'lorenz', morph: (t) => sstep(0.4, 5.3, t),
      camera: (t, { u }) => { const e = ease.inOut(0.13 + 0.77 * u); return { eye: track([[0, [-3.5, 1.5, 11]], [0.35, [-12, -4, 23]], [1, [-7, -11, 28]]])(e), target: track([[0, [2, 2, -4]], [1, [0.5, -5.5, 0]]])(e), fov: 46 + 12 * e, roll: 5 * (1 - e), focus: 11 + 17 * e, lens: 0.09, near: 0.1, range: [1.5, 60] }; },
    },
    inside: {
      duration: 4.5, from: 'dadras',
      camera: (t, { u: k }) => { const u = 0.12 + 0.88 * k; return { eye: track([[0, [-12, -4.6, 10.5]], [0.45, [-3.6, -3, 8.8]], [0.82, [1.4, -2.3, 2.6]], [1, [3.4, -2.4, -2.6]]])(u), target: track([[0, [0, 0.6, 0]], [0.45, [3.4, -0.9, -2]], [0.8, [5.5, -2.8, -9]], [1, [9, -5, -20]]])(u), fov: 44 + 10 * u * u, roll: -8 * Math.sin(Math.PI * u), focus: track([[0, 14], [0.45, 10], [0.82, 6], [1, 9]])(u), lens: 0.2, near: 0.05, range: [0.8, 34], nearFade: 0.4 }; },
    },
  },
  async create({ gpu, params, q, width, height, shot, seed }) {
    const flow = new SilkFlow(gpu, { from: shot.from, to: shot.to, ribbons: q.ribbons, threads: q.threads, points: q.points, width: 0.02, seed }); await flow.init();
    const grid = new LightGrid(gpu, { size: q.grid, extent: 15 }), threads = new ThreadRenderer(gpu, { width, height, slabs: q.slabs }), mirror = new ThreadRenderer(gpu, { width: width >> 1, height: height >> 1, slabs: 4 }), dusk = new Dusk(gpu);
    const U = gpu.uniforms('SilkU', { key: 'vec3f', keyColor: 'vec3f', extent: 'f32', skyColor: 'vec3f', shadow: 'f32', bounce: 'vec3f', haze: 'f32', mist: 'vec3f', film: 'f32', points: 'u32', lines: 'u32', threads: 'u32', iridescence: 'f32', gloss: 'f32', beads: 'f32', reach: 'f32', exposure: 'f32' });
    const col = gpu.buffer(flow.count * 8, { label: 'silk-colour' }), kShade = gpu.kernel({ label: 'silk-shade', code: shade(U) }), clock = new FixedStep(1 / 240, 64);
    const { lines, points } = flow, key = V.norm([0.5, 0.35, -0.8]), scale = (72 * 64) / lines; let age = 0;
    const morph = () => Math.min(1, Math.max(0, params.morph + (shot.morph ? shot.morph(age + clock.acc) : 0)));
    return {
      update({ dt }) { for (let n = clock.steps(dt); n--;) { flow.step(clock.h * params.rate); age += clock.h; } },
      render({ target, view, camera, sub, time }) {
        flow.pose(clock.acc * params.rate, morph());
        if (sub === 0) grid.update({ positions: flow.pos, lines, points, width: params.width * scale, dir: key });
        U.set({ ...params, key, keyColor: V.mul([2.6, 2.15, 1.95], params.key), extent: grid.extent, skyColor: [0.15, 0.20, 0.24], bounce: [0.10, 0.07, 0.07], haze: 0.004, mist: [0.05, 0.055, 0.065], points, lines, threads: flow.threads, reach: 0.9, exposure: 1 });
        kShade.over({ view, u: U, pos: flow.pos, col, grid: grid.tex, smp: gpu.samplers.linear }, points, lines);
        const o = { view, positions: flow.pos, colors: col, lines, points, width: params.width, opacity: params.opacity * scale, aperture: camera.lens * params.aperture, range: camera.range, nearFade: camera.nearFade };
        const silk = threads.render(o); mirror.render({ ...o, mirrorY: WATER });
        dusk.render(target, { view, silk, mirror: mirror.out, smp: gpu.samplers.linear, sun: key, waterY: WATER, water: 1, glow: 1, ambient: 1, ripple: params.ripple, time: time + 20, mist: 1 });
      },
      dispose() { flow.destroy(); grid.destroy(); threads.destroy(); mirror.destroy(); dusk.destroy(); U.destroy(); col.destroy(); },
    };
  },
};
