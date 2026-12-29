import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';
import { hand, wait } from './user.ts';

let rig: Rig;
let user: ReturnType<typeof hand>;
beforeAll(async () => {
	rig = await openRig();
	user = hand(rig);
	mkdirSync('.cache/context', { recursive: true });
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(async () => {
	await rig.reset();
	await rig.open('creature');
	await rig.bb.eval(() => void Modes.options.edit.select());
	await rig.tool('bb_context');
	await wait(100);
});
const PANEL = '#panel_blockbench_mcp';
const panel = () => rig.bb.eval((query: string) => (document.querySelector(query) as HTMLElement).innerText, PANEL) as Promise<string>;
const picture = async (name: string) => writeFileSync(`.cache/context/${name}.png`, await rig.bb.windowShot());
const pause = `${PANEL} .bbmcp_buttons button:first-child`;
const lock = `${PANEL} .bbmcp_buttons button:last-child`;
const horn = (name = 'horn') => ({ label: `Add ${name}`, cubes: [{ name, bone: 'head', from: [0, 14, -6], size: [1, 2, 1] }] });

test('shows who is connected, what the AI did and what it has not seen yet', async () => {
	// The hub learns the client's own name only at a reconnect.
	expect(await panel()).toMatch(/(live-test 1\.0\.0|AI) is waiting/);
	expect(await panel()).toContain('The AI knows about all your edits.');
	await rig.tool('bb_build', horn());
	await rig.user('Move', () => void (Cube.all[0].from[0] -= 1));
	await rig.user('Move', () => void (Cube.all[1].from[0] -= 1));
	await wait(100);
	expect(await panel()).toMatch(/last 2 edits with its next step/);
	expect(await panel()).toMatch(/Add horn\s+1\s+now/);
	await picture('panel');
	await rig.tool('bb_context');
	await wait(100);
	expect(await panel()).toContain('The AI knows about all your edits.');
	// A click on a step selects what it touched.
	await user.clickOn(`${PANEL} .bbmcp_row`);
	await wait(50);
	expect(await rig.bb.eval(() => Outliner.selected.map((node) => node.name))).toEqual(['horn']);
});

test('pause: reading works, writing does not, and resume lifts it', async () => {
	await user.clickOn(pause);
	await wait(50);
	expect(await panel()).toContain('Paused');
	const read = await rig.tool('bb_context');
	expect(read.text).toContain('PAUSED');
	const refused = await rig.attempt('bb_build', horn());
	expect(refused.envelope.error).toMatchObject({ code: 'USER_BUSY', message: expect.stringContaining('paused') });
	expect(await rig.bb.eval(() => Cube.all.length)).toBe(10);
	await wait(50);
	await picture('paused');
	await user.clickOn(pause);
	expect((await rig.tool('bb_build', horn())).isError).toBe(false);
});

test('lock the selection, the AI is refused and told; unlock from the list', async () => {
	await rig.bb.eval(() => void (Group.all.find((g) => g.name === 'head') as any).select());
	await wait(100);
	expect(await panel()).toContain('Lock head');
	await user.clickOn(lock);
	await wait(50);
	expect(await panel()).toMatch(/Locked for the AI[\s\S]*head/);
	await picture('locked');
	const seen = await rig.tool('bb_context');
	expect(seen.text).toMatch(/Locked by the user, everything inside included: head~/);
	expect(seen.text).toMatch(/head~\w+ pivot 0,9,-4 \[LOCKED\]/);
	// The lock itself is news, and it is the user's.
	expect(seen.envelope.userEdits!.changed[0].fields.locks[0]).toBeNull();
	expect((await rig.attempt('bb_build', horn())).envelope.error!.code).toBe('LOCKED');
	// The line about the refusal pushes the list down. Click where the button ends up.
	await expect.poll(panel).toContain('Last call was refused');
	await user.clickOn(`${PANEL} .bbmcp_unlock`);
	await expect.poll(panel).not.toContain('Locked for the AI');
	expect((await rig.tool('bb_build', horn())).isError).toBe(false);
});

test('the lock button follows the mode: texture while painting, animation while animating', async () => {
	await rig.bb.eval(() => {
		Modes.options.paint.select();
		Texture.all[0].select();
	});
	await wait(100);
	expect(await panel()).toContain('Lock creature.png');
	await rig.bb.eval(() => {
		Modes.options.animate.select();
		(window as any).Animation.all[1].select();
	});
	await wait(100);
	expect(await panel()).toContain('Lock animation.creature.bite');
	await user.clickOn(lock);
	expect((await rig.tool('bb_context')).text).toMatch(/animation animation\.creature\.bite~\w+ .*\[LOCKED\]/);
	await picture('animate');
});

test('several open tabs: the panel speaks about the one in front', async () => {
	await rig.tool('bb_build', horn());
	await rig.open('block');
	await wait(100);
	expect(await panel()).not.toContain('Add horn');
	await rig.bb.eval(() => void ModelProject.all[0].select());
	await wait(100);
	expect(await panel()).toContain('Add horn');
});

test('unloading the plugin takes everything of ours along', async () => {
	const traces = () =>
		rig.bb.eval(() => {
			const { BarItems, Panels } = window as any;
			const menus = [Cube, Group, Texture, (window as any).Animation].map((type: any) => type.prototype.menu.structure.filter((item: any) => /blockbench_mcp/.test(item?.id ?? item)).length);
			return { menus, panels: Object.keys(Panels).filter((id) => id === 'blockbench_mcp').length, nodes: document.querySelectorAll('#panel_blockbench_mcp').length, actions: Object.keys(BarItems).filter((id) => id.startsWith('blockbench_mcp')).length, wrapped: /original/.test(String((Texture.prototype as any).refresh)) || (Texture.prototype as any).refresh.toString().includes('apply(this') };
		});
	const loaded = await traces();
	expect(loaded).toEqual({ menus: [1, 1, 1, 1], panels: 1, nodes: 1, actions: 2, wrapped: true });
	const plugin = (method: string) => rig.bb.eval(async (name: string) => void (await (window as any).Plugins.all.find((p: any) => p.id === 'blockbench_mcp')[name]()), method);
	for (let i = 0; i < 2; i++) await plugin('reload');
	expect(await traces()).toEqual(loaded);
	await rig.bb.eval(() => (window as any).Plugins.all.find((p: any) => p.id === 'blockbench_mcp').onunload());
	expect(await traces()).toEqual({ menus: [0, 0, 0, 0], panels: 0, nodes: 0, actions: 0, wrapped: false });
	await rig.bb.eval(() => (window as any).Plugins.all.find((p: any) => p.id === 'blockbench_mcp').onload());
	expect((await rig.tool('bb_context')).envelope.reset).toBe(true);
});

test('no errors of ours, no dialogs', () => {
	expect(rig.bb.errors.filter((error: string) => /blockbench_mcp\.js|\[bbmcp\]|\[Vue/.test(error))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
});
