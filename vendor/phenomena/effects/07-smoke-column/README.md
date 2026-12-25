# 07 Rising Smoke
A thread of incense smoke rises as a smooth ribbon, wavers, then rolls up into mushrooms and folded veils, lit from the left by a teal lamp and from the right by a violet one. The air is a real 3D fluid simulation at true scale (a 46 cm tall box of air, 1.6 mm cells). The smoke is not a volume or a particle cloud: it is a set of very thin sheets, released from the ember and folded by the flow, which is what gives real smoke photographs their crisp edges and glassy veils.

**Run it**: `npm run dev`, then open `/effects/07-smoke-column/`. **Render it**: `node tools/render.mjs 07 video`.

Shots: `hero` (5 s, side view: ribbon to mushrooms, the camera drifts round and climbs with the plume) and `crown` (5 s, looking straight down into the smoke as it rises towards the lens).

## How it works
1. **Air.** `lib/fluid3d` solves the incompressible Navier-Stokes equations with buoyancy `g T/(T+T0)` on a staggered grid at 120 steps per second. The ember is a small hot ellipsoid. Two terms are added through the solver's hooks: molecular viscosity `nu ∇²u` and heat conduction `nu/0.71 ∇²T` (explicit, stable because `nu dt/h² ≈ 0.12`). They matter more than anything else here: at real air viscosity a plume this small stays laminar for some 10 cm and then breaks into large curls; without them it is a fuzzy turbulent jet.
2. **Smoke sheets.** `smoke-sheets.js` releases six rows of points per step from two nested closed curves and carries them with a fourth-order Runge-Kutta step. Neighbouring points form a mesh: a streak surface (von Funck, Weinkauf, Theisel, Seidel, *Smoke Surfaces*, 2008). Each mesh cell keeps the mass it was born with, so its optical depth is `mass / projected area = m / |N·v|`, where N is the unnormalised cross product of the mesh tangents. Stretched smoke thins out; folds and edge-on sheets become bright lines. The projected area is limited by a finite sheet thickness.
3. **Light.** Every point deposits its mass in a 64x120x64 grid, which is marched towards the three lamps to give self-shadowing. Scattering is Henyey-Greenstein.
4. **Compositing.** Sheets are added in any order into `[radiance·w, w]` and `[optical depth]`, with w favouring nearer sheets, then resolved as `radiance · (1 - exp(-tau))`. No sorting.

**Physical**: buoyancy, viscosity, conduction, mass conservation along the sheets, scattering and shadows. **Art-directed**: a gentle curl-noise draught and a pulsing ember trigger the instability; the shadow density is raised; `sculpt` tints each sheet by the side it faces, a stand-in for multiple scattering inside dense smoke; time runs at about half speed.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `smoke-sheets.js` | Streak-surface smoke: release, advection, shadows, drawing | Yes: needs `core/gpu.js`, `core/wgsl` and any staggered velocity texture |
| `studio.js` | Set: wall, stone table, bowl, incense stick; final composite | Needs `SmokeSheets.resolve` |
| `effect.js` | Air simulation settings, lamps, cameras, parameters | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `density` | Amount of smoke | 0.1-5 | Opacity and self-shadowing |
| `streaks` | Uneven release around the ember | 0-1 | Fine lines along the ribbon |
| `heat` | Ember temperature above ambient, K | 40-500 | Rise speed, earlier break-up |
| `puffing` | Pulsing of the heat | 0-1 | Seeds the rings that become mushrooms |
| `draught` | Random room air movement | 0-4 | 0 = nearly straight column |
| `lean` | Steady side wind (restarts) | -3-3 | Tilts the column |
| `viscosity` | Kinematic viscosity, 1e-5 m²/s | 0-6 | Low = turbulent, high = silky |
| `sculpt` | Colour separation of the two sides | 0-1 | 0 = physical single scattering |
| `teal`, `violet`, `rim` | Lamp strengths | 0-3 | Light only |

None of them changes the cost noticeably.

## Use it in your own project
```js
import { GasSolver } from '../../lib/fluid3d/index.js';
import { SmokeSheets } from '../07-smoke-column/smoke-sheets.js';

const gas = new GasSolver(gpu, { size: [96, 192, 96], voxel: 0.0024, open: true, params: { vorticity: 0, drag: 0.8 }, hooks: {
  emitter: 'fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { (*g).temperature = max((*g).temperature, 200.0 * smoothstep(0.012, 0.006, length(p - vec3f(0.0, 0.03, 0.0)))); }' } });
const smoke = new SmokeSheets(gpu, { cols: 512, rows: 1200, perStep: 4, loops: 1, box: { min: gas.min, max: gas.max },
  source: 'fn releasePoint(a: f32, k: u32, t: f32) -> vec3f { let w = 6.2831853 * a; return vec3f(0.006 * cos(w), 0.03, 0.002 * sin(w)); }' });
smoke.params.mass = 0.0026;
const acc = gpu.texture({ size: [width, height], format: 'rgba16float' }), tau = gpu.texture({ size: [width, height], format: 'r16float' });
const show = gpu.screen({ code: `${SmokeSheets.resolve}
  @group(0) @binding(0) var acc: texture_2d<f32>; @group(0) @binding(1) var tau: texture_2d<f32>;
  @fragment fn fs(in: FsIn) -> @location(0) vec4f { let p = vec2i(in.pos.xy); let s = resolveSheets(textureLoad(acc, p, 0), textureLoad(tau, p, 0).x); return vec4f(vec3f(0.01) * s.a + s.rgb, 1.0); }` });

// each fixed step
gas.step(1 / 120); smoke.step(1 / 120, gas.volume, gas.h);
// each frame; alpha = how far the render time is between the last two steps
smoke.shade(alpha, [{ pos: [-0.7, 0.4, 0], color: [1, 10, 11] }, { pos: [0.7, 0.4, 0], color: [9, 3, 26] }]);
smoke.draw(view, [acc, tau]); show.full({ acc, tau }, target);
```
This runs as is, but its air has no viscosity or draught, so the jet looks rougher than the film; copy `gasEmit` and `gasForce` from `effect.js` for the smooth ribbon and large curls.

With another solver, pass `{ velocity, min, size }` as the volume: `velocity` is an rgba16float 3D texture of `size + 1` texels, x/y/z stored on the low faces of each cell, in m/s.

## Performance
Radeon RX 9070 XT, render tool, GPU shared with other jobs, so times vary.

| Quality | Air grid | Sheets | Size, sub-frames | ms/frame |
|---|---|---|---|---|
| preview | 112x176x96 | 1.2 M points | 1280x720, 1 | 13 |
| high | 192x288x160 | 2.8 M points | 1920x1080, 4 | 61 |
| cinematic | 192x288x160 | 3.7 M points | 1920x1080, 16, smoke at 2x | hero 170-390, crown 190-650 |

GPU memory (estimated from buffer sizes): about 0.85 GB cinematic, 0.2 GB preview. Pre-roll is 2-5 s. Turn down first: `ss` (smoke supersampling), then `cols`, then the grid.

## Limits and ideas
- Sheets are cut where the flow tears neighbouring points more than about 1 cm apart, and are dropped after 2.5 s, so very old or very turbulent smoke thins out faster than real haze. Adding a faint volume for the lost mass would fix this.
- At `viscosity` 0 with strong draught the folds get finer than the mesh and look ragged.
- Depth of field comes from 16 camera positions, so only small apertures look smooth.
- The image depends on the air grid: preview and cinematic show similar but not identical curls.
- The box is finite; smoke fades over the last 3 cm at its sides and top.
