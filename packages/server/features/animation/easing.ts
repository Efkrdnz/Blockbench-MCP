import { ToolError } from '@bbmcp/contract';

type Curve = (x: number) => number;

/**
 * The easings.net family, with the parameters GeckoLib 4 and its Blockbench plugin use. A live test compares every name with Blockbench.
 * The adjustable back, elastic and bounce curves are GeckoLib's (MIT License, Copyright (c) 2026 GeckoLib).
 */
const BASE: Record<string, (arg?: number) => Curve> = {
	Quad: () => (x) => x * x,
	Cubic: () => (x) => x ** 3,
	Quart: () => (x) => x ** 4,
	Quint: () => (x) => x ** 5,
	Sine: () => (x) => 1 - Math.cos((x * Math.PI) / 2),
	Expo: () => (x) => 2 ** (10 * (x - 1)),
	Circ: () => (x) => 1 - Math.sqrt(1 - x * x),
	Back: (arg = 1) => (x) => x * x * ((1.70158 * arg + 1) * x - 1.70158 * arg),
	Elastic: (arg = 1) => (x) => 1 - Math.cos((x * Math.PI) / 2) ** 3 * Math.cos(x * arg * Math.PI),
	Bounce: (k = 0.5) => (x) =>
		Math.min((121 / 16) * x * x, (121 / 4) * k * (x - 6 / 11) ** 2 + 1 - k, 121 * k * k * (x - 9 / 11) ** 2 + 1 - k * k, 484 * k ** 3 * (x - 10.5 / 11) ** 2 + 1 - k ** 3),
};
const NAME = /^ease(InOut|In|Out)(\w+)$/;
const cache = new Map<string, Curve>([['linear', (x) => x]]);

/** 0..1 to 0..1. Throws for a name that does not exist. */
export function easing(name = 'linear', arg?: number): Curve {
	const key = arg === undefined ? name : `${name}:${arg}`;
	const known = cache.get(key);
	if (known) return known;
	const match = NAME.exec(name);
	const base = match && BASE[match[2]]?.(arg);
	if (!match || !base) throw new ToolError('BAD_INPUT', `There is no easing called "${name}".`, `Use linear, hold, or ease + In/Out/InOut + ${Object.keys(BASE).join('/')}, e.g. easeOutQuad.`);
	const made: Curve = match[1] === 'In' ? base : match[1] === 'Out' ? (x) => 1 - base(1 - x) : (x) => (x < 0.5 ? base(x * 2) / 2 : 1 - base((1 - x) * 2) / 2);
	cache.set(key, made);
	return made;
}
export const usesArgument = (name = '') => /Back|Elastic|Bounce/.test(name);
