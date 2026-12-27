import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
const script = (label: string, code: string, extra: object = {}) => rig.attempt('bb_script', { label, code, ...extra });
/** Everything a rollback must restore, straight from Blockbench rather than from our own snapshot. */
const state = () =>
	rig.bb.eval(() => ({
		model: JSON.parse((Codecs as any).project.compile()),
		pixels: Texture.all.map((t) => {
			let hash = 7;
			for (const v of t.ctx.getImageData(0, 0, t.canvas.width, t.canvas.height).data) hash = Math.imul(hash ^ v, 0x01000193);
			return hash;
		}),
		history: (Undo as any).history.length,
		save: !!(Undo as any).current_save,
	}));

beforeAll(async () => {
	rig = await openRig({ env: { BBMCP_ALLOW_SCRIPT: '1' } });
	await rig.bb.eval(() => (settings.blockbench_mcp_script.value = true));
});
afterAll(async () => {
	await rig.bb.eval(() => (settings.blockbench_mcp_script.value = false));
	await rig?.close();
});
beforeEach(async () => {
	await rig.reset();
	await rig.tool('bb_project', { action: 'new', name: 'tx', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', {
		label: 'base',
		bones: [{ name: 'body', pivot: [0, 4, 0] }, { name: 'arm', parent: 'body', pivot: [4, 10, 0] }],
		cubes: [
			{ name: 'torso', bone: 'body', from: [-4, 4, -2], size: [8, 8, 4] },
			{ name: 'sleeve', bone: 'arm', from: [4, 4, -1], size: [2, 6, 2], uv: [0, 12] },
		],
	});
});

const PAINT = `
	const px = new Uint8Array(4 * 4 * 4).fill(255);
	for (let i = 0; i < px.length; i += 4) { px[i] = 200; px[i + 1] = 40; px[i + 2] = 10; }`;

test('an error in the middle leaves no trace, neither in the model nor in the history', async () => {
	await script('texture', `const t = new Texture({ name: 'skin.png' }); t.canvas.width = t.width = 32; t.canvas.height = t.height = 32; t.internal = true; t.ctx.fillStyle = '#336699'; t.ctx.fillRect(0, 0, 32, 32); t.source = t.canvas.toDataURL(); t.img.update_from_canvas = true; t.img.src = t.source; t.add(false);`);
	await script('clip', `const a = new window.Animation({ name: 'idle', length: 1, loop: 'loop' }).add(false); const b = a.getBoneAnimator(ctx.bone('arm')); b.addKeyframe({ channel: 'rotation', time: 0, data_points: [{ x: 0, y: 0, z: 0 }] }); b.addKeyframe({ channel: 'rotation', time: 0.5, data_points: [{ x: 20, y: 0, z: 0 }] });`);
	const before = await state();
	const failed = await script(
		'chaos',
		`${PAINT}
		new Cube({ name: 'extra', from: [0,0,0], to: [1,1,1] }).addTo(ctx.bone('arm')).init();
		new Group({ name: 'new_bone' }).addTo('root').init();
		ctx.cube('torso').from[0] = -6;
		ctx.bone('arm').origin[1] = 3;
		ctx.cube('sleeve').remove(false);
		const t = Texture.all[0];
		t.ctx.putImageData(new ImageData(new Uint8ClampedArray(px), 4, 4), 2, 2);
		t.updateChangesAfterEdit();
		const a = window.Animation.all[0];
		a.getBoneAnimator(ctx.bone('body')).addKeyframe({ channel: 'position', time: 0.2, data_points: [{ x: 0, y: 2, z: 0 }] });
		a.setLength(3);
		Project.texture_width = 128;
		throw new Error('boom');`,
	);
	expect(failed.envelope.error).toMatchObject({ code: 'INTERNAL', message: 'boom' });
	expect(failed.envelope.changed).toBeUndefined();
	expect(await state()).toEqual(before);
	expect((await rig.tool('bb_context')).envelope.externalEdits).toBeUndefined();
});

test('one call is one undo step, and undo restores everything including pixels', async () => {
	await script('texture', `const t = new Texture({ name: 'skin.png' }); t.canvas.width = t.width = 32; t.canvas.height = t.height = 32; t.internal = true; t.ctx.fillStyle = '#336699'; t.ctx.fillRect(0, 0, 32, 32); t.source = t.canvas.toDataURL(); t.img.update_from_canvas = true; t.img.src = t.source; t.add(false);`);
	const read = () => rig.bb.eval(() => ({ cubes: Cube.all.map((c) => [c.name, ...c.from]), px: [...Texture.all[0].ctx.getImageData(3, 3, 1, 1).data], steps: (Undo as any).index }));
	const before = await read();
	const done = await script('many things', `${PAINT}
		ctx.cube('torso').from[0] = -5;
		new Cube({ name: 'extra', from: [0,0,0], to: [1,1,1] }).addTo(ctx.bone('arm')).init();
		Texture.all[0].ctx.putImageData(new ImageData(new Uint8ClampedArray(px), 4, 4), 2, 2);
		Texture.all[0].updateChangesAfterEdit();`);
	expect(done.isError).toBe(false);
	const painted = done.envelope.changed!.changed.find((c) => c.kind === 'texture')!;
	expect(painted.fields.pixels[1]).toEqual({ rect: [2, 2, 4, 4], count: 16 });
	expect((await read()).steps).toBe(before.steps + 1);
	expect((await read()).px).toEqual([200, 40, 10, 255]);
	const undone = await rig.tool('bb_undo');
	expect(undone.envelope.changed!.changed.map((c) => c.kind).sort()).toEqual(['cube', 'texture']);
	expect(await read()).toEqual(before);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect((await read()).px).toEqual([200, 40, 10, 255]);
});

test('the step holds only what changed', async () => {
	await script('nudge', `ctx.cube('sleeve').to[1] = 11;`);
	const step = await rig.bb.eval(() => {
		const entry = (Undo as any).history.at(-1);
		return [Object.keys(entry.before.elements).length, Object.keys(entry.post.elements).length, entry.before.groups.length, !!entry.before.outliner, !!entry.post.outliner];
	});
	expect(step).toEqual([1, 1, 0, false, false]);
});

test('writing over a part the user changed is refused, shown, and works on the second try', async () => {
	await rig.user('Move', () => void (Cube.all.find((c) => c.name === 'torso')!.from[0] = -7));
	const refused = await script('clobber', `ctx.cube('torso').from[0] = -3;`);
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	expect(refused.envelope.userEdits!.changed[0].fields.from).toEqual([[-4, 4, -2], [-7, 4, -2]]);
	expect(await rig.bb.eval(() => Cube.all.find((c) => c.name === 'torso')!.from[0])).toBe(-7);
	const second = await script('informed', `ctx.cube('torso').from[0] = -3;`);
	expect(second.isError).toBe(false);
	// An unrelated part is no conflict, but the edit is still reported.
	await rig.user('Move', () => void (Cube.all.find((c) => c.name === 'torso')!.from[0] = -8));
	const other = await script('elsewhere', `ctx.cube('sleeve').to[1] = 11;`);
	expect(other.isError).toBe(false);
	expect(other.envelope.userEdits!.changed).toHaveLength(1);
});

test('an old revision passed as `rev` counts, too', async () => {
	const { rev } = (await rig.tool('bb_context')).envelope;
	await rig.user('Move', () => void (Cube.all.find((c) => c.name === 'torso')!.from[0] = -7));
	await rig.tool('bb_context');
	expect((await script('stale plan', `ctx.cube('torso').from[0] = -3;`, { rev })).envelope.error!.code).toBe('CONFLICT');
});

test('locked parts and everything inside them stay untouched', async () => {
	await rig.bb.eval(() => (window as any).__bbmcp.setLocks([Group.all.find((g) => g.name === 'arm')!.uuid]));
	const before = await state();
	for (const code of [`ctx.cube('sleeve').to[1] = 11;`, `ctx.bone('arm').remove(false);`, `new Cube({ name: 'x' }).addTo(ctx.bone('arm')).init();`, `ctx.cube('sleeve').addTo('root');`, `ctx.cube('torso').addTo(ctx.bone('arm'));`]) {
		const refused = await script('touch', code);
		expect(refused.envelope.error?.code, code).toBe('LOCKED');
		expect(await state(), code).toEqual(before);
	}
	expect((await script('free part', `ctx.cube('torso').from[0] = -3;`)).isError).toBe(false);
});

test('the AI waits while the user drags, and gives up politely', async () => {
	await rig.bb.mouse('mousePressed', 700, 500);
	await rig.bb.eval(() => void (Undo as any).initEdit({ elements: [Cube.all[0]] }));
	const refused = await rig.attempt('bb_build', { label: 'x', cubes: [{ name: 'late', from: [0, 0, 0], size: [1, 1, 1] }] });
	expect(refused.envelope.error!.code).toBe('USER_BUSY');
	expect(await rig.bb.eval(() => !!(Undo as any).current_save)).toBe(true);
	// Released while the call is waiting: it goes through, and the drag is reported as the user's.
	const waiting = rig.attempt('bb_build', { label: 'x', cubes: [{ name: 'late', from: [0, 0, 0], size: [1, 1, 1] }] });
	await new Promise((resolve) => setTimeout(resolve, 600));
	await rig.bb.eval(() => {
		Cube.all[0].to[1] += 1;
		(Undo as any).finishEdit('Drag');
	});
	await rig.bb.mouse('mouseReleased', 700, 500);
	const answer = await waiting;
	expect(answer.isError).toBe(false);
	expect(answer.envelope.userEdits!.changed).toHaveLength(1);
	expect(await rig.bb.eval(() => (Undo as any).history.slice(-2).map((s: any) => s.action))).toEqual(['Drag', 'AI: x']);
});

test('the user taking back an AI step is reported as the user\'s decision', async () => {
	await rig.bb.eval(() => (Undo as any).undo());
	const { envelope, text } = await rig.tool('bb_context');
	expect(envelope.userEdits!.removed).toHaveLength(4);
	expect(text).toContain('THE USER EDITED');
});

test('selection, camera and mode of the user survive', async () => {
	const read = () => rig.bb.eval(() => ({ selected: Outliner.selected.map((e) => e.name), camera: (window as any).Preview.selected.camera.position.toArray(), mode: Modes.selected.id }));
	await rig.bb.eval(() => void Cube.all[0].select());
	const before = await read();
	await rig.tool('bb_build', { label: 'more', cubes: [{ name: 'more', bone: 'body', from: [0, 0, 0], size: [1, 1, 1] }] });
	await rig.tool('bb_look');
	expect(await read()).toEqual(before);
});

test('nothing opened a dialog', () => {
	expect(rig.bb.dialogs).toEqual([]);
});
