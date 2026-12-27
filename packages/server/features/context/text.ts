import type { Vec3 } from '@bbmcp/contract';

/**
 * Characters one answer of this feature may take. The core cuts at 7000 in the middle of a line; we stop earlier, at a
 * whole line, and say how to get the rest.
 */
export const BUDGET = 6000;

export const num = (value: number): string => String(Math.round(value * 1000) / 1000 || 0);
export const vec = (values: readonly (number | string)[]): string => values.map((v) => (typeof v === 'number' ? num(v) : v)).join(',');
export const turned = (rotation: Vec3): boolean => rotation.some((v) => v !== 0);
export const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The first names of a list, and how many more there are. */
export function some(items: readonly string[], max: number): string {
	return items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} +${items.length - max} more`;
}

export interface Page {
	lines: string[];
	/** Index of the first line that did not fit, or null. */
	rest: number | null;
}
/** As many whole lines from `skip` on as fit. Always at least one, so that paging moves on. */
export function page(lines: readonly string[], skip: number, budget: number): Page {
	const out: string[] = [];
	let used = 0;
	for (let i = skip; i < lines.length; i++) {
		const line = clip(lines[i], Math.max(200, Math.floor(budget / 2)));
		if (out.length && used + line.length + 1 > budget) return { lines: out, rest: i };
		out.push(line);
		used += line.length + 1;
	}
	return { lines: out, rest: null };
}
