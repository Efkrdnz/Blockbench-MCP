import type { Snapshot } from '@bbmcp/contract';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Source } from '../../../packages/server/features/reference/picture.ts';
import { AXE, AXE_COLORS, fromRows, lantern } from '../../../packages/server/features/reference/test/pictures.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	for (const [name, source] of [['axe', fromRows(AXE, AXE_COLORS)], ['large', fromRows(AXE, AXE_COLORS, 8)], ['blade', lantern()]] as const) writeFileSync(join(rig.folder, `${name}.png`), await png(source));
}, 60_000);
/** Blockbench 5.2.4 itself logs this whenever the last project is closed. */
afterAll(async () => {
	expect(rig.bb.errors.filter((text) => !/reading 'update'/.test(text))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** A real PNG file, made by a browser and not by our own code. */
async function png({ w, h, data }: Source): Promise<Buffer> {
	const url = await rig.bb.eval((w: number, h: number, base64: string) => {
		const canvas = document.createElement('canvas');
		[canvas.width, canvas.height] = [w, h];
		canvas.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(atob(base64), (c) => c.charCodeAt(0)), w, h), 0, 0);
		return canvas.toDataURL('image/png');
	}, w, h, Buffer.from(data).toString('base64'));
	return Buffer.from(url.split(',')[1], 'base64');
}
const start = (target: string) => rig.tool('bb_project', { action: 'new', name: 'traced', target });
const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
const without = ({ rev: _rev, epoch: _epoch, meta: _meta, project: { saved: _saved, ...project }, ...rest }: Snapshot) => ({ ...rest, project });
const PARTS = [
	{ name: 'head', area: [[4, 0], [16, 0], [16, 18], [4, 18]], role: 'blade', sharp: ['left'], depth: 3 },
	{ name: 'shaft', area: 'rest', role: 'grip' },
];

/** What a player sees from the front, straight from Blockbench's renderer, one colour per pixel of the model. */
const seen = () =>
	rig.bb.eval(() => {
		const lo = [0, 1, 2].map((i) => Math.min(...Cube.all.map((c) => c.from[i]))), hi = [0, 1, 2].map((i) => Math.max(...Cube.all.map((c) => c.to[i])));
		const [w, h, d] = hi.map((v, i) => v - lo[i]), zoom = 6, { renderer } = (window as any).Screencam.NoAAPreview;
		const middle = new THREE.Vector3(...lo.map((v, i) => (v + hi[i]) / 2)).add((Canvas as any).scene.position);
		renderer.setPixelRatio(1);
		renderer.setSize(w * zoom, h * zoom, false);
		const camera = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, d + 40);
		camera.position.copy(middle).add(new THREE.Vector3(0, 0, -d / 2 - 10));
		camera.lookAt(middle);
		const canvas = document.createElement('canvas');
		[canvas.width, canvas.height] = [w * zoom, h * zoom];
		const ctx = canvas.getContext('2d')!;
		(Canvas as any).withoutGizmos(() => {
			renderer.render((Canvas as any).scene, camera);
			ctx.drawImage(renderer.domElement, 0, 0);
		});
		return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => [...ctx.getImageData(x * zoom + 3, y * zoom + 3, 1, 1).data.slice(0, 3)]));
	});

test.each(['java_block.1_21_1', 'geckolib4.item'])('%s: a sprite file becomes a model that shows the same pixels, eight times enlarged or not', async (target) => {
	for (const picture of ['axe.png', 'large.png']) {
		await rig.reset();
		await start(target);
		expect((await rig.tool('bb_reference', { picture })).text).toMatch(/32x32/);
		const { images } = await rig.tool('bb_trace', { parts: PARTS });
		expect(images.length).toBeGreaterThan(0);
		// The renderer shades by side, so the check is on which pixels alike in the sprite are alike on the model.
		const rows = AXE.filter((row) => /[^.]/.test(row)), left = Math.min(...rows.map((row) => row.search(/[^.]/))), picture_ = await seen(), shown = new Map<string, string>();
		rows.forEach((row, y) => [...row.slice(left)].forEach((c, x) => {
			if (c === '.' || !picture_[y]?.[x]) return;
			const color = picture_[y][x].join();
			expect(shown.get(c) ?? color, `${c} at ${x},${y}`).toBe(color);
			shown.set(c, color);
		}));
		expect(new Set(shown.values()).size).toBe(shown.size);
		expect(shown.size).toBe(Object.keys(AXE_COLORS).length);
		expect((await rig.tool('bb_match', {})).text).toMatch(/100%/);
	}
});

test('one trace is one undo step, and what the user changed since is not built over', async () => {
	await start('geckolib4.item');
	await rig.tool('bb_reference', { picture: 'axe.png' });
	const before = without(await snapshot()), { palette } = (await snapshot()).meta;
	await rig.tool('bb_trace', { parts: PARTS });
	const after = without(await snapshot());
	expect(after.cubes.length).toBeGreaterThan(5);
	await rig.tool('bb_undo');
	expect(without(await snapshot())).toEqual(before);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(without(await snapshot())).toEqual(after);
	// What the trace wrote down goes with it: its parts, their order and its ramps. Neither the next trace nor the palette knows them any more.
	await rig.tool('bb_undo');
	const notes = async () => (await snapshot()).meta;
	expect((await notes()).ext!.reference).toMatchObject({ parts: [] });
	expect((await notes()).palette).toEqual(palette);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(((await notes()).ext!.reference as any).parts.length).toBeGreaterThan(1);
	// The same when the user does it, and the brief that came later stays.
	await rig.tool('bb_brief', { idea: 'a pick made for deep stone' });
	await rig.bb.eval(() => Undo.undo());
	expect((await notes()).ext!.reference).toMatchObject({ parts: [] });
	expect((await notes()).brief!.idea).toBe('a pick made for deep stone');
	await rig.tool('bb_context');
	await rig.tool('bb_trace', { parts: PARTS });
	expect((await snapshot()).cubes).toHaveLength(after.cubes.length);
	await rig.user('Move', () => void (Cube.all[0].from[1] -= 1));
	expect((await rig.attempt('bb_trace', { parts: [{ name: 'head', depth: 5 }, { name: 'shaft', depth: 5 }] })).text).toMatch(/CONFLICT/);
});

test('a picture the user has dragged into Blockbench is found without a path', async () => {
	await start('geckolib4.item');
	expect((await rig.attempt('bb_reference', { picture: 'blockbench' })).text).toMatch(/drag the picture into the Blockbench window/);
	const source = `data:image/png;base64,${(await png(lantern())).toString('base64')}`;
	await rig.bb.eval((source: string) => void new (window as any).ReferenceImage({ source, name: 'blade.png' }).addAsReference(true), source);
	const { text, images } = await rig.tool('bb_reference', { picture: 'blockbench', size: 40 });
	expect(text).toMatch(/420x420.*40 high/s);
	expect(images.length).toBeGreaterThan(0);
});

test('a photo of a thing: traced, compared, and the comparison notices when a part is gone', async () => {
	await start('geckolib4.item');
	await rig.tool('bb_reference', { picture: 'blade.png', size: 40 });
	await rig.tool('bb_trace', { parts: [{ name: 'blade', area: 'rest', role: 'blade', ramp: 'glass' }, { name: 'grip', area: [[0, 27], [16, 27], [16, 41], [0, 41]], role: 'grip', ramp: 'wood' }] });
	const outline = (text: string) => Number(/(\d+)%/.exec(text)![1]);
	const good = outline((await rig.tool('bb_match', {})).text);
	expect(good).toBeGreaterThan(80);
	await rig.tool('bb_trace', { remove: ['grip'], parts: [{ name: 'blade', area: [[0, 0], [16, 0], [16, 20], [0, 20]] }] });
	expect(outline((await rig.tool('bb_match', {})).text)).toBeLessThan(good - 15);
	expect((await rig.attempt('bb_reference', { picture: 'nothing.png' })).text).toMatch(/NOT_FOUND/);
});

test('twice as fine: the texture has twice the pixels, and takes more from the picture', async () => {
	const shades = async (pixels: 1 | 2) => {
		await rig.reset();
		await start('geckolib4.item');
		await rig.tool('bb_reference', { picture: 'blade.png', size: 40 });
		const { text } = await rig.tool('bb_trace', { pixels, parts: [{ name: 'blade', area: 'rest', role: 'blade', ramp: 'glass' }] });
		expect(Number(/(\d+)%/.exec(text)![1])).toBeGreaterThan(80);
		return rig.bb.eval(() => {
			const { width, height, canvas } = Texture.all[0], { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height), by = width / (Project as any).texture_width;
			// Model pixels with more than one colour in them.
			let mixed = 0;
			for (let y = 0; y < height; y += by) for (let x = 0; x < width; x += by) {
				const own = new Set<string>();
				for (let i = 0; i < by * by; i++) own.add([...data.slice(((y + Math.floor(i / by)) * width + x + (i % by)) * 4, ((y + Math.floor(i / by)) * width + x + (i % by)) * 4 + 4)].join());
				if (own.size > 1) mixed++;
			}
			return { by, mixed };
		});
	};
	expect(await shades(1)).toEqual({ by: 1, mixed: 0 });
	const fine = await shades(2);
	expect(fine.by).toBe(2);
	expect(fine.mixed).toBeGreaterThan(20);
});

test('a drawing laid over a box from the side paints all six sides, as one undo step', async () => {
	await start('geckolib4.entity');
	await rig.tool('bb_reference', { picture: 'blade.png', size: 40 });
	await rig.tool('bb_build', { label: 'body', cubes: [{ name: 'body', from: [-4, 0, -4], size: [8, 40, 8] }] });
	await rig.tool('bb_uv', { action: 'pack' });
	await rig.tool('bb_texture', { action: 'create' });
	const before = without(await snapshot());
	await rig.tool('bb_skin', { view: 'left' });
	const colours = await rig.bb.eval(() => {
		const { width, height } = Texture.all[0], data = Texture.all[0].canvas.getContext('2d')!.getImageData(0, 0, width, height).data, by = width / (Project as any).texture_width;
		return Object.values(Cube.all[0].faces).map(({ uv }: any) => {
			const own = new Set<string>();
			for (let y = Math.min(uv[1], uv[3]) * by; y < Math.max(uv[1], uv[3]) * by; y++) for (let x = Math.min(uv[0], uv[2]) * by; x < Math.max(uv[0], uv[2]) * by; x++) own.add([...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)].join());
			return [...own];
		});
	});
	expect(colours).toHaveLength(6);
	for (const own of colours) expect(own.every((c: string) => c.endsWith(',255'))).toBe(true);
	expect(colours[0].length).toBeGreaterThan(1);
	await rig.tool('bb_undo');
	expect(without(await snapshot())).toEqual(before);
});
