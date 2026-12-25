// Ripple of a fine texture (wood, brick, cloth) under a slow camera, WebGL films: four neighbouring frames, the pixels that
// go up and come straight back. review.py --flicker misses it: it looks at a half-size copy and wants large blocks.
//   node scripts/ripple.mjs [--fmt 16x9] [--at 1.5,s2+0.5] [--limit 6]
// Default: five moments over the film. Prints the worst 48 px block of each; exit 1 above the limit (% of the block).
// Pick moments where only the camera moves: a walking person or a running number also goes up and back, and is not ripple.
// Steps of 1/240 s: at 1/60 a thin line that crosses a pixel per frame looked like ripple. Measured 2026-12-25 on one room, 16:9 / 9:16:
// pattern fading on 1.3 / 4.6 %, switched off 8.8 / 10.5 %, a walking person 12.6 %.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { filmFile, mimeOf, hostOk } from './static_files.mjs';

const { chromium } = createRequire(path.join(process.cwd(), 'package.json'))('playwright');
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const SIZES = { '16x9': [1920, 1080], '1x1': [1080, 1080], '4x5': [1080, 1350], '9x16': [1080, 1920] };
const TL = JSON.parse(fs.readFileSync('timeline.json', 'utf8')), fmt = opt('fmt', TL.formats[0]), LIMIT = +opt('limit', 6), at = opt('at', '');
if (!SIZES[fmt] || !(LIMIT > 0)) { console.error('usage: node scripts/ripple.mjs [--fmt 16x9|1x1|4x5|9x16] [--at t,mark+0.5] [--limit 6]'); process.exit(2); }

const server = http.createServer((q, r) => {
  const f = hostOk(q, server.address().port) && filmFile(process.cwd(), q.url);
  if (!f) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': mimeOf(f) }); fs.createReadStream(f).pipe(r);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const gpu = process.platform === 'darwin' ? ['--use-angle=metal'] : ['--use-angle=vulkan'];
const browser = await chromium.launch({ args: ['--force-color-profile=srgb', '--enable-gpu', '--ignore-gpu-blocklist', ...gpu] });
let bad = 0, seen = 0;
try {
  const [width, height] = SIZES[fmt], page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(120000);
  await page.goto(`http://127.0.0.1:${server.address().port}/film/index.html?fmt=${fmt}`);
  await page.waitForFunction(() => window.READY); await page.evaluate(() => window.READY);
  const times = await page.evaluate((s) => (s ? s.split(',').map((q) => {
    if (!isNaN(+q)) return +q;
    const m = (C.TL.marks && q in C.TL.marks) ? null : q.match(/^(.*?)([+-]\d*\.?\d+)$/);
    return m ? C.bt(m[1]) + +m[2] : C.bt(q);
  }) : [0.05, 0.25, 0.45, 0.7, 0.92].map((k) => k * window.DURATION)), at);
  const cdp = await page.context().newCDPSession(page);
  for (const t of times) {
    const shots = [];
    for (let k = 0; k < 4; k++) {
      const u = t + k / 240; await page.evaluate((u) => { window.FRAME_T = u; return window.seek(u, u); }, u);
      shots.push((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data);
    }
    const r = await page.evaluate(async (shots) => {
      const F = [];
      for (const s of shots) {
        const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, im.width, im.height).data, l = new Int16Array(d.length / 4);
        for (let i = 0; i < l.length; i++) l[i] = d[4 * i] * 0.299 + d[4 * i + 1] * 0.587 + d[4 * i + 2] * 0.114;
        F.push({ l, w: im.width, h: im.height });
      }
      const [p, q, r, s] = F.map((f) => f.l), { w, h } = F[0], B = 48, bw = Math.floor(w / B), bh = Math.floor(h / B), n = new Uint16Array(bw * bh);
      const back = (a, b) => Math.abs(a) > 9 && Math.abs(b) > 9 && a > 0 !== b > 0;
      for (let y = 0; y < bh * B; y++) for (let x = 0; x < bw * B; x++) { const i = y * w + x, e = r[i] - q[i]; if (back(q[i] - p[i], e) || back(e, s[i] - r[i])) n[((y / B) | 0) * bw + ((x / B) | 0)]++; }
      let m = 0; n.forEach((v, i) => { if (v > n[m]) m = i; });
      return { block: 100 * n[m] / B / B, x: (m % bw) * B, y: ((m / bw) | 0) * B };
    }, shots);
    const f = r.block > LIMIT; bad += f; seen++;
    console.log(`t=${t.toFixed(2)}  worst block ${r.block.toFixed(1)} % at ${r.x},${r.y}${f ? '  <- RIPPLE, or something moving there: look at the clip' : ''}`);
  }
} finally { await browser.close(); server.close(); }
if (!seen) { console.error('nothing was checked'); process.exit(2); }
console.log(`ripple ${fmt}: ${seen} moments, ${bad} above ${LIMIT} %`);
process.exit(bad ? 1 : 0);
