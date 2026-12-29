import { FACES, faceToUv, resolveRef, ToolError, type FaceName, type Palette, type Snapshot } from '@bbmcp/contract';
import type { Patch, Sketch } from '../../../plugin/features/flat/wire.ts';
import { Colors } from '../../../plugin/features/texture/color.ts';
import type { z } from '../../core/api.ts';
import { sizeOf } from '../modeling/space.ts';
import type { Lab } from './picture.ts';
import { rampFrom } from './plan.ts';
import type { faceInput } from './schema.ts';
import { shadesOf, spanOf } from './shade.ts';
import type { Reading } from './state.ts';
import { wrap, type Wrap } from './wrap.ts';

type Item = z.infer<typeof faceInput>;
type Corner = [number, number];

/** Where a point of a flat side lies in a picture that shows the side at an angle. 0..1 from the top left corner. */
export function straighten([a, b, c, d]: readonly Corner[]): (s: number, t: number) => Corner {
	const [dx1, dx2, sx] = [b[0] - c[0], d[0] - c[0], a[0] - b[0] + c[0] - d[0]], [dy1, dy2, sy] = [b[1] - c[1], d[1] - c[1], a[1] - b[1] + c[1] - d[1]];
	const base = dx1 * dy2 - dx2 * dy1;
	const g = Math.abs(base) < 1e-9 ? 0 : (sx * dy2 - dx2 * sy) / base, h = Math.abs(base) < 1e-9 ? 0 : (dx1 * sy - sx * dy1) / base;
	return (s, t) => {
		const deep = g * s + h * t + 1;
		return [((b[0] - a[0] + g * b[0]) * s + (d[0] - a[0] + h * d[0]) * t + a[0]) / deep, ((b[1] - a[1] + g * b[1]) * s + (d[1] - a[1] + h * d[1]) * t + a[1]) / deep];
	};
}

/** Puts pieces of the picture onto sides of cubes that are there already, in the pixels and shades of the model. */
export function planSkin(snapshot: Snapshot, reading: Reading, items: readonly Item[], options: { label: string; texture?: string; wrap?: Wrap }): { sketch: Sketch; palette: Palette; lines: string[]; uuids: string[] } {
	const { textures, cubes, project, epoch, rev } = snapshot, lines: string[] = [], palette = structuredClone(snapshot.meta.palette ?? { ramps: [], locked: false }) as Palette;
	const texture = options.texture ? resolveRef(textures, options.texture, 'texture') : textures.length === 1 || project.singleTexture ? textures[0] : undefined;
	if (!texture) throw new ToolError('BAD_INPUT', textures.length ? 'This model has several textures.' : 'There is no texture yet.', textures.length ? `Pass texture: ${textures.map((t) => t.ref).join(', ')}.` : 'Lay out the cubes with bb_uv pack and create one with bb_texture.');
	const side = (name: string) => {
		const at = name.lastIndexOf('.'), face = name.slice(at + 1) as FaceName;
		if (at < 0 || !FACES.includes(face)) throw new ToolError('BAD_INPUT', `"${name}" names no side.`, 'Write cube.side with north, south, east, west, up or down.');
		const cube = resolveRef(cubes, name.slice(0, at), 'cube'), size = sizeOf(cube).map((v) => Math.max(0, Math.round(v)));
		const [w, h] = face === 'up' || face === 'down' ? [size[0], size[2]] : face === 'north' || face === 'south' ? [size[0], size[1]] : [size[2], size[1]];
		const data = cube.faces[face];
		if (!data.enabled || !w || !h || Math.abs(data.uv[2] - data.uv[0]) < 0.5) throw new ToolError('BAD_INPUT', `${name} has no place on the texture.`, 'Lay it out first with bb_uv pack.');
		return { cube, face, w, h, data };
	};
	const { cut, by } = reading, { source: { w: sw, h: sh, data }, lab, solid } = cut, exact = reading.note.kind === 'sprite';
	const work = items.map((item) => {
		const target = side(item.face), { w, h } = target, place = straighten(item.corners.map(([x, y]) => [x / by, y / by]) as Corner[]);
		const cells = Array.from({ length: w * h }, (_, k) => {
			const [gx, gy] = [k % w, Math.floor(k / w)], n = exact ? 1 : 6, list: number[] = [];
			for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
				const [px, py] = place((gx + (i + 0.5) / n) / w, (gy + (j + 0.5) / n) / h).map(Math.floor);
				if (px >= 0 && py >= 0 && px < sw && py < sh && solid[py * sw + px]) list.push(py * sw + px);
			}
			if (!list.length) return null;
			const sorted = list.map((i): Lab => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]]).sort((a, b) => a[0] - b[0]), mid = sorted.slice(Math.floor(sorted.length * 0.2), Math.max(1, Math.ceil(sorted.length * 0.8)));
			return { at: list[list.length >> 1], color: [0, 1, 2].map((c) => mid.reduce((s, v) => s + v[c], 0) / mid.length) as unknown as Lab };
		});
		const empty = cells.filter((cell) => !cell).length;
		if (empty > cells.length * 0.6) throw new ToolError('BAD_INPUT', `${item.face}: these corners enclose mostly background.`, 'Corners are picture pixels, as on the ruler of bb_reference, in the order top left, top right, bottom right, bottom left.');
		if (empty) lines.push(`${item.face}: ${empty} px lie beside the thing and took the colour next to them.`);
		return { item, target, cells };
	});
	for (const name of new Set(items.map(({ ramp }) => ramp))) {
		if (exact || palette.ramps.some((ramp) => ramp.name === name)) continue;
		const own = work.filter(({ item }) => item.ramp === name), colors = rampFrom(own.flatMap(({ cells }) => cells.flatMap((cell) => (cell ? [cell.color] : []))), own.find(({ item }) => item.shades)?.item.shades ?? 5);
		palette.ramps.push({ name, colors });
		lines.push(`New ramp ${name}: ${colors.join(' ')}.`);
	}
	const colors = new Colors(palette), patches: Patch[] = [], uuids = new Set<string>();
	for (const { item, target: { w, h }, cells } of work) {
		const list = cells.flatMap((cell, k) => (cell ? [{ k, light: cell.color[0] }] : []));
		const span = spanOf(work.filter((other) => other.item.ramp === item.ramp).flatMap((other) => other.cells.flatMap((cell) => (cell ? [cell.color[0]] : []))));
		const ramp = exact ? [] : colors.ramp(item.ramp), shades = exact ? new Map<number, number>() : shadesOf(list, w, h, ramp.length, span);
		const pixels = cells.map((cell, k): readonly number[] | null => (!cell ? null : exact ? [...data.subarray(cell.at * 4, cell.at * 4 + 4)] : ramp[shades.get(k)!].color));
		for (let round = 0; round < w + h && pixels.some((p) => !p); round++) {
			const before = [...pixels];
			before.forEach((p, k) => {
				if (p) return;
				const next = [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w].find((n) => n >= 0 && n < before.length && before[n]);
				if (next !== undefined) pixels[k] = before[next];
			});
		}
		for (const [name, flipped] of [[item.face, false], ...(item.also ?? []).map((n) => [n, false]), ...(item.mirror ?? []).map((n) => [n, true])] as [string, boolean][]) {
			const to = side(name);
			if (to.w !== w || to.h !== h) throw new ToolError('BAD_INPUT', `${name} is ${to.w}x${to.h} px, but ${item.face} is ${w}x${h}.`, 'Give it corners of its own.');
			uuids.add(to.cube.uuid);
			const spot = new Map<string, readonly number[]>();
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				const [u, v] = faceToUv(to.data, (x + 0.5) / w, (y + 0.5) / h);
				spot.set(`${Math.floor(u)},${Math.floor(v)}`, pixels[y * w + (flipped ? w - 1 - x : x)]!);
			}
			const xs = [...spot.keys()].map((key) => key.split(',').map(Number));
			const [x1, y1, x2, y2] = [Math.min(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[1]))];
			const rgba = new Uint8Array((x2 - x1 + 1) * (y2 - y1 + 1) * 4);
			for (const [key, color] of spot) {
				const [x, y] = key.split(',').map(Number);
				rgba.set(color, ((y - y1) * (x2 - x1 + 1) + x - x1) * 4);
			}
			patches.push({ x: x1, y: y1, w: x2 - x1 + 1, h: y2 - y1 + 1, rgba: Buffer.from(rgba).toString('base64') });
		}
	}
	if (options.wrap) {
		const { patches: more, uuids: painted } = wrap(snapshot, reading, options.wrap, palette, lines);
		// Single sides were meant more exactly, so they go on top.
		patches.unshift(...more);
		for (const uuid of painted) uuids.add(uuid);
	}
	return { sketch: { label: options.label, basis: { epoch, rev }, create: [], update: [], remove: [], texture: { uuid: texture.uuid }, patches }, palette, lines, uuids: [...uuids] };
}
