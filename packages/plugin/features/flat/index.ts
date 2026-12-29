import { ToolError, type FaceName } from '@bbmcp/contract';
import { createTexture, defineFeature, defineMethod } from '../../core/api.ts';
import type { BoneFields, CubeFields } from '../modeling/wire.ts';
import type { Patch, Sketch, Sketched } from './wire.ts';

/**
 * Puts planes and their pixels into the model in one undo step. Where everything goes is worked out in the server half,
 * where it can be tested without Blockbench.
 */
export default defineFeature({
	id: 'flat',
	methods: {
		'flat.apply': defineMethod<Sketch, Sketched>({
			mode: 'write',
			project: true,
			run(sketch, ctx) {
				const { epoch, rev } = ctx.snapshot();
				if (epoch !== sketch.basis.epoch || rev !== sketch.basis.rev) return { stale: true };
				const { create, uuid } = sketch.texture;
				const known = Texture.all.find((texture) => texture.uuid === uuid);
				if (!create && !known) throw new ToolError('NOT_FOUND', 'The texture to draw on does not exist any more.', 'Call bb_context and draw again.');
				const animations = sketch.remove.length ? (window as any).Animation.all.filter((clip: BB.Animation) => sketch.remove.some((id) => clip.animators[id])) : [];
				const { value } = ctx.transact({ label: sketch.label, textures: sketch.size ? Texture.all.slice() : known ? [known] : [], animations }, () => {
					if (sketch.size) grow(ctx.project, sketch.size);
					const texture = known ?? createTexture({ uuid, name: create!.name, width: create!.width, height: create!.height });
					drawOn(texture, sketch.patches, ctx.project.texture_width);
					for (const id of sketch.remove) OutlinerNode.uuids[id]?.remove(false);
					for (const { uuid, parent, kind, fields } of sketch.create) {
						const node = kind === 'bone' ? new Group({}, uuid) : new Cube({}, uuid);
						if (kind === 'bone') setBone(node as BB.Group, fields);
						else setCube(node as BB.Cube, fields);
						node.addTo(parent ? (OutlinerNode.uuids[parent] as BB.Group) : 'root').init();
						// init() gives every face the default texture in formats that have only one.
						if (kind === 'cube') setFaces(node as BB.Cube, fields.faces);
					}
					for (const { uuid, kind, fields } of sketch.update) {
						const node = OutlinerNode.uuids[uuid];
						if (kind === 'bone') setBone(node as BB.Group, fields);
						else setCube(node as BB.Cube, fields);
					}
					return ctx.ref(texture);
				});
				return { stale: false, texture: value };
			},
		}),
	},
});

export function setBone(bone: BB.Group, fields: Partial<BoneFields>): void {
	if (fields.name !== undefined) bone.name = fields.name;
	if (fields.pivot) bone.origin = [...fields.pivot];
	if (fields.rotation) bone.rotation = [...fields.rotation];
}
export function setCube(cube: BB.Cube, fields: Partial<CubeFields>): void {
	// First, because it decides what the faces below mean.
	if (fields.boxUv !== undefined) cube.box_uv = fields.boxUv;
	for (const key of ['from', 'to', 'origin', 'rotation'] as const) if (fields[key]) cube[key] = [...fields[key]];
	if (fields.name !== undefined) cube.name = fields.name;
	if (fields.inflate !== undefined) cube.inflate = fields.inflate;
	if (fields.uvOffset) cube.uv_offset = [...fields.uvOffset];
	if (fields.mirrorUv !== undefined) cube.mirror_uv = fields.mirrorUv;
	if (fields.shade !== undefined) cube.shade = fields.shade;
	if (fields.faces) setFaces(cube, fields.faces);
}
export function setFaces(cube: BB.Cube, faces: CubeFields['faces']): void {
	for (const [name, data] of Object.entries(faces)) {
		const face = cube.faces[name as FaceName];
		if (data.uv) face.uv = [...data.uv];
		if (data.texture !== undefined) face.texture = data.texture;
		if (data.rotation !== undefined) face.rotation = data.rotation;
		if (data.cullface !== undefined) face.cullface = data.cullface;
	}
}

/** A larger UV space with everything where it was. Each frame of an animated texture gets the new room at its right and lower edge. */
export function grow(project: BB.Project, [width, height]: [number, number]): void {
	const [oldWidth, oldHeight] = [project.texture_width, project.texture_height];
	for (const texture of Texture.all) {
		const fine = texture.canvas.width / oldWidth, frames = Math.max(1, Math.round(texture.canvas.height / (oldHeight * fine)));
		const surfaces = texture.layers_enabled ? texture.layers.filter((layer: any) => layer.ctx) : [texture];
		for (const surface of surfaces) {
			const [dx, dy] = surface === texture ? [0, 0] : surface.offset;
			const copies = Array.from({ length: frames }, (_, i) => surface.ctx.getImageData(-dx, i * oldHeight * fine - dy, oldWidth * fine, oldHeight * fine));
			surface.canvas.width = width * fine;
			surface.canvas.height = height * fine * frames;
			copies.forEach((copy, i) => surface.ctx.putImageData(copy, 0, i * height * fine));
			if (surface !== texture) surface.offset = [0, 0];
		}
		finish(texture, width * fine, height * fine * frames);
	}
	[project.texture_width, project.texture_height] = [width, height];
}

/** One drawn pixel is one model pixel, on fine textures a block of pixels. Every frame gets the same picture. */
function drawOn(texture: BB.Texture, patches: readonly Patch[], uvWidth: number): void {
	const surface = texture.layers_enabled ? texture.getActiveLayer() : texture;
	const [dx, dy] = surface === texture ? [0, 0] : surface.offset;
	const { width, height } = texture.canvas, fine = width / uvWidth, frames = texture.frameCount || 1;
	if (surface !== texture && (dx || dy || surface.canvas.width < width || surface.canvas.height < height)) {
		const old = surface.ctx.getImageData(-dx, -dy, width, height);
		[surface.canvas.width, surface.canvas.height] = [width, height];
		surface.ctx.putImageData(old, 0, 0);
		surface.offset = [0, 0];
	}
	for (const { x, y, w, h, rgba, fine: own = 1 } of patches) {
		const small = Uint8ClampedArray.from(atob(rgba), (c) => c.charCodeAt(0)), large = new ImageData(w * fine, h * fine);
		for (let row = 0; row < h * fine; row++) for (let col = 0; col < w * fine; col++) {
			const from = (Math.floor((row * own) / fine) * w * own + Math.floor((col * own) / fine)) * 4;
			large.data.set(small.subarray(from, from + 4), (row * w * fine + col) * 4);
		}
		for (let frame = 0; frame < frames; frame++) surface.ctx.putImageData(large, x * fine, y * fine + (frame * height) / frames);
	}
	finish(texture, width, height);
}
export function finish(texture: BB.Texture, width: number, height: number): void {
	texture.width = width;
	texture.height = height;
	texture.keep_size = true;
	texture.updateChangesAfterEdit();
}
