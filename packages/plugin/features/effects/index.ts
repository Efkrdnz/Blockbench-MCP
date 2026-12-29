import { ToolError } from '@bbmcp/contract';
import { createTexture, defineFeature, defineMethod } from '../../core/api.ts';
import { finish, grow, setBone, setCube, setFaces } from '../flat/index.ts';
import type { Patch } from '../flat/wire.ts';
import type { Scene, Staged } from './wire.ts';

/** Puts the planes of an effect, their frames and their glow into the model in one undo step. The server half has worked out everything. */
export default defineFeature({
	id: 'effects',
	methods: {
		'effects.apply': defineMethod<Scene, Staged>({
			mode: 'write',
			project: true,
			run(scene, ctx) {
				const { epoch, rev, meta } = ctx.snapshot();
				if (epoch !== scene.basis.epoch || rev !== scene.basis.rev) return { stale: true };
				const find = (uuid: string) => Texture.all.find((texture) => texture.uuid === uuid);
				if (scene.strips.some(({ uuid, create }) => !create && !find(uuid))) throw new ToolError('NOT_FOUND', 'A texture of this effect does not exist any more.', 'Call bb_context and try again.');
				const animations = scene.remove.length ? (window as any).Animation.all.filter((clip: BB.Animation) => scene.remove.some((id) => clip.animators[id])) : [];
				const textures = scene.size ? Texture.all.slice() : scene.strips.flatMap(({ uuid }) => find(uuid) ?? []);
				ctx.transact({ label: scene.label, textures, animations }, () => {
					if (scene.size) grow(ctx.project, scene.size);
					for (const { uuid, create, renew, frames, frametime, patches } of scene.strips) {
						const texture = find(uuid) ?? createTexture({ uuid, name: create!.name, width: create!.width, height: create!.height });
						const height = create?.height ?? renew?.height ?? texture.canvas.height / (texture.frameCount || 1);
						if (renew) resize(texture, renew.width, renew.height * frames, null);
						else resize(texture, texture.canvas.width, height * frames, height);
						if (frametime) texture.frame_time = frametime;
						for (const patch of patches) for (let frame = 0; frame < frames; frame++) if (patch.frame === undefined || patch.frame === frame) put(texture, patch, frame * height);
						finish(texture, texture.canvas.width, height * frames);
					}
					for (const id of scene.remove) OutlinerNode.uuids[id]?.remove(false);
					for (const { uuid, parent, kind, fields } of scene.create) {
						const node = kind === 'bone' ? new Group({}, uuid) : new Cube({}, uuid);
						if (kind === 'bone') setBone(node as BB.Group, fields);
						else setCube(node as BB.Cube, fields);
						node.addTo(parent ? (OutlinerNode.uuids[parent] as BB.Group) : 'root').init();
						// init() gives every face the default texture in formats that have only one.
						if (kind === 'cube') setFaces(node as BB.Cube, fields.faces);
					}
					for (const { uuid, kind, fields } of scene.update) {
						const node = OutlinerNode.uuids[uuid];
						if (kind === 'bone') setBone(node as BB.Group, fields);
						else setCube(node as BB.Cube, fields);
					}
				});
				ctx.setMeta({ ext: { ...meta.ext, effects: scene.notes } }, scene.label);
				// Blockbench plays animated textures on its own once they have frames.
				(window as any).TextureAnimator?.updateButton?.();
				return { stale: false };
			},
		}),
	},
});

const surfacesOf = (texture: BB.Texture): any[] => (texture.layers_enabled ? texture.layers.filter((layer: any) => layer.ctx) : [texture]);

/** Another height or size. `frame`: height of one frame, new frames copy the last one. null: starts empty. */
function resize(texture: BB.Texture, width: number, height: number, frame: number | null): void {
	const { canvas } = texture;
	if (frame !== null && canvas.width === width && canvas.height === height) return;
	if (frame === null && texture.layers_enabled) texture.layers_enabled = false;
	const old = frame === null ? 0 : Math.round(canvas.height / frame);
	const count = frame === null ? 0 : Math.round(height / frame);
	for (const surface of surfacesOf(texture)) {
		const [dx, dy] = surface === texture ? [0, 0] : surface.offset;
		const copies = Array.from({ length: count }, (_, i) => surface.ctx.getImageData(-dx, Math.min(i, old - 1) * frame! - dy, width, frame!));
		surface.canvas.width = width;
		surface.canvas.height = height;
		copies.forEach((copy, i) => surface.ctx.putImageData(copy, 0, i * frame!));
		if (surface !== texture) surface.offset = [0, 0];
	}
	finish(texture, width, height);
}
function put(texture: BB.Texture, { x, y, w, h, rgba }: Patch, down: number): void {
	const surface: any = texture.layers_enabled ? texture.getActiveLayer() : texture;
	const [dx, dy] = surface === texture ? [0, 0] : surface.offset;
	surface.ctx.putImageData(new ImageData(Uint8ClampedArray.from(atob(rgba), (c) => c.charCodeAt(0)), w, h), x - dx, y + down - dy);
}
