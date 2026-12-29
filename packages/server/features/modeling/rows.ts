import type { Vec3 } from '@bbmcp/contract';
import { ToolError } from '@bbmcp/contract';
import type { Draft } from './draft.ts';
import type { BuildInput } from './schema.ts';
import { add, AXES, map3, SIDE, SIDES, sizeOf, type Side } from './space.ts';

type CubeInput = BuildInput['cubes'][number];
type ChainInput = BuildInput['chain'][number];
type TrimInput = BuildInput['trim'][number];

const times = (v: Vec3, n: number): Vec3 => map3((i) => v[i] * n);
/** Which copies are made, and how far along the row each stands. */
function places({ repeat }: Pick<CubeInput, 'repeat'>, name: string, both = false): { index: number; longer: number }[] {
	const { count, skip = [], longer = [0], step, around } = repeat!;
	if (both ? !step && !around : !step === !around) throw new ToolError('BAD_INPUT', `${name}: repeat needs either \`step\` or \`around\`.`);
	const out = Array.from({ length: count }, (_, index) => ({ index, longer: longer[index % longer.length] ?? 0 })).filter(({ index }) => !skip.includes(index + 1));
	if (!out.length) throw new ToolError('BAD_INPUT', `${name}: every copy is skipped.`);
	return out;
}

/** Tilted copies that overlap share the planes across the tilt and would flicker there, so each sits a hair further along that axis. */
const ASIDE = [0, 0.05, -0.05];
function beside({ size, rotation = [0, 0, 0], repeat }: CubeInput, index: number): Vec3 {
	if (repeat!.around) return map3((i) => (AXES[i] === repeat!.around!.axis ? ASIDE[index % ASIDE.length] : 0));
	const tilt = [0, 1, 2].filter((i) => rotation[i] % 90 !== 0), reach = Math.hypot(...size.filter((_side, i) => i !== tilt[0]));
	return map3((i) => (tilt.length === 1 && i === tilt[0] && Math.abs(repeat!.step![i]) < size[i] && Math.hypot(...repeat!.step!) < reach ? ASIDE[index % ASIDE.length] : 0));
}

/** A row of teeth, ribs or rivets as ordinary cubes: name_1, name_2, ... `aside` is added after their places are on the grid, and `swung` says where a tilted copy of a ring lands. */
export function spreadCubes(items: readonly CubeInput[]): { cubes: CubeInput[]; aside: Map<CubeInput, Vec3>; swung: Map<CubeInput, (from: Vec3) => Vec3> } {
	const aside = new Map<CubeInput, Vec3>(), swung = new Map<CubeInput, (from: Vec3) => Vec3>();
	const cubes = items.flatMap((item) => {
		if (!item.repeat) return [item];
		const { repeat: { count, step = [0, 0, 0] as Vec3, turn, around }, ...plain } = item;
		return places(item, item.name).map(({ index, longer }): CubeInput => {
			const { axis } = SIDE[item.on?.side ?? 'top'];
			const out: CubeInput = { ...plain, name: `${item.name}_${index + 1}`, size: map3((i) => item.size[i] + (i === axis ? longer : 0)) };
			// On another cube the whole row is centred, not its first copy.
			if (item.on) out.on = { ...item.on, shift: add(item.on.shift ?? [0, 0, 0], times(step, index - (count - 1) / 2)) };
			if (item.from) out.from = add(item.from, times(step, index));
			if (item.pivot) out.pivot = add(item.pivot, times(step, index));
			if (around) {
				if (item.rotation?.some((v, i) => v && AXES[i] !== around.axis)) throw new ToolError('BAD_INPUT', `${item.name}: a ring around ${around.axis} takes cubes that are tilted around ${around.axis} only.`);
				const each = around.degrees / (Math.abs(around.degrees) === 360 ? count : count - 1), tilt = item.rotation?.[AXES.indexOf(around.axis)] ?? 0;
				if (!tilt) out.pivot = around.center;
				else {
					// Tilted where it stands first, then carried around the ring. Its own middle is its pivot.
					delete out.pivot;
					swung.set(out, (from) => {
						const half = times(out.size, 0.5), about = item.pivot ?? add(from, half), middle = add(about, swing(add(add(from, half), times(about, -1)), around.axis, tilt)), way = add(middle, times(around.center, -1)), at = add(add(around.center, swing(way, around.axis, each * index)), times(half, -1));
						const step = (tilt + each * index) % 90 ? 10 : 1;
						return map3((i) => (AXES[i] === around.axis ? from[i] : Math.round(at[i] * step) / step));
					});
				}
				out.rotation = map3((i) => (AXES[i] === around.axis ? (((tilt + each * index + 540) % 360) + 360) % 360 - 180 : 0));
			}
			aside.set(out, beside(item, index));
			if (turn) out.rotation = add(item.rotation ?? [0, 0, 0], times(turn, index - (count - 1) / 2));
			return out;
		});
	});
	return { cubes, aside, swung };
}
const vectorOf = (way: ChainInput['direction']): Vec3 => (typeof way === 'string' ? map3((i) => (i === SIDE[way].axis ? SIDE[way].sign : 0)) : way);
/** A way that points to a side is called by its name, because some targets know only those. */
function named(way: Vec3): ChainInput['direction'] {
	const length = Math.hypot(...way) || 1;
	return SIDES.find((side) => way[SIDE[side].axis] * SIDE[side].sign > length * 0.9999) ?? way;
}
/** Turned around an axis of the model, the way cubes turn. */
function swing(v: Vec3, axis: 'x' | 'y' | 'z', degrees: number): Vec3 {
	const i = AXES.indexOf(axis), [p, q] = [(i + 1) % 3, (i + 2) % 3], c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180), out = [...v] as Vec3;
	[out[p], out[q]] = [v[p] * c - v[q] * s, v[p] * s + v[q] * c];
	return map3((k) => Math.round(out[k] * 1e6) / 1e6);
}
/** The same for chains: fingers, claws, spines. What is longer is the last segment, or the blade. */
export function spreadChains(items: readonly ChainInput[]): ChainInput[] {
	return items.flatMap((item) => {
		if (!item.repeat) return [item];
		const { repeat, ...plain } = item, { step = [0, 0, 0] as Vec3, around, count } = repeat;
		// All the way round (or several times) the last copy stands one step before the first. An arch reaches its end.
		const each = around ? around.degrees / (around.degrees % 360 === 0 ? count : Math.max(1, count - 1)) : 0;
		const turn = (v: Vec3, index: number): Vec3 => (around ? swing(v, around.axis, each * index) : v);
		return places(item, item.name, true).map(({ index, longer }): ChainInput => ({
			...plain, name: `${item.name}_${index + 1}`, at: add(around ? add(around.center, turn(add(item.at, times(around.center, -1)), index)) : item.at, times(step, index)),
			...(around ? { direction: named(turn(vectorOf(item.direction), index)), toward: named(turn(vectorOf(item.toward), index)) } : {}),
			...(item.blade ? { blade: { ...item.blade, length: item.blade.length + longer } } : {}),
			...(item.sword ? { sword: { ...item.sword, length: item.sword.length + longer } } : {}),
			...(item.segments ? { segments: item.segments.map((s, i, all) => ({ ...s, ...(s.name ? { name: `${s.name}_${index + 1}` } : {}), length: s.length + (i === all.length - 1 ? longer : 0) })) } : {}),
		}));
	});
}

const edgesOf = ({ name, side, edges }: TrimInput): Side[] => {
	const around = SIDES.filter((edge) => SIDE[edge].axis !== SIDE[side].axis), wrong = edges?.filter((edge) => !around.includes(edge)) ?? [];
	if (wrong.length) throw new ToolError('BAD_INPUT', `${name}: ${wrong.join(', ')} is no edge of the ${side} side.`, `It has ${around.join(', ')}.`);
	return edges ? around.filter((edge) => edges.includes(edge)) : around;
};
export const trimNames = (item: TrimInput): string[] => edgesOf(item).map((_edge, i) => `${item.name}_${i + 1}`);
/** The border of one side: up to four strips that stand in front of it, in the angle of the cube they belong to. */
export function trimPiece(draft: Draft, item: TrimInput, index: number): CubeInput {
	const base = draft.cube(item.cube), edges = edgesOf(item), { axis, sign } = SIDE[item.side], { width, proud } = item;
	const size = sizeOf(base), edge = SIDE[edges[index]];
	// The strips of one direction run through, the others fit between them.
	const [through] = [0, 1, 2].filter((i) => i !== axis && edges.some((e) => SIDE[e].axis === i)), short = [0, 1, 2].filter((i) => i !== axis).find((i) => size[i] < width * 2 + 1);
	if (short !== undefined) throw new ToolError('BAD_INPUT', `${item.name}: ${base.name} is only ${size[short]} px there, a border of ${width} px leaves nothing open.`, 'Use a plate in one piece instead.');
	const from = [...base.from] as Vec3, to = [...base.to] as Vec3;
	if (sign > 0) [from[axis], to[axis]] = [base.to[axis] + base.inflate, base.to[axis] + base.inflate + proud];
	else [from[axis], to[axis]] = [base.from[axis] - base.inflate - proud, base.from[axis] - base.inflate];
	if (edge.sign > 0) from[edge.axis] = to[edge.axis] - width;
	else to[edge.axis] = from[edge.axis] + width;
	if (edge.axis !== through) for (const other of edges) if (SIDE[other].axis === through) (SIDE[other].sign > 0 ? (to[through] -= width) : (from[through] += width));
	const parent = draft.parentOf(base);
	return { name: `${item.name}_${index + 1}`, bone: item.bone === undefined ? (parent ? draft.ref(parent) : null) : item.bone, from, size: map3((i) => to[i] - from[i]), rotation: base.rotation, pivot: base.origin, ...(item.mirror ? { mirror: true } : {}) };
}
