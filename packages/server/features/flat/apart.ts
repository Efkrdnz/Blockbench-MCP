import { type Vec3 } from '@bbmcp/contract';
import type { Draft, DraftBone, DraftCube } from '../modeling/draft.ts';
import { tidy, turnAround } from '../modeling/space.ts';
import { filled, type Picture } from './drawing.ts';
import { add, apply, dot, FRAMES, multiply, scale, turnVector, type FaceName } from './place.ts';

/** A flat part and the drawing on the side it faces. */
export interface Leaf {
	cube: DraftCube;
	facing: FaceName;
	picture: Picture;
}
/** The same in the model: its top left corner, its directions, all at rest. */
export interface Card {
	corner: Vec3;
	right: Vec3;
	up: Vec3;
	out: Vec3;
	picture: Picture;
}

/** Closer than this, two surfaces flicker at some distance. */
const TOUCH = 0.04;

export function card(draft: Draft, { cube, facing, picture }: Leaf): Card {
	const order = draft.snapshot.project.eulerOrder, frame = FRAMES[facing];
	let turn = turnAround(cube.origin, cube.rotation, order);
	for (let up = cube.parent; up; ) {
		const bone = draft.nodes.get(up) as DraftBone;
		turn = multiply(turnAround(bone.pivot, bone.rotation, order), turn);
		up = bone.parent;
	}
	const corner = cube.from.map((_v, i) => (frame.right[i] < 0 || frame.up[i] > 0 ? cube.to[i] : cube.from[i])) as Vec3;
	return { corner: apply(turn, corner), right: turnVector(turn, frame.right), up: turnVector(turn, frame.up), out: turnVector(turn, frame.out), picture };
}

/** Where the middle of the painted pixels is, and how many there are. */
export function centre({ corner, right, up, picture }: Card): { at: Vec3; pixels: number } {
	let [x, y, pixels] = [0, 0, 0];
	for (let row = 0; row < picture.h; row++) for (let col = 0; col < picture.w; col++) {
		if (!filled(picture, col, row)) continue;
		x += col + 0.5;
		y += row + 0.5;
		pixels++;
	}
	return { at: add(corner, add(scale(right, x / pixels), scale(up, -y / pixels))), pixels };
}

/** Pixels of one drawing that lie in the same place as pixels of the other. */
function shared(a: Card, b: Card): number {
	if (Math.abs(dot(a.out, b.out)) < 0.9999) return 0;
	const between = add(a.corner, scale(b.corner, -1));
	if (Math.abs(dot(between, b.out)) > TOUCH) return 0;
	let count = 0;
	for (let y = 0; y < a.picture.h; y++) for (let x = 0; x < a.picture.w; x++) {
		if (!filled(a.picture, x, y)) continue;
		const at = add(between, add(scale(a.right, x + 0.5), scale(a.up, -y - 0.5)));
		if (filled(b.picture, Math.floor(dot(at, b.right)), Math.floor(-dot(at, b.up)))) count++;
	}
	return count;
}

/** Moves new parts off drawings that lie in the same plane, along the way they face. Returns what was moved and why. */
export function keepApart(draft: Draft, fresh: Leaf[], there: Leaf[], step: number): { leaf: Leaf; other: string; by: number }[] {
	const done = there.map((leaf) => ({ leaf, card: card(draft, leaf) }));
	const moved: { leaf: Leaf; other: string; by: number }[] = [];
	for (const leaf of fresh) {
		const { cube, facing } = leaf, home = { from: cube.from, to: cube.to };
		const rival = () => {
			const own = card(draft, leaf);
			return done.find((other) => shared(own, other.card));
		};
		const first = rival();
		// In front, behind, further in front, ...
		for (let i = 1, found = first; found && i <= 12; i++) {
			const by = Math.ceil(i / 2) * (i % 2 ? step : -step), way = scale(FRAMES[facing].out, by);
			cube.from = tidy(add(home.from, way));
			cube.to = tidy(add(home.to, way));
			found = rival();
			if (!found) moved.push({ leaf, other: first!.leaf.cube.name, by });
		}
		done.push({ leaf, card: card(draft, leaf) });
	}
	return moved;
}
