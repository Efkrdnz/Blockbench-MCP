import { ToolError, type Vec3 } from '@bbmcp/contract';
import { vec3 } from '@bbmcp/contract/schemas';
import { z } from '../../core/api.ts';
import { across } from './atoms.ts';
import { FORMS, type Part } from './cast.ts';
import { relabel, type Opened } from './open.ts';
import { pointOf, shapeOf } from './frame.ts';

const NAME = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'use a-z, 0-9 and _');
export const editsInput = {
	cut: z.array(z.strictObject({
		part: z.string().describe('Part to take from, or * for all'),
		name: NAME.describe('New part, or one that exists'),
		from: vec3.describe('Lowest corner of a box in model pixels, read off the rulers of the picture'),
		to: vec3.describe('Highest corner'),
	})).optional().describe('What lies in this box becomes a part. On a symmetrical model a left_ part gets its right_ twin by itself'),
	split: z.array(z.strictObject({
		part: z.string(),
		lines: z.record(NAME, z.array(vec3).min(2).max(6)).describe('New part to the line that runs through its middle, joint to joint, e.g. {"left_thigh": [[-3,10,2],[-3,5,1]], "body": [...]}'),
	})).optional().describe('Divides a part among lines, as if you laid a skeleton into it: everything goes to the line it belongs to. Name all pieces, the old part is gone'),
	join: z.array(z.array(z.string()).min(2)).optional().describe('Makes one part of several, under the first name. Twins are joined alike'),
	rename: z.record(z.string(), NAME).optional().describe('Old name to new one. left_ renames right_ along'),
	parent: z.record(z.string(), z.string().nullable()).optional().describe('Part to the part it hangs on, null for the root'),
	set: z.record(z.string(), z.strictObject({
		as: z.enum(FORMS).optional().describe('boxes; bent: a row of turned boxes along a curve (horn, tail, sabre); sheet: a flat plane with holes (wing, leaf, cloth, chain); skip: leave it out. auto decides by the shape'),
		cubes: z.number().int().min(1).max(40).optional().describe('How many it should take, instead of what the level gives'),
		turn: z.union([z.literal('straight'), vec3]).optional().describe('Keep it straight, or the angle its cubes stand at'),
	})).optional().describe('Part to how it is built'),
};
export type Edits = z.infer<z.ZodObject<typeof editsInput>>;

const other = (name: string) => (name.startsWith('left_') ? `right_${name.slice(5)}` : name.startsWith('right_') ? `left_${name.slice(6)}` : name);

export function find(opened: Opened, name: string): Part {
	const part = opened.parts.find((p) => p.name === name);
	if (!part) throw new ToolError('NOT_FOUND', `There is no part "${name}".`, `Parts: ${opened.parts.map((p) => p.name).join(', ')}.`);
	return part;
}

/** Changes the list of parts in the order cut, split, join, rename, parent, set. Works on a copy: a mistake changes nothing. */
export function edit(opened: Opened, edits: Edits): string[] {
	const { volume, symmetric, stage } = opened, notes: string[] = [];
	const work: Opened = { ...opened, parts: opened.parts.map((part) => ({ ...part, cells: part.cells })) };
	const take = (name: string, cells: number[], from: Part[]) => {
		const gone = new Set(cells);
		for (const part of from) part.cells = part.cells.filter((i) => !gone.has(i));
		const known = work.parts.find((part) => part.name === name);
		if (known) known.cells = [...known.cells, ...cells];
		else work.parts.push({ name, cells, parent: from[0]?.name ?? null, twin: null, from: [...new Set(from.flatMap((part) => part.from))].slice(0, 3), form: 'auto' });
	};
	for (const { part, name, from, to } of edits.cut ?? []) {
		const sources = part === '*' ? work.parts.slice() : [find(work, part)];
		const both = symmetric && other(name) !== name;
		const pool = both && part !== '*' && other(part) !== part ? [...sources, ...work.parts.filter((p) => p.name === other(part))] : sources;
		const inside = pool.flatMap((p) => p.cells).filter((i) => pointOf(volume, i).every((v, k) => v >= Math.min(from[k], to[k]) && v <= Math.max(from[k], to[k])));
		if (!inside.length) throw new ToolError('BAD_INPUT', `Nothing of ${part} lies in the box for "${name}" (${from.join(',')} to ${to.join(',')}).`, `${part === '*' ? 'The model' : part} reaches ${reach(pool.flatMap((p) => p.cells), opened)}.`);
		take(name, inside, pool);
		if (both) {
			const mirror = new Set(pool.flatMap((p) => p.cells)), twins = inside.map((i) => across(volume, i)).filter((i) => mirror.has(i));
			if (twins.length) take(other(name), twins, pool);
		}
		// Horns go with the head that was cut from the neck they hung on.
		for (const p of work.parts) {
			const old = pool.find((one) => one.name === p.parent && one.cells.length), fresh = [name, ...(both ? [other(name)] : [])].filter((one) => one !== p.name && work.parts.some((q) => q.name === one));
			if (old && p.name !== name && !fresh.includes(p.name) && p !== old) p.parent = nearest(work, p, [old.name, ...fresh], volume) ?? p.parent;
		}
	}
	for (const { part, lines } of edits.split ?? []) {
		const source = find(work, part), sources = symmetric && other(part) !== part ? [source, ...work.parts.filter((p) => p.name === other(part))] : [source];
		const all: { name: string; line: Vec3[]; wide: number }[] = [];
		for (const [name, line] of Object.entries(lines)) {
			const wide = widthAlong(opened, line as Vec3[]);
			all.push({ name, line: line as Vec3[], wide });
			if (symmetric && other(name) !== name && !lines[other(name)]) all.push({ name: other(name), line: (line as Vec3[]).map(([x, y, z]) => [2 * stage.middle - x, y, z]), wide });
		}
		const own = new Map(all.map(({ name }) => [name, [] as number[]]));
		for (const i of sources.flatMap((p) => p.cells)) {
			const p = pointOf(volume, i);
			own.get(all.reduce((a, b) => (distance(p, b.line) / b.wide < distance(p, a.line) / a.wide ? b : a)).name)!.push(i);
		}
		const empty = [...own].filter(([, cells]) => !cells.length).map(([name]) => name);
		if (empty.length) throw new ToolError('BAD_INPUT', `Nothing of ${part} is nearest to the line of ${empty.join(', ')}.`, `${part} reaches ${reach(source.cells, opened)}. Lines run through the middle of the piece.`);
		const { parent } = source;
		work.parts = work.parts.filter((p) => !sources.includes(p));
		for (const [name, cells] of own) take(name, cells, []);
		for (const p of work.parts) if (own.has(p.name) || sources.some((s) => s.name === p.parent)) p.parent = nearest(work, p, [...own.keys()], volume) ?? parent;
		const root = work.parts.filter((p) => own.has(p.name)).sort((a, b) => b.cells.length - a.cells.length)[0];
		root.parent = parent;
	}
	const joining = (edits.join ?? []).flatMap((names) => {
		const twins = names.map(other);
		return symmetric && twins.some((name, k) => name !== names[k]) && twins.every((name) => work.parts.some((p) => p.name === name)) && !names.includes(twins[0]) ? [names, twins] : [names];
	});
	for (const names of joining) {
		const [first, ...rest] = names.map((name) => find(work, name));
		for (const part of rest) {
			if (part === first) continue;
			first.cells = [...first.cells, ...part.cells];
			first.from = [...new Set([...first.from, ...part.from])];
			if (first.parent === part.name) first.parent = part.parent === first.name ? null : part.parent;
			for (const p of work.parts) if (p.parent === part.name && p !== first) p.parent = first.name;
			work.parts = work.parts.filter((p) => p !== part);
		}
		first.form = 'auto';
	}
	const names = Object.entries(edits.rename ?? {}), renamed = new Map(names);
	for (const [old, name] of names) if (symmetric && other(old) !== old && other(name) !== name && !renamed.has(other(old)) && work.parts.some((p) => p.name === other(old))) renamed.set(other(old), other(name));
	for (const old of renamed.keys()) find(work, old);
	for (const p of work.parts) {
		p.name = renamed.get(p.name) ?? p.name;
		if (p.parent) p.parent = renamed.get(p.parent) ?? p.parent;
	}
	const twice = work.parts.find((p, i) => work.parts.findIndex((q) => q.name === p.name) !== i);
	if (twice) throw new ToolError('BAD_INPUT', `Two parts would be called ${twice.name}.`, 'Join them, or pick another name.');
	for (const [name, parent] of Object.entries(edits.parent ?? {})) {
		const part = find(work, name);
		if (parent) for (let up: Part | undefined = find(work, parent); up; up = work.parts.find((p) => p.name === up!.parent)) if (up === part) throw new ToolError('BAD_INPUT', `${name} would hang on itself.`);
		part.parent = parent;
	}
	for (const [name, { as, cubes, turn }] of Object.entries(edits.set ?? {})) for (const part of symmetric && work.parts.some((p) => p.name === other(name)) ? [find(work, name), find(work, other(name))] : [find(work, name)]) {
		if (as) part.form = as;
		if (cubes) part.boxes = cubes;
		if (turn) part.turn = turn === 'straight' ? turn : ((part.name === name ? turn : [turn[0], -turn[1], -turn[2]]) as Vec3);
	}
	const lost = work.parts.filter((p) => !p.cells.length).map((p) => p.name);
	work.parts = work.parts.filter((p) => p.cells.length);
	if (lost.length) notes.push(`Nothing is left of ${lost.join(', ')}.`);
	for (const p of work.parts) if (p.parent && !work.parts.some((q) => q.name === p.parent)) p.parent = nearest(work, p, work.parts.map((q) => q.name), volume);
	if (!work.parts.some((p) => !p.parent)) work.parts.reduce((a, b) => (b.cells.length > a.cells.length ? b : a)).parent = null;
	findPairs(work);
	opened.parts = work.parts;
	relabel(opened);
	return notes;
}

/** Which parts are each other's mirror image, or their own. */
export function findPairs(opened: Opened): void {
	const { volume, parts, symmetric } = opened;
	const at = new Map<number, number>();
	parts.forEach(({ cells }, i) => cells.forEach((cell) => at.set(cell, i)));
	parts.forEach((part, i) => {
		part.twin = null;
		if (!symmetric) return;
		const hits = new Map<number, number>();
		for (const cell of part.cells) {
			const k = at.get(across(volume, cell));
			if (k !== undefined) hits.set(k, (hits.get(k) ?? 0) + 1);
		}
		const [best] = [...hits].sort((a, b) => b[1] - a[1]);
		if (best && best[1] > 0.55 * Math.max(part.cells.length, parts[best[0]].cells.length) && (best[0] === i || parts[best[0]].name === other(part.name))) part.twin = parts[best[0]].name;
	});
}

export function reach(cells: number[], { volume }: Opened): string {
	const { min, max } = shapeOf(volume, cells);
	return `from ${min.join(', ')} to ${max.join(', ')}`;
}
function distance(p: Vec3, line: Vec3[]): number {
	let best = Infinity;
	for (let k = 0; k + 1 < line.length; k++) {
		const a = line[k], ab = line[k + 1].map((v, i) => v - a[i]), l = ab.reduce((s, v) => s + v * v, 0) || 1;
		const t = Math.max(0, Math.min(1, p.reduce((s, v, i) => s + (v - a[i]) * ab[i], 0) / l));
		best = Math.min(best, Math.hypot(...p.map((v, i) => v - a[i] - ab[i] * t)));
	}
	return best;
}
/** Usual half thickness of the model along a line: a body reaches further from its middle than a leg. */
function widthAlong({ volume }: Opened, line: Vec3[]): number {
	const { n, lo, res, depth } = volume, found: number[] = [];
	for (let k = 0; k + 1 < line.length; k++) for (let s = 0; s <= 8; s++) {
		const c = line[k].map((v, i) => Math.floor((v + ((line[k + 1][i] - v) * s) / 8 - lo[i]) * res));
		if (c.every((v, i) => v >= 0 && v < n[i])) found.push(depth[(c[2] * n[1] + c[1]) * n[0] + c[0]] / res);
	}
	const real = found.filter((v) => v > 0).sort((a, b) => a - b);
	return Math.max(0.5, real[real.length >> 1] ?? 0.5);
}
function nearest(opened: Opened, part: Part, names: string[], volume: Opened['volume']): string | null {
	const own = shapeOf(volume, part.cells);
	const touching = new Map<string, number>(), at = new Map<number, string>();
	for (const p of opened.parts) if (p !== part && names.includes(p.name)) for (const i of p.cells) at.set(i, p.name);
	const { n } = volume;
	for (const i of part.cells) for (const s of [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]]) {
		const name = at.get(i + s);
		if (name) touching.set(name, (touching.get(name) ?? 0) + 1);
	}
	const size = (name: string) => opened.parts.find((p) => p.name === name)!.cells.length;
	// The larger neighbour holds the smaller one.
	const [best] = [...touching].filter(([name]) => size(name) > part.cells.length).sort((a, b) => b[1] - a[1]);
	if (best) return best[0];
	const rest = opened.parts.filter((p) => p !== part && names.includes(p.name) && p.cells.length > part.cells.length).map((p) => ({ name: p.name, d: Math.hypot(...shapeOf(volume, p.cells).mean.map((v, k) => v - own.mean[k])) }));
	return rest.sort((a, b) => a.d - b.d)[0]?.name ?? null;
}
