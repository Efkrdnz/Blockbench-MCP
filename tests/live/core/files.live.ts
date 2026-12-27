import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});

test('save, close, open: the model and our notes come back', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'keeper', target: 'geckolib4.entity', texture_size: [64, 32] });
	await rig.tool('bb_build', { label: 'a', bones: [{ name: 'root', pivot: [0, 0, 0] }], cubes: [{ name: 'body', bone: 'root', from: [-2, 0, -2], size: [4, 5, 4] }] });
	await rig.plugin('core.meta', { label: 'Brief', patch: { stage: 'blockout', brief: { idea: 'a crate that bites' } } });
	await expect(rig.plugin('core.meta', { label: 'x', patch: { locks: [] } })).rejects.toMatchObject({ code: 'LOCKED' });
	expect((await rig.attempt('bb_project', { action: 'save' })).envelope.error!.code).toBe('BAD_INPUT');
	await rig.tool('bb_project', { action: 'save', path: 'models/keeper.bbmodel' });
	const file = join(rig.folder, 'models/keeper.bbmodel');
	expect(JSON.parse(readFileSync(file, 'utf8')).bbmcp).toMatchObject({ v: 1, target: 'geckolib4.entity', stage: 'blockout', brief: { idea: 'a crate that bites' } });
	expect(await rig.bb.eval(() => [(Project as any).saved, (Project as any).save_path])).toEqual([true, file]);
	const before = await rig.tool('bb_context');

	await rig.reset();
	const opened = await rig.tool('bb_project', { action: 'open', path: 'models/keeper.bbmodel' });
	expect(opened.text).toMatch(/Opened: keeper~/);
	const after = await rig.tool('bb_context');
	const body = (text: string) => text.split('\n').slice(1).join('\n');
	expect(body(after.text)).toBe(body(before.text));
	expect(after.envelope.externalEdits).toBeUndefined();
	expect((await rig.tool('bb_status')).text).toContain('geckolib4.entity');

	// A second save goes to the same file without asking; somebody else's file is protected.
	await rig.tool('bb_project', { action: 'save' });
	writeFileSync(join(rig.folder, 'other.bbmodel'), 'precious');
	expect((await rig.attempt('bb_project', { action: 'save', path: 'other.bbmodel' })).isError).toBe(true);
	expect(readFileSync(join(rig.folder, 'other.bbmodel'), 'utf8')).toBe('precious');
});

test('paths outside the working folder are refused', async () => {
	for (const path of ['../escape.bbmodel', '/tmp/escape.bbmodel']) {
		const refused = await rig.attempt('bb_project', { action: 'save', path });
		expect(refused.envelope.error!.message).toContain('outside');
	}
	expect(existsSync('/tmp/escape.bbmodel')).toBe(false);
	expect(rig.bb.dialogs).toEqual([]);
});

test('opening a file is never mistaken for an edit, however slowly its pictures load', async () => {
	for (let i = 0; i < 5; i++) {
		for (const name of ['creature', 'block'] as const) {
			await rig.reset();
			await rig.open(name);
			const { sync } = await rig.plugin('core.snapshot');
			expect(sync!.rev, `${name}, round ${i}`).toBe(0);
		}
	}
});
