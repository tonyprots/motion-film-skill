/**
 * lib/env/presets.js — art-directed lighting rigs as plain data. `kind: 'sky'` presets use the physical atmosphere (+ clouds), the rest the studio generator.
 * Azimuth 0 = +Z, 90 = +X, 180 = -Z (degrees). Cameras in the notes look from +Z towards -Z, so az 0 is behind the camera and az 180 is a rim light.
 */
import { kelvin } from './studio.js';
const k = (T, i = 1) => kelvin(T).map((x) => x * i);
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

/** Deterministic little RNG for scattered lights. */
const rnd = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function bokeh(seed, n) {
  const r = rnd(seed), out = [], pal = [k(1900), k(2100), k(2300), k(2800), k(3400), k(5200), k(6500), [1.6, 0.10, 0.03], [0.10, 0.9, 0.42], [1.5, 0.5, 0.05]];
  for (let i = 0; i < n; i++) { const row = r(), el = row < 0.6 ? 1.0 + 5 * r() : 3 + 20 * r() * r(), c = pal[Math.floor(r() * r() * 5 + (r() < 0.36 ? r() * 5 : 0))] || pal[0], big = r(), m = 1.35 / Math.max(...c);
    out.push({ az: r() * 360, el, dist: 30, angle: 0.35 + 1.25 * big * big, round: 1, feather: 0.10, hot: -0.25, color: c.map((x) => x * m), intensity: (4 + 22 * r() * r()) / (0.45 + big * big * 1.4) }); }
  return out;
}

export const PRESETS = {
  softboxKey: { title: 'Three-point softbox', note: 'Product standard: big warm key camera left, cool strip rim, low fill.', gain: 1,
    base: { zenith: [0.03, 0.031, 0.034], horizon: [0.022, 0.022, 0.024], nadir: [0.012, 0.012, 0.012] },
    lights: [{ az: -48, el: 42, dist: 2.4, size: [1.7, 1.2], kelvin: 5200, intensity: 11, feather: 0.05, hot: 0.55 }, { az: 138, el: 22, dist: 2.2, size: [0.36, 1.9], kelvin: 7600, intensity: 13, hot: 0.3 }, { az: 66, el: 8, dist: 3.2, size: [2, 1.6], kelvin: 6000, intensity: 0.7, feather: 0.4 }] },
  clamshell: { title: 'Clamshell beauty', note: 'Octabox over a low silver reflector, white background glow.', gain: 1,
    base: { zenith: [0.05, 0.05, 0.052], horizon: [0.12, 0.118, 0.115], nadir: [0.04, 0.04, 0.04], glow: { color: [0.5, 0.49, 0.47], az: 180, el: 5, power: 10 } },
    lights: [{ az: 0, el: 48, dist: 1.8, size: [1.3, 1.3], round: 1, kelvin: 5500, intensity: 13, hot: 0.65 }, { az: 0, el: -38, dist: 1.7, size: [1.5, 0.8], kelvin: 5800, intensity: 2.6, feather: 0.15 }, { az: 118, el: 30, dist: 2.4, size: [0.4, 1.4], kelvin: 5600, intensity: 7 }, { az: -118, el: 30, dist: 2.4, size: [0.4, 1.4], kelvin: 5600, intensity: 7 }] },
  rimStrips: { title: 'Twin rim strips', note: 'Low-key: black stage, two tall strips behind the subject draw the silhouette.', gain: 1,
    base: { zenith: [0.006, 0.006, 0.008], horizon: [0.004, 0.004, 0.005], nadir: [0.003, 0.003, 0.003] },
    lights: [{ az: 128, el: 14, dist: 2.2, size: [0.42, 2.6], kelvin: 6400, intensity: 24, hot: 0.4 }, { az: -132, el: 18, dist: 2.3, size: [0.30, 2.6], kelvin: 4300, intensity: 17, hot: 0.4 }, { az: 10, el: 78, dist: 2.6, size: [1.6, 0.5], kelvin: 5600, intensity: 2.2, feather: 0.3 }] },
  overheadSilk: { title: 'Overhead silk', note: 'Automotive ceiling: a huge graduated silk with an egg-crate and dark horizon line.', gain: 1,
    base: { zenith: [0.05, 0.052, 0.056], horizon: [0.016, 0.017, 0.02], nadir: [0.05, 0.05, 0.05], power: 1.5 },
    lights: [{ pos: [0, 3.0, -0.3], size: [5.2, 2.3], kelvin: 6200, intensity: 4.6, feather: 0.16, hot: 0.8, hotPos: [0, -0.5], round: 0.06 }, { pos: [-3.6, 0.8, 0.8], size: [3.4, 0.16], kelvin: 5600, intensity: 9 }, { pos: [3.4, 0.55, -2.2], size: [2.6, 0.12], kelvin: 7200, intensity: 11 }] },
  windowLoft: { title: 'North-light loft', note: 'Tall mullioned windows on one wall of a plaster room; soft falloff, warm floor bounce.', gain: 1,
    room: { size: [7, 3.6, 9], center: [1.2, 0.6, -0.6], wall: [0.56, 0.53, 0.48], floor: [0.24, 0.15, 0.085], ceiling: [0.62, 0.60, 0.57], ambient: 0.35, detail: 0.35, tile: 0.0 },
    lights: [-2.5, -0.3, 1.9].map((z, i) => ({ pos: [-2.27, 0.85, z], normal: [1, 0, 0], size: [1.55, 2.3], kelvin: 7400, intensity: 7.5, round: 0.02, feather: 0.012, hot: 0.35, hotPos: [0.1, 0.4], gobo: { type: 'window', nx: 3, ny: 5, width: 0.075, seed: i } })) },
  noirBlinds: { title: 'Venetian blinds', note: 'One hard tungsten source cut by slats in a dark room.', gain: 1,
    room: { size: [5, 3, 6], center: [0.4, 0.4, 0], wall: [0.15, 0.13, 0.11], floor: [0.10, 0.065, 0.04], ceiling: [0.14, 0.13, 0.12], ambient: 0.05, detail: 0.5 },
    lights: [{ pos: [-2.08, 0.95, 0.5], normal: [1, 0, 0], size: [1.9, 1.5], kelvin: 3300, intensity: 26, round: 0.0, feather: 0.01, hot: 0.5, gobo: { type: 'blinds', nx: 1, ny: 13, width: 0.42 } }, { pos: [2.6, 1.2, -2.6], size: [0.16, 0.16], round: 1, kelvin: 2300, intensity: 30, twoSided: true }] },
  gradientCyc: { title: 'White cyclorama', note: 'High-key: bright graduated background, soft top light, dark flags for edge definition.', gain: 1,
    base: { zenith: [0.34, 0.34, 0.35], horizon: [0.92, 0.92, 0.93], nadir: [0.42, 0.42, 0.42], power: 0.8, glow: { color: [0.9, 0.9, 0.9], az: 180, el: 12, power: 4 } },
    lights: [{ pos: [0, 2.8, 0.4], size: [3.4, 2.4], kelvin: 5700, intensity: 4.2, feather: 0.2, hot: 0.5 }, { az: 90, el: 6, dist: 2, size: [0.5, 2.6], color: [-1, -1, -1], intensity: 0.80, feather: 0.1, hot: 0 }, { az: -90, el: 6, dist: 2, size: [0.5, 2.6], color: [-1, -1, -1], intensity: 0.80, feather: 0.1, hot: 0 }] },
  forestGobo: { title: 'Dappled canopy', note: 'Sun broken by foliage over a dim green surround.', gain: 1,
    base: { zenith: [0.13, 0.20, 0.07], horizon: [0.20, 0.23, 0.12], nadir: [0.055, 0.045, 0.028], power: 0.9, glow: { color: [0.75, 0.62, 0.30], az: 150, el: 12, power: 14 } },
    lights: [{ pos: [0.4, 3.2, -0.3], size: [8, 8], kelvin: 6200, intensity: 7.5, round: 0.9, feather: 0.3, hot: 0.4, gobo: { type: 'leaves', nx: 26, ny: 26, width: 0.56, seed: 3 } }, { az: 140, el: 44, dist: 3, size: [1.25, 1.25], round: 1, kelvin: 5000, intensity: 34, feather: 0.25, gobo: { type: 'leaves', nx: 9, ny: 9, width: 0.36, seed: 8 } }, { az: -95, el: 16, dist: 3, size: [5.5, 2.6], color: [0.45, 0.62, 0.22], intensity: 1.5, feather: 0.3, gobo: { type: 'leaves', nx: 20, ny: 10, width: 0.52, seed: 5 } }] },
  tungstenStage: { title: 'Tungsten stage', note: 'Fresnel spots on a truss, warm key against a steel-blue back light.', gain: 1,
    base: { zenith: [0.008, 0.008, 0.011], horizon: [0.016, 0.015, 0.020], nadir: [0.02, 0.012, 0.007], glow: { color: [0.03, 0.05, 0.10], az: 180, el: 25, power: 6 } },
    lights: [...[-60, -36, -12, 12, 36, 60].map((a, i) => ({ az: 180 + a, el: 40 - Math.abs(a) * 0.12, dist: 5, angle: 2.3, round: 1, color: i % 2 ? [0.42, 0.62, 1.25] : k(3000), intensity: i % 2 ? 95 : 120, hot: 0.7, feather: 0.14 })), { az: -40, el: 46, dist: 3, angle: 8, round: 1, kelvin: 3050, intensity: 34, hot: 0.6, feather: 0.12 }, { az: 55, el: 18, dist: 3, size: [1.4, 1.4], kelvin: 3600, intensity: 0.7, feather: 0.4 }] },
  nightCity: { title: 'Night city', note: 'Sodium, tungsten and signal bokeh under a skyline, mirrored in wet asphalt.', gain: 1, city: true, seed: 4,
    base: { zenith: [0.006, 0.009, 0.020], horizon: [0.060, 0.042, 0.040], nadir: [0.01, 0.01, 0.01], power: 0.42, glow: { color: [0.24, 0.13, 0.065], az: 200, el: 1, power: 4 } },
    lights: [{ az: -52, el: 38, dist: 5, size: [1.1, 0.5], kelvin: 3300, intensity: 26, round: 0.4, hot: 0.5 }, { az: 128, el: 17, dist: 4, size: [0.55, 1.7], color: [0.30, 0.75, 1.05], intensity: 15, round: 0.15 }, { az: -150, el: 12, dist: 4, size: [1.5, 0.42], color: [1.35, 0.22, 0.09], intensity: 10, round: 0.2 }, ...bokeh(11, 210)] },
  industrialHall: { title: 'Dim industrial hall', note: 'Dusty clerestory windows and three failing pendant lamps in a long concrete hall.', gain: 1, seed: 2,
    room: { size: [18, 9, 46], center: [2.5, 3.1, -4], wall: [0.25, 0.235, 0.21], floor: [0.15, 0.143, 0.133], ceiling: [0.10, 0.10, 0.105], ambient: 0.085, detail: 0.9, bay: 5.2, tile: 0 },
    lights: [...[-22, -16.8, -11.6, -6.4, -1.2, 4, 9.2, 14.4].map((z, i) => ({ pos: [-6.45, 5.6, z], normal: [1, 0, 0], size: [3.5, 1.9], color: mix(k(7600), k(5600), i / 8), intensity: [3.4, 4.2, 2.2, 4.8, 4.4, 1.6, 3.6, 3][i], round: 0.02, feather: 0.012, hot: 0.3, gobo: { type: 'window', nx: 7, ny: 4, width: 0.09, seed: i } })), { pos: [2.5, 4.4, -26.9], normal: [0, 0, 1], size: [5.6, 4.6], kelvin: 6800, intensity: 5.6, round: 0.02, feather: 0.01, gobo: { type: 'window', nx: 8, ny: 6, width: 0.1 } }, ...[-15, -6, 4].map((z, i) => ({ pos: [4.6, 3.6, z], normal: [0, -1, 0], size: [0.75, 0.75], round: 1, kelvin: 2650, intensity: [40, 62, 34][i], twoSided: true, feather: 0.1 }))] },
  clearNoon: { kind: 'sky', title: 'Clear noon', note: 'High sun, deep blue zenith, a few fair-weather cumulus.', gain: 0.30, sky: { sunElevation: 52, sunAzimuth: -45, turbidity: 0.8 }, clouds: { coverage: 0.34, type: 0.45, cirrus: 0.25 } },
  goldenHour: { kind: 'sky', title: 'Golden hour', keyScale: 0.69, note: 'Sun 6 degrees up, long warm key, blue fill from the opposite sky.', gain: 1.3, sky: { sunElevation: 6, sunAzimuth: -64, turbidity: 1.3 }, clouds: { coverage: 0.27, type: 0.35, cirrus: 0.6, offset: [21, 4] } },
  overcast: { kind: 'sky', title: 'Overcast', keyScale: 0, note: 'Closed stratocumulus deck: shadowless, slightly brighter overhead.', gain: 1.1, sky: { sunElevation: 38, sunAzimuth: -30, turbidity: 2.5 }, clouds: { coverage: 1.0, bottom: 900, top: 2100, type: 0.9, density: 26, cirrus: 0, ambient: 1.3 } },
  blueHour: { kind: 'sky', title: 'Blue hour', note: 'Sun 4 degrees below the horizon: ozone-blue dome over an orange afterglow.', gain: 26, sky: { sunElevation: -4, sunAzimuth: 160, turbidity: 1.2 }, clouds: { coverage: 0.36, type: 0.3, cirrus: 0.8 } },
};
