import type { Bone, FaceName, Ref, Vec3 } from './contract.ts';
import { apply, boneTransforms, FACES, rotation } from './contract.ts';
import { DETAIL, detailOf, LEVELS, pictureOf, SMOOTH_MOST } from './detail.ts';
import { contains, dot, pointOn, type CubeFacts, type FaceFacts, type Facts } from './facts.ts';
import { boxOf, outlines, overlapDepth, sharedPlanes, type Clash } from './space.ts';
import { bodyRule } from './bodies.ts';
import { thickRule } from './slim.ts';
import type { Finding, Rule, Severity } from './types.ts';

export const num = (value: number, digits = 2) => String(Number(value.toFixed(digits)));
export const vec = (v: readonly number[]) => v.map((n) => num(n)).join(', ');
export const dims = (cube: CubeFacts) => cube.size.map((n) => num(n)).join('x');
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Names for a sentence: at most `most`, then how many more. */
export function names(items: readonly string[], most = 4): string {
	return items.length > most ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', ');
}
const find = (rule: string, severity: Severity, refs: Ref[], message: string, extra: Partial<Finding> = {}): Finding => ({ rule, severity, refs, message, ...extra });
const whole = (value: number, step = 1) => Math.abs(value / step - Math.round(value / step)) * step < 0.001;
const solid = (facts: Facts) => facts.cubes.filter((cube) => !cube.plane);

/** Part of the outline that only this cube fills, from the side where it matters most. */
function outlineShare(facts: Facts): (cube: CubeFacts) => number {
	const views = outlines(facts.cubes, facts.min, facts.max);
	return (cube) => Math.max(...views.map((view) => view.alone.get(cube)!));
}
/** Square pixels of a cube's best side that stand at least 1 px in front of whatever is behind: a slat over a pit, a belt on a coat. */
function relief(cube: CubeFacts, cubes: readonly CubeFacts[]): number {
	return Math.max(0, ...cube.faces.map((face) => {
		const w = Math.max(1, Math.round(face.size[0])), h = Math.max(1, Math.round(face.size[1]));
		const into: Vec3 = [-face.normal[0], -face.normal[1], -face.normal[2]];
		let stands = 0;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const point = pointOn(face, (x + 0.5) / w, (y + 0.5) / h);
			// The side of a cube further out may cover it. Below its own surface nothing else may begin within a pixel.
			if (!cubes.some((other) => other !== cube && !other.plane && [0.03, -0.45, -0.95].some((out) => contains(other, point.map((v, i) => v - into[i] * out) as Vec3)))) stands++;
		}
		return (stands / (w * h)) * face.area;
	}));
}
const FLAT = 3;
/** Share of such cubes that hand-made detailed models rarely pass. */
const CRUMBS = 0.3;

/** Cubes, and bones with cubes, that continue each other in one curve: horn, tail, blade. Their angles belong together. */
/** Boxes that bb_trace laid along a drawn outline. Their angles and sizes are those of its edges, so habits of the pixel grid do not count for them. */
function alongPicture(facts: Facts): Set<Ref> {
	const picture = pictureOf(facts.snapshot.meta);
	if (picture?.style !== 'smooth') return new Set();
	return new Set(facts.cubes.filter(({ cube }) => cube.parent && (facts.bones.get(cube.parent)?.name ?? '') in (picture.built ?? {})).map(({ ref }) => ref));
}
function curves(facts: Facts): Set<Ref> {
	const out = new Set<Ref>(), turned = (item?: { rotation: Vec3 }) => !!item && item.rotation.some((a) => a !== 0);
	const bends = (a: CubeFacts, b: CubeFacts) => {
		const [p, q] = [boxOf(a), boxOf(b)];
		// One side stays the same and is about as long, the other two turn around it by a step, and they reach into each other.
		return p.axes.some((axis, i) => Math.abs(dot(axis, q.axes[i])) > 0.9999 && Math.abs(p.half[i] - q.half[i]) < 0.8 && Math.abs(dot(p.axes[(i + 1) % 3], q.axes[(i + 1) % 3])) < 0.9998) && overlapDepth(p, q) > -0.05;
	};
	for (const [ref, own] of facts.inBone) {
		const list = own.filter(({ cube }) => turned(cube));
		list.forEach((a, i) => list.slice(i + 1).forEach((b) => bends(a, b) && out.add(a.ref).add(b.ref)));
		const bone = ref ? facts.bones.get(ref) : undefined, parent = bone?.parent ? facts.bones.get(bone.parent) : undefined;
		// A stretch of the curve may be straight.
		for (const straight of own.filter(({ cube }) => !turned(cube))) {
			const next = list.filter((b) => bends(straight, b));
			if (next.some((b) => out.has(b.ref) || vec(b.cube.rotation) !== vec(next[0].cube.rotation))) for (const cube of [straight, ...next]) out.add(cube.ref);
		}
		if (facts.snapshot.project.boneRig && turned(bone) && turned(parent) && own.some((a) => (facts.inBone.get(parent!.ref) ?? []).some((b) => bends(a, b)))) out.add(bone!.ref).add(parent!.ref);
	}
	return out;
}

/** The planes of one drawing (mane_1, mane_2, ...) are one thing to look at, so they count as one. */
function countOf(facts: Facts): { count: number; drawn: string } {
	const drawings = new Set<string>();
	let boxes = 0;
	for (const { cube, plane } of facts.cubes) {
		const base = plane && /^(.+)_\d+$/.exec(cube.name)?.[1];
		if (base) drawings.add(`${cube.parent} ${base}`);
		else boxes++;
	}
	const count = boxes + drawings.size;
	return { count, drawn: count < facts.cubes.length ? ` (${facts.cubes.length} with every plane of a drawing)` : '' };
}

/** Where a model of this kind starts to get busy, at the level of detail the user asked for. The one voice for it: tools that talk about the count ask this rule. */
const budget: Rule = {
	id: 'geo.budget', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'too many cubes for the kind of model and the level of detail',
	check(facts) {
		const agreed = facts.limit('cubes'), { count, drawn } = countOf(facts), level = detailOf(facts.brief, facts.snapshot.meta), smooth = alongPicture(facts).size > count / 2;
		const limit = typeof agreed === 'number' ? agreed : smooth ? SMOOTH_MOST[level] : LEVELS[level].most[facts.kind];
		if (count <= limit) return [];
		const share = outlineShare(facts);
		const least = solid(facts).filter((cube) => share(cube) < 0.75 && relief(cube, facts.cubes) < FLAT).sort((a, b) => a.volume - b.volume);
		const higher = DETAIL[DETAIL.indexOf(level) + 1];
		const usual = level !== 'standard' ? `${level} ones usually have ${LEVELS[level].usual[facts.kind].join(' to ')}` : `Vanilla ${facts.kind === 'entity' ? 'mobs use 4 to 23' : 'blocks rarely need more than 16'}, and without a wish for more detail it stays calm up to about ${limit}`;
		// No parts, so that this stays one finding, said once, while the count changes.
		return [find('geo.budget', 'tell', [], typeof agreed === 'number' ? `${count} cubes${drawn}, more than the brief agrees on.` : `${count} cubes${drawn}. ${usual[0].toUpperCase()}${usual.slice(1)}.`, {
			measured: `${count} cubes`, limit: String(limit),
			fix: `${least.length ? `Paint what adds nothing to the shape: ${names(least.map((c) => c.cube.name), 6)}. ` : 'Every cube shows in the outline or in relief, so cut none blindly; merge neighbours that form one shape. '}${typeof agreed !== 'number' && higher ? `If the user asked for more detail than "${level}", set detail: "${higher}" in the brief. ` : ''}If the model needs them, agree on a number there (limits.cubes).`,
		})];
	},
};

/** A side that nothing covers and nothing stands on. */
const bareSides: Rule = {
	id: 'geo.bare_sides', area: 'geometry', severity: 'tell', from: 'form',
	about: 'large plain boxes on a model that was meant to be detailed',
	check(facts) {
		const level = detailOf(facts.brief, facts.snapshot.meta), limit = LEVELS[level].bare?.[facts.kind];
		if (!limit) return [];
		const surface = facts.cubes.flatMap((cube) => cube.faces).reduce((sum, face) => sum + face.area * face.exposed, 0);
		const bare = solid(facts).filter((cube) => !cube.overlay).flatMap((cube) => cube.faces).filter((face) => face.exposed >= 0.9 && face.normal[1] > -0.7).sort((a, b) => b.area - a.area).slice(0, 4);
		const share = bare.reduce((sum, face) => sum + face.area, 0) / surface;
		if (share <= limit) return [];
		// No parts, for the same reason as the budget: while the model grows this stays one finding.
		return [find('geo.bare_sides', 'tell', [], `The brief says ${level}, but four plain sides make up ${num(share * 100, 0)}% of what can be seen: ${names(bare.map((face) => `${face.cube.cube.name} ${face.face} ${num(face.size[0])}x${num(face.size[1])}`))}.`, {
			measured: `${num(share * 100, 0)}%`, limit: `${num(limit * 100, 0)}%`,
			fix: 'Break these up with form that has a reason: split at a joint, taper in two steps, a plate, strap or rim 1 px proud. No warts or loose bits.',
		})];
	},
};

const useless: Rule = {
	id: 'geo.silhouette_useless', area: 'geometry', severity: 'tell', from: 'form',
	about: 'cubes that show neither in the outline nor in relief',
	check(facts) {
		if (facts.cubes.length < 3) return [];
		const share = outlineShare(facts), curved = curves(facts), traced = alongPicture(facts);
		const total = facts.cubes.reduce((sum, cube) => sum + cube.volume, 0);
		const wrapped = (cube: CubeFacts) => facts.cubes.some((other) => other !== cube && other.overlay && cube.corners.every((corner) => contains(other, corner, 0.01)));
		const found = solid(facts).filter((cube) => cube.opaque && !cube.overlay && !curved.has(cube.ref) && !wrapped(cube) && share(cube) < 0.75).flatMap((cube) => {
			const shown = cube.faces.reduce((sum, face) => sum + face.exposed * face.area, 0);
			if (shown < 0.5) return [find('geo.silhouette_useless', 'tell', [cube.ref], `${cube.cube.name} (${dims(cube)}) is completely inside other cubes. Nobody can see it.`, { fix: 'Delete it.' })];
			// Large cubes hidden behind others in outline (a body under wings) still carry the model. Small ones are decoration.
			if (cube.volume > total * 0.05 || traced.has(cube.ref) || relief(cube, facts.cubes) >= FLAT) return [];
			return [find('geo.silhouette_useless', 'note', [cube.ref], `${cube.cube.name} (${dims(cube)}) shows neither in the outline nor in relief.`, { fix: 'Paint it onto the cube behind it, or make it bigger so that it earns its place.' })];
		});
		// More detail is no licence for crumbs. One or two do no harm on a large model, a quarter of it is clutter.
		const crumbs = found.filter(({ severity }) => severity === 'note');
		if (!LEVELS[detailOf(facts.brief, facts.snapshot.meta)].bare || crumbs.length < 8 || crumbs.length <= facts.cubes.length * CRUMBS) return found;
		return [...found.filter((f) => !crumbs.includes(f)), find('geo.silhouette_useless', 'tell', crumbs.flatMap(({ refs }) => refs), `${crumbs.length} of ${facts.cubes.length} cubes show neither in the outline nor in relief: ${names(crumbs.map(({ refs }) => facts.byCube.get(refs[0])!.cube.name), 6)}. That is clutter, not detail.`, {
			measured: `${num((crumbs.length / facts.cubes.length) * 100, 0)}%`, limit: `${CRUMBS * 100}%`, fix: 'Paint them, or merge several into one form that stands at least 1 px proud and 3 px wide.',
		})];
	},
};

const subpixel: Rule = {
	id: 'geo.subpixel', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'sizes and positions off the pixel grid',
	check(facts) {
		const out: Finding[] = [], traced = alongPicture(facts);
		// 16.5175 - 15.5175 is a hair less than 1, and GeckoLib rounds it down to a picture 0 px wide.
		const short = facts.snapshot.project.format === 'modded_entity' ? [] : solid(facts).filter((cube) => cube.cube.boxUv && cube.size.some((side) => whole(side) && Math.floor(side) < Math.round(side)));
		const thin = solid(facts).filter((cube) => !cube.overlay && !traced.has(cube.ref) && cube.size.some((side) => side > 0 && side < 0.999));
		const boxes = solid(facts).filter((cube) => cube.cube.boxUv && !thin.includes(cube) && cube.size.some((side) => !whole(side)));
		// A turned cube, and whatever continues it, ends up between the pixels whatever the numbers say.
		const between = solid(facts).filter((cube) => !traced.has(cube.ref) && !thin.includes(cube) && !boxes.includes(cube) && cube.cube.inflate === 0 && [...cube.cube.from, ...cube.cube.to].some((v) => !whole(v, 0.25) && Math.abs(v * 2 - Math.round(v * 2)) / 2 > 0.105));
		const carried = facts.cubes.filter(({ cube }) => cube.rotation.some((a) => a !== 0));
		for (const one of carried) for (const cube of between) if (!carried.includes(cube) && overlapDepth(boxOf(one), boxOf(cube)) > -0.05) carried.push(cube);
		const odd = between.filter((cube) => !carried.includes(cube));
		if (short.length) out.push(find('geo.subpixel', 'note', short.map((c) => c.ref), `${plural(short.length, 'box UV cube')} a hair smaller than whole pixels: ${names(short.map((c) => c.cube.name))}. GeckoLib rounds the size down, so the texture loses a pixel in Blockbench. bb_export writes the whole number.`, { fix: `bb_edit puts it right when the size is set again, e.g. {"ref":"${short[0].ref}","size":[${short[0].size.map((side) => num(side))}]}.` }));
		if (thin.length) out.push(find('geo.subpixel', 'tell', thin.map((c) => c.ref), `${plural(thin.length, 'cube')} thinner than one pixel: ${names(thin.map((c) => `${c.cube.name} ${dims(c)}`))}. They shimmer at a distance and their texture is squeezed.`, { limit: '1 px', fix: 'Make them 1 px thick, turn them into a flat plane (size 0 on one axis), or paint them.' }));
		if (boxes.length) out.push(find('geo.subpixel', 'tell', boxes.map((c) => c.ref), `${plural(boxes.length, 'box UV cube')} with a fractional size: ${names(boxes.map((c) => `${c.cube.name} ${dims(c)}`))}. Box UV rounds the size down, so the pixels are stretched.`, { fix: facts.snapshot.project.optionalBoxUv ? 'bb_uv pack gives them per-face UV, which holds any size: do not round a shape for its UV. If the size is an accident, make it whole.' : 'Use whole sizes. To grow a cube slightly, use inflate.' }));
		if (odd.length) out.push(find('geo.subpixel', facts.kind === 'entity' ? 'note' : 'tell', odd.map((c) => c.ref), `${plural(odd.length, 'cube')} at positions like ${vec(odd[0].cube.from)}: ${names(odd.map((c) => c.cube.name))}.`, { limit: 'whole pixels, .5 to centre an odd width', fix: 'Move the corners to whole pixels. A nudge of up to 0.1 px against flickering is fine.' }));
		return out;
	},
};

const angles: Rule = {
	id: 'geo.odd_angle', area: 'geometry', severity: 'error', from: 'blockout',
	about: 'rotations the target cannot load, or crooked values',
	check(facts) {
		const out: Finding[] = [];
		const allowed = facts.profile?.limits.cubeAngles;
		if (allowed) {
			const bad = facts.cubes.filter(({ cube }) => cube.rotation.some((a) => !allowed.some((ok) => Math.abs(ok - a) < 0.001)) || (facts.profile!.limits.singleAxis && cube.rotation.filter((a) => Math.abs(a) > 0.001).length > 1));
			if (bad.length) out.push(find('geo.odd_angle', 'error', bad.map((c) => c.ref), `${names(bad.map((c) => `${c.cube.name} is turned ${vec(c.cube.rotation)}`), 3)}. ${facts.profile!.label} loads only ${allowed.filter((a) => a > 0).join(' or ')} degrees around one axis.`, { fix: 'Turn each cube around one axis by 22.5 or 45 degrees, either way.' }));
			return out;
		}
		const curved = new Set([...curves(facts), ...alongPicture(facts)]), turned = [...facts.cubes.map((c) => ({ ref: c.ref, name: c.cube.name, rotation: c.cube.rotation })), ...(facts.snapshot.project.boneRig ? facts.snapshot.bones : [])];
		const crooked = turned.filter(({ ref, rotation }) => !curved.has(ref) && rotation.some((a) => !whole(a, 0.5)));
		if (crooked.length) out.push(find('geo.odd_angle', 'note', crooked.map((c) => c.ref), `Crooked angles: ${names(crooked.map((c) => `${c.name} ${vec(c.rotation)}`), 3)}.`, { limit: 'whole or half degrees', fix: 'Round them. 22.5 and 45 read cleanest for a static tilt.' }));
		return out;
	},
};

const manyAngles: Rule = {
	id: 'geo.too_many_angles', area: 'geometry', severity: 'note', from: 'form',
	about: 'every part tilted by another angle',
	check(facts) {
		const byAngle = new Map<string, Ref[]>(), curved = new Set([...curves(facts), ...alongPicture(facts)]);
		const add = (ref: Ref, rotation: Vec3) => {
			if (!curved.has(ref)) for (const a of rotation) if (Math.abs(a) > 0.01) byAngle.set(num(Math.abs(a), 1), [...(byAngle.get(num(Math.abs(a), 1)) ?? []), ref]);
		};
		for (const { cube } of facts.cubes) add(cube.ref, cube.rotation);
		if (facts.snapshot.project.boneRig) for (const bone of facts.snapshot.bones) add(bone.ref, bone.rotation);
		const limit = Math.max(6, Math.round(facts.cubes.length * 0.6));
		if (byAngle.size <= limit) return [];
		return [find('geo.too_many_angles', 'note', [...new Set([...byAngle.values()].flat())], `${byAngle.size} different angles: ${[...byAngle.keys()].map(Number).sort((a, b) => a - b).join(', ')}.`, { measured: String(byAngle.size), limit: String(limit), fix: 'Pick two or three tilts and use them again.' })];
	},
};

const bounds: Rule = {
	id: 'geo.bounds', area: 'geometry', severity: 'error', from: 'blockout',
	about: 'cubes outside the box the target can load',
	check(facts) {
		const box = facts.profile?.limits.bounds;
		if (!box) return [];
		const out = facts.cubes.filter(({ cube }) => cube.from.some((v, i) => Math.min(v, cube.to[i]) < box.min[i] - 1e-4 || Math.max(v, cube.to[i]) > box.max[i] + 1e-4));
		return out.length ? [find('geo.bounds', 'error', out.map((c) => c.ref), `${names(out.map((c) => `${c.cube.name} reaches ${vec(c.cube.from)} to ${vec(c.cube.to)}`), 3)}. The game refuses block models outside ${box.min[0]}..${box.max[0]}.`, { fix: 'Move or shorten the cube, or split the model into two blocks.' })] : [];
	},
};

/** What two overlapping faces show at a point of the shared patch. */
function shownAt(face: FaceFacts, point: Vec3): number | null | undefined {
	const [o, x, , y] = face.corners;
	const right: Vec3 = [x[0] - o[0], x[1] - o[1], x[2] - o[2]], down: Vec3 = [y[0] - o[0], y[1] - o[1], y[2] - o[2]], d: Vec3 = [point[0] - o[0], point[1] - o[1], point[2] - o[2]];
	if (!face.grid) return undefined;
	const s = dot(d, right) / dot(right, right), t = dot(d, down) / dot(down, down);
	const col = Math.min(face.grid.w - 1, Math.max(0, Math.floor(s * face.grid.w))), row = Math.min(face.grid.h - 1, Math.max(0, Math.floor(t * face.grid.h)));
	const rgb = face.grid.rgb[row * face.grid.w + col];
	return rgb < 0 ? null : rgb;
}
/** Nobody can see a face that lies inside this cube. A side that is switched off only opens it to those who look the other way. */
const hides = (cube: CubeFacts, face: FaceFacts) => !cube.plane && cube.faces.every(({ grid }) => !grid || grid.rgb.every((v) => v >= 0))
	&& FACES.every((side) => cube.faces.some((f) => f.face === side) || dot(outward(cube, side), face.normal) < -0.99);
const AXIS = { east: 0, west: 0, up: 1, down: 1, south: 2, north: 2 } as const;
const outward = ({ matrix }: CubeFacts, side: FaceName): Vec3 => {
	const i = AXIS[side], sign = side === 'west' || side === 'down' || side === 'north' ? -1 : 1, column: Vec3 = [matrix[i], matrix[4 + i], matrix[8 + i]];
	return column.map((v) => (v * sign) / Math.hypot(...column)) as Vec3;
};
const reach = ({ patch, centre }: Clash, i: number) => Math.max(...patch.map((corner) => Math.abs(corner[i] - centre[i]))) + 0.1;
/** Share of the patch where both faces are visible and show different colours. Undefined without pixels. */
function flicker(clash: Clash, cubes: readonly CubeFacts[]): { open: number; differs?: number } {
	const samples: Vec3[] = [];
	for (const corner of clash.patch) for (const k of [0.15, 0.4, 0.65, 0.9]) samples.push(corner.map((v, i) => clash.centre[i] + (v - clash.centre[i]) * k) as Vec3);
	const near = cubes.filter((cube) => cube !== clash.a.cube && cube !== clash.b.cube && cube.min.every((v, i) => v <= clash.centre[i] + reach(clash, i)) && cube.max.every((v, i) => v >= clash.centre[i] - reach(clash, i)));
	let open = 0, differs = 0, known = 0;
	for (const p of samples) {
		const lifted = p.map((v, i) => v + clash.a.normal[i] * 0.03) as Vec3;
		if (near.some((cube) => contains(cube, lifted) && hides(cube, clash.a))) continue;
		const [a, b] = [shownAt(clash.a, p), shownAt(clash.b, p)];
		// One of them is see-through here: nothing to fight about.
		if (a === null || b === null) continue;
		open++;
		if (a === undefined || b === undefined) continue;
		known++;
		if (a !== b) differs++;
	}
	return { open: open / samples.length, differs: known ? differs / known : undefined };
}
/** Just enough in front of the other face, in the numbers bb_edit takes: along the cube's own axis, so its outline stays. */
function across({ cube: { cube }, face }: FaceFacts, { snapshot }: Facts): string {
	const step: Vec3 = [0, 0, 0];
	step[AXIS[face]] = face === 'west' || face === 'down' || face === 'north' ? -0.05 : 0.05;
	return apply(rotation(cube.rotation, snapshot.project.eulerOrder), step).map((v) => num(v, 3)).join();
}
const zfight: Rule = {
	id: 'geo.zfight', area: 'geometry', severity: 'error', from: 'blockout',
	about: 'two faces in the same place, which flicker in the game',
	check(facts) {
		const pairs = new Map<string, { clashes: Clash[]; area: number; sure: boolean }>();
		for (const clash of sharedPlanes(facts.cubes)) {
			// Neighbours in one plane only meet at an edge.
			if (clash.area < 0.05) continue;
			const { open, differs } = flicker(clash, facts.cubes);
			if (open * clash.area < 0.05 || (differs !== undefined && differs < 0.1)) continue;
			const key = `${clash.a.cube.ref} ${clash.b.cube.ref}`;
			const pair = pairs.get(key) ?? { clashes: [], area: 0, sure: true };
			pair.clashes.push(clash);
			pair.area += clash.area * open;
			if (differs === undefined) pair.sure = false;
			pairs.set(key, pair);
		}
		const all = [...pairs.values()].filter(({ area }) => area >= 0.1).sort((x, y) => y.area - x.area).map(({ clashes, area, sure }) => {
			const { a, b } = clashes.reduce((best, clash) => (clash.area > best.area ? clash : best));
			const smaller = a.cube.volume <= b.cube.volume ? a : b, other = smaller === a ? b : a;
			// Two bones may be alternatives (vanilla villagers have two pairs of arms) or move apart. Two cubes of one bone always flicker, and a folder is no bone.
			const apart = facts.snapshot.project.boneRig && a.cube.cube.parent !== b.cube.cube.parent;
			// Before anything is painted a fix costs nothing, so even a small patch is worth it. On a finished model it is a note.
			const severity: Severity = apart || (sure && area < 4) ? 'note' : sure && area >= 6 ? 'error' : 'tell';
			return { smaller, other, area, severity, apart };
		});
		const say = (smaller: FaceFacts, other: FaceFacts) => `${smaller.cube.cube.name} and ${other.cube.cube.name} (${smaller.face}${smaller.face === other.face ? '' : `/${other.face}`})`;
		return (['error', 'tell', 'note'] as const).flatMap((severity) => {
			const list = all.filter((pair) => pair.severity === severity);
			// An error blocks the export, so each stands alone. The rest is one list that leaves nothing out.
			return (severity === 'error' ? list.map((pair) => [pair]) : list.length ? [list] : []).map((group) => {
				const [{ smaller }] = group;
				return find('geo.zfight', severity, [...new Set(group.flatMap((pair) => [pair.smaller.cube.ref, pair.other.cube.ref]))], `Faces in the same plane flicker${group.every(({ apart }) => apart) ? ' while both bones are at rest' : ''}: ${names(group.map((pair) => say(pair.smaller, pair.other)), 8)}.`, {
					measured: `${num(group.reduce((sum, { area }) => sum + area, 0), 1)} px² shared`,
					fix: `Put one of ${group.length > 1 ? 'each pair' : 'them'} 1 px or more in front. Where the surface should stay flat, move one by a hair across it${group.length > 1 ? ', e.g.' : ':'} bb_edit with exact: true and {"ref":"${smaller.cube.ref}","move":[${across(smaller, facts)}]}. Inflate would change the outline too. Where nobody can see the place, as against a wall, switch the face off instead.`,
				});
			});
		});
	},
};

const floating: Rule = {
	id: 'geo.floating', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'parts that touch nothing',
	check(facts) {
		if (facts.limit('floating') || facts.cubes.length < 2) return [];
		const boxes = facts.cubes.map((cube) => boxOf(cube));
		const group = facts.cubes.map((_c, i) => i);
		const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
		const gap = (i: number, j: number) => -overlapDepth(boxes[i], boxes[j]);
		const apart = (a: CubeFacts, b: CubeFacts) => a.min.some((v, k) => v - b.max[k] > 0.3 || b.min[k] - a.max[k] > 0.3);
		for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (root(i) !== root(j) && !apart(facts.cubes[i], facts.cubes[j]) && gap(i, j) <= 0.3) group[root(i)] = root(j);
		const islands = new Map<number, number[]>();
		boxes.forEach((_b, i) => islands.set(root(i), [...(islands.get(root(i)) ?? []), i]));
		if (islands.size < 2) return [];
		const bulk = (list: number[]) => list.reduce((sum, i) => sum + facts.cubes[i].volume + 0.01, 0);
		const [main, ...rest] = [...islands.values()].sort((a, b) => bulk(b) - bulk(a));
		return rest.map((list) => {
			let nearest = { gap: Infinity, to: main[0] };
			for (const i of list) for (let j = 0; j < boxes.length; j++) if (!list.includes(j)) {
				const g = gap(i, j);
				if (g < nearest.gap) nearest = { gap: g, to: j };
			}
			const label = names(list.map((i) => facts.cubes[i].cube.name), 3);
			return find('geo.floating', 'tell', list.map((i) => facts.cubes[i].ref), `${label} ${list.length > 1 ? 'touch' : 'touches'} nothing. The nearest part is ${facts.cubes[nearest.to].cube.name}.`, {
				measured: `gap ${num(nearest.gap)} px`, fix: `Close the gap to ${facts.cubes[nearest.to].cube.name} (1 px of overlap is best for moving parts), or set limits.floating in the brief if it is meant to hover.`,
			});
		});
	},
};

const sameSize: Rule = {
	id: 'geo.same_size', area: 'geometry', severity: 'tell', from: 'form',
	about: 'no big, medium and small shapes',
	check(facts) {
		// The cubes of a horn or a blade are one shape.
		const curved = curves(facts), boxes = solid(facts).filter((cube) => !cube.overlay && !curved.has(cube.ref));
		if (boxes.length < 5) return [];
		// Four equal legs are one decision, not four.
		const sizes = new Map<string, CubeFacts[]>();
		for (const cube of boxes) {
			const key = [...cube.size].sort((a, b) => a - b).map((n) => num(n, 1)).join('x');
			sizes.set(key, [...(sizes.get(key) ?? []), cube]);
		}
		const volumes = boxes.map((c) => c.volume).sort((a, b) => a - b);
		const largest = volumes[volumes.length - 1], middle = volumes[Math.floor(volumes.length / 2)];
		if (largest / middle >= 1.5) return [];
		return [find('geo.same_size', 'tell', boxes.map((c) => c.ref), `All ${boxes.length} cubes are about the same size: the largest has only ${num(largest / middle, 1)} times the volume of the middle one.`, { measured: `${num(largest / middle, 1)}x`, limit: '1.5x', fix: 'Decide which shape leads. Make it clearly bigger, and the details clearly smaller.' })];
	},
};

/** Mirror partner of a point across the model's middle plane. */
function mirrorPlane(facts: Facts): number {
	return facts.snapshot.project.format === 'java_block' ? 8 : 0;
}
export function mirrored(facts: Facts): { geometry: boolean; texture: boolean | undefined } {
	const plane = mirrorPlane(facts);
	const key = (cube: CubeFacts, flip: boolean) => cube.corners.map((c) => [flip ? 2 * plane - c[0] : c[0], c[1], c[2]].map((v) => num(v, 1).replace(/^-0$/, '0')).join()).sort().join('|');
	const all = new Map(facts.cubes.map((cube) => [key(cube, false), cube]));
	let known = 0, same = 0;
	for (const cube of facts.cubes) {
		const partner = all.get(key(cube, true));
		if (!partner) return { geometry: false, texture: undefined };
		for (const face of cube.faces) {
			if (!face.grid || face.exposed < 0.05) continue;
			const across = dot(face.normal, [1, 0, 0]);
			const twin = partner.faces.filter((f) => f.grid).find((f) => Math.abs(dot(f.normal, [1, 0, 0]) + across) < 0.01 && Math.abs(f.normal[1] - face.normal[1]) < 0.01 && Math.abs(f.normal[2] - face.normal[2]) < 0.01);
			if (!twin) continue;
			for (const [s, t] of [[0.1, 0.1], [0.3, 0.2], [0.7, 0.3], [0.2, 0.6], [0.45, 0.45], [0.8, 0.8], [0.35, 0.9], [0.9, 0.55]]) {
				const p = pointOn(face, s, t);
				const [a, b] = [shownAt(face, p), shownAt(twin, [2 * plane - p[0], p[1], p[2]])];
				known++;
				if (a === b) same++;
			}
		}
	}
	return { geometry: true, texture: known ? same / known > 0.97 : undefined };
}
const symmetry: Rule = {
	id: 'geo.perfect_symmetry', area: 'geometry', severity: 'note', from: 'final',
	about: 'left and right identical in shape and texture, or a promised asymmetry that is missing',
	check(facts) {
		if (facts.kind === 'block' || facts.cubes.length < 3) return [];
		const { geometry, texture } = mirrored(facts);
		if (!geometry || !texture) return [];
		const planned = /^(none|no|symmetric)/i.test(facts.brief?.asymmetry ?? '') ? undefined : facts.brief?.asymmetry;
		if (facts.brief?.asymmetry && !planned) return [];
		return [find('geo.perfect_symmetry', planned ? 'tell' : 'note', [], planned ? `The brief promises an asymmetry ("${planned}"), but left and right are identical, texture included.` : 'Left and right are identical, texture included.', { fix: planned ? 'Build it now.' : 'Right for a chest, a lamp or a machine. A living or used thing may show on one side what happened to it.' })];
	},
};

const LIMB = /(^|_|\b)(arm|leg|limb|thigh|shin|forearm|foreleg|hindleg)/i;
const HEAD = /^(head|skull)$/i;
const plainName = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
const TOOL = /(^|_)(\w*hammer|sword|weapon|axe|staff|spear|lance|halberd|scythe|blade|bow|shield|club|mace|banner|flag|pole|wand|item)(_|\d|$)/;
function held(facts: Facts, { cube }: CubeFacts): boolean {
	for (let at = cube.parent; at; at = facts.bones.get(at)?.parent ?? null) if (TOOL.test(plainName(facts.bones.get(at)?.name ?? ''))) return true;
	return false;
}
export function humanoid(facts: Facts): { head: CubeFacts; height: number } | null {
	if (facts.kind !== 'entity') return null;
	const bonesNamed = (test: RegExp) => facts.snapshot.bones.filter((bone) => test.test(plainName(bone.name)));
	const has = (test: RegExp) => bonesNamed(test).flatMap((bone) => facts.inBone.get(bone.ref) ?? []);
	const head = has(HEAD).filter((c) => !c.plane).sort((a, b) => b.volume - a.volume)[0];
	const legs = has(/leg/), arms = has(/arm/);
	if (!head || legs.length < 2 || legs.length > 4 || arms.length < 2) return null;
	// What the figure holds or wears on a pole is not its height.
	const height = Math.max(...facts.cubes.filter((cube) => !held(facts, cube)).map((cube) => cube.max[1])) - facts.min[1];
	return head.min[1] > facts.min[1] + height / 2 ? { head, height } : null;
}
const thinLimb: Rule = {
	id: 'geo.thin_limb', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'spindly arms and legs',
	check(facts) {
		if (facts.kind !== 'entity') return [];
		// Spiders and beetles stand on thin legs, and look right that way.
		if (facts.snapshot.bones.filter((bone) => /leg/i.test(bone.name) && !bone.parent?.toLowerCase().includes('leg')).length > 4) return [];
		const height = facts.max[1] - facts.min[1];
		// The rim of a plate is no limb: only the largest box of a bone says how thick the arm is.
		const main = facts.snapshot.bones.filter((bone) => LIMB.test(plainName(bone.name))).flatMap((bone) => (facts.inBone.get(bone.ref) ?? []).filter((cube) => !cube.plane).sort((a, b) => b.volume - a.volume).slice(0, 1));
		const thin = main.filter((cube) => {
			const [a, b, c] = [...cube.size].sort((x, y) => x - y);
			return height >= 20 && b < 2 && c >= 6 && a > 0;
		});
		return thin.length ? [find('geo.thin_limb', 'tell', thin.map((c) => c.ref), `Limbs thinner than any large vanilla mob has: ${names(thin.map((c) => `${c.cube.name} ${dims(c)}`))}.`, { limit: '2 px', fix: 'Make them 3 or 4 px thick. Chunky limbs are what reads as Minecraft.' })] : [];
	},
};
const slabLimb: Rule = {
	id: 'geo.slab_limb', area: 'geometry', severity: 'tell', from: 'form',
	about: 'a thigh or shoulder that is a flat plate against the body',
	check(facts) {
		if (facts.kind !== 'entity') return [];
		const boxes = solid(facts).filter((cube) => !cube.overlay);
		const limbs = facts.snapshot.bones.filter((bone) => LIMB.test(plainName(bone.name))).flatMap((bone) => facts.inBone.get(bone.ref) ?? []);
		const found = limbs.flatMap((cube) => cube.plane || cube.overlay ? [] : cube.faces.flatMap((face) => {
			// The side that looks away from the body, upright, large and with nothing on it.
			if (face.area < 40 || Math.min(...face.size) < 5 || face.exposed < 0.9 || Math.abs(face.normal[1]) > 0.5) return [];
			for (const body of boxes) {
				if (limbs.includes(body) || body.volume < cube.volume * 2) continue;
				const depths = SPOTS.map(([s, t]) => { const at = pointOn(face, s, t); return PROUD.find((d) => contains(body, at.map((v, i) => v - face.normal[i] * d) as Vec3)); }).filter((d) => d !== undefined);
				const proud = depths.reduce((sum, d) => sum + d, 0) / depths.length;
				if (depths.length >= 5 && proud < 1.75) return [{ cube, face, body, proud }];
			}
			return [];
		}));
		return found.map(({ cube, face, body, proud }) => find('geo.slab_limb', 'tell', [cube.ref], `${cube.cube.name} (${dims(cube)}) lies on ${body.cube.name} like a plate: a plain side of ${num(face.size[0])}x${num(face.size[1])} px, ${num(proud, 1)} px in front of the body.`, {
			measured: `${num(proud, 1)} px`, limit: '2 px',
			fix: 'Give the thigh or shoulder a form of its own: 2 to 3 px proud of the body, turned 10 to 20 degrees along the leg, narrower towards the knee, with its lower half clear of the belly. A chain going down with two or three segments does that in one go. Or let the leg start under the body, as vanilla cows and pigs do.',
		}));
	},
};
const SPOTS = [0.2, 0.5, 0.8].flatMap((s) => [0.2, 0.5, 0.8].map((t) => [s, t] as const));
const PROUD = [0.05, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const smallHead: Rule = {
	id: 'geo.small_head', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'realistic instead of Minecraft proportions on a two-legged figure',
	check(facts) {
		const figure = humanoid(facts);
		if (!figure) return [];
		const share = figure.head.size[1] / figure.height;
		return share < 0.18 ? [find('geo.small_head', 'tell', [figure.head.ref], `The head is ${num(figure.head.size[1])} px high on a ${num(figure.height)} px figure.`, { measured: `1/${num(1 / share, 1)} of the height`, limit: '1/5, a zombie has 1/4', fix: 'Make the head bigger or the body shorter.' })] : [];
	},
};

const ROOTS = /^(root|main|all|body|torso|bb_main|armature|model|base|bipedbody|bipedheadwear)/i;
const pivots: Rule = {
	id: 'rig.pivot', area: 'geometry', severity: 'tell', from: 'form',
	about: 'pivots that are not on the joint',
	check(facts) {
		if (!facts.snapshot.project.boneRig || facts.kind !== 'entity') return [];
		const transforms = boneTransforms(facts.snapshot);
		const childrenOf = (ref: Ref) => facts.snapshot.bones.filter((bone) => bone.parent === ref);
		const inside = (ref: Ref): CubeFacts[] => [...(facts.inBone.get(ref) ?? []), ...childrenOf(ref).flatMap((bone) => inside(bone.ref))];
		const out: Finding[] = [];
		for (const bone of facts.snapshot.bones) {
			if (!bone.parent || ROOTS.test(bone.name)) continue;
			// Same pivot as an ancestor: the part only comes along with it.
			let follows = false;
			for (let up = facts.bones.get(bone.parent); up && !follows; up = up.parent ? facts.bones.get(up.parent) : undefined) follows = up.pivot.every((v, i) => Math.abs(v - bone.pivot[i]) < 0.01) && up.pivot.some((v) => v !== 0);
			if (follows) continue;
			const own = inside(bone.ref);
			if (!own.length) continue;
			const pivot = apply(transforms.get(bone.ref)!, bone.pivot);
			const away = Math.min(...own.map((cube) => distanceTo(cube, pivot)));
			const box = [0, 1, 2].map((i) => [Math.min(...own.map((c) => c.min[i])), Math.max(...own.map((c) => c.max[i]))]);
			const joint = jointOf(facts, bone, own);
			const place = joint ? ` The parts meet around ${vec(joint)}.` : '';
			if (away > 4) {
				const origin = bone.pivot.every((v) => v === 0);
				out.push(find('rig.pivot', 'tell', [bone.ref], `${bone.name} turns around ${vec(bone.pivot)}, ${num(away, 1)} px away from its own cubes${origin ? ' (the pivot was never set)' : ''}. It will swing in an arc instead of bending.${place}`, { measured: `${num(away, 1)} px away`, limit: '4 px', fix: `Put the pivot where ${bone.name} joins ${nameOf(facts, bone.parent)}.` }));
				continue;
			}
			// A long part that turns around its middle: a propeller, not a limb.
			const longest = box.map(([lo, hi]) => hi - lo).reduce((best, v, i, all) => (v > all[best] ? i : best), 0);
			const [lo, hi] = box[longest];
			const relative = (pivot[longest] - lo) / (hi - lo);
			const limb = /(arm|leg|tail|wing|ear|jaw|horn|tentacle|fin|finger|tongue|neck)/i.test(bone.name);
			if (limb && joint && !hinged(facts, bone, own, longest, hi - lo) && hi - lo >= 5 && relative > 0.35 && relative < 0.65 && Math.abs((joint[longest] - lo) / (hi - lo) - 0.5) > 0.3) {
				out.push(find('rig.pivot', 'tell', [bone.ref], `${bone.name} turns around its own middle (${vec(bone.pivot)}).${place}`, { fix: `Move the pivot to the end that joins ${nameOf(facts, bone.parent)}.` }));
			}
		}
		return out;
	},
};
/** Held along its longest side, as a wing on its shoulder edge: where the pivot lies along that hinge makes no difference. */
function hinged(facts: Facts, bone: Bone, own: CubeFacts[], axis: number, length: number): boolean {
	const others = (bone.parent && facts.inBone.get(bone.parent)) || [];
	let lo = Infinity, hi = -Infinity;
	for (const a of own) for (const b of others) {
		if (a.min.some((v, i) => v > b.max[i] + 0.3 || b.min[i] > a.max[i] + 0.3)) continue;
		lo = Math.min(lo, Math.max(a.min[axis], b.min[axis]));
		hi = Math.max(hi, Math.min(a.max[axis], b.max[axis]));
	}
	return hi - lo > length * 0.6;
}
const nameOf = (facts: Facts, ref: Ref | null) => (ref && facts.bones.get(ref)?.name) || 'the body';
function distanceTo(cube: CubeFacts, p: Vec3): number {
	const local = apply(cube.inverse, p), { from, to, inflate } = cube.cube;
	return Math.hypot(...local.map((v, i) => Math.max(0, Math.min(from[i], to[i]) - inflate - v, v - Math.max(from[i], to[i]) - inflate)));
}
/** Middle of the zone where a bone's cubes touch those of its parent. */
export function jointOf(facts: Facts, bone: Bone, own: CubeFacts[]): Vec3 | null {
	for (let parent = bone.parent; parent; parent = facts.bones.get(parent)?.parent ?? null) {
		const others = facts.inBone.get(parent);
		if (!others?.length) continue;
		let best: { volume: number; centre: Vec3 } | null = null;
		for (const a of own) for (const b of others) {
			const lo = a.min.map((v, i) => Math.max(v, b.min[i])), hi = a.max.map((v, i) => Math.min(v, b.max[i]));
			if (lo.some((v, i) => v > hi[i] + 1.01)) continue;
			const volume = lo.reduce((product, v, i) => product * (Math.max(0, hi[i] - v) + 0.1), 1);
			if (!best || volume > best.volume) best = { volume, centre: lo.map((v, i) => Math.round((v + hi[i])) / 2) as Vec3 };
		}
		if (!best) return null;
		// A jaw in the middle may touch most on one cheek. Its hinge is in the middle all the same.
		const middle = (Math.min(...own.map((c) => c.min[0])) + Math.max(...own.map((c) => c.max[0]))) / 2;
		return Math.abs(middle - mirrorPlane(facts)) < 0.6 ? [Math.round(middle * 2) / 2, best.centre[1], best.centre[2]] : best.centre;
	}
	return null;
}

const DEFAULT_NAME = /^(cube|bone|group|element|cuboid|object|part|shape|mesh|new|untitled|unnamed)([ _-]?(group|cube|bone))?([ _.-]?\d+)?$/i;
const EXAMPLES = { entity: 'snout, left_ear', block: 'lid, front_leg, lantern_hook', item: 'blade, guard, grip' };
const naming: Rule = {
	id: 'rig.names', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'names nobody can work with',
	check(facts) {
		const out: Finding[] = [];
		const { bones, project } = facts.snapshot;
		const nodes = [...(project.boneRig ? bones : []), ...facts.cubes.map((c) => c.cube)];
		// A cube called bone may well be the bone in a ham.
		const lazy = nodes.filter(({ name, kind }) => !name.trim() || (DEFAULT_NAME.test(name.trim()) && !(kind === 'cube' && /^bone$/i.test(name))));
		if (lazy.length) out.push(find('rig.names', 'tell', lazy.map((n) => n.ref), `${plural(lazy.length, 'part')} without a real name: ${names(lazy.map((n) => n.name || '(empty)'))}.`, { fix: `Name each part after what it is, e.g. ${EXAMPLES[facts.kind]}. bb_edit changes a name.` }));
		if (!project.boneRig || !project.animated) return out;
		const byName = new Map<string, Bone[]>();
		for (const bone of bones) byName.set(bone.name.toLowerCase(), [...(byName.get(bone.name.toLowerCase()) ?? []), bone]);
		for (const same of byName.values()) if (same.length > 1) out.push(find('rig.names', 'error', same.map((b) => b.ref), `${same.length} bones are called ${same[0].name}. Animations and the game find bones by name, so only one of them would move.`, { fix: 'Give each bone its own name.' }));
		const illegal = bones.filter((bone) => !/^[A-Za-z_][\w.-]*$/.test(bone.name) && !lazy.includes(bone));
		if (illegal.length) out.push(find('rig.names', 'tell', illegal.map((b) => b.ref), `Bone names with spaces or special characters: ${names(illegal.map((b) => `"${b.name}"`))}.`, { fix: 'Use lower case letters, digits and underscores.' }));
		return out;
	},
};

export const geometryRules: Rule[] = [bounds, zfight, angles, budget, useless, subpixel, manyAngles, floating, sameSize, bareSides, thickRule, bodyRule, thinLimb, slabLimb, smallHead, pivots, naming, symmetry];
