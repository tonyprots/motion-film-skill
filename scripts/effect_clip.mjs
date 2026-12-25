// A ready physical effect (explosion, sparks, silk, black hole…) as a clip of the film. Engine: vendor/phenomena in the skill
// (github.com/pradeepxkapoor/phenomena, MIT, WebGPU, no dependencies). When and which: reference/EFFECTS.md.
//   node scripts/effect_clip.mjs list                                      effects, their shots (seconds of action) and parameters
//   node scripts/effect_clip.mjs 51 --id sparks --at hero --seconds 3      frames into assets/broll + entry in timeline.json + sync.mjs
//   node scripts/effect_clip.mjs 51 --out clip.mp4 --seconds 3             only an mp4 (any folder; a deck, a test)
// --fmt 16x9|9x16|1x1|4x5 (default: every format of the film)  --shot name  --from s  --fps 30  --sub 8 (4 = draft)  --size 1280x720
// --quality preview|high|cinematic  --params '{"power":1.2}'
// The page is offline: any address outside vendor/phenomena is refused and printed. A repeat looks the same but is not the same
// bytes: compute once, keep the files. Needs a GPU, node playwright (toolchain) and ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
const ORIGIN = 'http://localhost:8';   // never dialled: every request is answered from the folder

const here = path.dirname(fileURLToPath(import.meta.url)), av = process.argv.slice(2), what = av[0], opt = {};
for (let i = 1; i < av.length; i += 2) { if (!av[i].startsWith('--') || av[i + 1] === undefined) die(`bad option ${av[i]}`); opt[av[i].slice(2)] = av[i + 1]; }
function die(m) { console.error('effect_clip: ' + m); process.exit(1); }
if (!what || what.startsWith('--')) die('first argument: list, or the number of an effect');
const pointer = path.join(here, 'providers/.skill'), skill = fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() : path.resolve(here, '..');
const root = fs.realpathSync(path.join(skill, 'vendor/phenomena')), effects = fs.readdirSync(path.join(root, 'effects')).filter((e) => /^\d/.test(e)).sort();
const LIST = what === 'list', name = LIST ? null : effects.find((e) => e.startsWith(what)); if (!LIST && !name) die(`no effect ${what}; see list`);
const FMT = { '16x9': [1920, 1080], '9x16': [1080, 1920], '1x1': [1080, 1080], '4x5': [1080, 1350] };
const TL = !LIST && !opt.out ? JSON.parse(fs.readFileSync('timeline.json', 'utf8')) : null;
if (TL && !(opt.id && opt.at)) die('--id and --at <mark> are needed (or --out file.mp4)');
if (TL && !/^[\w-]+$/.test(opt.id)) die('--id: letters, digits, _ and -');
if (TL && !(opt.at in TL.marks)) die(`no mark "${opt.at}" in timeline.json`);
const old = TL && (TL.broll || []).find((b) => b.id === opt.id); if (old && !old.effect) die(`"${opt.id}" is a generated bridge of broll.py, choose another id`);
const seconds = +(opt.seconds || 4), fps = +(opt.fps || 30), sub = +(opt.sub || 8); if (!(seconds > 0 && fps > 0 && sub > 0)) die('--seconds, --fps, --sub: positive numbers');
const jobs = LIST ? [] : (TL ? (opt.fmt ? [opt.fmt] : TL.formats) : [opt.fmt || '16x9']).map((f) => { if (!FMT[f]) die(`unknown format ${f}`); return [f, ...(opt.size ? opt.size.split('x').map(Number) : FMT[f])]; });

const req = createRequire(path.join(fs.existsSync('node_modules/playwright') ? process.cwd() : path.join(process.env.MOTION_FILM_HOME || path.join(process.env.HOME, '.cache/motion-film')), 'x.js'));
const { chromium } = req('playwright');
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-features=Vulkan']), '--enable-gpu', '--ignore-gpu-blocklist', '--force-color-profile=srgb'], env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } });
const page = await browser.newPage(), refused = new Set(), errors = []; page.setDefaultTimeout(3_600_000); let sink = null;
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };
await page.route('**/*', async (r) => {
  const u = new URL(r.request().url());
  if (u.origin !== ORIGIN) { refused.add(u.href.slice(0, 120)); return r.abort(); }
  if (u.pathname === '/__frame') { if (!sink.write(r.request().postDataBuffer())) await new Promise((ok) => sink.once('drain', ok)); return r.fulfill({ body: 'ok' }); }
  let f; try { f = fs.realpathSync(path.join(root, decodeURIComponent(u.pathname))); } catch { return r.fulfill({ status: 404 }); }
  if (!f.startsWith(root + path.sep) || !fs.statSync(f).isFile()) return r.fulfill({ status: 404 });
  return r.fulfill({ body: fs.readFileSync(f), contentType: TYPE[path.extname(f)] || 'text/plain' });
});
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text().slice(0, 300))); page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
const open = async (e) => { await page.goto(`${ORIGIN}/effects/${e}/index.html?capture=1`); await page.waitForFunction('window.phx?.ready', null, { timeout: 30000 }).catch(() => die(`${e} did not start${errors.length ? ': ' + errors[0] : ' (no WebGPU?)'}`)); };
if (LIST) for (const e of effects) { await open(e); const i = await page.evaluate(() => ({ shots: Object.entries(phx.effect.shots).map(([k, s]) => `${k} ${s.duration || 8}s`), params: Object.entries(phx.effect.params || {}).map(([k, v]) => `${k}=${v.value} [${v.min}..${v.max}]`) })); console.log(`${e}\n  shots: ${i.shots.join(', ')}\n  params: ${i.params.join(', ')}`); }
for (const [f, w, h] of jobs) {
  await open(name); errors.length = 0; const t0 = Date.now(), dir = TL && `assets/broll/${opt.id}_${f}`, tmp = dir && dir + '.part';
  if (dir) { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); }
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-', '-an', ...(dir ? ['-q:v', '2', '-pix_fmt', 'yuvj444p', `${tmp}/%04d.jpg`]
    : ['-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-g', '15', '-bf', '0', '-vf', 'scale=out_color_matrix=bt709', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', opt.out])], { stdio: ['pipe', 'inherit', 'inherit'] });
  sink = ff.stdin; const done = new Promise((ok) => ff.on('close', ok));
  const m = await page.evaluate((o) => phx.capture({ ...o, shot: o.shot || (phx.effect.film || Object.keys(phx.effect.shots))[0] }), { width: w, height: h, fps, duration: seconds, from: +(opt.from || 0), quality: opt.quality || 'high', params: JSON.parse(opt.params || '{}'), q: { subframes: sub }, ...(opt.shot && { shot: opt.shot }) });
  ff.stdin.end(); if (await done) die('ffmpeg failed');
  const bad = [...(m.errors || []), ...errors]; if (bad.length) die(`${name}: ${bad.slice(0, 3).join(' | ')}`);
  console.log(`${name} ${f}: ${m.frames} frames, ${Math.round(m.msPerFrame)} ms each, ${Math.round((Date.now() - t0) / 1000)} s → ${dir || opt.out}`);
  if (dir) {
    const n = fs.readdirSync(tmp).length; if (n !== m.frames) die(`wrote ${n} of ${m.frames} frames`);
    if (fs.existsSync(dir)) { fs.mkdirSync('assets/broll/versions', { recursive: true }); fs.renameSync(dir, `assets/broll/versions/${opt.id}_${f}-${Date.now()}`); }
    fs.renameSync(tmp, dir); fs.writeFileSync(dir + '.json', JSON.stringify({ effect: name, source: 'github.com/pradeepxkapoor/phenomena', license: 'MIT', options: opt }, null, 1) + '\n');
    const now = JSON.parse(fs.readFileSync('timeline.json', 'utf8')); let b = (now.broll ||= []).find((x) => x.id === opt.id); if (!b) now.broll.push(b = { id: opt.id });
    Object.assign(b, { at: opt.at, seconds, effect: name }); (b._out ||= {})[f] = { fps, frames: n }; fs.writeFileSync('timeline.json', JSON.stringify(now, null, 2) + '\n');
  }
}
await browser.close();
if (refused.size) console.log('refused addresses:', [...refused].slice(0, 5).join(', '));
if (TL) execFileSync(process.execPath, ['scripts/sync.mjs'], { stdio: ['ignore', 'ignore', 'inherit'] });
