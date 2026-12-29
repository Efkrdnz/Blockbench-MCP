import type { Ref, Vec3 } from './contract.ts';
import { contains, type CubeFacts, type Facts } from './facts.ts';
import type { Finding, Rule } from './types.ts';

/**
 * How thick hand-made things are. Measured in December 2026, numbers only: 22 weapons that people modelled for Minecraft (see
 * "Thickness" in the README), and ears, wings, fins and capes of the vanilla mobs. `share` is of the length of the weapon,
 * `least` is what a pixel model may always have. The usual values are what the tools build, the most is where a reviewer objects.
 */
export const SLIM = {
	blade: { usual: 0.04, most: 0.045, least: 2 },
	guard: { usual: 0.065, most: 0.085, least: 3 },
	grip: { usual: 0.055, most: 0.07, least: 3 },
	claw: { usual: 0.035, most: 0.045, least: 2 },
} as const;
export type SlimPart = keyof typeof SLIM;
/** What is much longer than a block is usually not thicker by as much: a scythe of 115 px has a blade of 2. */
const scale = (length: number) => Math.min(length, 48) + Math.max(0, length - 48) / 2;
/** Pixels, in steps of a half: usual thickness of a part on a weapon of this length, and the thickest that still looks right. */
export const slim = (part: SlimPart, length: number) => ({
	usual: Math.max(1, Math.round(SLIM[part].usual * scale(length) * 2) / 2),
	most: Math.max(SLIM[part].least, Math.round(SLIM[part].most * length * 2) / 2),
});
/** Offsets against flickering are no thickness. */
const SLACK = 0.35;

// Names come from the project, its bones and cubes, and the idea in the brief, which is in the language of the user.
const CUTS = /sword|blade|katana|odachi|sab(er|re)|scimitar|dagger|knife|cleaver|glaive|spear|scythe|sickle|(^|[^x])axe(?!l)|halberd|trident|lance|rapier|k[ıi]l[ıi][cç]|balta|han[cç]er|m[ıi]zrak|t[ıi]rpan|b[ıi][cç]a[kğ]/i;
const BLUNT = /(^|[^a-z])(war_?hammer|hammer|great_?hammer|mace|club|staff|gun|cannon|rifle|pistol|crossbow|wand|orb|saw|shield|[cç]eki[cç]|g[üu]rz|t[üu]fek|kalkan|rack|stand|stone|table)/i;
export const EFFECT = /lightning|spark|bolt|aura|glow|flame|smoke|trail|effect/i;
const SHIELD = /shield|buckler|kalkan/i;
/** A board to stand behind: wide both ways and thin by nature. It has no blade, and what is round on it is a disc, a rim or a boss. */
export function isShield({ snapshot, brief, min, max }: Facts): boolean {
	const names = [snapshot.project.name, ...snapshot.bones.map(({ name }) => name), ...snapshot.cubes.map(({ name }) => name), brief?.idea ?? ''].join(' '), [, across, long] = max.map((v, i) => v - min[i]).sort((a, b) => a - b);
	return SHIELD.test(names) && across >= long * 0.4;
}
const PARTS: [SlimPart, RegExp][] = [
	['claw', /claw|spike|fang|thorn|talon|tooth|teeth|barb/i],
	['grip', /grip|handle|hilt|shaft|haft|wrap|pommel/i],
	['guard', /guard|cross|quillon|collar|ricasso|wing|skull|jaw/i],
	['blade', /blade|edge|tip|fuller|point|spine/i],
];

export type Section = NonNullable<NonNullable<Facts['brief']>['forms']>[number]['section'];
const plain = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^\p{L}\p{M}\d*]+/gu, '_');
/** What the brief says a cube is, by its own name first, then by its bones from the inside out. */
export function declared(facts: Facts): Map<CubeFacts, { part: string; section: Section }> {
	const forms = (facts.brief?.forms ?? []).filter(({ part }) => /[\p{L}\d]/u.test(part)).map((form) => ({ ...form, test: new RegExp(`(^|_)${plain(form.part).replace(/^_+|_+$/g, '').replaceAll('*', '.*')}(_|\\d|$)`) })), out = new Map<CubeFacts, { part: string; section: Section }>();
	if (forms.length) for (const cube of facts.cubes) {
		const names = [cube.cube.name];
		for (let at = cube.cube.parent; at; at = facts.bones.get(at)?.parent ?? null) names.push(facts.bones.get(at)?.name ?? '');
		for (const name of names) {
			const form = forms.find(({ test }) => test.test(plain(name)));
			if (form) { out.set(cube, form); break; }
		}
	}
	return out;
}

interface Slice {
	depth: number;
	width: number;
	/** The cubes that reach furthest to either side. */
	outer: CubeFacts[];
}
export interface Slimness {
	length: number;
	/** Axis across the flat side: 0 x, 1 y, 2 z. */
	axis: number;
	slices: Slice[];
}
const SLICES = 48, LUMP = 5;

/** Cuts a long flat thing into slices along its length, whichever way it lies, and says how thick each one is. Drawings count for nothing. */
export function slices(all: readonly CubeFacts[]): Slimness | null {
	const cubes = all.filter((cube) => !cube.plane);
	if (!cubes.length) return null;
	const [low, high] = [[0, 1, 2].map((i) => Math.min(...cubes.map((c) => c.min[i]))), [0, 1, 2].map((i) => Math.max(...cubes.map((c) => c.max[i])))];
	const reach = high.map((v, i) => v - low[i]), axis = reach.indexOf(Math.min(...reach)), [u, v] = [0, 1, 2].filter((i) => i !== axis);
	const points = cubes.flatMap((cube) => {
		const [o, a, b, c] = [0, 1, 2, 4].map((i) => cube.corners[i]), steps = [a, b, c].map((end) => Math.max(1, Math.ceil(Math.hypot(...end.map((n, i) => n - o[i])))));
		const out: { cube: CubeFacts; at: Vec3 }[] = [];
		for (let i = 0; i <= steps[0]; i++) for (let j = 0; j <= steps[1]; j++) for (let k = 0; k <= steps[2]; k++) {
			// Only the shell is needed, large boxes would cost too much.
			if (i % steps[0] && j % steps[1] && k % steps[2]) continue;
			out.push({ cube, at: o.map((n, q) => n + ((a[q] - n) * i) / steps[0] + ((b[q] - n) * j) / steps[1] + ((c[q] - n) * k) / steps[2]) as Vec3 });
		}
		return out;
	});
	const mean = (i: number) => points.reduce((sum, { at }) => sum + at[i], 0) / points.length, [mu, mv] = [mean(u), mean(v)];
	let [xx, yy, xy] = [0, 0, 0];
	for (const { at } of points) [xx, yy, xy] = [xx + (at[u] - mu) ** 2, yy + (at[v] - mv) ** 2, xy + (at[u] - mu) * (at[v] - mv)];
	let angle = Math.atan2(2 * xy, xx - yy) / 2;
	const straight = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
	if (Math.abs(angle - straight) < 0.3) angle = straight;
	const [c, s] = [Math.cos(angle), Math.sin(angle)], along = points.map(({ at }) => (at[u] - mu) * c + (at[v] - mv) * s), across = points.map(({ at }) => (at[v] - mv) * c - (at[u] - mu) * s);
	const from = along.reduce((a, b) => Math.min(a, b)), length = along.reduce((a, b) => Math.max(a, b)) - from;
	const bins = new Map<number, { front?: { cube: CubeFacts; at: number }; back?: { cube: CubeFacts; at: number }; a: number; b: number }>();
	points.forEach(({ cube, at }, i) => {
		const n = Math.min(SLICES - 1, Math.floor(((along[i] - from) / length) * SLICES)), bin = bins.get(n) ?? { a: Infinity, b: -Infinity };
		if (!bin.front || at[axis] > bin.front.at) bin.front = { cube, at: at[axis] };
		if (!bin.back || at[axis] < bin.back.at) bin.back = { cube, at: at[axis] };
		[bin.a, bin.b] = [Math.min(bin.a, across[i]), Math.max(bin.b, across[i])];
		bins.set(n, bin);
	});
	return { length, axis, slices: [...bins.entries()].sort(([a], [b]) => a - b).map(([, { front, back, a, b }]) => ({ depth: front!.at - back!.at, width: b - a, outer: [...new Set([front!.cube, back!.cube])] })) };
}

const num = (value: number) => String(Math.round(value * 10) / 10);
export const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
export const nameOf = (facts: Facts, cube: CubeFacts) => `${cube.cube.parent ? (facts.bones.get(cube.cube.parent)?.name ?? '') : ''} ${cube.cube.name}`;
const partOf = (facts: Facts, cube: CubeFacts): SlimPart | undefined => {
	const own = PARTS.find(([, test]) => test.test(cube.cube.name)) ?? PARTS.find(([, test]) => test.test(nameOf(facts, cube)));
	return own?.[0];
};

function weapon(facts: Facts, everything: readonly CubeFacts[]): Finding[] {
	const all = everything.filter((cube) => !EFFECT.test(nameOf(facts, cube))), whole = slices(all);
	if (!whole || whole.length < 12 || all.length < 3) return [];
	// A body is as deep as it is, and what sits on it or grows from it as well. Then only what is said to be flat, or is called a blade, has to be thin.
	const forms = declared(facts), section = (cube: CubeFacts) => forms.get(cube)?.section, full = (cube: CubeFacts) => section(cube) !== undefined && section(cube) !== 'flat';
	const bodies = all.filter((cube) => full(cube) && !cube.plane && partOf(facts, cube) !== 'grip'), mixed = bodies.length > 0 && Math.max(...[0, 1, 2].map((i) => Math.max(...bodies.map((c) => c.max[i])) - Math.min(...bodies.map((c) => c.min[i])))) > whole.length * 0.2;
	const cubes = all.filter((cube) => !full(cube) && (!mixed || section(cube) === 'flat' || partOf(facts, cube) === 'blade'));
	const shape = slices(cubes);
	if (!shape) return [];
	const { length } = whole, { axis } = shape, refs = new Set<Ref>(), said: string[] = [], kept: string[] = [];
	const blame = (part: SlimPart, measured: number, whose: readonly CubeFacts[], what: string) => {
		const { usual, most } = slim(part, length);
		if (measured <= most + SLACK) return;
		whose.forEach((cube) => refs.add(cube.ref));
		said.push(`${what} ${num(measured)} px`);
		kept.push(`${part} ${num(usual)} to ${num(most)}`);
	};
	const named = (part: SlimPart) => cubes.filter((cube) => !cube.plane && partOf(facts, cube) === part);
	// The usual thickness of the blade, not its thickest place: a ridge or a collar is allowed to stand out.
	const blade = named('blade'), own = blade.length ? slices(blade)! : shape;
	const flat = blade.length && own.axis !== axis ? shape : own, usual = middle(flat.slices.map(({ depth }) => depth));
	blame('blade', usual, (blade.length ? blade : cubes).filter((cube) => !cube.plane && cube.max[axis] - cube.min[axis] >= usual - SLACK), blade.length ? 'the blade is' : 'most of it is');
	// A tooth that lies on the guard goes through it, or through the drawing at its rim. Only what stands free has to be thin by itself.
	const free = (cube: CubeFacts) => !cubes.some((other) => other !== cube && partOf(facts, other) !== 'claw' && contains(other, [0, 1, 2].map((i) => (cube.min[i] + cube.max[i]) / 2) as Vec3, 1));
	const claws = named('claw').filter((cube) => cube.max[axis] - cube.min[axis] > slim('claw', length).most + SLACK && free(cube));
	if (claws.length) blame('claw', Math.max(...claws.map((cube) => cube.max[axis] - cube.min[axis])), claws, 'claws are up to');
	// The round guard of a katana is as deep as it is wide, but only a pixel high. A lump goes on for a while.
	const deepest = [...shape.slices].sort((a, b) => b.depth - a.depth), { depth } = deepest[Math.min(LUMP, deepest.length) - 1];
	blame('guard', depth, [...new Set(deepest.slice(0, LUMP).flatMap(({ outer }) => outer))], 'its deepest part is');
	const grip = named('grip'), handle = grip.length ? middle(slices(grip)!.slices.map(({ depth }) => depth)) : 0;
	if (grip.length) blame('grip', handle, grip.filter((cube) => cube.max[axis] - cube.min[axis] >= handle - SLACK), 'the grip is');
	if (!said.length) return [];
	return [{
		rule: 'geo.thick', severity: 'tell', refs: [...refs],
		message: `Too thick for a weapon ${num(length)} px long, seen from the edge: ${said.join(', ')}.`,
		limit: `${kept.join(', ')} px`,
		fix: `Hand-made weapons are flat: measure along ${'xyz'[axis]}. Blade in two layers, edge 1 and back ${num(slim('blade', length).usual)}. Guard as a flat plate that is wide, not deep, with layers that stand 0.5 to 1 px proud on each side. Claws 1 to ${num(slim('claw', length).most)} px in this direction, 1 at the tip, all in the plane of the blade; what is thinner is drawn with bb_draw.`,
	}];
}

/** Ears, wing skin, fins, capes. In vanilla every one of them is a plane or 1 px thick; the bones of a wing are rods and may be more. */
const SHEET = /(^|_|\b)(ear|fin|cape|cloak|membrane|frill|flap|wing)s?(_|\d|\b|$)|(ear|fin|wing|cape)$/i, ROD = /arm|bone|shoulder|finger|joint|holder|base/i;
function sheets(facts: Facts): Finding[] {
	const thick = facts.cubes.filter((cube) => {
		if (cube.plane || cube.overlay) return false;
		const name = nameOf(facts, cube).replace(/([a-z])([A-Z])/g, '$1_$2'), [a, b] = [...cube.size].sort((x, y) => x - y);
		return SHEET.test(name) && !ROD.test(name) && b >= 4 && a <= b * 0.75 && a > Math.max(1, b * 0.35) + 0.3;
	});
	if (!thick.length) return [];
	const list = thick.slice(0, 4).map(({ cube, size }) => `${cube.name} ${num(Math.min(...size))}`);
	return [{
		rule: 'geo.thick', severity: 'tell', refs: thick.map((cube) => cube.ref), message: `Thin parts built as blocks: ${list.join(', ')}${thick.length > 4 ? ` and ${thick.length - 4} more` : ''} px thick.`, limit: '1 px',
		fix: 'Ears, fins, capes and wing skin are 1 px thick or a drawn plane without thickness (bb_draw). Only the bones of a wing are rods. The body keeps its depth.',
	}];
}

export const thickRule: Rule = {
	id: 'geo.thick', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'a blade, guard, claw, ear or wing that is thicker than hand-made ones are',
	check(facts) {
		const { snapshot, cubes } = facts;
		if (facts.kind === 'entity') {
			// What a boss holds is often a slab, by hand as well: 5 of 9 measured ones. So only its thin parts are judged.
			return sheets(facts);
		}
		if (isShield(facts)) return [];
		const names = [snapshot.project.name, ...snapshot.bones.map(({ name }) => name), ...snapshot.cubes.map(({ name }) => name)].join(' ');
		const says = `${names} ${facts.brief?.idea ?? ''}`;
		if (!facts.brief?.forms?.some(({ section }) => section === 'flat') && (!CUTS.test(says) || BLUNT.test(names))) return [];
		// Items for Java are block models. What fits into a block may be furniture with a blade in it.
		return facts.kind === 'item' || Math.max(...facts.max.map((v, i) => v - facts.min[i])) > 18 ? weapon(facts, cubes) : [];
	},
};
