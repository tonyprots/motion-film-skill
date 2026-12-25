# fluid3d
GPU gas solver (smoke, fire, explosions, fog) and a multiple-scattering volume renderer, in raw WebGPU. The two halves are independent: the renderer accepts any 3D texture, and the solver's output is an ordinary texture.

```js
import { GasSolver, VolumeRenderer, Multigrid } from '../../lib/fluid3d/index.js';   // from effects/NN-slug/
```
Demos: `node tools/render.mjs lib/fluid3d/demo sheet --shot blast|plume|sweep`, `node tools/render.mjs lib/fluid3d/demo/minimal sheet`. Numerical tests: `node tools/render.mjs lib/fluid3d/test still --verbose [--q only=poisson,furnace]`.

## Quick start
The body of `demo/minimal/effect.js`, a complete working effect (change the import depth when you copy it):
```js
async create({ gpu }) {
  const sim = new GasSolver(gpu, {
    size: [144, 160, 144], voxel: 0.0165,                     // 2.4 x 2.6 x 2.4 m, floor at y = 0, centred on x = z = 0
    params: { vorticity: 3, turbulence: 2, turbulenceScale: 0.3, burnRate: 9, heat: 1500, soot: 0.5, expansion: 2, radiativeCooling: 1.5, cooling: 0.6 },
    hooks: { uniforms: { rate: 'f32' }, emitter: /* wgsl */`
      fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {
        let m = smoothstep(0.22, 0.12, length(p - vec3f(0.0, 0.06, 0.0)) + 0.08 * gnoise(p * 9.0 + sim.time * 2.0));
        (*g).fuel = max((*g).fuel, m * user.rate); (*g).temperature = max((*g).temperature, m * 900.0);
      }` },
  });
  sim.user.set({ rate: 0.8 });
  const vol = new VolumeRenderer(gpu, { size: sim.size, params: { extinction: 5, albedo: [0.6, 0.6, 0.6], fire: 5, fireRef: 1600, fireOpacity: 4, fireChroma: 1.3 } });
  vol.setLights([{ dir: [-1, 0.8, -0.6], color: [0.8, 1.1, 1.7] }]);
  const step = new FixedStep(1 / 60);
  return {
    update({ dt }) { for (let n = step.steps(dt); n--;) sim.step(step.h); },
    render({ target, view }) {
      gpu.pass(target, { clear: [0.002, 0.003, 0.005, 1] }).end();   // your scene goes here
      vol.update(sim.volume, { advance: step.alpha * step.h });
      vol.draw({ view, target });                                    // add depth: depthTex to be occluded by raster geometry
    },
    dispose() { sim.destroy(); vol.destroy(); },
  };
}
```

## GasSolver
`new GasSolver(gpu, options)`

| option | default | meaning |
|---|---|---|
| `size` | `[128,192,128]` | cells; each rounded **up** to a multiple of 16 (8 if the shortest side is < 64). Read back `sim.size` |
| `voxel` | `0.05` | cell edge, metres (cubic cells) |
| `min` | centred in x,z; y = 0 | world position of the low corner |
| `open` | `{ '-y': false }` | per face `'-x' '+x' '-y' '+y' '-z' '+z'`; missing faces are open. `true`/`false` sets all. Closed = free-slip wall |
| `params` | below | physical parameters, live in `sim.params` |
| `hooks` | `{}` | WGSL injection, below |
| `dynamicObstacle` | `false` | re-evaluate the obstacle hook every step |
| `detail`, `detailPeriod` | `false`, `2.5` s | advect noise coordinates for the renderer's detail noise; turn on if you use `detailErode`/`detailWarp` |

Members: `step(dt)` (records commands, does not submit), `reset()`, `updateObstacle()` (call after moving a *static* obstacle or first setting its uniforms), `user.set({...})` (your hook uniforms), `params`, `volume` (getter; pass to the renderer, **re-read after every step**), `size`, `h`, `min`, `max`, `time`, `steps`, `bytes`, `destroy()`, `await stats()` -> `{ time, mass, heat, fuel, extra, divRms, divMax, kinetic, maxSpeed, maxDensity, maxTemperature, bad }`.

Parameters (temperature is kelvin **above ambient**, everything SI):

| key | default | meaning |
|---|---|---|
| `gravity` | `[0,-9.81,0]` | |
| `buoyancy` | 1 | multiplies `g T/(T+ambientK)`; 1 is physical |
| `weight` | 0.05 | downward g per unit density; raise for cold heavy fog |
| `ambientK` | 293 | |
| `wind`, `drag` | `[0,0,0]`, 0 | velocity relaxes to `wind` at `drag` 1/s |
| `vorticity` | 2 | confinement strength, 1/s. 0 for laminar, 1-5 typical, more looks noisy |
| `turbulence`, `turbulenceScale`, `turbulenceSpeed`, `turbulenceMask` | 0, 1, 0.5, 1 | curl-noise acceleration (m/s²), feature size (m), evolution rate, how quickly it switches on with density and heat |
| `dissipation`, `extraDissipation` | 0, 0 | exponential decay of density / extra, 1/s |
| `cooling` | 0.1 | exponential heat loss, 1/s |
| `radiativeCooling`, `radiativeRef` | 0, 1500 | T⁴ loss: `dT/dt = -k Tref (T/Tref)^4`, solved exactly |
| `ignition` | 600 | temperature at which fuel burns (smooth from 0.7x to 1.3x) |
| `burnRate`, `heat`, `soot`, `expansion` | 4, 1800, 1, 3 | 1/s; then per unit of fuel burned: K added, density added, volume ratio created |
| `maccormack`, `maccormackVel` | 1, 1 | second-order correction for scalars / velocity, 0..1 |
| `cycles`, `smoothing` | 2, 2 | V-cycles per step, smoothing sweeps. Use 3 cycles for explosions and tight obstacles |

### Hooks
```wgsl
struct Gas { density: f32, temperature: f32, fuel: f32, extra: f32, velocity: vec3f, expansion: f32 }   // expansion = divergence source, 1/s
struct Solid { distance: f32, velocity: vec3f }
```
```js
hooks: {
  uniforms: { power: 'f32', ball: 'vec4f' },        // read as user.power in WGSL; sim.user.set({ power: 1 }) in JS
  common:   'fn helper(x: f32) -> f32 { return x * x; }',
  emitter:  'fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { ... (*g).density = 1.0; (*g).velocity.y = 3.0; }',  // edit the cell in place
  force:    'fn gasForce(p: vec3f, g: Gas) -> vec3f { return vec3f(0.0); }',                                          // acceleration, m/s^2
  obstacle: 'fn gasObstacle(p: vec3f) -> Solid { return Solid(length(p - user.ball.xyz) - user.ball.w, vec3f(0.0)); }',  // signed distance (m) + solid velocity
  resources: '@group(1) @binding(0) var tex: texture_3d<f32>;', binds: { tex },   // your own textures/buffers (group 1); sampler `smp` is linear-clamp
}
```
All are optional; function names are fixed. `p` is world space, at the cell centre. Also available: `sim.time`, `sim.dt`, `sim.step`, `sim.h`, `sim.origin`, `sim.n`, `sim.ambientK`, and the `noise`/`hash` chunks. Other chunks: put `#include <sdf>` on its own line in `common`. Voxel obstacles: sample a signed-distance texture in `gasObstacle`. Emit once with `if (sim.step == 0u)`. Assigning velocity sets it, adding `a * dt` accelerates it. Emitters thinner than about 4 cells alias.

If an obstacle uses `user` uniforms, call `sim.user.set(...)` then `sim.updateObstacle()` after construction (or use `dynamicObstacle: true` and set position **and** velocity before each `step`).

## VolumeRenderer
`new VolumeRenderer(gpu, { size, params, hooks, lightScale = 0.5, cones = 32 })`; `size` must equal the field's texture size (`sim.size`).

- `setLights([{ dir: [toward light], color }, { pos, color, radius }])`: up to 4. `dir` = directional, `color` is irradiance; `pos` = point, `color` is intensity (falls as 1/(r²+radius²)).
- `update(volume, { advance = 0, relight = true })`: once per rendered (sub-)frame, before `draw`. `advance` (seconds, normally `step.alpha * step.h`) carries the gas along its velocity between solver steps, for smooth slow motion and motion blur. `relight: false` reuses the previous light volumes.
- `draw({ view, target, depth, distance, clear = false })`: composites premultiplied over `target` (rgba16float). Occlusion: `depth` = a `depth32float` Tex rendered with `view`, or `distance` = an rgba16float Tex whose **alpha** is ray distance in metres (0 = nothing). With `clear: true` the target receives rgb = premultiplied radiance, a = 1 - transmittance.
- `params` (live), `user.set({...})`, `binds`, `wgsl({ group = 1, binding = 0 })`, `destroy()`.

Any other data source works too: `vol.update({ field, min, max, velocity?, open?, detail? })` with `field` an rgba16float 3D Tex (r density, g temperature K above ambient, b fuel, a extra).

| key | default | meaning |
|---|---|---|
| `extinction` | 20 | 1/m per unit density. Optical depth = extinction x density x metres: 1 is translucent, 5+ opaque |
| `albedo` | `[.9,.9,.9]` | soot 0.3-0.5, steam 0.99 |
| `g1`, `g2`, `lobe` | .65, -.2, .35 | dual Henyey-Greenstein; `lobe` = weight of g2 |
| `octaves`, `msA`, `msB`, `msC` | 3, .45, .4, .5 | multiple-scattering octaves of direct light (extinction, energy, anisotropy factors). 1 = strict single scattering |
| `indirect`, `bounces` | 1, 2 | gain and number of passes of the diffuse bounce solution (fire light, sky, light bleeding) |
| `shadowScale`, `shadowTint` | 1, `[1,1,1]` | multiplies shadow optical depth; per-channel (e.g. `[.8,1,1.3]` warms transmitted light) |
| `shadowDetail` | 0 | extra full-resolution shadow samples towards light 0 (1-3 crispens billows) |
| `skyTop`, `skyHorizon`, `skyBottom` | dim blue-grey | ambient radiance around the volume; match your background |
| `fire` | 0 | flame radiance at `fireRef` kelvin; 0 disables emission |
| `fireRef`, `ambientK` | 1800, 293 | absolute kelvin |
| `fireStart`, `fireFull` | 500, 1100 | emission fades in between these (K above ambient) |
| `fireOpacity`, `fireSoot` | 1, .5 | flame's own absorption 1/m; fraction of smoke extinction that glows |
| `fireChroma` | 1.2 | colour-temperature multiplier. 1 = true blackbody (deep red when cool), 1.3-1.5 = photographic orange |
| `cubic`, `sharpen` | true, 1 | tricubic B-spline over a pre-sharpened field; `false` = trilinear, cheaper |
| `stepScale`, `maxSteps` | .75, 900 | step length in voxels |
| `edgeFade` | 6 | voxels over which density fades at open faces |
| `detailErode`, `detailWarp`, `detailScale`, `detailContrast` | 0, 0, .3, .3 | noise that carves thin regions (0-1), displaces (m), feature size (m), density below which carving is strongest |

### Hooks
```js
hooks: {
  uniforms: { dust: 'f32' },                         // WGSL volUser.dust; JS vol.user.set({ dust: 1 })
  material: `fn volMaterial(p: vec3f, s: vec4f) -> Medium { var m = volDefaultMaterial(s);   // s = density, temperature, fuel, extra
               let d = s.w * volUser.dust; m.extinction += d; m.scatter += d * vec3f(0.6, 0.5, 0.4); return m; }`,
  sky: 'fn volSky(d: vec3f) -> vec3f { return vec3f(0.1); }',
  common: '', resources: '@group(2) @binding(0) var lut: texture_2d<f32>;', binds: { lut },
}   // struct Medium { scatter: vec3f, extinction: f32, emission: vec3f }   all per metre. Keep scatter <= extinction.
```
Empty-space skipping looks at density, temperature (when `fire > 0`) and, with a custom material, `extra`. A material that makes gas visible from fuel alone must also write some density.

### Use the volume inside your own shaders
```js
const scene = gpu.screen({ label: 'scene', code: `
  #include <view>
  ${vol.wgsl({ group: 1 })}
  @group(0) @binding(0) var<uniform> view: View;
  @fragment fn fs(in: FsIn) -> @location(0) vec4f { ... }` });
vol.update(sim.volume); scene.full({ view, ...vol.binds }, target);       // read vol.binds each frame, after update
```
- `volumeMarch(ro, rd, tMin, tMax, jitter) -> VolumeHit { radiance, transmittance, distance }`: reflections and refractions of the smoke. `rd` normalised, `jitter` in [0,1).
- `volumeShadow(p, lightIndex) -> vec3f`: transmittance from any world point to a light. Multiply your surface lighting by it.
- `volumeAmbient(p) -> vec3f`: mean radiance (fire, scattered light, sky) near p. Diffuse surface response is about `albedo * volumeAmbient(p + n * offset)`.
- `volSampleField(p) -> vec4f`: the final field.

It already includes `noise`, `color`, `phase` and uses bindings 0-10 of its group, all named `vol*`. Compute shaders can use it as well.

## Multigrid
`const mg = new Multigrid(gpu, { size, levels?, omega = 1.12 })` solves `sum over faces w_f (p_n - p_c) = rhs`. Fill `mg.weights` (rgba8unorm, size+1: xyz = open fraction of the low x/y/z face, a = 1 for fluid cells) and `mg.rhs` (r32float), then `mg.coarsen()` (after weights change), `mg.solve({ cycles, pre, post, coarse })`, read `mg.p`. `removeMean()` before solving when no domain face is open. `clear()`, `await residual()`, `destroy()`. Sizes should be divisible by a power of two.

## How it works
Staggered velocities (Harlow and Welch 1965) in one rgba16float texture. Each step:
1. Advect scalars and velocity: RK2 characteristics, MacCormack correction clamped to the source stencil (Selle, Fedkiw, Kim, Liu, Rossignac 2008).
2. Combustion, emitter, cooling, buoyancy, vorticity confinement (Fedkiw, Stam, Jensen 2001), curl noise (Bridson, Hourihan, Nordenstam 2007), user forces. Burning adds a divergence source (Feldman, O'Brien, Arikan 2003), and the same term dilutes density.
3. Pressure projection by warm-started multigrid V-cycles with red-black Gauss-Seidel. Obstacles use fractional open face areas (Batty, Bertails, Bridson 2007), so curved solids are not staircases.

Rendering: the field is advanced, pre-sharpened and faded into a render volume. A half-resolution volume stores optical depth to each light. A quarter-resolution volume stores mean radiance, gathered by voxel cone tracing (after Crassin et al. 2011) through emission + in-scattering; every extra pass adds one bounce. The march uses tricubic reconstruction from 8 fetches (Sigg and Hadwiger 2005), analytic per-step integration (Hillaire 2015), scattering octaves (Wrenninge, Kulla, Lundqvist 2013) and skips empty 8³ blocks. Detail noise rides on two advected coordinate fields that are regenerated alternately (Neyret 2003).

Art-directed rather than physical: confinement, curl turbulence, scattering octaves, `fireChroma`, detail noise, `shadowScale`/`shadowTint`.

## Measured (Radeon RX 9070 XT, Chrome, GPU shared with other jobs, so treat times as indicative)
| grid | solver step (2 cycles, detail, turbulence) | solver memory |
|---|---|---|
| 96x128x96 | 3 ms | 74 MiB |
| 128x192x128 | 4-5 ms | 197 MiB |
| 192x256x192 | 8-16 ms | 591 MiB |
| 256x384x256 | 22-43 ms | 1577 MiB |

Renderer `update` 4-8 ms and 1080p `draw` 5-13 ms for 128³ to 256³. Demo at 1080p, 12 sub-frames: blast 0.3-0.4 s per frame when the GPU was quiet (2.3 s under load), plume 0.8-1.1 s, sweep 0.6 s.

- Multigrid, 128x192x128 with a sphere: residual falls about 7x per V-cycle in a closed box, about 5x with an open top after the first cycle (that first cold cycle does not reduce it).
- Divergence after projection, buoyant blob at 3 m/s, h = 3 cm: rms 5e-3 1/s, max 0.1 1/s (u/h is about 100 1/s). During the first 0.1 s of a violent ignition it reaches rms 0.8, max 16 1/s at 2 cycles.
- Beer-Lambert: 0.0498 vs 0.0498. Single scattering: 0.03963 vs 0.03978 analytic.
- White furnace (ideal 1, centre ray): optical depth 1.4 gives 0.87 at 2 bounces, 0.999 at 8; depth 5.6 gives 0.38, 0.84, 0.99 at 2, 8, 40; depth 17 gives 0.25, 0.53, 0.91. Bright dense clouds need many bounces (each is a cheap low-resolution pass) or a higher `indirect`.
- The same shot rendered twice was byte-identical.

## Limits
- Size the box so gas does not press against an open side: `edgeFade` softens the boundary but a large cloud there still shows a straight edge.
- **Mass is not conserved exactly.** Semi-Lagrangian transport is not conservative: in a closed box, total density wandered between 0.95 and 1.19 of the start over 3 s (0.97-1.05 with `maccormack: 0`). Do not use it where the amount of gas matters.
- Obstacles are no-slip in effect, because solid velocity is interpolated near surfaces. Solids thinner than about 2 cells leak.
- Fast objects or jets should move less than about 5 cells per step; reduce dt rather than raising `cycles`.
- `step` does not submit. In pre-rolls call `await gpu.sync()` every few steps, and `gpu.flush()` between steps of grids above about 10 M cells.
- Hardware filtering has 8-bit weights, so motion below roughly 1/256 cell per step stalls.
- View transmittance is grey; only shadows can be tinted. One box per renderer; overlapping volumes composite in draw order.
- Under fast motion with few sub-frames, silhouettes show discrete steps. Use 12 or more.
