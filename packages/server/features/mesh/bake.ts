import { boneTransforms, cubeTransform, faceCorners, FACES, type Cube, type FaceName, type Palette, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { Picture } from '../flat/drawing.ts';
import { formatRgb, makeRamp, parseRgb, type Rgb } from '../texture/ramp.ts';
import { clusters, finish, type Finish } from '../reference/finish.ts';
import { pointOf, shapeOf } from './frame.ts';
import { surfaceColor } from './picture.ts';
import { cleanName } from './group.ts';
import type { Opened } from './open.ts';
import { eachPoint } from './volume.ts';

/** Coloured points all over the surface of the file, sorted into boxes of one pixel. */
interface Cloud {
	at: Float32Array;
	color: Uint8Array;
	normal: Float32Array;
	part: Int16Array;
	/** Which material of the file. */
	stuff: Int16Array;
	lo: Vec3;
	n: Vec3;
	starts: Uint32Array;
	order: Uint32Array;
}
export function cloudOf(opened: Opened): Cloud {
	const { stage, volume, at: parts } = opened, { position, mesh } = stage, triangles = mesh.index.length / 3;
	const points: number[] = [], colors: number[] = [], normals: number[] = [], owner: number[] = [], stuff: number[] = [];
	const c = new Float64Array(4);
	for (let t = 0; t < triangles; t++) {
		const v = [0, 1, 2].map((k) => {
			const i = mesh.index[t * 3 + k] * 3;
			return [position[i], position[i + 1], position[i + 2]];
		});
		const u = v[1].map((x, k) => x - v[0][k]), w = v[2].map((x, k) => x - v[0][k]);
		const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
		for (let k = 0; k < 3; k++) n[k] /= l;
		eachPoint(position, mesh.index, t, 0.24, (x, y, z, a, b) => {
			surfaceColor(stage, t, a, b, c);
			if (c[3] < 128) return;
			points.push(x, y, z);
			colors.push(c[0], c[1], c[2]);
			normals.push(n[0], n[1], n[2]);
			let part = -1;
			for (const inward of [0.3, 0.9, 0, 1.6]) {
				const q = [x, y, z].map((p, k) => Math.floor((p - (n[k] * inward) / volume.res - volume.lo[k]) * volume.res));
				if (q.some((p, k) => p < 0 || p >= volume.n[k])) continue;
				part = parts[(q[2] * volume.n[1] + q[1]) * volume.n[0] + q[0]];
				if (part >= 0) break;
			}
			owner.push(part);
			stuff.push(mesh.material[t]);
		});
	}
	const count = owner.length, lo = stage.min.map((v) => Math.floor(v) - 1) as Vec3, n = stage.max.map((v, k) => Math.ceil(v) + 1 - lo[k]) as Vec3;
	const cell = (i: number) => (Math.floor(points[i * 3 + 2] - lo[2]) * n[1] + Math.floor(points[i * 3 + 1] - lo[1])) * n[0] + Math.floor(points[i * 3] - lo[0]);
	const starts = new Uint32Array(n[0] * n[1] * n[2] + 1), order = new Uint32Array(count);
	for (let i = 0; i < count; i++) starts[cell(i) + 1]++;
	for (let i = 0; i + 1 < starts.length; i++) starts[i + 1] += starts[i];
	const next = starts.slice();
	for (let i = 0; i < count; i++) order[next[cell(i)]++] = i;
	return { at: Float32Array.from(points), color: Uint8Array.from(colors), normal: Float32Array.from(normals), part: Int16Array.from(owner), stuff: Int16Array.from(stuff), lo, n, starts, order };
}
function* around(cloud: Cloud, p: Vec3, r: number): Iterable<number> {
	const { lo, n, starts, order } = cloud, a = p.map((v, k) => Math.max(0, Math.floor(v - r - lo[k]))), b = p.map((v, k) => Math.min(n[k] - 1, Math.floor(v + r - lo[k])));
	for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) {
		const cell = (z * n[1] + y) * n[0] + x;
		for (let k = starts[cell]; k < starts[cell + 1]; k++) yield order[k];
	}
}

type Lab = [number, number, number];
const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export function toLab(r: number, g: number, b: number): Lab {
	const R = linear(r), G = linear(g), B = linear(b);
	const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
	return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const apart = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface FaceMap {
	cube: Cube;
	face: FaceName;
	w: number;
	h: number;
	/** 0..255 per pixel, three each. */
	rgb: Float32Array;
	/** 0 where a plane has a hole. */
	solid: Uint8Array;
	/** Material of the file per pixel, -1 when guessed. */
	stuff: Int16Array;
	/** Texture pixels per model pixel. */
	fine: number;
	/** How somebody would draw this surface. */
	kind: Exclude<Finish, 'picture'>;
	/** 0 at the root to 1 at the tip, for horns. */
	along?: Float32Array;
}

/** What a thing is decides which shapes its light is drawn in. */
function kindOf(part: string): FaceMap['kind'] {
	if (/horn|tusk|fang|claw|spike|spur|antler|talon|tooth|teeth/.test(part)) return 'horn';
	if (/grip|handle|hilt|wrap/.test(part)) return 'wrap';
	if (/guard|armou?r|plate|helmet|pommel|bolt|band|gear|rock|stone|base|metal|iron|steel/.test(part)) return 'planes';
	return 'soft';
}

/** Small marks that stand out, eyes first of all: too small to win a pixel by majority, and the first thing anybody looks at. */
function marksOf(opened: Opened, cloud: Cloud): Uint8Array {
	const out = new Uint8Array(cloud.part.length), faces = opened.parts.map(({ name }, i) => (/head|face|skull|snout|jaw|eye/.test(name) ? i : -1)).filter((i) => i >= 0), wanted = new Set(faces);
	if (!wanted.size) return out;
	const groups = new Map<string, { list: number[]; lab: Lab }>(), labs = new Map<number, Lab>();
	for (let i = 0; i < cloud.part.length; i++) {
		if (!wanted.has(cloud.part[i])) continue;
		const lab = toLab(cloud.color[i * 3], cloud.color[i * 3 + 1], cloud.color[i * 3 + 2]), key = lab.map((v) => Math.round(v / 0.09)).join(), group = groups.get(key) ?? { list: [], lab };
		labs.set(i, lab);
		group.list.push(i);
		groups.set(key, group);
	}
	const total = [...groups.values()].reduce((sum, { list }) => sum + list.length, 0), large = [...groups.values()].filter(({ list }) => list.length > 0.06 * total);
	for (const { list, lab } of groups.values()) {
		// Points lie a quarter of a pixel apart. More than a dozen square pixels is no mark, a tenth of one is dirt.
		const size = list.length * 0.24 ** 2 * 0.5;
		if (size < 0.12 || size > 12 || list.length > 0.06 * total || large.some((other) => apart(other.lab, lab) < 0.14)) continue;
		for (const i of list) out[i] = 1;
	}
	return out;
}

/** Surface of a part that got no cube there, like a thin band around a post: it colours whatever stands in its place. */
function strays(snapshot: Snapshot, cloud: Cloud, parts: number, homeOf: (cube: Cube) => number, bones: ReturnType<typeof boneTransforms>): Uint8Array {
	const own: { cube: Cube; m: ReturnType<typeof cubeTransform> }[][] = Array.from({ length: parts }, () => []), out = new Uint8Array(cloud.part.length);
	for (const cube of snapshot.cubes) own[homeOf(cube)]?.push({ cube, m: cubeTransform(snapshot, cube, bones) });
	for (let i = 0; i < out.length; i++) {
		const list = own[cloud.part[i]];
		if (!list) continue;
		out[i] = Number(!list.some(({ cube, m }) => {
			const d = [0, 1, 2].map((k) => cloud.at[i * 3 + k] - m[k * 4 + 3]);
			return [0, 1, 2].every((k) => {
				const v = m[k] * d[0] + m[k + 4] * d[1] + m[k + 8] * d[2];
				return v > cube.from[k] - 0.55 && v < cube.to[k] + 0.55;
			});
		}));
	}
	return out;
}
/** Colour of every texture pixel of these cubes, taken from the surface behind it. */
export function sample(opened: Opened, cloud: Cloud, snapshot: Snapshot, cubes: Cube[], fine = 1): FaceMap[] {
	const marks = marksOf(opened, cloud);
	const bones = boneTransforms(snapshot), out: FaceMap[] = [], names = new Map(opened.parts.map((part, i) => [part.name, i]));
	const boneName = new Map(snapshot.bones.map((bone) => [bone.ref, bone.name]));
	const mean = opened.parts.map(() => [0, 0, 0, 0]), oneSided = snapshot.project.format === 'modded_entity';
	for (let i = 0; i < cloud.part.length; i++) if (cloud.part[i] >= 0) for (let k = 0; k < 4; k++) mean[cloud.part[i]][k] += k < 3 ? cloud.color[i * 3 + k] : 1;
	const homeOf = (cube: Cube) => {
		const bone = (cube.parent && boneName.get(cube.parent)) || '', guest = opened.parts.find((part) => part.inside === bone && (cube.name === part.name || cube.name.startsWith(`${part.name}_`)));
		return names.get(guest?.name ?? bone) ?? -1;
	};
	const stray = strays(snapshot, cloud, opened.parts.length, homeOf, bones);
	for (const cube of cubes) {
		const turn = cubeTransform(snapshot, cube, bones), own = homeOf(cube);
		const size = cube.to.map((v, k) => Math.round(v - cube.from[k])), flat = size.some((v) => v === 0);
		for (const face of FACES) {
			if (!cube.boxUv && !cube.faces[face].enabled) continue;
			const [w, h] = (face === 'up' || face === 'down' ? [size[0], size[2]] : face === 'east' || face === 'west' ? [size[2], size[1]] : [size[0], size[1]]).map((v) => v * fine);
			if (!w || !h) continue;
			// Vanilla draws both sides of a plane into the same depth, and two painted ones flicker. One is seen from both.
			if (flat && oneSided && (face === 'down' || face === 'south' || face === 'west')) continue;
			const [a, b, , d] = faceCorners(cube, face, turn), across = b.map((v, k) => (v - a[k]) / w) as Vec3, down = d.map((v, k) => (v - a[k]) / h) as Vec3;
			const normal = [down[1] * across[2] - down[2] * across[1], down[2] * across[0] - down[0] * across[2], down[0] * across[1] - down[1] * across[0]].map((v) => v * fine * fine) as Vec3;
			const thick = face === 'up' || face === 'down' ? size[1] : face === 'east' || face === 'west' ? size[0] : size[2];
			const map: FaceMap = { cube, face, w, h, rgb: new Float32Array(w * h * 3), solid: new Uint8Array(w * h).fill(1), stuff: new Int16Array(w * h).fill(-1), fine, kind: kindOf(own >= 0 ? opened.parts[own].name : cube.name) }, missing: number[] = [];
			const reach = map.kind === 'horn' && own >= 0 ? spanOf(opened, own) : null;
			if (reach) map.along = new Float32Array(w * h);
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				const at = y * w + x, p = a.map((v, k) => v + across[k] * (x + 0.5) + down[k] * (y + 0.5)) as Vec3;
				if (reach) map.along![at] = Math.max(0, Math.min(1, Math.hypot(...p.map((v, k) => v - reach.root[k])) / reach.length));
				const color = texel(cloud, marks, stray, fine, p, across, down, normal, own, flat ? (own >= 0 ? 7 : 1) : Math.max(1, Math.min(3.5, thick / 2 + 0.5)), flat);
				if (color) map.rgb.set(color.rgb, at * 3), (map.stuff[at] = color.stuff);
				else if (flat) map.solid[at] = 0;
				else missing.push(at);
			}
			// What lies behind nothing of the surface takes the colour of its neighbours.
			fillGaps(map, missing, own >= 0 && mean[own][3] ? (mean[own].slice(0, 3).map((v) => v / mean[own][3]) as Vec3) : null);
			out.push(map);
		}
	}
	return out;
}
/** Where a part begins and how far it goes. */
function spanOf(opened: Opened, own: number): { root: Vec3; length: number } | null {
	const part = opened.parts[own], holder = opened.parts.find(({ name }) => name === part.parent);
	if (!holder?.cells.length || !part.cells.length) return null;
	const home = shapeOf(opened.volume, holder.cells).mean, far = (p: Vec3, q: Vec3) => Math.hypot(...p.map((v, k) => v - q[k])), points = part.cells.map((i) => pointOf(opened.volume, i));
	const root = points.reduce((a, b) => (far(b, home) < far(a, home) ? b : a)), length = Math.max(...points.map((p) => far(p, root)));
	return length > 2 ? { root, length } : null;
}
function texel(cloud: Cloud, marks: Uint8Array, stray: Uint8Array, fine: number, p: Vec3, across: Vec3, down: Vec3, normal: Vec3, own: number, deep: number, flat: boolean): { rgb: number[]; stuff: number } | null {
	for (const [wide, facing, same] of flat ? [[0.5, -2, own >= 0]] as const : [[0.5, 0.35, own >= 0], [0.8, 0.1, own >= 0], [0.6, 0.1, false], [1.3, -0.3, own >= 0]] as const) {
		// `across` is as long as a texture pixel, `wide` counts in them.
		const found: { i: number; depth: number }[] = [];
		let top = -Infinity;
		for (const i of around(cloud, p, Math.max(wide, deep))) {
			if (same && cloud.part[i] !== own && !stray[i]) continue;
			const d = [cloud.at[i * 3] - p[0], cloud.at[i * 3 + 1] - p[1], cloud.at[i * 3 + 2] - p[2]];
			if (Math.abs(d[0] * across[0] + d[1] * across[1] + d[2] * across[2]) * fine * fine > wide || Math.abs(d[0] * down[0] + d[1] * down[1] + d[2] * down[2]) * fine * fine > wide) continue;
			const depth = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
			if (depth > (flat ? deep : 2.5) || depth < -deep) continue;
			if (cloud.normal[i * 3] * normal[0] + cloud.normal[i * 3 + 1] * normal[1] + cloud.normal[i * 3 + 2] * normal[2] < facing) continue;
			found.push({ i, depth });
			top = Math.max(top, depth);
		}
		if (!found.length) continue;
		// A pixel of a leaf is there when half of it is covered, or the outline would grow by one all around.
		if (flat && new Set(found.map(({ i }) => [across, down].map((axis) => Math.floor(((cloud.at[i * 3] - p[0]) * axis[0] + (cloud.at[i * 3 + 1] - p[1]) * axis[1] + (cloud.at[i * 3 + 2] - p[2]) * axis[2]) * fine * fine * 2.999 + 1.5)).join())).size < 4) continue;
		// Of an iron band around a post the iron is seen, not the wood under it.
		const outer = found.filter(({ depth }) => depth > top - 0.3), seen = (flat ? found : outer.length > 0.3 * found.length ? outer : found.filter(({ depth }) => depth > top - 0.8)).map(({ i }) => i), step = Math.max(1, Math.floor(seen.length / 24)), few = seen.filter((_, k) => k % step === 0);
		const marked = seen.filter((i) => marks[i]);
		if (marked.length > 0.18 * seen.length) return { rgb: [0, 1, 2].map((k) => marked.reduce((sum, i) => sum + cloud.color[i * 3 + k], 0) / marked.length), stuff: cloud.stuff[marked[0]] };
		// The most typical colour, not the mean: an eye on fur stays an eye, and no colour is made up.
		let best = few[0], least = Infinity;
		for (const i of few) {
			let sum = 0;
			for (const j of few) sum += Math.min(90, Math.abs(cloud.color[i * 3] - cloud.color[j * 3]) + Math.abs(cloud.color[i * 3 + 1] - cloud.color[j * 3 + 1]) + Math.abs(cloud.color[i * 3 + 2] - cloud.color[j * 3 + 2]));
			if (sum < least) (least = sum), (best = i);
		}
		const near = few.filter((j) => [0, 1, 2].every((k) => Math.abs(cloud.color[best * 3 + k] - cloud.color[j * 3 + k]) < 28));
		return { rgb: [0, 1, 2].map((k) => near.reduce((sum, j) => sum + cloud.color[j * 3 + k], 0) / near.length), stuff: cloud.stuff[best] };
	}
	return null;
}
function fillGaps({ w, h, rgb, stuff }: FaceMap, missing: number[], spare: Vec3 | null): void {
	let open = new Set(missing);
	if (open.size === w * h) {
		for (const i of open) rgb.set(spare ?? [128, 128, 128], i * 3);
		return;
	}
	while (open.size) {
		const done: number[] = [];
		for (const i of open) {
			const x = i % w, y = Math.floor(i / w), near = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].filter(([a, b]) => a >= 0 && b >= 0 && a < w && b < h && !open.has(b * w + a));
			if (!near.length) continue;
			const [a, b] = near[0];
			rgb.copyWithin(i * 3, (b * w + a) * 3, (b * w + a) * 3 + 3);
			stuff[i] = stuff[b * w + a];
			done.push(i);
		}
		open = new Set([...open].filter((i) => !done.includes(i)));
	}
}

export interface Baked {
	pictures: Map<string, Partial<Record<FaceName, Picture>>>;
	palette: Palette;
	/** Ramp name to the pixels it covers. */
	share: { name: string; pixels: number; from: string[] }[];
}

/** All colours down to a few ramps, in clean patches. */
export function reduce(maps: FaceMap[], options: { ramps: number; names?: string[]; materials?: string[]; raw?: boolean }): Baked {
	// 1. Every pixel as Lab, thinned out into groups of nearly equal colours.
	const labs = maps.map(({ rgb, w, h }) => Array.from({ length: w * h }, (_, i) => toLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])));
	const bins = new Map<string, { sum: Lab; count: number; stuff: number }>();
	labs.forEach((list, m) => list.forEach((lab, i) => {
		if (!maps[m].solid[i]) return;
		const stuff = maps[m].stuff[i], key = `${stuff}:${lab.map((v) => Math.round(v / 0.03)).join()}`, bin = bins.get(key) ?? { sum: [0, 0, 0] as Lab, count: 0, stuff };
		for (let k = 0; k < 3; k++) bin.sum[k] += lab[k];
		bin.count++;
		bins.set(key, bin);
	}));
	interface Group { sum: Lab; count: number; low: number; high: number; stuff: Map<number, number> }
	let groups: Group[] = [...bins.values()].map(({ sum, count, stuff }) => ({ sum: [...sum] as Lab, count, low: sum[0] / count, high: sum[0] / count, stuff: new Map([[stuff, count]]) }));
	const mean = (group: Group): Lab => group.sum.map((v) => v / group.count) as Lab;
	const several = new Set([...bins.values()].map(({ stuff }) => stuff).filter((v) => v >= 0)).size > 1;
	const total = groups.reduce((sum, { count }) => sum + count, 0);
	/** Shades of one material differ in lightness; two materials differ in hue or lie far apart. */
	const different = (a: Group, b: Group) => {
		const [p, q] = [mean(a), mean(b)], [cp, cq] = [Math.hypot(p[1], p[2]), Math.hypot(q[1], q[2])];
		const tint = Math.hypot(p[1] - q[1], p[2] - q[2]), span = Math.max(a.high, b.high) - Math.min(a.low, b.low);
		// The same hue at another strength is a shadow, not another paint.
		const hue = cp > 0.03 && cq > 0.03 ? Math.abs(p[1] * q[2] - p[2] * q[1]) / Math.max(cp, cq) : tint;
		// What the file itself keeps apart stays apart a little longer, and one material together.
		const common = [...a.stuff].reduce((sum, [key, n]) => sum + Math.min(n / a.count, (b.stuff.get(key) ?? 0) / b.count), 0);
		// The same step in hue shows less in a dark colour, but iron and leather are still two things.
		const dark = 1 / Math.max(0.4, Math.min(1, (p[0] + q[0]) / 1.4));
		return (several ? 0.045 - 0.075 * common : 0) + (tint * 0.5 + hue * 1.1) * dark + Math.max(0, span - 0.16) * 0.55 + Math.abs(p[0] - q[0]) * 0.22;
	};
	const cache = new Map<Group, Map<Group, number>>();
	while (groups.length > 1) {
		let best: [Group, Group] | null = null, least = Infinity;
		groups.forEach((a, i) => {
			let own = cache.get(a);
			if (!own) cache.set(a, (own = new Map()));
			for (const b of groups.slice(i + 1)) {
				let d = own.get(b);
				if (d === undefined) own.set(b, (d = different(a, b)));
				// A handful of pixels only stays by itself when it stands out, as an eye does.
				const small = Math.min(a.count, b.count) / total, value = d * (small < 0.004 ? (several && ![...a.stuff.keys()].some((key) => b.stuff.has(key)) ? 0.8 : 0.55) : 1);
				if (value < least) (least = value), (best = [a, b]);
			}
		});
		// Dark iron on dark wood is iron, even when that makes one ramp more than asked for.
		if (!best || (least > 0.075 && groups.length <= options.ramps) || (least > 0.095 && groups.length <= options.ramps + 2)) break;
		const [a, b] = best as [Group, Group];
		groups = [...groups.filter((g) => g !== a && g !== b), { sum: a.sum.map((v, k) => v + b.sum[k]) as Lab, count: a.count + b.count, low: Math.min(a.low, b.low), high: Math.max(a.high, b.high), stuff: new Map([...a.stuff, ...b.stuff].map(([key]) => [key, (a.stuff.get(key) ?? 0) + (b.stuff.get(key) ?? 0)])) }];
	}
	groups.sort((a, b) => b.count - a.count);

	// 2. Each group becomes a ramp of close shades.
	const strange = (group: Group, stuff: number) => (several && stuff >= 0 && (group.stuff.get(stuff) ?? 0) < 0.25 * group.count ? 0.09 : 0);
	const ofPixel = labs.map((list, m) => {
		const far = (lab: Lab, i: number, group: Group) => close(lab, group, mean(group)) + strange(group, maps[m].stuff[i]);
		const first = list.map((lab, i) => groups.reduce((a, b) => (far(lab, i, b) < far(lab, i, a) ? b : a)));
		if (!several) return first;
		// A thin dark line in a blade is dark blade, and not the leather that happens to be as dark.
		const here = new Map<Group, number>();
		first.forEach((group, i) => maps[m].solid[i] && here.set(group, (here.get(group) ?? 0) + 1));
		const all = [...here.values()].reduce((sum, n) => sum + n, 0) || 1;
		return first.map((group, i) => {
			if (!strange(group, maps[m].stuff[i])) return group;
			const own = (one: Group) => far(list[i], i, one) - (0.25 * (here.get(one) ?? 0)) / all;
			return groups.reduce((a, b) => (own(b) < own(a) ? b : a));
		});
	});
	const used = new Set<string>(), ramps = groups.map((group, g) => {
		const own: { lab: Lab; m: number; i: number }[] = [];
		labs.forEach((list, m) => list.forEach((lab, i) => ofPixel[m][i] === group && maps[m].solid[i] && own.push({ lab, m, i })));
		const pixels = own.length;
		// The shades come from the thing that has most of them, not from a dark line that came along.
		const [main, most] = [...group.stuff].sort((a, b) => b[1] - a[1])[0];
		if (several && most > 0.5 * group.count) {
			const pure = own.filter(({ m, i }) => maps[m].stuff[i] === main);
			if (pure.length > 0.3 * own.length) own.splice(0, own.length, ...pure);
		}
		const light = own.map(({ lab }) => lab[0]).sort((a, b) => a - b), at = (q: number) => light[Math.min(light.length - 1, Math.floor(q * light.length))] ?? mean(group)[0];
		const [low, high] = [at(0.03), at(0.97)], steps = Math.max(1, Math.min(5, Math.round((high - low) / 0.05) + 1));
		const colors: string[] = [];
		for (let s = 0; s < steps; s++) {
			const wanted = steps === 1 ? at(0.5) : low + ((high - low) * s) / (steps - 1);
			const near = own.slice().sort((p, q) => Math.abs(p.lab[0] - wanted) - Math.abs(q.lab[0] - wanted)).slice(0, Math.max(6, Math.round(own.length * 0.08)));
			const rgb = [0, 1, 2].map((k) => near.reduce((sum, { m, i }) => sum + maps[m].rgb[i * 3 + k], 0) / (near.length || 1));
			colors.push(formatRgb(rgb));
		}
		// A colour without shades of its own gets some, so that light and materials have something to work with.
		const base = colors[Math.floor((colors.length - 1) / 2)], full = colors.length >= 4 ? colors : makeRamp({ base, shades: 5, contrast: 'low' });
		const distinct = full.filter((hex, i) => full.indexOf(hex) === i && !used.has(hex));
		for (const hex of distinct) used.add(hex);
		// Iron is a better word than dark grey, if the file has one.
		const word = several && most > 0.7 * group.count ? cleanName(options.materials?.[main] ?? '') : '';
		return { name: options.names?.[g] ?? word, colors: distinct.length ? distinct : full, pixels, from: [] as string[] };
	});
	const names = new Set<string>();
	for (const ramp of ramps) {
		const base = ramp.name || wordFor(parseRgb(ramp.colors[Math.floor(ramp.colors.length / 2)]));
		ramp.name = base;
		// The dark and the light one of a thing say which is which.
		const same = ramps.filter((one) => one !== ramp && names.has(one.name) && one.name.replace(/_(light|dark)$/, '') === base), lightOf = (one: { colors: string[] }) => toLab(...(parseRgb(one.colors[one.colors.length >> 1]) as [number, number, number]))[0];
		if (names.has(ramp.name) && same[0]) ramp.name = `${base}_${lightOf(ramp) > lightOf(same[0]) ? 'light' : 'dark'}`;
		for (let k = 2; names.has(ramp.name); k++) ramp.name = `${base}${k}`;
		names.add(ramp.name);
	}

	// 3. Pixel to ramp and shade, then the crumbs go.
	const pictures: Baked['pictures'] = new Map();
	maps.forEach((map, m) => {
		const { w, h, solid, cube, face } = map, ramp = ofPixel[m].map((group) => groups.indexOf(group));
		tidy(ramp, w, h, solid, (a, b) => apart(mean(groups[a]), mean(groups[b])) > 0.3);
		const shades = ramps.map(({ colors }) => colors.map((hex) => toLab(...(parseRgb(hex) as [number, number, number]))[0]));
		const step = ramp.map((r, i) => shades[r].reduce((best, l, k) => (Math.abs(l - labs[m][i][0]) < Math.abs(shades[r][best] - labs[m][i][0]) ? k : best), 0));
		for (let round = 0; round < 2; round++) calm(step, ramp, w, h);
		if (!options.raw) for (const r of new Set(ramp)) {
			// Sampled pixels are a small photo. Drawn, the same light becomes the few shapes that belong to the thing.
			const on = Uint8Array.from(ramp, (v, i) => Number(v === r && solid[i])), count = on.reduce((sum, v) => sum + v, 0), scale = shades[r];
			if (count < 8 * map.fine || w < 3 || h < 3 || scale.length < 3) continue;
			const [dark, bright] = [scale[0], scale.at(-1)!], light = Float32Array.from(labs[m], ([l]) => Math.max(0, Math.min(1, (l - dark) / (bright - dark || 1))));
			const metal = /iron|steel|metal|silver|gold|stone|rock|grey|black/.test(ramps[r].name), kind = map.kind === 'soft' && metal ? 'planes' : map.kind;
			const rough = finish(kind, { w, h, on, light, fine: map.fine, ...(map.along ? { along: map.along } : {}) }, scale.length), drawn = kind === 'soft' ? clusters({ w, h, on }, rough, 5 * map.fine) : rough;
			on.forEach((v, i) => v && (step[i] = drawn[i]));
		}
		const data = new Uint8Array(w * h * 4);
		ramp.forEach((r, i) => solid[i] && data.set([...parseRgb(ramps[r].colors[step[i]]), 255], i * 4));
		const own = pictures.get(cube.uuid) ?? {};
		own[face] = { w, h, data };
		pictures.set(cube.uuid, own);
	});
	return { pictures, palette: { ramps: ramps.map(({ name, colors }) => ({ name, colors })), locked: false }, share: ramps.map(({ name, pixels, from }) => ({ name, pixels, from })) };
}
const close = (lab: Lab, group: { low: number; high: number }, m: Lab) => Math.hypot(lab[1] - m[1], lab[2] - m[2]) + Math.max(0, group.low - lab[0], lab[0] - group.high) * 0.8 + Math.abs(lab[0] - m[0]) * 0.15;

function neighbours(i: number, w: number, h: number, all: boolean): number[] {
	const x = i % w, y = Math.floor(i / w), out: number[] = [];
	for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && (all || !dx || !dy) && x + dx >= 0 && y + dy >= 0 && x + dx < w && y + dy < h) out.push(i + dy * w + dx);
	return out;
}
/** Single pixels of another material go, unless they stand out so much that they must be an eye or a rivet. */
function tidy(ramp: number[], w: number, h: number, solid: Uint8Array, stands: (a: number, b: number) => boolean): void {
	for (let round = 0; round < 2; round++) {
		const before = ramp.slice();
		for (let i = 0; i < ramp.length; i++) {
			if (!solid[i]) continue;
			const near = neighbours(i, w, h, true).filter((k) => solid[k]), same = near.filter((k) => before[k] === before[i]).length;
			if (same >= 2 || !near.length || (same === 1 && near.length < 5)) continue;
			const count = new Map<number, number>();
			for (const k of near) count.set(before[k], (count.get(before[k]) ?? 0) + 1);
			const [other] = [...count].sort((a, b) => b[1] - a[1])[0];
			if (other !== before[i] && !stands(other, before[i])) ramp[i] = other;
		}
	}
}
/** Shades in patches: what most neighbours of the same material have wins over a single step up or down. */
function calm(step: number[], ramp: number[], w: number, h: number): void {
	const before = step.slice();
	for (let i = 0; i < step.length; i++) {
		const near = neighbours(i, w, h, true).filter((k) => ramp[k] === ramp[i]);
		if (near.length < 3) continue;
		const count = new Map<number, number>([[before[i], 1.6]]);
		for (const k of near) count.set(before[k], (count.get(before[k]) ?? 0) + (k === i - 1 || k === i + 1 || k === i - w || k === i + w ? 1 : 0.6));
		step[i] = [...count].sort((a, b) => b[1] - a[1])[0][0];
	}
}
function wordFor([r, g, b]: Rgb): string {
	const [l, A, B] = toLab(r, g, b), c = Math.hypot(A, B), hue = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
	if (c < 0.03) return l < 0.32 ? 'black' : l < 0.55 ? 'dark_grey' : l < 0.82 ? 'grey' : 'white';
	if (hue < 15 || hue >= 345) return 'pink';
	if (hue < 45) return l < 0.45 ? 'dark_red' : 'red';
	if (hue < 80) return l < 0.35 ? 'dark_brown' : l < 0.55 ? 'brown' : c < 0.06 ? 'beige' : 'orange';
	if (hue < 115) return l < 0.45 ? 'olive' : c < 0.07 ? 'cream' : 'yellow';
	if (hue < 165) return 'green';
	if (hue < 220) return 'teal';
	if (hue < 280) return 'blue';
	return 'purple';
}
export type Marks = Map<Ref, FaceMap[]>;
