# 06 Fireball
A fuel-air explosion in a container terminal at dusk. The gas is really burning: a 3D solver transports fuel, heat and soot, combustion pushes the gas apart, and buoyancy and small eddies fold it into boiling lobes. The fire then lights everything else: every container wall, the wet asphalt and the mist read their light from the simulated volume.

**Run it**: `npm run dev`, then open `/effects/06-fireball/`. **Render it**: `node tools/render.mjs 06 video`. Shots: `hero` (the blast, ramping from full speed to 0.14x) and `inside` (the burning surface at 0.04x).

## How it works
**Gas** (`lib/fluid3d`): MacCormack advection on a staggered grid, multigrid pressure projection. Burning fuel adds heat, soot and a divergence source (Feldman, O'Brien, Arikan, *Animating Suspended Particle Explosions*, 2003). `fireball.js` adds, through the solver's hooks:
- *Charge*: seven unequal fuel pockets released within 0.16 s and thrown outwards, with noise in shape, fuel and heat so that instabilities have something to grow from.
- *Skin cooling*: an optically thick cloud radiates from its surface only. Gas whose neighbours at 0.28 m are colder loses heat at `skin * (1.15 - Tmean / T)`; interior gas does not. This makes the dark soot folds with bright crevices.
- *Eddies*: two octaves of curl-noise acceleration (0.75 m and 0.36 m) in hot gas, between the solver's 1.6 m turbulence and the grid scale.
- *Ground shock*: a ring that travels at 26 m/s and lifts pale spray. *Fragments*: ten ballistic bodies with drag that leave burning trails.

**Picture**: `VolumeRenderer` marches the field with blackbody emission (radiance follows T^4), soot absorption, dual-lobe scattering and three diffuse bounces. Detail below the grid is noise carried by the flow and renewed every 0.35 s, before expansion can comb it into parallel lines.

**Fire as the light**: the renderer's mip-mapped source volume is read with cones (after Crassin et al., *Interactive Indirect Illumination Using Voxel Cone Tracing*, 2011). A compute pass measures the centre, spread and intensity of the burning gas each frame. Surfaces integrate four stratified cones over that solid angle, each with a ray-traced shadow test against the stacks. Glossy paint and damp asphalt use one wider cone; puddles march the full volume. The glow in the mist is the closed-form integral of a point source along the view ray.

**Slow motion**: one solver step lasts exactly one 30 fps frame once the camera has slowed down, and the gas is advected along its velocity for the sub-frames. With other step lengths the light pulsed by about 5% from frame to frame.

**Physical**: transport, expansion, buoyancy, T^4 emission, absorption, light transport from volume to surfaces. **Art-directed**: skin cooling is a local stand-in for radiative transfer; curl-noise eddies, vorticity confinement, flame colour multiplier (1.4), sub-grid noise, ember streaks, dimmed mist glow and the path of the flying container are chosen by eye. There is no true shock wave: the solver is incompressible.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `fireball.js` | `Fireball` (gas, look, light measurement), `charge()`, `Fireball.coneWgsl()` for lighting your own scene | yes: `core/`, `lib/fluid3d` |
| `embers.js` | `Embers`: glowing streaks and tumbling shards carried by the gas, seen through the smoke | yes, with `fireball.js` |
| `yard.js` | Ray-traced container terminal, wet asphalt, sky, fire lighting | needs a `Fireball`, `lib/env` |
| `effect.js` | Shots, parameters, composition | no |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `power` | charge size (rebuilds) | 0.6-1.3 | above 1.3 the cloud reaches the box sides |
| `fire` | flame radiance, also the light on the yard | 0-30 | exposure, no cost |
| `smoke` | soot extinction | 0.1-3 | low: transparent flame; high: black cloud, cheaper march |
| `skin` | surface cooling (rebuilds) | 0-12 | 0: uniform yellow wax; 4+: soot closes early |
| `turbulence` | large-scale stirring, m/s^2 | 0-40 | shape of the lobes |
| `dust` | ground shock (rebuilds) | 0-2 | height and density of the skirt |
| `embers` | ember brightness | 0-200 | |
| `wet` | water on the asphalt | 0-1.15 | more puddles, more full-volume reflections |
| `mist` | extinction of the air, 1/m | 0-0.02 | depth, glow |

## Use it in your own project
```js
import { FixedStep } from '../../core/runner.js';
import { Fireball } from '../../effects/06-fireball/fireball.js';
import { Embers } from '../../effects/06-fireball/embers.js';

export default { id: 'my-blast', shots: { main: { duration: 2, camera: () => ({ eye: [0, 3, 26], target: [0, 5, 0], fov: 42, near: 0.5 }) } },
  async create({ gpu, view, width, height }) {
    const fire = new Fireball(gpu, { size: [160, 144, 128], voxel: 0.17, seed: 4 });       // floor at y = 0, centred on x = z = 0
    const embers = new Embers(gpu, { fireball: fire, count: 2000 }), step = new FixedStep(1 / 120);
    const distance = gpu.texture({ size: [width, height], format: 'rgba16float' });        // alpha = ray distance of your scene, metres
    return {
      update({ dt }) { for (let n = step.steps(dt); n--;) { fire.step(step.h); embers.step(step.h); } },
      render({ target }) {
        const advance = step.alpha * step.h; fire.update(advance);
        gpu.pass(target, { clear: [0.01, 0.015, 0.03, 1] }).end(); gpu.pass(distance, { clear: [0, 0, 0, 1e4] }).end();   // your scene goes here
        fire.vol.draw({ view, target, distance }); embers.render({ view, target, distance, advance, streak: 0.007 });
      },
      dispose() { fire.destroy(); embers.destroy(); distance.destroy(); },
    };
  },
};
```
To light your own surfaces, put `${Fireball.coneWgsl(0, 4)}` in the shader, bind `...fire.coneBinds`, and call `fireCone(p, dir, tanHalf, tMax)` (rgb = radiance, a = transmittance). `yard.js` shows the full irradiance estimator.

## Performance
Measured with `tools/render.mjs` on a Radeon RX 9070 XT that other jobs were sharing, so treat the times as indicative (averages over about ten consecutive frames; one isolated frame, which includes shader warm-up, took up to 1.8 s).

| Quality | Grid (hero) | Resolution, sub-frames | ms/frame |
|---|---|---|---|
| preview | 112x112x96 | 1280x720, 1 | 21 |
| high | 208x192x176 | 1920x1080, 4 | 235-430 |
| cinematic | 256x224x208 | 1920x1080, 14 | hero 230-830, inside 380-600 |

GPU memory at cinematic is about 1 GB (estimated from texture sizes: 0.8 GB of it is the solver). Turn down `cells` first, then `subframes`, then `stepScale` up.

## Limits and ideas
- Finest real gas detail is about two voxels (22 cm in `hero`, 13 cm in `inside`); everything finer is noise. A larger `cells` sharpens the lobes at cubic cost.
- The flying container does not push the gas, and embers are not mirrored in puddles.
- The fire casts shadows from the stacks but not from shards.
- The light only stops pulsing exactly at 30 fps; for other rates change `fine.h` in the shot to `timeScale / fps`.
- Ideas: a second delayed charge, shock-driven condensation, a compressible first 50 ms.
