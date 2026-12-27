import {
	boxUvFaces, boxUvSize, FACES, faceToUv, makeRef, type Animation, type Bone, type Channel, type Cube, type FaceName, type Key, type Motion, type MotionFrame, type Snapshot, type TargetId, type Vec2, type Vec3,
} from '@bbmcp/contract';
import { bone, cube, id, model } from '@bbmcp/contract/fixtures';

/** One pixel of a face: column and row from its top left, seen from outside. Returns 0xRRGGBB, or -1 for a hole. */
export type Painter = (at: { x: number; y: number; w: number; h: number; cube: string; face: FaceName }) => number;
export interface PartSpec {
	name: string;
	bone?: string;
	from: Vec3;
	size: Vec3;
	rotation?: Vec3;
	inflate?: number;
	/** Shares the skin of another part. */
	skin?: string;
	extra?: Partial<Cube>;
}
export interface BoneSpec {
	name: string;
	parent?: string;
	pivot: Vec3;
	rotation?: Vec3;
}
export interface ClipSpec {
	name: string;
	length: number;
	loop?: Animation['loop'];
	/** `bone.channel` to `[tick, x, y, z]`. */
	tracks: Record<string, [number, number, number, number][]>;
	interp?: Key['interp'];
}
export interface ModelSpec {
	target: TargetId;
	bones?: BoneSpec[];
	parts: PartSpec[];
	paint?: Painter;
	clips?: ClipSpec[];
	texture?: number;
}

/** Builds a painted, animated snapshot without Blockbench. Keys are played back linearly. */
export function build(spec: ModelSpec): Snapshot {
	const java = spec.target.startsWith('java_block');
	const size = spec.texture ?? 64;
	const bones: Bone[] = (spec.bones ?? []).map((b, i) => bone(0xb00000 + i, b.name, { pivot: b.pivot, rotation: b.rotation ?? [0, 0, 0], index: i }));
	const boneRef = (name: string) => makeRef(name, id(0xb00000 + spec.bones!.findIndex((b) => b.name === name)));
	bones.forEach((b, i) => (b.parent = spec.bones![i].parent ? boneRef(spec.bones![i].parent!) : null));
	const texture = makeRef('skin.png', id(0xa00000));
	const shelf = { x: 0, y: 0, row: 0 };
	const take = ([w, h]: Vec2): Vec2 => {
		if (shelf.x + w > size) Object.assign(shelf, { x: 0, y: shelf.y + shelf.row, row: 0 });
		const at: Vec2 = [shelf.x, shelf.y];
		shelf.x += w;
		shelf.row = Math.max(shelf.row, h);
		if (shelf.y + h > size) throw new Error('The sample does not fit on its texture');
		return at;
	};
	const offsets = new Map<string, Vec2>();
	const cubes = spec.parts.map((part, i): Cube => {
		const to = part.from.map((v, k) => v + part.size[k]) as Vec3;
		const base = cube(0xc00000 + i, part.name, { from: part.from, to, origin: part.from.map((v, k) => (v + to[k]) / 2) as Vec3, rotation: part.rotation ?? [0, 0, 0], inflate: part.inflate ?? 0, parent: part.bone ? boneRef(part.bone) : null, boxUv: !java, index: i });
		const [x, y, z] = part.size.map((v) => Math.max(1, Math.round(v)));
		if (java) {
			for (const [face, w, h] of [['north', x, y], ['east', z, y], ['south', x, y], ['west', z, y], ['up', x, z], ['down', x, z]] as const) {
				const [u, v] = take([w, h]);
				base.faces[face] = { uv: [u, v, u + w, v + h], texture, rotation: 0, enabled: true };
			}
		} else {
			const offset = offsets.get(part.skin ?? '') ?? take(boxUvSize(part.size.map((v) => Math.ceil(v)) as Vec3));
			offsets.set(part.name, offset);
			base.uvOffset = offset;
			const rects = boxUvFaces(part.size, offset);
			for (const face of FACES) base.faces[face] = { uv: rects[face], texture, rotation: 0, enabled: true };
		}
		return Object.assign(base, part.extra);
	});
	const pixels = new Uint8Array(size * size * 4);
	const snapshot = model({
		bones, cubes, meta: { v: 1, target: spec.target },
		textures: spec.paint ? [{ kind: 'texture', ref: texture, uuid: id(0xa00000), name: 'skin.png', width: size, height: size, uvWidth: size, uvHeight: size, renderMode: 'default', hash: '1' }] : [],
		pixels: spec.paint ? { [texture]: pixels } : {},
		animations: (spec.clips ?? []).map((clip, i): Animation => ({
			kind: 'animation', ref: makeRef(clip.name, id(0xf00000 + i)), uuid: id(0xf00000 + i), name: clip.name, length: clip.length, loop: clip.loop ?? 'once',
			tracks: Object.entries(clip.tracks).map(([path, keys]) => {
				const [name, channel] = path.split('.') as [string, Channel];
				return { bone: boneRef(name), channel, keys: keys.map(([t, ...v]): Key => ({ t, v, interp: clip.interp ?? 'linear' })) };
			}),
		})),
	});
	Object.assign(snapshot.project, { format: java ? 'java_block' : 'geckolib_model', boxUv: !java, boneRig: !java, animated: !java, singleTexture: !java, uvWidth: size, uvHeight: size });
	if (spec.paint) paint(snapshot, spec.paint);
	snapshot.motion = snapshot.animations.map((clip) => play(snapshot, clip));
	return snapshot;
}
/** Paints every face again. Faces that share a skin are painted by the first cube. */
export function paint(snapshot: Snapshot, painter: Painter): Snapshot {
	const [texture] = snapshot.textures;
	const pixels = new Uint8Array(texture.width * texture.height * 4);
	const done = new Set<number>();
	for (const c of snapshot.cubes) for (const face of FACES) {
		const { uv, rotation } = c.faces[face];
		const w = Math.round(Math.abs(uv[2] - uv[0])), h = Math.round(Math.abs(uv[3] - uv[1]));
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const [u, v] = faceToUv({ uv, rotation }, (x + 0.5) / w, (y + 0.5) / h);
			const i = Math.floor(v) * texture.width + Math.floor(u);
			if (done.has(i) || u < 0 || v < 0 || u >= texture.width || v >= texture.height) continue;
			done.add(i);
			const rgb = painter({ x, y, w, h, cube: c.name, face });
			if (rgb >= 0) pixels.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4);
		}
	}
	snapshot.pixels = { [texture.ref]: pixels };
	texture.hash = pixels.reduce((h, v) => Math.imul(h ^ v, 0x01000193), 0x811c9dc5).toString(16);
	return snapshot;
}
export function play(snapshot: Snapshot, clip: Animation): Motion {
	const frames: MotionFrame[] = [];
	for (let t = 0; t <= clip.length; t++) {
		const frame: MotionFrame = { t, bones: {} };
		for (const b of snapshot.bones) {
			const tracks = clip.tracks.filter((track) => track.bone === b.ref);
			if (!tracks.length) continue;
			const parent = snapshot.bones.find((p) => p.ref === b.parent)?.pivot ?? [0, 0, 0];
			const pose = { position: b.pivot.map((v, i) => v - parent[i]) as Vec3, rotation: [...b.rotation] as Vec3, scale: [1, 1, 1] as Vec3 };
			for (const { channel, keys } of tracks) {
				const next = keys.findIndex((k) => k.t >= t);
				const b1 = next < 0 ? keys[keys.length - 1] : keys[next], a = next > 0 ? keys[next - 1] : b1;
				const k = b1.t === a.t ? 0 : (t - a.t) / (b1.t - a.t);
				const value = a.v.map((v, i) => Number(v) + (Number(b1.v[i]) - Number(v)) * k);
				if (channel === 'scale') pose.scale = value as Vec3;
				else pose[channel] = pose[channel].map((v, i) => v + value[i]) as Vec3;
			}
			frame.bones[b.ref] = pose;
		}
		frames.push(frame);
	}
	return { animation: clip.ref, step: 1, frames };
}

// ---- a toad and a lamp, made the way we want it ----

const MOSS = [0x1f3a3d, 0x2f5a41, 0x4c7a3e, 0x7a9a44, 0xb3b95a], BELLY = [0x7a5a4a, 0xa98a5e, 0xcdb67c, 0xe6d9a0], EYE = [0x8a3a1c, 0xd98f2b, 0xf3cf5a];
export const RAMPS = { MOSS, BELLY, EYE };
/** Places shades as patches with a shape: light from the top left, an interlocked shadow at the bottom, a few marks. */
export const byHand: Painter = ({ x, y, w, h, cube: name, face }) => {
	const ramp = /eye/.test(name) ? EYE : face === 'down' || /jaw/.test(name) ? BELLY : MOSS;
	const last = ramp.length - 1, base = Math.floor(last / 2);
	if (/eye/.test(name) && face === 'north') return x === 1 && y > 0 ? 0x2a1a22 : ramp[y === 0 ? last : base];
	if (w < 3 || h < 3) return ramp[y === 0 && x === 0 ? base + 1 : base];
	// Shadow with an uneven upper border, deeper on the right.
	const depth = 1 + Number((x + (face === 'east' ? 2 : 0)) % 5 > 2) + Number(x > w * 0.7);
	if (face !== 'up' && face !== 'down' && y >= h - Math.min(depth, h - 2)) return ramp[y === h - 1 && x > w / 2 ? 0 : base - 1];
	// Light along the top, broken where it turns away.
	if (y === 0 && x < w * 0.7 && x % 6 !== 4) return ramp[base + 1];
	if (x === 0 && y < h * 0.5) return ramp[base + 1];
	// Two or three warts per large face: a light cap with a dark foot.
	for (const [cx, cy] of [[3, 3], [w - 4, 2], [Math.floor(w / 2), h - 4]]) {
		if (w < 6 || h < 6 || /leg/.test(name)) break;
		if (y === cy && (x === cx || x === cx + 1)) return ramp[Math.min(last, base + 1 + Number(face === 'up'))];
		if (y === cy + 1 && (x === cx + 1 || x === cx + 2)) return ramp[base - 1];
	}
	return ramp[base];
};

export const toadSpec = (): ModelSpec => ({
	target: 'geckolib4.entity',
	bones: [
		{ name: 'root', pivot: [0, 0, 0] },
		{ name: 'body', parent: 'root', pivot: [0, 6, 2] },
		{ name: 'head', parent: 'body', pivot: [0, 8, -4] },
		{ name: 'jaw', parent: 'head', pivot: [0, 6, -4] },
		{ name: 'left_front_leg', parent: 'body', pivot: [-5, 5, -2] },
		{ name: 'right_front_leg', parent: 'body', pivot: [5, 5, -2] },
		{ name: 'left_back_leg', parent: 'root', pivot: [-5, 5, 6] },
		{ name: 'right_back_leg', parent: 'root', pivot: [5, 5, 6] },
		{ name: 'tail', parent: 'body', pivot: [0, 7, 8] },
	],
	parts: [
		{ name: 'torso', bone: 'body', from: [-5, 3, -4], size: [10, 7, 12] },
		{ name: 'skull', bone: 'head', from: [-4, 6, -10], size: [8, 5, 7] },
		{ name: 'jaw', bone: 'jaw', from: [-4, 4, -10], size: [8, 2, 6] },
		{ name: 'left_eye', bone: 'head', from: [-5, 10, -9], size: [3, 3, 3] },
		{ name: 'right_eye', bone: 'head', from: [2, 10, -9], size: [3, 3, 3] },
		{ name: 'left_front_leg', bone: 'left_front_leg', from: [-7, 0, -3], size: [3, 6, 3] },
		{ name: 'right_front_leg', bone: 'right_front_leg', from: [4, 0, -3], size: [3, 6, 3], skin: 'left_front_leg' },
		{ name: 'left_back_leg', bone: 'left_back_leg', from: [-8, 0, 3], size: [4, 5, 6] },
		{ name: 'right_back_leg', bone: 'right_back_leg', from: [4, 0, 3], size: [4, 5, 6], skin: 'left_back_leg' },
		{ name: 'tail', bone: 'tail', from: [-1, 5, 7], size: [2, 3, 5] },
	],
	paint: byHand,
	clips: [
		{
			name: 'animation.toad.idle', length: 50, loop: 'loop',
			tracks: {
				'body.position': [[0, 0, 0, 0], [12, 0, 0.6, 0], [16, 0, 0.6, 0], [38, 0, 0, 0], [50, 0, 0, 0]],
				'head.rotation': [[0, 0, 0, 0], [15, -4, 0, 0], [20, -4, 0, 0], [42, 0, 0, 0], [50, 0, 0, 0]],
				'tail.rotation': [[0, 0, -5, 0], [19, 0, 7, 0], [31, 0, -2, 0], [50, 0, -5, 0]],
				'jaw.rotation': [[0, 0, 0, 0], [27, 0, 0, 0], [30, 6, 0, 0], [35, 0, 0, 0], [50, 0, 0, 0]],
			},
		},
		{
			// A foot that stands goes backwards; it is lifted on its way forward.
			name: 'animation.toad.walk', length: 24, loop: 'loop',
			tracks: {
				'left_front_leg.position': [[0, 0, 0, -2], [14, 0, 0, 2], [19, 0, 1.5, 0], [24, 0, 0, -2]],
				'right_back_leg.position': [[0, 0, 0, -1.4], [2, 0, 0, -2], [16, 0, 0, 2], [21, 0, 1.5, 0], [24, 0, 0, -1.4]],
				'right_front_leg.position': [[0, 0, 0, 1.4], [2, 0, 0, 2], [7, 0, 1.5, 0], [12, 0, 0, -2], [24, 0, 0, 1.4]],
				'left_back_leg.position': [[0, 0, 0, 0.8], [4, 0, 0, 2], [9, 0, 1.5, 0], [14, 0, 0, -2], [24, 0, 0, 0.8]],
				'tail.rotation': [[0, 0, 6, 0], [13, 0, -6, 0], [24, 0, 6, 0]],
			},
		},
		{
			name: 'animation.toad.bite', length: 20,
			tracks: {
				'head.rotation': [[0, 0, 0, 0], [6, 14, 0, 0], [8, -24, 0, 0], [10, -20, 0, 0], [18, 0, 0, 0]],
				'jaw.rotation': [[0, 0, 0, 0], [7, 32, 0, 0], [9, 0, 0, 0]],
				'body.rotation': [[0, 0, 0, 0], [5, 6, 0, 0], [9, -8, 0, 0], [20, 0, 0, 0]],
				'tail.rotation': [[0, 0, 0, 0], [8, -12, 0, 0], [12, 16, 0, 0], [20, 0, 0, 0]],
			},
		},
	],
});
export const toad = (): Snapshot => build(toadSpec());

const IRON = [0x23232f, 0x3b3f52, 0x62687c, 0x98a0ab], GLASS = [0xb0561f, 0xe39a35, 0xf6d774];
const lampPaint: Painter = ({ x, y, w, h, cube: name, face }) => {
	if (name !== 'cage' || face === 'up' || face === 'down') {
		if (h > 2 && y === h - 1) return IRON[x % 5 === 3 ? 1 : 0];
		return IRON[y === 0 && x < w - 2 ? 3 : x > w * 0.7 ? 1 : 2];
	}
	if (x === 0 || x === w - 1) return IRON[x === 0 ? 2 : 1];
	const flame = Math.abs(x - 3) + Math.max(0, 5 - y) * 0.7;
	return GLASS[flame < 1.6 ? 2 : flame < 3.2 ? 1 : 0];
};
export const lampSpec = (): ModelSpec => ({
	target: 'java_block.1_20_1',
	parts: [
		{ name: 'foot', from: [3, 0, 3], size: [10, 2, 10] },
		{ name: 'cage', from: [4, 2, 4], size: [8, 9, 8] },
		{ name: 'roof', from: [2, 11, 2], size: [12, 2, 12] },
		{ name: 'handle', from: [6, 13, 7], size: [4, 3, 2] },
	],
	paint: lampPaint,
});
export const lamp = (): Snapshot => build(lampSpec());

/** Deterministic noise, so that a failing test fails again. */
export function dice(seed = 7): () => number {
	let s = seed;
	return () => ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
}
export const shade = (rgb: number, k: number) => [16, 8, 0].reduce((out, bit) => out | (Math.min(255, Math.max(0, Math.round(((rgb >> bit) & 255) * k))) << bit), 0);
