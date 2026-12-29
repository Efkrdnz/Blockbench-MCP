import type { Part } from './cast.ts';
import type { Opened } from './open.ts';
import { corners, middleLine } from './bent.ts';
import { isSheet, pointOf, shapeOf } from './frame.ts';

/**
 * Names for the parts of a creature that the file calls nothing: from where they are, as anybody would who sees it.
 * They are guesses, and said to be guesses, but they are what makes a leg be built as a leg.
 */
export function guessNames(opened: Opened): string[] {
	const { parts, symmetric, volume, stage } = opened, bare = (name: string) => /^(left_|right_)?part\d+$/.test(name);
	if (!symmetric || parts.filter(({ name }) => bare(name)).length < 0.6 * parts.length) return [];
	const shapes = new Map(parts.map((part) => [part, shapeOf(volume, part.cells)])), root = parts.find(({ parent }) => !parent), told: string[] = [], [, bottom] = stage.min, tall = stage.max[1] - bottom;
	const middle = parts.filter((part) => part.twin === part.name && part !== root), pairs = parts.filter((part) => part.name.startsWith('left_'));
	if (!root || !pairs.length) return [];
	const rename = (old: string, name: string) => {
		if (!bare(old) || parts.some((part) => part.name === name)) return;
		for (const part of parts) {
			for (const key of ['name', 'parent', 'twin', 'inside'] as const) if (part[key] === old) part[key] = name;
		}
		told.push(name);
	};
	const pair = (name: string, to: string) => {
		const right = `right_${name.slice(5)}`;
		rename(name, `left_${to}`);
		rename(right, `right_${to}`);
	};
	/** Head and neck in one: where it bends, one ends and the other begins. */
	const cutNeck = (part: Part) => {
		if (part.twin !== part.name || !(bare(part.name) || part.name === 'head') || parts.some(({ name }) => name === 'neck')) return;
		const shape = shapeOf(volume, part.cells), line = middleLine(volume, part.cells, body.mean, shape).map(({ at }) => at);
		if (line.length < 7 || shape.extent[0] < 1.4 * shape.extent[1]) return;
		const [from, bend, to] = corners(line, 0.9, 2);
		if (to === undefined || bend < 0.25 * to || bend > 0.85 * to) return;
		const [a, b] = [[from, bend], [bend, to]].map(([p, q]) => line[q].map((v, k) => v - line[p][k])), cos = a.reduce((sum, v, k) => sum + v * b[k], 0) / (Math.hypot(...a) * Math.hypot(...b));
		if (cos > 0.94) return;
		const near = (p: readonly number[], first: number, last: number) => Math.min(...line.slice(first, last + 1).map((q) => Math.hypot(...p.map((v, k) => v - q[k])))), front = part.cells.filter((i) => {
			const p = pointOf(volume, i);
			return near(p, bend, to) < near(p, from, bend);
		});
		const gone = new Set(front), old = part.name;
		if (front.length < 0.15 * part.cells.length || gone.size === part.cells.length) return;
		part.cells = part.cells.filter((i) => !gone.has(i));
		if (old === 'head') part.name = part.twin = 'neck';
		else rename(old, 'neck');
		parts.push({ name: 'head', cells: front, parent: 'neck', twin: 'head', from: part.from, form: 'auto' });
		if (!told.includes('head')) told.push('head');
		if (!told.includes('neck')) told.push('neck');
		// What hung on the whole hangs on the half it is nearer to.
		const [tip, base] = [front, part.cells].map((cells) => shapeOf(volume, cells).mean);
		for (const one of parts) if ((one.parent === old || one.parent === 'neck') && one.name !== 'head') {
			const { mean } = shapes.get(one)!, far = (p: readonly number[]) => Math.hypot(...mean.map((v, k) => v - p[k]));
			one.parent = far(tip) < far(base) ? 'head' : 'neck';
		}
	};
	const body = shapes.get(root)!;
	// Legs hang on the body and they, or what hangs on them, reach the ground.
	const down = (part: Part): boolean => shapes.get(part)!.min[1] < bottom + 0.06 * tall + 0.5 || pairs.some((child) => child !== part && child.parent === part.name && down(child));
	const legs = pairs.filter((part) => part.parent === root.name && shapes.get(part)!.mean[1] < body.mean[1] && down(part)).sort((a, b) => shapes.get(a)!.mean[2] - shapes.get(b)!.mean[2]);
	if (!legs.length) return [];
	const shins = legs.map((leg) => pairs.filter((part) => part.parent === leg.name).sort((a, b) => shapes.get(b)!.volume - shapes.get(a)!.volume)[0]);
	rename(root.name, 'body');
	legs.forEach((leg, i) => {
		const word = legs.length === 1 ? 'leg' : legs.length === 2 ? ['front_leg', 'hind_leg'][i] : `leg${i + 1}`;
		pair(leg.name, word);
		if (shins[i]) pair(shins[i].name, `${word}_lower`);
	});
	const sheets = pairs.filter((part) => isSheet(shapes.get(part)!) && shapes.get(part)!.extent[0] > 0.3 * tall).sort((a, b) => shapes.get(b)!.volume - shapes.get(a)!.volume);
	if (sheets[0]) pair(sheets[0].name, 'wing');
	// The front end is the head, what lies between is the neck, and the other end is the tail.
	const ahead = middle.filter((part) => shapes.get(part)!.mean[2] < body.mean[2] - 0.25 * (body.max[2] - body.min[2]) && shapes.get(part)!.max[1] > body.mean[1]).sort((a, b) => shapes.get(a)!.min[2] - shapes.get(b)!.min[2]);
	const head = ahead[0] ?? middle.filter((part) => shapes.get(part)!.min[1] > body.mean[1]).sort((a, b) => shapes.get(b)!.volume - shapes.get(a)!.volume)[0];
	if (head) {
		const holder = parts.find((part) => part.name === head.parent), small = holder && holder !== root && shapes.get(head)!.volume < 0.15 * shapes.get(holder)!.volume;
		// A crumb at the front is a nose, and the head is in the part behind it.
		rename(head.name, small ? 'snout' : 'head');
		if (holder && holder !== root && holder.twin === holder.name && !small) rename(holder.name, 'neck');
		if (small) cutNeck(holder);
		else if (!holder || holder === root) cutNeck(head);
	}
	// Long and thin on the head: horns, or antlers.
	const crown = pairs.filter((part) => part.parent === 'head' && shapes.get(part)!.extent[0] > 2.5 * shapes.get(part)!.extent[1])[0];
	if (crown) pair(crown.name, 'horn');
	// Where the trunk is two lumps, the one behind is the hips.
	const hips = middle.filter((part) => part.parent === 'body' && shapes.get(part)!.mean[2] > body.mean[2] && shapes.get(part)!.extent[0] < 1.5 * shapes.get(part)!.extent[1] && shapes.get(part)!.volume > 0.2 * body.volume)[0];
	if (hips) rename(hips.name, 'hips');
	let tail = middle.filter((part) => part.name !== 'hips' && (part.parent === 'body' || part.parent === 'hips') && shapes.get(part)!.max[2] > body.max[2]).sort((a, b) => shapes.get(b)!.volume - shapes.get(a)!.volume)[0];
	for (let k = 1; tail; k++) {
		rename(tail.name, k > 1 ? `tail${k}` : 'tail');
		const { name } = tail;
		tail = middle.filter((part) => part.parent === name && shapes.get(part)!.extent[0] > 2.5).sort((a, b) => shapes.get(b)!.volume - shapes.get(a)!.volume)[0];
	}
	return told;
}
