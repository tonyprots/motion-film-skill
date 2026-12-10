// Render the film: drives window.seek(t) in headless Chromium, pipes frames to ffmpeg. Run from the project root.
//
//   node scripts/render.mjs --sheet [--fmt 9x16] [--phase 0.25]  one frame per beat → review/sheets/sheet_<fmt>.jpg (+ _phone.jpg at 360 px)
//   node scripts/render.mjs --at 1.2,s2b [--fmt 1x1]              stills (seconds, marks, s2b+1.5) → review/stills/<fmt>/t<sec>.png
//   node scripts/render.mjs --frames [--all]                      styleframes: timeline "styleframes" (marks or {at, name}) in every format
//                                                                 → review/styleframes/board.jpg (one row per frame) — judge before animating
//                                                                 an entry with "variants": ["a","b","c"] gets one row per variant
//                                                                 (the film reads C.VARIANT; the pick goes to timeline "variant")
//   node scripts/render.mjs --animatic [--all]                    12 fps, short side 480, no blur → renders/animatic_<fmt>.mp4 (timing first)
//   node scripts/render.mjs --draft [--all]                       30 fps, no blur, CRF 22 → renders/draft_<fmt>.mp4 (for review rounds)
//   node scripts/render.mjs [--fmt 16x9 | --all]                  final: 60 fps, adaptive 180° motion blur, H.264 yuv420p CRF 16 → renders/<fmt>.mp4
//   node scripts/render.mjs --range 3,5 [--blur 0]                a clip of seconds 3–5 → renders/clip_<fmt>_3-5.mp4 (motion checks)
//   node scripts/render.mjs --mux [--all]                         re-mux the current audio/mix.wav into existing renders without re-rendering
//   node scripts/render.mjs --verify [--all]                      determinism check: 12 probes, cold vs after seeking elsewhere
//   node scripts/render.mjs --story [--all]                       visual-events.json: observed state + pixels before/after,
//                                                                 phrase coverage → review/story_<fmt>.json; meaning stays with the critic
//   node scripts/render.mjs --lint [--all] [--phase 0.6]          text in frame, once per beat: size, contrast, 9:16 zones, one phrase twice,
//                                                                 words cut by the frame edge or a mask (caption cut, side cut = PROBLEM),
//                                                                 screens cut at the side by their window, an «Illustration» plate,
//                                                                 text on text or on an icon/stamp/button (overlap = PROBLEM),
//                                                                 a free-standing label off its object's and the frame's axis (align),
//                                                                 and over the whole film: an element that fades in/out by opacity alone (fade)
//                                                                 → review/lint_<fmt>.json + text_<fmt>.json; exit 1 on a PROBLEM
//   node scripts/render.mjs --seams [--all]                       every hard cut: shared text/images keep place and size (12 px, 5 %),
//                                                                 no still-to-still cut, no empty first frame → review/seams_<fmt>.json
//   node scripts/render.mjs --perf [--all] [--samples 5]          forecast before the final, in a minute: per scene, N frames
//                                                                 inside its window [from − pre, to + post) timed the final's way (seek +
//                                                                 shot, GPU if "webgl") and probed for blur sub-frames → table, heaviest
//                                                                 scene, forecast on --workers → review/perf_<fmt>.json; renders/ untouched
//                                                                 (--draft / --fps / --blur 0 / --range forecast that render instead)
//   node scripts/render.mjs --plates [--fmt 16x9 | --all]         timeline "plates": [{"name": "s3-end", "at": sec | mark | mark±sec}]
//                                                                 → assets/plates/<name>_<fmt>.png, full size, no blur (a still a WebGL
//                                                                 transition tears or folds). Re-rendered before every mode that renders
//                                                                 frames (all but --mux), ahead of the workers; --no-plates skips that
//   options: --fps N  --blur 0|1 (default 1 for finals)  --crf N  --audio path (default audio/mix.wav if present)
//   finish:  --deband [thr]  --lut grade.cube  --grain N (8-bit steps, ~1.5–2.5)  --master (+ HEVC 10-bit <fmt>_master.mp4)  --no-finish
//            defaults from timeline.json "finish": {deband, lut, grain, master}
//            --workers N|auto (video modes; default auto = up to 4 on 8+ cores)  --chunk SEC (default 4)
//
// Parallel render (motion-film): the frame range is cut into chunks of --chunk seconds; N worker processes, each with its
// own Chromium, pull chunks from a queue and encode each to renders/.parts/ with the same x264 settings. The chunks are
// joined losslessly (concat demuxer, -c copy) and the audio is muxed once. Frames are a pure function of t, so the
// output is identical to a single-process render apart from a keyframe at every chunk start.
// Run --verify once per project before a parallel final: a state leak would show as a jump at chunk boundaries.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodePNG } from './png.mjs';
import { filmFile, hostOk, mimeOf } from './static_files.mjs';
import { reviewStory } from './story_check.mjs';
import { runChecked, watchEncoder, writeFrame, workerExitError, stagingPath, probeVideo, publishVideos } from './render_safety.mjs';
import { createRequire } from 'node:module';

const ROOT = process.cwd();
const require = createRequire(path.join(ROOT, 'package.json'));
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  console.error('playwright not found from this project. Run: npm i -D playwright && npx playwright install chromium'); process.exit(1);
}

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const has = (k) => argv.includes(`--${k}`);
// --help prints the usage above; an unknown flag stops here — without this, a typo or --help fell through to a full final render
const KNOWN = ['all', 'animatic', 'at', 'audio', 'blur', 'chunk', 'crf', 'deband', 'draft', 'fmt', 'fps', 'frames', 'gpu', 'grain', 'lint', 'lut',
  'master', 'mux', 'no-finish', 'no-plates', 'perf', 'phase', 'plates', 'range', 'samples', 'seams', 'sheet', 'story', 'verify', 'workers'];
const unknown = argv.filter((a) => a.startsWith('--') && !KNOWN.includes(a.slice(2)));
if (unknown.length) {
  // usage = the header up to its second bare "//" line (the paragraph on parallel render is not usage)
  const head = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
  const usage = head.slice(0, head.findIndex((l, i) => i > 1 && l === '//')).map((l) => l.slice(3)).join('\n');
  const help = unknown.some((a) => a === '--help' || a === '--h');
  (help ? console.log : console.error)(`${help ? '' : `unknown flag ${unknown.join(' ')}\n\n`}${usage}`);
  process.exit(help ? 0 : 1);
}
const TL = JSON.parse(fs.readFileSync(path.join(ROOT, 'timeline.json'), 'utf8'));
const SIZES = { '16x9': [1920, 1080], '1x1': [1080, 1080], '4x5': [1080, 1350], '9x16': [1080, 1920] };
const FORMATS = has('all') || (has('frames') && !has('fmt')) ? TL.formats : [opt('fmt', TL.formats[0])];
const ANIMATIC = has('animatic');                      // timing check before polish: 12 fps, short side 480, no blur
const DRAFT = has('draft') || ANIMATIC;
const AUDIO = path.resolve(ROOT, opt('audio', 'audio/mix.wav'));
const hasAudio = fs.existsSync(AUDIO);
const mkdir = (d) => fs.mkdirSync(d, { recursive: true });
const run = runChecked;

// ------------------------------------------------------------------ --mux: new mix into existing renders, video untouched
if (has('mux')) {
  if (!hasAudio) { console.error('no audio at', AUDIO); process.exit(1); }
  for (const fmt of FORMATS) {
    const src = path.join(ROOT, `renders/${DRAFT ? "draft_" : ""}${fmt}.mp4`), tmp = stagingPath(src);
    const outputs = [{ staged: tmp, output: src, expected: probeVideo(src) }];
    run('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-i', AUDIO, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-af', 'apad', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', tmp]);
    const m = src.replace(/\.mp4$/, '_master.mp4');
    if (fs.existsSync(m)) {
      const staged = stagingPath(m);
      outputs.push({ staged, output: m, expected: probeVideo(m) });
      run('ffmpeg', ['-y', '-loglevel', 'error', '-i', m, '-i', AUDIO, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-tag:v', 'hvc1', '-af', 'apad', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', staged]);
    }
    publishVideos(outputs);
    for (const { output } of outputs) console.log('muxed', output);
  }
  process.exit(0);
}

// ------------------------------------------------------------------ static server (film fetches nothing; data.js is generated)
// Serves only film resources, by the policy in static_files.mjs (shared with player.mjs).
const server = http.createServer((req, res) => {
  const f = hostOk(req, server.address().port) && (req.method === 'GET' || req.method === 'HEAD') ? filmFile(ROOT, req.url) : null;
  if (!f) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': mimeOf(f) });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// WebGL films (timeline.json "webgl": true or --gpu) run Chromium on the GPU (ANGLE Metal on macOS): a three.js frame with
// post-processing costs ~95 ms there against ~1.4 s on the default software rasteriser (SwiftShader), and both are
// deterministic per t (lab 2026-10-06). The backend is fixed for the whole render: Metal and SwiftShader pixels differ.
const GPU = has('gpu') || TL.webgl === true || TL.papercraft === true;   // papercraft worlds (lib/papercraft.js) are WebGL pages too
const GPU_ARGS = process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan'];
const launchedAt = Date.now();
const browser = await chromium.launch({ args: ['--force-color-profile=srgb', '--disable-lcd-text', '--font-render-hinting=none', '--disable-gpu-vsync', ...(GPU ? GPU_ARGS : [])] });
const LAUNCH_S = (Date.now() - launchedAt) / 1000;   // a render worker pays this again (--perf forecast)

async function openFilm(fmt, variant = null) {
  const opened = Date.now();
  const [W, H] = SIZES[fmt];
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  // B-roll inputs must come from the underlying film, never an older generated bridge.
  if (process.env.MF_BROLL_CAPTURE === '1') await page.addInitScript(() => {
    let timeline;
    Object.defineProperty(window, 'TL', {
      configurable: true,
      get: () => timeline,
      set: (value) => { timeline = { ...value, broll: [] }; },
    });
  });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text()); });
  page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
  await page.goto(`http://127.0.0.1:${server.address().port}/film/index.html?fmt=${fmt}${variant ? '&variant=' + encodeURIComponent(variant) : ''}`);
  await page.waitForFunction(() => window.READY, null, { timeout: 120000 });
  await page.evaluate(() => window.READY);
  const cdp = await page.context().newCDPSession(page);
  const info = await page.evaluate(() => ({ DUR: window.DURATION, FPS: window.FPS, CUTS: window.CUTS || [], BEATS: window.BEATS || {} }));
  // hold = the time of the output frame this shot belongs to (motion-blur sub-frames share it): footage.js picks the
  // recording's frame from it, so a 25 fps source is never averaged across two of its own frames
  const png = async (t, hold = t) => {
    await page.evaluate(([t, hold]) => { window.FRAME_T = hold; return window.seek(t, hold); }, [t, hold]);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    return Buffer.from(data, 'base64');
  };
  return { page, png, W, H, ...info, openS: (Date.now() - opened) / 1000 };
}

// a time as --at and timeline "plates" take it: seconds, a mark, or mark±seconds (s2b+1.5). A mark whose own name ends in
// -<number> (scene-2) is taken whole, not as scene − 2.
async function timeOf(F, at) {
  const s = String(at).trim();
  if (typeof at === 'number' || !isNaN(+s)) return +s;
  return F.page.evaluate((s) => {
    if (C.TL.marks && s in C.TL.marks) return C.bt(s);
    const m = s.match(/^(.*?)([+-]\d*\.?\d+)$/);
    return m ? C.bt(m[1]) + +m[2] : C.bt(s);   // C.bt throws on an unknown mark
  }, s);
}

function ffmpeg(a) {
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a], { stdio: ['pipe', 'inherit', 'inherit'] });
  return watchEncoder(p);
}
// wait for each frame to be flushed: on macOS a large buffer still queued when stdin.end() runs can reach ffmpeg cut short
const write = writeFrame;

// ------------------------------------------------------------------ video: frames → ffmpeg
const VIDEO = !['sheet', 'verify', 'at', 'lint', 'seams', 'story', 'perf', 'plates'].some(has);
const CRF = +opt('crf', DRAFT ? 22 : 16);   // --crf 0 = lossless (x264 needs its own profile for that: used to prove parallel == serial)
// Finish (timeline.json "finish", CLI flags override): frames reach ffmpeg as 16-bit RGB (the motion-blur average keeps its
// fractions), are optionally debanded and graded with a .cube LUT in 16 bits, and are dithered (error diffusion) only at the
// last step down to 8 bits. Grain is added in Node from the ABSOLUTE frame number, so serial and parallel renders match
// (ffmpeg's noise filter counts frames per process and would repeat its pattern at every chunk). --master also writes
// renders/<fmt>_master.mp4: HEVC 10-bit, hvc1, from the same frames. Measured 2026-10-06: deband in 16 bit + dither cures
// gradient banding at ~2× stream size; grain against banding costs 34–244× and does not cure it.
const FIN = { deband: true, lut: null, grain: 0, master: false, ...(TL.finish || {}) };
if (has('deband')) FIN.deband = opt('deband') === true ? true : +opt('deband');
if (has('lut')) FIN.lut = opt('lut');
if (has('grain')) FIN.grain = +opt('grain');
if (has('master')) FIN.master = true;
if (has('no-finish')) Object.assign(FIN, { deband: false, lut: null, grain: 0 });
const HI = !DRAFT;                                    // 16-bit pipe for finals and clips; drafts stay 8-bit and fast
if (FIN.lut) { FIN.lut = path.resolve(ROOT, FIN.lut); if (!fs.existsSync(FIN.lut)) { console.error('LUT not found:', FIN.lut); process.exit(1); } }
const TAGS = 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv';
const finishChain = () => {
  if (!HI) return TAGS;          // 8-bit draft: tag only (the matrix follows the tags)
  const f = ['format=gbrp16le'];
  if (FIN.deband) { const th = FIN.deband === true ? 0.02 : FIN.deband; f.push(`deband=1thr=${th}:2thr=${th}:3thr=${th}:range=16:blur=1`); }
  if (FIN.lut) f.push(`lut3d=file='${FIN.lut.replace(/'/g, "\\'")}':interp=tetrahedral`);
  return f.join(',');
};
const toYUV = (pix) => `scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int:sws_dither=ed,format=${pix},${TAGS}`;
const x264 = () => ['-c:v', 'libx264', '-preset', DRAFT ? 'veryfast' : 'slow', '-crf', String(CRF), '-pix_fmt', 'yuv420p', ...(CRF ? ['-profile:v', 'high'] : []),
  '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
const x265 = () => ['-c:v', 'libx265', '-preset', 'slow', '-crf', String(CRF || 0), '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1',
  '-x265-params', `colorprim=bt709:transfer=bt709:colormatrix=bt709:range=limited:log-level=error${CRF ? '' : ':lossless=1'}`];
const masterOf = (out) => out.replace(/\.mp4$/, '_master.mp4');
const videoParams = (F) => {
  const fps = +opt('fps', ANIMATIC ? 12 : DRAFT ? 30 : F.FPS);
  const blur = !DRAFT && String(opt('blur', '1')) !== '0';
  const [a, b] = has('range') ? String(opt('range')).split(',').map(Number) : [0, F.DUR];
  return { fps, blur, a, b, N: Math.round((b - a) * fps) };
};

// Adaptive 180° motion blur: each frame is probed at two shutter points; the mean pixel difference sets how many
// sub-frames to average (2 when static → 24 on the fastest moves). Sub-frames sit symmetrically around the frame
// time and never straddle a hard cut (window.CUTS), so a cut is never double-exposed.
// grain: monochrome, triangular noise from a hash of (absolute frame, pixel), weighted to the midtones (0 at black and white)
const hash = (x) => { x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); return (x ^ (x >>> 16)) >>> 0; };
function addGrain(px, W, H, frame, amp) {   // px: Uint16Array RGB, amp in 8-bit steps
  const A = amp * 257 / 0x100000000, seed = Math.imul(frame + 1, 0x9e3779b9);
  for (let p = 0, q = 0; p < W * H; p++, q += 3) {
    const l = (px[q] * 0.2126 + px[q + 1] * 0.7152 + px[q + 2] * 0.0722) / 65535, w = 4 * l * (1 - l);
    if (w < 0.02) continue;
    const h = hash(p ^ seed), n = ((h & 0xffff) + (h >>> 16) - 65535) * 65536 * A * w;   // triangular, sd ≈ 0.41 amp
    for (let c = 0; c < 3; c++) { const v = px[q + c] + n; px[q + c] = v < 0 ? 0 : v > 65535 ? 65535 : v; }
  }
}

// The shutter, the probe and the shot are shared by renderFrames and --perf, so the forecast measures the final's own path.
const SHUTTER = 0.5, MIN_SUB = 2, MAX_SUB = 24;
// sample time of shutter point u ∈ [0, 1] of the output frame at tc; never across a hard cut (window.CUTS)
function shutter(F, fps) {
  const clampCut = (tc, ts) => {
    for (const c of F.CUTS) {
      if (tc < c && ts >= c) return c - 1e-4;
      if (ts < c && tc >= c) return c;
    }
    return ts;
  };
  return (tc, u) => clampCut(tc, Math.max(0, Math.min(F.DUR - 1e-6, tc + (u - 0.5) * SHUTTER / fps)));
}
// the probe: mean pixel difference between the shutter points 0.25 and 0.75 → how many sub-frames to average
function subFrames(x, y) {
  let d = 0; for (let q = 0; q < x.length; q += 97) d += Math.abs(x[q] - y[q]); d /= x.length / 97;
  return d < 0.35 ? MIN_SUB : Math.min(MAX_SUB, Math.max(4, Math.round(4 + d * 1.6)));
}
// one decoded screenshot (seek + capture + PNG decode); a short image from Chromium is reshot up to 3 times
async function grab(F, t, hold, n, i) {
  let im = decodePNG(await F.png(t, hold));
  for (let r = 0; im.length !== n && r < 3; r++) { console.error(`\n[frame ${i}] screenshot ${im.length} bytes, expected ${n}: reshooting`); im = decodePNG(await F.png(t, hold)); }
  if (im.length !== n) throw new Error(`frame ${i}: screenshot size mismatch`);
  return im;
}

// Adaptive 180° motion blur: each frame is probed at two shutter points; the mean pixel difference sets how many
// sub-frames to average (2 when static → 24 on the fastest moves). Sub-frames sit symmetrically around the frame
// time and never straddle a hard cut (window.CUTS), so a cut is never double-exposed.
async function renderFrames(F, { fps, blur, a }, i0, i1, sink, hist, tick) {
  const at = shutter(F, fps);
  const n = F.W * F.H * 3, acc = new Uint16Array(n), buf = Buffer.alloc(n);   // 24 × 255 fits in 16 bits
  const out16 = HI ? new Uint16Array(n) : null;
  const emit = async (frame) => {
    if (FIN.grain > 0) addGrain(out16, F.W, F.H, frame, FIN.grain);
    await write(sink, Buffer.from(out16.buffer.slice(0)));   // rgb48le: host is little-endian (x86-64, arm64)
  };
  for (let i = i0; i < i1; i++) {
    const tc = a + i / fps, frame = Math.round(tc * fps);
    if (!blur) {
      const im = await grab(F, tc, tc, n, i);
      if (!HI) { await write(sink, Buffer.from(im.buffer)); }
      else { for (let q = 0; q < n; q++) out16[q] = im[q] * 257; await emit(frame); }
    } else {
      const shot = (u) => grab(F, at(tc, u), tc, n, i);
      const x = await shot(0.25), y = await shot(0.75);
      const SUB = subFrames(x, y);
      hist[SUB] = (hist[SUB] || 0) + 1;
      if (SUB === 2) {
        if (HI) { for (let q = 0; q < n; q++) out16[q] = ((x[q] + y[q]) * 257 + 1) >> 1; }
        else { for (let q = 0; q < n; q++) buf[q] = (x[q] + y[q] + 1) >> 1; }   // = Math.round((x + y) / 2)
      } else {
        acc.fill(0);
        for (let k = 0; k < SUB; k++) { const im = await shot((k + 0.5) / SUB); for (let q = 0; q < n; q++) acc[q] += im[q]; }
        if (HI) { const m = 257 / SUB; for (let q = 0; q < n; q++) out16[q] = acc[q] * m + 0.5; }   // the average keeps its fractions
        else { const S2 = 2 * SUB; for (let q = 0; q < n; q++) buf[q] = ((acc[q] << 1) + SUB) / S2 | 0; }   // = Math.round(acc / SUB)
      }
      if (HI) await emit(frame); else await write(sink, buf);
    }
    tick(i);
  }
}

function encoder(F, fps, out, audio) {
  const input = ['-f', 'rawvideo', '-pix_fmt', HI ? 'rgb48le' : 'rgb24', '-s', `${F.W}x${F.H}`, '-framerate', String(fps), '-probesize', '100M', '-i', '-', ...(audio ? ['-i', audio] : [])];
  const aud = audio ? ['-map', '1:a', '-af', 'apad', '-c:a', 'aac', '-b:a', '320k', '-shortest'] : [];
  const fc = FIN.master && HI
    ? `[0:v]${finishChain()},split=2[f1][f2];[f1]${toYUV('yuv420p')}[v8];[f2]${toYUV('yuv420p10le')}[v10]`
    : `[0:v]${HI ? finishChain() + ',' + toYUV('yuv420p') : (ANIMATIC ? `scale=${F.W >= F.H ? '-2:480' : '480:-2'}:flags=bilinear,` : '') + TAGS}[v8]`;
  return ffmpeg([...input, '-filter_complex', fc,
    '-map', '[v8]', ...aud, ...x264(), '-movflags', '+faststart', out,
    ...(FIN.master && HI ? ['-map', '[v10]', ...aud, ...x265(), '-movflags', '+faststart', masterOf(out)] : []),
  ]);
}

const WORKERS = (() => {
  const w = opt('workers', 'auto');
  if (w !== 'auto' && w !== true) return Math.max(1, +w | 0);
  return Math.max(1, Math.min(4, (os.availableParallelism?.() || os.cpus().length) - 4));
})();

async function renderVideo(F, fmt, t0) {
  const P = videoParams(F);
  const out = path.join(ROOT, 'renders', has('range') ? `clip_${fmt}_${P.a}-${P.b}.mp4` : `${ANIMATIC ? 'animatic_' : DRAFT ? 'draft_' : ''}${fmt}.mp4`);
  mkdir(path.dirname(out));
  const staged = stagingPath(out);
  const withAudio = hasAudio && !has('range');
  const hist = {};
  const chunk = Math.max(1, Math.round(+opt('chunk', 4) * P.fps));
  const chunks = [];
  for (let i = 0; i < P.N; i += chunk) chunks.push([i, Math.min(P.N, i + chunk)]);
  const K = Math.min(WORKERS, chunks.length);
  if (K <= 1) {
    const { p, done } = encoder(F, P.fps, staged, withAudio ? AUDIO : null);
    try {
      await renderFrames(F, P, 0, P.N, p.stdin, hist, (i) => { if (i % 60 === 0) process.stdout.write(`\r${fmt} frame ${i}/${P.N}  ${((Date.now() - t0) / 1000).toFixed(0)}s   `); });
      p.stdin.end(); await done;
    } catch (error) { p.kill(); await done.catch(() => {}); throw error; }
  } else {
    await F.page.close(); F.page = { close: async () => {} };          // the parent only coordinates
    const partsDir = path.join(ROOT, 'renders/.parts', `${path.basename(out, '.mp4')}-${process.pid}`); mkdir(partsDir);
    const parts = chunks.map((_, k) => path.join(partsDir, `p${String(k).padStart(4, '0')}.mp4`));
    let next = 0, framesDone = 0, failed = null, lastLog = 0;
    const completed = new Set(), children = [];
    const self = fileURLToPath(import.meta.url);
    await new Promise((resolve, reject) => {
      let alive = K;
      const fail = (error) => {
        if (failed) return;
        failed = error;
        for (const child of children) child.kill();
        reject(error);
      };
      for (let w = 0; w < K; w++) {
        const child = fork(self, argv, { env: { ...process.env, MF_WORKER: '1', MF_FMT: fmt }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
        children.push(child);
        const state = { pending: null, quitting: false };
        const give = () => {
          if (failed) return;
          if (next >= chunks.length) { state.quitting = true; return child.send({ quit: true }, (error) => { if (error) fail(error); }); }
          const k = next++; state.pending = k;
          child.send({ k, i0: chunks[k][0], i1: chunks[k][1], out: parts[k] }, (error) => { if (error) fail(error); });
        };
        child.on('message', (m) => {
          if (failed) return;
          if (m.ready || m.done !== undefined) {
            if (m.done !== undefined) {
              if (m.done !== state.pending || completed.has(m.done)) return fail(new Error('unexpected completed render chunk'));
              completed.add(m.done); state.pending = null;
            } else if (state.pending !== null || state.quitting) return fail(new Error('unexpected worker ready'));
            if (m.hist) for (const [s, c] of Object.entries(m.hist)) hist[s] = (hist[s] || 0) + c;
            give();
          }
          if (m.frames) {
            framesDone += m.frames;
            if (Date.now() - lastLog > 2000) { lastLog = Date.now(); process.stdout.write(`\r${fmt} frame ${framesDone}/${P.N}  ${K} workers  ${((Date.now() - t0) / 1000).toFixed(0)}s   `); }
          }
        });
        child.on('error', fail);
        child.on('exit', (code, signal) => {
          const error = workerExitError(code, signal, state);
          if (error) fail(error);
          if (--alive === 0 && !failed) {
            if (completed.size !== chunks.length) fail(new Error('render workers left unfinished chunks'));
            else resolve();
          }
        });
      }
    });
    const list = path.join(partsDir, 'list.txt');
    fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
    const join = (lst, dst) => run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst, ...(withAudio ? ['-i', AUDIO, '-map', '0:v', '-map', '1:a', '-af', 'apad', '-c:a', 'aac', '-b:a', '320k', '-shortest'] : []),
      '-c:v', 'copy', ...(dst === staged ? [] : ['-tag:v', 'hvc1']), '-movflags', '+faststart', dst]);
    join(list, staged);
    if (FIN.master && HI) {
      const listM = path.join(partsDir, 'list_master.txt');
      fs.writeFileSync(listM, parts.map((p) => `file '${masterOf(p).replace(/'/g, "'\\''")}'`).join('\n'));
      join(listM, masterOf(staged));
    }
    fs.rmSync(partsDir, { recursive: true, force: true });
    try { fs.rmdirSync(path.join(ROOT, 'renders/.parts')); } catch {}
  }
  if (process.exitCode) throw new Error('render reported page errors; final output was not replaced');
  const expected = { frames: P.N, fps: P.fps, ...(!ANIMATIC ? { width: F.W, height: F.H } : {}) };
  const outputs = [{ staged, output: out, expected }];
  if (FIN.master && HI) outputs.push({ staged: masterOf(staged), output: masterOf(out), expected });
  publishVideos(outputs);
  console.log(`\nwrote ${path.relative(ROOT, out)}  ${P.N} frames @ ${P.fps} fps${P.blur ? '  sub-frames ' + JSON.stringify(hist) : ''}${withAudio ? '  + ' + path.relative(ROOT, AUDIO) : '  (silent)'}  ${K > 1 ? K + ' workers  ' : ''}${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

// ------------------------------------------------------------------ worker process: renders the chunks it is given
if (process.env.MF_WORKER) {
  const F = await openFilm(process.env.MF_FMT);
  const P = videoParams(F);
  process.on('message', async (m) => {
    if (m.quit) { await F.page.close(); await browser.close(); server.close(); process.exit(0); }
    try {
      const hist = {}; let since = 0;
      const { p, done } = encoder(F, P.fps, m.out, null);
      try {
        await renderFrames(F, P, m.i0, m.i1, p.stdin, hist, () => { if (++since === 30) { process.send({ frames: since }); since = 0; } });
        p.stdin.end(); await done;
      } catch (error) { p.kill(); await done.catch(() => {}); throw error; }
      if (process.exitCode) throw new Error('worker reported page errors');
      if (since) process.send({ frames: since });
      process.send({ done: m.k, hist });
    } catch (e) { console.error('[worker]', e.message); process.exit(1); }
  });
  process.send({ ready: true });
} else {
// one time per beat, `phase` of a beat after it (0.25: the reaction is visible; 0.6: text has landed)
function beatTimes(F, phase) {
  const grid = F.BEATS.beats && F.BEATS.beats.length ? F.BEATS.beats : [];
  const period = F.BEATS.beat || 60 / TL.bpm;
  const beatT = (i) => grid[i] ?? (grid.length ? grid[grid.length - 1] + (i - grid.length + 1) * period : i * period);
  const times = [];
  for (let i = 0; beatT(i) < F.DUR - 0.5 / F.FPS; i++) times.push(Math.min(F.DUR - 1 / F.FPS, beatT(i) + phase * period));
  return times;
}

// --lint: every text element visible at each beat. Size = font-size × the live scale (camera included), at a 1080 px short side.
// Contrast = WCAG ratio of the text colour (composited by its opacity) against the median of the pixels in its box that are
// farthest from that colour (the background it actually sits on). Masked or clipped words (< 30 % of the box inside the
// clipping ancestors) and words under another layer (hit test at three points) are skipped.
const PAGE_TEXT = () => {
  const out = [], vw = innerWidth, vh = innerHeight, ctx = document.createElement('canvas').getContext('2d');   // ink metrics
  const groupOf = (el) => el.closest('.line, .cap') || el;
  // hit testing sees only what paints: transparent full-frame scene roots and canvases must not count as "on top",
  // nor do layers faded out (elementFromPoint ignores visibility, not opacity: a later scene's hidden button would cover the frame)
  const paints = (el, s) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || /^(IMG|SVG|VIDEO)$/i.test(el.tagName)
    || s.backgroundImage !== 'none' || !/rgba\(.*,\s*0\)$|transparent/.test(s.backgroundColor);
  const saved = [], opOf = new Map([[document.body, 1]]);
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el), o = (opOf.get(el.parentElement) ?? 1) * parseFloat(s.opacity);
    opOf.set(el, o);
    saved.push([el, el.style.pointerEvents]);
    el.style.pointerEvents = o >= 0.5 && el.checkVisibility({ visibilityProperty: true }) && paints(el, s) ? 'auto' : 'none';
  }
  for (const el of document.querySelectorAll('body *')) {
    if (!el.checkVisibility || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    if (!own) continue;
    const cs = getComputedStyle(el), er = el.getBoundingClientRect();
    // the glyphs' own box (text nodes), not the element's: a caption box is wider than its words. r is the Range box (the
    // font's content area: contrast samples, hit tests and seams use it); ink is the letters themselves, for the cut check:
    // a content area is taller than a tight line-height plus mask padding, so every masked headline read as ~7 % cut by
    // its own .line while its letters sat whole inside the mask.
    let r = null, ink = null;
    const grow = (b, l, t, rr, bb) => b ? { left: Math.min(b.left, l), top: Math.min(b.top, t), right: Math.max(b.right, rr), bottom: Math.max(b.bottom, bb) } : { left: l, top: t, right: rr, bottom: bb };
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) {
      const rg = document.createRange(); rg.selectNodeContents(n);
      const m = ctx.measureText(n.textContent.trim()), fa = m.fontBoundingBoxAscent, fd = m.fontBoundingBoxDescent;
      for (const q of rg.getClientRects()) {   // one rect per line fragment; ink = baseline − ascent … baseline + descent
        if (!q.width || !q.height) continue;
        r = grow(r, q.left, q.top, q.right, q.bottom);
        const k = fa + fd > 0 ? q.height / (fa + fd) : 0;   // CSS px → screen px (camera scale included)
        ink = k ? grow(ink, q.left, q.top + (fa - m.actualBoundingBoxAscent) * k, q.right, q.top + (fa + m.actualBoundingBoxDescent) * k) : grow(ink, q.left, q.top, q.right, q.bottom);
      }
    }
    if (!r || r.right - r.left < 2 || r.bottom - r.top < 2) continue;
    const frame = (b) => ({ l: Math.max(0, b.left), t: Math.max(0, b.top), r: Math.min(vw, b.right), b: Math.min(vh, b.bottom) });
    const cut = (v, box) => ({ l: Math.max(v.l, box.l), t: Math.max(v.t, box.t), r: Math.min(v.r, box.r), b: Math.min(v.b, box.b) });
    let op = 1, vis = frame(r), inkVis = frame(ink), unknownClip = false;
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a); op *= parseFloat(s.opacity);
      const clipped = s.clipPath !== 'none', over = a !== el && s.overflow !== 'visible';
      if (!clipped && !over) continue;
      const q = a.getBoundingClientRect(); let box = { l: q.left, t: q.top, r: q.right, b: q.bottom };
      if (clipped) {   // inset(top right bottom left [round …]) in px or %: shrink the box; any other shape → skip the item
        const m = s.clipPath.match(/^inset\(([^)]*?)(?:\s+round[^)]*)?\)$/);
        if (!m) { unknownClip = true; break; }
        const v = m[1].trim().split(/\s+/).map((x, i) => x.endsWith('%') ? parseFloat(x) / 100 * (i % 2 ? q.width : q.height) : parseFloat(x));
        const [it, ir, ib, il] = [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];
        const sx = a.offsetWidth ? q.width / a.offsetWidth : 1, sy = a.offsetHeight ? q.height / a.offsetHeight : 1;
        box = { l: q.left + il * sx, t: q.top + it * sy, r: q.right - ir * sx, b: q.bottom - ib * sy };
      }
      vis = cut(vis, box); inkVis = cut(inkVis, box);
    }
    const area = Math.max(0, vis.r - vis.l) * Math.max(0, vis.b - vis.t);
    if (unknownClip || op < 0.5 || area < 0.3 * (r.right - r.left) * (r.bottom - r.top)) continue;
    const cy = (vis.t + vis.b) / 2, hit = [0.25, 0.5, 0.75].some((f) => { const h = document.elementFromPoint(vis.l + (vis.r - vis.l) * f, cy); return h && (h === el || el.contains(h)); });
    if (!hit) continue;   // another layer is on top of it here
    const scale = el.offsetWidth ? er.width / el.offsetWidth : 1;
    const g = groupOf(el);
    const all = [...document.querySelectorAll('*')];
    out.push({ text: own, group: g === el ? own : g.innerText.replace(/\s+/g, ' ').trim(), gid: all.indexOf(g), idx: all.indexOf(el),
      cap: !!el.closest('.cap'), px: parseFloat(cs.fontSize) * scale, color: cs.color, op, box: vis, glyph: { l: r.left, t: r.top, r: r.right, b: r.bottom },
      inkBox: inkVis, ink: { l: ink.left, t: ink.top, r: ink.right, b: ink.bottom }, crop: !!el.closest('[data-crop]') });
  }
  for (const [el, v] of saved) el.style.pointerEvents = v;
  return out;
};
// --lint overlap: what a viewer reads as a bug — a word lying on another word, or on a graphic mark (play button, stamp,
// icon, avatar: an SVG or IMG up to 40 % of the short side, or anything marked data-mark). The text items come from PAGE_TEXT
// (only words that are on top at their hit points). Pairs where one element contains the other are one object (a button
// and its label) and are skipped. A pair counts when the intersection is > 15 % of the smaller box.
const PAGE_OVERLAP = (items) => {
  const all = [...document.querySelectorAll('*')], vis = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const opOf = (e) => { let o = 1; for (let a = e; a && a !== document.body; a = a.parentElement) o *= parseFloat(getComputedStyle(a).opacity); return o; };
  const lim = 0.4 * Math.min(innerWidth, innerHeight), box = (q) => ({ l: q.left, t: q.top, r: q.right, b: q.bottom });
  const marks = [...document.querySelectorAll('svg, img, [data-mark]')].filter((e) => !(e.parentElement && e.parentElement.closest('svg')) && vis(e) && opOf(e) >= 0.5)
    .map((e) => ({ e, b: box(e.getBoundingClientRect()), name: e.getAttribute('data-mark') || e.getAttribute('src') || e.tagName.toLowerCase() }))
    .filter((m) => m.b.r - m.b.l >= 16 && m.b.b - m.b.t >= 16 && (m.e.hasAttribute('data-mark') || Math.max(m.b.r - m.b.l, m.b.b - m.b.t) <= lim));
  const inter = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  const area = (a) => Math.max(1, (a.r - a.l) * (a.b - a.t)), out = [];
  // one object: a button and its label, inline siblings of one text block (a prompt's «›» and its line, a word's letters)
  const related = (x, y) => x.contains(y) || y.contains(x) || (x.parentElement && x.parentElement === y.parentElement);
  for (let i = 0; i < items.length; i++) {
    const A = items[i], ea = all[A.idx]; if (!ea) continue;
    for (let j = i + 1; j < items.length; j++) {
      const Bq = items[j], eb = all[Bq.idx]; if (!eb || A.gid === Bq.gid || related(ea, eb)) continue;
      const k = inter(A.inkBox, Bq.inkBox) / Math.min(area(A.inkBox), area(Bq.inkBox));
      if (k > 0.15) out.push({ a: A.group, b: Bq.group, what: 'text', k, ia: A.idx, ib: Bq.idx });
    }
    for (const m of marks) {
      if (ea.closest('svg') || related(ea, m.e) || (ea.closest('[data-mark]') && ea.closest('[data-mark]').contains(m.e))) continue;
      const k = inter(A.inkBox, m.b) / Math.min(area(A.inkBox), area(m.b));
      if (k > 0.15) out.push({ a: A.group, b: m.name, what: 'mark', k, ia: A.idx });
    }
  }
  return out;
};
// --lint align: a free-standing label (a filled pill or plate with text, not inside a card) sits on nobody's axis. It is
// fine centred on the object right above or below it (gap ≤ 140 px, overlapping in x), flush with that object's left or right
// edge when the label is wider than a third of it, or centred on the frame. Anything else reads as «stuck to the left».
const PAGE_ALIGN = () => {
  const W = innerWidth, H = innerHeight, out = [], filled = (s) => s.backgroundColor && !/rgba\(.*,\s*0\)$|transparent/.test(s.backgroundColor);
  const vis = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const big = (q) => q.width * q.height >= 0.6 * W * H;
  const els = [...document.querySelectorAll('body *')].filter((e) => !e.closest('.cap, svg') && vis(e));
  const boxes = els.map((e) => ({ e, q: e.getBoundingClientRect(), s: getComputedStyle(e) })).filter((x) => x.q.width > 4 && x.q.height > 4);
  const freeStanding = (e) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const q = a.getBoundingClientRect(); if (!big(q) && filled(getComputedStyle(a))) return false; } return true; };
  const cand = boxes.filter(({ e, q, s }) => filled(s) && q.height <= 0.075 * Math.max(W, H) && q.width <= 0.7 * W && e.innerText.trim()
    && parseFloat(s.opacity) >= 0.5 && freeStanding(e));
  // labels standing in one row (same band, ≤ 40 px apart) are one unit: the row is centred, not each chip
  const rows = [];
  for (const c of cand.sort((a, b) => a.q.left - b.q.left)) {
    const r = rows.find((r) => Math.abs(r.q.top - c.q.top) <= 12 && c.q.left - r.q.right <= 40);
    if (r) { r.q = { left: r.q.left, top: Math.min(r.q.top, c.q.top), right: Math.max(r.q.right, c.q.right), bottom: Math.max(r.q.bottom, c.q.bottom) }; r.text += ' · ' + c.e.innerText.trim(); r.members.push(c.e); }
    else rows.push({ e: c.e, q: { left: c.q.left, top: c.q.top, right: c.q.right, bottom: c.q.bottom }, text: c.e.innerText.trim(), members: [c.e] });
  }
  for (const R of rows) {
    const e = R.e, q = { ...R.q, width: R.q.right - R.q.left, height: R.q.bottom - R.q.top };
    const cx = (q.left + q.right) / 2, tol = 0.025 * Math.min(W, H);
    if (Math.abs(cx - W / 2) <= tol) continue;
    let obj = null, gap = 1e9;
    for (const O of boxes) {
      if (R.members.some((m) => O.e === m || O.e.contains(m) || m.contains(O.e)) || big(O.q) || O.q.width * O.q.height < 3 * q.width * q.height) continue;
      if (!filled(O.s) && !/^(IMG|svg|VIDEO|CANVAS)$/i.test(O.e.tagName)) continue;
      if (Math.min(O.q.right, q.right) - Math.max(O.q.left, q.left) <= 0) continue;
      const g = q.top >= O.q.bottom ? q.top - O.q.bottom : O.q.top >= q.bottom ? O.q.top - q.bottom : 1e9;
      if (g <= 140 && g < gap) { gap = g; obj = O.q; }
    }
    if (obj) {
      const oc = (obj.left + obj.right) / 2, wide = q.width > obj.width / 3;
      if (Math.abs(cx - oc) <= tol || (wide && (Math.abs(q.left - obj.left) <= tol || Math.abs(q.right - obj.right) <= tol))) continue;
      out.push({ text: R.text.slice(0, 60), off: Math.round(cx - oc), axis: 'its object', box: { l: q.left, t: q.top, r: q.right, b: q.bottom } });
    } else out.push({ text: R.text.slice(0, 60), off: Math.round(cx - W / 2), axis: 'the frame', box: { l: q.left, t: q.top, r: q.right, b: q.bottom } });
  }
  return out;
};
// --lint fade: an animated element (C.reg / C.put) that appears or vanishes by opacity alone — it goes 0 → 1 (or 1 → 0)
// through several samples while its box, clip and filter stand still. That is the fade the cards ban: an entrance rises,
// unmasks, scales or cuts. Samples the whole film at FADE_HZ with seek() only, no screenshots. Captions (.cap), the cursor
// and anything under [data-fade] (a deliberate fade, explained in the style guide) are skipped, and so is anything smaller
// than 0.5 % of the frame.
const FADE_HZ = 15;
const PAGE_FADE = async (ts) => {
  const els = (window.__fadeEls ||= [...document.querySelectorAll('body *')].filter((e) => e._reg && !e.closest('.cap, [data-fade]')));
  const out = [];
  for (const t of ts) {
    const p = window.seek(t); if (p) await p;
    out.push(els.map((e) => {
      if (!e.isConnected || !e.checkVisibility({ visibilityProperty: true })) return null;
      const s = getComputedStyle(e), r = e.getBoundingClientRect();
      return [+parseFloat(s.opacity).toFixed(3), Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), Math.round(r.width), Math.round(r.height), s.clipPath + '|' + s.filter];
    }));
  }
  return { out, names: els.map((e) => (e.dataset.scene ? `scene ${e.dataset.scene}` : (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50) || `<${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : ''}>`)) };
};
async function fades(F) {
  const ts = []; for (let t = 0; t < F.DUR - 0.5 / F.FPS; t += 1 / FADE_HZ) ts.push(+t.toFixed(4));
  const S = []; let names = [];
  for (let i = 0; i < ts.length; i += 120) { const r = await F.page.evaluate(PAGE_FADE, ts.slice(i, i + 120)); S.push(...r.out); names = r.names; }
  const area = F.W * F.H, found = [];
  for (let k = 0; k < names.length; k++) {
    const o = S.map((row) => (row[k] ? row[k][0] : 0)), g = S.map((row) => row[k]);
    for (let i = 0; i + 1 < o.length; i++) for (const dir of [1, -1]) {
      // a run from fully hidden to fully shown (dir 1), or back (dir -1), with ≥ 2 samples in between: a gradual fade
      const lo = (x) => x <= 0.05, hi = (x) => x >= 0.9;
      if (!(dir > 0 ? lo(o[i]) && !lo(o[i + 1]) : hi(o[i]) && !hi(o[i + 1]))) continue;
      let j = i + 1;
      while (j < o.length && !(dir > 0 ? hi(o[j]) : lo(o[j])) && (o[j] - o[j - 1]) * dir >= -0.02) j++;
      if (j >= o.length || !(dir > 0 ? hi(o[j]) : lo(o[j])) || j - i - 1 < 2) continue;
      const shown = g.slice(i, j + 1).filter((x) => x && x[0] > 0.05), ref = dir > 0 ? g[j] : g[i];
      if (!ref || ref[3] * ref[4] < 0.005 * area) continue;
      const still = shown.every((x) => Math.abs(x[1] - ref[1]) < 4 && Math.abs(x[2] - ref[2]) < 4
        && Math.abs(x[3] - ref[3]) <= 0.03 * ref[3] + 1 && Math.abs(x[4] - ref[4]) <= 0.03 * ref[4] + 1 && x[5] === ref[5]);
      if (still) found.push({ name: names[k], t: ts[i], dur: ts[j] - ts[i], dir });
    }
  }
  return { found, samples: ts.length, els: names.length };
}

// --lint: real screens (img ≥ 200 px wide) cut at the LEFT or RIGHT by a clipping ancestor or the frame. A push must hold the
// screen whole across, or cut on a natural edge (mark that with data-crop="edge"; CAM.rig keep:false marks a pan "pan").
const PAGE_SIDECUT = () => [...document.images].filter((i) => i.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  .map((i) => {
    const r = i.getBoundingClientRect(); if (r.width < 200 || r.height < 60) return null;
    let l = Math.max(0, r.left), rr = Math.min(innerWidth, r.right), op = 1;
    for (let a = i; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a); op *= parseFloat(s.opacity);
      if (a !== i && s.overflow !== 'visible') { const q = a.getBoundingClientRect(); l = Math.max(l, q.left); rr = Math.min(rr, q.right); }
    }
    if (op < 0.5 || rr - l < 100 || i.closest('[data-crop]')) return null;
    const cutL = l - r.left, cutR = r.right - rr;
    return cutL > 2 || cutR > 2 ? { src: i.getAttribute('src'), l: r.left, cutL: Math.round(cutL), cutR: Math.round(cutR), pct: Math.round(100 * (cutL + cutR) / r.width) } : null;
  }).filter(Boolean);
const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// --seams: what the eye checks at a hard cut, measured: a cut reads
// clean when motion carries through it and a shared carrier (same text, same image) sits in the same place at the same size.
const PAGE_IMGS = () => [...document.images].filter((i) => i.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  .map((i) => { const r = i.getBoundingClientRect(); return { key: 'img:' + i.getAttribute('src'), box: { l: r.left, t: r.top, r: r.right, b: r.bottom } }; })
  .filter((x) => x.box.r - x.box.l > 8 && x.box.b - x.box.t > 8 && x.box.r > 0 && x.box.b > 0 && x.box.l < innerWidth && x.box.t < innerHeight);
async function carriers(F) {   // visible words and images, keyed by content
  const m = new Map();
  for (const it of await F.page.evaluate(PAGE_TEXT)) {   // per word, glyph box unclipped: a word half out of its mask is still the same word
    const k = `text:${it.text} (in «${it.group.slice(0, 40)}»)`;
    if (!m.has(k)) m.set(k, it.glyph);
  }
  for (const it of await F.page.evaluate(PAGE_IMGS)) m.set(it.key, it.box);
  return m;
}
const meanDiff = (x, y) => { let d = 0; for (let q = 0; q < x.length; q += 37) d += Math.abs(x[q] - y[q]); return d / (x.length / 37); };

// --perf: a forecast of the render before running it (a WebGL scene with 24 sub-frames otherwise shows its cost ten
// minutes into a final). Rows are the scenes over their visible windows, the frames each one is live on by paint()'s own
// rule ([from − pre, to + post) in beats), plus «(no scene)» for frames none covers. In each row --samples output frames,
// spread evenly, are shot the way renderFrames shoots them: a warm-up shot of the frame before (a render walks frames in
// order, so its caches are warm), then the two shutter probes, each timed (seek + screenshot + PNG decode: grab()).
// subFrames() of the probes is the sub-frame estimate; a frame costs 2 shots when still, 2 + SUB when blurred, 1 with blur
// off. A frame two windows share is split between their rows, so the column sums to the total. The forecast replays the
// chunk queue on --workers. Not counted: the encoder, the 16-bit average and the cores the workers share, so the parallel
// figure is a lower bound. Demo, M1, 3.5 s DOM film at 60 fps with blur (2026-11-28): one process 68 s forecast, 67 s real;
// 4 workers ≥ 33 s forecast, 44 s real.
const median = (v) => { const s = [...v].sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const clock = (s) => { const r = Math.round(s); return s < 90 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(r / 60)} min ${String(r % 60).padStart(2, '0')} s`; };
async function perf(F, fmt) {
  const P = videoParams(F), N = Math.max(1, Math.round(+opt('samples', 5)) || 5);
  if (!P.N) { console.log(`perf ${fmt}: no frames to render`); return { one: 0, par: 0 }; }
  const at = shutter(F, P.fps), n = F.W * F.H * 3, round = (x, k = 1) => +x.toFixed(k);
  const kind = has('range') ? `clip ${P.a}–${P.b} s` : ANIMATIC ? 'animatic' : DRAFT ? 'draft' : 'final';
  const times = Array.from({ length: P.N }, (_, i) => P.a + i / P.fps);
  const L = await F.page.evaluate(([a, fps, count]) => {
    const live = C.SCENES.map(() => []);
    for (let i = 0; i < count; i++) {
      const b = C.beatAt(Math.max(0, Math.min(C.DUR - 1e-6, a + i / fps)));
      C.SCENES.forEach((S, k) => { if ((C.beatOf(S.from) <= 0 || b >= C.beatOf(S.from) - S.pre) && b < C.beatOf(S.to) + S.post) live[k].push(i); });
    }
    return C.SCENES.map((S, k) => ({ name: S.name || `scene ${k + 1}`, from: C.beatOf(S.from) <= 0 ? 0 : C.bt(C.beatOf(S.from) - S.pre),
      to: Math.min(C.DUR, C.bt(C.beatOf(S.to) + S.post)), idx: live[k] }));
  }, [P.a, P.fps, P.N]);
  const rows = L.filter((r) => r.idx.length).map((r) => ({ ...r, from: Math.max(r.from, P.a), to: Math.min(r.to, P.b) })), live = new Uint16Array(P.N);
  for (const r of rows) for (const i of r.idx) live[i]++;
  const gap = times.flatMap((_, i) => (live[i] ? [] : [i]));
  if (gap.length) { rows.push({ name: '(no scene)', from: times[gap[0]], to: times[gap.at(-1)] + 1 / P.fps, idx: gap }); for (const i of gap) live[i] = 1; }
  for (const r of rows) {
    const k = Math.min(N, r.idx.length), picks = [...new Set(Array.from({ length: k }, (_, j) => r.idx[Math.floor((j + 0.5) * r.idx.length / k)]))];
    Object.assign(r, { ms: [], sub: [], shots: [] });
    for (const i of picks) {
      const tc = times[i], prev = r.idx.includes(i - 1) ? times[i - 1] : tc;
      await F.png(P.blur ? at(prev, 0.75) : prev, prev);   // warm-up, not timed
      if (!P.blur) { const s0 = performance.now(); await grab(F, tc, tc, n, i); r.ms.push(performance.now() - s0); r.shots.push(1); continue; }
      const s0 = performance.now(), x = await grab(F, at(tc, 0.25), tc, n, i);
      const s1 = performance.now(), y = await grab(F, at(tc, 0.75), tc, n, i);
      r.ms.push(s1 - s0, performance.now() - s1);
      const SUB = subFrames(x, y); r.sub.push(SUB); r.shots.push(SUB === MIN_SUB ? 2 : 2 + SUB);
    }
    r.msMed = median(r.ms);
    r.perFrame = r.msMed * r.shots.reduce((s, x) => s + x, 0) / r.shots.length / 1000;
  }
  const cost = new Float64Array(P.N);
  for (const r of rows) { r.final = 0; for (const i of r.idx) { const c = r.perFrame / live[i]; cost[i] += c; r.final += c; } }
  const serial = cost.reduce((s, x) => s + x, 0);
  const chunkS = +opt('chunk', 4), chunk = Math.max(1, Math.round(chunkS * P.fps)), chunks = [];   // renderVideo's own split
  for (let i = 0; i < P.N; i += chunk) chunks.push(cost.subarray(i, Math.min(P.N, i + chunk)).reduce((s, x) => s + x, 0));
  const K = Math.min(WORKERS, chunks.length), busy = new Array(Math.max(1, K)).fill(0);
  for (const c of chunks) { const w = busy.indexOf(Math.min(...busy)); busy[w] += c; }   // each chunk to the worker free first
  const one = F.openS + serial, par = K > 1 ? F.openS + LAUNCH_S + F.openS + Math.max(...busy) : one;   // parent page, then worker Chromium + page
  const heavy = rows.reduce((h, r) => (r.final > h.final ? r : h), rows[0]);
  const subLabel = (r) => (!P.blur ? 'off' : r.sub.every((s) => s === MIN_SUB) ? String(MIN_SUB)
    : `${(r.sub.reduce((s, x) => s + x, 0) / r.sub.length).toFixed(1)} (${Math.min(...r.sub)}–${Math.max(...r.sub)})`);
  const w = Math.max(5, ...rows.map((r) => r.name.length));
  console.log(`perf ${fmt}: ${kind} ${F.W}×${F.H} @ ${P.fps} fps, blur ${P.blur ? 'on' : 'off'}, GPU ${GPU ? 'on' : 'off'} · ${N} frames per scene · page load ${F.openS.toFixed(1)} s`);
  console.log(`  ${'scene'.padEnd(w)}  ${'window, s'.padEnd(13)}  ms/shot  ${'sub-frames'.padEnd(12)}  ${(kind.split(' ')[0] + ', s').padStart(9)}`);
  for (const r of rows) console.log(`  ${r.name.padEnd(w)}  ${`${r.from.toFixed(2)}–${r.to.toFixed(2)}`.padEnd(13)}  ${r.msMed.toFixed(0).padStart(7)}  ${subLabel(r).padEnd(12)}  ${r.final.toFixed(1).padStart(9)}${r === heavy && rows.length > 1 ? '  ← heaviest' : ''}`);
  console.log(`forecast ${fmt}: ${clock(one)} in one process · ${K > 1 ? `≥ ${clock(par)} on ${K} workers (${chunks.length} chunks of ${chunkS} s)` : 'one chunk, no workers'}`
    + ` · heaviest: ${heavy.name}, ${Math.round(100 * heavy.final / (serial || 1))} % · encoder and shared cores not counted`);
  mkdir(path.join(ROOT, 'review'));
  fs.writeFileSync(path.join(ROOT, `review/perf_${fmt}.json`), JSON.stringify({
    fmt, mode: kind, size: [F.W, F.H], fps: P.fps, blur: P.blur, gpu: GPU, samples: N, frames: P.N,
    page_load_s: round(F.openS, 2), browser_launch_s: round(LAUNCH_S, 2),
    scenes: rows.map((r) => ({ name: r.name, window: [round(r.from, 3), round(r.to, 3)], frames: r.idx.length, ms_per_shot: round(r.msMed),
      ms: r.ms.map((x) => round(x)), sub_frames: r.sub, shots_per_frame: round(r.shots.reduce((s, x) => s + x, 0) / r.shots.length, 2),
      seconds: round(r.final, 2), share: round(r.final / (serial || 1), 3), heaviest: r === heavy })),
    forecast: { one_process_s: round(one), workers: K, chunks: chunks.length, chunk_s: chunkS, parallel_min_s: K > 1 ? round(par) : null,
      not_counted: 'encoder (x264/x265), 16-bit averaging and finish, cores shared between workers' },
  }, null, 1));
  return { one, par };
}

// ------------------------------------------------------------------ plates: stills a WebGL transition shows as a sheet
// timeline "plates": [{"name": "s3-end", "at": "s3_end-0.02"}] → assets/plates/<name>_<fmt>.png: one full-size frame each,
// no motion blur, shot like any frame (same GPU backend as the render). The film shows it through
// L.texture('assets/plates/<name>_<fmt>.png') (C.plate(name)). They are re-rendered here, before the format loop and so
// before any render worker starts: a plate is never older than the film it sits in. A file is written whole (temp file,
// then rename), so a page never loads half a PNG. A plate must not show another plate: it would be one run behind.
const PLATES = Array.isArray(TL.plates) ? TL.plates : TL.plates ? null : [];
function checkPlates() {
  const bad = (m) => { console.error(`timeline.json "plates": ${m}`); process.exit(1); };
  if (!PLATES) bad('must be a list of {"name": "s3-end", "at": seconds | mark | mark±seconds}');
  const seen = new Set();
  for (const p of PLATES) {
    if (!p || typeof p !== 'object') bad(`${JSON.stringify(p)} is not {"name", "at"}`);
    if (typeof p.name !== 'string' || !/^[A-Za-z0-9][\w.-]*$/.test(p.name)) bad(`name ${JSON.stringify(p.name)}: letters, digits, - _ . (it is a file name)`);
    if (seen.has(p.name)) bad(`"${p.name}" is listed twice`);
    seen.add(p.name);
    if (typeof p.at !== 'number' && (typeof p.at !== 'string' || !p.at.trim())) bad(`"${p.name}" has no "at" (seconds, a mark, or mark±seconds)`);
  }
}
async function renderPlates(formats) {
  checkPlates();
  const started = Date.now(), dir = path.join(ROOT, 'assets/plates'); mkdir(dir);
  for (const fmt of formats) {
    const F = await openFilm(fmt);
    for (const p of PLATES) {
      let t;
      try { t = await timeOf(F, p.at); } catch (e) { console.error(`plate "${p.name}": ${e.message.split('\n')[0]}`); process.exit(1); }
      if (!(t >= 0 && t < F.DUR)) console.warn(`plate "${p.name}": ${t.toFixed(3)} s is outside the film (0–${F.DUR} s), the nearest frame is used`);
      const out = path.join(dir, `${p.name}_${fmt}.png`), tmp = path.join(dir, `.${p.name}_${fmt}-${process.pid}.png`);
      fs.writeFileSync(tmp, await F.png(t)); fs.renameSync(tmp, out);
    }
    await F.page.close();
  }
  console.log(`plates: ${PLATES.length} × ${formats.join(', ')} → assets/plates/ in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
if (has('plates')) {
  if (!PLATES || !PLATES.length) { console.error('timeline.json "plates" is empty: [{"name": "s3-end", "at": "s3_end-0.02"}] — a still a transition shows'); process.exit(1); }
  await renderPlates(FORMATS);
  await browser.close(); server.close();
  process.exit(process.exitCode || 0);
}
// every other mode renders film frames: plates first. Not in a b-roll capture (broll.py): its page drops the b-roll, so
// its plates would be wrong for the film.
if ((!PLATES || PLATES.length) && !has('no-plates') && process.env.MF_BROLL_CAPTURE !== '1') await renderPlates(FORMATS);

const cutsFile = path.join(ROOT, 'review/cuts.json');
const PERF = [];
for (const fmt of FORMATS) {
  const F = await openFilm(fmt);
  const t0 = Date.now();
  mkdir(path.dirname(cutsFile));   // hard cuts per format, for review.py (pops near a planned cut are not pops)
  fs.writeFileSync(cutsFile, JSON.stringify({ ...(fs.existsSync(cutsFile) ? JSON.parse(fs.readFileSync(cutsFile, 'utf8')) : {}), [fmt]: F.CUTS }));

  if (has('perf')) {
    PERF.push(await perf(F, fmt));
  } else if (has('frames')) {
    // styleframes: the closing frame of each key scene, judged as a still before any motion is built (SKILL.md step 7)
    const SF = TL.styleframes || [];
    if (!SF.length) { console.error('timeline.json "styleframes" is empty: list 4–6 marks (or {"at": mark|seconds, "name": "…"}) — hook, UI, data, hero, end'); process.exit(1); }
    const dir = path.join(ROOT, 'review/styleframes', fmt); mkdir(dir);
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    // variants: build() runs once per page load, so every variant is its own page
    for (const v of [null, ...new Set(SF.flatMap((f) => f.variants || []))]) {
      const idx = SF.map((f, i) => i).filter((i) => (v ? (SF[i].variants || []).includes(v) : !SF[i].variants));
      if (!idx.length) continue;
      const Fv = v ? await openFilm(fmt, v) : F;
      for (const i of idx) {
        const at = typeof SF[i] === 'object' ? SF[i].at : SF[i], t = typeof at === 'number' ? at : await Fv.page.evaluate((m) => C.bt(m), at);
        fs.writeFileSync(path.join(dir, `f${i}${v ?? ''}.png`), await Fv.png(t));
      }
      if (v) await Fv.page.close();
    }
    console.log(`styleframes ${fmt}: ${SF.length}${SF.some((f) => f.variants) ? ' (with variants)' : ''} → ${path.relative(ROOT, dir)}/`);
  } else if (has('sheet')) {
    // one frame per beat, a quarter-beat after the hit so the reaction is visible
    const times = beatTimes(F, +opt('phase', 0.25));
    const dir = path.join(ROOT, 'review/sheets', fmt); mkdir(dir);
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    for (let i = 0; i < times.length; i++) fs.writeFileSync(path.join(dir, `b${String(i).padStart(3, '0')}.png`), await F.png(times[i]));
    fs.writeFileSync(path.join(dir, 'times.json'), JSON.stringify(times));
    const wide = F.W >= F.H, cols = wide ? 8 : 10, rows = Math.ceil(times.length / cols);
    for (const [tag, tw] of [['', wide ? 480 : 270], ['_phone', 360]]) {
      const th = Math.round(tw * F.H / F.W / 2) * 2, c = tag ? (wide ? 5 : 8) : cols, r = Math.ceil(times.length / c);
      const label = `drawtext=text='b%{frame_num}':x=6:y=6:fontsize=${tag ? 16 : 20}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4,`;
      const out = path.join(ROOT, `review/sheets/sheet_${fmt}${tag}.jpg`);
      const argsFor = (lab) => ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(dir, 'b%03d.png'), '-vf', `scale=${tw}:${th}:flags=lanczos,${lab}tile=${c}x${r}:padding=6:color=0x202020`, '-frames:v', '1', '-q:v', '3', out];
      if (spawnSync('ffmpeg', argsFor(label)).status) run('ffmpeg', argsFor(''));   // ffmpeg without drawtext: unlabeled
      console.log('wrote', path.relative(ROOT, out), `(${times.length} beats, ${rows} rows)`);
    }
  } else if (has('story')) {
    await reviewStory({ ROOT, TL, fmt, F });
  } else if (has('lint')) {
    const k = 1080 / Math.min(F.W, F.H), times = beatTimes(F, +opt('phase', 0.6)), found = new Map();
    const note = (level, key, t, msg) => { const f = found.get(key); if (f) { f.n++; return; } found.set(key, { level, t: +t.toFixed(3), msg, n: 1 }); };
    let seen = 0; const onScreen = [];
    for (const t of times) {
      const img = decodePNG(await F.png(t)), items = await F.page.evaluate(PAGE_TEXT);
      // the same words 0.12 s later (fetched only when something looks cut): a cut word that is still moving is a reveal
      // or an exit in progress (a caption rising through its mask between beats), not a crop
      let later = null;
      const moving = async (it) => {
        if (!later) { await F.png(t + 0.12); later = await F.page.evaluate(PAGE_TEXT); }
        const o = later.find((x) => x.gid === it.gid && x.text === it.text);
        return !o || Math.abs(o.glyph.t - it.glyph.t) > 1 || Math.abs(o.glyph.l - it.glyph.l) > 1;
      };
      seen += items.length;
      const byGroup = new Map(); for (const it of items) if (!byGroup.has(it.gid)) byGroup.set(it.gid, { text: it.group, where: it.cap ? 'caption' : 'in the scene' });
      onScreen.push({ t: +t.toFixed(3), text: [...byGroup.values()] });
      for (const it of items) {
        const m = it.color.match(/[\d.]+/g).map(Number), alpha = (m[3] ?? 1) * it.op;
        if (alpha < 0.05) continue;
        const x0 = Math.round(it.box.l), y0 = Math.round(it.box.t), x1 = Math.round(it.box.r), y1 = Math.round(it.box.b), px = [];
        for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const q = (y * F.W + x) * 3; px.push([img[q], img[q + 1], img[q + 2]]); }
        if (!px.length) continue;
        const d = (p) => (p[0] - m[0]) ** 2 + (p[1] - m[1]) ** 2 + (p[2] - m[2]) ** 2;
        px.sort((a, b) => d(b) - d(a));
        const far = px.slice(0, Math.max(1, px.length >> 1)), med = (c) => far.map((p) => p[c]).sort((a, b) => a - b)[far.length >> 1];
        const bg = [med(0), med(1), med(2)], fg = [0, 1, 2].map((c) => m[c] * alpha + bg[c] * (1 - alpha));
        const cr = ratio(fg, bg), size = it.px * k, word = it.text.slice(0, 40), where = `«${it.group.slice(0, 60)}»`;
        const minPx = it.cap ? 40 : 28;
        if (size < minPx * 0.97) note(size < minPx * 0.85 ? 'PROBLEM' : 'WARN', `size|${it.group}`, t, `${size.toFixed(0)} px < ${minPx} px${it.cap ? ' (caption)' : ''}: ${where}`);
        if (cr < 3) note('PROBLEM', `contrast|${it.group}`, t, `contrast ${cr.toFixed(2)}:1 < 3 (text ${fg.map(Math.round)} on ${bg}): ${where} «${word}»`);
        else if (cr < 4.5) note('WARN', `contrast|${it.group}`, t, `contrast ${cr.toFixed(2)}:1 < 4.5: ${where} «${word}»`);
        if (fmt === '9x16') {
          const zone = it.box.t < F.H * 0.14 ? 'top 14 %' : it.box.b > F.H * 0.80 ? 'bottom 20 %' : it.box.r > F.W * 0.88 ? 'right 12 %' : null;
          if (zone) note(it.cap ? 'PROBLEM' : 'WARN', `zone|${it.group}`, t, `in the platform UI zone (${zone})${it.cap ? ', caption' : ''}: ${where}`);
        }
        // landed text partly cut ("clear the cut"): a caption cut is a PROBLEM, scene text a WARN (a camera push may crop on purpose).
        // Measured on the ink: it.inkBox is the letters' box clipped by the frame and by clipping ancestors, it.ink unclipped
        // (not the Range box, whose content area overhangs a tight mask). Words under 30 % visible were skipped by PAGE_TEXT
        // as mid-reveal; between that and 97 % the cut is on screen unless the word is still moving 0.12 s later (an entrance
        // or exit through a mask).
        const g = it.ink, area = (b) => Math.max(0, b.r - b.l) * Math.max(0, b.b - b.t), shown = area(it.inkBox) / area(g);
        if (shown < 0.97 && !(await moving(it))) {
          const edge = g.l < -1 || g.t < -1 || g.r > F.W + 1 || g.b > F.H + 1;
          const side = it.inkBox.l > g.l + 1 || it.inkBox.r < g.r - 1;   // cut at the left or right: a push cropping a screen
          note(it.cap || (side && !it.crop) ? 'PROBLEM' : 'WARN', `cut|${it.group}`, t, `${Math.round((1 - shown) * 100)} % of «${word}» cut by ${edge ? 'the frame edge' : 'a mask or overflow'}${it.cap ? ' (caption)' : ''}: ${where}`);
        }
      }
      for (const it of items) if (/^(illustration|иллюстрация|example|пример)\.?$/i.test(it.text.trim()))
        note('PROBLEM', `plate|${it.text}`, t, `«${it.text}» plate in the frame: honesty is carried by the voice line, not a label (STORY.md)`);
      for (const c of await F.page.evaluate(PAGE_SIDECUT)) {   // a screen cut at the side, unless it is still moving (an entrance)
        await F.png(t + 0.12);
        const o = (await F.page.evaluate(PAGE_SIDECUT)).find((x) => x.src === c.src);
        await F.png(t);
        if (o && Math.abs(o.l - c.l) <= 1) note('PROBLEM', `sidecut|${c.src}`, t, `screen «${c.src}» cut at the ${c.cutL > 2 && c.cutR > 2 ? 'left and right' : c.cutL > 2 ? 'left' : 'right'} by its window or the frame (${c.pct} % of its width): keep it whole across or cut on a panel edge (CAM.rig keep, data-crop="edge")`);
      }
      await F.png(t);   // moving() may have left the page at t + 0.12
      const overlaps = await F.page.evaluate(PAGE_OVERLAP, items), labels = await F.page.evaluate(PAGE_ALIGN);
      for (const o of overlaps) {   // a word on a word or on a mark — unless one of them is mid-move
        const it = items.find((x) => x.idx === o.ia);
        if (it && (await moving(it))) continue;
        note('PROBLEM', `overlap|${o.a}|${o.b}`, t, `«${o.a.slice(0, 50)}» lies on ${o.what === 'text' ? `«${o.b.slice(0, 50)}»` : `the mark «${o.b}»`} (${Math.round(o.k * 100)} % of the smaller box): move it clear, or anchor it to a corner (C.anchor)`);
      }
      for (const a of labels) {
        await F.png(t + 0.12);
        const still = (await F.page.evaluate(PAGE_ALIGN)).some((x) => x.text === a.text && Math.abs(x.box.l - a.box.l) <= 1 && Math.abs(x.box.t - a.box.t) <= 1);
        await F.png(t);
        if (still) note('WARN', `align|${a.text}`, t, `label «${a.text}» is ${Math.abs(a.off)} px off the axis of ${a.axis}: centre it on the object it labels (C.anchor) or on the frame`);
      }
      const groups = new Map();   // one phrase in two places at once (headline + caption, frame in frame)
      for (const it of items) groups.set(it.gid, it.group);
      const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
      const G = [...groups.values()].map(norm).filter((s) => s.split(' ').length >= 3);
      for (let i = 0; i < G.length; i++) for (let j = i + 1; j < G.length; j++)
        if (G[i].includes(G[j]) || G[j].includes(G[i])) note('WARN', `twice|${G[i]}|${G[j]}`, t, `one phrase twice in the frame: «${G[i].slice(0, 50)}» / «${G[j].slice(0, 50)}»`);
      // the caption repeats words already on screen (a heading, a chip, a label drawn on canvas: ISO.note): a viewer reads
      // them twice. Words are compared by stem (first 5 letters, so «стартап» meets «стартапов»); a screen text of two or
      // more words whose stems all sit in the caption is a PROBLEM: drop that caption (an empty entry in captions.json)
      // or the screen text. One shared word (a name, «Иски») is fine.
      const stems = (s) => norm(s).split(' ').filter((w) => w.length >= 3).map((w) => w.slice(0, 5));
      const caps = [...new Map(items.filter((x) => x.cap).map((x) => [x.gid, x.group])).values()];
      const screen = [...new Map(items.filter((x) => !x.cap).map((x) => [x.gid, x.group])).values(), ...(await F.page.evaluate(() => window.CANVAS_TEXT || []))];
      for (const c of caps) {
        const cs = new Set(stems(c));
        for (const s of screen) {
          const ss = [...new Set(stems(s))];
          if (ss.length >= 2 && ss.every((w) => cs.has(w))) note('PROBLEM', `dup|${norm(s)}`, t, `caption repeats the screen text «${s.slice(0, 50)}» (caption «${c.slice(0, 50)}»): keep one of them — no caption for words already on screen (RULES «Внешний вид»)`);
        }
      }
    }
    const fd = await fades(F);
    for (const f of fd.found) note('WARN', `fade|${f.name}|${f.dir}`, f.t, `«${f.name}» fades ${f.dir > 0 ? 'in' : 'out'} over ${f.dur.toFixed(2)} s by opacity alone (box, mask and filter stand still): `
      + `${f.dir > 0 ? 'enter' : 'leave'} by a rise, a mask, a scale, a stroke or a cut (RULES «Запрещённые штампы»); a deliberate fade — data-fade on the element and a line in the style guide`);
    console.log(`lint ${fmt}: fade scan ${fd.samples} samples × ${fd.els} animated elements · ${fd.found.length} fade${fd.found.length === 1 ? '' : 's'}`);
    const list = [...found.values()].sort((a, b) => (a.level > b.level ? 1 : -1) || a.t - b.t);
    mkdir(path.join(ROOT, 'review'));
    fs.writeFileSync(path.join(ROOT, `review/lint_${fmt}.json`), JSON.stringify({ fmt, beats: times.length, text_items: seen, issues: list }, null, 1));
    fs.writeFileSync(path.join(ROOT, `review/text_${fmt}.json`), JSON.stringify(onScreen));   // what a viewer can read, per beat (blindpack.py)
    for (const x of list) console.log(`${x.level.padEnd(7)} ${fmt} ${String(x.t).padStart(7)}s  ${x.msg}${x.n > 1 ? `  (×${x.n} beats)` : ''}`);
    const nP = list.filter((x) => x.level === 'PROBLEM').length;
    if (!seen) { console.log(`NOT CHECKED ${fmt}: no visible text found on ${times.length} beats (canvas-only film?)`); }
    console.log(`lint ${fmt}: ${times.length} beats, ${seen} text items checked · ${nP} PROBLEM, ${list.length - nP} WARN → review/lint_${fmt}.json`);
    if (nP) process.exitCode = 1;
  } else if (has('seams')) {
    const k = 1080 / Math.min(F.W, F.H), dt = 1 / F.FPS, out = [];
    for (const c of F.CUTS.filter((c) => c > dt && c < F.DUR - 2 * dt)) {
      const a2 = decodePNG(await F.png(c - 2 * dt)), A2 = await carriers(F), a1 = decodePNG(await F.png(c - dt)), A = await carriers(F);
      const b0 = decodePNG(await F.png(c)), B = await carriers(F), b1 = decodePNG(await F.png(c + dt)), B1 = await carriers(F);
      const eOut = meanDiff(a2, a1), eIn = meanDiff(b0, b1), issues = [];
      let mean = 0, sq = 0; for (let q = 0; q < b0.length; q += 37) { mean += b0[q]; sq += b0[q] * b0[q]; }
      const n = b0.length / 37, sd = Math.sqrt(Math.max(0, sq / n - (mean / n) ** 2));
      if (sd < 4) issues.push(['PROBLEM', `first frame after the cut is empty (σ ${sd.toFixed(1)})`]);
      if (eOut < 0.3 && eIn < 0.3) issues.push(['WARN', `still → still cut (motion ${eOut.toFixed(2)} → ${eIn.toFixed(2)}): reads as a slide change; carry a move through it`]);
      // a shared carrier may move through the cut (an exit that starts on it, a slow push): what must not happen is a step —
      // the move across the cut far larger than the frame-to-frame move on either side of it
      const ctr = (x) => [(x.l + x.r) / 2 * k, (x.t + x.b) / 2 * k], sz = (x) => [(x.r - x.l), (x.b - x.t)];
      const step = (p, q) => (p && q ? Math.hypot(ctr(q)[0] - ctr(p)[0], ctr(q)[1] - ctr(p)[1]) : 0);
      const grow = (p, q) => (p && q ? Math.max(Math.abs(sz(q)[0] / sz(p)[0] - 1), Math.abs(sz(q)[1] / sz(p)[1] - 1)) : 0);
      for (const [key, a] of A) {
        const b = B.get(key); if (!b) continue;
        if (!B1.has(key) || !A2.has(key)) {   // appears or vanishes right next to the cut: no neighbour to compare with
          if (step(a, b) > 12) issues.push(['WARN', `${key.slice(0, 70)} moves ${step(a, b).toFixed(0)} px on the cut and is gone a frame ${B1.has(key) ? 'before' : 'after'}: an exit this fast reads as a jump (exit ≈ 0.14 s)`]);
          continue;
        }
        const jump = step(a, b) - Math.max(step(A2.get(key), a), step(b, B1.get(key)));
        const scale = grow(a, b) - Math.max(grow(A2.get(key), a), grow(b, B1.get(key)));
        if (jump > 12 || scale > 0.05) issues.push(['PROBLEM', `shared ${key.slice(0, 70)} steps ${step(a, b).toFixed(0)} px / ${(grow(a, b) * 100).toFixed(0)} % across the cut (neighbouring frames move ${(step(a, b) - jump).toFixed(0)} px)`]);
      }
      out.push({ t: +c.toFixed(3), motion_out: +eOut.toFixed(2), motion_in: +eIn.toFixed(2), shared: [...A.keys()].filter((x) => B.has(x)).length, issues });
      for (const [lvl, msg] of issues) console.log(`${lvl.padEnd(7)} ${fmt} cut ${c.toFixed(3)}s  ${msg}`);
    }
    mkdir(path.join(ROOT, 'review'));
    fs.writeFileSync(path.join(ROOT, `review/seams_${fmt}.json`), JSON.stringify(out, null, 1));
    const nP = out.reduce((s, x) => s + x.issues.filter((i) => i[0] === 'PROBLEM').length, 0);
    console.log(out.length ? `seams ${fmt}: ${out.length} hard cuts, ${out.reduce((s, x) => s + x.shared, 0)} shared carriers compared · ${nP} PROBLEM → review/seams_${fmt}.json`
      : `NOT CHECKED ${fmt}: no hard cuts (scenes with pre > 0 are transitions, judged on strips)`);
    if (nP) process.exitCode = 1;
  } else if (has('verify')) {
    // determinism: every probe time must paint identical pixels cold and after seeking elsewhere (in any order)
    const probes = Array.from({ length: 12 }, (_, i) => +((i + 0.37) * F.DUR / 12).toFixed(3));
    const cold = [];
    for (const t of probes) cold.push(decodePNG(await F.png(t)));
    let bad = 0;
    for (let k = probes.length - 1; k >= 0; k--) {
      await F.png(probes[(k * 7 + 3) % probes.length]);                // disturb: seek somewhere else first
      const again = decodePNG(await F.png(probes[k]));
      let d = 0; for (let q = 0; q < again.length; q += 13) d = Math.max(d, Math.abs(again[q] - cold[k][q]));
      if (d > 2) { bad++; console.log(`NOT DETERMINISTIC at t=${probes[k]}s (max pixel diff ${d})`); }
    }
    console.log(bad ? `${bad}/${probes.length} probes differ — state is leaking between frames` : `deterministic: ${probes.length}/${probes.length} probes identical (${fmt})`);
    if (bad) process.exitCode = 1;
  } else if (has('at')) {
    const dir = path.join(ROOT, 'review/stills', fmt); mkdir(dir);
    for (const a of String(opt('at', '0')).split(',')) {
      const t = await timeOf(F, a);                                         // seconds, a mark, or mark±seconds
      const f = path.join(dir, `t${t.toFixed(3)}.png`); fs.writeFileSync(f, await F.png(t)); console.log('wrote', path.relative(ROOT, f));
    }
  } else {
    try { await renderVideo(F, fmt, t0); }
    catch (error) {
      await browser.close().catch(() => {});
      server.close();
      throw error;
    }
  }
  await F.page.close();
}
await browser.close(); server.close();
if (PERF.length > 1) {   // a final renders its formats one after another
  const sum = (k) => PERF.reduce((s, x) => s + x[k], 0);
  console.log(`forecast ${FORMATS.join(' + ')}: ${clock(sum('one'))} in one process${sum('par') < sum('one') ? ` · ≥ ${clock(sum('par'))} with --workers ${WORKERS}` : ''}`);
}
if (has('frames')) {
  // board: one row per styleframe, every format side by side at the same height, labelled
  const SF = TL.styleframes, RH = 540, rows = [];
  const tmp = path.join(ROOT, 'review/styleframes/.rows'); mkdir(tmp);
  const label = (f) => (typeof f === 'object' ? f.name ?? f.at : f);
  const ROWS = SF.flatMap((f, i) => (f.variants || ['']).map((v) => ({ i, v, text: `${i + 1}${v}. ${label(f)}${v && v === TL.variant ? ' (picked)' : ''}` })));
  for (const [r, { i, v, text }] of ROWS.entries()) {
    const ins = FORMATS.flatMap((f) => ['-i', path.join(ROOT, 'review/styleframes', f, `f${i}${v}.png`)]);
    const name = text.replace(/[':\\]/g, ' ');
    const pads = FORMATS.map((_, k) => `[${k}:v]scale=-2:${RH}:flags=lanczos,pad=iw+12:ih:0:0:color=0x202020[p${k}]`).join(';');
    const lab = `drawtext=text='${name}':x=10:y=10:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6`;
    const out = path.join(tmp, `r${r}.png`);
    const graph = (l) => `${pads};${FORMATS.map((_, k) => `[p${k}]`).join('')}hstack=inputs=${FORMATS.length}${l ? ',' + l : ''}`;
    const args = (l) => ['-y', '-loglevel', 'error', ...ins, '-filter_complex', FORMATS.length > 1 ? graph(l) : `[0:v]scale=-2:${RH}${l ? ',' + l : ''}`, '-frames:v', '1', out];
    if (spawnSync('ffmpeg', args(lab)).status) run('ffmpeg', args(''));
    rows.push(out);
  }
  const board = path.join(ROOT, 'review/styleframes/board.jpg');
  run('ffmpeg', ['-y', '-loglevel', 'error', ...rows.flatMap((r) => ['-i', r]), '-filter_complex', rows.length > 1
    ? `${rows.map((_, k) => `[${k}:v]pad=iw:ih+12:0:0:color=0x202020[r${k}]`).join(';')};${rows.map((_, k) => `[r${k}]`).join('')}vstack=inputs=${rows.length}`
    : '[0:v]null', '-q:v', '3', board]);
  fs.rmSync(tmp, { recursive: true });
  fs.writeFileSync(board.replace(/\.jpg$/, '.txt'), ROWS.map((x) => x.text).join('\n') + `\nformats left to right: ${FORMATS.join(', ')}\n`);
  console.log('wrote', path.relative(ROOT, board), `(${ROWS.length} rows × ${FORMATS.join(', ')}) — give it to a fresh critic: CRITIQUE.md, no motion${ROWS.some((x) => x.v) ? '; variants: the critic picks one → timeline "variant"' : ''}`);
}
}
