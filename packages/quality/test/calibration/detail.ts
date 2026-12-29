/**
 * node packages/quality/test/calibration/detail.ts <level> <folder with .geo.json files> ...
 * What do the rules that follow the level of detail say about models that people made? Prints numbers only. Models with far
 * fewer or far more cubes than the level usually has are left out: nobody would have asked for them at this level.
 */
import { basename } from 'node:path';
import { DETAIL, gatherFacts, LEVELS, review, type Detail } from '../../src/index.ts';
import { geoFiles, readGeo } from './geofile.ts';

const [level, ...folders] = process.argv.slice(2) as [Detail, ...string[]];
if (!DETAIL.includes(level) || !folders.length) throw new Error(`Usage: detail.ts ${DETAIL.join('|')} <folder> ...`);
const HELD = /gun|rifle|pistol|cannon|launcher|smg|saw|sword|axe|mace|crucible|ballista|flamethrower|blade|bfg|revolver/, WORN = /armou?r/;
const RULES = ['geo.budget', 'geo.bare_sides', 'geo.slab_limb', 'geo.silhouette_useless', 'geo.thin_limb'];
const counts: Record<string, number[]> = { entity: [], item: [] }, hits = new Map<string, number>();
for (const path of folders.flatMap(geoFiles)) {
	const snapshot = readGeo(path, HELD.test(basename(path)) ? 'geckolib4.item' : 'geckolib4.entity');
	if (!snapshot || snapshot.cubes.length < 4 || WORN.test(path)) continue;
	const { kind } = gatherFacts(snapshot, { stage: 'form' }), n = snapshot.cubes.length, { usual, most } = LEVELS[level];
	if (level !== 'standard' && (n < usual[kind][0] || n > most[kind] * 1.5)) continue;
	counts[kind].push(n);
	const brief = { idea: '', detail: level };
	const loud = new Set(review(snapshot, { stage: 'form', brief, rules: RULES }).findings.filter((f) => f.severity !== 'note' && !/completely/.test(f.message)).map((f) => f.rule));
	for (const rule of loud) hits.set(`${kind} ${rule}`, (hits.get(`${kind} ${rule}`) ?? 0) + 1);
}
for (const [kind, list] of Object.entries(counts)) {
	list.sort((a, b) => a - b);
	console.log(`${kind}: ${list.length} models, cubes ${[0.1, 0.25, 0.5, 0.75, 0.9].map((t) => list[Math.min(list.length - 1, Math.floor(t * list.length))] ?? '-').join(' / ')} (10, 25, 50, 75, 90%)`);
	for (const [rule, n] of hits) if (rule.startsWith(kind)) console.log(`  ${rule.slice(kind.length + 1)}: ${n}`);
}
