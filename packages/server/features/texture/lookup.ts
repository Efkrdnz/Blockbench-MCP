import type { Palette, Vec3 } from '@bbmcp/contract';
import { ToolError } from '@bbmcp/contract';
import { Colors, toHex } from '../../../plugin/features/texture/color.ts';
import type { ToolContext } from '../../core/api.ts';
import { align, onPicture } from '../reference/match.ts';
import { toLab, type Lab } from '../reference/picture.ts';
import { spanOf } from '../reference/shade.ts';
import { recall, type Reading } from '../reference/state.ts';
import { buildScene, scenePoints } from '../vision/scene.ts';

/** Step of bb_paint that takes its pixels from the reference picture. */
export interface FromPicture {
	on: string[];
	side?: string;
	/** Paint only what the picture shows in this material. */
	ramp?: string;
	/** Materials to choose from. Default: all ramps of the palette with 4 shades or more. */
	ramps?: string[];
	/** Tones only this many pixels large join their neighbours. */
	calm?: number;
}
interface Pixel {
	at: number;
	/** Place in the picture plane, in texture pixels. */
	x: number;
	y: number;
	lab: Lab;
	ramp: number;
	/** Place between the darkest and lightest shade. */
	exact: number;
	shade: number;
	near: number[];
}
/** Hue decides what a colour belongs to, light and shadow hardly do. */
const unlike = (a: Lab, b: Lab) => Math.hypot((a[0] - b[0]) * 0.5, (a[1] - b[1]) * 2.2, (a[2] - b[2]) * 2.2);

/**
 * The picture is laid over all named cubes at once and each texture pixel looks up its own place in it. So an ornament or a vein runs over
 * the borders between cubes, turned ones included, and one scale from dark to light holds for the whole surface.
 */
export async function fromPicture(ctx: ToolContext, step: FromPicture, texture: string | undefined): Promise<{ pixels: [string, number[]][]; note: string }> {
	const reading = await recall(ctx), snapshot = await ctx.snapshot();
	const colors = new Colors(snapshot.meta.palette as Palette | undefined), names = step.ramps ?? colors.shades.filter((s, i, all) => all.findIndex((o) => o.ramp === s.ramp) === i).map((s) => s.ramp).filter((name) => colors.ramp(name).length >= 4);
	if (step.ramp && !names.includes(step.ramp)) names.push(step.ramp);
	if (!names.length) throw new ToolError('BAD_INPUT', 'A step from the picture needs ramps to sort its colours into.', 'Set up one ramp per material with bb_palette, with the colours bb_reference names.');
	const shades = names.map((name) => colors.ramp(name).map(({ color }) => toLab(color[0], color[1], color[2])));
	const scene = buildScene(snapshot), solid = new Set(snapshot.cubes.filter((cube) => cube.to.every((v, i) => v - cube.from[i] + 2 * cube.inflate > 0.05)).map((cube) => cube.ref));
	// Smoke, flames and light around the thing are not in its outline.
	const body = { ...scene, faces: scene.faces.filter((face) => solid.has(scene.parts[face.part].ref)) };
	const place = align([...scenePoints(body.faces.length ? body : scene)], reading, step.side ?? 'front');
	const { value } = await ctx.call<{ at: number[]; places: number[] }>('texture.places', { on: step.on, texture });
	const lay = fit(reading, place, body.faces.length ? body : scene);
	const pixels = sample(reading, place, lay, value.at, value.places, shades);
	if (!pixels.length) throw new ToolError('BAD_INPUT', `Nothing of ${step.on.join(', ')} lies over the thing in the picture.`, 'Look with bb_match from this side first: the model has to cover the picture.');
	link(pixels);
	settle(pixels, (p) => p.ramp, (p, v) => (p.ramp = v), 3);
	names.forEach((name, i) => {
		const own = pixels.filter((p) => p.ramp === i), last = colors.ramp(name).length - 1;
		if (!own.length) return;
		const [low, high] = spanOf(own.map((p) => p.lab[0]));
		for (const p of own) {
			p.exact = high - low < 0.03 ? last / 2 : Math.max(0, Math.min(last, ((p.lab[0] - low) / (high - low)) * last));
			p.shade = Math.round(p.exact);
		}
	});
	calmDown(pixels);
	settle(pixels, (p) => p.ramp * 100 + p.shade, (p, v) => ([p.ramp, p.shade] = [Math.floor(v / 100), v % 100]), step.calm ?? 5, true);
	const out = new Map<string, number[]>(), wanted = step.ramp ? names.indexOf(step.ramp) : -1, seen = new Set<number>();
	for (const p of pixels) {
		if ((wanted >= 0 && p.ramp !== wanted) || seen.has(p.at)) continue;
		seen.add(p.at);
		const hex = toHex(colors.ramp(names[p.ramp])[p.shade].color), list = out.get(hex);
		if (list) list.push(p.at);
		else out.set(hex, [p.at]);
	}
	const share = names.map((name, i) => [name, pixels.filter((p) => p.ramp === i).length] as const).filter(([, n]) => n);
	return { pixels: [...out], note: `From the picture: ${share.map(([name, n]) => `${name} ${n} px`).join(', ')}${step.ramp ? `, painted only ${step.ramp}` : ''}.` };
}

type Lay = (point: Vec3) => [number, number];
/** The boxes of outline and model rarely meet exactly: one long claw moves everything. A small shift and stretch brings the outlines together. */
function fit({ cut }: Reading, place: ReturnType<typeof align>, scene: ReturnType<typeof buildScene>): Lay {
	const raw = (point: Vec3) => onPicture(place, point);
	if (place.traced) return raw;
	const { source: { w, h }, solid } = cut, cell = place.grid.cell, spots: [number, number][] = [], seen = new Set<string>();
	for (const { points: [a, b, , d] } of scene.faces) {
		if (!d) continue;
		const long = (p: Vec3, q: Vec3) => Math.max(1, Math.min(160, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 1.5))), [n, m] = [long(a, b), long(a, d)];
		for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
			const [x, y] = raw(a.map((v, k) => v + ((b[k] - v) * i) / n + ((d[k] - v) * j) / m) as Vec3), key = `${Math.round(x / cell)},${Math.round(y / cell)}`;
			if (!seen.has(key)) (seen.add(key), spots.push([x, y]));
		}
	}
	if (!spots.length) return raw;
	const [mx, my] = [0, 1].map((k) => spots.reduce((sum, p) => sum + p[k], 0) / spots.length);
	const over = (dx: number, dy: number, by: number) => spots.reduce((sum, [x, y]) => {
		const [px, py] = [Math.floor(mx + (x - mx) * by + dx), Math.floor(my + (y - my) * by + dy)];
		return sum + Number(px >= 0 && py >= 0 && px < w && py < h && solid[py * w + px] === 1);
	}, 0) * Math.sqrt(by);
	let best = { dx: 0, dy: 0, by: 1, hits: over(0, 0, 1) };
	for (const step of [2, 1, 0.5, 0.25]) for (let moved = true; moved; ) {
		moved = false;
		for (const [x, y, z] of [[step, 0, 0], [-step, 0, 0], [0, step, 0], [0, -step, 0], [0, 0, step * 0.01], [0, 0, step * -0.01]]) {
			const next = { dx: best.dx + x * cell, dy: best.dy + y * cell, by: best.by + z }, hits = over(next.dx, next.dy, next.by);
			if (Math.abs(next.by - 1) < 0.12 && hits > best.hits + 0.5) [best, moved] = [{ ...next, hits }, true];
		}
	}
	return (point) => {
		const [x, y] = raw(point);
		return [mx + (x - mx) * best.by + best.dx, my + (y - my) * best.by + best.dy];
	};
}

function sample({ cut, ink }: Reading, place: ReturnType<typeof align>, lay: Lay, at: readonly number[], places: readonly number[], shades: readonly Lab[][]): Pixel[] {
	const { source: { w, h }, lab, solid } = cut, out: Pixel[] = [];
	const toward = place.camera.forward, n = 5, rim = nearRim(solid, w, h, Math.max(1, Math.round(place.grid.cell * 0.45)));
	at.forEach((pixel, i) => {
		const [x, y, z, ox, oy, oz, density] = places.slice(i * 7, i * 7 + 7), facing = Math.abs(ox * toward[0] + oy * toward[1] + oz * toward[2]);
		// A narrow side carries on what the front shows beside it.
		const inward = facing > 0.5 ? 0 : 0.7 / density, [px, py] = lay([x - ox * inward, y - oy * inward, z - oz * inward] as Vec3), half = (place.grid.cell / density) * 0.45;
		let list: Lab[] = [];
		// The outline somebody drew around the thing is no colour of it: at the border the nearest place inside counts.
		for (const wide of [1, 2, 3.2]) {
			if (list.length >= 4) break;
			list = [];
			for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
				const [sx, sy] = [Math.floor(px + ((a / (n - 1)) * 2 - 1) * half * wide), Math.floor(py + ((b / (n - 1)) * 2 - 1) * half * wide)], k = sy * w + sx;
				if (sx >= 0 && sy >= 0 && sx < w && sy < h && solid[k] && !ink[k] && !rim[k]) list.push([lab[k * 3], lab[k * 3 + 1], lab[k * 3 + 2]]);
			}
		}
		if (list.length < 4) return;
		const votes = shades.map(() => 0), kinds = list.map((color) => {
			let [best, least] = [0, Infinity];
			shades.forEach((ramp, r) => ramp.forEach((shade) => {
				const d = unlike(shade, color);
				if (d < least) [best, least] = [r, d];
			}));
			votes[best]++;
			return best;
		});
		const ramp = votes.indexOf(Math.max(...votes)), own = list.filter((_, k) => kinds[k] === ramp).sort((a, b) => a[0] - b[0]);
		const middle = own.slice(Math.floor(own.length * 0.15), Math.max(1, Math.ceil(own.length * 0.85)));
		out.push({
			at: pixel, x: (px / place.grid.cell) * density, y: (py / place.grid.cell) * density, ramp, exact: 0, shade: 0, near: [],
			lab: [0, 1, 2].map((c) => middle.reduce((sum, v) => sum + v[c], 0) / middle.length) as unknown as Lab,
		});
	});
	return out;
}
/** 1 where the background is no further away than this. */
function nearRim(solid: ArrayLike<number>, w: number, h: number, by: number): Uint8Array {
	const across = new Uint8Array(w * h), out = new Uint8Array(w * h);
	const empty = (x: number, y: number) => x < 0 || y < 0 || x >= w || y >= h || !solid[y * w + x];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let d = -by; d <= by; d++) if (empty(x + d, y)) { across[y * w + x] = 1; break; }
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let d = -by; d <= by; d++) if (y + d < 0 || y + d >= h || across[(y + d) * w + x]) { out[y * w + x] = 1; break; }
	return out;
}
/** Neighbours in the picture, whatever cube they are on. */
function link(pixels: Pixel[]): void {
	const cells = new Map<string, number[]>();
	pixels.forEach((p, i) => {
		const key = `${Math.floor(p.x / 2)},${Math.floor(p.y / 2)}`, list = cells.get(key);
		if (list) list.push(i);
		else cells.set(key, [i]);
	});
	for (const p of pixels) {
		const [cx, cy] = [Math.floor(p.x / 2), Math.floor(p.y / 2)];
		for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
			const q = pixels[k];
			if (q !== p && Math.hypot(q.x - p.x, q.y - p.y) < 1.45) p.near.push(k);
		}
	}
	// Local contrast that averaging took away.
	const light = pixels.map((p) => p.lab[0]);
	pixels.forEach((p) => {
		const own = p.near.filter((k) => pixels[k].ramp === p.ramp);
		if (own.length < 3) return;
		const around = own.reduce((sum, k) => sum + light[k], 0) / own.length;
		p.lab = [p.lab[0] + (p.lab[0] - around) * 0.3, p.lab[1], p.lab[2]];
	});
}
/** A pixel whose tone hardly anyone around shares takes the one most of them have. Edges stay where they are. */
function calmDown(pixels: readonly Pixel[]): void {
	for (let round = 0; round < 2; round++) {
		const next = pixels.map((p) => {
			const votes = new Map<number, number>();
			let same = 0;
			for (const k of p.near) if (pixels[k].ramp === p.ramp) (same++, votes.set(pixels[k].shade, (votes.get(pixels[k].shade) ?? 0) + 1));
			const [to, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [p.shade, 0];
			return count >= same * 0.55 && (votes.get(p.shade) ?? 0) <= same * 0.25 && Math.abs(p.exact - to) < 1.6 ? to : p.shade;
		});
		pixels.forEach((p, i) => (p.shade = next[i]));
	}
}
/** Specks join what surrounds them: clusters, as somebody would draw them. One that clearly stands out may stay. */
function settle(pixels: Pixel[], read: (p: Pixel) => number, write: (p: Pixel, value: number) => void, size: number, tones = false): void {
	for (let round = 0; round < 2; round++) {
		const seen = new Set<number>();
		pixels.forEach((start, i) => {
			if (seen.has(i)) return;
			const value = read(start), group = [i];
			seen.add(i);
			for (const k of group) for (const q of pixels[k].near) if (!seen.has(q) && read(pixels[q]) === value) (seen.add(q), group.push(q));
			// Front, back and rims lie on each other here, so a speck is counted by the places it covers.
			const spots = new Set(group.map((k) => `${Math.round(pixels[k].x)},${Math.round(pixels[k].y)}`)).size;
			if (spots >= size) return;
			const votes = new Map<number, number>();
			for (const k of group) for (const q of pixels[k].near) if (read(pixels[q]) !== value) votes.set(read(pixels[q]), (votes.get(read(pixels[q])) ?? 0) + 1);
			const [to] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [];
			if (to === undefined) return;
			if (tones && Math.floor(to / 100) === start.ramp && Math.abs(group.reduce((sum, k) => sum + pixels[k].exact, 0) / group.length - (to % 100)) > (spots > 1 ? 1.4 : 1.9)) return;
			for (const k of group) write(pixels[k], to);
		});
	}
}
