import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Decoded } from '../../../packages/plugin/features/mesh/index.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
}, 60_000);
afterAll(async () => {
	expect(rig.bb.errors).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});

/** 4 x 2 pixels, some of them see-through. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAKUlEQVR42gXBMQEAIAzAsDJ2ce9GBJoQMnm4KgmCiKCrNrx7esRMVcAP3P0NGkTreqsAAAAASUVORK5CYII=';
const PIXELS = [
	[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [10, 20, 30, 0],
	[200, 100, 50, 128], [1, 2, 3, 4], [255, 255, 255, 255], [0, 0, 0, 255],
];
/** 16 x 8 pixels, the left half orange, the right half blue. */
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAIABADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAABAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAABwUG/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmpLUjEIeP//Z';
const png = { mime: 'image/png', data: PNG }, jpeg = { mime: 'image/jpeg', data: JPEG };
const decode = (pictures: { mime: string; data: string }[], most = 512) => rig.plugin<Decoded>('mesh.decode', { pictures, most });

test('pixels come out as they are in the file, also under see-through ones, and without a project', async () => {
	const { result, files } = await decode([png, jpeg]);
	expect(result.pictures).toEqual([{ width: 4, height: 2 }, { width: 16, height: 8 }]);
	expect(files.map(({ mime, width, height }) => [mime, width, height])).toEqual([['application/x-rgba', 4, 2], ['application/x-rgba', 16, 8]]);
	expect([...files[0].data]).toEqual(PIXELS.flat());
	const at = (x: number, y: number) => [...files[1].data.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
	for (const [x, colour] of [[2, [200, 60, 30, 255]], [13, [20, 90, 220, 255]]] as const) at(x, 4).forEach((v, i) => expect(Math.abs(v - colour[i])).toBeLessThan(8));
});

test('what cannot be decoded gets an error and no pixels; the others keep their order', async () => {
	const { result, files } = await decode([{ mime: 'image/png', data: 'AAAA' }, png, { mime: 'image/x-tga', data: btoa('not a picture') }, { mime: 'image/png', data: '***' }, jpeg]);
	expect(result.pictures.map((p) => 'error' in p)).toEqual([true, false, true, true, false]);
	expect(files.map((file) => file.label)).toEqual(['1', '4']);
});

test('large pictures are averaged down, holes do not stain their neighbours', async () => {
	const { result, files } = await decode([jpeg, png], 2);
	expect(result.pictures).toEqual([{ width: 2, height: 1 }, { width: 2, height: 1 }]);
	const [orange, blue] = [files[0].data.subarray(0, 4), files[0].data.subarray(4, 8)];
	expect(orange[0]).toBeGreaterThan(180);
	expect(blue[2]).toBeGreaterThan(200);
	// Right half of the PNG: blue, a see-through brown, white and black.
	expect([...files[1].data.subarray(4)]).toEqual([85, 85, 170, 191]);
});

test('many pictures one after the other leave the view of Blockbench alive', async () => {
	await rig.open('creature');
	const { result } = await decode(Array.from({ length: 40 }, () => png));
	expect(result.pictures.every((p) => 'width' in p)).toBe(true);
	expect(await rig.bb.eval(() => (window as any).Preview.selected.renderer.getContext().isContextLost())).toBe(false);
	expect((await rig.tool('bb_look', { yaw: 30, pitch: 20, size: 128 })).images[0].data.length).toBeGreaterThan(500);
});
