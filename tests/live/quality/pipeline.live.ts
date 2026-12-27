import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

/**
 * The gates against the real tools of the other features, from the first cube to the files of a mod.
 * Runs wherever all of them are present, so it starts working once the branches are merged.
 */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	await rig.reset();
});
afterAll(() => rig?.close());

test('brief, shape, outline, paint, export: every gate opens when its work is done, and not before', async (context) => {
	const known = (await rig.client.listTools()).tools.map((tool) => tool.name);
	const missing = ['bb_look', 'bb_uv', 'bb_texture', 'bb_paint', 'bb_export', 'bb_edit'].filter((name) => !known.includes(name));
	const silhouettes = JSON.stringify((await rig.client.listTools()).tools.find((tool) => tool.name === 'bb_look')).includes('silhouette');
	if (missing.length || !silhouettes) return context.skip(`not merged yet: ${[...missing, ...(silhouettes ? [] : ['silhouettes'])].join(', ')}`);

	mkdirSync(join(rig.folder, 'src/main/resources'), { recursive: true });
	writeFileSync(join(rig.folder, 'build.gradle'), "plugins { id 'net.neoforged.moddev' }");
	writeFileSync(join(rig.folder, 'gradle.properties'), 'minecraft_version=1.21.1\nmod_id=frogs');

	await rig.tool('bb_project', { action: 'new', name: 'snail', target: 'geckolib4.entity', texture_size: [64, 64] });
	expect((await rig.tool('bb_brief', { idea: 'A snail that carries a lantern as its shell', focal_point: 'the lantern' })).text).toContain('Stage brief');
	await rig.tool('bb_brief', { stage: 'blockout' });
	await rig.tool('bb_build', {
		label: 'snail',
		bones: [{ name: 'body', pivot: [0, 0, 0] }, { name: 'shell', parent: 'body', pivot: [0, 3, 2] }, { name: 'eyes', parent: 'body', pivot: [0, 3, -6] }],
		cubes: [
			{ name: 'foot', bone: 'body', from: [-2, 0, -7], size: [4, 3, 14] },
			{ name: 'lantern', bone: 'shell', from: [-4, 2, -2], size: [8, 9, 8] },
			{ name: 'eye_left', bone: 'eyes', from: [-2, 2, -7], size: [1, 4, 1] },
			{ name: 'eye_right', bone: 'eyes', from: [1, 2, -7], size: [1, 3, 1] },
		],
	});
	await rig.tool('bb_uv', { action: 'pack' });
	await rig.tool('bb_texture', { action: 'create', name: 'snail' });
	const paint = { label: 'base', steps: [['foot', '#8a6f4d'], ['lantern', '#c9822b'], ['eye_left', '#b59a6b'], ['eye_right', '#b59a6b']].map(([cube, color]) => ({ op: 'fill', on: `${cube}.all`, color })) };

	// An ordinary picture is no silhouette.
	await rig.tool('bb_look');
	expect((await rig.attempt('bb_paint', paint)).envelope.error).toMatchObject({ code: 'GATE' });
	expect((await rig.attempt('bb_brief', { stage: 'colour_block' })).envelope.error).toMatchObject({ code: 'GATE' });
	await rig.tool('bb_look', { show: 'silhouette' });
	expect((await rig.tool('bb_brief', { stage: 'colour_block' })).text).toContain('Stage colour_block');
	await rig.tool('bb_paint', paint);
	const judged = await rig.tool('bb_review', { stage: 'final' });
	expect(judged.text).toContain('tex.flat');

	// Two parts in the same place, in different colours: the export waits. Asking whether it would fit does not.
	const { envelope } = await rig.tool('bb_build', { label: 'patch', cubes: [{ name: 'patch', bone: 'shell', from: [-4, 4, -2], size: [8, 4, 3] }] });
	await rig.tool('bb_uv', { action: 'pack' });
	await rig.tool('bb_paint', { label: 'patch', steps: [{ op: 'fill', on: 'patch.all', color: '#3a5f8a' }] });
	const refused = await rig.attempt('bb_export');
	expect(refused.envelope.error).toMatchObject({ code: 'GATE' });
	expect(refused.text).toContain('geo.zfight');
	expect((await rig.attempt('bb_export', { check_only: true })).envelope.error?.code).not.toBe('GATE');
	const ref = envelope.changed!.added.find((item) => item.ref.startsWith('patch'))!.ref;
	await rig.user('Delete patch', (gone: string) => Cube.all.find((cube) => cube.name === gone)!.remove(), ref.split('~')[0]);
	expect((await rig.tool('bb_export')).text).toContain('equal to the model');
});
