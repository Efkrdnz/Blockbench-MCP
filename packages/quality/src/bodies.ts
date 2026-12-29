import type { CubeFacts, Facts } from './facts.ts';
import { declared, EFFECT, isShield, middle, nameOf, slices, type Section } from './slim.ts';
import type { Finding, Rule } from './types.ts';
import type { Vec3 } from './contract.ts';

const num = (value: number) => String(Math.round(value * 10) / 10);
/** Depth by width of something that counts as round or square. An octagon and a square have 1, a flattened log 0.7. */
const FULL = 0.62;
/** What nobody declared is only called flat when it plainly is: a hammer head is long one way. */
const PLATE = 0.33;
/** Things whose business end is a body in every hand-made model. The name decides only where the brief says nothing. */
const BODIES = /(^|[^a-z])((war|great|sledge)?[_ ]?(hammer|club|mace|maul)s?|cudgel|morning_?star|torch|sceptre|scepter|sopa|topuz|g[üu]rz|[cç]eki[cç]|tokmak|me[sş]ale)(?![a-z]*(foot|house))/i;
const AXES = 'xyz';

/** Depth by width in the middle of a thing, and which way it is flat. What is not clearly longer one way, like a pommel, is looked at along the whole weapon: `main`. */
function section(cubes: readonly CubeFacts[], main: number): { ratio: number; depth: number; width: number; axis: number; length: number } | null {
	const shape = slices(cubes);
	if (!shape) return null;
	const spans = [0, 1, 2].map((i) => { const [from, to] = spanOf(cubes, i); return to - from; }), sorted = [...spans].sort((a, b) => b - a);
	if (sorted[0] < sorted[1] * 1.5) {
		const [a, b] = [0, 1, 2].filter((i) => i !== main), axis = spans[a] < spans[b] ? a : b, depth = spans[axis], width = Math.max(spans[a], spans[b]);
		return { ratio: depth / Math.max(width, 0.01), depth, width, axis, length: spans[main] };
	}
	const [depth, width] = [middle(shape.slices.map((s) => Math.min(s.depth, s.width))), middle(shape.slices.map((s) => Math.max(s.depth, s.width)))];
	return { ratio: middle(shape.slices.map((s) => Math.min(s.depth, s.width) / Math.max(s.depth, s.width, 0.01))), depth, width, axis: shape.axis, length: shape.length };
}
const spanOf = (cubes: readonly CubeFacts[], i: number): [number, number] => [Math.min(...cubes.map((c) => c.min[i])), Math.max(...cubes.map((c) => c.max[i]))];

/** Bodies that were promised and are plates. */
function plates(groups: Map<string, { section: Section; cubes: CubeFacts[] }>, main: number): Finding[] {
	return [...groups].flatMap(([part, { section: wanted, cubes }]) => {
		if (wanted !== 'round' && wanted !== 'square') return [];
		const solid = cubes.filter((cube) => !cube.plane), seen = section(solid, main);
		if (!seen || seen.width < 3 || seen.ratio >= FULL) return [];
		return [{
			rule: 'geo.flat_body', severity: 'tell' as const, refs: solid.map((cube) => cube.ref),
			message: `${part} should be ${wanted} seen along its length, but it is a plate: ${num(seen.width)} px wide and ${num(seen.depth)} px deep.`,
			measured: `depth ${num(seen.ratio * 100)}% of the width`, limit: `${FULL * 100}%, usually 80 to 100%`,
			fix: `Make it about ${num(seen.width * 0.9)} px deep along ${AXES[seen.axis]}. Round: a square core and two boxes crossed over it, each 2 px longer one way and shorter the other, make an octagon. It gets narrower in both directions at once. Look from above afterwards.`,
		}];
	});
}

/** Thorns that grow from a body on two sides only, because the picture shows no others. */
function rings(groups: Map<string, { section: Section; cubes: CubeFacts[] }>): Finding[] {
	const bodies = [...groups.values()].filter(({ section: s }) => s === 'round' || s === 'square').flatMap(({ cubes }) => cubes).filter((cube) => !cube.plane);
	if (!bodies.length) return [];
	return [...groups].flatMap(([part, { section: wanted, cubes }]) => {
		if (wanted !== 'around' || cubes.length < 3) return [];
		const spans = [0, 1, 2].map((i) => spanOf(bodies, i)), long = [0, 1, 2].reduce((a, b) => (spans[b][1] - spans[b][0] > spans[a][1] - spans[a][0] ? b : a));
		const middleOf = (cube: CubeFacts) => [0, 1, 2].map((i) => (cube.min[i] + cube.max[i]) / 2) as Vec3;
		// How far the parts reach beyond the axis of the body, both ways, on each of the two sides across it.
		const [u, v] = [0, 1, 2].filter((i) => i !== long), centre = [0, 1, 2].map((i) => (spans[i][0] + spans[i][1]) / 2);
		const reach = (i: number, way: number) => Math.max(0, ...cubes.map((cube) => (way > 0 ? cube.max[i] - centre[i] : centre[i] - cube.min[i])));
		const sides = [reach(u, 1), reach(u, -1), reach(v, 1), reach(v, -1)], most = Math.max(...sides);
		const off = (cube: CubeFacts) => { const at = middleOf(cube); return Math.atan2(at[v] - centre[v], at[u] - centre[u]); };
		const angles = cubes.map(off).sort((a, b) => a - b), gap = Math.max(...angles.map((a, k) => (k + 1 < angles.length ? angles[k + 1] - a : angles[0] + 2 * Math.PI - a)));
		if (gap < (Math.PI * 2) / 3 && Math.min(...sides) >= most * 0.45) return [];
		const missing = ['+', '-'].flatMap((sign, k) => [u, v].flatMap((i, n) => (sides[n * 2 + k] < most * 0.45 ? [`${sign}${AXES[i]}`] : [])));
		return [{
			rule: 'geo.flat_body', severity: 'tell' as const, refs: cubes.map((cube) => cube.ref),
			message: `${part} should grow around the body on all sides, but ${missing.length ? `hardly anything stands out towards ${missing.join(', ')}` : `a third of the way around is bare`}.`, limit: 'at least four directions',
			fix: `The picture shows one side only. Spread them around the axis of the body: in bb_build a chain takes repeat {"count":5,"around":{"center":[..],"axis":"${AXES[long]}"},"step":[..]}, step moves each one along the body so that they do not form a crown. If they really lie in one plane, like the links of a chain, call them flat in forms.`,
		}];
	});
}

export const bodyRule: Rule = {
	id: 'geo.flat_body', area: 'geometry', severity: 'tell', from: 'blockout',
	about: 'a club, hammer head, staff or orb built as flat as a blade, or thorns on two sides of it only',
	check(facts) {
		const { snapshot, brief } = facts, solid = facts.cubes.filter((cube) => !cube.plane && !EFFECT.test(nameOf(facts, cube)));
		if (solid.length < 3) return [];
		const known = declared(facts), groups = new Map<string, { section: Section; cubes: CubeFacts[] }>();
		for (const cube of solid) {
			const form = known.get(cube);
			if (form) groups.set(form.part, { section: form.section, cubes: [...(groups.get(form.part)?.cubes ?? []), cube] });
		}
		const reach = facts.max.map((v, i) => v - facts.min[i]), shield = isShield(facts);
		// The board, the rim and the boss of a shield are round from the front, not along a length. Only its handle is a body.
		if (shield) for (const [part, { cubes }] of groups) { const spans = [0, 1, 2].map((i) => { const [from, to] = spanOf(cubes, i); return to - from; }).sort((a, b) => b - a); if (spans[0] < spans[1] * 2.5) groups.delete(part); }
		const out = [...plates(groups, reach.indexOf(Math.max(...reach))), ...(shield ? [] : rings(groups))];
		if (brief?.forms?.length) {
			const lost = facts.stage === 'blockout' ? [] : brief.forms.filter(({ part }) => ![...known.values()].some((form) => form.part === part));
			if (lost.length) out.push({ rule: 'geo.flat_body', severity: 'note', refs: [], message: `The brief says how ${lost.map(({ part }) => part).join(', ')} should be, but no bone or cube has such a name, so nobody can check it.`, fix: 'Name the bones after the parts in forms, or correct forms in bb_brief.' });
			return out;
		}
		const size = Math.max(...facts.max.map((v, i) => v - facts.min[i]));
		if (facts.kind === 'entity' || (facts.kind === 'block' && size <= 18)) return out;
		if (brief && snapshot.meta.ext?.reference) out.push({
			rule: 'geo.flat_body', severity: 'tell', refs: [], message: 'It is made from a picture, and nobody has decided yet which of its parts are flat and which are bodies. A picture does not show depth, so a club easily becomes a board.',
			fix: 'Write it down with forms in bb_brief: flat for blades and axe heads, round or square for clubs, hammer heads, shafts and orbs, around for thorns and flanges on a body. The board, rim and boss of a shield are flat.',
		});
		const names = [snapshot.project.name, ...snapshot.bones.map(({ name }) => name), ...snapshot.cubes.map(({ name }) => name)].join(' ');
		if (BODIES.test(names) || BODIES.test(brief?.idea ?? '')) {
			// Its thickest fifth is the business end, whichever way it points.
			const shape = slices(solid), thickest = shape && [...shape.slices].sort((a, b) => b.width - a.width).slice(0, Math.ceil(shape.slices.length / 5));
			const ratio = thickest ? middle(thickest.map((s) => s.depth / Math.max(s.width, 0.01))) : 1;
			if (shape && size >= 12 && ratio < PLATE) out.push({
				rule: 'geo.flat_body', severity: 'tell', refs: [...new Set(thickest!.flatMap((s) => s.outer))].map((cube) => cube.ref),
				message: `This is a club or a hammer by its name, but its widest part is a plate: depth ${num(ratio * 100)}% of the width.`, limit: 'a club or mace 80 to 100%, a hammer head 40% and more',
				fix: 'Clubs, maces, hammer heads, staffs and torches are round or square, with their thorns and flanges on all sides. Say so in bb_brief (forms) and make the body as deep as it is. Only a blade is thin.',
			});
		}
		return out;
	},
};
