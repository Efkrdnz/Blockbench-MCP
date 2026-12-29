import { boneTransforms, cubeTransform, FACES, faceCorners, faceToUv, ToolError, type Cube, type FaceName, type Palette, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { Patch } from '../../../plugin/features/flat/wire.ts';
import { Colors, type Rgba } from '../../../plugin/features/texture/color.ts';
import { sizeOf } from '../modeling/space.ts';
import { buildScene, normalise, scenePoints } from '../vision/scene.ts';
import { partsOf } from '../vision/studio.ts';
import { align, onPicture } from './match.ts';
import { nearest } from './palette.ts';
import type { Lab } from './picture.ts';
import { rampFrom } from './plan.ts';
import { shadesOf, spanOf } from './shade.ts';
import type { Reading } from './state.ts';

export interface Wrap {
	view: string;
	parts?: string[];
	ramps?: Record<string, string>;
}
interface Side {
	cube: Cube;
	face: FaceName;
	w: number;
	h: number;
	/** Lightness per pixel, NaN where the picture says nothing. */
	light: Float64Array;
	color: (Lab | null)[];
	ramp: string;
}
const extent = (cube: Cube, face: FaceName): [number, number] => {
	const [x, y, z] = sizeOf(cube).map((v) => Math.round(v));
	return face === 'up' || face === 'down' ? [x, z] : face === 'north' || face === 'south' ? [x, y] : [z, y];
};
const OTHER: Record<FaceName, FaceName> = { north: 'south', south: 'north', west: 'east', east: 'west', up: 'down', down: 'up' };

/** Lays a straight view over the whole model, and lets the sides the picture does not show follow from the ones it shows. */
export function wrap(snapshot: Snapshot, reading: Reading, { view, parts, ramps = {} }: Wrap, palette: Palette, lines: string[]): { patches: Patch[]; uuids: string[] } {
	const { cut, ink, materials } = reading, { source: { w: sw, h: sh }, lab, solid } = cut, centres = materials.map(({ centre }) => centre);
	const scene = buildScene(snapshot), place = align([...scenePoints(scene)], reading, view), wanted = parts && partsOf(snapshot, parts);
	const named = Object.entries(ramps).map(([ref, ramp]) => ({ ramp, covers: partsOf(snapshot, [ref])[0].covers }));
	const above = new Map(scene.parts.map((part) => [part.ref, part])), bones = boneTransforms(snapshot), { forward } = place.camera;
	const sides: Side[] = [], bare: string[] = [];
	for (const cube of snapshot.cubes) {
		const part = above.get(cube.ref);
		if (!part || (wanted && !wanted.some(({ covers }) => covers(part))) || sizeOf(cube).some((v) => v < 1)) continue;
		const transform = cubeTransform(snapshot, cube, bones);
		// The side that looks at the viewer most.
		const [front] = FACES.map((face) => {
			const [a, b, c, d] = faceCorners(cube, face, transform);
			const out = normalise([(d[1] - a[1]) * (b[2] - a[2]) - (d[2] - a[2]) * (b[1] - a[1]), (d[2] - a[2]) * (b[0] - a[0]) - (d[0] - a[0]) * (b[2] - a[2]), (d[0] - a[0]) * (b[1] - a[1]) - (d[1] - a[1]) * (b[0] - a[0])]);
			return { face, corners: [a, b, c, d], toward: -(out[0] * forward[0] + out[1] * forward[1] + out[2] * forward[2]) };
		}).sort((p, q) => q.toward - p.toward);
		const [w, h] = extent(cube, front.face), [a, b, , d] = front.corners, cells: number[][] = [];
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const list: number[] = [];
			for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
				const [s, t] = [(x + (i + 0.5) / 5) / w, (y + (j + 0.5) / 5) / h];
				const [px, py] = onPicture(place, a.map((v, k) => v + (b[k] - v) * s + (d[k] - v) * t) as Vec3).map(Math.floor), at = py * sw + px;
				if (px >= 0 && py >= 0 && px < sw && py < sh && solid[at] && !ink[at]) list.push(at);
			}
			cells.push(list);
		}
		const at = (i: number): Lab => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
		// Whatever else the piece shows belongs to a neighbour: a leg in front of the belly, the rim of a shell. Lines are darker than any material.
		const votes = new Array<number>(centres.length).fill(0);
		for (const i of cells.flat()) if (lab[i * 3] > 0.25) votes[nearest(centres, at(i))]++;
		const ramp = named.find(({ covers }) => covers(part))?.ramp, asked = materials.findIndex(({ name }) => name === ramp), main = asked >= 0 && votes[asked] ? asked : votes.indexOf(Math.max(...votes));
		if (!votes[main]) {
			bare.push(cube.name);
			continue;
		}
		const color = cells.map((list): Lab | null => {
			const own = list.map(at).filter((c) => c[0] > 0.25 && nearest(centres, c) === main).sort((p, q) => p[0] - q[0]);
			return own.length < 4 ? null : own[own.length >> 1];
		});
		sides.push({ cube, face: front.face, w, h, color, ramp: ramp ?? materials[main].name, light: Float64Array.from(color, (c) => c?.[0] ?? NaN) });
	}
	if (!sides.length) throw new ToolError('BAD_INPUT', 'No cube lies over the thing in the picture.', 'Check the view with bb_match first.');
	if (bare.length) lines.push(`Not over the thing in the picture, so not painted: ${bare.slice(0, 8).join(', ')}.`);

	for (const side of sides) fill(side);
	for (const name of new Set(sides.map(({ ramp }) => ramp))) if (!palette.ramps.some((ramp) => ramp.name === name)) {
		const colors = rampFrom(sides.filter(({ ramp }) => ramp === name).flatMap(({ color }) => color.filter((c): c is Lab => !!c)), 5);
		palette.ramps.push({ name, colors });
		lines.push(`New ramp ${name}: ${colors.join(' ')}.`);
	}
	const colors = new Colors(palette), patches: Patch[] = [];
	const twin = view === 'left' || view === 'right' ? (name: string) => (/^left_/.test(name) ? name.replace('left_', 'right_') : /^right_/.test(name) ? name.replace('right_', 'left_') : null) : () => null;
	const uuids = new Set<string>();
	for (const name of new Set(sides.map(({ ramp }) => ramp))) {
		const own = sides.filter(({ ramp }) => ramp === name), shades = colors.ramp(name), span = spanOf(own.flatMap(({ light }) => [...light]));
		for (const { cube, face, w, h, light } of own) {
			const steps = shadesOf([...light].map((value, k) => ({ k, light: value })), w, h, shades.length, span), grid = (x: number, y: number) => steps.get(y * w + x)!;
			const targets = [cube];
			// The leg on the far side is behind this one in the picture. It gets the same coat.
			const other = twin(cube.name) && snapshot.cubes.find((c) => c.name === twin(cube.name));
			if (other && extent(other, face).join() === `${w},${h}`) targets.push(other);
			for (const target of targets) for (const side of FACES) {
				const mirrored = target !== cube, [fw, fh] = extent(target, side), seen = mirrored ? OTHER[face] : face;
				const shade = around(seen, side, mirrored, grid, w, h, fw, fh);
				if (!shade) continue;
				const patch = put(target, side, fw, fh, (x, y) => shades[Math.max(0, Math.min(shades.length - 1, shade(x, y)))].color);
				if (patch) (patches.push(patch), uuids.add(target.uuid));
			}
		}
	}
	return { patches, uuids: [...uuids] };
}

/** Pixels the picture leaves open take the nearest value in their row, then in their column. */
function fill({ light, color, w, h }: Side): void {
	for (let round = 0; round < w + h && light.some(Number.isNaN); round++) {
		const before = light.slice(), old = [...color];
		before.forEach((v, k) => {
			if (!Number.isNaN(v)) return;
			const near = [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w].find((n) => n >= 0 && n < before.length && !Number.isNaN(before[n]));
			if (near !== undefined) [light[k], color[k]] = [before[near], old[near]];
		});
	}
}

/**
 * The shade of a pixel of one side, worked out from the side that is seen. Standing sides carry its bands around the corner,
 * lying ones take its upper or lower edge, one step lighter on top and one darker below.
 */
function around(seen: FaceName, side: FaceName, mirrored: boolean, grid: (x: number, y: number) => number, w: number, h: number, fw: number, fh: number): ((x: number, y: number) => number) | null {
	const own = mirrored ? (x: number, y: number) => grid(w - 1 - x, y) : grid;
	if (side === seen) return own;
	if (side === OTHER[seen]) return (x, y) => own(seen === 'up' || seen === 'down' ? x : w - 1 - x, seen === 'up' || seen === 'down' ? h - 1 - y : y);
	if (seen === 'up' || seen === 'down') return (_x, y) => Math.max(0, grid(w >> 1, h >> 1) - (y > fh / 2 ? 1 : 0));
	const middle = (row: number) => {
		const list = Array.from({ length: w }, (_, x) => own(x, row)).sort((a, b) => a - b);
		return list[list.length >> 1];
	};
	if (side === 'up') return () => middle(0) + 1;
	if (side === 'down') return () => middle(h - 1) - 1;
	// Around the corner: north lies left of west and right of east as each is seen from outside.
	const order: FaceName[] = ['east', 'north', 'west', 'south'], step = (order.indexOf(side) - order.indexOf(seen) + 4) % 4;
	const column = step === 1 ? w - 1 : 0;
	return fh === h ? (_x, y) => {
		const near = [0, 1, 2].filter((n) => n < w).map((n) => own(column ? w - 1 - n : n, y)).sort((a, b) => a - b);
		return near[near.length >> 1];
	} : null;
}

/** A side as a patch of the texture. */
function put(cube: Cube, face: FaceName, w: number, h: number, color: (x: number, y: number) => Rgba): Patch | null {
	const data = cube.faces[face];
	if (!data.enabled || !w || !h || Math.abs(data.uv[2] - data.uv[0]) < 0.5) return null;
	const [x1, y1] = [Math.floor(Math.min(data.uv[0], data.uv[2]) + 1e-3), Math.floor(Math.min(data.uv[1], data.uv[3]) + 1e-3)], [x2, y2] = [Math.ceil(Math.max(data.uv[0], data.uv[2]) - 1e-3), Math.ceil(Math.max(data.uv[1], data.uv[3]) - 1e-3)];
	const pw = x2 - x1, rgba = new Uint8Array(pw * (y2 - y1) * 4);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const [u, v] = faceToUv(data, (x + 0.5) / w, (y + 0.5) / h), [px, py] = [Math.floor(u) - x1, Math.floor(v) - y1];
		if (px >= 0 && py >= 0 && px < pw && py < y2 - y1) rgba.set(color(x, y), (py * pw + px) * 4);
	}
	return { x: x1, y: y1, w: pw, h: y2 - y1, rgba: Buffer.from(rgba).toString('base64') };
}
