# 57 Smoke Around a Sphere
A chrome sphere stands on a strut in a wind tunnel. Threads of smoke arrive in three concentric sheets, part on its nose, wrap it, let go at the shoulders and roll up into vortices. The smoke is not stored as density: the solver carries, for every parcel of air, the place and time it entered the tunnel, and the sheets are drawn from those coordinates. They stay finer than the simulation grid however far the flow stretches them.

**Run it**: `npm run dev`, then open `/effects/57-smoke-sphere/`. **Render it**: `node tools/render.mjs 57 video`.

Shots: `hero` (side view, the whole wake, 4.6 s at 0.32x speed) and `upstream` (from the smoke rake, close on the mirror, 4.4 s at 0.3x).

## How it works
1. **Flow.** `lib/fluid3d` solves the incompressible Euler equations on a staggered grid with a multigrid projection. The sphere uses fractional cell faces; inlet and outlet are open, the other four sides are free-slip walls. Velocity advection is first-order by default, whose numerical diffusion acts as viscosity: the wake sheds large coherent rolls instead of fine turbulence. `viscosity: 0` switches the MacCormack correction back on.
2. **Excitation.** A weak periodic force in a thin shell at the shoulder (4.5 Hz, slightly skewed around the axis, plus a slow sideways part near the natural shedding frequency) makes the shear layer roll up regularly. Experimenters do the same with a loudspeaker.
3. **Labels.** The scalars hold coverage `c` and `c * (y0, z0, t0)`: inlet position and entry time. Multiplying by `c` lets the labels be recovered by division next to the solid and at the edge of the stream tube, where interpolation mixes in empty cells.
4. **Sheets.** Extinction is a function of the labels: tubes at `r0 = (k + 1/2) * spacing`, each divided into threads by angle. The function is prefiltered: its line width is widened by the label gradient per voxel, `w' = sqrt(w^2 + (0.45 |grad r0| h)^2)`, and its height is lowered by `w / w'`. Unresolved folds therefore fade to their mean instead of aliasing.
5. **Clearing.** Parcels that arrive much later than the free stream would have carried them have been caught in the recirculation. Their smoke fades with that delay, so the bubble behind the sphere stays transparent and fresh sheets stay legible.
6. **Light.** A softbox above and behind (point light with volumetric shadow and multiple scattering) and one amber lamp downstream. The sphere, floor and strut are ray traced; mirror rays march the smoke again and see the honeycomb flow straightener, the softbox and one further bounce.

**Physical**: the flow, transport, scattering, mirror reflections. **Art-directed**: numerical viscosity instead of a chosen Reynolds number, the excitation, clearing by delay, thinner smoke on the camera side (`front`), extra shadow density, the lamp being invisible to the lens and visible in the mirror.

References: Fedkiw, Stam, Jensen, *Visual Simulation of Smoke* (2001); Selle, Fedkiw, Kim, Liu, Rossignac, *An Unconditionally Stable MacCormack Method* (2008); Batty, Bertails, Bridson, *A Fast Variational Framework for Accurate Solid-Fluid Coupling* (2007). For the look: Van Dyke, *An Album of Fluid Motion* (1982).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `tunnel.js` | wind tunnel solver that transports inlet coordinates around any signed-distance obstacle | yes (`lib/fluid3d`, `core`) |
| `sheets.js` | prefiltered smoke sheets and threads from those coordinates | yes (`tunnel.js`, `lib/fluid3d`, `core`) |
| `scene.js` | room, chrome sphere, reflections | no |
| `effect.js` | parameters, lights, shots | no |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `density` | smoke opacity | 0.1-3 | look only |
| `speed` | wind, m/s | 0.3-1.6 | restarts; also moves the ratio between excitation and natural shedding |
| `gust` | noise in the incoming flow | 0-0.2 | restarts |
| `spacing` | distance between sheets, mm | 8-40 | look only |
| `thickness` | sheet thickness as a fraction of the spacing | 0.03-0.4 | look only; below the grid limit it only gets fainter |
| `strands`, `strandDepth` | threads per sheet, their contrast | 4-90, 0-1 | 0 contrast gives continuous sheets |
| `front` | smoke on the camera side | 0-1 | 1 hides the sphere |
| `linger` | clearing time in the wake, s | 0.1-3 | high values fill the bubble with haze |
| `excite`, `exciteHz` | forcing at the shoulder | 0-10 m/s2, 1-14 Hz | lower frequency gives larger rolls |
| `viscosity` | 1 = smooth rolls, 0 = fine turbulence | 0-1 | restarts |
| `lamp` | amber lamp brightness | 0-3 | look only |

## Use it in your own project
```js
import { FixedStep } from '../../core/runner.js';
import { Tunnel } from '../57-smoke-sphere/tunnel.js';
import { SheetRenderer } from '../57-smoke-sphere/sheets.js';

async create({ gpu, view }) {
  const size = [256, 112, 112], voxel = 0.6 / 112, H = 1 / 120;
  const tunnel = new Tunnel(gpu, { size, voxel, inlet: -0.4, floor: -0.3, speed: 1, seedRadius: 0.09,
    obstacle: 'let q = abs(p) - vec3f(0.06); return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - 0.01;' });   // a rounded cube
  const sheets = new SheetRenderer(gpu, { size: tunnel.size, params: { extinction: 85, albedo: [0.98, 0.98, 0.98], g1: 0.72 } });
  sheets.vol.setLights([{ dir: [0.2, 0.6, -0.7], color: [9, 11, 14] }]);
  const step = new FixedStep(H);
  return {
    update({ dt }) { for (let n = step.steps(dt); n--;) tunnel.step(H); },
    render({ target }) {
      gpu.pass(target, { clear: [0.002, 0.003, 0.006, 1] }).end();   // your scene goes here
      sheets.set({ spacing: 0.021, thickness: 0.045, count: 3, strands: 44, strandDepth: 0.85, front: 1, speed: 1, now: tunnel.sim.time + step.alpha * H + 2, linger: 0.45 });
      sheets.vol.update(tunnel.volume, { advance: step.alpha * H });
      sheets.vol.draw({ view, target });
    },
    dispose() { tunnel.destroy(); sheets.destroy(); },
  };
}
```
The stream tube must stay inside a radius of 0.16 m (`LABEL_BIAS`); change that constant for larger tunnels.

## Performance
Measured with the render tool on a Radeon RX 9070 XT that was shared with other jobs.

| Quality | Output | Grid | Sub-frames | ms/frame |
|---|---|---|---|---|
| preview | 1280x720 | 192x80x80 | 1 | 34 |
| high | 1920x1080 | 448x192x192 | 4 | 233 |
| cinematic, `hero` | 1920x1080 | 448x192x192 | 16 | 530-850 |
| cinematic, `upstream` | 1920x1080 | 448x192x192 | 16 | 760-1030 |

Pre-roll is 720-840 solver steps, about 10-25 s. GPU memory is about 1.2 GB at the cinematic grid (estimated from texture sizes), 0.1 GB in preview. Turn down first: sub-frames, then `grid` (cost and memory scale with the cell count; sheets get softer), then `stepScale`. Preview uses one sample per pixel and trilinear sampling, so it shows some grain that the other qualities do not.

## Limits and ideas
- Features below about one voxel (3.1 mm) are averaged. Where the wake has mixed the labels thoroughly the pattern turns into soft veils.
- There is no real viscosity, so the Reynolds number is not a control. The strut is not in the simulation.
- The mirror shows the smoke correctly, but smoke casts no caustics and the chrome throws no light on it.
- The excitation keeps the shedding regular; over much longer takes its rhythm would become noticeable.
- Other label patterns are one function away: a flat rake, a checkerboard, text dissolving in the wake.
