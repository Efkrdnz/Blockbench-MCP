import type { Diff, Snapshot } from '@bbmcp/contract';
import { bone, cube, fixture, id, model } from '@bbmcp/contract/fixtures';
import { expect, test } from 'vitest';
import { fakeRunner, reply } from '../../core/testing.ts';
import feature from './index.ts';
import type { History } from './history.ts';
import { page } from './text.ts';
import type { View } from './view.ts';

const VIEW: View = { mode: 'edit', selected: [], paused: false, edited: {} };
const ask = async (snapshot: Snapshot, args: object = {}, view: Partial<View> = {}, tool = 'bb_context', history?: History) => {
	const { run } = fakeRunner(feature, snapshot, { 'context.view': () => reply({ ...VIEW, ...view }), 'context.entries': ({ after }: { after: number }) => ({ ...history, entries: history!.entries.filter((entry) => entry.rev > after) }) });
	return run(tool, args as Record<string, unknown>);
};
const text = async (...args: Parameters<typeof ask>) => {
	const envelope = await ask(...args);
	expect(envelope.error).toBeUndefined();
	return envelope.text!;
};

/** `wide` bones with `deep` cubes each. */
function big(wide: number, deep: number): Snapshot {
	const bones = Array.from({ length: wide }, (_, i) => bone(i + 1, `bone_${i}`, { index: i }));
	const cubes = bones.flatMap((parent, i) => Array.from({ length: deep }, (_, j) => cube(0x10000 + i * 1000 + j, `cube_${i}_${j}`, { parent: parent.ref, index: j })));
	return model({ bones, cubes });
}

test('a normal model is shown whole, the unusual is marked and the usual is not', async () => {
	const snapshot = fixture('creature');
	const head = snapshot.bones.find((b) => b.name === 'head')!, skull = snapshot.cubes.find((c) => c.name === 'skull')!;
	snapshot.meta.locks = [head.uuid];
	snapshot.cubes.find((c) => c.name === 'torso')!.visible = false;
	const out = await text(snapshot, {}, { selected: [skull.ref], edited: { [skull.uuid]: 12 } });
	for (const item of [...snapshot.bones, ...snapshot.cubes, ...snapshot.textures, ...snapshot.animations]) expect(out).toContain(item.ref);
	expect(out).toContain(`The user is in edit mode: selected ${skull.ref}`);
	expect(out).toMatch(/head~\w+ pivot 0,9,-4 \[LOCKED\]/);
	expect(out).toMatch(/skull~\w+ 8x5x6 at -4,7,-9 \[user edit, rev 12\]/);
	expect(out).toMatch(/torso~\w+ .*\[hidden\]/);
	expect(out).toMatch(/jaw~\w+ 8x2x6 at -4,5,-9$/m);
	expect(out).not.toMatch(/ rot 0,0,0|inflate|shad/);
	expect(out.length).toBeLessThan(2200);
});

test.each([[40, 20], [4, 400], [600, 1], [1, 900]])('%i bones with %i cubes each stay within the budget and add up', async (wide, deep) => {
	const out = await text(big(wide, deep));
	expect(out.length).toBeLessThanOrEqual(6000);
	const shown = (out.match(/^\s*cube_\S+ /gm) ?? []).length;
	const hidden = [...out.matchAll(/… .*?(\d+) cubes? (?:inside|more here)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
	expect(shown + hidden).toBe(wide * deep);
});

test('what the user selected or edited is opened first', async () => {
	const snapshot = big(40, 20);
	const chosen = snapshot.cubes.at(-1)!;
	expect(await text(snapshot)).not.toContain(`${chosen.ref} 1x1x1`);
	expect(await text(snapshot, {}, { selected: [chosen.ref] })).toContain(`${chosen.ref} 1x1x1`);
	expect(await text(snapshot, {}, { edited: { [chosen.uuid]: 3 } })).toContain('[user edit, rev 3]');
});

test('paging shows every part exactly once', async () => {
	const snapshot = big(1, 900);
	const seen: string[] = [];
	for (let skip = 0; ;) {
		const out = await text(snapshot, { parts: ['bone_0'], skip });
		expect(out.length).toBeLessThan(6100);
		seen.push(...[...out.matchAll(/cube_0_\d+~\w+/g)].map((match) => match[0]));
		const next = /skip: (\d+)$/.exec(out);
		if (!next) break;
		skip = Number(next[1]);
	}
	expect(seen).toEqual(snapshot.cubes.map((c) => c.ref));
});

test('details: faces of a cube, keys of an animation, users of a texture; a wrong handle refuses all', async () => {
	const snapshot = fixture('creature');
	const out = await text(snapshot, { parts: ['skull', 'animation.creature.bite', 'creature.png'] });
	expect(out).toMatch(/north: uv 6,23,14,28 on creature\.png~/);
	expect(out).toMatch(/really at x -4\.\.4, y 5\.075/);
	expect(out).toMatch(/jaw~\w+ rotation: 0 \[0,0,0\] \| /);
	expect(out).toMatch(/tail~\w+: north 35,41,37,43/);
	expect((await ask(snapshot, { parts: ['skull', 'nose'] })).error).toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('nose') });
	expect((await ask(snapshot, { parts: ['head'] })).ok).toBe(true);
});

const moved = (n: number, from: number, to: number): Diff => ({ added: [], removed: [], changed: [{ ref: `part_${n}~${id(n).slice(0, 6)}`, uuid: id(n), kind: 'cube', fields: { from: [[from, 0, 0], [to, 0, 0]] } }] });
const past = (entries: Partial<History['entries'][number]>[], oldest = 1): History => ({
	now: 1_000_000, rev: entries.length + oldest - 1, oldest,
	entries: entries.map((entry, i) => ({ rev: i + oldest, at: 1_000_000 - 90_000, actor: 'user', label: `step ${i + oldest}`, diff: moved(1, i, i + 1), mine: false, ...entry })),
});

test('steps come newest first with their author; `since` adds them up per author', async () => {
	const history = past([{}, {}, { actor: 'ai', mine: true, diff: moved(2, 0, 5) }, { actor: 'ai', diff: moved(3, 0, 5) }, { actor: 'external', diff: moved(1, 2, 9) }]);
	const steps = await text(model(), {}, {}, 'bb_changes', history);
	expect([...steps.matchAll(/^rev (\d) · ([^·]+) · 2 min ago/gm)].map((m) => [m[1], m[2]])).toEqual([['5', 'unknown author'], ['4', 'another AI session'], ['3', 'you'], ['2', 'the user'], ['1', 'the user']]);
	const net = await text(model(), { since: 0 }, {}, 'bb_changes', history);
	expect(net).toContain('By the user, 2 steps:\n  ~ cube part_1~000001: from [0,0,0] → [2,0,0]');
	expect(net).toContain('1 part was changed by more than one');
	expect(await text(model(), { since: 0, by: 'user' }, {}, 'bb_changes', history)).not.toContain('part_2');
	// Done and undone again is no change.
	expect(await text(model(), { since: 0 }, {}, 'bb_changes', past([{}, { diff: moved(1, 1, 0) }]))).toBe('No changes since rev 0.');
});

test('one part: by handle, by name, and after it was deleted', async () => {
	const gone: Diff = { added: [], changed: [], removed: [{ ref: 'part_1~000001', uuid: id(1), kind: 'cube' }] };
	const history = past([{}, { diff: moved(2, 0, 1) }, { diff: gone }]);
	for (const part of ['part_1~000001', 'old_name~000001', 'part_1', id(1)]) {
		const out = await text(model(), { part }, {}, 'bb_changes', history);
		expect([...out.matchAll(/^rev (\d)/gm)].map((m) => m[1]), part).toEqual(['3', '1']);
	}
	expect(await text(model(), { part: 'nothing' }, {}, 'bb_changes', history)).toContain('No such changes of nothing');
});

test('a history that was cut says where it begins; a revision from the future is refused', async () => {
	const history = past([{}, {}], 50);
	expect(await text(model(), {}, {}, 'bb_changes', history)).toContain('starts at rev 50');
	expect(await text(model(), { since: 49 }, {}, 'bb_changes', history)).not.toContain('starts at');
	expect(await text(model(), { since: 10 }, {}, 'bb_changes', history)).toContain('starts at rev 50');
	expect((await ask(model(), { since: 99 }, {}, 'bb_changes', history)).error!.code).toBe('BAD_INPUT');
});

test('pages end at whole lines and always move on', () => {
	const lines = ['a'.repeat(50), 'b'.repeat(5000), 'c'];
	expect(page(lines, 0, 100)).toEqual({ lines: ['a'.repeat(50)], rest: 1 });
	const second = page(lines, 1, 100);
	expect(second.rest).toBe(2);
	expect(second.lines[0].length).toBeLessThanOrEqual(200);
});
