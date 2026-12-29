import { FACES, faceToUv, IDENTITY, resolveRef, ToolError, type Cube, type FaceName, type Matrix, type Snapshot, type Texture, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import { Colors } from '../../../plugin/features/texture/color.ts';
import type { Sketch } from '../../../plugin/features/flat/wire.ts';
import { Draft, type DraftBone, type DraftCube } from '../modeling/draft.ts';
import { plainName, sided } from '../modeling/names.ts';
import { checkBounds, cubeAngles, limitsOf, Snaps, type Limits } from '../modeling/snap.ts';
import { mirrorPlane, SIDE, sizeOf, tidy, turnAround } from '../modeling/space.ts';
import { card, centre, keepApart, type Leaf } from './apart.ts';
import { blank, critique, cut, draw, filled, flip, trim, type Picture } from './drawing.ts';
import { add, anglesOf, apply, BEHIND, FRAMES, growth, lean, multiply, OPPOSITE, rectangle, scale, settle, turnAbout, turnVector, cross, type Hold, type Lean } from './place.ts';
import type { DrawInput, PlaneInput, ShellInput } from './schema.ts';
import { layOut, type Skin } from './sheet.ts';
import { plates } from './thick.ts';

export interface DrawPlan {
	sketch: Sketch;
	snaps: Snaps;
	lines: string[];
	/** For the pictures: what was drawn, once each. */
	drawings: { name: string; picture: Picture }[];
	/** Everything this call made or changed. */
	uuids: string[];
	/** A painted face, to show how it is named. */
	example: string;
	/** The side the first drawing is seen from, as a yaw, or null when it lies flat. */
	yaw: number | null;
}

/** Off a surface it lies on: enough for the game's depth buffer, too little to see. */
const LIFT = 0.1;
/** Planes that would share one plane with their neighbours. */
const LEAF = 0.1;

export function planDraw(snapshot: Snapshot, input: DrawInput): DrawPlan {
	if (!input.planes.length && !input.shells.length) throw new ToolError('BAD_INPUT', 'Nothing to draw: planes and shells are empty.');
	return new Planner(snapshot, input).run();
}

interface Copy {
	name: string;
	/** Moves the point where it is held. */
	by: Vec3;
	lean: Lean;
	flip: boolean;
	/** Along the direction it faces. */
	lift: number;
}
/** A plane with all its numbers worked out, on one side of the model. */
interface Placed {
	item: PlaneInput;
	name: string;
	picture: Picture;
	at: Vec3;
	/** Turn of the cube it sits on. */
	base: Matrix;
	facing: FaceName;
	hold: Hold;
	lean: Lean;
	bone: string | null;
	/** Mirror image of the one that was asked for. */
	twin: boolean;
}

class Planner {
	readonly #snapshot: Snapshot;
	readonly #input: DrawInput;
	readonly #draft: Draft;
	readonly #limits: Limits;
	readonly #snaps = new Snaps();
	readonly #colors: Colors;
	readonly #lines: string[] = [];
	readonly #skins: Skin[] = [];
	readonly #drawings = new Map<string, Picture>();
	readonly #own = new Set<string>();
	readonly #freed = new Set<string>();
	/** Single planes in a block or item, which is seen from all sides. */
	readonly #thin: string[] = [];
	/** Flat parts of this call. */
	readonly #leaves: Leaf[] = [];
	readonly #java: boolean;
	/** Entities of the game itself draw both sides of every face, so two painted sides of one plane fight for the same place. */
	readonly #oneSided: boolean;
	#yaw: number | null | undefined;

	constructor(snapshot: Snapshot, input: DrawInput) {
		this.#snapshot = snapshot;
		this.#input = input;
		this.#draft = new Draft(snapshot);
		this.#limits = limitsOf(snapshot);
		this.#colors = new Colors(snapshot.meta.palette, { translucent: input.translucent });
		this.#java = snapshot.project.format === 'java_block';
		this.#oneSided = snapshot.project.boxUv && !snapshot.project.optionalBoxUv;
	}

	run(): DrawPlan {
		const { label, planes, shells } = this.#input;
		const texture = this.#texture();
		for (const item of planes) this.#plane(item);
		for (const item of shells) this.#shell(item);
		this.#apart();
		this.#judge();
		if (this.#thin.length) this.#lines.push(`${this.#thin.slice(0, 6).join(', ')}: one plane each, so from the side only a line is left. Fine flat against something; standing free, use form cross or hash.`);
		const uuid = texture.uuid;
		for (const { cube, faces } of this.#skins) {
			for (const face of FACES) {
				// A box UV cube always has six faces. Where nothing is drawn they are empty.
				cube.faces[face] = { ...cube.faces[face], texture: cube.boxUv || faces[face] ? uuid : null, rotation: 0, cullface: '' };
				if (!cube.boxUv && !faces[face]) cube.faces[face].uv = [0, 0, 0, 0];
			}
		}
		const layout = layOut(this.#snapshot, texture.known, this.#skins, this.#freed, this.#java);
		const { uvWidth, uvHeight } = this.#snapshot.project;
		const grown = layout.size[0] !== uvWidth || layout.size[1] !== uvHeight;
		const change = this.#draft.change(label);
		if (!texture.known) this.#lines.push(`New texture ${texture.name}, ${layout.size.join('x')}.`);
		else if (grown) this.#lines.push(`The texture grew from ${uvWidth}x${uvHeight} to ${layout.size.join('x')}. Everything on it stayed where it was.`);
		return {
			sketch: {
				label, basis: change.basis, create: change.create, update: change.update, remove: change.remove, patches: layout.patches,
				texture: { uuid, ...(texture.known ? {} : { create: { name: texture.name, width: layout.size[0], height: layout.size[1] } }) },
				...(grown ? { size: layout.size } : {}),
			},
			example: `${this.#skins[0].cube.name}.${FACES.find((face) => this.#skins[0].faces[face])}`,
			snaps: this.#snaps, lines: this.#lines, uuids: [...this.#own], yaw: this.#yaw ?? null,
			drawings: [...this.#drawings].map(([name, picture]) => ({ name, picture })),
		};
	}

	/* ---------- texture ---------- */

	#texture(): { uuid: string; name: string; known?: Texture } {
		const { textures, project } = this.#snapshot;
		const asked = this.#input.texture;
		const plain = textures.filter((t) => !/_(glowmask|eyes|emissive)(\.png)?$/i.test(t.name));
		const bare = (t: Texture) => t.name.replace(/\.png$/i, '');
		let known: Texture | undefined;
		if (asked) {
			known = textures.find((t) => t.ref === asked || bare(t) === asked || t.name === asked);
			if (!known && (project.singleTexture ? textures.length : asked.includes('~'))) known = resolveRef(textures, asked, 'texture');
			if (!known && !/^[a-z0-9_./-]+$/.test(asked)) throw new ToolError('BAD_INPUT', `"${asked}" cannot be the name of a texture.`, 'Use a-z, 0-9 and _.');
		} else if (project.singleTexture || plain.length === 1) known = plain[0];
		else if (plain.length > 1) throw new ToolError('AMBIGUOUS', 'This model has several textures.', `Pass texture: ${plain.map((t) => t.ref).join(', ')}, or a new name for one of its own.`);
		if (known) {
			const fine = known.width / known.uvWidth;
			if (!Number.isInteger(fine)) throw new ToolError('BAD_INPUT', `${known.ref} has ${fine} pixels per model pixel, so nothing can be drawn pixel by pixel on it.`, 'Draw on a texture of its own: pass a new name.');
			return { uuid: known.uuid, name: known.name, known };
		}
		const name = asked ?? (project.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'texture');
		return { uuid: crypto.randomUUID(), name };
	}

	/* ---------- planes ---------- */

	#picture(item: PlaneInput): Picture {
		const given = [item.rows ?? item.strokes, item.like].filter(Boolean).length;
		if (given !== 1) throw new ToolError('BAD_INPUT', given ? `"${item.name}" has a drawing and \`like\`. Give one of them.` : `"${item.name}" has no drawing.`, 'Give rows, strokes or both, or like with the name of a plane that has one.');
		const picture = item.like ? this.#seen(item.like) : draw(item.rows, item.strokes, item.size, this.#colors, { ...this.#input.legend, ...item.legend }, item.name);
		return item.flip ? flip(picture, 'x') : picture;
	}
	/** The drawing on another plane, from this call or from the model. */
	#seen(ref: string): Picture {
		const here = this.#drawings.get(ref);
		if (here) return here;
		const cube = this.#snapshot.cubes.find((c) => c.ref === ref) ?? (this.#snapshot.cubes.filter((c) => c.name === ref || c.name === `${ref}_1`).length ? this.#snapshot.cubes.find((c) => c.name === ref || c.name === `${ref}_1`)! : resolveRef(this.#snapshot.cubes, ref, 'cube'));
		const pictures = FACES.flatMap((face) => readFace(this.#snapshot, cube, face) ?? []).filter((p) => p.data.some((v, i) => i % 4 === 3 && v));
		if (!pictures.length) throw new ToolError('BAD_INPUT', `${cube.ref} has no drawing to use again.`, 'Name a plane that is painted.');
		if (sizeOf(cube).every((v) => v > 0)) throw new ToolError('BAD_INPUT', `${cube.ref} is a cube, not a plane.`, '`like` takes the drawing of a flat part.');
		return pictures[0];
	}

	#plane(item: PlaneInput): void {
		const form = item.form ?? 'single';
		const wrong = (what: string, next?: string) => new ToolError('BAD_INPUT', `"${item.name}": ${what}`, next);
		if (!item.at === !item.on) throw wrong('needs either `at` or `on`.');
		if (item.step && form !== 'row') throw wrong('`step` belongs to form "row".');
		if (form === 'row' && !item.step) throw wrong('a row needs `step`, the way from one copy to the next, e.g. [0,0,3].');
		if (item.joints && (form === 'thick' || form === 'hash')) throw wrong(`joints do not go with form "${form}".`);
		if (item.joints && item.hold === 'center') throw wrong('joints count from the held edge, so hold it at one.', 'Use hold bottom, top, left or right.');

		const name = plainName('cube', item.name, this.#snaps);
		const picture = this.#picture(item);
		this.#drawings.set(item.name, picture);
		const notes = critique(picture), hold = item.hold ?? 'bottom', gap = rootGap(picture, hold);
		if (gap) notes.unshift(`it starts ${gap} px away from the edge it is held at, so it will hover there: draw it down to that edge`);
		if (notes.length) this.#lines.push(`${name}, the drawing: ${notes.join('; ')}.`);

		const bone = item.bone ? this.#draft.bone(item.bone) : null;
		const base = this.#seat(item);
		const placed: Placed = {
			item, name, picture, ...base, facing: item.facing ?? 'north', hold, bone: bone?.uuid ?? null, twin: false,
			lean: { turn: item.turn ?? 0, tilt: item.tilt ?? 0, roll: item.roll ?? 0 },
		};
		if (form === 'thick' && item.on) {
			const { axis, sign } = SIDE[item.on.side];
			// On a side means on it, not half inside.
			if (FRAMES[placed.facing].out[axis]) placed.at = tidy(add(placed.at, turnVector(placed.base, [0, 1, 2].map((i) => (i === axis ? (sign * (item.depth ?? 1)) / 2 : 0)) as Vec3)));
		}
		if (form === 'single' && this.#java && !item.on) this.#thin.push(name);
		this.#yaw ??= YAW[placed.facing];
		if (!item.mirror) return this.#form(placed);
		const middle = mirrorPlane(this.#snapshot), left = placed.at[0] < middle - 0.01;
		if (Math.abs(placed.at[0] - middle) < 0.01 && placed.lean.turn === 0 && placed.lean.roll === 0) throw wrong('it sits in the middle, so its mirror image would lie in the same place.', 'Use form "fan" to splay copies in the middle, or drop mirror.');
		let { twin } = sided(name);
		if (!twin) {
			placed.name = `${left ? 'left' : 'right'}_${name}`;
			twin = `${left ? 'right' : 'left'}_${name}`;
			this.#snaps.note(name, 'name', name, placed.name);
		}
		this.#form(placed);
		this.#form({ ...mirrored(placed, middle), name: twin, bone: this.#twinBone(bone) });
	}
	#twinBone(bone: DraftBone | null): string | null {
		const other = bone && sided(bone.name).twin;
		return (other && this.#draft.bones.find((b) => b.name === other)?.uuid) || (bone?.uuid ?? null);
	}

	/** Where it is held, and which way the thing it sits on is turned. */
	#seat({ name, at, on }: PlaneInput): { at: Vec3; base: Matrix } {
		if (at) return { at: tidy(at), base: IDENTITY };
		const cube = this.#draft.cube(on!.cube);
		if (this.#skins.some((skin) => skin.cube === cube)) throw new ToolError('BAD_INPUT', `"${name}" cannot sit on ${cube.name}, which is drawn in the same call.`, 'Use `at`.');
		const { axis, sign } = SIDE[on!.side];
		const spot = cube.from.map((v, i) => (v + cube.to[i]) / 2) as Vec3;
		spot[axis] = sign > 0 ? cube.to[axis] : cube.from[axis];
		const seat = add(spot, on!.shift ?? [0, 0, 0]);
		if (cube.rotation.every((v) => v === 0)) return { at: tidy(seat), base: IDENTITY };
		const turn = turnAround(cube.origin, cube.rotation, this.#snapshot.project.eulerOrder);
		return { at: tidy(apply(turn, seat)), base: [turn[0], turn[1], turn[2], 0, turn[4], turn[5], turn[6], 0, turn[8], turn[9], turn[10], 0] };
	}

	/** Copies of one drawing. */
	#form(placed: Placed): void {
		const { item, name, lean, picture, facing, hold } = placed;
		const form = item.form ?? 'single';
		if (form === 'thick') return this.#thick(placed);
		const frame = FRAMES[facing], zero: Vec3 = [0, 0, 0];
		const one = (i: number, more: Partial<Copy> & { angles?: Partial<Lean> } = {}): Copy => ({ name: `${name}_${i + 1}`, by: zero, flip: false, lift: 0, ...more, lean: { ...lean, ...more.angles } });
		let copies: Copy[];
		if (form === 'cross') {
			const count = item.count ?? 2;
			// 45 degrees to the block grid, as vanilla plants stand, unless somebody turned it.
			const start = item.turn ?? (count === 2 ? 45 : 0);
			copies = Array.from({ length: count }, (_, i) => one(i, { angles: { turn: start + (180 / count) * i }, flip: i % 2 > 0 }));
		} else if (form === 'hash') {
			const half = (item.gap ?? 8) / 2, across = growth(frame, hold);
			const side = cross(across, frame.out);
			copies = [
				one(0, { by: scale(frame.out, half) }), one(1, { by: scale(frame.out, -half), flip: true }),
				one(2, { by: scale(side, half), angles: { turn: lean.turn + 90 } }), one(3, { by: scale(side, -half), angles: { turn: lean.turn + 90 }, flip: true }),
			];
		} else if (form === 'fan') {
			const count = item.count ?? 3, spread = item.spread ?? 30, by = item.by ?? 'tilt';
			// A full circle would put the last copy onto the first.
			const steps = spread >= 360 ? count : count - 1;
			copies = Array.from({ length: count }, (_, i) => one(i, { angles: { [by]: lean[by] + spread * (i / steps - (count - 1) / steps / 2) }, flip: by !== 'roll' && i % 2 > 0, lift: by === 'roll' ? (Math.abs(i - (count - 1) / 2) - (count - 1) / 2) * -LEAF : 0 }));
			// Feathers left and right of the middle would lie in one plane.
			if (by === 'roll') copies.forEach((copy, i) => (copy.lift += i >= count / 2 ? LEAF / 2 : 0));
		} else if (form === 'row') {
			const count = item.count ?? 3, step = placed.twin ? ([-item.step![0], item.step![1], item.step![2]] as Vec3) : item.step!, by = item.by ?? 'tilt', apart = item.spread ?? 0;
			const flush = Math.abs(step.reduce((sum, v, i) => sum + v * frame.out[i], 0)) < 0.05 && !apart && Math.hypot(...step) < Math.hypot(picture.w, picture.h);
			copies = Array.from({ length: count }, (_, i) => one(i, { by: scale(step, i), flip: i % 2 > 0, angles: { [by]: lean[by] + (i % 2 ? apart / 2 : -apart / 2) }, lift: flush && i % 2 ? LEAF : 0 }));
		} else copies = [{ ...one(0), name }];
		for (const copy of copies) this.#sheet(placed, copy);
		this.#leftovers(name, new Set(copies.map((copy) => copy.name)));
	}

	/** One drawing at one place, in one or several pieces. */
	#sheet(placed: Placed, copy: Copy): void {
		const { item, base, hold } = placed;
		const upright = hold === 'left' || hold === 'right' ? 'y' : 'x';
		const whole = copy.flip ? flip(placed.picture, upright) : placed.picture;
		const { picture, x: left, y: top } = trim(whole);
		// `root` counts in the drawing as it was written, before anything mirrored it.
		const [ax, ay] = anchor(item, whole, hold, upright === 'x' ? [copy.flip, placed.twin, item.flip].filter(Boolean).length % 2 === 1 : copy.flip);
		const { facing, rest } = settle(placed.facing, multiply(base, lean(FRAMES[placed.facing], hold, copy.lean)));
		const frame = FRAMES[facing], grows = growth(frame, hold), hinge = cross(grows, scale(frame.out, -1));
		const at = add(add(placed.at, turnVector(base, copy.by)), turnVector(rest, scale(frame.out, copy.lift)));

		// Pixels from the held edge, for every piece.
		const span = hold === 'bottom' ? ay - top : hold === 'top' ? top + picture.h - ay : hold === 'left' ? left + picture.w - ax : ax - left;
		const joints = [...(item.joints ?? [])].sort((a, b) => a.at - b.at);
		if (joints.length && joints[joints.length - 1].at >= span) throw new ToolError('BAD_INPUT', `"${item.name}" reaches only ${span} px from the edge it is held at, so there is nothing behind a joint at ${joints[joints.length - 1].at}.`);
		const cuts = [{ at: hold === 'center' ? -Infinity : 0, angle: 0 }, ...joints.map((joint) => ({ at: joint.at, angle: joint.angle ?? 0 }))];
		const rigged = (item.bones ?? joints.length > 0) && this.#limits.bones;
		if (item.bones && !this.#limits.bones) this.#lines.push(`${placed.name}: no bones of its own, because in this format nothing moves.`);

		let bone = placed.bone, turned = rest, pivot = at, angle = 0;
		cuts.forEach((piece, i) => {
			const name = cuts.length > 1 ? `${copy.name}_${i + 1}` : copy.name;
			const near = i === 0 ? -Infinity : piece.at, far = cuts[i + 1]?.at ?? Infinity;
			// The piece in the drawing, measured from the point where it is held.
			let [x1, x2, y1, y2] = [left - ax, left - ax + picture.w, top - ay, top - ay + picture.h];
			if (hold === 'bottom') [y1, y2] = [Math.max(y1, -far), Math.min(y2, -near)];
			else if (hold === 'top') [y1, y2] = [Math.max(y1, near), Math.min(y2, far)];
			else if (hold === 'left') [x1, x2] = [Math.max(x1, near), Math.min(x2, far)];
			else if (hold === 'right') [x1, x2] = [Math.max(x1, -far), Math.min(x2, -near)];
			const part = cut(picture, Math.round(x1 - (left - ax)), Math.round(y1 - (top - ay)), Math.round(x2 - x1), Math.round(y2 - y1));

			if (i > 0) {
				const reach = piece.at - cuts[i - 1].at;
				pivot = rigged ? add(at, scale(grows, piece.at)) : add(pivot, turnVector(turned, scale(grows, reach)));
				angle += piece.angle;
				turned = multiply(rest, turnAbout(hinge, angle));
			}
			const order = this.#snapshot.project.eulerOrder;
			let own: Vec3 = [0, 0, 0], start = at;
			if (rigged) bone = this.#bone(name, bone, pivot, i ? anglesOf(turnAbout(hinge, piece.angle), order) : anglesOf(rest, order));
			else {
				own = cubeAngles(name, anglesOf(turned, order).map(half) as Vec3, this.#limits, !this.#limits.angles);
				if (this.#limits.angles) this.#snaps.vector(name, 'rotation', anglesOf(turned, order), own);
				// The cube is laid out straight from its own hinge and then turned around it.
				start = i ? add(pivot, scale(grows, -piece.at)) : at;
			}
			const box = this.#off(rectangle(frame, start, [x1, x2], [y1, y2]), facing, own, bone, name);
			this.#flat(name, bone, box, own, pivot, facing, part, item);
		});
	}

	#flat(name: string, bone: string | null, box: { from: Vec3; to: Vec3 }, rotation: Vec3, origin: Vec3, facing: FaceName, picture: Picture, item: PlaneInput): void {
		const cube = this.#cube(name, bone, { ...box, rotation, origin: tidy(origin), shade: !(this.#java && item.light !== 'shaded') });
		const faces: Skin['faces'] = { [facing]: picture };
		if (!this.#oneSided) faces[OPPOSITE[facing]] = flip(picture, BEHIND[facing]);
		this.#skins.push({ cube, faces });
		this.#leaves.push({ cube, facing, picture });
	}

	/** What the numbers can tell before anyone looks: parts on the wrong side, wings that are a line from the front. */
	#judge(): void {
		const middle = mirrorPlane(this.#snapshot), wrong: string[] = [], lines: string[] = [];
		for (const leaf of this.#leaves) {
			const own = card(this.#draft, leaf), { at, pixels } = centre(own), side = /^(left|right)_/.exec(leaf.cube.name)?.[1];
			if (side && (side === 'left' ? at[0] - middle : middle - at[0]) > 1) wrong.push(leaf.cube.name);
			if (!this.#java && pixels >= 60 && Math.abs(own.out[1]) > 0.5 && Math.abs(own.out[2]) < 0.1) lines.push(leaf.cube.name);
		}
		if (wrong.length) this.#lines.push(`${wrong.slice(0, 6).join(', ')}: most of it lies on the other side of the model. Left is -x, which is on the right when you look at the front. Check hold (the edge that touches the body) and root (counted in the drawing as you wrote it, before flip).`);
		if (lines.length) this.#lines.push(`${lines.slice(0, 6).join(', ')}: only a line when seen from the front. turn: 10 to 15 shows the surface, a thin cube along the front edge gives it a body.`);
	}

	/** Two drawings through the same line, like the leaves and the stalk of one plant. */
	#apart(): void {
		const there = this.#snapshot.cubes.flatMap((cube): Leaf[] => {
			const node = this.#draft.nodes.get(cube.uuid);
			const axis = sizeOf(cube).findIndex((v) => v === 0);
			if (node?.kind !== 'cube' || axis < 0 || cube.inflate || this.#own.has(cube.uuid)) return [];
			const drawn = ([['west', 'east'], ['up', 'down'], ['north', 'south']] as const)[axis].map((facing) => ({ cube: node, facing, picture: readFace(this.#snapshot, cube, facing) }));
			return drawn.filter((leaf): leaf is Leaf => !!leaf.picture?.data.some((v, i) => i % 4 === 3 && v)).slice(0, 1);
		});
		const moved = keepApart(this.#draft, this.#leaves, there, LEAF);
		if (moved.length) this.#lines.push(`${moved.map(({ leaf, other, by }) => `${leaf.cube.name} ${Math.abs(by)} px ${by > 0 ? 'in front of' : 'behind'} ${other}`).join(', ')}: in the same plane they would flicker.`);
	}

	/** A drawing that lies exactly on the side of a cube would flicker with it. */
	#off(box: { from: Vec3; to: Vec3 }, facing: FaceName, rotation: Vec3, bone: string | null, name: string): { from: Vec3; to: Vec3 } {
		if (rotation.some((v) => v !== 0)) return box;
		const axis = FRAMES[facing].out.findIndex((v) => v !== 0);
		for (const other of this.#draft.cubes) {
			if (this.#own.has(other.uuid) || other.rotation.some((v) => v !== 0) || sizeOf(other)[axis] === 0) continue;
			const holder = bone ? (this.#draft.nodes.get(bone) as DraftBone) : null;
			if (other.parent !== bone && !(holder && other.parent === holder.parent && holder.rotation.every((v) => v === 0))) continue;
			const apart = [0, 1, 2].some((i) => i !== axis && (Math.min(box.to[i], other.to[i] + other.inflate) - Math.max(box.from[i], other.from[i] - other.inflate) < 0.05));
			if (apart) continue;
			const at = box.from[axis];
			const sign = Math.abs(at - (other.to[axis] + other.inflate)) < 0.05 ? 1 : Math.abs(at - (other.from[axis] - other.inflate)) < 0.05 ? -1 : 0;
			if (!sign) continue;
			const move = (v: Vec3) => tidy(v.map((n, i) => (i === axis ? n + sign * LIFT : n)) as Vec3);
			this.#snaps.note(name, 'from', box.from, move(box.from));
			this.#lines.push(`${name} would lie exactly on ${other.name} and flicker, so it stands off by ${LIFT} px.`);
			return { from: move(box.from), to: move(box.to) };
		}
		return box;
	}

	/** The drawing cut out of a plate: whole-pixel boxes that show it in front and behind, and its rim on their sides. */
	#thick(placed: Placed): void {
		const { item, name, base, hold, bone } = placed;
		if (this.#oneSided) throw new ToolError('TARGET_LIMIT', `"${name}": form "thick" needs a place on the texture for every face, and this format lays out whole boxes only.`, 'Use a flat plane, or build the part with bb_build.');
		const { picture, x: left, y: top } = trim(placed.picture), depth = item.depth ?? 1;
		const [ax, ay] = anchor(item, placed.picture, hold, hold !== 'left' && hold !== 'right' && placed.twin !== !!item.flip);
		const { facing, rest } = settle(placed.facing, multiply(base, lean(FRAMES[placed.facing], hold, placed.lean)));
		const order = this.#snapshot.project.eulerOrder, frame = FRAMES[facing];
		const rigged = !!item.bones && this.#limits.bones;
		const holder = rigged ? this.#bone(name, bone, placed.at, anglesOf(rest, order)) : bone;
		const own = rigged ? ([0, 0, 0] as Vec3) : cubeAngles(name, anglesOf(rest, order).map(half) as Vec3, this.#limits, !this.#limits.angles);
		if (!rigged && this.#limits.angles) this.#snaps.vector(name, 'rotation', anglesOf(rest, order), own);
		const list = plates(picture);
		const names = new Set<string>();
		list.forEach(({ x, y, w, h }, i) => {
			const part = list.length > 1 ? `${name}_${i + 1}` : name;
			names.add(part);
			const box = rectangle(frame, placed.at, [left + x - ax, left + x + w - ax], [top + y - ay, top + y + h - ay], depth);
			const cube = this.#cube(part, holder, { ...box, rotation: own, origin: tidy(placed.at), shade: item.light !== 'even' });
			const front = cut(picture, x, y, w, h);
			const faces: Skin['faces'] = { [facing]: front, [OPPOSITE[facing]]: flip(front, BEHIND[facing]) };
			for (const [side, dx, dy] of [['left', -1, 0], ['right', 1, 0], ['top', 0, -1], ['bottom', 0, 1]] as const) {
				const open = dx ? Array.from({ length: h }, (_, k) => !filled(picture, dx < 0 ? x - 1 : x + w, y + k)) : Array.from({ length: w }, (_, k) => !filled(picture, x + k, dy < 0 ? y - 1 : y + h));
				if (!open.some(Boolean)) continue;
				const out = dx ? scale(frame.right, dx) : scale(frame.up, -dy);
				const face = (Object.keys(FRAMES) as FaceName[]).find((f) => FRAMES[f].out.every((v, k) => Math.abs(v - out[k]) < 1e-6))!;
				faces[face] = rim(picture, { x, y, w, h }, side, depth, facing, face);
			}
			this.#skins.push({ cube, faces });
		});
		this.#lines.push(`${name}: cut out of a ${depth} px plate as ${list.length} box${list.length > 1 ? 'es' : ''}.`);
		this.#leftovers(name, names);
	}

	/* ---------- shells ---------- */

	#shell(item: ShellInput): void {
		const over = this.#draft.cube(item.over), name = plainName('cube', item.name, this.#snaps);
		const size = sizeOf(over), hang = item.hang ?? 0;
		if (size.some((v) => v < 1)) throw new ToolError('BAD_INPUT', `"${name}": ${over.name} is flat, a shell needs a cube.`);
		const [w, h, d] = [size[0], size[1] + hang, size[2]].map(Math.round);
		const others = this.#draft.cubes.filter((c) => c !== over && c.name !== name && c.parent === over.parent && c.inflate > over.inflate && c.origin.every((v, i) => Math.abs(v - over.origin[i]) < 0.01) && c.from[0] === over.from[0] && c.to[1] === over.to[1] && c.from[2] === over.from[2]);
		let grow = over.inflate + (item.grow ?? 0.25);
		while (others.some((c) => Math.abs(c.inflate - grow) < 0.05)) grow += 0.25;
		if (item.grow && grow !== over.inflate + item.grow) this.#snaps.note(name, 'grow', item.grow, grow - over.inflate);
		const extent: Record<FaceName, Vec2> = { north: [w, h], south: [w, h], east: [d, h], west: [d, h], up: [w, d], down: [w, d] };
		const faces: Skin['faces'] = {};
		const paint = (rows: string[], width: number, height: number, what: string): Picture => {
			const picture = draw(rows, undefined, undefined, this.#colors, { ...this.#input.legend, ...item.legend }, `${item.name} ${what}`);
			if (picture.w > width || picture.h > height) throw new ToolError('BAD_INPUT', `"${item.name}" ${what} is ${picture.w}x${picture.h} px, but there are ${width}x${height}.`, hang ? undefined : 'If it should reach further down than the cube, pass hang.');
			const out = blank(width, height);
			for (let y = 0; y < picture.h; y++) out.data.set(picture.data.subarray(y * picture.w * 4, (y + 1) * picture.w * 4), y * width * 4);
			return out;
		};
		if (item.around) {
			const strip = paint(item.around, 2 * (w + d), h, 'around');
			let x = 0;
			for (const face of ['east', 'north', 'west', 'south'] as const) {
				faces[face] = cut(strip, x, 0, extent[face][0], h);
				x += extent[face][0];
			}
		}
		for (const face of FACES) if (item[face]) faces[face] = paint(item[face], ...extent[face], face);
		for (const face of FACES) if (faces[face] && !faces[face].data.some((v, i) => i % 4 === 3 && v)) delete faces[face];
		const drawn = FACES.filter((face) => faces[face]);
		if (!drawn.length) throw new ToolError('BAD_INPUT', `"${item.name}" has no drawing.`, 'Give rows for around, or for single sides.');
		for (const face of drawn) this.#drawings.set(`${item.name} ${face}`, faces[face]!);
		const all = drawn.reduce((sum, face) => sum + faces[face]!.w * faces[face]!.h, 0), solid = drawn.reduce((sum, face) => sum + faces[face]!.data.filter((v, i) => i % 4 === 3 && v).length, 0);
		if (solid === all && drawn.length > 1) this.#lines.push(`${name} has no holes and no torn edge, so it only makes ${over.name} thicker. Paint it onto the cube, or open it up.`);
		const from: Vec3 = [over.from[0], over.from[1] - hang, over.from[2]];
		const cube = this.#cube(name, over.parent, { from, to: [...over.to], rotation: [...over.rotation], origin: [...over.origin], shade: true }, grow);
		this.#skins.push({ cube, faces });
		this.#yaw ??= YAW[drawn[0]] ?? 0;
		if (hang && this.#java) this.#lines.push(`${name} hangs ${hang} px below ${over.name}. Blocks show faces from outside only, so from below you look through its far side.`);
	}

	/* ---------- nodes ---------- */

	#cube(name: string, parent: string | null, shape: Pick<DraftCube, 'from' | 'to' | 'rotation' | 'origin' | 'shade'>, inflate = 0): DraftCube {
		const grown = (v: Vec3, by: number) => v.map((n) => n + by) as Vec3;
		checkBounds(name, grown(shape.from, -inflate), grown(shape.to, inflate), this.#limits);
		const old = this.#taken('cube', name) as DraftCube | undefined;
		// A flat box with whole sizes keeps the box UV of the format. Everything else gets places of its own where it can.
		const boxUv = this.#oneSided;
		if (old) this.#freed.add(old.uuid);
		if (old && old.parent !== parent) this.#draft.remove(old);
		const cube = old && old.parent === parent ? Object.assign(old, shape, { inflate, boxUv }) : this.#draft.insert(this.#draft.newCube({ name, parent, ...shape, inflate, boxUv }));
		this.#own.add(cube.uuid);
		return cube;
	}
	#bone(name: string, parent: string | null, pivot: Vec3, rotation: Vec3): string {
		const old = this.#taken('bone', name) as DraftBone | undefined;
		const turned = rotation.map(half) as Vec3;
		const bone = old && old.parent === parent ? Object.assign(old, { pivot: tidy(pivot), rotation: turned }) : undefined;
		if (old && !bone) throw new ToolError('BAD_INPUT', `There already is a bone ${this.#draft.ref(old)} in another place.`, 'Choose another name, or remove it with bb_edit first.');
		const made = bone ?? this.#draft.insert(this.#draft.newBone({ name, parent, pivot: tidy(pivot), rotation: turned }));
		this.#own.add(made.uuid);
		return made.uuid;
	}
	#taken(kind: 'bone' | 'cube', name: string): DraftBone | DraftCube | undefined {
		const old = this.#draft.taken(kind, name) as DraftBone | DraftCube | undefined;
		if (!old) return undefined;
		if (this.#own.has(old.uuid)) throw new ToolError('BAD_INPUT', `Two parts of this call would be called "${name}".`, 'Every plane needs its own name.');
		if (!this.#input.replace) throw new ToolError('BAD_INPUT', `There already is a ${kind} ${this.#draft.ref(old)}.`, 'Pass replace: true to draw it again in place, or choose another name.');
		return old;
	}
	/** Copies of an earlier, longer row or fan under this name. */
	#leftovers(name: string, now: Set<string>): void {
		if (!this.#input.replace) return;
		const own = new RegExp(`^${name.replace(/[^\w]/g, '\\$&')}(_\\d+){0,2}$`);
		for (const node of [...this.#draft.nodes.values()]) {
			if (node.kind === 'other' || !own.test(node.name) || this.#own.has(node.uuid) || now.has(node.name)) continue;
			if (node.kind === 'cube') this.#freed.add(node.uuid);
			else if (this.#draft.subtree(node).some((inner) => inner !== node && (inner.kind !== 'cube' || !own.test(inner.name)))) continue;
			if (this.#draft.nodes.has(node.uuid)) this.#draft.remove(node);
		}
	}
}

const YAW: Record<FaceName, number | null> = { north: 0, west: 90, south: 180, east: 270, up: null, down: null };
const half = (v: number) => Math.round(v * 2) / 2 || 0;

/** The pixel of the drawing that sits on the point: a place on its rim, before empty rows are cut off. */
function anchor({ root }: PlaneInput, { w, h }: Picture, hold: Hold, flipped: boolean): Vec2 {
	const along = hold === 'left' || hold === 'right' ? h : w;
	const at = root === undefined ? along / 2 : flipped ? along - root - 0.5 : root + 0.5;
	return hold === 'bottom' ? [at, h] : hold === 'top' ? [at, 0] : hold === 'left' ? [0, at] : hold === 'right' ? [w, at] : [w / 2, h / 2];
}
function rootGap(picture: Picture, hold: Hold): number {
	if (hold === 'center') return 0;
	const { picture: shape, x, y } = trim(picture);
	return hold === 'bottom' ? picture.h - y - shape.h : hold === 'top' ? y : hold === 'left' ? x : picture.w - x - shape.w;
}

function mirrored(placed: Placed, middle: number): Placed {
	const { base: b, hold, lean: { turn, tilt, roll } } = placed;
	return {
		...placed, twin: true,
		at: tidy([2 * middle - placed.at[0], placed.at[1], placed.at[2]]),
		base: [b[0], -b[1], -b[2], 0, -b[4], b[5], b[6], 0, -b[8], b[9], b[10], 0],
		facing: placed.facing === 'west' ? 'east' : placed.facing === 'east' ? 'west' : placed.facing,
		hold: hold === 'left' ? 'right' : hold === 'right' ? 'left' : hold,
		lean: { turn: -turn, tilt, roll: -roll },
		picture: flip(placed.picture, 'x'),
	};
}

/** The narrow side of a plate shows the pixels next to it, as many as the plate is thick. */
function rim(picture: Picture, box: { x: number; y: number; w: number; h: number }, side: 'left' | 'right' | 'top' | 'bottom', depth: number, facing: FaceName, face: FaceName): Picture {
	const frame = FRAMES[facing], own = FRAMES[face];
	const upright = side === 'left' || side === 'right';
	// Size of the side as it is seen from outside.
	const long = upright ? box.h : box.w, dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	const along = upright ? scale(frame.up, -1) : frame.right;
	const across = Math.abs(dot(own.right, along)) > 0.5;
	const out = across ? blank(long, depth) : blank(depth, long);
	for (let k = 0; k < long; k++) for (let n = 0; n < depth; n++) {
		const deep = Math.min(n, (upright ? box.w : box.h) - 1);
		const x = side === 'left' ? box.x + deep : side === 'right' ? box.x + box.w - 1 - deep : box.x + k;
		const y = side === 'top' ? box.y + deep : side === 'bottom' ? box.y + box.h - 1 - deep : box.y + k;
		const from = (y * picture.w + x) * 4;
		const way = across ? dot(own.right, along) > 0 : dot(scale(own.up, -1), along) > 0;
		const spot = way ? k : long - 1 - k;
		out.data.set(picture.data.subarray(from, from + 4), (across ? n * long + spot : spot * depth + n) * 4);
	}
	return out;
}

function readFace(snapshot: Snapshot, cube: Cube, face: FaceName): Picture | null {
	const data = cube.faces[face], texture = snapshot.textures.find((t) => t.ref === data.texture);
	const pixels = texture && snapshot.pixels?.[texture.ref];
	if (!data.enabled || !pixels) return null;
	const [x, y, z] = sizeOf(cube).map(Math.round);
	const [w, h] = face === 'up' || face === 'down' ? [x, z] : face === 'north' || face === 'south' ? [x, y] : [z, y];
	if (!w || !h) return null;
	const out = blank(w, h), fine = texture.width / texture.uvWidth;
	for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
		const [u, v] = faceToUv(data, (col + 0.5) / w, (row + 0.5) / h);
		const from = (Math.floor(v * fine) * texture.width + Math.floor(u * fine)) * 4;
		out.data.set(pixels.subarray(from, from + 4), (row * w + col) * 4);
	}
	return out;
}
export type { Vec4 };
