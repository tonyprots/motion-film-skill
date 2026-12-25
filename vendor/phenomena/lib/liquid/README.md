# lib/liquid
FLIP/APIC water on the GPU: particles carry the water, a grid with a multigrid pressure solve keeps it incompressible, and a surface pass draws it.

| Export | What it is |
|---|---|
| `Liquid` | the simulation (`sim.js`) |
| `PoissonMG` | multigrid pressure solver (`pressure.js`) |
| `Whitewater` | spray, foam and bubbles (`whitewater.js`) |
| `LiquidSurface`, `surfaceWGSL` | surface volume built from the particles (`surface.js`) |
| `LiquidRenderer`, `RENDER_DEFAULTS` | refraction, absorption and foam (`renderer.js`) |
| `PrefixSum`, `Batch` | GPU helpers (`util.js`) |

Working examples: `demo/` in this folder and [Flood](../../effects/53-flood). Options are documented in the source of each class.
