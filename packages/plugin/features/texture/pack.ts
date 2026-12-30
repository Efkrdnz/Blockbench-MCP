import { boxUvFaces, faceSize, FACES, ToolError, type Cube, type FaceName, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';

/** One rectangle to place: a whole box UV cube or a single face. */
export interface Island {
	id: string;
	width: number;
	height: number;
}
export interface Taken {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Tallest first, each at the highest free spot, then as far left as possible. null when it does not fit. */
export function place(islands: readonly Island[], size: Vec2, taken: readonly Taken[] = []): Map<string, Vec2> | null {
	const [W, H] = size;
	const used = new Uint8Array(W * H);
	const mark = (x: number, y: number, w: number, h: number) => {
		for (let row = Math.max(0, y); row < Math.min(H, y + h); row++) used.fill(1, row * W + Math.max(0, x), row * W + Math.min(W, x + w));
	};
	for (const { x, y, width, height } of taken) mark(x, y, width, height);
	const out = new Map<string, Vec2>();
	const order = islands.map((island, i) => ({ island, i })).sort((a, b) => b.island.height - a.island.height || b.island.width - a.island.width || a.i - b.i);
	for (const { island } of order) {
		const { id, width: w, height: h } = island;
		let spot: Vec2 | null = null;
		search: for (let y = 0; y + h <= H; y++) {
			for (let x = 0; x + w <= W; x++) {
				let free = true;
				check: for (let row = y; row < y + h; row++) {
					for (let col = x + w - 1; col >= x; col--) {
						if (used[row * W + col]) {
							// Everything up to this column is blocked for this row range.
							x = col;
							free = false;
							break check;
						}
					}
				}
				if (free) {
					spot = [x, y];
					break search;
				}
			}
		}
		if (!spot) return null;
		mark(spot[0], spot[1], w, h);
		out.set(id, spot);
	}
	return out;
}

/** Sizes worth trying, smallest area first. Minecraft block textures are square, entity textures may be twice as wide as high. */
export function sizesFor(square: boolean): Vec2[] {
	const out: Vec2[] = [];
	for (let s = 16; s <= 512; s *= 2) {
		out.push([s, s]);
		if (!square) out.push([s * 2, s]);
	}
	return out.sort((a, b) => a[0] * a[1] - b[0] * b[1]);
}

const wholePixels = (v: number) => Math.ceil(v - 1e-4);

export interface PackOptions {
	/** Only these cubes move; the others keep their place and are packed around. */
	cubes: readonly Cube[];
	all: readonly Cube[];
	/** Groups of cube uuids that share one island. The first one is the original. */
	groups: readonly { uuid: string; mirror: boolean }[][];
	size?: Vec2;
	/** Used when it is big enough, instead of the smallest size. */
	prefer?: Vec2;
	square: boolean;
}
export interface CubeUv {
	uuid: string;
	/** Box UV cubes. */
	offset?: Vec2;
	mirror?: boolean;
	/** Leaves box UV first. */
	perFace?: boolean;
	/** Other cubes. */
	faces?: Partial<Record<FaceName, Vec4>>;
}

const boxSize = (cube: Cube): Vec2 => {
	// Rounded up, because some targets read fractional sizes as they are and others round them down.
	const faces = Object.values(boxUvFaces(cube.to.map((v, i) => Math.ceil(v - cube.from[i] - 1e-4)) as Vec3, [0, 0]));
	return [Math.max(...faces.map((f) => Math.max(f[0], f[2]))), Math.max(...faces.map((f) => Math.max(f[1], f[3])))];
};

/** Lays out UVs at one texture pixel per model pixel. */
export function pack(options: PackOptions): { size: Vec2; cubes: CubeUv[]; free: number; smaller?: Vec2 } {
	const { cubes, all, groups } = options;
	const byUuid = new Map(all.map((cube) => [cube.uuid, cube]));
	const copies = new Map<string, { of: Cube; mirror: boolean }>();
	for (const group of groups) {
		const original = byUuid.get(group[0].uuid)!;
		for (const { uuid, mirror } of group.slice(1)) copies.set(uuid, { of: original, mirror });
	}
	const moving = new Set(cubes.map((cube) => cube.uuid));
	const islands: Island[] = [];
	for (const cube of cubes) {
		if (copies.has(cube.uuid)) continue;
		if (cube.boxUv) {
			const [width, height] = boxSize(cube);
			if (width && height) islands.push({ id: cube.uuid, width, height });
			continue;
		}
		for (const face of FACES) {
			if (!cube.faces[face].enabled) continue;
			const [w, h] = faceSize(cube, face).map(wholePixels);
			if (w && h) islands.push({ id: `${cube.uuid}.${face}`, width: w, height: h });
		}
	}
	const taken: Taken[] = [];
	for (const cube of all) {
		if (moving.has(cube.uuid)) continue;
		for (const face of FACES) {
			if (!cube.faces[face].enabled) continue;
			const [x1, y1, x2, y2] = cube.faces[face].uv;
			const x = Math.floor(Math.min(x1, x2)), y = Math.floor(Math.min(y1, y2));
			taken.push({ x, y, width: Math.ceil(Math.max(x1, x2)) - x, height: Math.ceil(Math.max(y1, y2)) - y });
		}
	}

	const fits = (size: Vec2) => taken.every((t) => t.x + t.width <= size[0] && t.y + t.height <= size[1]) && place(islands, size, taken);
	const sizes = options.size ? [options.size] : [...(options.prefer ? [options.prefer] : []), ...sizesFor(options.square)];
	let size: Vec2 | undefined, spots: Map<string, Vec2> | null | false = null;
	for (const candidate of sizes) {
		spots = fits(candidate);
		if (spots) {
			size = candidate;
			break;
		}
	}
	if (!size || !spots) {
		const needed = sizesFor(options.square).find((candidate) => fits(candidate));
		throw new ToolError('BAD_INPUT', `The UVs of ${cubes.length} cubes do not fit into ${options.size ? options.size.join('x') : '512x512'}.`, needed ? `They need ${needed.join('x')}. Or share islands between mirrored limbs with share: "mirrored".` : 'The model is too big for one texture: use fewer or smaller cubes.');
	}

	const out: CubeUv[] = cubes.map((cube) => {
		const copy = copies.get(cube.uuid);
		const source = copy?.of ?? cube;
		const mirror = copy?.mirror ?? false;
		if (cube.boxUv) {
			const offset = spots.get(source.uuid) ?? source.uvOffset;
			// The original keeps its own setting; a mirrored copy has the opposite one.
			return { uuid: cube.uuid, offset, mirror: mirror ? !source.mirrorUv : source.mirrorUv };
		}
		const faces: CubeUv['faces'] = {};
		for (const face of FACES) {
			if (!cube.faces[face].enabled) continue;
			const from: FaceName = mirror && face === 'east' ? 'west' : mirror && face === 'west' ? 'east' : face;
			const spot = spots.get(`${source.uuid}.${from}`);
			if (!spot) {
				if (source !== cube && !moving.has(source.uuid)) faces[face] = flipX(source.faces[from].uv, mirror);
				continue;
			}
			const [w, h] = faceSize(source, from);
			faces[face] = flipX([spot[0], spot[1], spot[0] + w, spot[1] + h], mirror);
		}
		return { uuid: cube.uuid, faces };
	});
	const covered = [...islands, ...taken].reduce((sum, island) => sum + island.width * island.height, 0);
	const least = sizesFor(options.square).find((candidate) => candidate[0] * candidate[1] >= size[0] * size[1] || fits(candidate))!;
	const smaller = least[0] * least[1] < size[0] * size[1] ? least : undefined;
	return { size, cubes: out, ...(smaller ? { smaller } : {}), free: Math.max(0, 1 - covered / (size[0] * size[1])) };
}
const flipX = ([x1, y1, x2, y2]: Vec4, flip: boolean): Vec4 => (flip ? [x2, y1, x1, y2] : [x1, y1, x2, y2]);

/** Same size, and mirror images of each other across the middle of the model (x = 0, or x = 8 for blocks). */
export function mirrorPairs(cubes: readonly Cube[], middle: number): [Cube, Cube][] {
	const out: [Cube, Cube][] = [];
	const free = new Set(cubes);
	const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
	for (const right of cubes) {
		// The +x side is the original: it is the creature's right and comes first in Minecraft's own models.
		if (!free.has(right) || right.from[0] + right.to[0] <= middle * 2 + 0.01) continue;
		const left = cubes.find(
			(cube) => cube !== right && free.has(cube) && cube.boxUv === right.boxUv
				&& near(cube.from[0], middle * 2 - right.to[0]) && near(cube.to[0], middle * 2 - right.from[0])
				&& [1, 2].every((i) => near(cube.from[i], right.from[i]) && near(cube.to[i], right.to[i])),
		);
		if (!left) continue;
		free.delete(left);
		free.delete(right);
		out.push([right, left]);
	}
	return out;
}

/** The UV Minecraft uses when a block model gives none: the face takes the part of a 16x16 picture that lies behind it. */
export function projectedUv(cube: Pick<Cube, 'from' | 'to'>, face: FaceName, unit = 1): Vec4 {
	const [x1, y1, z1] = cube.from, [x2, y2, z2] = cube.to;
	const uv: Record<FaceName, Vec4> = {
		north: [16 - x2, 16 - y2, 16 - x1, 16 - y1],
		south: [x1, 16 - y2, x2, 16 - y1],
		east: [16 - z2, 16 - y2, 16 - z1, 16 - y1],
		west: [z1, 16 - y2, z2, 16 - y1],
		up: [x1, z1, x2, z2],
		down: [x1, 16 - z2, x2, 16 - z1],
	};
	const out = uv[face];
	// Parts outside the block take the picture as if it were repeated.
	for (const axis of [0, 1]) {
		const lo = out[axis], hi = out[axis + 2];
		const shift = lo < 0 || hi > 16 ? Math.floor(lo / 16) * 16 : 0;
		out[axis] = lo - shift;
		out[axis + 2] = hi - shift;
		if (out[axis + 2] > 16) {
			out[axis] = 16 - (hi - lo);
			out[axis + 2] = 16;
		}
	}
	return out.map((v) => v * unit) as Vec4;
}
