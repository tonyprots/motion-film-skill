// Procedural sound kit from papercut-explainer (library/audio, MIT, see UPSTREAM.md) rendered offline in headless Chromium
// (Playwright, OfflineAudioContext) → 48 kHz stereo 32-bit float WAV. Run from the project root.
//   node scripts/sfx_kit.mjs --list                                 catalogue: name, tags, seconds, description; then the beds
//   node scripts/sfx_kit.mjs --cues cues_kit.json [--min-gap 120]   events → audio/sfx_kit.wav (mix.py: SFX level, "mix": {"sfx_kit": dB})
//   node scripts/sfx_kit.mjs [--min-gap 120]                        same, events from timeline.json "sfx_kit"
//   node scripts/sfx_kit.mjs --bed marimba-Am-120 [--dur 30] [--bpm 110]   → audio/bed_kit.wav (music level, "mix": {"bed_kit": dB})
//   node scripts/sfx_kit.mjs --audition pop,chime,stamp             → audio/audition_kit.wav, one after another with gaps
// Events: [{ "t": s, "type": name, "gain": 1 (linear), "pan": 0 (-1..1), "decor": bool }] or { "cues": [...] }.
// timeline.json "sfx" is sfx.mjs's list and refuses unknown types: kit sounds go to "sfx_kit" (seconds, not beats).
// --min-gap <ms>: a decorative sound (pop, pop3, sparkle, glint, boing, tick, or "decor": true) is dropped when another
//   sound already sits within that many ms (after upstream tools/cues.py sfxMinGapMs). Default 0 = off.
// --seed <n> (default 4242): the kit's random source. Same input + seed → the same bytes; there is no Math.random.
// The airy sounds (whoosh, zoom, whip, slide, curtain, cut, toss, page-flip and the other noise sweeps) were not copied:
// banned here since 2026-10-17 (scripts/sfx.mjs header). Asking for one is an error, not a silent skip.
// Length: timeline.json "duration" when there is a timeline, else the last sound's end + 0.5 s (or --dur).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const pointer = path.join(HERE, 'providers/.skill');   // in a project copy init.sh points back at the skill
const SKILL = fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() : path.dirname(HERE);
const LIB = path.join(SKILL, 'library/audio');
if (!fs.existsSync(path.join(LIB, 'engine.js'))) { console.error(`no sound kit at ${LIB}`); process.exit(1); }
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const arg = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const SR = 48000;
const GONE = new Set(['whoosh', 'zoom', 'whip', 'slide', 'curtain', 'cut', 'toss', 'page-flip', 'tape-peel', 'burn-away',
  'fire-flare', 'crowd-roar', 'fizz', 'slosh', 'splash', 'poof', 'scratch', 'swish', 'riser']);
const DECOR = new Set(['pop', 'pop3', 'sparkle', 'glint', 'boing', 'tick']);

// ---- catalogue from the "// @sfx name | tags | sec | description | origin" headers ----
const catalog = Object.fromEntries(fs.readdirSync(path.join(LIB, 'sfx')).filter((f) => f.endsWith('.js')).sort().map((f) => {
  const head = fs.readFileSync(path.join(LIB, 'sfx', f), 'utf8').split('\n')[0];
  const [name, tags, sec, desc] = head.replace(/^\/\/\s*@sfx\s*/, '').split('|').map((s) => s.trim());
  return [path.basename(f, '.js'), { name, tags, sec: Number(sec) || 1, desc }];
}));
const beds = Object.fromEntries(fs.readdirSync(path.join(LIB, 'beds')).filter((f) => f.endsWith('.json')).sort()
  .map((f) => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(LIB, 'beds', f), 'utf8'))]));

if (has('--list')) {
  for (const [k, c] of Object.entries(catalog)) console.log(`${k.padEnd(14)} ${String(c.sec).padStart(4)} s  ${(c.tags || '').padEnd(24)} ${c.desc}`);
  console.log(`\n${Object.keys(catalog).length} sounds. Beds (--bed):`);
  for (const [k, b] of Object.entries(beds)) console.log(`${k.padEnd(22)} ${String(b.bpm).padStart(3)} bpm  ${b.desc || ''}`);
  process.exit(0);
}

const known = (type, where) => {
  if (GONE.has(type)) throw new Error(`${where}: "${type}" is an airy / transition sound, banned here (scripts/sfx.mjs header): give the move no sound, or a pop / thump where something lands`);
  if (!catalog[type]) throw new Error(`${where}: unknown kit sound "${type}" (node scripts/sfx_kit.mjs --list)`);
};
const TL = fs.existsSync(path.join(ROOT, 'timeline.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'timeline.json'), 'utf8')) : null;
const seed = Number(arg('--seed', 4242)) >>> 0;

// ---- what to render ----
let job, out;
if (has('--bed')) {
  const name = arg('--bed');
  const file = name.endsWith('.json') ? path.resolve(name) : path.join(LIB, 'beds', `${name}.json`);
  if (!fs.existsSync(file)) { console.error(`no bed "${name}" (have: ${Object.keys(beds).join(', ')})`); process.exit(1); }
  const bed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (has('--bpm')) bed.bpm = Number(arg('--bpm'));
  const dur = Number(arg('--dur', TL?.duration ?? 30));
  if (!(dur > 0)) { console.error('--dur must be seconds > 0'); process.exit(1); }
  job = { mode: 'bed', dur, bed, seed };
  out = 'audio/bed_kit.wav';
} else {
  let cues;
  if (has('--audition')) {
    let t = 0.3; cues = [];
    for (const type of arg('--audition', '').split(',').map((s) => s.trim()).filter(Boolean)) {
      known(type, '--audition'); cues.push({ t, type, sec: catalog[type].sec, gain: 1, pan: 0 }); console.log(`  ${t.toFixed(2)} s  ${type}`); t += catalog[type].sec + 0.6;
    }
    if (!cues.length) { console.error('--audition name,name,...'); process.exit(1); }
    out = 'audio/audition_kit.wav';
  } else {
    const src = arg('--cues');
    const raw = src ? JSON.parse(fs.readFileSync(path.resolve(src), 'utf8')) : TL?.sfx_kit;
    if (!raw) { console.error('no events: --cues <json>, timeline.json "sfx_kit", or --list / --audition / --bed'); process.exit(1); }
    cues = (Array.isArray(raw) ? raw : raw.cues || []).map((c, i) => {
      const where = `${src || 'timeline.json "sfx_kit"'} #${i}`;
      known(c.type, where);
      if (!(Number(c.t) >= 0)) throw new Error(`${where}: "t" must be seconds ≥ 0, got ${c.t}`);
      return { t: Number(c.t), type: c.type, sec: catalog[c.type].sec, gain: c.gain ?? 1, pan: Math.max(-1, Math.min(1, c.pan ?? 0)), decor: c.decor ?? DECOR.has(c.type) };
    }).sort((a, b) => a.t - b.t || a.type.localeCompare(b.type));
    const gap = Number(arg('--min-gap', 0)) / 1000;
    if (gap > 0) {
      const keep = cues.filter((c) => !c.decor);   // main sounds always stay
      for (const c of cues.filter((c) => c.decor)) if (keep.every((k) => Math.abs(c.t - k.t) >= gap)) keep.push(c);
      const dropped = cues.filter((c) => !keep.includes(c));
      console.log(`min gap ${gap * 1000} ms: ${cues.length} → ${keep.length} sounds` + (dropped.length ? ` (dropped ${dropped.map((c) => `${c.t}s ${c.type}`).join(', ')})` : ''));
      cues = keep.sort((a, b) => a.t - b.t || a.type.localeCompare(b.type));
    }
    out = 'audio/sfx_kit.wav';
  }
  const end = Math.max(0, ...cues.map((c) => c.t + catalog[c.type].sec)) + 0.5;
  const dur = Number(arg('--dur', !has('--audition') && TL?.duration ? TL.duration : end));
  const late = cues.filter((c) => c.t >= dur);
  if (late.length) console.warn(`WARN ${late.length} sound(s) start after the end (${dur} s): ${late.map((c) => c.t).join(', ')}`);
  job = { mode: 'cues', dur, cues: cues.filter((c) => c.t < dur), seed, bed: {} };
}

// ---- render in the page ----
const types = job.mode === 'cues' ? [...new Set(job.cues.map((c) => c.type))] : [];
const js = [fs.readFileSync(path.join(LIB, 'engine.js'), 'utf8'), ...types.map((t) => fs.readFileSync(path.join(LIB, 'sfx', `${t}.js`), 'utf8'))].join('\n');
// Same bytes every run: Chromium sums a node's inputs in an order that changes from run to run (a set keyed by address),
// so float rounding differed in the last bits (~1e-8, measured). Every connection into a node goes through a worklet that
// puts the signal on a 2^-20 grid (-120 dBFS): sums of grid values below 16 are exact in float32, so order no longer matters
// (against the plain render: ≤ 2.2e-6, measured). Sounds render one per short context and are summed here in cue order;
// a bed is one context (~1 s of render per second of bed: the worklet nodes cost).
const PAGE = `
// keeps itself alive until its input has started and run out (a source scheduled later must still find it)
const Q_SRC = "registerProcessor('q', class extends AudioWorkletProcessor { constructor() { super(); this.seen = false; }" +
  " process(i, o) { const a = i[0], b = o[0]; if (!a.length) return !this.seen; this.seen = true;" +
  " for (let c = 0; c < b.length; c++) { const x = a[c] || a[0], y = b[c]; for (let k = 0; k < y.length; k++) y[k] = Math.round(x[k] * 1048576) / 1048576; }" +
  " return true; } });";
const Q_URL = URL.createObjectURL(new Blob([Q_SRC], {type: 'text/javascript'}));
const connect0 = AudioNode.prototype.connect;
AudioNode.prototype.connect = function (dest, ...rest) {
  if (!(dest instanceof AudioNode) || this.__q) return connect0.call(this, dest, ...rest);
  const q = new AudioWorkletNode(this.context, 'q', {channelCountMode: 'max'}); q.__q = true; (this.context.__qs ||= []).push(q);
  connect0.call(this, q, rest[0] ?? 0); connect0.call(q, dest, 0, rest[1] ?? 0); return dest;
};
const PRE = 0.25;   // a sound starts 0.25 s into its context: a worklet node outputs silence for its first quanta
const render = async (dur, play) => { const ac = new OfflineAudioContext(2, Math.ceil(${SR} * dur), ${SR}); await ac.audioWorklet.addModule(Q_URL); play(ac);
  const b = await ac.startRendering(); return [b.getChannelData(0), b.getChannelData(1)]; };
window.kitRender = async (job) => {
  const {SFX, makeKit, playBed} = window.PapercutAudio, n = Math.ceil(${SR} * job.dur);
  let L, R;
  if (job.mode === 'bed') [L, R] = await render(job.dur, (ac) => playBed(makeKit(ac, job.dur, 'music', job.bed, ac.destination, job.seed), job.bed));
  else {   // each sound in its own short context (cheap, and its own seed so repeats differ), then gain, pan and sum
    const AL = new Float64Array(n), AR = new Float64Array(n);   // here, in cue order: the same order every run
    for (const [i, c] of job.cues.entries()) {
      const d = PRE + c.sec + 1.5, [l, r] = await render(d, (ac) => SFX[c.type](makeKit(ac, d, null, job.bed, ac.destination, (job.seed + 7919 * (i + 1)) >>> 0), PRE));
      const x = c.pan <= 0 ? c.pan + 1 : c.pan, gl = Math.cos(x * Math.PI / 2), gr = Math.sin(x * Math.PI / 2), o = Math.round((c.t - PRE) * ${SR});   // StereoPannerNode law
      for (let k = Math.max(0, -o); k < l.length && o + k < n; k++) {
        const a = l[k], b = r[k];
        AL[o + k] += c.gain * (c.pan <= 0 ? a + b * gl : a * gl); AR[o + k] += c.gain * (c.pan <= 0 ? b * gr : b + a * gr);
      }
    }
    L = Float32Array.from(AL); R = Float32Array.from(AR);
  }
  const u = new Uint8Array(n * 8), dv = new DataView(u.buffer);
  for (let i = 0; i < n; i++) { dv.setFloat32(i * 8, L[i] || 0, true); dv.setFloat32(i * 8 + 4, R[i] || 0, true); }
  let s = ''; for (let k = 0; k < u.length; k += 32768) s += String.fromCharCode.apply(null, u.subarray(k, k + 32768));
  return btoa(s);
};`;

const tryReq = (base) => { try { return createRequire(base)('playwright'); } catch { return null; } };
const pw = tryReq(path.join(ROOT, 'package.json'))
  || tryReq(path.join(process.env.MOTION_FILM_HOME || path.join(os.homedir(), '.cache/motion-film'), 'package.json'));
if (!pw) { console.error('playwright not found: run from a project made by init.sh (node_modules → the toolchain)'); process.exit(1); }
const HTML = `<!doctype html><meta charset="utf-8"><script>${js}\n${PAGE}</script>`;
const server = http.createServer((req, res) => { res.writeHead(req.url === '/' ? 200 : 404, { 'Content-Type': 'text/html' }); res.end(req.url === '/' ? HTML : ''); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await pw.chromium.launch();
let pcm;
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.error('[page]', m.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);   // AudioWorklet needs a secure context: localhost, not about:blank
  pcm = Buffer.from(await page.evaluate((j) => window.kitRender(j), job), 'base64');
} finally { await browser.close(); server.close(); }

// ---- headroom: never over -1 dBFS (a scale, not a limiter: the shape stays) ----
const f = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
let peak = 0, e = 0;
for (let i = 0; i < f.length; i++) { const a = Math.abs(f[i]); if (a > peak) peak = a; e += f[i] * f[i]; }
const CEIL = 0.891;   // -1 dBFS
if (peak > CEIL) { const k = CEIL / peak; for (let i = 0; i < f.length; i++) f[i] *= k; console.log(`peak ${(20 * Math.log10(peak)).toFixed(1)} dBFS scaled to -1.0`); peak = CEIL; e *= k * k; }
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16);
hdr.writeUInt16LE(3, 20); hdr.writeUInt16LE(2, 22); hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 8, 28); hdr.writeUInt16LE(8, 32); hdr.writeUInt16LE(32, 34);
hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
fs.mkdirSync(path.join(ROOT, 'audio'), { recursive: true });
fs.writeFileSync(path.join(ROOT, out), Buffer.concat([hdr, Buffer.from(f.buffer, f.byteOffset, f.byteLength)]));
const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity).toFixed(1);
console.log(`${out}  ${job.dur.toFixed(2)} s, ${job.mode === 'bed' ? `bed ${arg('--bed')} ${job.bed.bpm} bpm` : `${job.cues.length} sounds, ${types.length} types`}, peak ${db(peak)} dBFS, rms ${db(Math.sqrt(e / f.length))} dBFS`
  + (out.endsWith('_kit.wav') && !out.includes('audition') ? '; next: python3 scripts/mix.py' : ''));
