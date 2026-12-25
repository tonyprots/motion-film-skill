/** lib/raster — public API. See README.md. */
export { SceneRenderer, Material, Mesh, RENDER_DEFAULTS, FOG_DEFAULTS } from './renderer.js';
export { Environment, dfgTable, equirectWGSL } from './env.js';
export { lightingWGSL, LIGHT_FIELDS, MAX_LIGHTS, MAX_SHADOW_VIEWS } from './wgsl-lighting.js';
export { hookStructs, quatWGSL, surfaceHelpers, MATERIAL_BASE } from './wgsl-surface.js';
export * as shapes from './shapes.js';
export { packInstances, INSTANCE_FLOATS } from './shapes.js';
