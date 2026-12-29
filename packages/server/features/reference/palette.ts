import { apart, chroma, hexOf, toRgb, type Lab } from './picture.ts';

export interface Material {
	name: string;
	/** Shades from dark to light. */
	shades: Lab[];
	/** Share of the thing that has this material. */
	share: number;
	/** Middle of the colours, for deciding what belongs to it. */
	centre: Lab;
}
export const hexes = (material: Material) => material.shades.map((shade) => hexOf(toRgb(shade)));

/** How far two colours are apart as materials: hue and colourfulness count, light and shadow hardly. */
const unlike = (a: Lab, b: Lab) => Math.hypot((a[0] - b[0]) * 0.55, (a[1] - b[1]) * 2.2, (a[2] - b[2]) * 2.2);

/** Finds the materials of a picture: groups of colours that differ in more than light, each with its own ramp. */
export function materials(colors: Lab[], options: { count?: number; steps?: number } = {}): Material[] {
	const { steps = 5 } = options;
	if (!colors.length) return [];
	const stride = Math.max(1, Math.floor(colors.length / 6000)), some = colors.filter((_, i) => i % stride === 0);
	// Start far apart, always in the same way, so that the same picture gives the same palette.
	const centres: Lab[] = [mean(some)];
	const most = options.count ?? 6;
	while (centres.length < most) {
		const far = some.map((color) => Math.min(...centres.map((c) => unlike(c, color))));
		const order = far.map((_, i) => i).sort((a, b) => far[b] - far[a]);
		// Not the very farthest one, which is a stray pixel.
		centres.push(some[order[Math.floor(order.length * 0.01)]]);
	}
	let member: number[] = [];
	for (let round = 0; round < 14; round++) {
		member = some.map((color) => nearest(centres, color));
		centres.forEach((_, k) => {
			const own = some.filter((_, i) => member[i] === k);
			if (own.length) centres[k] = mean(own);
		});
	}
	let sets = centres.map((centre, k) => ({ centre, own: some.filter((_, i) => member[i] === k) })).filter(({ own }) => own.length);
	// Two that differ in light only are one material, and a crumb belongs to its neighbour.
	for (;;) {
		let pair: [number, number] | null = null, least = Infinity;
		sets.forEach((a, i) => sets.forEach((b, j) => {
			if (j <= i) return;
			const small = Math.min(a.own.length, b.own.length) / some.length;
			const d = hueApart(a.centre, b.centre) + (small < 0.012 ? -0.05 : 0);
			if (d < least) [least, pair] = [d, [i, j]];
		}));
		if (!pair || (options.count ? sets.length <= options.count && least > 0 : least > 0.045)) break;
		const [i, j] = pair as [number, number], own = [...sets[i].own, ...sets[j].own];
		sets = [...sets.filter((_, k) => k !== i && k !== j), { own, centre: mean(own) }];
	}
	sets.sort((a, b) => b.own.length - a.own.length);
	const names = new Set<string>();
	return sets.map(({ own, centre }) => {
		let name = wordFor(centre);
		for (let n = 2; names.has(name); n++) name = `${wordFor(centre)}_${n}`;
		names.add(name);
		return { name, centre, share: own.length / some.length, shades: ramp(own, steps) };
	});
}
const hueApart = (a: Lab, b: Lab) => Math.hypot(a[1] - b[1], a[2] - b[2]) + Math.max(0, Math.abs(a[0] - b[0]) - 0.3) * 0.25;
export const mean = (list: readonly Lab[]): Lab => [0, 1, 2].map((k) => list.reduce((sum, v) => sum + v[k], 0) / list.length) as unknown as Lab;
export function nearest(centres: readonly Lab[], color: Lab): number {
	let best = 0, least = Infinity;
	centres.forEach((centre, k) => {
		const d = unlike(centre, color);
		if (d < least) [best, least] = [k, d];
	});
	return best;
}

/** Shades from the picture's own lights and darks, spread so that neighbours can be told apart at game size. */
export function ramp(colors: readonly Lab[], steps: number, span?: readonly [number, number]): Lab[] {
	const sorted = [...colors].sort((a, b) => a[0] - b[0]), at = (t: number) => sorted[Math.min(sorted.length - 1, Math.floor(t * sorted.length))][0];
	const [low, high] = span ?? [at(0.04), at(0.97)];
	const count = Math.max(2, Math.min(steps, Math.floor((high - low) / 0.045) + 1));
	const wanted = Array.from({ length: count }, (_, k) => low + ((high - low) * k) / (count - 1));
	return wanted.map((light) => {
		const near = [...sorted].sort((p, q) => Math.abs(p[0] - light) - Math.abs(q[0] - light)).slice(0, Math.max(3, Math.ceil(sorted.length / count / 1.5)));
		const [, a, b] = mean(near);
		return [Math.max(0.12, Math.min(0.97, light)), a, b];
	});
}

function wordFor(color: Lab): string {
	const [light, a, b] = color, strength = chroma(color);
	if (strength < 0.028) return light < 0.38 ? 'dark' : light < 0.72 ? 'grey' : 'pale';
	const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
	const words: [number, string][] = [[20, 'pink'], [50, 'red'], [75, 'orange'], [112, 'yellow'], [165, 'green'], [215, 'teal'], [280, 'blue'], [330, 'purple'], [361, 'pink']];
	const word = words.find(([end]) => hue < end)![1];
	if (word === 'orange' && light < 0.62) return 'brown';
	if (word === 'yellow' && strength < 0.09) return light > 0.6 ? 'bone' : 'olive';
	return light < 0.33 ? `dark_${word}` : word;
}
export { apart };
