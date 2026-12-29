import {
	boxUvFaces, FACES, makeRef, type Animation as Clip, type Bone, type Channel, type Cube as CubeData, type CubeFaceData, type DisplayValues, type FaceName,
	type Key, type KeyValue, type OtherNode, type Ref, type Snapshot, type Texture as Picture, type Vec2, type Vec3, type Vec4,
} from '@bbmcp/contract';
import { BBAnimation } from './globals.ts';
import { readMeta } from './meta.ts';

/** Seconds to ticks, without the noise of 0.05 not being a binary fraction. */
export const toTicks = (seconds: number) => Math.round(seconds * 20 * 1000) / 1000;
export const toSeconds = (ticks: number) => Math.round((ticks / 20) * 10000) / 10000;

const clean = (value: number) => {
	const rounded = Math.round(value * 1e5) / 1e5;
	return rounded === 0 ? 0 : rounded;
};
const v3 = (value: ArrayLike<number>): Vec3 => [clean(value[0]), clean(value[1]), clean(value[2])];

export function hashBytes(data: ArrayLike<number>): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i], 0x01000193);
	return (h >>> 0).toString(16).padStart(8, '0');
}
export function hashText(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
	return (h >>> 0).toString(16).padStart(8, '0');
}

/** Visible pixels. Colour under alpha 0 is cleared, because browsers do not keep it reliably. */
export function readPixels(texture: BB.Texture): Uint8Array {
	const { width, height } = texture.canvas;
	const { data } = texture.ctx.getImageData(0, 0, width, height);
	const out = new Uint8Array(data.buffer);
	for (let i = 3; i < out.length; i += 4) if (out[i] === 0) out[i - 3] = out[i - 2] = out[i - 1] = 0;
	return out;
}

export interface CaptureOptions {
	/** Keep the pixel buffers. Hashes are always computed. */
	pixels?: boolean;
	/** Reuse the hash and pixels of these textures instead of reading them again. */
	trusted?: (texture: BB.Texture) => { hash: string; pixels?: Uint8Array; layers?: Record<string, string | undefined> } | undefined;
}

function hashLayer(layer: any): string {
	const { width, height } = layer.canvas;
	return hashBytes(layer.ctx.getImageData(0, 0, width, height).data);
}

/** Item display values. A slot without values of its own is not written to the file, so it is left out. */
export function readDisplay(project: BB.Project): Record<string, DisplayValues> {
	const out: Record<string, DisplayValues> = {};
	for (const [id, slot] of Object.entries((project.display_settings ?? {}) as Record<string, any>)) {
		if (!slot?.export?.()) continue;
		out[id] = { rotation: v3(slot.rotation), translation: v3(slot.translation), scale: v3(slot.scale.map((v: number, i: number) => (slot.mirror[i] ? -v : v))) };
	}
	return out;
}

/** Reads the project the user interface currently holds. */
export function capture(epoch: string, rev: number, options: CaptureOptions = {}): Snapshot {
	const project = Project as BB.Project;
	const textureRef = new Map<string, Ref>(Texture.all.map((t) => [t.uuid, makeRef(t.name, t.uuid)]));
	const parentRef = (node: BB.Node): Ref | null => (node.parent && node.parent !== 'root' ? makeRef(node.parent.name, node.parent.uuid) : null);

	const bones: Bone[] = [];
	const cubes: CubeData[] = [];
	const others: OtherNode[] = [];
	const visit = (node: BB.Node, index: number) => {
		const base = { ref: makeRef(node.name, node.uuid), uuid: node.uuid, name: node.name, parent: parentRef(node), index, visible: node.visibility !== false };
		if (node instanceof (Group as any)) {
			const group = node as BB.Group;
			bones.push({ kind: 'bone', ...base, pivot: v3(group.origin), rotation: v3(group.rotation), export: group.export !== false });
			group.children.forEach(visit);
		} else if (node instanceof (Cube as any)) {
			cubes.push({ kind: 'cube', ...base, ...describeCube(node as BB.Cube, textureRef) });
		} else {
			const { uuid: _uuid, parent: _parent, selected: _selected, ...data } = node.getUndoCopy({});
			const other: OtherNode = { kind: 'other', type: node.type, ...base, hash: hashText(JSON.stringify(data)) };
			const position = node.position ?? node.origin;
			if (Array.isArray(position)) other.position = v3(position);
			if (Array.isArray(node.rotation)) other.rotation = v3(node.rotation);
			others.push(other);
		}
	};
	Outliner.root.forEach(visit);

	const pixels: Record<Ref, Uint8Array> = {};
	const textures = Texture.all.map((texture): Picture => {
		const ref = textureRef.get(texture.uuid)!;
		const known = options.trusted?.(texture);
		const data = known?.pixels ?? (known && !options.pixels ? undefined : readPixels(texture));
		if (data) pixels[ref] = data;
		const out: Picture = {
			kind: 'texture',
			ref,
			uuid: texture.uuid,
			name: texture.name,
			width: texture.canvas.width,
			height: texture.canvas.height,
			uvWidth: Format.per_texture_uv_size ? texture.uv_width : project.texture_width,
			uvHeight: Format.per_texture_uv_size ? texture.uv_height : project.texture_height,
			renderMode: texture.render_mode,
			hash: known?.hash ?? hashBytes(data!),
		};
		// Frames lie below each other, also when one is wider than high.
		if (texture.height * out.uvWidth > texture.width * out.uvHeight) {
			out.frameTime = texture.frame_time;
			const order = (texture.frameCount || 1) > 1 && texture.getAnimationFrameIndices();
			if (order) out.frameOrder = order;
			if (texture.frame_interpolate) out.frameInterpolate = true;
		}
		if (texture.layers_enabled) {
			out.layers = texture.layers.map((layer: any) => ({
				name: layer.name,
				uuid: layer.uuid,
				visible: layer.visible !== false,
				opacity: layer.opacity ?? 100,
				blend: layer.blend_mode ?? 'default',
				offset: [layer.offset[0], layer.offset[1]] as Vec2,
				size: [layer.canvas.width, layer.canvas.height] as Vec2,
				hash: known ? (known.layers?.[layer.uuid] ?? hashLayer(layer)) : hashLayer(layer),
			}));
		}
		return out;
	});

	const snapshot: Snapshot = {
		epoch,
		rev,
		project: {
			kind: 'project',
			ref: makeRef(project.name, project.uuid),
			uuid: project.uuid,
			name: project.name,
			format: Format.id,
			boxUv: !!project.box_uv,
			optionalBoxUv: !!Format.optional_box_uv,
			singleTexture: !!Format.single_texture,
			boneRig: !!Format.bone_rig,
			animated: !!Format.animation_mode,
			uvWidth: project.texture_width,
			uvHeight: project.texture_height,
			eulerOrder: Format.euler_order === 'XYZ' ? 'XYZ' : 'ZYX',
			saved: !!project.saved,
		},
		meta: readMeta(project),
		bones,
		cubes,
		others,
		textures,
		animations: BBAnimation.all.filter((a) => a.type === 'animation').map(describeAnimation),
	};
	if (Format.id === 'java_block') snapshot.project.javaBlockVersion = project.java_block_version;
	if (project.save_path) snapshot.project.savePath = project.save_path;
	if (Format.display_mode) {
		const display = readDisplay(project);
		if (Object.keys(display).length) snapshot.project.display = display;
	}
	if (options.pixels) snapshot.pixels = pixels;
	return snapshot;
}

function describeCube(cube: BB.Cube, textures: Map<string, Ref>) {
	const box = cube.box_uv ? boxUvFaces(cube.size() as Vec3, cube.uv_offset, cube.mirror_uv, !!Format.box_uv_float_size) : null;
	const faces = {} as Record<FaceName, CubeFaceData>;
	for (const name of FACES) {
		const face = cube.faces[name];
		const texture = face.texture === null ? null : (face.getTexture()?.uuid ?? null);
		const data: CubeFaceData = {
			uv: (box ? box[name] : face.uv.map(clean)) as Vec4,
			texture: texture ? (textures.get(texture) ?? null) : null,
			rotation: (box ? 0 : face.rotation || 0) as 0 | 90 | 180 | 270,
			enabled: face.texture !== null && face.enabled !== false,
		};
		if (face.cullface) data.cullface = face.cullface;
		if (face.tint >= 0) data.tint = face.tint;
		faces[name] = data;
	}
	return {
		from: v3(cube.from),
		to: v3(cube.to),
		origin: v3(cube.origin),
		rotation: v3(cube.rotation),
		inflate: clean(cube.inflate || 0),
		boxUv: !!cube.box_uv,
		uvOffset: [cube.uv_offset[0], cube.uv_offset[1]] as Vec2,
		mirrorUv: !!cube.mirror_uv,
		shade: cube.shade !== false,
		export: cube.export !== false,
		faces,
	};
}

const CHANNELS: Channel[] = ['rotation', 'position', 'scale'];
const keyValue = (value: unknown): KeyValue => {
	if (typeof value === 'number') return clean(value);
	const text = String(value ?? '').trim();
	if (text === '') return 0;
	const number = Number(text);
	return Number.isFinite(number) ? clean(number) : text;
};

function describeAnimation(animation: BB.Animation): Clip {
	const clip: Clip = {
		kind: 'animation',
		ref: makeRef(animation.name, animation.uuid),
		uuid: animation.uuid,
		name: animation.name,
		length: toTicks(animation.length),
		loop: animation.loop,
		tracks: [],
	};
	const effects: NonNullable<Clip['effects']> = [];
	for (const [id, animator] of Object.entries(animation.animators)) {
		if (id === 'effects') {
			for (const key of animator.keyframes) {
				effects.push({ t: toTicks(key.time), channel: key.channel, value: key.data_points.map((p) => p.effect || p.script || p.file || '').join('; ') });
			}
			continue;
		}
		const bone = makeRef(OutlinerNode.uuids[id]?.name ?? animator.name, id);
		for (const channel of CHANNELS) {
			const keys = ((animator[channel] ?? []) as BB.Keyframe[]).map(describeKey).sort((a, b) => a.t - b.t);
			// Previewing creates an empty track for every bone; those are noise.
			if (keys.length) clip.tracks.push({ bone, channel, keys });
		}
	}
	if (effects.length) clip.effects = effects.sort((a, b) => a.t - b.t);
	return clip;
}
function describeKey(key: BB.Keyframe): Key {
	const vector = (point: any) => [keyValue(point.x), keyValue(point.y), keyValue(point.z)] as Key['v'];
	const out: Key = { t: toTicks(key.time), v: vector(key.data_points[0]), interp: key.interpolation };
	if (key.data_points[1]) out.post = vector(key.data_points[1]);
	if (key.easing && key.easing !== 'linear') out.easing = key.easing;
	if (key.easingArgs?.length) out.easingArgs = [...key.easingArgs];
	if (key.interpolation === 'bezier') {
		out.handles = {
			left: { t: v3(key.bezier_left_time).map(toTicks) as Vec3, v: v3(key.bezier_left_value) },
			right: { t: v3(key.bezier_right_time).map(toTicks) as Vec3, v: v3(key.bezier_right_value) },
		};
	}
	return out;
}
