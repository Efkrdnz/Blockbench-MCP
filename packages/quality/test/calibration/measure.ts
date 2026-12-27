/**
 * node packages/quality/test/calibration/measure.ts [rule ...]
 * How often does each rule complain about models that people made? Reads .cache/calibration (see ../../README.md) and prints
 * numbers only. With rule names it also lists who was hit.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding, Snapshot } from '@bbmcp/contract';
import { gatherFacts, review, RULES } from '../../src/index.ts';
import { LAZY_PAINT, lazyColour, slopSet } from '../slop.ts';
import { dice } from '../samples.ts';
import { javaBlocks } from './javablock.ts';
import { load } from './store.ts';

interface Sample {
	name: string;
	snapshot: Snapshot;
}
const wanted = process.argv.slice(2);
/** Shells, sprites and effects that are drawn over or around a mob. Not models in their own right. */
const EXTRA = /armor|wind|eyes|flower|charged|crystal|xp_orb|cushion|leash|fireball|harness/;
const vanilla = load('vanilla').filter(({ name }) => !EXTRA.test(name)), parts = load('vanilla-parts').filter(({ name }) => !EXTRA.test(name));
/** The game turns the body of these upright in code. The file shows the parts lying apart. */
const LOOSE = /^(cat|ocelot|polar_bear|chicken|chest_minecart)$/;
const mobs = vanilla.filter(({ name, snapshot }) => snapshot.cubes.length > 1 && !LOOSE.test(name));
/** Without the few old shapes whose picture belongs to a newer shape. */
const skins = [...vanilla, ...parts].filter(({ snapshot: { textures: [t] } }) => t && Math.abs(t.width / t.uvWidth - t.height / t.uvHeight) < 0.01);
const blocks = (process.env.BBMCP_BLOCK_MODS ?? '').split(',').filter(Boolean).flatMap((entry) => {
	const [namespace, folder] = entry.split('=');
	return javaBlocks(['src/main/resources/assets', 'src/generated/resources/assets'].map((path) => join(folder, path)).filter((path) => existsSync(path)), namespace);
});
const clips = (set: Sample[]) => {
	const seen = new Set<string>();
	return set.flatMap(({ name, snapshot }) => snapshot.animations.filter((clip) => {
		// Three variants of a mob share their clips. Count each once.
		const text = JSON.stringify(clip.tracks.map((track) => track.keys));
		return !seen.has(text) && !!seen.add(text);
	}).map((clip) => ({ name: `${name}/${clip.name}`, snapshot: { ...snapshot, animations: [clip], meta: { ...snapshot.meta, target: 'geckolib4.entity' as const } } })));
};

const SETS = {
	mobs: { samples: mobs, areas: ['geometry'] }, skins: { samples: skins, areas: ['uv', 'texture'] },
	blocks: { samples: blocks, areas: ['geometry', 'uv', 'texture'] },
	clips: { samples: clips(vanilla), areas: ['animation'] }, modClips: { samples: clips(load('rigs')), areas: ['animation'] },
	slop: { samples: slopSet(), areas: ['geometry', 'uv', 'texture', 'animation'] },
} as const;
const hits: Record<string, Map<string, Finding[]>> = {};
for (const [set, { samples, areas }] of Object.entries(SETS)) {
	hits[set] = new Map(samples.map(({ name, snapshot }, i) => [`${name}#${i}`, review(snapshot, { stage: 'final', areas })?.findings]));
}
const share = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(0)}%`.padStart(5) : '    -');
console.log(`rule${' '.repeat(26)}${Object.keys(SETS).map((s) => s.padStart(14)).join('')}`);
console.log(`models or clips${' '.repeat(15)}${Object.values(SETS).map((s) => String(s.samples.length).padStart(14)).join('')}`);
for (const rule of RULES) {
	const row = Object.entries(SETS).map(([set, { samples, areas }]) => {
		if (!(areas as readonly string[]).includes(rule.area)) return ' '.repeat(14);
		const of = [...hits[set].values()].map((list) => list.filter((f) => f.rule === rule.id));
		return `${share(of.filter((l) => l.some((f) => f.severity !== 'note')).length, samples.length)} +${share(of.filter((l) => l.length && l.every((f) => f.severity === 'note')).length, samples.length)} n`;
	});
	console.log(rule.id.padEnd(30) + row.join(''));
	if (wanted.includes(rule.id)) for (const [set, map] of Object.entries(hits)) for (const [name, list] of map) for (const f of list) if (f.rule === rule.id) console.log(`    ${set} ${name} ${f.severity} ${f.message.slice(0, 160)} ${f.measured ?? ''}`);
}
console.log('\nper model: errors and tells');
for (const [set, map] of Object.entries(hits)) {
	const counts = [...map.values()].map((list) => new Set(list.filter((f) => f.severity !== 'note').map((f) => f.rule)).size).sort((a, b) => a - b);
	if (counts.length) console.log(`${set.padEnd(10)} none ${share(counts.filter((n) => n === 0).length, counts.length)}, middle ${counts[Math.floor(counts.length / 2)]}, most ${counts[counts.length - 1]}, with an error ${share([...map.values()].filter((l) => l.some((f) => f.severity === 'error')).length, counts.length)}`);
}

// The same vanilla shapes, painted by formulas: how many of the bad skins are caught?
console.log('\nvanilla shapes with formula paint, caught by a texture rule');
const shapes = skins.filter(({ snapshot }) => gatherFacts(snapshot, { stage: 'final' }).painted.reduce((n, f) => n + f.area, 0) > 150);
for (const [style, make] of Object.entries(LAZY_PAINT)) {
	const caught: Record<string, number> = {};
	let any = 0;
	shapes.forEach(({ snapshot }, n) => {
		const found = new Set(review(repaint(snapshot, make(dice(n + 1))), { stage: 'final', areas: ['texture'] }).findings.filter((f) => f.severity !== 'note').map((f) => f.rule));
		if (found.size) any++;
		for (const rule of found) caught[rule] = (caught[rule] ?? 0) + 1;
	});
	console.log(`${style.padEnd(10)}${share(any, shapes.length)}   ${Object.entries(caught).sort((a, b) => b[1] - a[1]).map(([rule, n]) => `${rule}${share(n, shapes.length)}`).join(', ')}`);
}
function repaint(snapshot: Snapshot, lazy: ReturnType<(typeof LAZY_PAINT)[string]>): Snapshot {
	const [texture] = snapshot.textures;
	const pixels = new Uint8Array(texture.width * texture.height * 4);
	const facts = gatherFacts(snapshot, { stage: 'final' });
	facts.cubes.forEach((cube, i) => {
		for (const { grid, face } of cube.faces) grid?.at.forEach((at, k) => {
			if (at < 0 || grid.rgb[k] < 0) return;
			const rgb = lazy(lazyColour(i), { x: k % grid.w, y: Math.floor(k / grid.w), w: grid.w, h: grid.h, cube: cube.cube.name, face });
			pixels.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], at * 4);
		});
	});
	return { ...snapshot, pixels: { [texture.ref]: pixels } };
}
