# 36 Non-Euclidean Space
One Romanesque room, repeated without end. Its walls are joined to copies of itself, so the room tiles hyperbolic, flat or spherical space, and the curvature is a slider. Some doorways are round moon gates, and the hall behind such a gate is glued on with a quarter or half turn: it lies on its side or hangs upside down, with its own gravity, its own sun and its own visitors walking on what looks like a wall. Every pixel follows a real geodesic through this building, with sun shafts, bounced light, polished marble and bronze.

**Run it**: `npm run dev`, then open `/effects/36-non-euclidean/`. **Render it**: `node tools/render.mjs 36 video`.

Shots: `nave` (over the visitor's hat, through a moon gate, and the camera rolls until the sideways hall is upright), `fork` (one figure in a sunbeam between two impossible doors), `morph` (an endless flat nave closes into hyperbolic space).

## How it works
**Straight lines in a curved room.** Each room is the cube [-1,1]^3 in projective coordinates (Klein model for hyperbolic, gnomonic for spherical space). Geodesics are straight lines in this chart for every constant curvature, so ordinary sphere tracing works inside a room. One signed number, `sigma`, describes the space: `tanh^2(h)` for hyperbolic, 0 for flat, `-tan^2(h)` for spherical, with h = half the room size over the curvature radius. With `Q = 1 - sigma u.u` the metric is

    ds^2 = du^2 / Q + sigma (u.du)^2 / Q^2

**The curvature is in the doorways.** Crossing a face puts the ray on the opposite side of the next cube and shears its direction: `d' = d + side * |d_axis| * 2 sigma / (1 - sigma)`. This is the isometry that maps a room onto its neighbour. Normals, reflection vectors and light directions are converted to a physical orthonormal frame with G^(-1/2) before shading. Five cubes fit around an edge at sigma = 0.236 (the {4,3,5} honeycomb), four at 0, three at -1 (a hypersphere of eight rooms).

**Turned halls.** A crossing may also apply k quarter turns about the axis of the doorway. A circular opening is unchanged by such a turn, so the two halves of a moon gate always meet. The halls no longer form a regular honeycomb: going around a pier in two ways can lead to two different rooms. All cube edges lie inside solid piers, so this branching can never be seen. A ray keeps a small state (index on the main axis, or a hash of the branch it took) that decides which gates, visitors and brightness each room has.

**Light.** The sun beam is a bundle of geodesics that spreads as cosh^2 or focuses as cos^2. Lanterns fall off as 1/sinh^2(d), 1/d^2 or 1/sin^2(d). Indirect light is a volume of L1 spherical harmonics, gathered by rays traced through the curved rooms; each pass reads the previous one, which gives many bounces, and it follows the curvature while it changes. Dust is integrated along the part of the ray that is inside the beam. Paving and bronze trace one GGX reflection through the rooms.

**Physical or art-directed?** Geodesics, metric, falloff and beam spreading are exact for constant curvature. Between the special values above, space has a cone singularity inside every pier (hidden in stone). Art-directed: every hall has its own sun although another hall is above it, light is baked for a room with four open arches, sun does not cross into the neighbouring hall, rooms vary in brightness, and visitors are rigid in the chart, so they are not corrected for curvature.

References: J. Weeks, "Real-Time Rendering in Curved Spaces" (2002); V. Hart, A. Hawksley, E. Matsumoto, H. Segerman, "Non-euclidean Virtual Reality I" (2017); R. Coulon, E. Matsumoto, H. Segerman, S. Trettel, "Ray-marching Thurston Geometries" (2020); J. Jimenez et al., "Practical Realtime Strategies for Accurate Indirect Occlusion" (2016).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `curved-space.js` | Chart, metric, room crossing, quarter turns, camera pose for any curvature | Yes, no imports |
| `cloister.js` | The room, moon gate and walking visitor as distance fields, and their materials | Yes, needs the `noise` and `sdf` chunks |
| `room-light.js` | Sun beam, lanterns, irradiance volume | With `curved-space.js` and any building that supplies the names in its header |
| `effect.js` | Renderer, room bookkeeping, shots | Scene |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `sigma` | Curvature | -1 to 0.45 | Free. `morph` animates it itself |
| `sun`, `sky`, `lamp` | Light sources | 0-80, 0-10, 0-0.4 | Free |
| `haze`, `shaft` | Ambient haze, dust in the beam | 0-0.4, 0-1 | Free |
| `gi` | Bounce light | 0-1.3 | Free |
| `variety` | Brightness difference between rooms | 0-1 | Free |
| `gates` | Share of turned halls | 0-1 | Free. Gates chosen by a shot stay |
| `crowd` | Share of rooms with a visitor | 0-1 | Moderate, more distance evaluations |
| `sunSlope`, `sunTurn` | Direction of the sun | 0-0.6, 0-360 degrees | Free |

## Use it in your own project
Any distance field with openings in its cube faces can become a building in curved space:
```js
import { curvedSpace, cameraPose, sigmaForCubesPerEdge } from './curved-space.js';

// gpu: a Gpu from core/gpu.js, target: an rgba16float texture
const U = gpu.uniforms('Cam', { eye: 'vec4f', right: 'vec4f', up: 'vec4f', fwd: 'vec4f', sigma: 'f32', aspect: 'f32' });
const draw = gpu.screen({ code: /* wgsl */`
${U.wgsl}
@group(0) @binding(0) var<uniform> c: Cam;
fn sigma() -> f32 { return c.sigma; }
${curvedSpace}
// your room: a distance field in the cube [-1,1]^3 with openings in its faces. Here: a wall with a spherical void.
fn room(p: vec3f) -> f32 { return 1.2 - length(p); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ndc = (in.uv * 2.0 - 1.0) * vec2f(c.aspect, -1.0) * 0.7;
  var p = c.eye.yzw / c.eye.x; var d = chartDir(c.eye, c.fwd + c.right * ndc.x + c.up * ndc.y); var dist = 0.0;
  for (var cell = 0; cell < 10; cell++) {
    let ex = faceExit(p, d); var t = 0.0; var hit = false;
    for (var i = 0; i < 80 && t < ex.x; i++) { let h = room(p + d * t); if (h < 0.001) { hit = true; break; } t += h; }
    let q = p + d * min(t, ex.x); dist += geoDist(p, q); p = q;
    if (hit) { let n = physNormal(q, -q); return vec4f(vec3f(0.15 + 0.85 * max(dot(n, -normalize(physFromChart(q, d))), 0.0)) * exp(-0.25 * dist), 1.0); }
    crossFace(&p, &d, i32(ex.y));   // the curvature happens here; add quarterTurns() to turn the next room
  }
  return vec4f(0.0, 0.0, 0.0, 1.0);
}` });
const s = sigmaForCubesPerEdge(5);   // 3: hypersphere, 4: flat, 5: hyperbolic {4,3,5}
U.set({ ...cameraPose([0.2, 0, 0.5], [1, 0, 0], [0, 1, 0], [0, 0, -1], s), sigma: s, aspect: 16 / 9 });
draw.full({ c: U }, target);
```

## Performance
Radeon RX 9070 XT, measured with the render tool while other jobs shared the GPU:

| Quality | Output | Sub-frames | ms per finished frame |
|---|---|---|---|
| cinematic | 1920x1080 | 16 | nave 508, fork 789, morph 537 |
| preview | 1280x720 (internal scale 0.75) | 1 | nave 15 |

The irradiance volume takes about 11 MB at 56^3; frame buffers are the rest, so the piece stays far below 1 GB (estimate). Turn down `cells` (rooms a ray may cross) first, then `steps`, then `rays` of the light volume.

## Limits and ideas
- Turned halls share one baked light volume, so stone close to a moon gate can be slightly too cool or too bright.
- Visitors are built for medium and long shots; the face has no features and shows faint shadow bands in close-up.
- Without sub-frames the far rooms alias.
- Strongly negative curvature (`sigma` near -1) is correct but hard to read, because the far side of the hypersphere is magnified. It is available on the slider and not used in the film.
- Extensions: Nil and Sol geometry (their geodesics are not straight in any chart and need integration), light that crosses from hall to hall through the gates, moving gates.
