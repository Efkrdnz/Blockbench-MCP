import { ToolError } from '@bbmcp/contract';
import type { Snaps } from './snap.ts';

/** `left_arm`, `LeftArm`, `arm_l`, `eye.left`, `leftArm`: the word that says which side. */
const WORD = /(^|[_\-.])(left|right)(?=$|[_\-.\d])/i;
const LETTER = /(^|[_\-.])([lr])(?=$|[_\-.\d])/i;
const CAMEL_START = /^()([Ll]eft|[Rr]ight)(?=[A-Z])/;
const CAMEL_END = /([a-z0-9])(Left|Right)(?=$|[A-Z])/;

export interface Sided {
	side: 'left' | 'right' | null;
	/** The name without its side: the same for both twins. */
	key: string;
	/** The name of the twin on the other side, or null when the name has no side. */
	twin: string | null;
}

export function sided(name: string): Sided {
	for (const pattern of [WORD, CAMEL_START, CAMEL_END, LETTER]) {
		const match = pattern.exec(name);
		if (!match) continue;
		const word = match[2];
		const at = match.index + match[1].length;
		const swap = (text: string) => name.slice(0, at) + text + name.slice(at + word.length);
		const isLeft = word[0].toLowerCase() === 'l';
		const other = word.length === 1 ? (isLeft ? 'r' : 'l') : isLeft ? 'right' : 'left';
		return { side: isLeft ? 'left' : 'right', key: swap('*').toLowerCase(), twin: swap(likeCase(word, other)) };
	}
	return { side: null, key: name.toLowerCase(), twin: null };
}
function likeCase(sample: string, word: string): string {
	if (sample === sample.toUpperCase()) return word.toUpperCase();
	return sample[0] === sample[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;
}
/** The part everything else hangs on. It has no joint of its own, however big the head may be. */
export const isCore = (name: string) => /^(body|torso|chest|trunk|hips?|pelvis|waist|belly|abdomen)(?![a-z])/i.test(name);

/**
 * Names end up in Java code, animations and the user's outliner, so only plain letters get through. Whether a name says
 * anything is for the rule rig.names to judge: an odd name is no reason to refuse a whole model.
 */
export function plainName(kind: 'bone' | 'cube', name: string, snaps: Snaps): string {
	const plain = name.trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replaceAll('ı', 'i').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^(?=[^A-Za-z_])/, '_');
	if (!/[A-Za-z]/.test(plain)) throw new ToolError('BAD_INPUT', `"${name}" cannot be the name of a ${kind}.`, 'Use letters, digits and _.');
	if (plain !== name) snaps.note(plain, 'name', name, plain);
	return plain;
}
