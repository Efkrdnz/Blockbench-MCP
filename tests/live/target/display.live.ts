import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** Everything the user could notice. */
const view = () => rig.bb.eval(() => ({
	mode: Modes.selected.id,
	selected: Outliner.selected.map((node) => node.uuid),
	camera: (window as any).Preview.selected.camera.position.toArray(),
	places: Cube.all.map((cube) => cube.mesh.matrixWorld.toArray()),
	parents: Cube.all.map((cube) => cube.mesh.parent.uuid),
}));

test('fit: pictures without touching the user\'s view, one undo step, values in the export', async () => {
	await rig.open('item');
	await rig.bb.eval(() => void Cube.all[1].select());
	// Under load the first picture of the user's view may not be drawn yet, and places are worked out with it.
	await rig.bb.eval(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
	const before = await view();
	const answer = await rig.tool('bb_display', { fit: 'handheld', grip: [8, 3, 8], views: ['gui', 'firstperson', 'thirdperson', 'ground'] });
	expect(await view()).toEqual(before);
	expect(answer.images).toHaveLength(4);
	mkdirSync('.cache', { recursive: true });
	answer.images.forEach((image, i) => writeFileSync(`.cache/display-${i}.png`, image.data));
	// Enlarged at 400 px, and beside it GUI scale 4, 2, 1 and scale 1 with larger pixels: 18 to the slot.
	expect([16, 20].map((at) => answer.images[0].data.readUInt32BE(at))).toEqual([400 + 6 + 17 * 18, 400]);
	expect(answer.text).toContain('thirdperson_righthand: rotation 0, -90, 10');

	const repeat = await rig.tool('bb_display', { views: ['gui', 'firstperson', 'thirdperson', 'ground'] });
	expect(repeat.images.map((image, i) => image.data.equals(answer.images[i].data))).toEqual([true, true, true, true]);

	const steps = () => rig.bb.eval(() => Undo.history.slice(0, Undo.index).map((step) => step.action));
	expect(await steps()).toEqual(['AI: Display values, handheld']);
	await rig.tool('bb_undo');
	expect((await rig.tool('bb_display', { views: [] })).text).toContain('No display values');
	await rig.tool('bb_undo', { direction: 'redo' });
	expect((await rig.tool('bb_display', { views: [] })).text).toContain('thirdperson_righthand');
});

test('what is measured is what is drawn, at the size asked for', async () => {
	await rig.open('item');
	const answer = await rig.tool('bb_display', { fit: 'handheld', grip: [8, 3, 8], edge: 'east', yaw: 10, views: ['firstperson'], picture: 720 });
	const drawn = await rig.bb.eval(async (data: string) => {
		const image = new Image();
		image.src = `data:image/png;base64,${data}`;
		await image.decode();
		const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
		const context = canvas.getContext('2d')!;
		context.drawImage(image, 0, 0);
		const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
		let left = image.width, right = 0, top = image.height;
		for (let i = 0; i < pixels.length; i += 4) {
			if (pixels[i] === pixels[0] && pixels[i + 1] === pixels[1] && pixels[i + 2] === pixels[2]) continue;
			const x = (i / 4) % image.width;
			[left, right, top] = [Math.min(left, x), Math.max(right, x + 1), Math.min(top, Math.floor(i / 4 / image.width))];
		}
		return { size: [image.width, image.height], covers: [left / image.width, right / image.width, top / image.height].map((v) => v * 100) };
	}, answer.images[0].data.toString('base64'));
	expect(drawn.size).toEqual([1280, 720]);
	const told = /covers (\d+)-(\d+)% across, (\d+)-/.exec(answer.text)!.slice(1).map(Number);
	told.forEach((value, i) => expect(Math.abs(value - drawn.covers[i])).toBeLessThan(2));
});

test('single slots, clearing, limits, and formats without display values', async () => {
	await rig.open('block');
	await rig.tool('bb_display', { fit: 'block', views: [] });
	const answer = await rig.tool('bb_display', { slots: { gui: { rotation: [30, 45, 0] }, fixed: null }, views: ['gui'] });
	expect(answer.text).toContain('gui: rotation 30, 45, 0');
	expect(answer.envelope.text).not.toContain('fixed');
	expect((await rig.attempt('bb_display', { slots: { gui: { scale: [5, 5, 5] } } })).envelope.error!.code).toBe('TARGET_LIMIT');
	await rig.reset();
	await rig.open('creature');
	expect((await rig.attempt('bb_display', { fit: 'block' })).envelope.error!.code).toBe('TARGET_LIMIT');
});

test('a GeckoLib item gets its display file', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'staff', target: 'geckolib4.item', texture_size: [32, 32] });
	await rig.user('Build', () => {
		const bone = new Group({ name: 'staff', origin: [0, 0, 0] }).init();
		new Cube({ name: 'rod', from: [-1, 0, -1], to: [1, 20, 1], box_uv: true }).addTo(bone).init();
		const t = new Texture({ name: 'staff' });
		t.canvas.width = t.width = t.canvas.height = t.height = 32;
		t.internal = true;
		t.ctx.fillStyle = '#6b3f2b';
		t.ctx.fillRect(0, 0, 32, 32);
		t.source = t.canvas.toDataURL();
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const face of Object.values(Cube.all[0].faces)) face.texture = t.uuid;
	});
	const picture = await rig.tool('bb_display', { fit: 'handheld', grip: [0, 4, 0], views: ['thirdperson', 'gui'] });
	picture.images.forEach((image, i) => writeFileSync(`.cache/display-gecko-${i}.png`, image.data));
	const answer = await rig.tool('bb_export', { folder: 'out', mod_id: 'frogs' });
	expect(answer.text).toContain('staff.item.json · item model with the display values');
	expect(answer.text).toContain('equal to the model');
});
