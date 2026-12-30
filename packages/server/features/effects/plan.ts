import { randomUUID } from 'node:crypto';
import { apply, boneTransforms, cubeTransform, FACES, ToolError, type FaceName, type Snapshot, type Texture, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import { Colors, parseHex, type Rgba } from '../../../plugin/features/texture/color.ts';
import { sizesFor } from '../../../plugin/features/texture/pack.ts';
import type { Patch } from '../../../plugin/features/flat/wire.ts';
import type { Scene, Strip } from '../../../plugin/features/effects/wire.ts';
import { flip, type Picture } from '../flat/drawing.ts';
import { add, BEHIND, dot, FRAMES, OPPOSITE, scale, turnVector } from '../flat/place.ts';
import { occupied, Sheet, type Skin } from '../flat/sheet.ts';
import { Draft } from '../modeling/draft.ts';
import { cubeAngles, limitsOf, Snaps, type Limits } from '../modeling/snap.ts';
import { tidy } from '../modeling/space.ts';
import { glowMasks, mainTexture } from '../target/glow.ts';
import { measure, type Body } from './body.ts';
import { HEATS, SPREAD } from './gas.ts';
import { animate } from './kinds.ts';
import { along, around, boxOf, normalOf, onPlane, single, upright, type Plane, type Room } from './sheets.ts';
import type { EffectInput, EffectKind, Input } from './schema.ts';

const COLORS: Record<EffectKind, string[]> = {
	electric: ['#2b4fb0', '#6fb4ff', '#f2fbff'],
	aura: ['#2b4fb0', '#5f9bf0', '#c4e4ff'],
	flame: ['#8e2416', '#cf4a1c', '#f28c26', '#fdc850', '#fff4be'],
	sparks: ['#d4641c', '#ffb43c', '#fff3c4'],
	smoke: ['#3c3a40', '#5a575e', '#7d7a80'],
	slash: ['#6f7f9c', '#b9c8de', '#ffffff'],
};
/** What the export has to know about an effect, kept in the project. */
export interface EffectNote {
	kind: EffectKind;
	frames: number;
	frametime: number;
	glow: boolean;
	/** Block and item models: uuid of its own texture, all of which shines when `glow` is set. */
	texture?: string;
}
export const notesOf = (snapshot: Snapshot): Record<string, EffectNote> => (snapshot.meta.ext?.effects ?? {}) as Record<string, EffectNote>;

export interface EffectPlan {
	scene: Scene;
	snaps: Snaps;
	lines: string[];
	uuids: string[];
	notes: Record<string, EffectNote>;
	/** The largest drawing of each effect, all frames. */
	sprites: { name: string; picture: Picture }[];
	yaw: number;
}

/** Drawn as moving gas. It needs more frames than what jumps. */
const burns = (kind: EffectKind) => kind === 'flame' || kind === 'aura';
/** `lightning_3` belongs to lightning. */
const partOf = (name: string) => new RegExp(`^${name}_\\d+$`);
const bare = (texture: Pick<Texture, 'name'>) => texture.name.replace(/\.png$/i, '');
export const MASK_SUFFIX: Record<string, string> = { geckolib_model: '_glowmask', modded_entity: '_eyes', java_block: '_emissive' };

export function planEffects(snapshot: Snapshot, input: Input): EffectPlan {
	return new Planner(snapshot, input).run();
}

class Planner {
	readonly #snapshot: Snapshot;
	readonly #input: Input;
	readonly #draft: Draft;
	readonly #limits: Limits;
	readonly #colors: Colors;
	readonly #snaps = new Snaps();
	readonly #lines: string[] = [];
	readonly #uuids: string[] = [];
	readonly #sprites: EffectPlan['sprites'] = [];
	readonly #java: boolean;
	/** The game draws both sides of every entity face, so one painted side is enough and two would fight. */
	readonly #oneSided: boolean;
	/** Every drawing without thickness, in the model: a point and the way it faces. */
	readonly #flat: { at: Vec3; out: Vec3 }[] = [];
	#yaw: number | undefined;

	constructor(snapshot: Snapshot, input: Input) {
		this.#snapshot = snapshot;
		this.#input = input;
		this.#draft = new Draft(snapshot);
		this.#limits = limitsOf(snapshot);
		this.#colors = new Colors(snapshot.meta.palette);
		this.#java = snapshot.project.format === 'java_block';
		this.#oneSided = snapshot.project.boxUv && !snapshot.project.optionalBoxUv;
	}

	run(): EffectPlan {
		const { effects, label } = this.#input;
		const names = new Set(effects.map(({ name }) => name));
		if (names.size < effects.length) throw new ToolError('BAD_INPUT', 'Two effects have the same name.');
		const freed = this.#clear(effects), before = notesOf(this.#snapshot), main = this.#java ? undefined : this.#main();
		// One texture for everything means one rhythm for everything.
		const busy = main && (main.frames > 1 || Object.keys(before).some((name) => !names.has(name)));
		const pace = ({ kind, frames, frametime }: EffectInput) => ({ frames: frames ?? (burns(kind) ? 16 : 8), frametime: frametime ?? (kind === 'electric' || burns(kind) ? 2 : 3) });
		const common = main && (busy ? { frames: main.frames, frametime: main.frametime } : pace(effects[0]));
		const notes: Record<string, EffectNote> = Object.fromEntries(Object.entries(before).filter(([name]) => !names.has(name) && this.#draft.cubes.some((cube) => partOf(name).test(cube.name))));
		const made = effects.map((effect, i): Made => {
			const { frames, frametime } = common ?? pace(effect), glow = effect.glow ?? effect.kind !== 'smoke';
			for (const key of ['frames', 'frametime'] as const) if (common && effect[key] && effect[key] !== common[key]) this.#snaps.note(effect.name, key, effect[key], common[key]);
			notes[effect.name] = { kind: effect.kind, frames, frametime, glow };
			return { effect, glow, frames, frametime, skins: this.#skins(effect, i, frames, frametime, main?.fine ?? this.#density(effect)) };
		});
		if (this.#oneSided && new Set(Object.values(notes).map(({ glow }) => glow)).size > 1) throw new ToolError('TARGET_LIMIT', 'On an entity of the game itself one layer plays all effects of a model, so either all of them glow or none.', 'Give them the same glow, or use a GeckoLib target.');
		const { strips, size } = main ? this.#onMain(main, made, freed) : { strips: made.map((one) => this.#own(one, notes[one.effect.name])), size: undefined };
		const change = this.#draft.change(label);
		return {
			scene: { label, basis: change.basis, create: change.create, update: change.update, remove: change.remove, strips, notes, ...(size ? { size } : {}) },
			snaps: this.#snaps, lines: this.#lines, uuids: this.#uuids, sprites: this.#sprites, yaw: this.#yaw ?? 0, notes,
		};
	}

	/** Earlier parts of the effects that are drawn again. */
	#clear(effects: readonly EffectInput[]): Set<string> {
		const freed = new Set<string>();
		for (const { name } of effects) for (const cube of this.#draft.cubes.filter((cube) => partOf(name).test(cube.name))) {
			if (!this.#input.replace) throw new ToolError('BAD_INPUT', `There already is ${this.#draft.ref(cube)}.`, 'Pass replace: true to draw the effect again, or choose another name.');
			freed.add(cube.uuid);
			this.#draft.remove(cube);
		}
		const bones = boneTransforms(this.#snapshot);
		for (const cube of this.#snapshot.cubes) {
			const axis = cube.from.findIndex((v, i) => cube.to[i] === v);
			if (axis < 0 || cube.inflate || freed.has(cube.uuid)) continue;
			const turn = cubeTransform(this.#snapshot, cube, bones);
			this.#flat.push({ at: apply(turn, cube.from), out: turnVector(turn, [0, 1, 2].map((i) => Number(i === axis)) as Vec3) });
		}
		return freed;
	}
	#main(): Main {
		if (!this.#snapshot.textures.length) throw new ToolError('BAD_INPUT', 'The model has no texture yet, and in this format an effect lies on the same one.', 'Paint the model first, effects come last.');
		const texture = mainTexture(this.#snapshot), fine = texture.width / texture.uvWidth;
		if (!Number.isInteger(fine)) throw new ToolError('BAD_INPUT', `${texture.ref} has ${fine} pixels per model pixel, so nothing can be drawn pixel by pixel on it.`);
		const own = Object.values(notesOf(this.#snapshot))[0];
		return { texture, fine, frames: this.#oneSided ? (own?.frames ?? 1) : Math.max(1, Math.round(texture.height / texture.uvHeight / fine)), frametime: texture.frameTime ?? own?.frametime ?? 2 };
	}
	#density({ density }: EffectInput): number {
		const [first] = this.#snapshot.textures;
		return density ?? (first && first.width / first.uvWidth >= 2 ? 2 : 1);
	}

	/* ---------- planes ---------- */

	#skins(effect: EffectInput, index: number, frames: number, frametime: number, fine: number): Skin[] {
		const { name, kind, courses, at, strength, seed } = effect, wrong = (what: string, next?: string) => new ToolError('BAD_INPUT', `"${name}": ${what}`, next);
		if (courses && kind !== 'electric' && !burns(kind)) throw wrong('courses belong to electric, flame and aura.');
		if (courses && burns(kind) && effect.around) throw wrong('fire takes either around or courses.', 'around for the outline of parts, courses for a line of its own.');
		if (effect.around && at) throw wrong('give either around or at.');
		if (!effect.around && !courses && !at) throw wrong('nothing says where it is.', 'Pass around with the parts it plays on, or at and size.');
		if (at && courses) throw wrong('give either at or courses.');
		if (at && kind === 'aura') throw wrong('an aura needs a body.', 'Pass around.');
		if (at && kind === 'electric') throw wrong('a bolt needs a way.', 'Pass courses with its points, or around.');
		if (kind === 'slash' && !at) throw wrong('a slash stands by itself.', 'Pass at and size, best in a project of its own or with sprites.');
		if (effect.colors && effect.ramp) throw wrong('give either colors or ramp.');
		const bone = effect.bone ? this.#draft.bone(effect.bone) : undefined;
		const body = measure(this.#snapshot, effect.around, bone && this.#snapshot.bones.find(({ uuid }) => uuid === bone.uuid)!.ref);
		const room: Room = { limits: this.#limits, fine, order: this.#snapshot.project.eulerOrder };
		const reach = effect.reach ?? (!effect.around ? 4 : burns(kind) ? burnReach(body, kind) : ownReach(body)), most = effect.planes ?? (burns(kind) ? 8 : 6);
		const size = effect.size ?? (kind === 'slash' ? [32, 32] : [12, 16]) as Vec2;
		const flow = effect.flow ?? [0, 1, 0], strong = Math.hypot(...flow) || 1;
		const straight: Vec3 = turnBack(body, scale(flow, 1 / strong));

		let planes: Plane[];
		const lines = courses?.map(({ points, branches }) => ({ points: points as Vec3[], branches: branches ?? 2 })) ?? [];
		const own = new Map<Plane, typeof lines>();
		if (kind === 'slash') planes = [single(at!, size, body, room)];
		else if (at) planes = upright(at, size, body, effect.planes ? most : 2, room);
		else {
			planes = effect.around ? around(body, reach, kind === 'electric', most, room, burns(kind) ? { flow: straight, spread: Math.ceil(reach * SPREAD), lee: kind === 'aura' } : undefined) : [];
			if (lines.length) this.#courses(name, lines, body, burns(kind) ? Math.ceil(reach * SPREAD) : reach, planes, own, room);
			if (lines.length) planes = planes.filter((plane) => plane.role !== 'skin' || own.has(plane)).slice(0, Math.max(most, lines.length * 2));
		}

		const colors = effect.ramp ? this.#colors.ramp(effect.ramp).map(({ color }) => color) : (effect.colors ?? COLORS[kind]).map((color) => parseHex(color)!);
		const shades = burns(kind) ? spread(colors, HEATS.length) : [1, 2, 3].map((level) => colors[Math.round(((level - 1) / 2) * (colors.length - 1))]);
		const skins: Skin[] = [], roles: Plane['role'][] = [];
		let best: Picture | undefined, largest = 0;
		planes.forEach((plane, k) => {
			const { right, up } = FRAMES[plane.facing];
			const layers = animate(plane, {
				kind, strength, frames, seconds: (frames * frametime) / 20, reach: reach * fine, flow: [dot(straight, turnVector(plane.turn, right)), -dot(straight, turnVector(plane.turn, up))],
				courses: (own.get(plane) ?? []).map(({ points, branches }) => ({ branches, points: points.map((p): Vec2 => { const { x, y } = onPlane(plane, p); return [x, y]; }) })),
				seed: `${name}/${index}/${seed}/${k}`,
			});
			const cut = crop(layers, plane);
			if (!cut) return;
			const picture = colored(layers, plane, cut, shades), painted = picture.data.length;
			if (painted > largest) [best, largest] = [picture, painted];
			const box = boxOf(plane, [cut[0], cut[2]], [cut[1], cut[3]]), away = scale(FRAMES[plane.facing].out, this.#free(plane, body));
			const rotation = cubeAngles(`${name}_${k + 1}`, plane.rotation, this.#limits, true);
			const cube = this.#draft.insert(this.#draft.newCube({
				name: `${name}_${skins.length + 1}`, parent: body.bone && this.#snapshot.bones.find(({ ref }) => ref === body.bone)!.uuid,
				from: tidy(box.from.map((v, i) => v + away[i]) as Vec3), to: tidy(box.to.map((v, i) => v + away[i]) as Vec3), rotation, origin: tidy(plane.at), shade: !this.#java, boxUv: this.#oneSided,
			}));
			this.#uuids.push(cube.uuid);
			const faces: Skin['faces'] = { [plane.facing]: picture };
			if (!this.#oneSided) faces[OPPOSITE[plane.facing]] = flip(picture, BEHIND[plane.facing]);
			skins.push({ cube, faces });
			roles.push(plane.role);
			this.#yaw ??= YAW[plane.facing];
		});
		if (!skins.length) throw wrong('there was no room to draw anything.', 'Give it more reach, or name other parts.');
		if (best) this.#sprites.push({ name, picture: best });
		const count = (role: Plane['role']) => roles.filter((r) => r === role).length, words = { rim: 'through the middle, drawn outside the outline', skin: 'close over the surface', spine: 'across, for the view from the edge', lean: 'held at the edges, leaning to both sides', free: 'standing free' };
		this.#lines.push(`${name}: ${skins.length} plane${skins.length > 1 ? 's' : ''} (${(['rim', 'skin', 'spine', 'lean', 'free'] as const).filter(count).map((role) => `${count(role)} ${words[role]}`).join(', ')}), ${frames} frames, reaches ${reach} px.`);
		if (burns(kind) && effect.around && reach * fine < 8) this.#lines.push(`${name}: flames of ${reach * fine} pixels are coarse. ${this.#java ? 'density 2' : 'A texture created with density 2'} or more reach gives them points.`);
		const lost = Math.max(...planes.filter(({ role }) => role !== 'skin').map((plane) => plane.lost), 0);
		if (lost > 1) this.#lines.push(`${name}: the format allows nothing beyond ${this.#limits.bounds!.min[0]}..${this.#limits.bounds!.max[0]}, so up to ${lost} px of it are cut off at the border. Keep the model that far away from it: build it smaller and enlarge it with bb_display.`);
		return skins;
	}

	/** How far it has to step aside so that it does not share a plane with another drawing, which would flicker. */
	#free(plane: Plane, { world }: Body): number {
		const out = turnVector(world, normalOf(plane)), here = dot(apply(world, plane.at), out);
		for (let i = 0; ; i++) {
			// In front, behind, further in front, ...
			const by = Math.ceil(i / 2) * (i % 2 ? 0.1 : -0.1) || 0;
			if (i < 20 && this.#flat.some((other) => Math.abs(dot(other.out, out)) > 0.999 && Math.abs(dot(other.at, out) - here - by) < 0.05)) continue;
			this.#flat.push({ at: add(apply(world, plane.at), scale(out, by)), out });
			return by;
		}
	}

	/** Which plane shows which bolt. Those that no plane lies near get a pair of their own. */
	#courses(name: string, lines: { points: Vec3[]; branches: number }[], body: Body, reach: number, planes: Plane[], own: Map<Plane, typeof lines>, room: Room): void {
		for (const line of lines) {
			const near = planes.filter((plane) => {
				if (plane.role !== 'skin') return false;
				const seen = line.points.map((p) => onPlane(plane, p)), off = seen.reduce((sum, p) => sum + p.off, 0) / seen.length, thick = Math.abs(dot(normalOf(plane), body.max.map((v, i) => v - body.min[i]) as Vec3));
				// From just above the surface to the middle of the body: then the other side shows it too.
				return off < 2.5 && off > -thick / 2 - 1.5 && seen.every(({ x, y }) => x > -2 && y > -2 && x < plane.w + 2 && y < plane.h + 2);
			});
			if (near.length) {
				for (const plane of near) own.set(plane, [...(own.get(plane) ?? []), line]);
				continue;
			}
			const pair = along(line.points, reach, body, room), [a, b] = [line.points[0], line.points.at(-1)!];
			// A ring is flat. Across it there would only be a stroke.
			if (line.points.length > 3 && Math.hypot(...a.map((v, i) => v - b[i])) < 2) pair.planes.length = 1;
			for (const plane of pair.planes) own.set(plane, [line]);
			planes.push(...pair.planes);
			if (pair.off > 1.5) this.#lines.push(`${name}: this format has few angles, so it misses its points by up to ${Math.round(pair.off * 10) / 10} px.`);
		}
	}

	/* ---------- textures ---------- */

	/** Block and item models: a texture of its own, which alone moves and shines. */
	#own({ effect: { name }, frames, frametime, skins }: Made, note: EffectNote): Strip {
		const { textures, project: { uvWidth, uvHeight } } = this.#snapshot;
		const known = textures.find((texture) => bare(texture) === name);
		if (known && !this.#input.replace) throw new ToolError('BAD_INPUT', `There already is a texture called ${name}.`, 'Choose another name for the effect.');
		const uuid = (note.texture = known?.uuid ?? randomUUID());
		for (let width = 16; width <= 512; width *= 2) {
			const height = (width * uvHeight) / uvWidth;
			if (!Number.isInteger(height)) continue;
			const sheet = new Sheet([width, height], { width: 0, height: 0, used: new Uint8Array() });
			// The tallest first, or it takes a sheet of twice the size.
			const tall = ({ faces }: Skin) => Math.max(...Object.values(faces).map(({ h }) => h));
			if (![...skins].sort((a, b) => tall(b) - tall(a)).every((skin) => sheet.add(skin))) continue;
			for (const { cube, faces } of skins) for (const face of FACES) cube.faces[face] = { ...cube.faces[face], uv: faces[face] ? (cube.faces[face].uv.map((v) => (v * uvWidth) / width) as Vec4) : [0, 0, 0, 0], texture: faces[face] ? uuid : null, rotation: 0, cullface: '' };
			this.#lines.push(`Texture ${name}, ${width}x${height} with ${frames} frames.`);
			return { uuid, frames, frametime, patches: sheet.patches, ...(known ? { renew: { width, height } } : { create: { name, width, height } }) };
		}
		throw new ToolError('BAD_INPUT', `"${name}" does not fit on a 512x512 texture.`, 'Fewer planes, or density 1.');
	}

	/** Entities have one texture. The effect lies on it, with a mask that says what shines. */
	#onMain({ texture, fine }: Main, made: Made[], freed: Set<string>): { strips: Strip[]; size?: Vec2 } {
		const { project: { uvWidth, uvHeight, format }, textures } = this.#snapshot, [{ frames, frametime }] = made;
		const taken = occupied(this.#snapshot, texture, freed);
		const sizes = [[uvWidth, uvHeight] as Vec2, ...sizesFor(false).filter(([w, h]) => w >= uvWidth && h >= uvHeight && w * h > uvWidth * uvHeight)];
		for (const size of sizes) {
			const sheet = new Sheet(size, taken, fine), ends: number[] = [];
			if (!made.every(({ skins }) => { const fits = skins.every((skin) => sheet.add(skin)); ends.push(sheet.patches.length); return fits; })) continue;
			const uuid = texture.uuid, px = (patch: Patch): Patch => ({ ...patch, x: patch.x * fine, y: patch.y * fine });
			for (const { cube, faces } of made.flatMap(({ skins }) => skins)) for (const face of FACES) {
				cube.faces[face] = { ...cube.faces[face], texture: cube.boxUv || faces[face] ? uuid : null, rotation: 0, cullface: '' };
				if (!cube.boxUv && !faces[face]) cube.faces[face].uv = [0, 0, 0, 0];
			}
			const clear = taken.clear.map(({ x, y, w, h }): Patch => ({ x: x * fine, y: y * fine, w: w * fine, h: h * fine, rgba: Buffer.alloc(w * h * fine * fine * 4).toString('base64') }));
			const drawn = sheet.patches.map(px), shining = made.flatMap(({ glow }, i) => (glow ? drawn.slice(ends[i - 1] ?? 0, ends[i]) : []));
			const [width, height] = size.map((v) => v * fine), strips: Strip[] = [];
			const other = (name: string, patches: Patch[], count: number): void => {
				const known = textures.find((t) => bare(t) === name);
				if (known || patches.length > clear.length) strips.push({ uuid: known?.uuid ?? randomUUID(), frames: count, frametime, patches, ...(known ? {} : { create: { name, width, height } }) });
			};
			if (this.#oneSided) {
				// These textures cannot move in the game. The model shows the first frame, the layer plays the pictures.
				const still = (frame: number) => drawn.filter((patch) => patch.frame === frame).map(({ frame: _frame, ...patch }) => patch);
				strips.push({ uuid, frames: 1, patches: [...clear, ...still(0)] });
				for (let i = 0; i < frames; i++) other(`${bare(texture)}_fx_${i + 1}`, [...clear, ...still(i)], 1);
			} else {
				strips.push({ uuid, frames, frametime, patches: [...clear, ...drawn] });
				const mask = glowMasks(this.#snapshot).find(({ base }) => base === texture)?.mask;
				other(mask ? bare(mask) : `${bare(texture)}${MASK_SUFFIX[format] ?? '_emissive'}`, [...clear, ...shining], frames);
			}
			const grown = size[0] !== uvWidth || size[1] !== uvHeight;
			if (grown) this.#lines.push(`The texture grew from ${uvWidth}x${uvHeight} to ${size.join('x')}. Everything on it stayed where it was.`);
			return { strips, ...(grown ? { size } : {}) };
		}
		throw new ToolError('BAD_INPUT', 'The effect does not fit on a 512x512 texture.', 'Fewer planes or less reach.');
	}
}

interface Main {
	texture: Texture;
	fine: number;
	frames: number;
	frametime: number;
}
interface Made {
	effect: EffectInput;
	glow: boolean;
	frames: number;
	frametime: number;
	skins: Skin[];
}
const YAW: Partial<Record<FaceName, number>> = { north: 0, west: 90, south: 180, east: 270 };

/** A direction of the model as the bone that holds the effect sees it. */
const turnBack = ({ world: m }: Body, [x, y, z]: Vec3): Vec3 => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
/** Fire has more steps between its edge and its core than people name colours. */
function spread(colors: readonly Rgba[], count: number): Rgba[] {
	return Array.from({ length: count }, (_, i): Rgba => {
		const at = (i / (count - 1)) * (colors.length - 1), a = colors[Math.floor(at)], b = colors[Math.ceil(at)];
		return a.map((v, k) => Math.round(v + (b[k] - v) * (at % 1))) as unknown as Rgba;
	});
}
function ownReach({ min, max }: Body): number {
	const [, middle] = max.map((v, i) => v - min[i]).sort((a, b) => a - b);
	return Math.max(3, Math.min(8, Math.round(middle * 0.35)));
}
/** Flames are as high as half of what they burn on is wide, or nobody sees what they are. */
function burnReach({ min, max }: Body, kind: EffectKind): number {
	const [, middle] = max.map((v, i) => v - min[i]).sort((a, b) => a - b);
	return Math.max(5, Math.min(kind === 'aura' ? 10 : 14, Math.round(middle * 0.5)));
}
/** What is painted in any frame, out to whole model pixels: x1, y1, x2, y2. */
function crop(layers: readonly Uint8Array[], { w, h, fine }: Plane): Vec4 | null {
	let [x1, y1, x2, y2] = [w, h, -1, -1];
	for (const data of layers) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[y * w + x]) [x1, y1, x2, y2] = [Math.min(x1, x), Math.min(y1, y), Math.max(x2, x), Math.max(y2, y)];
	return x2 < 0 ? null : [Math.floor(x1 / fine) * fine, Math.floor(y1 / fine) * fine, (Math.floor(x2 / fine) + 1) * fine, (Math.floor(y2 / fine) + 1) * fine];
}
function colored(layers: readonly Uint8Array[], plane: Plane, [x1, y1, x2, y2]: Vec4, shades: readonly Rgba[]): Picture {
	const [w, h] = [x2 - x1, y2 - y1];
	const [data, ...more] = layers.map((layer) => {
		const out = new Uint8Array(w * h * 4);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const level = layer[(y1 + y) * plane.w + x1 + x];
			if (level) out.set(shades[level - 1], (y * w + x) * 4);
		}
		return out;
	});
	return { w, h, data, more };
}
