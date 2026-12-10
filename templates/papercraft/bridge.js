// film/papercraft/bridge.js: the world's side of engine/lib/papercraft.js. A world page imports it to time its rises,
// camera and light on the film's voice marks:
//   import { at, DUR, FMT, inFilm } from 'papercraft/bridge.js';
//   H.cue(at('s2.1'), () => H.fold(tower));          // the tower rises on the voice mark s2.1
//   H.cue(at('s2.1', -0.12), ...)                     // a rise reads ~0.1 s after its cue: lead it to land ON the word
// Local time 0 = the stage's `from` (minus its offset); DUR = the stage's length in seconds.
// Opened on its own (not inside the film) there are no marks: at() returns its `plus` and warns once, so the world
// still builds for a look at the material; judge timing only in the film (render.mjs --at / --range, the player).
const Q = new URLSearchParams(location.search);
const host = window.parent !== window ? window.parent : null;
export const inFilm = !!(host && host.C && Q.has('film'));
export const FROM = Number(Q.get('from') || 0);
export const DUR = Number(Q.get('dur') || 10);
export const FMT = Q.get('fmt') || '16x9';
let warned = false;
/** A film mark (or beat number) → seconds on this world's clock. */
export function at(mark, plus = 0) {
  if (inFilm) return host.C.bt(mark) - FROM + plus;
  if (!warned) { warned = true; console.warn('papercraft bridge: not inside a motion-film page, marks are unknown: at() returns its offset'); }
  return plus;
}
// errors in the world reach the film's console (render.mjs prints them) and stop frame 0 instead of a blank layer
if (inFilm) {
  const say = (m) => { window.__papercraftError = window.__papercraftError || m; host.console.error(`[papercraft ${location.pathname}] ${m}`); };
  addEventListener('error', (e) => say(`${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
  addEventListener('unhandledrejection', (e) => say(String(e.reason && e.reason.stack || e.reason)));
}
