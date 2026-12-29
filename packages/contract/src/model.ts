import type { Ref } from './handles.ts';
import type { StageId } from './stages.ts';
import type { TargetId } from './targets.ts';

/**
 * Canonical picture of a project. Units: model pixels, degrees, ticks (20 per second).
 * Coordinates are Blockbench editor coordinates: absolute, y up, -z is the front (north). A creature looks north, so
 * its own LEFT side is -x and its right side is +x.
 * Export formats flip some axes; that is the exporter's business, never the caller's.
 */
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export const FACES = ['north', 'east', 'south', 'west', 'up', 'down'] as const;
export type FaceName = (typeof FACES)[number];

export interface Bone {
	kind: 'bone';
	ref: Ref;
	uuid: string;
	name: string;
	parent: Ref | null;
	/** Position among its siblings (bones, cubes and others share one list). */
	index: number;
	pivot: Vec3;
	rotation: Vec3;
	visible: boolean;
	export: boolean;
}

export interface CubeFaceData {
	/** Texture-space rectangle in UV units: x1, y1, x2, y2. x1 > x2 means mirrored. */
	uv: Vec4;
	texture: Ref | null;
	rotation: 0 | 90 | 180 | 270;
	/** false when the face is switched off or has no texture slot */
	enabled: boolean;
	cullface?: string;
	tint?: number;
}

export interface Cube {
	kind: 'cube';
	ref: Ref;
	uuid: string;
	name: string;
	parent: Ref | null;
	index: number;
	from: Vec3;
	to: Vec3;
	/** Pivot of the cube's own rotation. */
	origin: Vec3;
	rotation: Vec3;
	inflate: number;
	boxUv: boolean;
	uvOffset: Vec2;
	mirrorUv: boolean;
	shade: boolean;
	visible: boolean;
	export: boolean;
	/** For box UV cubes these are derived from uvOffset, size and mirrorUv. */
	faces: Record<FaceName, CubeFaceData>;
}

/** Locators, meshes, null objects and whatever else Blockbench has. Known, never edited blindly. */
export interface OtherNode {
	kind: 'other';
	type: string;
	ref: Ref;
	uuid: string;
	name: string;
	parent: Ref | null;
	index: number;
	position?: Vec3;
	rotation?: Vec3;
	visible: boolean;
	/** Changes whenever the element's data changes. */
	hash: string;
}

export interface TextureLayer {
	name: string;
	uuid: string;
	visible: boolean;
	opacity: number;
	blend: string;
	offset: Vec2;
	size: Vec2;
	/** Fingerprint of the layer's own pixels, hidden or covered ones included. */
	hash?: string;
}

export interface Texture {
	kind: 'texture';
	ref: Ref;
	uuid: string;
	name: string;
	/** Bitmap size in pixels. */
	width: number;
	height: number;
	/** UV space the bitmap is stretched over. */
	uvWidth: number;
	uvHeight: number;
	renderMode: string;
	frameTime?: number;
	/** Play order when it is not simply 0, 1, 2...: frame number, or frame number and ticks. */
	frameOrder?: (number | { index: number; time: number })[];
	/** Frames blend into each other. */
	frameInterpolate?: boolean;
	layers?: TextureLayer[];
	/** Fingerprint of the visible pixels. */
	hash: string;
}

export type Channel = 'rotation' | 'position' | 'scale';
/** A number, or a Molang expression as text. */
export type KeyValue = number | string;

export interface Key {
	/** Ticks. */
	t: number;
	v: [KeyValue, KeyValue, KeyValue];
	/** Set when the value jumps at this key: `v` is reached from the left, `post` continues to the right. */
	post?: [KeyValue, KeyValue, KeyValue];
	interp: 'linear' | 'catmullrom' | 'bezier' | 'step';
	/** GeckoLib easing INTO this key. */
	easing?: string;
	easingArgs?: number[];
	/** Bezier keys only: handle offsets from this key, ticks and value per axis. */
	handles?: { left: { t: Vec3; v: Vec3 }; right: { t: Vec3; v: Vec3 } };
}

export interface Track {
	bone: Ref;
	channel: Channel;
	keys: Key[];
}

export interface Animation {
	kind: 'animation';
	ref: Ref;
	uuid: string;
	name: string;
	/** Ticks. */
	length: number;
	loop: 'once' | 'loop' | 'hold';
	tracks: Track[];
	/** Sound, particle and timeline keys: tick, channel, value. */
	effects?: { t: number; channel: string; value: string }[];
}

/** One sampled pose per tick, evaluated by Blockbench itself (easing, splines and Molang included). */
export interface MotionFrame {
	t: number;
	/** Local animated transform per bone, rest pose included. Rotation in degrees. Bones at rest are left out. */
	bones: Record<Ref, { position: Vec3; rotation: Vec3; scale: Vec3 }>;
}
export interface Motion {
	animation: Ref;
	step: number;
	frames: MotionFrame[];
}

export interface Brief {
	idea: string;
	/** What it stands next to, e.g. "waist high on a player". */
	scale?: string;
	/** How much form the user wants: plain, standard, detailed, showpiece. */
	detail?: string;
	/** Texture pixels per model pixel. Missing means 1, as in Minecraft itself. */
	pixels?: number;
	shapes?: string[];
	focalPoint?: string;
	/** What the main parts are seen along their length, decided before building: a blade is flat, a club is a body. `part` is a name of bones or cubes. */
	forms?: { part: string; section: 'flat' | 'square' | 'round' | 'around' }[];
	asymmetry?: string;
	ramps?: string[];
	movement?: string;
	/** Agreed exceptions to budgets, e.g. { cubes: 40, floating: true }. */
	limits?: Record<string, number | boolean>;
	notes?: string;
}

export interface Waiver {
	rule: string;
	refs?: Ref[];
	reason: string;
	rev: number;
}

export interface Palette {
	ramps: { name: string; colors: string[] }[];
	locked: boolean;
}

/** Our own data, stored inside the .bbmodel so it survives a restart. */
export interface ProjectMeta {
	v: 1;
	target?: TargetId;
	stage?: StageId;
	brief?: Brief;
	waivers?: Waiver[];
	/** uuids of locked nodes, textures or animations. A locked bone locks everything inside it. */
	locks?: string[];
	palette?: Palette;
	/** Room for a feature's own data, keyed by feature id. */
	ext?: Record<string, unknown>;
}

export interface ProjectInfo {
	kind: 'project';
	ref: Ref;
	uuid: string;
	name: string;
	/** Blockbench format id. */
	format: string;
	boxUv: boolean;
	/** Whether single cubes may leave the project's UV mode. */
	optionalBoxUv: boolean;
	singleTexture: boolean;
	/** false: bones are plain folders, their pivot and rotation do nothing (java_block). */
	boneRig: boolean;
	animated: boolean;
	uvWidth: number;
	uvHeight: number;
	/** Euler order used by the format. */
	eulerOrder: 'XYZ' | 'ZYX';
	javaBlockVersion?: string;
	savePath?: string;
	saved: boolean;
	/** Item display values per slot, such as `gui`. Slots without values of their own are left out. */
	display?: Record<string, DisplayValues>;
}

export interface DisplayValues {
	rotation: Vec3;
	translation: Vec3;
	/** Negative: mirrored. */
	scale: Vec3;
}

export interface Snapshot {
	epoch: string;
	rev: number;
	project: ProjectInfo;
	meta: ProjectMeta;
	bones: Bone[];
	cubes: Cube[];
	others: OtherNode[];
	textures: Texture[];
	animations: Animation[];
	/** RGBA pixels per texture ref. Only when asked for. */
	pixels?: Record<Ref, Uint8Array>;
	/** Only when asked for. */
	motion?: Motion[];
}

export type ModelItem = Bone | Cube | OtherNode | Texture | Animation;
export type ItemKind = ModelItem['kind'] | 'project';

export function allItems(snapshot: Snapshot): ModelItem[] {
	return [...snapshot.bones, ...snapshot.cubes, ...snapshot.others, ...snapshot.textures, ...snapshot.animations];
}

export function emptyMeta(): ProjectMeta {
	return { v: 1 };
}
