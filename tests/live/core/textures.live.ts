import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig({ env: { BBMCP_ALLOW_SCRIPT: '1' } });
	await rig.bb.eval(() => (settings.blockbench_mcp_script.value = true));
});
afterAll(async () => {
	await rig.bb.eval(() => (settings.blockbench_mcp_script.value = false));
	await rig?.close();
});
const script = (label: string, code: string) => rig.tool('bb_script', { label, code });
const pixel = (x: number, y: number) => rig.bb.eval((x: number, y: number) => [...Texture.all[0].ctx.getImageData(x, y, 1, 1).data], x, y);
const RED = `new Uint8Array(4 * 4 * 2).map((_, i) => [200, 30, 20, 255][i % 4])`;

test('createTexture and writePixels are complete at once, undoable, and visible on the model', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'tex', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', { label: 'cube', cubes: [{ name: 'c', from: [-4, 0, -4], size: [8, 8, 8] }] });
	const made = await script('texture', `const px = new Uint8Array(32 * 32 * 4).map((_, i) => [40, 90, 160, 255][i % 4]); const t = kit.createTexture({ name: 'skin', width: 32, height: 32, pixels: px }); return ctx.ref(t);`);
	expect(made.envelope.changed!.added).toMatchObject([{ kind: 'texture', note: '32x32' }]);
	expect(await pixel(5, 5)).toEqual([40, 90, 160, 255]);
	const painted = await script('paint', `kit.writePixels(Texture.all[0], [10, 12, 4, 2], ${RED});`);
	expect(painted.envelope.changed!.changed[0].fields).toEqual({ pixels: [null, { rect: [10, 12, 4, 2], count: 8 }] });
	const seen = (await rig.tool('bb_look', { yaw: 0, pitch: 0, size: 128 })).images[0].data;
	await rig.tool('bb_undo');
	expect(await pixel(11, 12)).toEqual([40, 90, 160, 255]);
	const plain = (await rig.tool('bb_look', { yaw: 0, pitch: 0, size: 128 })).images[0].data;
	expect(seen.equals(plain)).toBe(false);
	// The same model gives the same picture.
	expect((await rig.tool('bb_look', { yaw: 0, pitch: 0, size: 128 })).images[0].data.equals(plain)).toBe(true);
	await rig.tool('bb_undo');
	expect(await rig.bb.eval(() => Texture.all.length)).toBe(0);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(await pixel(5, 5)).toEqual([40, 90, 160, 255]);
	expect((await rig.tool('bb_context')).envelope.externalEdits).toBeUndefined();
});

test('layers: painting goes to the active layer, and a failed edit restores it', async () => {
	await rig.bb.eval(() => void Texture.all[0].activateLayers(false));
	await rig.tool('bb_context');
	await script('on layer', `kit.writePixels(Texture.all[0], [0, 0, 4, 2], ${RED});`);
	expect(await pixel(1, 1)).toEqual([200, 30, 20, 255]);
	const layer = () => rig.bb.eval(() => [...Texture.all[0].layers[0].ctx.getImageData(1, 1, 1, 1).data]);
	expect(await layer()).toEqual([200, 30, 20, 255]);
	const failed = await rig.attempt('bb_script', { label: 'bad', code: `kit.writePixels(Texture.all[0], [0, 0, 4, 2], new Uint8Array(32)); throw new Error('no');` });
	expect(failed.envelope.error!.message).toBe('no');
	expect(await layer()).toEqual([200, 30, 20, 255]);
	expect(await pixel(1, 1)).toEqual([200, 30, 20, 255]);
});

test('a real brush stroke of the user is reported as painting', async () => {
	await rig.reset();
	await rig.open('block');
	const at = await rig.bb.eval(async () => {
		Modes.options.paint.select();
		(window as any).BarItems.brush_tool.select();
		Texture.all[0].select();
		(window as any).ColorPanel?.set?.('#ff00ff');
		await new Promise((resolve) => setTimeout(resolve, 300));
		const canvas = (window as any).Preview.selected.canvas.getBoundingClientRect();
		return { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
	});
	await rig.bb.mouse('mouseMoved', at.x, at.y);
	await rig.bb.mouse('mousePressed', at.x, at.y);
	await rig.bb.mouse('mouseMoved', at.x + 6, at.y + 3);
	await rig.bb.mouse('mouseReleased', at.x + 6, at.y + 3);
	const { envelope } = await rig.tool('bb_context');
	const change = envelope.userEdits!.changed.find((item) => item.kind === 'texture')!;
	expect((change.fields.pixels[1] as any).count).toBeGreaterThan(0);
	expect(envelope.externalEdits).toBeUndefined();
	await rig.bb.eval(() => void Modes.options.edit.select());
});

test('200 cubes stay quick', async () => {
	await rig.reset();
	await rig.tool('bb_project', { action: 'new', name: 'big', target: 'geckolib4.entity' });
	const cubes = Array.from({ length: 200 }, (_, i) => ({ name: `c${i}`, from: [i % 20, Math.floor(i / 20) * 2, 0], size: [1, 2, 1] }));
	const start = performance.now();
	await rig.tool('bb_build', { label: 'many', cubes });
	const built = performance.now();
	// The quickest of five says what the work costs, the slowest what else the machine was doing.
	let each = Infinity;
	for (let i = 0; i < 5; i++) {
		const before = performance.now();
		await rig.tool('bb_build', { label: 'one', cubes: [{ name: `extra${i}`, from: [0, 0, 5], size: [1, 1, 1] }] });
		each = Math.min(each, performance.now() - before);
	}
	console.log(`200 cubes: ${Math.round(built - start)} ms, one more: ${Math.round(each)} ms`);
	expect(each).toBeLessThan(500);
});
