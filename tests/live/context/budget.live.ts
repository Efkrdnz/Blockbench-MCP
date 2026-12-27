import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});

/** Our own text stays under 6000 characters, the news of the core comes on top. */
const LIMIT = 6000;
const own = (text: string) => text.split(/\n(?=THE USER EDITED|Changed outside|Changed by)/)[0].length;

test('a long session on a 240-cube model stays within the budget, and nothing gets lost', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'fortress', target: 'geckolib4.entity', texture_size: [256, 256] });
	const wings = Array.from({ length: 12 }, (_, i) => `wing_${i}`);
	await rig.tool('bb_build', {
		label: 'fortress',
		bones: [{ name: 'root', pivot: [0, 0, 0] }, ...wings.map((name, i) => ({ name, parent: 'root', pivot: [i * 8, 0, 0] }))],
		cubes: Array.from({ length: 240 }, (_, i) => ({ name: `stone_${i}`, bone: wings[i % 12], from: [(i % 12) * 8, Math.floor(i / 12) * 2, 0], size: [6, 2, 6] })),
	});
	const first = await rig.tool('bb_context');
	expect(own(first.text)).toBeLessThan(LIMIT + 200);
	expect(first.text).toContain('240 cubes');
	expect(first.text).toMatch(/wing_11~\w+ pivot 88,0,0 … 20 cubes inside/);

	// 150 edits by the user while the AI looks only now and then.
	let worst = 0, reported = 0, slowest = 0;
	for (let i = 0; i < 150; i++) {
		await rig.user(`Move ${i}`, (n: number) => {
			const cube = Cube.all[(n * 7) % 240];
			cube.from[1] += 1;
			cube.to[1] += 1;
		}, i);
		if (i % 10 !== 9) continue;
		const start = performance.now();
		const answer = await rig.tool(i % 20 === 9 ? 'bb_context' : 'bb_changes');
		slowest = Math.max(slowest, performance.now() - start);
		worst = Math.max(worst, answer.text.length);
		expect(own(answer.text)).toBeLessThan(LIMIT + 200);
		reported += answer.envelope.userEdits!.changed.length;
	}
	expect(reported).toBe(150);
	// Ours plus up to 24 lines of news.
	expect(worst).toBeLessThan(9000);
	expect(slowest).toBeLessThan(1000);

	// Everything can still be read page by page, each line once.
	const pages = async (tool: string, args: object) => {
		const lines: string[] = [];
		for (let skip = 0, i = 0; ; i++) {
			const { text } = await rig.tool(tool, { ...args, skip });
			expect(text.length).toBeLessThan(LIMIT + 300);
			const next = /skip: (\d+)$/.exec(text);
			lines.push(...text.split('\n').slice(1).filter((line) => !line.startsWith('…')));
			if (!next) return { lines, pages: i + 1 };
			skip = Number(next[1]);
		}
	};
	const net = await pages('bb_changes', { since: 1, by: 'user' });
	expect(net.lines.filter((line) => line.includes('~ cube'))).toHaveLength(150);
	expect(new Set(net.lines).size).toBe(net.lines.length);
	const wing = first.text.match(/wing_3~\w+/)![0];
	const detail = await pages('bb_context', { parts: [wing] });
	expect(detail.lines.filter((line) => /stone_\d+~/.test(line))).toHaveLength(20);
	const all = await pages('bb_context', { parts: ['root'] });
	expect(all.lines.filter((line) => /stone_\d+~/.test(line))).toHaveLength(240);
	expect(all.pages).toBeGreaterThan(1);
}, 120_000);

test('a flat pile of cubes says how to go on, and going on works', async () => {
	await rig.reset();
	await rig.tool('bb_project', { action: 'new', name: 'pile', target: 'java_block.1_20_1' });
	await rig.tool('bb_build', { label: 'pile', cubes: Array.from({ length: 200 }, (_, i) => ({ name: `chip_${i}`, from: [i % 16, 0, Math.floor(i / 16)], size: [1, 1, 1] })) });
	const { text } = await rig.tool('bb_context');
	const [, left, skip] = /… (\d+) cubes more here: skip: (\d+)/.exec(text)!;
	expect(Number(left) + Number(skip)).toBe(200);
	expect(text).not.toContain(`chip_${skip}~`);
	expect((await rig.tool('bb_context', { skip: Number(skip) })).text.split('\n')[1]).toContain(`chip_${skip}~`);
	expect((await rig.attempt('bb_context', { skip: 999 })).envelope.error!.code).toBe('BAD_INPUT');
});

test('reading leaves no trace in the project', async () => {
	await rig.reset();
	await rig.open('creature');
	const state = () => rig.bb.eval(() => ({ steps: Undo.history.length, saved: (Project as any).saved, model: (Codecs as any).project.compile().replace(/"(creation_time|modified_time)":\s*\d+/g, '') }));
	const before = await state();
	await rig.tool('bb_context');
	await rig.tool('bb_context', { parts: ['head', 'torso~c00000', 'animation.creature.bite'] });
	await rig.tool('bb_changes', { since: 0 });
	expect(await state()).toEqual(before);
});
