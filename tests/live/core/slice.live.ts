import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});

test('new project, build, diff, user edit, picture, undo', async () => {
	const { tool, bb, user } = rig;
	const status = await tool('bb_status');
	expect(status.text).toContain('Blockbench 5.2.4');

	const created = await tool('bb_project', { action: 'new', name: 'slice', target: 'geckolib4.entity', texture_size: [64, 64] });
	expect(created.text).toMatch(/Created slice~[0-9a-f]{6}/);

	const built = await tool('bb_build', {
		label: 'torso',
		bones: [{ name: 'body', pivot: [0, 6, 0] }, { name: 'head', parent: 'body', pivot: [0, 14, 0] }],
		cubes: [
			{ name: 'torso', bone: 'body', from: [-4, 4, -3], size: [8, 10, 6], uv: [0, 0] },
			{ name: 'skull', bone: 'head', from: [-3, 14, -4], size: [6, 6, 6], uv: [0, 16] },
		],
	});
	console.log(built.text);
	expect(built.envelope.changed!.added.map((item) => item.kind).sort()).toEqual(['bone', 'bone', 'cube', 'cube']);
	expect(built.envelope.userEdits).toBeUndefined();
	expect(await bb.eval(() => (Undo as any).history.map((step: any) => step.action))).toEqual(['AI: torso']);

	// The user drags the head up. Nobody asks for it, the next answer still tells.
	await user('Move head', () => {
		const cube = Cube.all.find((c) => c.name === 'skull')!;
		cube.from[1] += 2;
		cube.to[1] += 2;
	});
	const looked = await tool('bb_look');
	console.log(looked.text);
	const [edit] = looked.envelope.userEdits!.changed;
	expect(edit.ref).toMatch(/^skull~/);
	expect(edit.fields.from).toEqual([[-3, 14, -4], [-3, 16, -4]]);
	expect(looked.text).toContain('THE USER EDITED');
	expect(looked.envelope.changed).toBeUndefined();
	expect(looked.images[0].data.subarray(1, 4).toString()).toBe('PNG');
	mkdirSync('.cache', { recursive: true });
	writeFileSync('.cache/slice.png', looked.images[0].data);

	// Reported once, not again.
	expect((await tool('bb_context')).envelope.userEdits).toBeUndefined();

	// The newest step is the user's: the AI may not take it back by accident.
	const refused = await rig.attempt('bb_undo');
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	await bb.eval(() => (Undo as any).undo());
	const undone = await tool('bb_undo');
	console.log(undone.text);
	expect(undone.envelope.changed!.removed).toHaveLength(4);
	expect(await bb.eval(() => [Cube.all.length, Group.all.length])).toEqual([0, 0]);
	expect(bb.errors).toEqual([]);
});
