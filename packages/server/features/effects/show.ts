import type { Snapshot, Texture } from '@bbmcp/contract';
import type { Attachment } from '../../core/api.ts';
import { encodeGif } from '../vision/gif.ts';
import { encodePng, hex, Image, luminance, type Rgb } from '../vision/image.ts';
import { drawSheet } from '../vision/look.ts';
import { buildScene, scenePoints, type Mesh } from '../vision/scene.ts';
import { parseViews } from '../vision/studio.ts';
import { backdrop, drawView, sheet, type View } from '../vision/view.ts';
import { framePictures, glowMasks, mainTexture } from '../target/glow.ts';
import { notesOf } from './plan.ts';

/** The model as the game shows it at one moment: every moving texture stands still at the frame of this tick. */
export function moment(snapshot: Snapshot, tick: number, night = false): Snapshot {
	const notes = Object.entries(notesOf(snapshot)), pictures = framePictures(snapshot), pixels = { ...snapshot.pixels };
	const glows = new Map(glowMasks(snapshot).map(({ base, mask }) => [base.ref, mask.ref]));
	const lit = new Set(notes.flatMap(([, note]) => (note.glow && note.texture ? [note.texture] : [])));
	const dark = 0.24;
	const textures = snapshot.textures.map((texture): Texture => {
		const data = pixels[texture.ref];
		if (!data) return texture;
		const high = Math.round((texture.width * texture.uvHeight) / texture.uvWidth), frames = Math.max(1, Math.round(texture.height / high)), size = texture.width * high * 4;
		const order = texture.frameOrder?.map((entry) => (typeof entry === 'number' ? { index: entry, time: texture.frameTime ?? 1 } : entry)) ?? Array.from({ length: frames }, (_, index) => ({ index, time: texture.frameTime ?? 1 }));
		let left = tick % order.reduce((sum, { time }) => sum + time, 0);
		const { index } = order.find(({ time }) => (left -= time) < 0) ?? order[0];
		const own = data.slice(index * size, (index + 1) * size), mask = glows.get(texture.ref), shines = mask && snapshot.pixels![mask].subarray(index * size, (index + 1) * size);
		const played = pictures.length && texture === mainTexture(snapshot) ? pictures[Math.floor(tick / (notes[0]?.[1].frametime ?? 2)) % pictures.length] : undefined;
		if (played) for (const { ref } of pictures) snapshot.pixels![ref].forEach((v, i) => { if (i % 4 === 3 && v) own.fill(0, i - 3, i + 1); });
		if (night && !lit.has(texture.uuid)) for (let i = 0; i < own.length; i++) if (i % 4 < 3 && !shines?.[i | 3]) own[i] *= dark;
		if (played) snapshot.pixels![played.ref].forEach((v, i, all) => { if (all[i | 3]) own[i] = night && !notes.some(([, { glow }]) => glow) && i % 4 < 3 ? v * dark : v; });
		pixels[texture.ref] = own;
		return { ...texture, height: high, frameTime: undefined };
	});
	const parts = notes.filter(([, { glow }]) => glow).map(([name]) => new RegExp(`^${name}_\\d+$`));
	// What glows has no lit and no dark side.
	return { ...snapshot, textures, pixels, cubes: snapshot.cubes.map((cube) => (parts.some((part) => part.test(cube.name)) ? { ...cube, shade: false } : cube)) };
}

const NIGHT = hex('#15161f');
function shoot(snapshots: readonly Snapshot[], meshes: readonly Mesh[], views: string[], cell: number, night: boolean): View[][] {
	const scenes = snapshots.map((snapshot) => buildScene(snapshot, { meshes })), points = [...scenePoints(scenes[0])];
	// One backdrop for all moments. A drawing that changes much, alone in the picture, would otherwise make it blink.
	const grounds = scenes.map((scene) => backdrop(scene, 'textured')), dark = grounds.find((ground) => luminance(ground) < 0.5);
	const one = night ? NIGHT : dark && grounds.some((ground) => luminance(ground) >= 0.5) ? dark : undefined;
	return scenes.map((scene) => {
		const drawn = drawSheet(scene, parseViews(views), { show: 'textured', cell, columns: views.length, whole: false, points });
		if (!one) return drawn;
		return drawn.map(({ camera, image }) => drawView(scene, camera, { show: 'textured', width: image.width, height: image.height, background: one, label: false }));
	});
}

/** Moments below each other, views side by side: from its face, from a corner, from its edge. */
export function contactSheet(snapshot: Snapshot, meshes: readonly Mesh[], yaw: number, frames: number, frametime: number): Attachment {
	const picked = [0, 1, 2, 3].map((i) => Math.round((i * frames) / 4) + (i % 2)).map((frame) => frame % frames);
	const views = [`${yaw}/8`, `${(yaw + 45) % 360}/20`, `${(yaw + 90) % 360}/8`];
	const image = sheet(shoot(picked.map((frame) => moment(snapshot, frame * frametime)), meshes, views, 330, false).map((row, i) => row.map(({ image }, k) => (k ? image : tagged(image, `frame ${picked[i] + 1}`)))));
	return { mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label: 'four moments from its face, from a corner and from its edge' };
}
function tagged(image: Image, text: string): Image {
	image.text(6, image.height - 16, text, hex('#20242b') as Rgb, 1);
	return image;
}

/** All frames of the shortest loop in which everything comes round, at the speed of the game. */
export function movingPicture(snapshot: Snapshot, meshes: readonly Mesh[], view: string, size: number, night: boolean): { data: Uint8Array; count: number } {
	const notes = Object.values(notesOf(snapshot)), step = Math.min(...notes.map(({ frametime }) => frametime));
	const length = Math.max(...notes.map(({ frames, frametime }) => frames * frametime)), ticks = notes.every(({ frametime }) => frametime === step) ? step : 1;
	const moments = Array.from({ length: Math.ceil(length / ticks) }, (_, i) => moment(snapshot, i * ticks, night));
	const frames = shoot(moments, meshes, [view], size, night).map(([{ image }]) => image);
	return { data: encodeGif(frames, frames.map(() => ticks * 5)), count: frames.length };
}
