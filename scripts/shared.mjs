// Modules shared with the cinematic-deck skill: byte-for-byte copies, never edited here. The list is engine/shared.json.
//   node scripts/shared.mjs                 every copy equals its recorded sha256 (exit 1 if not); needs no other skill.
//                                           If cinematic-deck lies next to this skill, also says which files moved on there (exit 0: news, not a fault)
//   node scripts/shared.mjs --pull          take the neighbour's current files and rewrite the hashes; then rerun the checks in reference/ROOM.md
//   --from <dir>  another place of the source folder (default ../cinematic-deck/assets)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), LIST = path.join(SKILL, 'engine/shared.json'), LIB = path.join(SKILL, 'engine/lib');
const argv = process.argv.slice(2), i = argv.indexOf('--from'), FROM = i < 0 ? path.join(SKILL, '../cinematic-deck/assets') : path.resolve(argv[i + 1]);
const list = JSON.parse(fs.readFileSync(LIST, 'utf8')), sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex'), at = (d, f) => path.join(d, f), has = (f) => fs.existsSync(f);
const names = Object.keys(list.files), bad = [], news = [];

if (argv.includes('--pull')) {
  const lost = names.filter((f) => !has(at(FROM, f))); if (lost.length) { console.error(`no ${lost.join(', ')} in ${FROM}`); process.exit(1); }
  for (const f of names) { if (!has(at(LIB, f)) || sha(at(FROM, f)) !== sha(at(LIB, f))) { fs.copyFileSync(at(FROM, f), at(LIB, f)); console.log('updated', f); } list.files[f] = sha(at(LIB, f)); }
  list.pulled = new Date().toISOString().slice(0, 10); fs.writeFileSync(LIST, JSON.stringify(list, null, 2) + '\n');
}
for (const f of names) {
  if (!has(at(LIB, f))) { bad.push(`${f}: missing`); continue; }
  if (sha(at(LIB, f)) !== list.files[f]) bad.push(`${f}: edited here. Move the change to ${list.source}, then --pull`);
  for (const [, dep] of fs.readFileSync(at(LIB, f), 'utf8').matchAll(/from '\.\/([\w-]+\.js)'/g)) if (!list.files[dep]) bad.push(`${f} imports ${dep}, which is not on the list`);
  if (has(at(FROM, f)) && sha(at(FROM, f)) !== list.files[f]) news.push(f);
}
console.log(`shared modules: ${names.length} checked, ${bad.length} wrong; ${has(FROM) ? (news.length ? `newer in the source: ${news.join(', ')}` : 'same as in the source') : 'the source skill is not here, hashes only'}`);
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
