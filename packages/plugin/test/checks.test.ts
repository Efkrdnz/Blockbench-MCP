import { diffSnapshots } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { expect, test } from 'vitest';
import { checkDeclared, checkLocks } from '../core/checks.ts';

test('a texture or animation that was changed without being named is an error', () => {
	const before = fixture('creature'), after = fixture('creature');
	after.textures[0].hash = 'other';
	after.pixels![after.textures[0].ref][0] ^= 255;
	after.animations[0].length = 99;
	const diff = diffSnapshots(before, after);
	expect(() => checkDeclared(diff, before, [before.textures[0].uuid])).toThrow('animation.creature.idle');
	expect(() => checkDeclared(diff, before, [before.textures[0].uuid, before.animations[0].uuid])).not.toThrow();
});

test('locks cover everything inside a bone, both ways', () => {
	const before = fixture('creature');
	const head = before.bones.find((bone) => bone.name === 'head')!;
	before.meta.locks = [head.uuid];
	const attempt = (edit: (model: typeof before) => void) => {
		const after = structuredClone(before);
		edit(after);
		return () => checkLocks(diffSnapshots(before, after), before, after);
	};
	const find = (model: typeof before, name: string) => model.cubes.find((cube) => cube.name === name)!;
	expect(attempt((m) => (find(m, 'skull').to[0] = 9))).toThrow('locked');
	// The jaw bone sits in the head bone.
	expect(attempt((m) => (find(m, 'jaw').to[0] = 9))).toThrow('locked');
	expect(attempt((m) => (find(m, 'skull').parent = null))).toThrow('locked');
	expect(attempt((m) => (find(m, 'torso').parent = head.ref))).toThrow('locked');
	expect(attempt((m) => (m.meta.locks = []))).toThrow('Only the user');
	expect(attempt((m) => (find(m, 'torso').to[0] = 9))).not.toThrow();
});
