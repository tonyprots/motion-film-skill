# lib/raster: cinematic rasterised scenes

A physically based renderer for meshes, instanced meshes and GPU-generated geometry. It gives you soft shadows, ambient occlusion, glossy reflections, volumetric light and depth of field. It is built to run under the PHENOMENA host: every stochastic term is re-seeded per sub-frame, so averaging sub-frames converges.

Dependencies: `core/gpu.js`, `core/math.js`, `core/wgsl/`. See `demo/` ("Clockwork Spill") for a full scene and `test/` for the validation scenes.

```
node tools/render.mjs lib/raster/demo sheet --shot rise
node tools/render.mjs lib/raster/test still --shot furnace --t 0 --verbose     # prints measurements
```

## Quick start

```js
import { SceneRenderer, Environment, shapes } from '../../lib/raster/index.js';

async create({ gpu, view, width, height }) {
  const r = new SceneRenderer(gpu, { width, height, planar: { height: 0 } });          // glossy floor at y = 0
  r.setEnvironment(new Environment(gpu, { code: `
#include <studio>
fn env(d: vec3f) -> vec3f { return studioEnv(d) * 0.5; }` }));
  r.background = { color: [0.002, 0.002, 0.003] };
  r.lights = [{ type: 'spot', position: [6, 9, -12], target: [0, 0, 0], color: [0.8, 0.9, 1], intensity: 600, angle: 28, radius: 0.4 }];
  r.fog = { density: 0.01, falloff: 0.2 };                                             // or null

  const brass = r.material({ albedo: [0.88, 0.62, 0.3], metallic: 1, roughness: 0.25 });
  const floor = r.material({ albedo: [0.03, 0.03, 0.035], roughness: 0.12 });
  r.add({ mesh: shapes.plane({ size: [200, 200] }), material: floor, reflect: false }); // the mirror itself: reflect false
  r.add({ mesh: shapes.torus({ radius: 0.5, tube: 0.18 }), material: brass, instances: [
    { position: [0, 0.18, 0] }, { position: [2, 0.18, -1], rotation: [0, 0.38, 0, 0.92], scale: 1.4, color: [1, 0.8, 0.7] } ] });

  return {
    lens: 'global',                                                                    // let the host move the lens (DoF)
    render({ target, time, sub, camera }) { r.render({ view, target, time, sub, camera }); },
    dispose() { r.destroy(); },
  };
}
```

`target` must be an `rgba16float` texture of the renderer's size. Output is linear HDR.

## API

### `new SceneRenderer(gpu, { width, height, ...options })`
Options live in `r.opts` and can be changed between frames.

| option | default | meaning |
|---|---|---|
| `shadowSize` | 2048 | resolution of every shadow view |
| `blockerTaps`, `shadowTaps` | 10, 14 | PCSS samples per light, pixel and sub-frame |
| `shadowUpdate` | `'always'` | `'frame'`: only on sub-frame 0. `'manual'`: only when you set `r.shadowsDirty = true` (static scenes) |
| `ao`, `aoRadius`, `aoPower` | true, 0.5 m, 1 | GTAO. Radius in world units: match it to your scene |
| `aoSlices`, `aoSteps`, `aoMaxPixels` | 2, 5, 160 | AO quality; max radius in pixels at 1080p |
| `ssr`, `ssrSteps`, `ssrDistance`, `ssrThickness` | true, 40, 20 m, 0.25 m | screen-space reflections for everything not on the mirror plane. Scale distance and thickness to the scene |
| `planar` | null | `{ normal: [0,1,0], height: 0, tolerance: 0.03, scale: 1, steps: 20, fogSteps: 12 }`. Points within `tolerance` of the plane get true off-screen reflections at any roughness. `scale` is the mirrored image's resolution |
| `reflectionSamples` | 1 | rays per pixel and sub-frame |
| `reflectionMaxRoughness` | 0.6 | screen-space rays fade out above this; the environment takes over |
| `reflectionClamp` | 12 | max radiance per ray; raise for small bright emitters, lower if sparkles appear |
| `denoise` | 1 | edge-aware filter on AO and reflections, divided by sqrt(sub-frames). 0 = off |
| `lensFill`, `lensMaxPixels` | true, 28 | removes DoF ghosting; needs `camera` in `render()` |

Properties, all live: `r.lights` (array), `r.fog` (object or null), `r.background`, `r.envIntensity` (1), `r.envRotation` (radians about Y), `r.items`, `r.shadowsDirty`.

| method | |
|---|---|
| `r.mesh(geometry)` | Mesh, reusable between items |
| `r.material(options)` | Material |
| `r.add(item)` | live item |
| `r.remove(item)` | removes it and frees its buffers |
| `r.setEnvironment(env \| null)` | |
| `r.render({ view, target, time?, sub?, camera?, afterOpaque? })` | records everything into `gpu.enc`. `view` is `ctx.view`; `camera`, `sub` come from the host's render argument |
| `r.lighting` | `{ wgsl, bindings }` for your own shaders, see below |
| `r.destroy()` | frees everything it created, including items' meshes and materials. GPUBuffers and Environments you passed in stay yours |

Outputs after `render()`: `r.depth` (depth32float, standard 0..1), `r.normal` (rgba16float: world normal, roughness of the reflecting lobe), `r.ao` (bent normal, visibility; only written when `ao` is on).

### Geometry: `r.mesh({...})`

| field | |
|---|---|
| `positions`, `normals?`, `uvs?`, `indices?` | typed arrays, **or `GPUBuffer`s** written by compute. Vertices are pulled from storage buffers |
| `layout` | `'vec3'` (tight floats, default) or `'vec4'` (`array<vec4f>`, w ignored) for positions and normals. `uvs` are always 2 floats |
| `count` | index count (or vertex count when unindexed). Required for GPU buffers unless `indirect` |
| `indirect`, `indirectOffset` | GPUBuffer with draw args: 5 u32 when indexed, 4 when not |
| `flat` | per-face normals from derivatives; automatic when `normals` is missing |
| `fetch` | WGSL `fn fetchVertex(v: ptr<function, Vertex>)`: build vertices any way you like, no buffers needed |
| `radius` | bounding radius for culling; computed for CPU meshes |

Front faces are CCW. Do not use negative scales.

```js
// geometry from a compute pass: P and N are array<vec4f>
r.add({ mesh: { positions: P, normals: N, indices: new Uint32Array(idx), layout: 'vec4', count: idx.length }, material: { albedo: [0.7, 0.1, 0.05], doubleSided: true } });
// marching cubes style: unindexed triangles, count written by the GPU
r.add({ mesh: { positions: P, normals: N, layout: 'vec4', indirect: argsBuffer }, material });
// no buffers at all
r.add({ mesh: { count: 1200, fetch: `fn fetchVertex(v: ptr<function, Vertex>) { let i = (*v).index; /* write (*v).position, .normal, .uv */ }` }, material });
```
Dispatch your compute before calling `r.render()` in the same frame; ordering is then automatic.

### Items: `r.add({...})`

| field | default | |
|---|---|---|
| `mesh`, `material` | | objects from `r.mesh`/`r.material`, or plain option objects |
| `instances` | one identity | array of `{ position, rotation: [x,y,z,w], scale: n\|[x,y,z], color: [r,g,b,a?], data: [4], seed }`, a packed `Float32Array`, or a `GPUBuffer` |
| `count` | from data | instance count (needed when a GPUBuffer is larger than what you use, or with a `transform` hook) |
| `model` | identity | column-major mat4 applied after the instance transform |
| `tint`, `data` | white, 0 | multiplied with / added to the instance's |
| `castShadow`, `visible`, `reflect` | true | `reflect`: appears in the planar mirror |
| `cull` | auto | GPU frustum culling per view, on from 64 instances. Off with a `transform` hook, `indirect` draws, blended materials, or no `radius` |
| `bounds` | mesh radius | raise it if `deform` pushes vertices outside |

Live fields: `item.model, tint, data, count, visible, castShadow, reflect`. `item.setInstances(x, count?)` replaces instances every sub-frame if you want (motion blur follows).

Instance layout, 80 bytes (`INSTANCE_FLOATS` = 20), for compute shaders. Scale 0 hides an instance:
```wgsl
struct Instance { position: vec3f, seed: f32, rotation: vec4f, scale: vec3f, id: f32, tint: vec4f, data: vec4f }
```
`packInstances(list)` makes the Float32Array on the CPU.

### Materials: `r.material({...})`

Base fields, all settable live with `material.set({ roughness: 0.3 })`:
`albedo [.8,.8,.8]`, `roughness .5`, `metallic 0`, `emission [0,0,0]` (radiance), `ior 1.5`, `opacity 1`, `clearcoat 0`, `clearcoatRoughness .05`, `anisotropy 0` (-1..1, highlight stretches across the tangent when positive), `sheen [0,0,0]`, `sheenRoughness .4`, `translucency [0,0,0]`, `scatterDistance .05` (metres until transmitted light falls to 1/e).

Build-time options: `wgsl` (hooks), `uniforms: { name: 'f32' | ['f32', initial] }`, `declarations` + `bindings` (your own resources in **`@group(1)`, binding 1 and up**), `alphaTest` (cut-off, also cuts shadows), `blend: true` (premultiplied alpha: highlights stay bright; drawn last in insertion order, no shadows, not in the mirror), `doubleSided`, `cull` (`'back'`, `'front'`, `'none'`).

**Hooks.** Define any of these three functions in `wgsl`. `mat` holds base fields and your uniforms. `noise`, `color`, `hash`, `sampling` and `pbr` chunks are already included.

```js
const rock = r.material({
  uniforms: { wet: ['f32', 0.6] },
  wgsl: /* wgsl */`
fn deform(v: ptr<function, Vertex>) {                 // object space, before the instance transform
  (*v).position += (*v).normal * 0.05 * gnoise((*v).position * 3.0 + (*v).seed * 40.0);   // update .normal yourself if it matters
}
fn material(in: Frag, s: ptr<function, Surface>) {    // runs per pixel; s arrives filled from the base fields
  let n = gnoised(in.local * 9.0);                    // xyz gradient, w value
  (*s).albedo = mix(vec3f(0.05), vec3f(0.2, 0.17, 0.14), n.w * 0.5 + 0.5) * in.tint.rgb;
  (*s).normal = bumpNormal(in.normal, localToWorldDir(in, n.xyz) * 0.1 * detailFade(in.footprint, 0.1));
  applyWetness(s, mat.wet, 0.8, in.normal);
}` });
rock.set({ wet: 1 });
```
The third hook, `fn transform(v: ptr<function, Vertex>, I: Instance)`, replaces the instance transform: write `(*v).world`, `(*v).worldNormal`, and optionally `(*v).axis`. `item.model` still applies afterwards.

```wgsl
struct Vertex { position: vec3f, normal: vec3f, uv: vec2f, index: u32, instance: u32, world: vec3f, worldNormal: vec3f, tint: vec4f, data: vec4f, seed: f32, time: f32, axis: vec3f }
struct Frag { world: vec3f, normal: vec3f, local: vec3f, localNormal: vec3f, uv: vec2f, tint: vec4f, data: vec4f, instance: u32, axis: vec3f /* object +Y in world */, viewDir: vec3f /* to eye */, front: bool, pixel: vec2f, footprint: f32 /* metres per pixel */, time: f32 }
struct Surface { albedo: vec3f, metallic: f32, normal: vec3f, roughness: f32, emission: vec3f, opacity: f32, sheen: vec3f, sheenRoughness: f32, translucency: vec3f, scatterDistance: f32, clearcoat: f32, clearcoatRoughness: f32, coatNormal: vec3f, anisotropy: f32, tangent: vec3f, ior: f32, occlusion: f32 }
```
Helpers in every hook:
- `bumpNormal(n, worldGradient)`: tilt a normal by a height gradient (metres per metre).
- `detailFade(footprint, wavelength)`: 1 when resolved, 0 when it would alias. Multiply fine detail by it.
- `applyWetness(s, w, porosity, flatNormal)`: `w` 0 dry, 0.5 damp, 1 standing water.
- `localToWorldDir(in, d)`: object to world direction (fragment only, default instancing only).
- `quatRotate(q, v)`, `quatAxis(axis, angle)`, `quatMul(a, b)`.
- `cam.mainEye`: the real camera position in every pass (`cam.eye` is the light in shadow passes, the mirrored eye in the mirror).

Names already taken at module scope: `cam obj mat lights instances visibleIds shadowMap shadowSmp aoTex vPos vNrm vUv envSpecular envIrradiance dfgTex envSmp linSmp`, functions `shade*`, `shadow*`, `light*`, `env*`, `dfg`. Do not redeclare or shadow them.

### Lights: `r.lights = [...]`
Up to 16 lights and 24 shadow views (spot and directional use 1, point uses 6). Extra ones cast no shadow.

| field | types | default | |
|---|---|---|---|
| `type` | all | | `'directional'`, `'spot'`, `'point'` |
| `color`, `intensity` | all | white, 1 | spot/point: irradiance = intensity / distance². Directional: irradiance. A white wall facing it gets radiance = irradiance / pi |
| `position`, `target` or `direction` | | | `direction` is the way light travels |
| `angle`, `penumbra` | spot | 30, 0.3 | half-angle in degrees; soft fraction of the cone |
| `radius` | spot, point | 0.1 | source size in metres: drives penumbra width and highlight size |
| `angularRadius` | directional | 0.27 | degrees |
| `range` | spot, point | infinite | smooth cut-off distance |
| `shadow`, `near`, `far` | all | true, 0.1, range or 100 | keep `near` as large as you can for precision |
| `shadowCenter`, `shadowExtent`, `shadowDepth` | directional | origin, 10, 4 x extent | half-width and depth of the box that receives shadows; snapped to texels |
| `maxBlur` | all | 6 x radius, or 0.08 x extent | cap on penumbra radius in metres |
| `volumetric` | all | 1 | gain in the fog; 0 skips it |

### Environment
```js
const env = new Environment(gpu, { code: 'fn env(d: vec3f) -> vec3f { return vec3f(0.1); }', width: 1024, samples: 256 });
const env2 = new Environment(gpu, { texture: equirectTex });       // rgba16float, layout from docs/AUTHORING.md
env.update();                                                      // re-filter after changing your own `bindings`
```
`code` may `#include` chunks and declare its own `@group(0)` bindings, passed as `bindings`. Members: `specular` (GGX mips, lod = roughness x (`mips` - 1)), `irradiance` (E / pi), `dfg`. Call `env.destroy()` yourself.

### Background
`r.background = { color: [r,g,b], env: 0..1, blur: 0..1 }` or `{ wgsl: 'fn background(d: vec3f) -> vec3f { ... }', bindings }`. Reflections always see the environment, not the background: match them near the horizon or a glossy floor shows a seam.

### Fog: `r.fog = {...}`
`density` .02 (scattering per metre), `color`, `height` 0 and `falloff` .3 (exponential above `height`), `g` .6 (forward scattering), `ambient` 1 (environment light), `glow` [0,0,0], `absorb` 0 (absorption relative to scattering), `maxDistance` 80, `maxLight` 200, `steps` 24, `scale` .5 (buffer resolution), `wgsl`: `fn fogDensity(p: vec3f, time: f32) -> f32` multiplier (noise and hash included). Lights with shadows make shafts. Fog also appears in planar reflections.

### Compositing your own passes
```js
r.render({ view, target, time, sub, camera, afterOpaque: ({ target, depth, normal, renderer }) => {
  const p = gpu.pass(target, { load: true, depth, depthLoad: true });                    // hardware depth test
  sparks.draw(p, { view, ...renderer.lighting.bindings }, 3, n); p.end();
} });
```
`afterOpaque` runs before fog, blended items and the lens fill, so your pass gets fogged and defocused with the scene. To read depth in a shader, bind it as `texture_depth_2d` (and do not attach it for writing). Things drawn without writing depth are defocused with whatever is behind them.

Light your own particles and volumes with the scene's shadowed lights. Paste `${r.lighting.wgsl}` in the shader (it uses `@group(2)`) and spread `r.lighting.bindings` in the binds. Read `bindings` inside `afterOpaque` or after the first `render()`, since the shadow map is created there.
```wgsl
for (var i = 0u; i < lights.count; i++) { let ls = lightSample(i, p); li += ls.irradiance * shadowHard(i, p); }  // ls.dir points to the light
// surfaces: shadowSoft(i, p, normal, ls, &rngState)
```

### `shapes`
All return `{ positions, normals, uvs?, indices }` and work without the renderer:
`plane({size:[x,z], segments})`, `sphere({radius, segments, rings})`, `cylinder({radius, height, bevel, segments})`, `torus({radius, tube, segments, sides})`, `roundedBox({size, radius, steps})`, `polyhedron('tetra'|'octa'|'icosa', radius)`, `lathe([[r, y], ...], {segments, crease})`, `tube(t => [x,y,z], {radius, segments, sides, closed})`, `radial({outer, inner, height, bevel, segments|angles})` (outer/inner may be functions of the angle: gears, nuts, stars), `merge(...meshes | {mesh, offset, scale, rotateY})`, `creaseNormals(mesh, degrees)`, `boundingRadius(mesh)`.

## How it works
Order per sub-frame: shadow views, mirrored view (with its own fog), depth/normal prepass, GTAO, shading into three targets, reflection rays, composition, `afterOpaque`, fog, blended items, lens fill.

- **BRDF**: height-correlated Smith GGX, anisotropic for direct light. The split-sum table is integrated on the GPU (Karis 2013, *Real Shading in Unreal Engine 4*), with energy compensation for multiple scattering in the style of Fdez-Aguera (2019) and Lagarde & de Rousiers (2014). Charlie sheen (Estevez & Kulla 2017). Normal-variance roughness filtering after Tokuyoshi & Kaplanyan (2019).
- **Reflections**: shading keeps the environment's mirror lobe separate from everything else, so a traced hit can replace it exactly. Rays are drawn from the visible-normal distribution (Heitz 2018). On the mirror plane they are marched through the *depth buffer of the mirrored render*, so reflections sharpen at contact, stretch at grazing angles and include undersides that screen-space tracing cannot see. Rays landing far away read blurrier mips to cut noise (Stachowiak 2015).
- **Shadows**: PCSS (Fernando 2005) with per-pixel rotated Vogel disks. Samples slide along the receiver's tangent plane, so wide penumbrae do not need a large depth bias.
- **AO**: GTAO (Jimenez et al. 2016) with bent normals, which also steer the irradiance lookup.
- **Prefiltering**: filtered importance sampling (Krivanek & Colbert 2008).
- **Translucency**: thickness from the shadow map (Jensen-style falloff, Barre-Brisebois & Bouchard 2011 lobe). An artistic approximation, not subsurface scattering.
- **Lens fill**: N sub-frames sample the lens at N points, which shows as N ghosts. Each sub-frame is blurred by about the disc one lens sample stands for. Also gives plausible DoF with a single sub-frame.

## Measured
Radeon RX 9070 XT, headless Chrome, GPU shared with other jobs at the time, so treat timings as upper bounds.

| check (`test/`) | result |
|---|---|
| White furnace, 18 spheres (metal, dielectric, clearcoat; roughness 0.05 to 1), centre and limb | within 0.05 % of 1. This is close to a tautology: diffuse is defined as what specular leaves. It checks bookkeeping, not the lobes |
| Direct GGX lobe integrated by brute force vs the DFG table, isotropic | largest difference 0.008 |
| Emitter over a perfect mirror | ratio 1.0000, planar and screen-space |
| Penumbra of a straight edge, 3 degree source, 2 m drop, 10-90 % width | 0.1436 m, analytic 0.1440 m. Edge offset 0.0095 m from bias (about 2 texels) |
| Same shot rendered twice | identical bytes |

Demo: 3,526 instances, 8.7 M triangles before culling, 2 shadowed spots, planar + screen-space reflections, fog, DoF. Averages over whole shots, including the CPU animation, readback and shader warm-up:

| shot | 1080p, 18 sub-frames | 720p output, 0.75 scale, 1 sub-frame |
|---|---|---|
| macro (static, shadows cached) | 628 ms/frame | 40 ms/frame |
| rise (all shadows every sub-frame) | 943 ms/frame | 67 ms/frame, settling near 27 ms |
| inside | 771 ms/frame | not measured |

GPU memory at 1080p, computed from formats: about 180 MB of screen targets (30 MB of it for the mirror) plus 16 MB per 2048² shadow view.

If it is too slow, in order: `shadowUpdate: 'manual'` for static scenes, `planar.scale: 0.5`, fewer triangles (geometry is drawn once per shadow view, once mirrored and twice for the camera), `fog.steps`, `shadowTaps`.

## Limits
- One mirror plane. Waves are fine if they stay within `tolerance`; the rays use the shading normal.
- Objects inside planar reflections have no AO, and reflect the environment only.
- Screen-space reflections miss what is off-screen or hidden. They fall back to the environment.
- No refraction. `blend` is thin tinted glass, unsorted, and does not receive traced reflections.
- Fog on blended surfaces is not applied. Shadows of blended items are not cast.
- Specular from large lights uses the representative-point approximation; anisotropic lobes are compensated with the isotropic table.
- Instance order after GPU culling is not fixed, so exactly coplanar surfaces could flicker. Avoid coincident faces.
- With an animated `deform`, set `bounds` and fix `normal` yourself.
