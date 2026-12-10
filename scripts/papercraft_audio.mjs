// Paper flaps of every papercraft world in the film → audio/paper.wav (reference/PAPERCRAFT.md «Звук»). Run from the
// project root after sync.mjs:  node scripts/papercraft_audio.mjs [--fmt 16x9]
// Each stage (PAPERCRAFT.stage / .film) steps its world through its stretch; every card that starts to rise or fold
// logged one flap with its size and place in the frame; the kit's renderOffline turns them into warm, sparse paper
// (vendor/papercraft/references/sound.md). The stretches are placed on the film clock and summed; mix.py takes
// audio/paper.wav as its own stem on the SFX level ("mix": { "paper": dB } trims it). The kit's music is not used:
// the film's score comes from music_source.py. No worlds → no file (an old one is removed).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { filmFile, hostOk, mimeOf } from './static_files.mjs';

const ROOT = process.cwd();
const require = createRequire(path.join(ROOT, 'package.json'));
const { chromium } = require('playwright');
const argv = process.argv.slice(2);
const fmt = (() => { const i = argv.indexOf('--fmt'); return i < 0 ? '16x9' : argv[i + 1]; })();
const SIZES = { '16x9': [1920, 1080], '1x1': [1080, 1080], '4x5': [1080, 1350], '9x16': [1080, 1920] };
const [W, H] = SIZES[fmt] || SIZES['16x9'];
const TL = JSON.parse(fs.readFileSync(path.join(ROOT, 'timeline.json'), 'utf8'));
const OUT = path.join(ROOT, 'audio/paper.wav');

const server = http.createServer((req, res) => {
  const f = hostOk(req, server.address().port) && req.method === 'GET' ? filmFile(ROOT, req.url) : null;
  if (!f) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': mimeOf(f) }); fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const GPU = process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan'];
const browser = await chromium.launch({ args: ['--force-color-profile=srgb', ...GPU] });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') { console.log('[page]', m.text()); } });
  page.on('pageerror', (e) => { console.error('[pageerror]', e.message); failed = true; });
  await page.goto(`http://127.0.0.1:${server.address().port}/film/index.html?fmt=${fmt}`);
  await page.waitForFunction(() => window.READY, null, { timeout: 240000 });
  await page.evaluate(() => window.READY);
  const parts = await page.evaluate(() => (window.PAPERCRAFT ? window.PAPERCRAFT.audio() : []));
  if (!parts.length) {
    if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
    console.log('no papercraft stages in the film: no audio/paper.wav');
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-audio-'));
    const ins = [], chains = [];
    parts.forEach((p, i) => {
      console.log(`  ${p.world.padEnd(16)} at ${p.at.toFixed(2)} s, ${p.dur.toFixed(2)} s, ${p.flaps} flaps`);
      if (!p.wav) return;
      const f = path.join(tmp, `${i}.wav`); fs.writeFileSync(f, Buffer.from(p.wav, 'base64'));
      const k = ins.length / 2, ms = Math.round(p.at * 1000);
      ins.push('-i', f);
      chains.push(`[${k}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${p.dur.toFixed(4)},adelay=${ms}|${ms}[p${k}]`);
    });
    if (!ins.length) { if (fs.existsSync(OUT)) fs.unlinkSync(OUT); console.log('the worlds logged no flaps: no audio/paper.wav'); }
    else {
      const n = ins.length / 2, labels = Array.from({ length: n }, (_, k) => `[p${k}]`).join('');
      const graph = `${chains.join(';')};${labels}amix=inputs=${n}:normalize=0:duration=longest,apad,atrim=0:${Number(TL.duration).toFixed(4)}[out]`;
      const r = spawnSync('ffmpeg', ['-hide_banner', '-y', '-loglevel', 'error', ...ins, '-filter_complex', graph, '-map', '[out]', '-ar', '48000', '-c:a', 'pcm_s16le', OUT], { encoding: 'utf8' });
      if (r.status) { console.error(r.stderr); failed = true; } else console.log(`audio/paper.wav  ${parts.reduce((s, p) => s + p.flaps, 0)} flaps from ${parts.length} stage(s); next: python scripts/mix.py`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
} finally {
  await browser.close(); server.close();
}
process.exit(failed ? 1 : 0);
