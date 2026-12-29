import { resolveRef, ToolError, type MotionFrame, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { Attachment, ToolContext } from '../../core/api.ts';
import { direction, fit, lookFrom, VIEWS, type Camera, type Direction, type ViewName } from './camera.ts';
import { encodePng, type Image } from './image.ts';
import { boundsOf, boxPoints, buildScene, scenePoints, type Bounds, type Mesh, type Part, type Scene } from './scene.ts';

/** The model at one revision, with everything that is needed to draw it. */
export interface Take {
	snapshot: Snapshot;
	meshes: Mesh[];
}

/** What this session has been told already. */
interface Told {
	light?: boolean;
	gif?: boolean;
	/** Per project: parts and faces without paint. */
	bare: Map<string, Set<string>>;
}
export function toldOf({ session }: ToolContext): Told {
	const told = (session.data.get('vision') as Told | undefined) ?? { bare: new Map() };
	session.data.set('vision', told);
	return told;
}

const SURFACES = ['mesh', 'texture_mesh', 'billboard'];

export async function current(ctx: ToolContext, motion?: Ref[]): Promise<Take> {
	const snapshot = await ctx.snapshot({ pixels: true, ...(motion ? { motion } : {}) });
	const meshes = snapshot.others.some((node) => SURFACES.includes(node.type)) ? (await ctx.call<{ meshes: Mesh[] }>('vision.meshes')).value.meshes : [];
	return { snapshot, meshes };
}

export async function recall(ctx: ToolContext, rev: number): Promise<Take> {
	const { value, files } = await ctx.call<{ snapshot: Snapshot; meshes: Mesh[] }>('vision.recall', { rev });
	const { snapshot, meshes } = value;
	snapshot.pixels = Object.fromEntries(snapshot.textures.map((texture, i) => [texture.ref, files[i].data]));
	return { snapshot, meshes };
}

/** What the user has in front of them. */
export interface Desk {
	camera: { eye: Vec3; right: Vec3; up: Vec3; back: Vec3; width: number; height: number; tall?: number; fov?: number; zoom?: number };
	selected: Ref[];
	pose?: { animation: Ref; tick: number };
}
export const deskOf = async (ctx: ToolContext) => (await ctx.call<Desk>('vision.desk')).value;

export const VIEW_HELP =
	`Names: ${Object.keys(VIEWS).join(', ')}; player (from the eyes of a player standing 3 blocks away), user (what the user sees right now); or "yaw/pitch" in degrees such as "120/30" (yaw 0 = front, 90 = the model's own left)`;

export interface Request {
	name: string;
	direction(bounds: Bounds): Direction;
	/** The user's own view keeps its framing. */
	fixed?: Desk['camera'];
}

export function parseViews(names: readonly string[], desk?: Desk): Request[] {
	return names.map((name): Request => {
		if (name in VIEWS) {
			const [yaw, pitch] = VIEWS[name as ViewName];
			return { name, direction: () => direction(name, yaw, pitch) };
		}
		if (name === 'player') return { name, direction: (bounds) => fromEyes(name, bounds, 48, 35) };
		if (name === 'user') {
			const { camera } = desk!;
			const forward = camera.back.map((v) => -v) as Vec3;
			const at = { name, right: camera.right, up: camera.up, forward, straight: false };
			return { name, fixed: camera, direction: () => (camera.fov === undefined ? at : { ...at, eye: camera.eye }) };
		}
		const angles = /^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(name);
		if (!angles || Math.abs(Number(angles[2])) > 90) throw new ToolError('BAD_INPUT', `There is no view "${name}".`, `${VIEW_HELP}.`);
		const [yaw, pitch] = [Number(angles[1]), Number(angles[2])];
		return { name, direction: () => direction(captionOf(yaw, pitch), yaw, pitch) };
	});
}
/** What an angle means, for somebody who looks at the picture: 25/30 is "front +25° to left, 30° above". */
export function captionOf(yaw: number, pitch: number): string {
	const sides = ['front', 'left', 'back', 'right'];
	const turn = ((yaw % 360) + 360) % 360, near = Math.round(turn / 90), off = turn - near * 90;
	const side = `${sides[near % 4]}${off ? ` +${num(Math.abs(off))}\u00b0 to ${sides[(near + Math.sign(off) + 4) % 4]}` : ''}`;
	return `${side}${pitch ? `, ${num(Math.abs(pitch))}\u00b0 ${pitch > 0 ? 'above' : 'below'}` : ''}`;
}
export const EYE_HEIGHT = 1.62 * 16;
/** From a standing player's eyes, `distance` px in front of the nearest side. */
export function fromEyes(name: string, bounds: Bounds, distance: number, yaw: number): Direction {
	const middle = center(bounds);
	const a = (yaw * Math.PI) / 180;
	const reach = distance + Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]) / 2;
	return lookFrom(name, [middle[0] - Math.sin(a) * reach, EYE_HEIGHT, middle[2] - Math.cos(a) * reach], middle);
}
export const center = ({ min, max }: Bounds) => min.map((v, i) => (v + max[i]) / 2) as Vec3;

/** Every part a list of handles stands for. A bone stands for everything inside it. */
export function partsOf(snapshot: Snapshot, refs: readonly string[], desk?: Desk): { ref: Ref; covers: (part: Part) => boolean }[] {
	const nodes = [...snapshot.bones, ...snapshot.cubes, ...snapshot.others];
	const matching = (pattern: string): string[] => {
		const test = new RegExp(`^${pattern.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
		const hits = nodes.filter(({ name }) => test.test(name)).map(({ ref }) => ref);
		if (!hits.length) throw new ToolError('NOT_FOUND', `No part matches "${pattern}".`, 'Call bb_context for the current handles.');
		return hits;
	};
	return refs.flatMap((ref) => (ref === 'selection' ? selection(desk!) : ref.includes('*') ? matching(ref) : [ref])).map((wanted) => {
		// A leg bone usually holds a leg cube of the same name. The bone covers both.
		const named = snapshot.bones.filter((bone) => bone.name === wanted);
		const { ref } = named.length === 1 ? named[0] : resolveRef(nodes, wanted, 'part');
		return { ref, covers: (part) => part.ref === ref || part.bones.includes(ref) };
	});
}
function selection(desk: Desk): Ref[] {
	if (!desk.selected.length) throw new ToolError('NOT_FOUND', 'The user has nothing selected.', 'Name the parts instead.');
	return desk.selected;
}

/** Pose of one animation at one tick, as Blockbench computes it. */
export async function poseAt(ctx: ToolContext, animation: string, tick: number): Promise<{ take: Take; frame: MotionFrame; ref: Ref }> {
	const take = await current(ctx);
	const clip = resolveRef(take.snapshot.animations, animation, 'animation');
	const { snapshot } = await current(ctx, [clip.ref]);
	const { frames } = snapshot.motion!.find((m) => m.animation === clip.ref) ?? snapshot.motion![0];
	const wanted = clip.loop === 'loop' && tick > clip.length && clip.length > 0 ? tick % clip.length : tick;
	const frame = frames.reduce((best, f) => (Math.abs(f.t - wanted) < Math.abs(best.t - wanted) ? f : best));
	return { take: { snapshot, meshes: take.meshes }, frame, ref: clip.ref };
}

export interface Framing {
	cameras: Camera[];
	/** Height of each cell. */
	heights: number[];
}
/**
 * One scale for all views. Cells of one row share a height that fits the model: empty paper costs as much as a picture.
 * `points` are what must be visible in each view. `whole`: every texture pixel gets the same whole number of picture pixels.
 */
export function frameSheet(directions: Direction[], points: (index: number) => Iterable<Vec3>, width: number, columns: number, square = false, whole = true): Framing {
	const margin = Math.max(8, Math.min(32, Math.round(width * 0.07)));
	const fitted = fit(directions.map((d, i) => ({ direction: d, points: [...points(i)] })), width, width, margin, whole);
	const heights: number[] = [];
	for (let row = 0; row < fitted.length; row += columns) {
		const tall = Math.max(...fitted.slice(row, row + columns).map((camera) => camera.tall));
		const height = square ? width : Math.min(width, Math.max(Math.round(width * 0.4), Math.ceil(tall) + 2 * margin));
		for (let i = row; i < Math.min(row + columns, fitted.length); i++) heights.push(height);
	}
	return { heights, cameras: fitted.map(({ tall: _tall, ...camera }, i) => ({ ...camera, cy: camera.cy - Math.round((width - heights[i]) / 2) })) };
}

/** The user's camera, scaled to a picture of the given width. */
export function userCamera(
	at: Direction, desk: Desk['camera'], width: number,
	height = Math.round(Math.min(width, Math.max(width * 0.4, (width * desk.height) / desk.width))),
): { camera: Camera; height: number } {
	if (desk.fov !== undefined) return { height, camera: { ...at, scale: (height / 2 / Math.tan((desk.fov * Math.PI) / 360)) * (desk.zoom ?? 1), cx: width / 2, cy: height / 2 } };
	const scale = height / desk.tall!;
	const along = (axis: Vec3) => axis.reduce((sum, v, i) => sum + v * desk.eye[i], 0);
	return { height, camera: { ...at, scale, cx: width / 2 - along(at.right) * scale, cy: height / 2 + along(at.up) * scale } };
}

export function boundsOrThrow(...scenes: Scene[]): Bounds {
	const bounds = boundsOf(scenePoints(...scenes));
	if (!bounds) {
		const hidden = scenes[0].hidden.length;
		if (!hidden && scenes[0].parts.some(({ kind }) => kind === 'cube')) throw new ToolError('NOT_FOUND', 'Nothing to show: every face of these parts is switched off.', 'Switch faces on again with bb_uv, action set, enabled true.');
		throw new ToolError('NOT_FOUND', hidden ? `Nothing to show: all ${hidden} parts are hidden in Blockbench.` : 'Nothing to show: the model has no visible part with a surface.', hidden ? 'The user switched them off with the eye icon. Ask before changing that.' : 'Build something first with bb_build.');
	}
	return bounds;
}
export const cornersOf = (bounds: Bounds) => boxPoints(bounds);

export function png(image: Image, label: string): Attachment {
	return { mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label };
}

export function remember(ctx: ToolContext, take: { snapshot: Snapshot }, kind: 'sheet' | 'silhouette' | 'compare' | 'filmstrip', views: string[]): void {
	const { uuid } = ctx.project();
	const { epoch, rev } = take.snapshot;
	ctx.session.looks.push({ project: uuid, epoch, rev, kind, views, at: Date.now() });
}

export const num = (value: number) => String(Math.round(value * 100) / 100 || 0);
export function measure(bounds: Bounds): string {
	const [x, y, z] = bounds.max.map((v, i) => num(v - bounds.min[i]));
	return `${x} wide x ${y} high x ${z} long px`;
}
export { buildScene };
