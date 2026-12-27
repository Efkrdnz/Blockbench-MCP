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
	const before = await view();
	const answer = await rig.tool('bb_display', { fit: 'handheld', grip: [8, 3, 8], views: ['gui', 'firstperson', 'thirdperson', 'ground'] });
	expect(await view()).toEqual(before);
	expect(answer.images).toHaveLength(4);
	mkdirSync('.cache', { recursive: true });
	answer.images.forEach((image, i) => writeFileSync(`.cache/display-${i}.png`, image.data));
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
