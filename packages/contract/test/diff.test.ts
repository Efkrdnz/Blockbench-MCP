import { expect, test } from 'vitest';
import { boxUvFaces, decode, diffSnapshots, encode, faceDensity, faceToUv, isEmptyDiff, makeRef, mergeDiffs, parseRef, resolveRef, ToolError, type Animation } from '../src/index.ts';
import { bone, cube, id, model } from '../fixtures/build.ts';

test('handles: suffix wins, names must be unique, near misses are suggested', () => {
	const items = [bone(1, 'left arm'), bone(2, 'leg'), bone(3, 'leg')];
	expect(items[0].ref).toBe('left_arm~000001');
	expect(parseRef('a~b~00000f')).toEqual({ name: 'a~b', id: '00000f' });
	expect(resolveRef(items, 'renamed_since~000001')).toBe(items[0]);
	expect(resolveRef(items, 'left arm')).toBe(items[0]);
	expect(() => resolveRef(items, 'leg')).toThrowError(expect.objectContaining({ code: 'AMBIGUOUS', next: expect.stringContaining('leg~000003') }));
	expect(() => resolveRef(items, 'arm')).toThrowError(expect.objectContaining({ code: 'NOT_FOUND', next: expect.stringContaining('left_arm~000001') }));
});

test('diff names old and new values and ignores a renamed parent', () => {
	const before = model({ bones: [bone(1, 'arm')], cubes: [cube(2, 'hand', { parent: makeRef('arm', id(1)) })] });
	const after = structuredClone(before);
	after.bones[0].name = 'left_arm';
	after.bones[0].ref = makeRef('left_arm', id(1));
	after.cubes[0].parent = after.bones[0].ref;
	after.cubes[0].to = [1, 2, 1];
	const diff = diffSnapshots(before, after);
	expect(diff.changed).toEqual([
		{ ref: 'left_arm~000001', uuid: id(1), kind: 'bone', fields: { name: ['arm', 'left_arm'] } },
		{ ref: 'hand~000002', uuid: id(2), kind: 'cube', fields: { to: [[1, 1, 1], [1, 2, 1]] } },
	]);
	expect(isEmptyDiff(diffSnapshots(after, structuredClone(after)))).toBe(true);
});

test('keyframes are fields of their own, and renaming the bone does not change them', () => {
	const clip = (boneName: string, x: number): Animation => ({ kind: 'animation', ref: 'walk~000009', uuid: id(9), name: 'walk', length: 20, loop: 'loop', tracks: [{ bone: makeRef(boneName, id(1)), channel: 'rotation', keys: [{ t: 0, v: [0, 0, 0], interp: 'linear' }, { t: 5, v: [x, 0, 0], interp: 'linear' }] }] });
	expect(diffSnapshots(model({ animations: [clip('leg', 10)] }), model({ animations: [clip('left_leg', 10)] })).changed).toEqual([]);
	const [change] = diffSnapshots(model({ animations: [clip('leg', 10)] }), model({ animations: [clip('left_leg', 25)] })).changed;
	expect(Object.keys(change.fields)).toEqual(['left_leg~000001.rotation@5']);
});

test('painted area is measured, invisible colour is ignored', () => {
	const texture = (hash: string) => ({ kind: 'texture' as const, ref: 't~000005', uuid: id(5), name: 't', width: 4, height: 4, uvWidth: 4, uvHeight: 4, renderMode: 'default', hash });
	const a = new Uint8Array(64), b = new Uint8Array(64);
	b.set([9, 9, 9, 255], (1 * 4 + 2) * 4);
	b.set([9, 9, 9, 255], (3 * 4 + 1) * 4);
	b.set([50, 0, 0, 0], 0);
	const diff = diffSnapshots(model({ textures: [texture('a')], pixels: { 't~000005': a } }), model({ textures: [texture('b')], pixels: { 't~000005': b } }));
	expect(diff.changed[0].fields.pixels[1]).toEqual({ rect: [1, 1, 2, 3], count: 2 });
});

test('merging keeps first old and last new value, and forgets round trips', () => {
	const states = [0, 1, 2, 0].map((x) => model({ cubes: [cube(2, 'c', { from: [x, 0, 0] })] }));
	const steps = [1, 2, 3].map((i) => diffSnapshots(states[i - 1], states[i]));
	expect(mergeDiffs(steps.slice(0, 2)).changed[0].fields.from).toEqual([[0, 0, 0], [2, 0, 0]]);
	expect(isEmptyDiff(mergeDiffs(steps))).toBe(true);
	const born = diffSnapshots(model(), states[0]), died = diffSnapshots(states[1], model());
	expect(isEmptyDiff(mergeDiffs([born, steps[0], died]))).toBe(true);
	expect(mergeDiffs([steps[0], died]).removed).toHaveLength(1);
});

test('box UV layout and density', () => {
	const faces = boxUvFaces([8, 10, 6], [0, 0]);
	expect(faces).toMatchObject({ north: [6, 6, 14, 16], south: [20, 6, 28, 16], up: [14, 6, 6, 0] });
	const piece = cube(1, 'c', { to: [4, 2, 1] });
	piece.faces.north = { ...piece.faces.north, uv: [0, 0, 2, 4], rotation: 90 };
	expect(faceDensity(piece, 'north')).toEqual([1, 1]);
	expect(faceToUv({ uv: [2, 2, 6, 10], rotation: 0 }, 0.25, 0.5)).toEqual([3, 6]);
});

test('frames carry binary data and reject nonsense', () => {
	const files = [{ mime: 'a/b', data: new Uint8Array([1, 2]), label: 'ü' }, { mime: 'c/d', data: new Uint8Array(0) }];
	const frame = encode({ t: 'res', id: 3, ok: true, result: { x: 1 }, files }) as Uint8Array;
	expect(decode(frame)).toEqual({ t: 'res', id: 3, ok: true, result: { x: 1 }, files });
	expect(() => decode(frame.slice(0, frame.length - 1))).toThrow('Truncated');
	expect(() => decode('[]')).toThrow();
	const error = ToolError.fromBody(new ToolError('GATE', 'no', 'do this').toBody());
	expect(error).toMatchObject({ code: 'GATE', next: 'do this' });
});
