import type { Snapshot, Vec3 } from '@bbmcp/contract';
import type { BuildInput } from '../modeling/schema.ts';
import type { Cast } from './cast.ts';
import { turnOf, place } from './picture.ts';

const mid = ({ frame, box }: Cast['cubes'][number]): Vec3 => place(turnOf(frame.pivot, frame.rotation), box.from.map((v, k) => v + box.size[k] / 2) as Vec3);

/** Names that say where on its part a cube sits: head, head_front, left_head_top. */
function cubeNames(cast: Cast, taken: Set<string>): string[] {
	const { part, cubes, form } = cast, side = /^(left|right)_/.exec(part.name)?.[0] ?? '', bare = part.name.slice(side.length);
	const unique = (name: string) => {
		let out = name;
		for (let k = 2; taken.has(out); k++) out = `${name}_${k}`;
		taken.add(out);
		return out;
	};
	// The name of a cube may not be that of its bone.
	if (form === 'bent') return cubes.map(({ name }, i) => unique(name && name !== part.name ? (cast.mirrored ? name.replace(/^left_/, 'right_') : name) : `${part.name}_${i + 1}`));
	const [first] = cubes, home = first && mid(first);
	return cubes.map((cube, i) => {
		// Not the name of the bone itself, or every later call would have to say which of the two it means.
		if (!i) return unique(part.inside ? part.name : `${part.name}_main`);
		const at = mid(cube), off = at.map((v, k) => (v - home[k]) / Math.max(1, first.box.size[k])), pair = cube.side ? `${cube.side}_` : side;
		// What a pair is called says left or right already.
		const k = [0, 1, 2].filter((axis) => !(cube.side && axis === 0)).reduce((a, b) => (Math.abs(off[b]) > Math.abs(off[a]) + 0.02 ? b : a));
		const where = Math.abs(off[k]) < 0.06 ? 'band' : [['left', 'right'], ['bottom', 'top'], ['front', 'back']][k][off[k] > 0 ? 1 : 0];
		return unique(`${pair}${bare}_${where}`);
	});
}

export interface Built {
	input: BuildInput;
	/** Cube name to the part it was made for. */
	partOf: Map<string, string>;
	sheets: string[];
}
/** The fitted parts as input for the ordinary build, so that undo, checks and the user's edits work as always. */
export function toBuild(casts: Cast[], snapshot: Snapshot, label: string, again: boolean): Built {
	const order = casts.slice(), names = new Set(order.map(({ part }) => part.name)), partOf = new Map<string, string>(), sheets: string[] = [];
	// Parents first.
	const depth = (name: string | null): number => (name && names.has(name) ? 1 + depth(casts.find(({ part }) => part.name === name)!.part.parent) : 0);
	order.sort((a, b) => depth(a.part.name) - depth(b.part.name));
	const half = (v: number) => Math.round(v * 2) / 2;
	const taken = new Set(again ? [] : snapshot.cubes.map(({ name }) => name));
	const home = (part: Cast['part']) => (part.inside && names.has(part.inside) ? part.inside : part.name);
	/** A leg swings from its upper end, however deep it sits in the body. */
	const hip = ({ why, cubes }: Cast): Vec3 | null => {
		const [top] = why === 'built as a limb' ? cubes.filter(({ frame }) => !frame.rotation.some((v) => v)).sort((a, b) => b.box.from[1] + b.box.size[1] - a.box.from[1] - a.box.size[1]) : [];
		return top ? [half(top.box.from[0] + top.box.size[0] / 2), half(top.box.from[1] + top.box.size[1] - Math.min(2, top.box.size[1] / 4)), half(top.box.from[2] + top.box.size[2] / 2)] : null;
	};
	const bones = order.filter(({ part }) => home(part) === part.name).map((cast) => ({ part: cast.part, up: cast.part.pivot ? null : hip(cast) })).map(({ part, up }) => ({
		name: part.name, parent: part.parent && names.has(part.parent) ? part.parent : null,
		...(up ? { pivot: up } : part.pivot ? { pivot: (part.twin === part.name ? [snapshot.project.format === 'java_block' ? 8 : 0, half(part.pivot[1]), half(part.pivot[2])] : part.pivot.map(half)) as Vec3 } : {}),
	}));
	const cubes = order.flatMap((cast) => {
		const own = cubeNames(cast, taken);
		return cast.cubes.map(({ frame, box }, i) => {
			partOf.set(own[i], cast.part.name);
			if (cast.form === 'sheet') sheets.push(own[i]);
			const turned = frame.rotation.some((v) => v);
			return { name: own[i], bone: home(cast.part), from: box.from, size: box.size, ...(turned ? { rotation: frame.rotation, pivot: frame.pivot } : {}) };
		});
	});
	return { input: { label, bones, cubes, chain: [], trim: [], replace: again, exact: true }, partOf, sheets };
}
