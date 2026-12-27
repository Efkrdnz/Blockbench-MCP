import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

const box = (name: string, extra: object = {}) => ({ label: name, cubes: [{ name, from: [0, 0, 0], size: [2, 2, 2] }], ...extra });

test('two AI sessions share one Blockbench and see each other', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'shared', target: 'geckolib4.entity' });
	const second = await rig.another();
	await second.tool('bb_context');
	await rig.tool('bb_build', box('mine'));
	const answer = await second.tool('bb_build', box('theirs'));
	expect(answer.envelope.peerEdits!.added.map((a) => a.ref.split('~')[0])).toEqual(['mine']);
	expect(answer.envelope.userEdits).toBeUndefined();
	expect(answer.envelope.changed!.added).toHaveLength(1);
	// Fired together, both land, each as its own step.
	const [a, b] = await Promise.all([rig.attempt('bb_build', box('p1')), second.attempt('bb_build', box('p2'))]);
	expect([a.isError, b.isError]).toEqual([false, false]);
	expect(await rig.bb.eval(() => (Undo as any).history.length)).toBe(4);
	await second.close();
});

test('when the session that hosts the hub ends, another one takes over', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'relay', target: 'geckolib4.entity' });
	const second = await rig.another('survivor');
	await second.tool('bb_status');
	// Whichever of the two hosts the hub: end the first one, the other must go on.
	const third = await rig.another('later');
	await third.tool('bb_context');
	await second.close();
	expect((await third.tool('bb_build', box('after'))).isError).toBe(false);
	expect((await rig.tool('bb_context')).envelope.peerEdits!.added).toHaveLength(1);
});

test('several projects: the handle is required, and the user keeps their tab', async () => {
	const made = await rig.tool('bb_project', { action: 'new', name: 'first', target: 'java_block.1_20_1' });
	await rig.tool('bb_project', { action: 'new', name: 'second', target: 'geckolib4.entity' });
	const vague = await rig.attempt('bb_context');
	expect(vague.envelope.error!.code).toBe('AMBIGUOUS');
	expect(vague.text).toContain('second~');
	const first = /first~[0-9a-f]{6}/.exec(made.text)![0];
	const active = () => rig.bb.eval(() => (Project as any).name);
	const built = await rig.tool('bb_build', { project: first, ...box('quiet') });
	expect(built.envelope.project).toBe(first);
	expect(await active()).toBe('second');
	expect(await rig.bb.eval(() => ModelProject.all.map((p) => p.elements.length))).toEqual([1, 0]);
	expect((await rig.tool('bb_look', { project: first })).images).toHaveLength(1);
	expect(await active()).toBe('second');
	await rig.tool('bb_project', { action: 'select', project: first });
	expect(await active()).toBe('first');
	expect(await rig.bb.eval(() => (Project as any).java_block_version)).toBe('1.9.0');
});

test('after the plugin restarts, old knowledge is declared void instead of silently wrong', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'again', target: 'geckolib4.entity' });
	await rig.tool('bb_build', box('one'));
	await rig.bb.eval(async () => {
		const { Plugins } = window as any;
		const plugin = Plugins.all.find((p: any) => p.id === 'blockbench_mcp');
		await plugin.reload();
		// The line comes back a moment later. A call in between is answered with NO_BLOCKBENCH, which is right but not the point here.
		while ((window as any).__bbmcp?.connection.state !== 'connected') await new Promise((resolve) => setTimeout(resolve, 20));
	});
	const answer = await rig.tool('bb_context');
	expect(answer.envelope.reset).toBe(true);
	expect(answer.text).toContain('out of date');
	expect((await rig.tool('bb_build', box('two'))).envelope.reset).toBeUndefined();
	expect(await rig.bb.eval(() => Object.keys(settings).filter((key) => key.startsWith('blockbench_mcp')).length)).toBe(3);
});

test('no project, wrong arguments and unknown handles give usable answers', async () => {
	expect((await rig.attempt('bb_context')).envelope.error!.code).toBe('NO_PROJECT');
	await rig.tool('bb_project', { action: 'new', name: 'errors', target: 'geckolib4.entity' });
	const bad = await rig.attempt('bb_build', { label: 'x', cubes: [{ name: 'x', from: [0, 0], size: [1, 1, 1] }], colour: 'red' });
	expect(bad.envelope.error!.code).toBe('BAD_INPUT');
	expect(bad.text).toMatch(/cubes\.0\.from/);
	const lost = await rig.attempt('bb_build', box('x', { cubes: [{ name: 'x', bone: 'leg', from: [0, 0, 0], size: [1, 1, 1] }] }));
	expect(lost.envelope.error!.code).toBe('NOT_FOUND');
	expect(await rig.bb.eval(() => Cube.all.length)).toBe(0);
	expect(await rig.attempt('bb_script', { label: 'x', code: '1' }).then((a) => a.isError)).toBe(true);
});
