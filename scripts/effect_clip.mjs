// A ready shot as a clip of the film: a physical effect (explosion, sparks, silk, black hole…), a world (canyon, reef, galaxies),
// a cloud, an open ocean. Sources in vendor/: phenomena, glsl-studies, cloud-lab, web-ocean, all MIT. When and which: reference/EFFECTS.md.
//   node scripts/effect_clip.mjs list                                      effects, their shots (seconds of action) and parameters
//   node scripts/effect_clip.mjs 51 --id sparks --at hero --seconds 3      frames into assets/broll + entry in timeline.json + sync.mjs
//   node scripts/effect_clip.mjs 51 --out clip.mp4 --seconds 3             only an mp4 (any folder; a deck, a test)
//   node scripts/effect_clip.mjs world:canyon | cloud:supercell | ocean    the same options, other sources
// --fmt 16x9|9x16|1x1|4x5 (default: every format of the film)  --shot name  --from s  --fps 30  --sub 8 (4 = draft; cloud 3, ocean 6)  --size 1280x720
// --perf 1: six frames and a forecast of the time, nothing is written   --draft 1: short side 480, fewest passes (look first, then the final)
// --quality preview|high|cinematic  --params '{"power":1.2}'
// The page is offline: any address outside the skill is refused and printed. A repeat of an effect looks the same but is not the
// same bytes: compute once, keep the files. Runs wait for each other: two heavy ones reset the video card. Needs a GPU, node playwright (toolchain) and ffmpeg.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url)), av = process.argv.slice(2), what = av[0], opt = {};
for (let i = 1; i < av.length; i += 2) { if (!av[i].startsWith('--') || av[i + 1] === undefined) die(`bad option ${av[i]}`); opt[av[i].slice(2)] = av[i + 1]; }
function die(m) { console.error('effect_clip: ' + m); process.exit(1); }
if (!what || what.startsWith('--')) die('first argument: list, or the number of an effect');
const pointer = path.join(here, 'providers/.skill'), skill = fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() : path.resolve(here, '..');
const root = fs.realpathSync(path.join(skill, 'vendor/phenomena')), effects = fs.readdirSync(path.join(root, 'effects')).filter((e) => /^\d/.test(e)).sort();
const WORLDS = Object.fromEntries(['astronomy', 'liquids', 'terrain'].flatMap((d) => fs.readdirSync(path.join(skill, 'vendor/glsl-studies', d)).filter((f) => f.endsWith('.glsl')).sort().map((f) => [f.slice(3, -5), `vendor/glsl-studies/${d}/${f}`])));
const CLOUDS = ['cumulus', 'cumulonimbus', 'cirrus', 'lenticular', 'mammatus', 'stratocumulus', 'supercell', 'sea'];
const LIST = what === 'list', [kind, word] = what.split(':'), SRC = { world: 'gokayfem/glsl-studies', cloud: 'lovisdotio/cloud-lab', ocean: 'noniv/web-ocean' };
const has = (k) => fs.existsSync(path.join(skill, { cloud: 'vendor/cloud-lab', ocean: 'vendor/web-ocean' }[k] || 'vendor'));   // a copy of the skill may ship without them
if (!LIST && !has(kind)) die(`${kind} is not part of this copy of the skill: its data files are not allowed here. There are world:<name> and the effects, see list`);
const pick = (all) => all.find((e) => e === word) || all.find((e) => word && e.includes(word));
const name = LIST ? null : kind === 'ocean' ? 'ocean' : kind === 'world' ? pick(Object.keys(WORLDS)) : kind === 'cloud' ? pick(CLOUDS) : effects.find((e) => e.startsWith(what)); if (!LIST && !name) die(`no effect ${what}; see list`);
const full = SRC[kind] && kind !== 'ocean' ? `${kind}:${name}` : name;
const FMT = { '16x9': [1920, 1080], '9x16': [1080, 1920], '1x1': [1080, 1080], '4x5': [1080, 1350] };
const PERF = opt.perf && opt.perf !== '0', inFilm = fs.existsSync('timeline.json'); if (!LIST && !opt.out && !PERF && !inFilm) die('no timeline.json here: run it from the folder of a film, or give --out file.mp4');
const TL = !LIST && !opt.out && inFilm ? JSON.parse(fs.readFileSync('timeline.json', 'utf8')) : null;
const DRAFT = opt.draft && opt.draft !== '0';
if (TL && !PERF && !(opt.id && opt.at)) die('--id and --at <mark> are needed (or --out file.mp4)');
if (TL && opt.id && !/^[\w-]+$/.test(opt.id)) die('--id: letters, digits, _ and -');
if (TL && opt.at && !(opt.at in TL.marks)) die(`no mark "${opt.at}" in timeline.json`);
const old = TL && (TL.broll || []).find((b) => b.id === opt.id); if (old && !old.effect) die(`"${opt.id}" is a generated bridge of broll.py, choose another id`);
const seconds = +(opt.seconds || 4), fps = +(opt.fps || 30), sub = +(opt.sub || (SRC[kind] ? { world: 1, cloud: DRAFT ? 1 : 3, ocean: DRAFT ? 2 : 6 }[kind] : DRAFT ? 2 : 8)); if (!(seconds > 0 && fps > 0 && sub > 0)) die('--seconds, --fps, --sub: positive numbers');
const jobs = LIST ? [] : (TL ? (opt.fmt ? [opt.fmt] : TL.formats) : [opt.fmt || '16x9']).map((f) => { if (!FMT[f]) die(`unknown format ${f}`); return [f, ...(opt.size ? opt.size.split('x').map(Number) : FMT[f].map((v) => DRAFT ? 2 * Math.round(v * 480 / Math.min(...FMT[f]) / 2) : v))]; });
// one run on the video card at a time, whichever session it belongs to; the lock of a dead process is taken over
const LOCK = path.join(os.tmpdir(), 'motion-film-gpu.lock'), alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
if (!LIST) for (let said = false; ;) {
  try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  let owner = 0; try { owner = +fs.readFileSync(LOCK, 'utf8'); } catch { continue; } if (owner && !alive(owner)) { fs.rmSync(LOCK, { force: true }); continue; }
  if (!said) { said = true; console.error('effect_clip: waiting, another clip is being computed'); } await new Promise((ok) => setTimeout(ok, 500));
}
process.on('exit', () => { try { if (+fs.readFileSync(LOCK, 'utf8') === process.pid) fs.rmSync(LOCK); } catch {} }); for (const g of ['SIGINT', 'SIGTERM']) process.on(g, () => process.exit(130));

const req = createRequire(path.join(fs.existsSync('node_modules/playwright') ? process.cwd() : path.join(process.env.MOTION_FILM_HOME || path.join(process.env.HOME, '.cache/motion-film')), 'x.js'));
const { chromium } = req('playwright'), modules = path.dirname(path.dirname(req.resolve('playwright/package.json')));
const refused = new Set(), errors = [], came = []; let sink = null;
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.bin': 'application/octet-stream', '.dat': 'application/octet-stream', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };
// A server on this machine gives the page its files and takes the frames: 8 MB of a 1080p frame through request interception took
// longer than most pictures. It is also the browser's only proxy, so any other address ends here and is refused.
const server = http.createServer((q, r) => {
  const no = (code) => { r.writeHead(code); r.end(); }; if (!q.url.startsWith('/')) { refused.add(q.url.slice(0, 120)); return no(403); }
  const { pathname } = new URL(q.url, 'http://x');
  if (pathname === '/__frame') { q.on('end', () => { came.push(Date.now()); r.end('ok'); }); if (sink) q.pipe(sink, { end: false }); else q.resume(); return; }
  // effects see their own folder; the other sources see the skill, and three from the toolchain
  const lib = SRC[kind] && pathname.match(/^\/node_modules\/(three|postprocessing)\/(.+)$/); let base = SRC[kind] ? fs.realpathSync(skill) : root, f;
  try { if (lib) base = fs.realpathSync(path.join(modules, lib[1])); f = fs.realpathSync(path.join(base, decodeURIComponent(lib ? lib[2] : pathname))); } catch { return no(404); }
  if (!f.startsWith(base + path.sep) || !fs.statSync(f).isFile()) return no(404);
  r.writeHead(200, { 'content-type': TYPE[path.extname(f)] || 'text/plain' }); fs.createReadStream(f).pipe(r);
}).on('connect', (q, c) => { refused.add(q.url.slice(0, 120)); c.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); const PORT = server.address().port, ORIGIN = `http://127.0.0.1:${PORT}`;
const browser = await chromium.launch({ args: [`--proxy-server=${ORIGIN}`, `--proxy-bypass-list=<-loopback>;127.0.0.1:${PORT}`, '--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-features=Vulkan']), '--enable-gpu', '--ignore-gpu-blocklist', '--force-color-profile=srgb'], env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } });
const page = await browser.newPage(); page.setDefaultTimeout(3_600_000);
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text().slice(0, 300))); page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
const open = async (e) => { await page.goto(ORIGIN + (kind === 'ocean' ? '/vendor/web-ocean/ocean.html' : SRC[kind] ? `/library/clips/clip.html?kind=${kind}&file=${WORLDS[e] || e}` : `/effects/${e}/index.html?capture=1`)); await page.waitForFunction('window.phx?.ready', null, { timeout: 30000 }).catch(() => die(`${e} did not start${errors.length ? ': ' + errors[0] : ' (no WebGPU?)'}`)); };
if (LIST) for (const e of effects) { await open(e); const i = await page.evaluate(() => ({ shots: Object.entries(phx.effect.shots).map(([k, s]) => `${k} ${s.duration || 8}s`), params: Object.entries(phx.effect.params || {}).map(([k, v]) => `${k}=${v.value} [${v.min}..${v.max}]`) })); console.log(`${e}\n  shots: ${i.shots.join(', ')}\n  params: ${i.params.join(', ')}`); }
if (LIST) console.log(`\nworld:<name>  a loop of 3 s; --shot hero|close  --params '{"light":2,"slide":[0,8]}'\n  ${Object.keys(WORLDS).join(', ')}${has('cloud') ? `\ncloud:<name>  --shot gold|silver|dawn|alpine|ember|storm|moon\n  ${CLOUDS.join(', ')}` : ''}${has('ocean') ? '\nocean  --shot sunset|day|storm' : ''}\nparameters: reference/EFFECTS.md`);
for (const [f, w, h] of jobs) {
  await open(name); errors.length = 0; const t0 = Date.now(), dir = TL && `assets/broll/${opt.id}_${f}`, tmp = dir && dir + '.part';
  if (SRC[kind] && opt.shot) { const all = await page.evaluate(() => Object.keys(phx.effect.shots)); if (!all.includes(opt.shot)) die(`${full} has no shot ${opt.shot}: ${all.join(', ')}`); }
  const ask = (sec) => page.evaluate((o) => phx.capture({ ...o, shot: o.shot || (phx.effect.film || Object.keys(phx.effect.shots))[0] }), { width: w, height: h, fps, duration: sec, from: +(opt.from || 0), quality: opt.quality || 'high', params: JSON.parse(opt.params || '{}'), q: { subframes: sub }, ...(opt.shot && { shot: opt.shot }) }).catch((e) => die(`${full}: ${String(e.message).replace(/^page\.evaluate: (Error: )?/, '').split('\n')[0]}`));
  if (PERF) {
    came.length = 0; await ask(6 / fps); const gaps = came.slice(2).map((v, i) => v - came[i + 1]).sort((a, b) => a - b), ms = gaps[gaps.length >> 1], n = Math.round(seconds * fps);
    console.log(`${full} ${f} ${w}x${h}: ${ms} ms a frame, ${n} frames, about ${Math.round((came[1] - t0 + ms * (n - 2)) / 1000)} s`); continue;
  }
  if (dir) { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); }
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-', '-an', ...(dir ? ['-q:v', '2', '-pix_fmt', 'yuvj444p', `${tmp}/%04d.jpg`]
    : ['-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-g', '15', '-bf', '0', '-vf', 'scale=out_color_matrix=bt709', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', opt.out])], { stdio: ['pipe', 'inherit', 'inherit'] });
  sink = ff.stdin; const done = new Promise((ok) => ff.on('close', ok));
  const m = await ask(seconds);
  ff.stdin.end(); if (await done) die('ffmpeg failed');
  const bad = [...(m.errors || []), ...errors]; if (bad.length) die(`${name}: ${bad.slice(0, 3).join(' | ')}`);
  console.log(`${full} ${f}: ${m.frames} frames, ${Math.round(m.msPerFrame)} ms each, ${Math.round((Date.now() - t0) / 1000)} s → ${dir || opt.out}`);
  if (dir) {
    const n = fs.readdirSync(tmp).length; if (n !== m.frames) die(`wrote ${n} of ${m.frames} frames`);
    if (fs.existsSync(dir)) { fs.mkdirSync('assets/broll/versions', { recursive: true }); fs.renameSync(dir, `assets/broll/versions/${opt.id}_${f}-${Date.now()}`); }
    fs.renameSync(tmp, dir); fs.writeFileSync(dir + '.json', JSON.stringify({ effect: full, source: 'github.com/' + (SRC[kind] || 'pradeepxkapoor/phenomena'), license: 'MIT', options: opt }, null, 1) + '\n');
    const now = JSON.parse(fs.readFileSync('timeline.json', 'utf8')); let b = (now.broll ||= []).find((x) => x.id === opt.id); if (!b) now.broll.push(b = { id: opt.id });
    Object.assign(b, { at: opt.at, seconds, effect: full }); (b._out ||= {})[f] = { fps, frames: n }; fs.writeFileSync('timeline.json', JSON.stringify(now, null, 2) + '\n');
  }
}
await browser.close(); server.close();
if (refused.size) console.log('refused addresses:', [...refused].slice(0, 5).join(', '));
if (TL && !PERF) execFileSync(process.execPath, ['scripts/sync.mjs'], { stdio: ['ignore', 'ignore', 'inherit'] });
