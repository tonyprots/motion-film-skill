# 53 Flood
A wall of water bursts through the portal of a sunlit stone hall, engulfs a red chair and breaks around the columns, lit from the side by low sun through the windows. A second shot watches the water explode around one column in extreme slow motion. The interesting part is what sits on top of the liquid solver: white water that resolves into fine foam when far away and into refracting drops when close, sun that is marched through water, foam and architecture, and stone that remembers where it got wet.

**Run it**: `npm run dev`, then open `/effects/53-flood/`. **Render it**: `node tools/render.mjs 53 video`.

## How it works
1. **Water.** `lib/liquid` solves the incompressible Euler equations with an APIC/FLIP particle-grid method (Zhu and Bridson 2005, *Animating Sand as a Fluid*; Jiang et al. 2015, *The Affine Particle-In-Cell Method*). The hall is a signed distance function used as the solid boundary. Hero cells are 6 cm, impact cells 3.2 cm.
2. **White water** (`spray.js`). Particles are born where air is trapped, at wave crests and where kinetic energy is high, following Ihmsen et al. 2012, *Unified Spray, Foam and Bubbles for Particle-Based Fluids*. Births are strung along short strands so torn water reads as ligaments. Spray flies ballistically with drag, foam rides the surface, bubbles rise. Fast spray also feeds a drifting mist field, and every solver cell keeps a wetness value that darkens and polishes the stone.
3. **Light.** A coarse volume stores the optical depth towards the sun through water and foam, plus sky occlusion. Dense foam also shades itself from the sky (`occlusion`), which gives the white water its shape. The hall's sun visibility is analytic (portal, windows, mullions). Shafts are single scattering marched through haze and mist.
4. **Surface.** Rays refract and reflect through several water interfaces with Beer-Lambert absorption. Aeration inside the water is scattering driven by the foam particles, broken up by flow-carried noise.
5. **Spray.** Sprites use weighted, order-independent blending. While a particle is small on screen it takes a new position in its cluster every sub-frame, so 16 sub-frames average into fine foam. As a free drop grows on screen the cluster closes into one refracting lens; close to a water surface it is shaded as a small bead instead, because the lens does not see the water behind it. Foam riding on the water never grows beyond a few pixels (`froth`), so it stays froth instead of flat discs.
6. **Chair** (`floater.js`). A rigid body made of boxes with buoyancy, drag and wall contact. The water pushes it; it does not push back.

**Physical:** water motion, spray ballistics, refraction, Fresnel, absorption, sun visibility. **Art-directed:** a different sun direction for each shot, the inflow and its gusts, spray birth rates, foam brightness (an approximation of multiple scattering), mist, sub-grid ripples, extra glow near the portal, and the time ramps.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `spray.js` | White water, mist field, wetness memory | Yes, with any `lib/liquid` `Liquid` |
| `flood-renderer.js` | Water, foam, light volume, mist and spray rendering | Yes, with `Liquid`, `LiquidSurface`, `Spray` and five WGSL scene functions |
| `floater.js` | One-way coupled rigid prop | Yes, with `Liquid` |
| `hall.js` | Hall geometry, materials, analytic sun | Yes, as WGSL; needs the hooks `hallWet`, `hallWater`, `hallWaterAmb` |
| `effect.js` | Shots, parameters, wiring | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `foam` | Aeration of the water | 0 to 3 | 0 is clear green water; 3 is dense and can go dark in shade |
| `mist` | Drifting mist | 0 to 3 | Look only |
| `haze` | Dust in the air | 0 to 0.06 | Stronger shafts, lower contrast |
| `points` | Spray opacity | 0 to 1 | 0 hides spray |
| `size` | Drop size | 0.4 to 2.5 | Large values cost overdraw and look coarse |
| `speed` | Inflow speed multiplier (hero only) | 0.5 to 1.4 | Restarts the simulation |
| `turbidity` | Scattering inside the water | 0.2 to 4 | Clear to milky |

## Use it in your own project
From a file in this folder; adjust the import paths elsewhere.
```js
import { Liquid, LiquidSurface } from '../../lib/liquid/index.js';
import { Spray } from './spray.js';
import { FloodRenderer } from './flood-renderer.js';

// Your world, in WGSL: here an open floor under a plain sky.
const scene = /* wgsl */`
fn floodSky(d: vec3f) -> vec3f { return mix(vec3f(1.6, 1.7, 1.8), vec3f(0.4, 0.8, 1.8), max(d.y, 0.0)); }
fn floodSun(p: vec3f) -> f32 { return 1.0; }
fn floodAmbient(p: vec3f) -> vec3f { return vec3f(1.2, 1.4, 1.7); }
fn floodScene(o: vec3f, d: vec3f, tmax: f32, lod: i32) -> FloodHit {
  let t = -o.y / d.y; if (d.y >= 0.0 || t < 0.0 || t > tmax) { return FloodHit(-1.0, vec3f(0.0)); }
  let p = o + d * t; let light = rn.sunColor * rn.sunDir.y * waterTrans(lightAt(p + vec3f(0.0, 0.02, 0.0)));
  return FloodHit(t, vec3f(0.35) * (light / PI + floodAmbient(p)));
}
fn floodGloss(o: vec3f, d: vec3f, t: f32) -> vec4f { return vec4f(0.0); }`;

export async function createFlood(gpu) {
  const liquid = new Liquid(gpu, { min: [-2, 0, -2], max: [4, 3, 2], cell: 0.06, capacity: 1.5e6, dt: 1 / 150, open: { yMax: true, xMax: true } });
  liquid.fill({ wgsl: 'fn fillSDF(p: vec3f) -> f32 { return max(p.x + 0.8, p.y - 2.0); }', velocity: [3, 0, 0] });
  const surface = new LiquidSurface(gpu, liquid, { scale: 2 });
  const spray = new Spray(gpu, liquid, { capacity: 1e6 });
  const water = new FloodRenderer(gpu, { liquid, surface, spray, scene });
  water.set({ sunDir: [-0.5, 0.7, -0.5], haze: 0 });
  return {
    update(dt) { liquid.advance(dt, () => spray.step()); },
    // target: an rgba16float texture; view: the `view` uniforms of core/ (camera matrices, resolution, sub-frame).
    render(target, view, sub = 0) { surface.build(); water.prepare({ sub }); water.render({ target, view }); },
    destroy() { water.destroy(); surface.destroy(); spray.destroy(); liquid.destroy(); },
  };
}
```

## Performance
Radeon RX 9070 XT, from the render tool, simulation included. The GPU was shared with other jobs, and identical frames varied several-fold, so treat the low ends as the effect's cost.

| Quality | Size | Sub-frames | Hero, ms/frame | Impact, ms/frame |
|---|---|---|---|---|
| high | 640x360 | 2 | 73 | 69 |
| cinematic | 1920x1080 | 16 | 688 to 1228; up to 4595 under load | 653 to 1323; up to 4696 under load |

GPU memory requested by the effect: about 2.8 GB (hero) and 3.1 GB (impact) at cinematic, 0.43 GB for the hero at preview.

Turn down first: `spray` capacity, then `cell` (cost grows with the inverse cube), then `subframes`. With few sub-frames the foam becomes visibly grainy.

## Limits and ideas
- Sheets thinner than a cell tear into drops; the solver has no thin-film model, so the hero wave is more broken up than real water at that scale.
- Late in the hero the foreground foam lies in shade and is rather even in tone, and at cinematic quality the chair is swallowed after about 2.5 s.
- Sunlit foam patches have hard window-shaped edges, and in the hero around 1.4 s they can look slightly rock-like.
- Impact drops in front of the brightest water look dark, because their lens shading refracts the hall but not the water.
- At preview the foam is grainy and the water looks greener than at cinematic.
- With `foam` and `turbidity` both at maximum, shaded water turns nearly black.
- Drops do not cast individual shadows. The chair does not displace water.
- The amount of white water is matched between qualities, but the detailed motion differs because the cell size does.
