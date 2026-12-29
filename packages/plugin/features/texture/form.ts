import { apply, boneTransforms, cubeCorners, cubeTransform, faceCorners, FACES, IDENTITY, type Cube, type FaceName, type Matrix, type Snapshot, type Vec3 } from '@bbmcp/contract';

/** One face with its pixels as places in space. */
export interface Plot {
	cube: Cube;
	face: FaceName;
	width: number;
	height: number;
	/** Where the middle of a pixel is in the model. */
	world(x: number, y: number): Vec3;
	/** Directions in the model, length 1: out of the face, to the right and up on it. */
	out: Vec3;
	right: Vec3;
	up: Vec3;
	/** Editor axis (0 x, 1 y, 2 z) and its direction to the right and down on the face; `through` points out of it. */
	across: { axis: number; sign: 1 | -1 };
	down: { axis: number; sign: 1 | -1 };
	through: number;
	/** Pixels per model unit. */
	density: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a: Vec3, d: Vec3, k: number): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
function unit(v: Vec3): Vec3 {
	const length = Math.hypot(...v) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
}
/** Rotations and positive scales only, which is all a cube at rest has. */
function invert(m: Matrix): Matrix {
	const [a, b, c, x, d, e, f, y, g, h, i, z] = m;
	const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
	const k = 1 / (a * A + b * B + c * C);
	const r = [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k];
	return [r[0], r[1], r[2], -(r[0] * x + r[1] * y + r[2] * z), r[3], r[4], r[5], -(r[3] * x + r[4] * y + r[5] * z), r[6], r[7], r[8], -(r[6] * x + r[7] * y + r[8] * z)];
}

interface Solid {
	uuid: string;
	inverse: Matrix;
	min: Vec3;
	max: Vec3;
}

/** The whole model as something that casts shadows. */
export class Form {
	readonly #solids: Solid[] = [];
	readonly #shells: Solid[] = [];
	readonly #transforms = new Map<string, Matrix>();
	readonly #cubes: readonly Cube[];
	/** Editor axis from head to tail: the longer one on the ground. */
	readonly length: 0 | 2;

	constructor(snapshot: Snapshot) {
		this.#cubes = snapshot.cubes;
		const reach = (axis: 0 | 2) => Math.max(...snapshot.cubes.map((cube) => cube.to[axis])) - Math.min(...snapshot.cubes.map((cube) => cube.from[axis]));
		this.length = reach(0) > reach(2) + 0.5 ? 0 : 2;
		const bones = boneTransforms(snapshot);
		for (const cube of snapshot.cubes) {
			const transform = cubeTransform(snapshot, cube, bones);
			this.#transforms.set(cube.uuid, transform);
			// Flat cut-outs such as hair and grass cast no shadow worth painting.
			if (!cube.visible || cube.to.some((v, i) => v - cube.from[i] + 2 * cube.inflate < 0.2)) continue;
			// A shell (moss, a sleeve) will be torn or worn through: what lies under it has to be finished as well.
			const shell = cube.inflate > 0 && cube.inflate <= 1;
			(shell ? this.#shells : this.#solids).push({ uuid: cube.uuid, inverse: invert(transform), min: cube.from.map((v) => v - cube.inflate) as Vec3, max: cube.to.map((v) => v + cube.inflate) as Vec3 });
		}
	}
	plot(cube: Cube, face: FaceName, width: number, height: number): Plot {
		const [tl, tr, , bl] = faceCorners(cube, face, this.#transforms.get(cube.uuid) ?? IDENTITY);
		const [etl, etr, , ebl] = faceCorners(cube, face, IDENTITY);
		const right = sub(tr, tl), down = sub(bl, tl);
		const axisOf = (v: Vec3) => {
			const axis = v.reduce((best, value, i) => (Math.abs(value) > Math.abs(v[best]) ? i : best), 0);
			return { axis, sign: (v[axis] < 0 ? -1 : 1) as 1 | -1 };
		};
		const across = axisOf(sub(etr, etl)), below = axisOf(sub(ebl, etl));
		const r = unit(right), u = unit([-down[0], -down[1], -down[2]]);
		return {
			cube, face, width, height, right: r, up: u,
			out: unit([r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]]),
			across, down: below, through: 3 - across.axis - below.axis,
			density: width / (Math.hypot(...right) || 1),
			world: (x, y) => along(along(tl, right, (x + 0.5) / width), down, (y + 0.5) / height),
		};
	}
	/** Eight corners in space, order x-y-z bits as in the contract. */
	corners(cube: Cube): Vec3[] {
		return cubeCorners(cube, this.#transforms.get(cube.uuid) ?? IDENTITY);
	}
	/** Do these two parts lie on or in each other? */
	touch(a: Cube, points: readonly Vec3[], slack = 0.3): boolean {
		const solid = this.#solids.find(({ uuid }) => uuid === a.uuid);
		return !!solid && points.some((p) => apply(solid.inverse, p).every((v, i) => v > solid.min[i] - slack && v < solid.max[i] + slack));
	}
	/** Solid parts that are not among these. */
	others(except: ReadonlySet<string>): Cube[] {
		return this.#cubes.filter((cube) => !except.has(cube.uuid) && this.#solids.some(({ uuid }) => uuid === cube.uuid));
	}
	/** The pixel of another part that lies behind a point, looking against `out`. */
	behind(point: Vec3, out: Vec3, limit: number, except: string): { cube: Cube; face: FaceName; s: number; t: number } | null {
		for (let k = 0; k <= limit; k += 0.25) {
			const p = along(point, out, -k);
			const hit = this.#solids.find(({ uuid, inverse, min, max }) => uuid !== except && apply(inverse, p).every((v, i) => v > min[i] && v < max[i]));
			if (!hit) continue;
			const cube = this.#cubes.find(({ uuid }) => uuid === hit.uuid)!;
			for (const face of FACES) {
				const plot = this.plot(cube, face, 1, 1);
				if (plot.out[0] * out[0] + plot.out[1] * out[1] + plot.out[2] * out[2] < 0.7) continue;
				const [tl, tr, , bl] = faceCorners(cube, face, this.#transforms.get(cube.uuid) ?? IDENTITY);
				const d = sub(p, tl), r = sub(tr, tl), b = sub(bl, tl);
				const share = (v: Vec3) => (d[0] * v[0] + d[1] * v[1] + d[2] * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2 || 1);
				const [s, t] = [share(r), share(b)];
				if (s >= 0 && s < 1 && t >= 0 && t < 1) return { cube, face, s, t };
			}
			return null;
		}
		return null;
	}
	/** Does something stand on the way from here, up to `far`? `only`: these alone count as in the way. */
	blocked(from: Vec3, way: Vec3, far: number, only?: ReadonlySet<string>): boolean {
		const there = along(from, way, 1);
		return (only ? [...this.#solids, ...this.#shells] : this.#solids).some(({ uuid, inverse, min, max }) => {
			if (only && !only.has(uuid)) return false;
			const start = apply(inverse, from), next = apply(inverse, there);
			let near = 0, end = far;
			for (let i = 0; i < 3 && near < end; i++) {
				const step = next[i] - start[i];
				if (Math.abs(step) < 1e-9) {
					if (start[i] <= min[i] || start[i] >= max[i]) return false;
					continue;
				}
				const [a, b] = [(min[i] - start[i]) / step, (max[i] - start[i]) / step];
				near = Math.max(near, Math.min(a, b));
				end = Math.min(end, Math.max(a, b));
			}
			return end - near > 0.05;
		});
	}
	/** Is this point inside the model? Shells do not count, unless `only` names the cubes to look at. `but`: as if these were not there. */
	inside(point: Vec3, only?: ReadonlySet<string>, but?: ReadonlySet<string>): boolean {
		for (const { uuid, inverse, min, max } of only ? [...this.#solids, ...this.#shells].filter((solid) => only.has(solid.uuid)) : this.#solids) {
			if (but?.has(uuid)) continue;
			const [x, y, z] = apply(inverse, point);
			if (x > min[0] && x < max[0] && y > min[1] && y < max[1] && z > min[2] && z < max[2]) return true;
		}
		return false;
	}
	/** Does the model come up again within so many pixels? */
	near(point: Vec3, direction: Vec3, limit: number, step = 1, but?: ReadonlySet<string>): boolean {
		for (let k = 1; k <= limit; k++) if (this.inside(along(point, direction, k * step), undefined, but)) return true;
		return false;
	}
	/** One shade for light from above. A top that is mostly covered shows only as a thin line and keeps the shade of the sides. */
	turn(plot: Plot): -1 | 0 | 1 {
		if (Math.abs(plot.out[1]) < 0.6) return 0;
		if (plot.out[1] < 0) return -1;
		let open = 0;
		for (let y = 0; y < plot.height; y++) for (let x = 0; x < plot.width; x++) open += Number(!this.inside(along(plot.world(x, y), plot.out, 0.4 / plot.density)));
		return open / (plot.width * plot.height) > 0.3 ? 1 : 0;
	}
	/** Which pixels of a face lie inside other parts and can never be seen. */
	covers(plot: Plot): (x: number, y: number) => boolean {
		return (x, y) => this.inside(along(plot.world(x, y), plot.out, 0.4 / plot.density));
	}
	/** Where two parts overlap, a sliver of the covered face often still shows. Which pixel of the same cube is seen right beside it? */
	beside(plot: Plot, x: number, y: number, others: readonly Plot[]): { plot: Plot; x: number; y: number } | null {
		const at = plot.world(x, y);
		let best: { plot: Plot; x: number; y: number } | null = null, least = Infinity;
		for (const other of others) {
			if (other.face === plot.face || other.width < 1 || other.height < 1 || Math.abs(dot(other.out, plot.out)) > 0.5) continue;
			const d = sub(other.world(0, 0), at), away = dot(d, other.out);
			const pixel = [-dot(d, other.right) * other.density, dot(d, other.up) * other.density].map(Math.round);
			const [px, py] = [Math.max(0, Math.min(other.width - 1, pixel[0])), Math.max(0, Math.min(other.height - 1, pixel[1]))];
			if (away < least && !this.inside(along(other.world(px, py), other.out, 0.4 / other.density))) [least, best] = [away, { plot: other, x: px, y: py }];
		}
		return best;
	}
	/** Pixels of which only a thin strip stays in sight between another part and the edge of the face: too narrow to be drawn on. */
	sliver(plot: Plot): (x: number, y: number) => boolean {
		const { width, height, density } = plot, step = 0.1 * density;
		const hidden = (x: number, y: number) => this.inside(along(plot.world(x, y), plot.out, 0.4 / density));
		return (x, y) => [[1, 0], [0, 1]].some(([dx, dy]) => {
			// Along the line through this pixel: how much of it is open, and does the strip lie between a part and the edge?
			let from = 0, open = 0, wall = hidden(x, y), edge = false;
			if (wall) {
				// The middle is covered. Look for the strip inside the pixel.
				const sign = [1, -1].find((side) => !hidden(x + dx * side * 0.49, y + dy * side * 0.49));
				if (!sign) return false;
				while (hidden(x + dx * sign * from, y + dy * sign * from)) from += step / 2;
				[dx, dy] = [dx * sign, dy * sign];
			}
			for (const sign of wall ? [1] : [1, -1]) {
				for (let k = 1; ; k++) {
					const [px, py] = [x + dx * sign * (from + k * step), y + dy * sign * (from + k * step)];
					if (px < -0.5 || py < -0.5 || px > width - 0.5 || py > height - 0.5) { edge = true; break; }
					if (hidden(px, py)) { wall = true; break; }
					if (++open * 0.1 > 0.7) return false;
				}
			}
			return wall && edge;
		});
	}
	/** How far the model goes on from here, up to `limit`. */
	reach(point: Vec3, direction: Vec3, limit: number): number {
		for (let k = 1; k <= limit; k++) if (!this.inside(along(point, direction, k))) return k - 1;
		return limit;
	}
}

/** Edges as a hand draws them: strokes of different length with gaps, not a ruled line. */
const STROKES = '1110111110011110111111011100111101111100';
/** How far a shadow border hangs down, pixel by pixel along it. */
const TEETH = [0, 0, 1, 1, 1, 0, 1, 2, 1, 1, 0, 0, 0, 1, 0, 0, 1, 1, 2, 2, 1, 0, 0, 1, 1, 0, 0, 0, 1, 1, 1, 0];
/** The same for hair and leaves: pointed locks of different length. */
const LOCKS = [0, 1, 3, 4, 2, 0, 0, 1, 2, 1, 0, 2, 4, 5, 3, 1, 0, 0, 2, 3, 1, 0, 1, 3, 2, 0];
export const pick = <T>(list: ArrayLike<T>, at: number): T => list[((at % list.length) + list.length) % list.length];
export const strokeAt = (at: number) => pick(STROKES, at) === '1';
export const lockAt = (at: number) => pick(LOCKS, Math.round(at));
export const toothAt = (at: number) => pick(TEETH, at);

/** Materials are drawn in two sizes: for Minecraft's own pixels, and for textures twice as fine. */
export const fineness = ({ density }: Pick<Plot, 'density'>): 1 | 2 => (density > 1.4 ? 2 : 1);

/** hard: worn, lit edges (wood, stone, metal, bone). soft: a rounded form (fur, cloth, skin, leaves). none: only shadows. */
export type Edges = 'hard' | 'soft' | 'none';
/** How bright the game shows a face that looks this way. */
export const dayOn = ([x, y, z]: Vec3) => x * x * 0.6 + y * y * (y > 0 ? 1 : 0.5) + z * z * 0.8;
const UP: Vec3 = [0, 1, 0], DOWN: Vec3 = [0, -1, 0];

/** Steps along the ramp for every pixel of a face. `own`: parts of the same surface, they throw no shadow on each other. */
export function lightOn(form: Form, plot: Plot, edges: Edges | 'contact', own?: ReadonlySet<string>): (x: number, y: number) => number {
	const { width, height, out, right, up } = plot;
	const unitPx = 1 / plot.density, fine = fineness(plot);
	const left = right.map((v) => -v) as Vec3, down = up.map((v) => -v) as Vec3;
	const steep = Math.abs(out[1]) < 0.75;
	// On posts and grips broken edges and teeth would fall apart into camouflage: there the light goes in whole rows.
	const narrow = Math.min(width, height) < 4 * fine;
	const stroke = (i: number) => narrow || strokeAt(i), tooth = (i: number) => {
		if (narrow) return 0;
		const teeth = edges === 'soft' ? lockAt : toothAt;
		// Twice as fine: the teeth stay as large as they were and get a slanted side.
		return fine === 1 ? teeth(i) : teeth(i >> 1) + teeth((i + 1) >> 1);
	};
	const seed = Math.round((plot.cube.from[0] + plot.cube.from[1] * 3 + plot.cube.from[2] * 5) * plot.density) + { north: 0, east: 7, south: 13, west: 19, up: 23, down: 29 }[plot.face];
	return (x, y) => {
		const at = plot.world(x, y);
		const front = along(at, out, 0.4 * unitPx), within = along(at, out, -0.4 * unitPx);
		// Covered by another part. Where turned parts overlap a sliver of it still shows, and must not shine as a bright line.
		if (form.inside(front)) return own ? 0 : -1;
		if (own && edges === 'contact') return shadowOf(form, at, front, out, steep, narrow, [left, right, up, down], unitPx, fine, own);
		let step = 0;
		// What stands above or on the left keeps the light away. On a floor every wall does.
		const beside = !steep ? [left, right, up, down] : narrow ? [up] : [left, up];
		const under = steep && form.inside(along(along(at, out, 0.6 * unitPx), UP, 2 * fine * unitPx));
		const touched = beside.some((side) => form.inside(along(front, side, unitPx)));
		// The second row of a contact shadow, broken: the edge of a shadow is never ruled.
		const close = fine > 1 && !touched && beside.some((side) => form.inside(along(front, side, 2 * unitPx))) && (narrow || strokeAt(x + 2 * y + seed));
		// Hair, cloth and leaves have no sharp line where they meet: the shadow is short and broken.
		const shaded = edges === 'soft' ? touched && stroke(x + y + seed) : touched || under;
		if (shaded) step -= fine > 1 && touched && edges !== 'soft' ? 2 : 1;
		else if (close) step -= 1;
		// Gaps and slots: something stands close in front and keeps the light out.
		if (form.near(front, out, 4 * fine, unitPx)) step -= 1;
		/** The shape ends just beyond this pixel. */
		const ends = (side: Vec3) => !form.inside(along(within, side, unitPx)) && !form.inside(along(front, side, unitPx));
		if (steep) {
			const lit = up[1] > 0.3 && ends(up);
			// How much of the body is above and below here: its lower part turns away from the light.
			const above = form.reach(within, UP, 24), below = form.reach(within, DOWN, 24);
			const tall = (above + below + 1) * plot.density;
			if (tall >= 5 && edges !== 'contact') {
				const band = Math.min(6 * fine, Math.round(tall * 0.2));
				if (below * plot.density < band + tooth(x + seed)) step -= 1;
				// Only the top of the whole body is rounded, not the upper end of a shoulder that lies against it.
				else if (!shaded && edges === 'soft' && !form.inside(along(along(within, UP, above + 1.5), out, -2 * unitPx)) && above * plot.density < Math.min(3 * fine, Math.round(tall * 0.12)) + tooth(x + seed + 9) * 0.7 - 0.5) step += 1;
			}
			if (edges === 'hard' && !shaded && !close) {
				if (lit && stroke(x + seed)) step += 1;
				else if (width > 3 && height > 3 && up[1] > 0.3 && ends(down) && step === 0 && !strokeAt(x + seed + 5)) step -= 1;
			}
		} else if (out[1] > 0 && edges === 'hard' && !shaded && width > 3 && height > 3) {
			// Rim of a top: worn where things rub along it.
			const rim = (ends(up) && stroke(x + seed)) || (ends(left) && stroke(y + seed + 11));
			if (rim) step += 1;
			else if ((ends(down) && !strokeAt(x + seed + 3)) || (ends(right) && !strokeAt(y + seed + 17))) step -= 1;
		}
		return Math.max(-2, step);
	};
}

/** Only what other parts do to this pixel. */
function shadowOf(form: Form, at: Vec3, front: Vec3, out: Vec3, steep: boolean, narrow: boolean, [left, right, up, down]: Vec3[], px: number, fine: number, own: ReadonlySet<string>): number {
	const beside = !steep ? [left, right, up, down] : narrow ? [up] : [left, up];
	const touched = beside.some((side) => form.inside(along(front, side, px), undefined, own));
	const under = steep && form.inside(along(along(at, out, 0.6 * px), UP, 2 * fine * px), undefined, own);
	return Math.max(-2, -Number(touched || under) - Number(form.near(front, out, 4 * fine, px, own)));
}
