// scripts/shared.mjs on good and bad input, in a temporary copy.   node tests/test_shared.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-')), me = path.join(tmp, 'motion-film'), src = path.join(tmp, 'cinematic-deck/assets');
for (const d of ['scripts', 'engine/lib']) fs.mkdirSync(path.join(me, d), { recursive: true });
const files = Object.keys(JSON.parse(fs.readFileSync(path.join(skill, 'engine/shared.json'), 'utf8')).files);
for (const f of ['scripts/shared.mjs', 'engine/shared.json', ...files.map((f) => 'engine/lib/' + f)]) fs.copyFileSync(path.join(skill, f), path.join(me, f));
const run = (...a) => { const r = spawnSync('node', [path.join(me, 'scripts/shared.mjs'), ...a], { encoding: 'utf8' }); return { code: r.status, text: r.stdout + r.stderr }; }, own = path.join(me, 'engine/lib', files[0]);
let r = run(); assert.equal(r.code, 0, r.text); assert.match(r.text, /source skill is not here/);                                  // alone: works without the neighbour
fs.mkdirSync(src, { recursive: true }); for (const f of files) fs.copyFileSync(path.join(me, 'engine/lib', f), path.join(src, f));
r = run(); assert.equal(r.code, 0); assert.match(r.text, /same as in the source/);
fs.appendFileSync(path.join(src, files[0]), '\n// newer\n'); r = run(); assert.equal(r.code, 0); assert.match(r.text, new RegExp('newer in the source: ' + files[0]));   // the source moved on: news
r = run('--pull'); assert.equal(r.code, 0, r.text); assert.match(r.text, /same as in the source/); assert.match(fs.readFileSync(own, 'utf8'), /\/\/ newer/);
fs.appendFileSync(own, '\n// local edit\n'); r = run(); assert.equal(r.code, 1); assert.match(r.text, /edited here/);                 // an edit of the copy: a fault
r = run('--pull'); assert.equal(r.code, 0); fs.appendFileSync(path.join(src, files[0]), "\nimport { x } from './other.js';\n"); r = run('--pull'); assert.equal(r.code, 1); assert.match(r.text, /not on the list/);
console.log('shared: 6 cases pass');
