import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

/** Things that are easy to forget in the snapshot: whatever is missing there is neither reported nor protected. */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

const cube = (name: string, size = [4, 4, 4]) => ({ label: name, cubes: [{ name, from: [0, 0, 0], size }] });

test('a locked cube does not stand in the way of the first texture', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'locks', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', cube('crate'));
	await rig.bb.eval(() => (window as any).__bbmcp.setLocks([Cube.all[0].uuid]));
	const made = await rig.tool('bb_texture', { action: 'create', name: 'skin' });
	expect(made.envelope.changed!.added).toHaveLength(1);
	expect(made.envelope.changed!.changed.filter((item) => item.kind === 'cube')).toEqual([]);
	expect((await rig.attempt('bb_edit', { label: 'x', set: [{ part: 'crate', name: 'chest' }] })).isError).toBe(true);
});

test('item display values: the user\'s edits are reported, ours are one undo step', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'wand', target: 'java_block.1_20_1' });
	await rig.tool('bb_build', cube('handle_core'));
	await rig.bb.eval(() => {
		Undo.initEdit({ display_slots: ['gui'] } as any);
		(Project as any).display_settings.gui ??= new (window as any).DisplaySlot('gui');
		(Project as any).display_settings.gui.extend({ rotation: [10, 20, 30] });
		Undo.finishEdit('Turn in display mode');
	});
	const seen = await rig.tool('bb_context');
	expect(seen.envelope.userEdits!.changed[0].fields['display.gui'][1]).toMatchObject({ rotation: [10, 20, 30] });
	const steps = () => rig.bb.eval(() => (Undo as any).history.length);
	const before = await steps();
	const mine = await rig.tool('bb_display', { slots: { gui: { rotation: [30, 45, 0] } }, views: [] });
	expect(mine.envelope.changed!.changed[0].fields['display.gui'][1]).toMatchObject({ rotation: [30, 45, 0] });
	expect(await steps()).toBe(before + 1);
	await rig.bb.eval(() => Undo.undo());
	expect(await rig.bb.eval(() => (Project as any).display_settings.gui.rotation)).toEqual([10, 20, 30]);
	expect((await rig.tool('bb_context')).envelope.userEdits!.changed[0].fields['display.gui'][1]).toMatchObject({ rotation: [10, 20, 30] });
});

test('paint under a covering layer is a change', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'layers', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', cube('crate'));
	await rig.tool('bb_texture', { action: 'create', name: 'skin', color: '#506070' });
	await rig.tool('bb_texture', { action: 'layer', layer: { name: 'moss', do: 'add' } });
	await rig.tool('bb_texture', { action: 'layer', layer: { name: 'moss', do: 'set', visible: false } });
	await rig.bb.eval(() => {
		const texture = Texture.all[0];
		Undo.initEdit({ textures: [texture], bitmap: true } as any);
		const layer = texture.layers.find((entry: any) => entry.name === 'moss');
		layer.ctx.fillStyle = '#ff0000';
		layer.ctx.fillRect(1, 1, 3, 3);
		texture.updateChangesAfterEdit();
		Undo.finishEdit('Paint on a hidden layer');
	});
	const { userEdits } = (await rig.tool('bb_context')).envelope;
	expect(Object.keys(userEdits!.changed[0].fields)).toEqual([expect.stringMatching(/^layer\./)]);
});

test('box UV of vanilla entities keeps fractions, GeckoLib rounds them down', async () => {
	for (const [target, width] of [['vanilla_entity.1_20_1', 2.5], ['geckolib4.entity', 2]] as const) {
		await rig.tool('bb_project', { action: 'new', name: 'fraction', target });
		await rig.bb.eval(() => void new Cube({ name: 'stub', from: [0, 0, 0], to: [2.5, 3.5, 1.5], box_uv: true }).init());
		const { result } = await rig.plugin('core.snapshot');
		const [x1, , x2] = result.snapshot.cubes[0].faces.north.uv;
		expect(x2 - x1).toBe(width);
		await rig.reset();
	}
});
