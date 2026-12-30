import type { Vec2 } from '@bbmcp/contract';
import type { Dice, Layer } from './brush.ts';

/**
 * Fire as moving gas. For every pixel the gas is followed back through the draught to the place on the edge where it left, and how long ago.
 * What burned there at that moment, minus what was lost on the way, is its colour. So roots are broad, tips are pointed, and the light sits at the root
 * without anybody drawing a tongue. All speeds have whole turns in a loop, so the last frame leads into the first.
 */
export interface Root {
	x: number;
	y: number;
	/** Away from what burns. */
	nx: number;
	ny: number;
	/** 0: nothing burns here. */
	fuel: number;
}
export interface Burning {
	/** Height of a normal flame, in pixels. */
	reach: number;
	fine: number;
	flow: Vec2;
	/** How long a loop plays. */
	seconds: number;
	/** How much burns, 1 is normal. */
	by: number;
	/** How strongly the draught pulls together over the middle of a fire that stands by itself, and where that is. */
	pull?: { x: number; y: number; by: number };
	/** The low fire along the whole edge. */
	low: number;
	/** Places that burn high: distance between them and half width, in heights. */
	apart: number;
	wide: number;
	/** How deep streaks cut into the flames. */
	split: number;
	/** How hot it burns: 1 gives a bright root, 0.8 hardly any. */
	hot: number;
	/** What burns is a line and not the outline of something: nothing goes to its other side. */
	line?: boolean;
	/** Borders of the picture behind which nothing can be drawn: left, right, top, bottom. Fire goes out before them, or it looks cut with scissors. */
	ends: readonly boolean[];
	roll: Dice;
}
/** Flames end somewhere before this, in heights. */
export const SPREAD = 2.2;
const TURN = Math.PI * 2, STEPS = 30, STEP = 0.028;
/** From this heat on a level begins. */
export const HEATS = [0.06, 0.2, 0.42, 0.66, 0.94];
const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(high, v));

interface Spot {
	at: number;
	half: number;
	heat: number;
	phase: number;
	turns: number;
}

/** The outline as lines that can be walked along: neighbours follow each other, `s` counts the pixels. */
function chains(roots: readonly Root[]): { order: number[]; s: Float64Array; ends: Vec2[] } {
	const left = new Set(roots.keys()), s = new Float64Array(roots.length), order: number[] = [], ends: Vec2[] = [];
	const far = (a: number, b: number) => Math.hypot(roots[a].x - roots[b].x, roots[a].y - roots[b].y);
	let place = 0;
	while (left.size) {
		// Start at an end, if there is one: a pixel with neighbours on one side only.
		const start = [...left].reduce((best, i) => { const near = [...left].filter((k) => k !== i && far(i, k) < 1.6).length; return near < best.near ? { i, near } : best; }, { i: -1, near: 99 }).i;
		let here = start;
		const first = place;
		for (;;) {
			left.delete(here);
			order.push(here);
			s[here] = place;
			let next = -1, short = 2.3;
			for (const i of left) { const d = far(here, i); if (d < short) [next, short] = [i, d]; }
			if (next < 0) break;
			place += short;
			here = next;
		}
		ends.push([first, place]);
		place += 1000;
	}
	return { order, s, ends };
}

export function burn(layers: readonly Layer[], roots: readonly Root[], solid: (x: number, y: number) => boolean, how: Burning): void {
	if (!roots.length) return;
	const { w, h } = layers[0], { reach, fine, seconds, roll, flow: [fx, fy], pull, by } = how;
	const { order, s, ends } = chains(roots);

	// Ways out, smoothed along the edge: the steps of the pixels are not the shape.
	const smooth = roots.map((): Vec2 => [0, 0]), span = Math.max(2, Math.round(reach * 0.4));
	order.forEach((i, k) => {
		for (let d = -span; d <= span; d++) {
			const j = order[k + d];
			if (j === undefined || Math.abs(s[j] - s[i]) > span * 2) continue;
			const weight = span + 1 - Math.abs(d);
			smooth[i][0] += roots[j].nx * weight;
			smooth[i][1] += roots[j].ny * weight;
		}
		const long = Math.hypot(...smooth[i]) || 1;
		smooth[i] = [smooth[i][0] / long, smooth[i][1] / long];
	});

	// For every pixel in reach the nearest place on the edge.
	const nearest = new Int32Array(w * h).fill(-1), gap = new Float32Array(w * h), most = reach * SPREAD;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		let best = most;
		for (let i = 0; i < roots.length; i++) {
			const [dx, dy] = [x + 0.5 - roots[i].x, y + 0.5 - roots[i].y];
			if (Math.abs(dx) < best && Math.abs(dy) < best) { const d = Math.hypot(dx, dy); if (d < best) [best, nearest[y * w + x]] = [d, i]; }
		}
		gap[y * w + x] = best;
		const i = nearest[y * w + x];
		if (how.line && i >= 0 && (x + 0.5 - roots[i].x) * smooth[i][0] + (y + 0.5 - roots[i].y) * smooth[i][1] < -0.6) nearest[y * w + x] = -1;
	}

	const turns = (rate: number) => Math.max(1, Math.round(seconds * rate));
	const rise = reach * 2.3, wind = reach * 2.1;
	const eddies = [[3.2, 4.1, 0.5, 0.29], [2.1, -2.7, 1, 0.2], [1.33, 1.9, 1.5, 0.13], [0.93, 1.2, 2, 0.07]].flatMap(([lx, ly, rate, strength]) => {
		const [kx, ky] = [1 / (lx * reach), 1 / (ly * reach)], long = Math.hypot(kx, ky);
		return 1 / long < 3 * fine ? [] : [{ kx, ky, n: turns(rate), across: [-ky / long, kx / long], strength: strength * rise, phase: roll() * TURN }];
	});
	/** The draught at a place and a moment, in pixels per second. */
	const draught = (x: number, y: number, t: number, out: Vec2): number => {
		const [cx, cy] = [Math.floor(x), Math.floor(y)];
		if (cx < 0 || cy < 0 || cx >= w || cy >= h) return -1;
		const i = nearest[cy * w + cx];
		if (i < 0) return -1;
		const d = gap[cy * w + cx], up = d / reach, dx = x - roots[i].x, dy = y - roots[i].y;
		// Straight out at the edge, fanned out further away.
		const fan = clamp(up * 1.2) * (d > 1 ? 1 / d : 0);
		let [nx, ny] = [smooth[i][0] + dx * fan, smooth[i][1] + dy * fan];
		const long = Math.hypot(nx, ny) || 1;
		[nx, ny] = [nx / long, ny / long];
		const with_ = nx * fx + ny * fy, beside = 1 - Math.abs(with_);
		// Along an edge it leans over and runs with the flow, like fire on a stick that is held upright.
		const away = rise * (1 - 0.55 * clamp(up / 1.9)) * (1 - 0.55 * clamp(with_)) * (1 - 0.3 * beside * clamp(up * 1.5)), along = wind * (0.62 + 0.5 * clamp(up / 1.2)) * (1 + 0.45 * beside);
		let [vx, vy] = [nx * away + fx * along, ny * away + fy * along];
		const free = (0.18 + 0.82 * clamp(up / 0.95)) * (1 - 0.35 * clamp((up - 1) / 0.9));
		for (const { kx, ky, n, across, strength, phase } of eddies) {
			const swing = Math.sin(TURN * (x * kx + y * ky - (n * t) / seconds) + phase) * strength * free;
			vx += across[0] * swing;
			vy += across[1] * swing;
		}
		if (pull) vx -= (x - pull.x) * pull.by * 2.3 * clamp((pull.y - y) / reach);
		// Never back to the edge.
		const low = 0.3 * rise - (vx * nx + vy * ny);
		if (low > 0) [vx, vy] = [vx + nx * low, vy + ny * low];
		[out[0], out[1]] = [vx, vy];
		return i;
	};

	// What burns along the edge.
	const spots: Spot[] = [], small: Spot[] = [];
	for (const [from, to] of ends) {
		const long = to - from;
		if (long < 1) continue;
		const high = Math.max(1, Math.round(long / (how.apart * reach) * Math.sqrt(by)));
		for (let i = 0; i < high; i++) spots.push({ at: from + ((i + 0.5 + (roll() - 0.5) * 0.5) / high) * long, half: reach * how.wide * (0.75 + roll() * 0.5), heat: (i % 2 ? 0.95 : 1.3) * (0.85 + roll() * 0.3) * (0.75 + 0.25 * by) * how.hot, phase: roll(), turns: turns(0.55 + roll() * 0.6) });
		const many = Math.max(1, Math.round(long / Math.max(2.4 * fine, reach * 0.4)));
		for (let i = 0; i < many; i++) small.push({ at: from + ((i + 0.5 + (roll() - 0.5) * 0.5) / many) * long, half: Math.max(2 * fine, reach * (0.28 + roll() * 0.18)), heat: how.low, phase: roll(), turns: turns(i % 2 ? 0.6 : 1.1) });
	}
	const heatAt = (place: number, t: number): number => {
		const now = t / seconds;
		let heat = 0;
		for (const { at, half, heat: hot, phase, turns: n } of small) {
			const off = Math.abs(place - at);
			if (off < half) heat = Math.max(heat, hot * clamp(0.42 + 0.85 * Math.sin(TURN * (n * now + phase)), 0, 1.3) * (1 - off / half) ** 0.7);
		}
		for (const { at, half, heat: hot, phase, turns: n } of spots) {
			const off = Math.abs(place - at - 0.18 * half * Math.sin(TURN * (now + phase * 2))) / half;
			if (off >= 1) continue;
			// The middle runs ahead of its sides, so every tongue has a point.
			const own = now - (0.28 * off) / seconds, slow = 0.5 + 0.5 * Math.sin(TURN * (n * own + phase)), quick = 0.5 + 0.5 * Math.sin(TURN * ((n + 2) * own + phase * 3.1));
			heat = Math.max(heat, hot * (0.34 + 0.5 * slow + 0.22 * quick) * (1 - off ** 1.15));
		}
		return heat;
	};
	const streaks = [[0.58, 1, 1], [0.33, 0.85, -1], [0.2, 0.25, 2]].flatMap(([size, weight, n]) => (size * reach < 2.6 * fine ? [] : [{ long: size * reach, weight, n, phase: roll() * TURN }]));
	const all = streaks.reduce((sum, { weight }) => sum + weight, 0) || 1;
	const streak = (place: number, t: number) => streaks.reduce((sum, { long, weight, n, phase }) => sum + weight * Math.sin(TURN * (place / long + (n * t) / seconds) + phase), 0) / all;

	const split = how.split * clamp(reach / 22, 0.35);
	const v: Vec2 = [0, 0], ages = new Float32Array(w * h), levels = new Uint8Array(w * h);
	layers.forEach((layer, f) => {
		const now = (f / layers.length) * seconds;
		levels.fill(0);
		for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
			if (nearest[py * w + px] < 0 || solid(px, py)) continue;
			let [x, y, age, root] = [px + 0.5, py + 0.5, 0, -1];
			for (let k = 0; k < STEPS; k++) {
				const cell = Math.floor(y) * w + Math.floor(x);
				if (gap[cell] < 0.75 || solid(Math.floor(x), Math.floor(y))) { root = nearest[cell]; break; }
				if (draught(x, y, now - age, v) < 0) break;
				// The next step would go past the edge.
				const step = Math.hypot(v[0], v[1]) * STEP;
				if (gap[cell] <= step) { root = nearest[cell]; age += (gap[cell] / step) * STEP; break; }
				x -= v[0] * STEP;
				y -= v[1] * STEP;
				age += STEP;
				if (x < 0 || y < 0 || x >= w || y >= h) break;
			}
			if (root < 0 || !roots[root].fuel) continue;
			const place = s[root], left = heatAt(place, now - age) * roots[root].fuel;
			if (left <= 0) continue;
			const heat = left + streak(place, now - age) * (0.04 + split * clamp(age * 2.4)) - (0.92 * age + 0.62 * age * age);
			const room = Math.min(...[px, w - 1 - px, py, h - 1 - py].filter((_d, side) => how.ends[side]));
			const cut = 1.7 * clamp(1 - room / (0.75 * reach)) * clamp(age * 5);
			let level = 0;
			while (level < HEATS.length && heat - cut >= HEATS[level]) level++;
			levels[py * w + px] = level;
			ages[py * w + px] = age;
		}
		// A pixel with a colour of its own is noise, not a drawing. It takes the one that most of its neighbours have.
		const raw = levels.slice();
		for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
			const i = y * w + x, near = [raw[i - 1], raw[i + 1], raw[i - w], raw[i + w]];
			if (near.includes(raw[i])) continue;
			const [a, b, c, d] = near.filter((level, k) => level > 0 || !solid(x + [-1, 1, 0, 0][k], y + [0, 0, -1, 1][k]));
			levels[i] = a === b || a === c || a === d ? a : b === c || b === d ? b : c ?? a ?? 0;
		}
		// Fire ends in points, not in strings: away from the edge nothing is thinner than two pixels.
		const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && (levels[y * w + x] > 0 || solid(x, y));
		const block = (x: number, y: number) => on(x, y) && on(x + 1, y) && on(x, y + 1) && on(x + 1, y + 1);
		const thick = (x: number, y: number) => block(x, y) || block(x - 1, y) || block(x, y - 1) || block(x - 1, y - 1);
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const level = levels[y * w + x];
			// The last pixel of a point may stand alone on what is thicker.
			if (level && (ages[y * w + x] < 0.16 || thick(x, y) || (level === 1 && (thick(x - 1, y) || thick(x + 1, y) || thick(x, y - 1) || thick(x, y + 1))))) layer.put(x, y, level);
		}
	});
}
