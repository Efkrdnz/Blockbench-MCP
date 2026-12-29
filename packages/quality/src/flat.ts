import type { FaceName, Ref } from './contract.ts';
import { contains, pointOn, type CubeFacts, type FaceFacts, type Facts } from './facts.ts';
import { names, num, plural } from './geometry.ts';
import type { Finding, Rule, Severity } from './types.ts';

const find = (rule: string, severity: Severity, refs: Ref[], message: string, extra: Partial<Finding> = {}): Finding => ({ rule, severity, refs: [...new Set(refs)], message, ...extra });
const OTHER: Record<FaceName, FaceName> = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };

/** A part without thickness and the pictures on its two sides, each as seen from its own side. */
interface Drawing {
	cube: CubeFacts;
	/** The painted sides, the fuller one first. */
	sides: FaceFacts[];
}
function drawings(facts: Facts): Drawing[] {
	return facts.cubes.filter((cube) => cube.plane && !cube.overlay).flatMap((cube) => {
		const sides = cube.faces.filter((face) => face.grid?.rgb.some((v) => v >= 0)).sort((a, b) => solid(b) - solid(a));
		return sides.length ? [{ cube, sides }] : [];
	});
}
const solid = (face: FaceFacts) => face.grid!.rgb.reduce((sum, v) => sum + Number(v >= 0), 0);
/** The middle of every painted (or every empty) pixel, a little in front of the face or behind it. */
function spots(face: FaceFacts, out: number, painted = true) {
	const { w, h, rgb } = face.grid!;
	return Array.from(rgb, (v, i) => (v >= 0) === painted ? pointOn(face, ((i % w) + 0.5) / w, (Math.floor(i / w) + 0.5) / h, out) : null).filter((point) => point !== null);
}
/** Lies on a cube or on the wall of its block, so that nobody gets behind it. */
function backed(face: FaceFacts, facts: Facts): boolean {
	const points = spots(face, -0.3), block = facts.kind === 'block';
	const solids = facts.cubes.filter((other) => other !== face.cube && !other.plane);
	const hidden = points.filter((p) => (block && p.some((v) => v < 0.05 || v > 15.95)) || solids.some((other) => contains(other, p, 0.8)));
	return hidden.length > points.length * 0.6;
}

const behind: Rule = {
	id: 'flat.behind', area: 'texture', severity: 'tell', from: 'texture',
	about: 'flat parts that look wrong, flicker or vanish when seen from behind',
	check(facts) {
		const out: Finding[] = [], all = drawings(facts);
		const different = all.filter(({ sides: [a, b] }) => {
			if (!b || OTHER[a.face] !== b.face || a.grid!.w !== b.grid!.w || a.grid!.h !== b.grid!.h) return false;
			const { w, h, rgb } = a.grid!, upright = a.face !== 'up' && a.face !== 'down';
			let off = 0;
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				const there = upright ? b.grid!.rgb[y * w + w - 1 - x] : b.grid!.rgb[(h - 1 - y) * w + x];
				if (rgb[y * w + x] >= 0 !== there >= 0) off++;
			}
			return off > Math.max(2, solid(a) * 0.1);
		});
		// The game's own plants show the same picture on both sides, so on a block this is a matter of taste.
		if (different.length) out.push(find('flat.behind', facts.kind === 'entity' ? 'tell' : 'note', different.map(({ cube }) => cube.ref), `The outline from behind is not the mirror image of the front: ${names(different.map(({ cube }) => cube.cube.name))}. Walking around it, the shape jumps.`, { fix: 'Draw it again with bb_draw and replace: true, which mirrors the back by itself.' }));

		if (facts.target?.startsWith('vanilla_entity')) {
			const double = all.filter(({ sides: [a, b] }) => b && OTHER[a.face] === b.face);
			if (double.length) out.push(find('flat.behind', 'tell', double.map(({ cube }) => cube.ref), `Painted on both sides: ${names(double.map(({ cube }) => cube.cube.name))}. The game draws both sides of every entity face, so the two fight for the same place and flicker.`, { fix: 'Leave one side empty; the other shows it from behind too. bb_draw does that for this target.' }));
		}
		if (facts.snapshot.project.format === 'java_block') {
			const single = all.filter(({ sides }) => sides.length === 1 && sides[0].exposed > 0.2 && !backed(sides[0], facts));
			if (single.length) out.push(find('flat.behind', 'tell', single.map(({ cube }) => cube.ref), `Painted on one side only, so it cannot be seen from the other: ${names(single.map(({ cube, sides }) => `${cube.cube.name} (${sides[0].face})`))}. Blocks and items show no back sides.`, { fix: 'Draw it again with bb_draw and replace: true. It puts the same drawing on the back, mirrored.' }));
		}
		return out;
	},
};

const LARGE = 40;
const card: Rule = {
	id: 'flat.card', area: 'texture', severity: 'tell', from: 'final',
	about: 'large flat parts without a drawn outline: a sheet of paper',
	check(facts) {
		const all = drawings(facts), base = ({ cube }: CubeFacts) => cube.name.replace(/_\d+$/, '');
		const plain = all.filter(({ sides: [face] }) => face.grid!.w > 3 && face.grid!.h > 3 && face.grid!.w * face.grid!.h >= LARGE && face.exposed > 0.5 && face.grid!.rgb.every((v) => v >= 0) && !backed(face, facts))
			// The upper piece of a jointed cape is full, its outline is on the last one.
			.filter(({ cube }) => !all.some((other) => other.cube !== cube && base(other.cube) === base(cube) && other.sides[0].grid!.rgb.some((v) => v < 0)));
		return plain.length ? [find('flat.card', facts.kind === 'block' ? 'note' : 'tell', plain.map(({ cube }) => cube.ref), `${plural(plain.length, 'flat part')} without an outline: ${names(plain.map(({ cube, sides: [{ grid }] }) => `${cube.cube.name} ${grid!.w}x${grid!.h}`))}. Every pixel is filled, so it reads as a sheet of paper.`, {
			limit: `${LARGE} px`, fix: 'Leave pixels empty along the edge until the shape shows: tips of feathers, torn cloth, leaves. If it should be a plain board, make it 1 px thick.',
		})] : [];
	},
};

const hover: Rule = {
	id: 'flat.hover', area: 'texture', severity: 'tell', from: 'texture',
	about: 'drawings that hang in the air because the pixels next to the body are empty',
	check(facts) {
		if (facts.limit('floating')) return [];
		const loose = drawings(facts).filter(({ cube, sides: [face] }) => {
			const others = facts.cubes.filter((other) => other !== cube && other.min.every((v, i) => v < cube.max[i] + 1) && other.max.every((v, i) => v > cube.min[i] - 1));
			const held = (points: ReturnType<typeof spots>) => points.some((p) => (facts.kind === 'block' && p.some((v) => v < 1 || v > 15)) || others.some((other) => contains(other, p, 0.8)));
			// A part that touches nothing at all is a matter of its place, not of its drawing.
			return !held(spots(face, 0)) && held(spots(face, 0, false));
		});
		return loose.length ? [find('flat.hover', 'tell', loose.map(({ cube }) => cube.ref), `The drawing does not reach what it hangs on: ${names(loose.map(({ cube }) => cube.cube.name))}. Only empty pixels touch it, so it hovers.`, { measured: `more than ${num(0.8)} px of air`, fix: 'Draw it down to the held edge, or move the part closer by the empty rows.' })] : [];
	},
};

const RISES = /(^|_)(flame|fire|smoke|wisp|mist|fog|ember|alev|ates|duman)s?(_|\d|$)/;
const edgeOn: Rule = {
	id: 'flat.edge_on', area: 'geometry', severity: 'tell', from: 'form',
	about: 'fire or smoke that stands in one direction only and is a line from the edge',
	check(facts) {
		const planes = facts.cubes.flatMap((cube) => {
			const face = cube.plane ? [...cube.faces].sort((a, b) => b.area - a.area)[0] : undefined, bone = cube.cube.parent ? facts.bones.get(cube.cube.parent)?.name ?? '' : '';
			return face && RISES.test(`${bone}_${cube.cube.name}`.toLowerCase()) ? [{ cube, face }] : [];
		});
		const area = planes.reduce((sum, { face }) => sum + face.area, 0);
		if (area < 24) return [];
		// Three planes side by side are still one direction. A fifth of the drawing has to look another way.
		const main = [...planes].sort((a, b) => b.face.area - a.face.area)[0].face.normal, other = planes.filter(({ face }) => Math.abs(face.normal.reduce((sum, v, i) => sum + v * main[i], 0)) < 0.8).reduce((sum, { face }) => sum + face.area, 0);
		if (other >= area * 0.2) return [];
		return [find('flat.edge_on', 'tell', planes.map(({ cube }) => cube.ref), `${names([...new Set(planes.map(({ cube }) => cube.cube.name))])}: everything looks the same way, so from the side the fire or smoke is a thin line.`, {
			fix: 'Fire and smoke have volume. bb_draw with form cross, or three planes turned by 60 degrees around the middle; bb_effect crosses its planes by itself (kind flame, with planes: 4 four of them stand in a square, for a broad top).',
		})];
	},
};

export const flatRules: Rule[] = [behind, edgeOn, card, hover];
