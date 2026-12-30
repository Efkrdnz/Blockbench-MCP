import {
	boxUvFaces, FACES, makeRef, resolveRef, ToolError, type Attachment, type Cube, type FaceName, type Palette, type Snapshot, type Texture as Picture, type Vec2, type Vec3, type Vec4,
} from '@bbmcp/contract';
import { createTexture, defineFeature, defineMethod, type MethodContext } from '../../core/api.ts';
import { hasFraction, sharedIslands, uvProblems, type UvProblem } from './check.ts';
import { CLEAR, Colors, keyOf, parseHex, toHex, type Rgba } from './color.ts';
import { Form, type Edges, type Plot } from './form.ts';
import { applyOps, closeSeams, lightFace, readPixel, type Bitmap, type Maker, type PaintOp } from './ops.ts';
import { mirrorPairs, pack, projectedUv, type CubeUv } from './pack.ts';
import { sideSurface, type Reach, type Side } from './side.ts';
import { Run, runSurface } from './run.ts';
import { netPicture, palettePicture, surfacePicture } from './picture.ts';
import { facesBehind, faceSurface, ringSurface, sheetOf, sheetSurface, type Sheet, type Surface } from './surface.ts';
import { splitTarget, TARGETS_HELP } from './targets.ts';

const MASK = /_(glowmask|eyes|emissive)$/;
const bareName = (name: string) => name.replace(/\.(png|tga)$/i, '');

/* ---------- textures ---------- */

const liveTexture = (picture: Picture): BB.Texture => Texture.all.find((t) => t.uuid === picture.uuid)!;
const sheetFor = (picture: Picture): Sheet => sheetOf(picture, liveTexture(picture).frameCount || 1);

function pictureOf(snapshot: Snapshot, ref: string): Picture {
	const bare = snapshot.textures.filter((t) => bareName(t.name) === ref);
	return bare.length === 1 ? bare[0] : resolveRef(snapshot.textures, ref, 'texture');
}
/** In formats with one texture every face shows the selected one. Glow masks must never be painted by accident. */
function mainPicture(snapshot: Snapshot): Picture | undefined {
	const plain = snapshot.textures.filter((t) => !MASK.test(bareName(t.name)));
	const shown = (Texture as any).getDefault?.() as BB.Texture | undefined;
	return plain.find((t) => t.uuid === shown?.uuid) ?? plain[0] ?? snapshot.textures[0];
}
function noTexture(): ToolError {
	return new ToolError('NOT_FOUND', 'This project has no texture yet.', 'Lay out the UVs with bb_uv, then create one with bb_texture.');
}
const usesPicture = (snapshot: Snapshot, picture: Picture | undefined) => (cube: Cube, face: FaceName) =>
	cube.faces[face].enabled && (snapshot.project.singleTexture || !picture || cube.faces[face].texture === picture.ref);

/** The surface something is painted on: the texture itself or one of its layers. */
function surfaceOf(texture: BB.Texture, name?: string): any {
	if (!texture.layers_enabled) {
		if (name) throw new ToolError('NOT_FOUND', `${texture.name} has no layers.`, 'Add one with bb_texture, action layer.');
		return null;
	}
	const layers = texture.layers.filter((layer) => layer.ctx);
	if (!name) return texture.getActiveLayer();
	const hits = layers.filter((layer) => layer.uuid === name || layer.name === name);
	if (hits.length !== 1) throw new ToolError(hits.length ? 'AMBIGUOUS' : 'NOT_FOUND', `${hits.length || 'No'} layers are called "${name}".`, `Layers, bottom to top: ${layers.map((layer) => layer.name).join(', ')}.`);
	return hits[0];
}
function readBitmap(texture: BB.Texture, layer: any = null): Bitmap {
	const { width, height } = texture.canvas;
	const out: Bitmap = { width, height, data: new Uint8ClampedArray(width * height * 4) };
	const source = layer ?? texture;
	const [dx, dy] = layer ? layer.offset : [0, 0];
	const { data } = source.ctx.getImageData(-dx, -dy, width, height);
	for (let i = 0; i < data.length; i += 4) if (data[i + 3]) out.data.set(data.subarray(i, i + 4), i);
	return out;
}
/** Synchronous. The bitmap may have another size than the canvas had. */
function writeBitmap(texture: BB.Texture, bitmap: Bitmap, layer: any = null): void {
	const target = layer ?? texture;
	if (target.canvas.width !== bitmap.width || target.canvas.height !== bitmap.height) {
		target.canvas.width = bitmap.width;
		target.canvas.height = bitmap.height;
	}
	target.ctx.putImageData(new ImageData(bitmap.data as Uint8ClampedArray<ArrayBuffer>, bitmap.width, bitmap.height), 0, 0);
	if (layer) layer.offset = [0, 0];
}
function finishTexture(texture: BB.Texture, width = texture.canvas.width, height = texture.canvas.height): void {
	texture.width = width;
	texture.height = height;
	texture.keep_size = true;
	texture.updateChangesAfterEdit();
}
/** Runs `edit` on the texture, or on every one of its layers. */
function redraw(texture: BB.Texture, edit: (bitmap: Bitmap) => Bitmap): void {
	let size: Bitmap | undefined;
	const layers = texture.layers_enabled ? texture.layers.filter((layer) => layer.ctx) : [null];
	const drawn = layers.map((layer) => ({ layer, bitmap: edit(readBitmap(texture, layer)) }));
	for (const { layer, bitmap } of drawn) writeBitmap(texture, (size = bitmap), layer);
	if (size) finishTexture(texture, size.width, size.height);
}
const equalPixels = (a: Bitmap, b: Bitmap) => a.data.length === b.data.length && a.data.every((v, i) => v === b.data[i]);

/* ---------- parts ---------- */

interface Found {
	cube: Cube;
	/** `around` is the strip of all four sides. */
	face: FaceName | 'around';
	/** Named on its own, so it must exist. */
	exact: boolean;
}
const bonesNamed = (snapshot: Snapshot, name: string) => snapshot.bones.filter((bone) => bone.ref === name || bone.name.toLowerCase() === name.toLowerCase());
/** Everything that hangs in these bones, as deep as it goes. */
function cubesIn(snapshot: Snapshot, bones: readonly { ref: string }[]): Cube[] {
	const inside = new Set(bones.map(({ ref }) => ref));
	for (let size = 0; size !== inside.size; ) {
		size = inside.size;
		for (const bone of snapshot.bones) if (bone.parent && inside.has(bone.parent)) inside.add(bone.ref);
	}
	return snapshot.cubes.filter((cube) => cube.parent && inside.has(cube.parent));
}
/** `head.north`, `head.sides`, `leg*.all`, `head` … to faces. */
function findParts(snapshot: Snapshot, targets: readonly string[]): Found[] {
	const out: Found[] = [];
	for (const target of targets) {
		const { name, faces, exact } = splitTarget(target);
		let cubes: Cube[];
		const bones = name.includes('*') ? [] : bonesNamed(snapshot, name);
		if (bones.length && !snapshot.cubes.some((cube) => cube.name.toLowerCase() === name.toLowerCase() || cube.ref === name)) cubes = cubesIn(snapshot, bones);
		else if (name.includes('*')) {
			const pattern = new RegExp(`^${name.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
			cubes = snapshot.cubes.filter((cube) => pattern.test(cube.name) || pattern.test(cube.ref));
			if (!cubes.length) throw new ToolError('NOT_FOUND', `No cube matches "${name}".`, `Cubes: ${snapshot.cubes.slice(0, 30).map((cube) => cube.name).join(', ')}.`);
		} else cubes = [resolveRef(snapshot.cubes, name, 'cube')];
		for (const cube of cubes) for (const face of faces) out.push({ cube, face, exact: exact && cubes.length === 1 });
	}
	return out;
}

interface Scene {
	snapshot: Snapshot;
	picture: Picture;
	texture: BB.Texture;
	sheet: Sheet;
	frame: number;
	uses: (cube: Cube, face: FaceName) => boolean;
	surfaces(targets: readonly string[], side?: Side | 'along', edge?: Side, reach?: Reach): Surface[];
	plot(surface: Surface): Plot | undefined;
	form(): Form;
	face(cube: Cube, face: FaceName): Surface | null;
	/** Cubes named by any target so far. */
	cubes: Set<Cube>;
}
/** Decides which texture a call is about and turns target names into surfaces. */
function openScene(ctx: MethodContext, targets: readonly string[], options: { texture?: string; frame?: number }): Scene {
	const snapshot = ctx.snapshot();
	if (!snapshot.textures.length) throw noTexture();
	let picture: Picture | undefined;
	if (options.texture) picture = pictureOf(snapshot, options.texture);
	else if (snapshot.project.singleTexture || snapshot.textures.length === 1) picture = mainPicture(snapshot);
	else {
		const wanted = new Set(findParts(snapshot, targets.filter((t) => t !== 'texture')).flatMap(({ cube, face }) => (face === 'around' ? [cube.faces.north.texture] : [cube.faces[face].texture])).filter(Boolean));
		if (wanted.size === 1) picture = snapshot.textures.find((t) => wanted.has(t.ref));
		else throw new ToolError('AMBIGUOUS', wanted.size ? 'These faces show different textures.' : 'It is not clear which texture is meant.', `Pass texture: ${snapshot.textures.map((t) => t.ref).join(', ')}.`);
	}
	const texture = liveTexture(picture!);
	const sheet = sheetFor(picture!);
	const frame = (options.frame ?? 1) - 1;
	if (frame < 0 || frame >= sheet.frames) throw new ToolError('BAD_INPUT', `${picture!.ref} has ${sheet.frames} frame${sheet.frames > 1 ? 's' : ''}, not ${frame + 1}.`, 'Add frames with bb_texture, action animate.');
	const uses = usesPicture(snapshot, picture);
	const cubes = new Set<Cube>();
	const places = new Map<Surface, { cube: Cube; face: FaceName }>();
	const plots = new Map<Surface, Plot>(), pictures = new Map<string, Surface>();
	let shape: Form | undefined;
	const form = () => (shape ??= new Form(snapshot));
	const plot = (surface: Surface) => {
		const place = places.get(surface);
		if (place && !plots.has(surface)) plots.set(surface, form().plot(place.cube, place.face, surface.width, surface.height));
		return plots.get(surface);
	};
	return {
		snapshot, picture: picture!, texture, sheet, frame, uses, cubes, form,
		face(cube, face) {
			const surface = uses(cube, face) ? faceSurface(cube, face, sheet, frame) : null;
			if (surface) places.set(surface, { cube, face });
			return surface;
		},
		plot,
		surfaces(names, side, edge, reach) {
			if (side) {
				// A drawing takes dozens of steps on the same parts. Looking through the model once is enough.
				const key = JSON.stringify([side, edge, !!reach?.both, !!reach?.walls, names]), known = pictures.get(key);
				if (known) return [known];
				if (names.includes('texture')) throw new ToolError('BAD_INPUT', 'side needs cubes, not the flat texture.');
				const parts = this.surfaces(names.map((name) => `${splitTarget(name).name}.all`)).map((face) => ({ surface: face, plot: plot(face)! }));
				const surface = side === 'along' ? runSurface(new Run(form(), parts.map((part) => part.plot.cube), edge), parts, `${names.join(', ')} rolled out`) : sideSurface(side, parts, form(), reach);
				if (!surface) throw new ToolError('NOT_FOUND', `Nothing of ${names.join(', ')} can be seen from the ${side}.`);
				pictures.set(key, surface);
				return [surface];
			}
			const out: Surface[] = [];
			for (const name of names) {
				if (name === 'texture') {
					out.push(sheetSurface('texture', sheet, frame));
					continue;
				}
				for (const { cube, face, exact } of findParts(snapshot, [name])) {
					const parts: FaceName[] = face === 'around' ? ['north', 'east', 'south', 'west'] : [face];
					const shown = parts.every((part) => uses(cube, part));
					const surface = shown ? (face === 'around' ? ringSurface(cube, sheet, frame) : faceSurface(cube, face, sheet, frame)) : null;
					if (!surface) {
						if (!exact) continue;
						if (!shown) throw new ToolError('BAD_INPUT', `${cube.ref}.${face} does not show ${picture!.ref}.`, 'Assign the texture with bb_texture, action assign, or pass the texture this face uses.');
						throw new ToolError('BAD_INPUT', `${cube.ref}.${face} has no area to paint.`);
					}
					cubes.add(cube);
					if (face !== 'around') places.set(surface, { cube, face });
					out.push(surface);
				}
			}
			if (!out.length) throw new ToolError('NOT_FOUND', `Nothing to paint on ${names.join(', ')}.`, TARGETS_HELP);
			return out;
		},
	};
}

/* ---------- UV ---------- */

function lockedCubes(snapshot: Snapshot): Set<string> {
	const locks = new Set(snapshot.meta.locks ?? []);
	const out = new Set<string>();
	if (!locks.size) return out;
	const bones = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
	for (const cube of snapshot.cubes) {
		let locked = locks.has(cube.uuid);
		for (let bone = cube.parent ? bones.get(cube.parent) : undefined; bone && !locked; bone = bone.parent ? bones.get(bone.parent) : undefined) locked = locks.has(bone.uuid);
		if (locked) out.add(cube.uuid);
	}
	return out;
}
function withUv(cube: Cube, change: CubeUv): Cube {
	const faces = structuredClone(cube.faces);
	const offset = change.offset ?? cube.uvOffset, mirrorUv = change.mirror ?? cube.mirrorUv, boxUv = cube.boxUv && !change.perFace;
	if (boxUv) {
		const box = boxUvFaces(cube.to.map((v, i) => v - cube.from[i]) as Vec3, offset, mirrorUv, !!Format.box_uv_float_size);
		for (const face of FACES) faces[face].uv = box[face];
	} else for (const [face, uv] of Object.entries(change.faces ?? {})) faces[face as FaceName].uv = uv;
	return { ...cube, boxUv, uvOffset: offset, mirrorUv, faces };
}
function applyUv(cube: BB.Cube, change: CubeUv): void {
	if (change.perFace) cube.setUVMode(false);
	if (change.offset) cube.uv_offset = [...change.offset];
	if (change.mirror !== undefined) cube.mirror_uv = change.mirror;
	for (const [face, uv] of Object.entries(change.faces ?? {})) cube.faces[face as FaceName].uv = [...uv];
}

/** Takes the paint along when UVs move. `size` is the new UV space. `tidy` drops pixels that no face shows. */
function movePaint(snapshot: Snapshot, picture: Picture, changes: readonly CubeUv[], size: Vec2, copies: ReadonlySet<string>, tidy = false): void {
	const texture = liveTexture(picture);
	const before = sheetFor(picture);
	const scale = [before.width / before.uvWidth, before.height / before.frames / before.uvHeight];
	const after: Sheet = { width: Math.round(size[0] * scale[0]), height: Math.round(size[1] * scale[1]) * before.frames, uvWidth: size[0], uvHeight: size[1], frames: before.frames };
	const uses = usesPicture(snapshot, picture);
	const byUuid = new Map(snapshot.cubes.map((cube) => [cube.uuid, cube]));
	const moved = new Set(changes.map((change) => change.uuid));
	const resting = snapshot.cubes.filter((cube) => !moved.has(cube.uuid));
	redraw(texture, (source) => {
		const target: Bitmap = { width: after.width, height: after.height, data: new Uint8ClampedArray(after.width * after.height * 4) };
		const [frameBefore, frameAfter] = [before.height / before.frames, after.height / after.frames];
		for (let frame = 0; frame < before.frames; frame++) {
			const kept = facesBehind(resting, before, uses, frame);
			const left = new Set<number>();
			const jobs = changes.flatMap((change) => {
				const old = byUuid.get(change.uuid)!;
				const next = withUv(old, change);
				return FACES.filter((face) => uses(old, face)).map((face) => ({ from: faceSurface(old, face, before, frame), to: faceSurface(next, face, after, frame), copy: copies.has(change.uuid) }));
			});
			for (const { from } of jobs) if (from) for (let y = 0; y < from.height; y++) for (let x = 0; x < from.width; x++) left.add(from.at(x, y));
			// What belongs to no moved face stays where it is.
			for (let y = 0; y < Math.min(frameBefore, frameAfter); y++) {
				for (let x = 0; x < Math.min(before.width, after.width); x++) {
					const at = (y + frame * frameBefore) * before.width + x;
					if (tidy ? kept.has(at) : !left.has(at) || kept.has(at)) target.data.set(readPixel(source, at), ((y + frame * frameAfter) * after.width + x) * 4);
				}
			}
			for (const { from, to, copy } of jobs) {
				if (!from || !to || copy) continue;
				for (let y = 0; y < Math.min(from.height, to.height); y++) {
					for (let x = 0; x < Math.min(from.width, to.width); x++) {
						const at = to.at(x, y);
						if (at >= 0) target.data.set(readPixel(source, from.at(x, y)), at * 4);
					}
				}
			}
		}
		return target;
	});
}
const isPainted = (picture: Picture) => readBitmap(liveTexture(picture)).data.some((v, i) => i % 4 === 3 && v > 0);

interface UvItem {
	part: string;
	offset?: Vec2;
	uv?: Vec4;
	rotation?: 0 | 90 | 180 | 270;
	mirror?: boolean;
	boxUv?: boolean;
	enabled?: boolean;
}
interface UvParams {
	action: 'view' | 'pack' | 'project' | 'set';
	parts?: string[];
	texture?: string;
	size?: Vec2;
	share?: 'none' | 'mirrored' | 'current';
	groups?: string[][];
	movePaint?: boolean;
	items?: UvItem[];
}
export interface UvReport {
	size: Vec2;
	/** Bitmap pixels per UV unit. */
	scale: number;
	boxUv: boolean;
	free?: number;
	/** A smaller texture the same cubes would fit into. */
	smaller?: Vec2;
	cubes: { ref: string; boxUv: boolean; offset: Vec2; mirror: boolean; size: Vec3; faces: { face: FaceName; uv: Vec4; rotation: number; width: number; height: number }[] }[];
	shared: string[][];
	problems: UvProblem[];
	skipped?: string[];
	/** Cubes that pack took out of box UV, because their size is not whole. */
	perFace?: string[];
}
function report(snapshot: Snapshot, picture: Picture | undefined, only?: ReadonlySet<string>): UvReport {
	const { uvWidth, uvHeight } = picture ?? snapshot.project;
	const sheet: Sheet = picture ? sheetFor(picture) : { width: uvWidth, height: uvHeight, uvWidth, uvHeight, frames: 1 };
	const uses = usesPicture(snapshot, picture);
	return {
		size: [uvWidth, uvHeight],
		scale: sheet.width / uvWidth,
		boxUv: snapshot.project.boxUv,
		cubes: snapshot.cubes.filter((cube) => !only || only.has(cube.uuid)).map((cube) => ({
			ref: cube.ref, boxUv: cube.boxUv, offset: cube.uvOffset, mirror: cube.mirrorUv, size: cube.to.map((v, i) => Math.round((v - cube.from[i]) * 1000) / 1000) as Vec3,
			faces: FACES.filter((face) => uses(cube, face)).flatMap((face) => {
				const surface = faceSurface(cube, face, sheet);
				return surface ? [{ face, uv: cube.faces[face].uv, rotation: cube.faces[face].rotation, width: surface.width, height: surface.height }] : [];
			}),
		})),
		shared: sharedIslands(snapshot.cubes, uses).map((group) => group.map((cube) => cube.ref)),
		problems: uvProblems(snapshot.cubes, sheet, uses, snapshot.project.optionalBoxUv),
	};
}

function runUv(params: UvParams, ctx: MethodContext): UvReport {
	const before = ctx.snapshot();
	const several = !before.project.singleTexture && before.textures.length > 1;
	let picture = params.texture ? pictureOf(before, params.texture) : several ? undefined : mainPicture(before);
	if (params.action === 'view') return report(before, picture);
	if (!before.cubes.length) throw new ToolError('BAD_INPUT', 'The model has no cubes yet.', 'Build the shape first with bb_build.');
	const again = () => {
		const now = ctx.snapshot();
		return { now, picture: picture && now.textures.find((t) => t.uuid === picture!.uuid) };
	};

	if (params.action === 'set') {
		const items = params.items ?? [];
		if (!items.length) throw new ToolError('BAD_INPUT', 'set needs items.', 'Example: {"part":"head","offset":[0,16]} or {"part":"lid.up","uv":[0,0,8,8],"rotation":90}.');
		const work = items.map((item, index) => {
			const parts = findParts(before, [item.part]);
			const whole = !/\.(north|east|south|west|up|down|sides|all|around)$/.test(item.part);
			return { item, index, whole, cubes: [...new Set(parts.map((p) => p.cube))], faces: [...new Set(parts.flatMap((p) => (p.face === 'around' ? (['east', 'north', 'west', 'south'] as FaceName[]) : [p.face])))] };
		});
		for (const { item, index, whole, cubes } of work) {
			const complain = (message: string, next?: string) => new ToolError('BAD_INPUT', `Item ${index + 1} (${item.part}): ${message}`, next);
			if (item.boxUv !== undefined && !before.project.optionalBoxUv) throw complain('this format does not let single cubes change their UV mode.');
			for (const cube of cubes) {
				const box = item.boxUv ?? cube.boxUv;
				if (box && (item.uv || item.rotation !== undefined)) throw complain(`${cube.ref} uses box UV: its faces have fixed places.`, before.project.optionalBoxUv ? 'Move the whole cube with offset, or switch it with box_uv: false.' : 'Move the whole cube with offset.');
				if (!box && (item.offset || item.mirror !== undefined)) throw complain(`${cube.ref} has per-face UV: offset and mirror are for box UV cubes.`, 'Give uv for a face; swap x1 and x2 to mirror it.');
			}
			if (item.boxUv !== undefined && !whole) throw complain('box_uv applies to a whole cube, without a face.');
		}
		const changes: CubeUv[] = [];
		const uuids = new Set<string>();
		ctx.transact({ label: 'Set UV', textures: params.movePaint && picture ? [liveTexture(picture)] : [] }, () => {
			for (const { item, cubes, faces } of work) {
				for (const data of cubes) {
					const cube = ctx.cube(data.uuid);
					uuids.add(data.uuid);
					if (item.boxUv !== undefined) cube.setUVMode(item.boxUv);
					const change: CubeUv = { uuid: data.uuid };
					if (item.offset) change.offset = item.offset;
					if (item.mirror !== undefined) change.mirror = item.mirror;
					if (item.uv) change.faces = Object.fromEntries(faces.map((face) => [face, item.uv!]));
					if (params.movePaint && picture && item.boxUv === undefined) changes.push(change);
					applyUv(cube, change);
					for (const face of faces) {
						if (item.rotation !== undefined) cube.faces[face].rotation = item.rotation;
						if (item.enabled === false) cube.faces[face].texture = null;
						else if (item.enabled && cube.faces[face].texture === null) cube.faces[face].texture = picture?.uuid ?? false;
					}
				}
			}
			if (changes.length && picture) movePaint(before, picture, changes, [picture.uvWidth, picture.uvHeight], new Set());
		});
		const { now, picture: current } = again();
		return report(now, current, uuids);
	}

	if (several && !picture) {
		throw new ToolError('AMBIGUOUS', 'This model uses several textures. UVs are laid out one texture at a time.', `Pass texture: ${before.textures.map((t) => t.ref).join(', ')}.`);
	}
	const uses = several ? usesPicture(before, picture) : (cube: Cube, face: FaceName) => cube.faces[face].enabled;
	const locked = lockedCubes(before);
	const named = params.parts?.length ? new Set(findParts(before, params.parts).map((part) => part.cube)) : null;
	const chosen = named ? [...named] : before.cubes.filter((cube) => !locked.has(cube.uuid) && FACES.some((face) => uses(cube, face)));
	// Box UV rounds sizes, so a thin or slanted slice gets faces of no width. Such cubes are laid out face by face.
	const loosened = new Map(params.action === 'pack' && before.project.optionalBoxUv ? chosen.filter(hasFraction).map((cube) => [cube, { ...cube, boxUv: false }]) : []);
	const cubes = chosen.map((cube) => loosened.get(cube) ?? cube);
	if (!cubes.length) throw new ToolError('BAD_INPUT', 'No cube is left to lay out: all are locked or show no texture.');

	let size: Vec2, changes: CubeUv[], free: number | undefined, smaller: Vec2 | undefined;
	const copies = new Set<string>();
	if (params.action === 'project') {
		if (before.project.boxUv) throw new ToolError('TARGET_LIMIT', 'Projection is for block and item models with per-face UV.', 'Use pack for this format.');
		size = [before.project.uvWidth, before.project.uvHeight];
		changes = cubes.map((cube) => ({ uuid: cube.uuid, faces: Object.fromEntries(FACES.filter((face) => uses(cube, face)).map((face) => [face, projectedUv(cube, face, size[0] / 16)])) }));
	} else {
		const groups: { uuid: string; mirror: boolean }[][] = [];
		const middle = before.project.format === 'java_block' ? 8 : 0;
		const center = (cube: Cube) => (cube.from[0] + cube.to[0]) / 2 - middle;
		for (const names of params.groups ?? []) {
			const group = [...new Set(findParts(before, names).map((part) => loosened.get(part.cube) ?? part.cube))];
			const [first] = group;
			const same = group.every((cube) => cube.boxUv === first.boxUv && cube.to.every((v, i) => Math.abs(v - cube.from[i] - (first.to[i] - first.from[i])) < 0.01));
			if (!same) throw new ToolError('BAD_INPUT', `${group.map((cube) => cube.ref).join(', ')} cannot share an island: they differ in size.`);
			groups.push(group.map((cube) => ({ uuid: cube.uuid, mirror: center(cube) * center(first) < 0 })));
		}
		const wasBox = (cube: Cube) => before.cubes.some((old) => old.uuid === cube.uuid && old.boxUv);
		const grouped = new Set(groups.flat().map((entry) => entry.uuid));
		const loose = cubes.filter((cube) => !grouped.has(cube.uuid));
		if (params.share === 'mirrored') for (const [right, left] of mirrorPairs(loose, middle)) groups.push([{ uuid: right.uuid, mirror: false }, { uuid: left.uuid, mirror: true }]);
		if (params.share === 'current') for (const group of sharedIslands(loose, uses)) groups.push(group.map((cube) => ({ uuid: cube.uuid, mirror: wasBox(group[0]) && cube.mirrorUv !== group[0].mirrorUv })));
		for (const group of groups) for (const { uuid } of group.slice(1)) copies.add(uuid);
		const current: Vec2 = [before.project.uvWidth, before.project.uvHeight];
		const painted = before.textures.some(isPainted);
		if (several && params.size && (params.size[0] !== current[0] || params.size[1] !== current[1])) throw new ToolError('BAD_INPUT', `The UV space is ${current.join('x')} for all textures of this model and cannot change for one of them.`);
		const masked = (list: readonly Cube[]) => list.map((cube) => ({ ...cube, faces: Object.fromEntries(FACES.map((face) => [face, { ...cube.faces[face], enabled: uses(cube, face) }])) as Cube['faces'] }));
		const packed = pack({ cubes: masked(cubes), all: masked(before.cubes.map((cube) => loosened.get(cube) ?? cube)), groups, square: before.project.format === 'java_block', ...(params.size || several ? { size: params.size ?? current } : {}), ...(painted ? { prefer: current } : {}) });
		({ size, cubes: changes, free, smaller } = packed);
		const freed = new Set([...loosened.keys()].map((cube) => cube.uuid));
		changes = changes.map((change) => (freed.has(change.uuid) ? { ...change, perFace: true } : change));
	}

	const resized = size[0] !== before.project.uvWidth || size[1] !== before.project.uvHeight;
	const move = params.movePaint ?? params.action === 'pack';
	// Textures that share the layout, glow masks included, must follow it.
	const textures = before.textures.filter((t) => (several ? t.uuid === picture!.uuid : true)).filter((t) => resized || (move && isPainted(t)));
	ctx.transact({ label: params.action === 'pack' ? 'Pack UVs' : 'Project UVs', textures: textures.map(liveTexture) }, () => {
		for (const entry of textures) movePaint(before, entry, move ? changes : [], size, copies, move && params.action === 'pack' && !named && !several);
		for (const change of changes) applyUv(ctx.cube(change.uuid), change);
		if (resized) {
			[ctx.project.texture_width, ctx.project.texture_height] = size;
			if (Format.per_texture_uv_size) for (const texture of textures.map(liveTexture)) [texture.uv_width, texture.uv_height] = size;
		}
	});
	const { now, picture: current } = again();
	const out = report(now, current, new Set(cubes.map((cube) => cube.uuid)));
	if (free !== undefined) out.free = free;
	if (smaller && !several) out.smaller = smaller;
	if (loosened.size) out.perFace = [...loosened.keys()].map((cube) => cube.ref);
	if (!named && locked.size) out.skipped = before.cubes.filter((cube) => locked.has(cube.uuid)).map((cube) => cube.ref);
	return out;
}

/* ---------- painting and looking ---------- */

interface PaintParams {
	label: string;
	steps: PaintOp[];
	legend?: Record<string, string>;
	texture?: string;
	layer?: string;
	frame?: number;
	translucent?: boolean;
	show?: boolean;
	/** Put the light of the model on everything this call paints. */
	light?: Edges;
}
export interface PaintReport {
	texture: string;
	layer?: string;
	pixels: number;
	/** Faces that changed although no step named them. */
	alsoOn: string[];
	/** Colours of the whole texture. */
	colors: number;
	offPalette: string[];
	notes: string[];
	overlaps: string[];
}
function countColors(bitmap: Bitmap): Map<number, { color: Rgba; count: number }> {
	const out = new Map<number, { color: Rgba; count: number }>();
	for (let at = 0; at < bitmap.width * bitmap.height; at++) {
		const color = readPixel(bitmap, at);
		if (!color[3]) continue;
		const entry = out.get(keyOf(color));
		if (entry) entry.count++;
		else out.set(keyOf(color), { color, count: 1 });
	}
	return out;
}

/** A colour that left the palette since glows no more. */
const glowKey = (colors: Colors, token: string): number[] => {
	try {
		return [keyOf(colors.parse(token))];
	} catch {
		return [];
	}
};

/** Thin lines between overlapping parts, where a material step of this call left them. What a hand painted is never touched. */
function repairSeams(scene: ReturnType<typeof openScene>, snapshot: Snapshot, colors: Colors, bitmap: Bitmap, fresh: ReadonlyMap<number, Maker>): void {
	const laid = [...fresh].filter(([, maker]) => maker === 'ground' || maker === 'lit');
	if (!laid.length) return;
	const ground = new Set(laid.map(([at]) => at)), open = new Set<number>();
	const painted: Cube[] = [];
	for (const cube of snapshot.cubes) for (const face of FACES) {
		const surface = scene.face(cube, face);
		if (!surface) continue;
		const narrow = scene.form().sliver(scene.plot(surface)!);
		for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) {
			const at = surface.at(x, y);
			if (!ground.has(at)) continue;
			if (painted.at(-1) !== cube) painted.push(cube);
			// Pixels that a twin shows openly stay.
			if (!narrow(x, y)) open.add(at);
		}
	}
	for (const cube of painted) closeSeams(cube, { face: scene.face, plot: scene.plot, form: scene.form, colors, bitmap }, (at, color) => {
		if (ground.has(at) && !open.has(at)) bitmap.data.set(color, at * 4);
	});
}

function runPaint(params: PaintParams, ctx: MethodContext): PaintReport {
	const targets = params.steps.flatMap((step) => step.on);
	const scene = openScene(ctx, targets, params);
	const { snapshot, texture, picture, sheet, frame } = scene;
	const colors = new Colors(snapshot.meta.palette, params);
	const layer = surfaceOf(texture, params.layer);
	if (layer && layer.visible === false) throw new ToolError('BAD_INPUT', `Layer ${layer.name} is hidden, so nobody would see the result.`, 'Show it first with bb_texture, action layer.');
	const touched = new Set<number>();
	const notes: string[] = [];
	const named = new Set<string>();
	const kept = notesOf(snapshot), runs: string[][] = [], apart: string[] = [];
	const mask = snapshot.textures.find((t) => t !== picture && MASK.test(bareName(t.name)) && bareName(t.name).replace(MASK, '') === bareName(picture.name));
	const glowing = mask && kept.glow?.[bareName(mask.name)];
	const area = glowing && glowArea(ctx, picture, glowing.parts);
	const size = (sheet.width * sheet.height) / sheet.frames;
	let moving = 0, follows = false;
	ctx.transact({ label: params.label, textures: glowing ? [texture, liveTexture(mask!)] : [texture] }, () => {
		const bitmap = readBitmap(texture, layer);
		const original: Bitmap = { ...bitmap, data: bitmap.data.slice() };
		const fresh = new Map<number, Maker>();
		applyOps(params.steps, {
			offset: (frame * sheet.height * sheet.width) / sheet.frames, bitmap, colors, touched, fresh, notes, runs, apart, legend: params.legend, plot: scene.plot, form: scene.form, face: scene.face,
			surfaces: (on, side, edge, reach) => {
				const found = scene.surfaces(on, side, edge, reach);
				for (const surface of found) for (const label of surface.faces ?? [surface.label]) named.add(label);
				return found;
			},
		});
		if (params.light) {
			const done = new Set<number>();
			for (const cube of snapshot.cubes) for (const face of FACES) {
				const surface = scene.face(cube, face);
				if (surface) lightFace(surface, scene.plot(surface)!, params.light, { form: scene.form, colors, bitmap }, done, (at, color) => void bitmap.data.set(color, at * 4), fresh);
			}
		}
		repairSeams(scene, snapshot, colors, bitmap, fresh);
		for (const at of [...touched]) if (keyOf(readPixel(bitmap, at)) === keyOf(readPixel(original, at))) touched.delete(at);
		if (!touched.size) return;
		// No frame named: what stands still changes in all of them, what moves only here.
		if (params.frame === undefined && sheet.frames > 1) {
			for (const at of [...touched]) {
				const before = keyOf(readPixel(original, at)), all = Array.from({ length: sheet.frames - 1 }, (_, i) => at + (i + 1) * size);
				if (all.some((other) => keyOf(readPixel(original, other)) !== before)) moving++;
				else for (const other of all) {
					bitmap.data.set(readPixel(bitmap, at), other * 4);
					touched.add(other);
				}
			}
		}
		const visible = layer && readBitmap(texture);
		writeBitmap(texture, bitmap, layer);
		finishTexture(texture);
		// The undo history compares what is visible. A stroke that nobody can see would be lost to it.
		if (visible && equalPixels(visible, readBitmap(texture))) {
			throw new ToolError('BAD_INPUT', `Everything painted on layer ${layer.name} is covered by the layers above it.`, 'Paint on the top layer, or clear the covering pixels first.');
		}
		if (!glowing) return;
		const live = liveTexture(mask!), { target } = shiningOf(readBitmap(texture), new Set(glowing.colors.flatMap((token) => glowKey(colors, token))), area ?? null);
		if (equalPixels(target, readBitmap(live))) return;
		writeBitmap(live, target);
		finishTexture(live);
		follows = true;
	});
	if (runs.length || apart.length) {
		const [joined, single] = [new Set(runs.flat()), new Set(apart)];
		remember(ctx, snapshot, {
			...kept, runs: [...(kept.runs ?? []).filter((run) => !run.some((uuid) => joined.has(uuid) || single.has(uuid))), ...runs],
			apart: [...new Set([...(kept.apart ?? []).filter((uuid) => !joined.has(uuid)), ...single])],
		}, 'One surface');
	}
	if (moving) notes.push(`${moving} px differ from frame to frame, so only frame 1 of ${sheet.frames} got the new paint there. Pass frame to paint the others.`);
	if (follows) notes.push(`The glow mask ${mask!.ref} was brought along.`);

	const labels = new Set<string>();
	for (const label of named) {
		if (!label.endsWith('.around')) labels.add(label);
		else for (const face of ['north', 'east', 'south', 'west']) labels.add(label.replace(/around$/, face));
	}
	const also = new Set<string>();
	if (!named.has('texture')) {
		const behind = facesBehind(snapshot.cubes, sheet, scene.uses, frame);
		for (const at of touched) for (const label of behind.get(at) ?? []) if (!labels.has(label)) also.add(label);
	}
	const bitmap = readBitmap(texture);
	if (mask && !glowing) {
		const shining = readBitmap(liveTexture(mask));
		if ([...touched].some((at) => readPixel(shining, at)[3])) notes.push(`Some of these pixels are also in the glow mask ${mask.ref}. Run bb_texture with action glow again so that it matches.`);
	}
	for (const cube of scene.cubes) if (hasFraction(cube)) notes.push(`${cube.ref} has a fractional size, so its paint does not line up exactly. ${scene.snapshot.project.optionalBoxUv ? 'bb_uv pack gives it per-face UV' : 'Round it to whole pixels'}.`);
	const used = countColors(bitmap);
	const overlaps = uvProblems([...scene.cubes, ...snapshot.cubes.filter((cube) => [...also].some((label) => label.startsWith(`${cube.ref}.`)))], sheet, scene.uses).filter((p) => p.kind === 'overlap').map((p) => p.message);
	if (params.show !== false && touched.size) attachFaces(ctx, scene, bitmap, params.steps);
	const out: PaintReport = {
		texture: picture.ref, pixels: params.frame === undefined ? [...touched].filter((at) => at < size).length : touched.size, alsoOn: [...also], colors: used.size, notes, overlaps: [...new Set(overlaps)],
		offPalette: colors.shades.length ? [...used.values()].filter(({ color }) => !colors.shadeOf(color)).map(({ color }) => toHex(color)) : [],
	};
	if (layer) out.layer = layer.name;
	return out;
}
const SHOWN = 14;
function attachFaces(ctx: MethodContext, scene: Scene, bitmap: Bitmap, painted: readonly ({ on: readonly string[]; side?: Side | 'along'; edge?: Side } & Reach)[]): void {
	const targets = painted.flatMap(({ on }) => on);
	const files: (Attachment | null)[] = [];
	// What was drawn on a whole side is judged there, not face by face.
	const sides = new Map(painted.flatMap((step) => (step.side ? [[`${step.side} ${step.on.join()}`, { ...step, side: step.side }] as const] : [])));
	for (const step of [...sides.values()].slice(0, 3)) files.push(surfacePicture(scene.surfaces(step.on, step.side, step.edge, step)[0], bitmap));
	const names = new Set(findParts(scene.snapshot, painted.filter(({ side }) => !side).flatMap(({ on }) => on.filter((name) => name !== 'texture'))).map(({ cube }) => cube));
	const volume = (cube: Cube) => cube.to.reduce((product, v, i) => product * Math.max(0.5, v - cube.from[i]), 1);
	const cubes = [...names].sort((a, b) => volume(b) - volume(a));
	if (cubes.length) {
		const net = netPicture(cubes.slice(0, SHOWN), scene.sheet, bitmap, scene.frame, scene.form());
		if (net && cubes.length > SHOWN) net.label += `. The ${SHOWN} largest of ${cubes.length} cubes; bb_texture view with parts shows the others`;
		files.push(net);
	}
	if (targets.includes('texture')) files.push(surfacePicture(sheetSurface(scene.picture.ref, scene.sheet, scene.frame), bitmap));
	for (const file of files) if (file) ctx.attach(file);
}

export interface GridText {
	label: string;
	rows: string[];
}
/** Where every pixel of these cubes lies in the model, for tools that look something up there. First frame. */
function runPlaces(params: { on: string[]; texture?: string }, ctx: MethodContext): { at: number[]; places: number[] } {
	const scene = openScene(ctx, params.on, params), at: number[] = [], places: number[] = [], round = (v: number) => Math.round(v * 1000) / 1000;
	for (const surface of scene.surfaces(params.on)) {
		const plot = scene.plot(surface);
		if (!plot) continue;
		for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) {
			const pixel = surface.at(x, y);
			if (pixel < 0) continue;
			at.push(pixel);
			places.push(...plot.world(x, y).map(round), ...plot.out.map(round), round(plot.density));
		}
	}
	return { at, places };
}
interface ViewParams {
	on?: string[];
	texture?: string;
	frame?: number;
	layer?: string;
	grid?: boolean;
	tile?: number;
	side?: Side | 'along';
	edge?: Side;
}
function runView(params: ViewParams, ctx: MethodContext) {
	const targets = params.on?.length ? params.on : ['texture'];
	const scene = openScene(ctx, targets, params);
	const { texture, picture, sheet, frame, snapshot } = scene;
	const bitmap = readBitmap(texture, params.layer ? surfaceOf(texture, params.layer) : null);
	const surfaces = scene.surfaces(targets, params.side, params.edge);
	const colors = new Colors(snapshot.meta.palette);
	const writer = colors.writer();
	const grids: GridText[] = [];
	if (params.grid) {
		for (const surface of surfaces) grids.push({ label: `${surface.label} ${surface.width}x${surface.height}`, rows: Array.from({ length: surface.height }, (_, y) => Array.from({ length: surface.width }, (_, x) => writer.char(readPixel(bitmap, surface.at(x, y)))).join('')) });
	}
	if (params.tile && params.tile > 1) for (const surface of surfaces.slice(0, 3)) ctx.attach(surfacePicture(surface, bitmap, params.tile));
	else attachFaces(ctx, scene, bitmap, [{ on: targets, side: params.side, edge: params.edge }]);
	const used = countColors(bitmap);
	return {
		texture: picture.ref, width: sheet.width, height: sheet.height, frames: sheet.frames, frame: frame + 1,
		layers: picture.layers?.map((layer) => ({ name: layer.name, visible: layer.visible, opacity: layer.opacity, blend: layer.blend, active: texture.getActiveLayer()?.uuid === layer.uuid })),
		colors: [...used.values()].sort((a, b) => b.count - a.count).slice(0, 40).map(({ color, count }) => ({ hex: toHex(color), count, shade: ((s) => s && `${s.ramp}.${s.step}`)(colors.shadeOf(color)) })),
		colorCount: used.size, grids, legend: writer.legend(),
	};
}

/* ---------- textures as things ---------- */

interface TextureParams {
	action: 'create' | 'assign' | 'layer' | 'animate' | 'glow' | 'import';
	texture?: string;
	name?: string;
	size?: Vec2;
	color?: string;
	/** create: texture pixels per model pixel. */
	density?: number;
	parts?: string[];
	/** import: PNG as base64. */
	png?: string;
	layer?: { name: string; do: 'add' | 'set' | 'remove'; rename?: string; visible?: boolean; opacity?: number; blend?: string; index?: number };
	animation?: { frames?: number; frametime?: number; interpolate?: boolean; order?: string };
	glow?: { colors: string[]; name?: string };
}
function requirePicture(snapshot: Snapshot, ref: string | undefined): Picture {
	const picture = ref ? pictureOf(snapshot, ref) : snapshot.project.singleTexture || snapshot.textures.length === 1 ? mainPicture(snapshot) : undefined;
	if (picture) return picture;
	if (!snapshot.textures.length) throw noTexture();
	throw new ToolError('AMBIGUOUS', 'There are several textures.', `Pass texture: ${snapshot.textures.map((t) => t.ref).join(', ')}.`);
}
function assign(ctx: MethodContext, snapshot: Snapshot, texture: BB.Texture, parts: string[] | undefined): number {
	let count = 0;
	const set = (cube: BB.Cube, face: FaceName) => {
		if (cube.faces[face].texture === texture.uuid) return;
		cube.faces[face].texture = texture.uuid;
		count++;
	};
	if (parts?.length) {
		for (const { cube, face } of findParts(snapshot, parts)) for (const name of face === 'around' ? (['east', 'north', 'west', 'south'] as FaceName[]) : [face]) if (cube.faces[name].enabled) set(ctx.cube(cube.uuid), name);
	} else if (!snapshot.project.singleTexture) {
		// Only faces that have no texture yet.
		for (const cube of snapshot.cubes) for (const face of FACES) if (cube.faces[face].enabled && !cube.faces[face].texture) set(ctx.cube(cube.uuid), face);
	}
	return count;
}

async function runTexture(params: TextureParams, ctx: MethodContext): Promise<Record<string, unknown>> {
	const snapshot = ctx.snapshot();
	const colors = new Colors(snapshot.meta.palette);
	switch (params.action) {
		case 'create': {
			const name = bareName(params.name ?? snapshot.project.name);
			if (snapshot.textures.some((t) => bareName(t.name) === name)) throw new ToolError('BAD_INPUT', `There is already a texture called ${name}.`, 'Paint on it, or choose another name.');
			const density = params.density ?? snapshot.meta.brief?.pixels ?? 1;
			const [width, height] = params.size ?? [snapshot.project.uvWidth * density, snapshot.project.uvHeight * density];
			if (width * snapshot.project.uvHeight !== height * snapshot.project.uvWidth) throw new ToolError('BAD_INPUT', `A ${width}x${height} texture does not have the shape of the ${snapshot.project.uvWidth}x${snapshot.project.uvHeight} UV space.`, 'Leave size out, or lay out the UVs in the size you want with bb_uv first.');
			const color = params.color ? colors.parse(params.color) : CLEAR;
			const pixels = new Uint8Array(width * height * 4);
			if (color[3]) for (let i = 0; i < pixels.length; i += 4) pixels.set(color, i);
			const { value } = ctx.transact({ label: `New texture ${name}` }, () => {
				const texture = createTexture({ name, width, height, pixels });
				return { ref: ctx.ref(texture), assigned: assign(ctx, snapshot, texture, params.parts) };
			});
			return { ...value, width, height };
		}
		case 'import': {
			const picture = await decode(params.png!);
			const target = params.texture ? pictureOf(snapshot, params.texture) : undefined;
			if (target) {
				const texture = liveTexture(target);
				if (texture.layers_enabled) throw new ToolError('BAD_INPUT', `${target.ref} has layers. Importing would drop them.`, 'Import as a new texture.');
				if (picture.width !== target.width || picture.height !== target.height) throw new ToolError('BAD_INPUT', `The file is ${picture.width}x${picture.height}, ${target.ref} is ${target.width}x${target.height}.`);
				ctx.transact({ label: `Import into ${target.name}`, textures: [texture] }, () => {
					writeBitmap(texture, picture);
					finishTexture(texture);
				});
				return { ref: target.ref, width: picture.width, height: picture.height };
			}
			const name = bareName(params.name ?? 'texture');
			if (snapshot.textures.some((t) => bareName(t.name) === name)) throw new ToolError('BAD_INPUT', `There is already a texture called ${name}.`, 'Pass texture to replace its pixels, or another name.');
			const { value } = ctx.transact({ label: `Import ${name}` }, () => {
				const texture = createTexture({ name, width: picture.width, height: picture.height, pixels: picture.data });
				return { ref: ctx.ref(texture), assigned: assign(ctx, snapshot, texture, params.parts) };
			});
			return { ...value, width: picture.width, height: picture.height };
		}
		case 'assign': {
			if (snapshot.project.singleTexture) throw new ToolError('TARGET_LIMIT', 'This format shows one texture on all cubes, so there is nothing to assign.');
			const picture = requirePicture(snapshot, params.texture);
			const { value } = ctx.transact({ label: `Assign ${picture.name}` }, () => assign(ctx, snapshot, liveTexture(picture), params.parts));
			return { ref: picture.ref, assigned: value };
		}
		case 'layer':
			return editLayer(ctx, requirePicture(snapshot, params.texture), params.layer!);
		case 'animate':
			return animate(ctx, requirePicture(snapshot, params.texture), params.animation ?? {});
		case 'glow':
			return glow(ctx, snapshot, requirePicture(snapshot, params.texture), params, colors);
	}
}

async function decode(png: string): Promise<Bitmap> {
	const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
	const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => null);
	if (!image) throw new ToolError('BAD_INPUT', 'The file is not a readable PNG.');
	if (image.width > 1024 || image.height > 8192) throw new ToolError('BAD_INPUT', `The picture is ${image.width}x${image.height}. That is far more than a Minecraft texture has.`);
	const canvas = document.createElement('canvas');
	[canvas.width, canvas.height] = [image.width, image.height];
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(image, 0, 0);
	return { width: image.width, height: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data };
}

function editLayer(ctx: MethodContext, picture: Picture, edit: NonNullable<TextureParams['layer']>): Record<string, unknown> {
	const texture = liveTexture(picture);
	if (edit.do !== 'add') surfaceOf(texture, edit.name);
	else if (texture.layers_enabled && texture.layers.some((layer) => layer.name === edit.name)) throw new ToolError('BAD_INPUT', `There is already a layer called ${edit.name}.`);
	ctx.transact({ label: `${{ add: 'Add', set: 'Change', remove: 'Remove' }[edit.do]} layer ${edit.name}`, textures: [texture] }, () => {
		let layer: any;
		if (edit.do === 'add') {
			if (!texture.layers_enabled) {
				texture.activateLayers(false);
				texture.layers[0].name = 'base';
			}
			layer = new TextureLayer({ name: edit.name }, texture);
			layer.setSize(texture.width, texture.height);
			texture.layers.push(layer);
			layer.select();
		} else layer = surfaceOf(texture, edit.name);
		if (edit.do === 'remove') {
			if (texture.layers.length === 1) throw new ToolError('BAD_INPUT', 'This is the only layer.');
			layer.remove(false);
		} else {
			if (edit.rename) layer.name = edit.rename;
			if (edit.visible !== undefined) layer.visible = edit.visible;
			if (edit.opacity !== undefined) layer.opacity = edit.opacity;
			if (edit.blend) layer.blend_mode = edit.blend;
			if (edit.index !== undefined) {
				texture.layers.splice(texture.layers.indexOf(layer), 1);
				texture.layers.splice(Math.min(edit.index, texture.layers.length), 0, layer);
			}
		}
		finishTexture(texture);
	});
	updateInterfacePanels();
	BARS.updateConditions();
	return { ref: picture.ref, layers: texture.layers.map((layer) => layer.name) };
}

function animate(ctx: MethodContext, picture: Picture, { frames, frametime, interpolate, order }: NonNullable<TextureParams['animation']>): Record<string, unknown> {
	if (!Format.animated_textures) throw new ToolError('TARGET_LIMIT', 'This format has no animated textures.');
	const texture = liveTexture(picture);
	const sheet = sheetFor(picture);
	const count = frames ?? sheet.frames;
	const list = order?.trim().split(/[\s,]+/) ?? [];
	for (const entry of list) {
		const [index, time] = entry.split(':').map(Number);
		if (!Number.isInteger(index) || index < 1 || index > count || (time !== undefined && !(time >= 1))) throw new ToolError('BAD_INPUT', `"${entry}" is not a frame.`, `Frames are 1 to ${count}; "2:10" holds frame 2 for 10 ticks.`);
	}
	const settings = {
		...(frametime ? { frame_time: frametime } : {}),
		...(interpolate !== undefined ? { frame_interpolate: interpolate } : {}),
		// Blockbench and Minecraft count from 0.
		...(list.length ? { frame_order_type: 'custom', frame_order: list.map((entry) => entry.replace(/^\d+/, (n) => String(Number(n) - 1))).join(' ') } : {}),
	};
	const shining = ctx.snapshot().textures.find((t) => t.uuid !== picture.uuid && MASK.test(bareName(t.name)) && bareName(t.name).replace(MASK, '') === bareName(picture.name));
	const mask = shining && sheetFor(shining).frames === count ? liveTexture(shining) : undefined;
	ctx.transact({ label: `Animate ${picture.name}`, textures: mask ? [texture, mask] : [texture] }, () => {
		if (count !== sheet.frames) {
			const height = sheet.height / sheet.frames;
			redraw(texture, (source) => {
				const target: Bitmap = { width: source.width, height: height * count, data: new Uint8ClampedArray(source.width * height * count * 4) };
				const size = source.width * height * 4;
				// New frames start as copies of the last one: only what moves is painted again.
				for (let i = 0; i < count; i++) target.data.set(source.data.subarray(Math.min(i, sheet.frames - 1) * size, (Math.min(i, sheet.frames - 1) + 1) * size), i * size);
				return target;
			});
		}
		texture.extend(settings);
		if (mask) inStep(mask, texture);
	});
	return { ref: picture.ref, frames: texture.frameCount || 1, mcmeta: mcmetaOf(texture) };
}
const mcmetaOf = (texture: BB.Texture): unknown => ((texture.frameCount || 1) > 1 ? texture.getMCMetaContent() : null);

/** What the texture tools keep in the project: which colours glow, and which cubes are one surface. */
export interface TextureNotes {
	glow?: Record<string, { colors: string[]; parts?: string[] }>;
	/** Uuids of the cubes of each surface. */
	runs?: string[][];
	/** Cubes whose joints are meant to be seen. */
	apart?: string[];
}
const notesOf = (snapshot: Snapshot): TextureNotes => (snapshot.meta.ext?.texture as TextureNotes | undefined) ?? {};
function remember(ctx: MethodContext, snapshot: Snapshot, notes: TextureNotes, label: string): void {
	if (JSON.stringify(notes) !== JSON.stringify(notesOf(snapshot))) ctx.setMeta({ ext: { ...ctx.snapshot().meta.ext, texture: notes } }, label);
}
/** A mask that plays at its own pace glows beside the picture. */
function inStep(mask: BB.Texture, texture: BB.Texture): void {
	const { frame_time, frame_interpolate, frame_order_type, frame_order } = texture as any;
	mask.extend({ frame_time, frame_interpolate, frame_order_type, frame_order });
}
function glowArea(ctx: MethodContext, picture: Picture, parts: string[] | undefined): Set<number> | null {
	if (!parts?.length) return null;
	const allowed = new Set<number>();
	for (let frame = 0; frame < sheetFor(picture).frames; frame++) {
		for (const surface of openScene(ctx, parts, { texture: picture.ref, frame: frame + 1 }).surfaces(parts)) for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) allowed.add(surface.at(x, y));
	}
	return allowed;
}
function shiningOf(source: Bitmap, wanted: ReadonlySet<number>, allowed: ReadonlySet<number> | null): { target: Bitmap; count: number; painted: number } {
	const target: Bitmap = { width: source.width, height: source.height, data: new Uint8ClampedArray(source.data.length) };
	let count = 0, painted = 0;
	for (let at = 0; at < source.width * source.height; at++) {
		const color = readPixel(source, at);
		if (!color[3]) continue;
		painted++;
		if (!wanted.has(keyOf(color)) || (allowed && !allowed.has(at))) continue;
		target.data.set(color, at * 4);
		count++;
	}
	return { target, count, painted };
}

/** Copies the pixels that shine into a picture of their own. Nothing is blurred: light is the game's business. */
function glow(ctx: MethodContext, snapshot: Snapshot, picture: Picture, params: TextureParams, colors: Colors): Record<string, unknown> {
	const wanted = new Set(params.glow!.colors.map((token) => keyOf(colors.parse(token))));
	const suffix = snapshot.project.format === 'geckolib_model' ? '_glowmask' : snapshot.project.format === 'modded_entity' ? '_eyes' : '_emissive';
	const name = bareName(params.glow!.name ?? `${bareName(picture.name)}${suffix}`);
	const texture = liveTexture(picture);
	const allowed = glowArea(ctx, picture, params.parts);
	const { target, count, painted } = shiningOf(readBitmap(texture), wanted, allowed);
	if (!count) throw new ToolError('BAD_INPUT', `${picture.ref} has no pixels in ${params.glow!.colors.join(', ')}${allowed ? ' on these parts' : ''}.`, 'Paint the glowing pixels on the normal texture first.');
	const existing = snapshot.textures.find((t) => bareName(t.name) === name);
	const { value } = ctx.transact({ label: `Glow mask ${name}`, textures: existing ? [liveTexture(existing)] : [] }, () => {
		if (existing) {
			const mask = liveTexture(existing);
			writeBitmap(mask, target);
			finishTexture(mask);
			inStep(mask, texture);
			return existing.ref;
		}
		const mask = createTexture({ name, width: target.width, height: target.height, pixels: target.data, renderMode: 'emissive' });
		inStep(mask, texture);
		return ctx.ref(mask);
	});
	const notes = notesOf(snapshot);
	remember(ctx, snapshot, { ...notes, glow: { ...notes.glow, [name]: { colors: params.glow!.colors, ...(params.parts?.length ? { parts: params.parts } : {}) } } }, 'What glows');
	return { ref: value, count, share: count / painted };
}

/* ---------- palette ---------- */

interface PaletteParams {
	palette?: Palette;
	/** Old and new hex: pixels follow their shade. */
	recolor?: [string, string][];
}
function runPalette({ palette, recolor }: PaletteParams, ctx: MethodContext) {
	const pairs = new Map((recolor ?? []).map(([from, to]) => [keyOf(parseHex(from)!), parseHex(to)!] as const));
	let pixels = 0;
	if (pairs.size) {
		const textures = Texture.all.filter((texture) => [...countColors(readBitmap(texture)).keys()].some((key) => pairs.has(key)));
		if (textures.length) {
			ctx.transact({ label: 'Recolour palette', textures }, () => {
				for (const texture of textures) {
					redraw(texture, (bitmap) => {
						for (let at = 0; at < bitmap.width * bitmap.height; at++) {
							const next = pairs.get(keyOf(readPixel(bitmap, at)));
							if (!next) continue;
							bitmap.data.set(next, at * 4);
							pixels++;
						}
						return bitmap;
					});
				}
			});
		}
	}
	if (palette) ctx.setMeta({ palette }, 'Palette');
	const { meta, textures } = ctx.snapshot();
	const colors = new Colors(meta.palette);
	if (meta.palette?.ramps.length) ctx.attach(palettePicture(meta.palette.ramps));
	const outside = new Map<number, { color: Rgba; count: number }>();
	const uses = new Map<string, number>();
	for (const picture of textures) {
		for (const [key, { color, count }] of countColors(readBitmap(liveTexture(picture)))) {
			const shade = colors.shadeOf(color);
			if (shade) uses.set(`${shade.ramp}.${shade.step}`, (uses.get(`${shade.ramp}.${shade.step}`) ?? 0) + count);
			else outside.set(key, { color, count: (outside.get(key)?.count ?? 0) + count });
		}
	}
	return {
		pixels,
		palette: meta.palette ?? { ramps: [], locked: false },
		shades: colors.shades.map((shade) => ({ ramp: shade.ramp, step: shade.step, hex: toHex(shade.color), letter: shade.letter, used: uses.get(`${shade.ramp}.${shade.step}`) ?? 0 })),
		outside: [...outside.values()].sort((a, b) => b.count - a.count).map(({ color, count }) => ({ hex: toHex(color), count })),
	};
}

export default defineFeature({
	id: 'texture',
	methods: {
		'texture.look': defineMethod<ViewParams, unknown>({ mode: 'read', project: true, run: runView }),
		'texture.places': defineMethod<{ on: string[]; texture?: string }, unknown>({ mode: 'read', project: true, run: runPlaces }),
		'texture.uvs': defineMethod<{ texture?: string }, unknown>({ mode: 'read', project: true, run: ({ texture }, ctx) => runUv({ action: 'view', texture }, ctx) }),
		'texture.uv': defineMethod<UvParams, unknown>({ mode: 'write', project: true, run: runUv }),
		'texture.paint': defineMethod<PaintParams, unknown>({ mode: 'write', project: true, run: runPaint }),
		'texture.edit': defineMethod<TextureParams, unknown>({ mode: 'write', project: true, run: runTexture }),
		'texture.palette': defineMethod<PaletteParams, unknown>({ mode: 'write', project: true, run: runPalette }),
		'texture.colors': defineMethod<object, unknown>({ mode: 'read', project: true, run: (_params, ctx) => runPalette({}, ctx) }),
		/** For whoever writes files: the picture as PNG and the content of its .mcmeta, or null. */
		'texture.files': defineMethod<{ textures?: string[] }, unknown>({
			mode: 'read',
			project: true,
			run({ textures }, ctx) {
				const snapshot = ctx.snapshot();
				return {
					textures: (textures?.map((ref) => pictureOf(snapshot, ref)) ?? snapshot.textures).map((picture) => {
						const texture = liveTexture(picture);
						const url = texture.canvas.toDataURL('image/png');
						ctx.attach({ mime: 'image/png', data: Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)), width: picture.width, height: picture.height, label: makeRef(texture.name, texture.uuid) });
						return { ref: picture.ref, name: bareName(picture.name), mcmeta: mcmetaOf(texture) };
					}),
				};
			},
		}),
	},
});
