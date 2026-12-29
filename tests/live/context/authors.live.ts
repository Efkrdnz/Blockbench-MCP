import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig, type ToolAnswer } from '../harness/rig.ts';
import { hand, png, wait } from './user.ts';

let rig: Rig;
let user: ReturnType<typeof hand>;
beforeAll(async () => {
	rig = await openRig({ env: { BBMCP_ALLOW_SCRIPT: '1' } });
	await rig.bb.eval(() => (settings.blockbench_mcp_script.value = true));
	user = hand(rig);
});
afterAll(async () => {
	await rig?.bb.eval(() => (settings.blockbench_mcp_script.value = false));
	await rig?.close();
});
beforeEach(async () => {
	await rig.reset();
	await rig.open('creature');
	await rig.tool('bb_context');
});

const script = (code: string) => rig.attempt('bb_script', { label: 'x', code });
/** The change is the user's, and nobody else is named for anything. */
function byUserOnly({ envelope }: ToolAnswer) {
	expect(envelope.externalEdits).toBeUndefined();
	expect(envelope.peerEdits).toBeUndefined();
	expect(envelope.changed).toBeUndefined();
	expect(envelope.userEdits).toBeDefined();
	return envelope.userEdits!;
}
const quiet = ({ envelope }: ToolAnswer) => expect([envelope.userEdits, envelope.externalEdits, envelope.peerEdits, envelope.changed]).toEqual([undefined, undefined, undefined, undefined]);
/** Every author in the history, from the AI's own tool. */
const authors = async () => [...new Set([...(await rig.tool('bb_changes')).text.matchAll(/^rev \d+ · ([^·]+) ·/gm)].map((m) => m[1]))].sort();
const select = (name: string) => rig.bb.eval((n: string) => void Cube.all.find((c) => c.name === n)!.select(), name);

test('dragging a position slider: read in the middle and at the end, always the user', async () => {
	await select('skull');
	await wait(150);
	const slider = await user.at('.toolbar .nslide_tool[toolbar_item="slider_pos_y"] .nslide, [toolbar_item="slider_pos_y"] .nslide');
	let middle: ToolAnswer | undefined;
	await user.drag(slider, 60, 0, async () => {
		expect(await rig.bb.eval(() => !!Undo.current_save)).toBe(true);
		middle = await rig.tool('bb_context');
	});
	expect(byUserOnly(middle!).changed[0].ref).toMatch(/^skull~/);
	await rig.bb.eval(() => {
		const cube = Cube.all.find((c) => c.name === 'skull')!;
		Undo.initEdit({ elements: [cube] });
		cube.from[0] -= 1;
		Undo.finishEdit('More');
	});
	byUserOnly(await rig.tool('bb_context'));
	expect(await authors()).toEqual(['the user']);
});

test('a brush stroke read halfway is the user\'s, not a change of unknown origin', async () => {
	const at = await rig.bb.eval(async () => {
		Modes.options.paint.select();
		(window as any).BarItems.brush_tool.select();
		Texture.all[0].select();
		(window as any).ColorPanel?.set?.('#ff00ff');
		await new Promise((resolve) => setTimeout(resolve, 300));
		const box = (window as any).Preview.selected.canvas.getBoundingClientRect();
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	});
	try {
		let middle: ToolAnswer | undefined;
		await user.drag(at, 8, 4, async () => void (middle = await rig.tool('bb_context')));
		const edits = byUserOnly(middle!);
		expect(edits.changed.map((item) => item.kind)).toEqual(['texture']);
		expect(edits.changed[0].fields.pixels).toBeDefined();
		const rest = await rig.tool('bb_context');
		expect(rest.envelope.externalEdits).toBeUndefined();
		expect(await authors()).toEqual(['the user']);
	} finally {
		await rig.bb.eval(() => void Modes.options.edit.select());
	}
});

test('Ctrl+Z on an AI step, pixels included, is the user\'s decision', async () => {
	await rig.tool('bb_build', { label: 'horn', cubes: [{ name: 'horn', bone: 'head', from: [0, 14, -6], size: [1, 2, 1] }] });
	await rig.bb.eval(() => (document.activeElement as HTMLElement | null)?.blur());
	await user.key('z', 'KeyZ', 90, 2);
	expect(await rig.bb.eval(() => Cube.all.some((c) => c.name === 'horn'))).toBe(false);
	const edits = byUserOnly(await rig.tool('bb_context'));
	expect(edits.removed.map((item) => item.ref.split('~')[0])).toEqual(['horn']);
});

test('dragging a keyframe in the timeline', async () => {
	const at = await rig.bb.eval(async () => {
		Modes.options.animate.select();
		const clip = (window as any).Animation.all[0];
		clip.select();
		await new Promise((resolve) => setTimeout(resolve, 200));
		const head = Group.all.find((g) => g.name === 'head')!;
		(head as any).select();
		clip.getBoneAnimator(head).select();
		await new Promise((resolve) => setTimeout(resolve, 400));
		const key = clip.getBoneAnimator(head).rotation.find((k: any) => k.time === 0);
		const mark = document.getElementById(key.uuid)!;
		// The timeline stays scrolled from project to project.
		for (let box: HTMLElement | null = mark; box; box = box.parentElement) box.scrollLeft = 0;
		await new Promise((resolve) => setTimeout(resolve, 200));
		const box = mark.getBoundingClientRect();
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	});
	try {
		await user.drag(at, 40, 0);
		await wait(50);
		const answer = await rig.tool('bb_context');
		const [change] = byUserOnly(answer).changed;
		expect(change.kind).toBe('animation');
		const moved = Object.entries(change.fields).filter(([key]) => /^head~.*rotation@/.test(key));
		// Gone from its old tick, there at a new one.
		expect(moved.map(([, [from, to]]) => [from === null, to === null]).sort()).toEqual([[false, true], [true, false]]);
		expect(answer.text).toMatch(/The user is in animate mode: .*animation animation\.creature\.idle~/);
		expect(answer.text).toContain('keyframes head~');
		expect(await authors()).toEqual(['the user']);
	} finally {
		await rig.bb.eval(() => void Modes.options.edit.select());
	}
});

test('an imported texture belongs to the user as a whole, also when the AI asks at once', async () => {
	const file = join(rig.folder, 'moss.png');
	writeFileSync(file, await png(rig, 64, 64, '#5a7d3c'));
	for (const pause of [0, 400]) {
		await rig.bb.eval((path: string) => void (new Texture() as any).fromPath(path).add(true), file);
		await wait(pause);
		const edits = byUserOnly(await rig.tool('bb_context'));
		expect(edits.added.map((item) => [item.kind, item.ref.split('~')[0]])).toEqual([['texture', 'moss.png']]);
		quiet(await rig.tool('bb_context'));
		expect(await authors()).toEqual(['the user']);
		await rig.bb.eval(() => void (Undo as any).undo());
		await wait(200);
		await rig.tool('bb_context');
	}
});

test('a texture changed on disk is reported as such, and never as the user or the AI', async () => {
	const file = join(rig.folder, 'bark.png');
	writeFileSync(file, await png(rig, 64, 64, '#6b4a2b'));
	await rig.bb.eval((path: string) => void (new Texture() as any).fromPath(path).add(true), file);
	await wait(300);
	await rig.tool('bb_context');
	const { rev } = (await rig.tool('bb_context')).envelope;
	// The user happens to be clicking around at the same moment.
	writeFileSync(file, await png(rig, 64, 64, '#2b4a6b'));
	for (let i = 0; i < 6; i++) {
		await user.tap();
		await wait(100);
	}
	const answer = await rig.tool('bb_context');
	expect(answer.envelope.userEdits).toBeUndefined();
	expect(answer.envelope.externalEdits!.changed).toMatchObject([{ kind: 'texture', fields: { pixels: [null, { count: 4095 }] } }]);
	const history = await rig.tool('bb_changes', { since: rev, by: 'other' });
	expect(history.text).toContain('By unknown author');
	expect((await rig.tool('bb_changes', { by: 'other' })).text).toContain('Reload bark.png from disk');
	expect((await rig.tool('bb_changes', { since: rev, by: 'me' })).text).toContain('No such changes');
});

test('"Change file" on an existing texture is the user\'s', async () => {
	const [one, two] = ['one.png', 'two.png'].map((name) => join(rig.folder, name));
	writeFileSync(one, await png(rig, 64, 64, '#803020'));
	writeFileSync(two, await png(rig, 64, 64, '#208030'));
	await rig.bb.eval((path: string) => void (new Texture() as any).fromPath(path).add(true), one);
	await wait(300);
	await rig.tool('bb_context');
	await rig.bb.eval((path: string) => void (Texture.all.at(-1) as any).fromFile({ path, name: 'two.png' }), two);
	const [change] = byUserOnly(await rig.tool('bb_context')).changed;
	expect(change.fields.pixels[1]).toMatchObject({ count: 4095 });
	expect(change.fields.name).toEqual(['one.png', 'two.png']);
});

test('the project settings dialog, confirmed with the mouse', async () => {
	const settle = async (values: object) => {
		await rig.bb.eval(async (wanted: object) => {
			(window as any).BarItems.project_window.click();
			await new Promise((resolve) => setTimeout(resolve, 300));
			Dialog.open.form.setValues(wanted);
		}, values);
		await user.clickOn('dialog .button_bar .confirm_btn');
		await wait(100);
	};
	// GeckoLib brings its own dialog.
	await settle({ texture_size: [128, 128] });
	const [sizes] = byUserOnly(await rig.tool('bb_context')).changed.filter((item) => item.kind === 'project');
	expect(sizes.fields.uvSize).toEqual([[64, 64], [128, 128]]);

	await rig.reset();
	await rig.open('block');
	await rig.tool('bb_context');
	await settle({ java_block_version: '1.21.6' });
	const [change] = byUserOnly(await rig.tool('bb_context')).changed;
	expect(change.fields.javaBlockVersion).toEqual(['1.9.0', '1.21.6']);
	// That one has no undo step at all.
	expect(await rig.bb.eval(() => Undo.history.length)).toBe(0);
	expect((await rig.tool('bb_changes')).text).toContain('Change project settings');
});

test('changes without an undo step: the user after real input, unknown without it', async () => {
	const nudge = () => rig.bb.eval(() => void (Cube.all.find((c) => c.name === 'torso')!.from[0] -= 1));
	await nudge();
	const alone = await rig.tool('bb_context');
	expect(alone.envelope.userEdits).toBeUndefined();
	expect(alone.envelope.externalEdits!.changed).toHaveLength(1);
	for (const pause of [0, 400]) {
		await nudge();
		await user.tap();
		await wait(pause);
		expect(byUserOnly(await rig.tool('bb_context')).changed).toHaveLength(1);
	}
});

test('an edit without an undo step is still protected from the AI', async () => {
	const torso = () => rig.bb.eval(() => Cube.all.find((c) => c.name === 'torso')!.from[0]);
	await rig.bb.eval(() => void (Cube.all.find((c) => c.name === 'torso')!.from[0] = -9));
	await user.tap();
	const refused = await script(`ctx.cube('torso').from[0] = -3;`);
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	expect(refused.envelope.error!.message).toContain('The user');
	expect(refused.envelope.userEdits!.changed[0].fields.from).toEqual([[-5, 4, -4], [-9, 4, -4]]);
	expect(await torso()).toBe(-9);
	// Now the AI knows, and one call is one step again.
	const steps = () => rig.bb.eval(() => Undo.history.length);
	const before = await steps();
	expect((await script(`ctx.cube('torso').from[0] = -8;`)).isError).toBe(false);
	expect(await steps()).toBe(before + 1);
});

test('two tabs: edits stay with their project and their author', async () => {
	copyFileSync(join(rig.folder, 'creature.bbmodel'), join(rig.folder, 'twin.bbmodel'));
	await rig.reset();
	await rig.open('creature');
	await rig.open('block');
	const status = (await rig.tool('bb_status')).text;
	const [creature, block] = ['creature', 'block'].map((name) => new RegExp(`${name}~[0-9a-f]{6}`).exec(status)![0]);
	await rig.tool('bb_context', { project: creature });
	await rig.tool('bb_context', { project: block });
	const go = (name: string) => rig.bb.eval((n: string) => void ModelProject.all.find((p) => p.name === n)!.select(), name);

	await go('creature');
	await rig.user('Move', () => void (Cube.all.find((c) => c.name === 'skull')!.from[1] -= 1));
	// Without an undo step, and the tab is left before anybody compares.
	await rig.bb.eval(() => void (Cube.all.find((c) => c.name === 'torso')!.to[1] += 1));
	await user.tap();
	await go('block');
	await rig.user('Move', () => void (Cube.all[0].to[1] -= 1));

	const inBlock = await rig.tool('bb_context', { project: block });
	expect(byUserOnly(inBlock).changed).toHaveLength(1);
	const inCreature = await rig.tool('bb_context', { project: creature });
	expect(byUserOnly(inCreature).changed.map((item) => item.ref.split('~')[0]).sort()).toEqual(['skull', 'torso']);
	expect(inCreature.text).toContain('The user is on another tab');
	expect(await rig.bb.eval(() => (Project as any).name)).toBe('block');
	quiet(await rig.tool('bb_context', { project: creature }));
});

test('while the AI works and the user clicks and types, nothing of the AI is blamed on the user', async () => {
	const before = (await rig.tool('bb_context')).envelope.rev!;
	let stop = false;
	const fidget = (async () => {
		while (!stop) {
			await user.tap();
			await user.click(560, 640);
			await wait(20);
		}
	})();
	for (let i = 0; i < 12; i++) {
		await rig.tool('bb_build', { label: `spike ${i}`, cubes: [{ name: `spike_${i}`, bone: 'body', from: [i % 5, 10, i % 3], size: [1, 2, 1] }] });
		if (i % 3 === 2) await rig.tool('bb_undo');
	}
	stop = true;
	await fidget;
	await wait(400);
	quiet(await rig.tool('bb_context'));
	const { text } = await rig.tool('bb_changes', { since: before });
	expect(text).toContain('By you');
	expect(text).not.toContain('By the user');
	expect(text).not.toContain('unknown');
	expect(await authors()).toEqual(['you']);
});

test('no errors of ours, no dialogs', () => {
	// Blockbench itself stumbles when the last project closes.
	expect(rig.bb.errors.filter((error: string) => /blockbench_mcp\.js|\[bbmcp\]/.test(error))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
});
