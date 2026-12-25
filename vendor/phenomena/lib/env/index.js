/** lib/env — lighting environments: atmosphere, clouds, studio rigs, image-based lighting, procedural materials. See README.md. */
export { Atmosphere, ATMOSPHERE_DEFAULTS, skyExposure, skyWGSL } from './atmosphere.js';
export { CloudLayer, CLOUD_DEFAULTS, cloudsWGSL } from './clouds.js';
export { EnvMap, bakeEquirect, envWGSL } from './envmap.js';
export { bakeStudio, resolveLight, lightAtOrigin, kelvin } from './studio.js';
export { PRESETS } from './presets.js';
export { MATERIALS, materialsWGSL, surfaceEnvWGSL } from './materials.js';
export { bakeSky, createEnvironment, keyLight } from './environment.js';
