import type { Clip, Mat4 } from '../source.ts';
import { count, damaged, type Builder } from './build.ts';
import { entry, listOf, type GltfAnimation, type GltfFile, type GltfNode } from './gltfFile.ts';
import { chain, mul, rotation, scaling, translation } from './matrix.ts';
import { makeClip, type Rig, type Tree } from './rig.ts';

interface Track {
	node: number;
	slot: 0 | 1 | 2;
	times: Float32Array;
	values: Float32Array;
	how: 'LINEAR' | 'STEP' | 'CUBICSPLINE';
}
/** translation, rotation, scale */
type Parts = [number[], number[], number[]];
const PATHS = ['translation', 'rotation', 'scale'], WIDTHS = [3, 4, 3];

const partsOf = (node: GltfNode): Parts => PATHS.map((path, i) => {
	const value = node[path as 'translation'];
	return Array.isArray(value) && value.length === WIDTHS[i] && value.every(Number.isFinite) ? value : [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]][i];
}) as Parts;
const compose = ([t, r, s]: Parts): Mat4 => chain(translation(t[0], t[1], t[2]), rotation(r[0], r[1], r[2], r[3]), scaling(s[0], s[1], s[2]));

export function localOf(node: GltfNode, moved: boolean): Mat4 {
	if (!moved && Array.isArray(node.matrix) && node.matrix.length === 16 && node.matrix.every(Number.isFinite)) return Float64Array.from(node.matrix);
	const parts = partsOf(node);
	// Things that pop up in a clip often rest at size zero, where nothing could be seen or measured.
	if (moved) parts[2] = parts[2].map((v) => (Math.abs(v) < 1e-6 ? 1 : v));
	return compose(parts);
}

/** Nodes that a clip really moves. Many programs write tracks for everything, also for what stands still. */
export function movedNodes(file: GltfFile): Set<number> {
	const moved = new Set<number>();
	for (const i of listOf(file.json.animations).keys()) {
		for (const { node, slot, values, how } of readTracks(entry(file.json.animations, i, 'animation'), file)) {
			if (moved.has(node)) continue;
			const rest = partsOf(entry(file.json.nodes, node, 'node'))[slot], width = WIDTHS[slot], step = how === 'CUBICSPLINE' ? 3 : 1;
			for (let i = step === 3 ? width : 0; i + width <= values.length; i += width * step) {
				// A turn may be written with either sign.
				const sign = slot === 1 && values[i] * rest[0] + values[i + 1] * rest[1] + values[i + 2] * rest[2] + values[i + 3] * rest[3] < 0 ? -1 : 1;
				if (rest.every((v, k) => Math.abs(values[i + k] * sign - v) <= 1e-5 * (1 + Math.abs(v)))) continue;
				moved.add(node);
				break;
			}
		}
	}
	return moved;
}

function readTracks(animation: GltfAnimation, file: GltfFile): Track[] {
	const tracks: Track[] = [];
	for (const channel of listOf(animation.channels)) {
		const slot = PATHS.indexOf(channel.target?.path) as 0 | 1 | 2, node = channel.target?.node;
		if (slot < 0 || node === undefined) continue;
		entry(file.json.nodes, node, 'node');
		const sampler = entry(animation.samplers, channel.sampler, 'animation sampler');
		const times = file.numbers(sampler.input), values = file.numbers(sampler.output);
		const how = sampler.interpolation === 'STEP' || sampler.interpolation === 'CUBICSPLINE' ? sampler.interpolation : 'LINEAR';
		if (!times.count) continue;
		if (values.data.length < times.count * WIDTHS[slot] * (how === 'CUBICSPLINE' ? 3 : 1)) throw damaged('an animation has fewer values than moments');
		tracks.push({ node, slot, times: times.data as Float32Array, values: values.data as Float32Array, how });
	}
	return tracks;
}

function valueAt({ times, values, how, slot }: Track, time: number): number[] {
	const width = WIDTHS[slot], last = times.length - 1, cubic = how === 'CUBICSPLINE';
	const key = (i: number, part = 1) => Array.from(values.subarray((cubic ? i * 3 + part : i) * width, ((cubic ? i * 3 + part : i) + 1) * width));
	if (!(time > times[0])) return key(0);
	if (time >= times[last]) return key(last);
	let lo = 0, hi = last;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (times[mid] <= time) lo = mid;
		else hi = mid;
	}
	const a = key(lo);
	if (how === 'STEP') return a;
	const b = key(hi), span = times[hi] - times[lo], t = span > 0 ? (time - times[lo]) / span : 0;
	if (cubic) {
		const out = key(lo, 2), into = key(hi, 0), t2 = t * t, t3 = t2 * t;
		return a.map((v, i) => (2 * t3 - 3 * t2 + 1) * v + (t3 - 2 * t2 + t) * span * out[i] + (3 * t2 - 2 * t3) * b[i] + (t3 - t2) * span * into[i]);
	}
	if (slot !== 1) return a.map((v, i) => v + (b[i] - v) * t);
	const dot = a.reduce((sum, v, i) => sum + v * b[i], 0), near = Math.min(1, Math.abs(dot)), angle = Math.acos(near);
	const [p, q] = angle < 1e-3 ? [1 - t, t] : [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)];
	return a.map((v, i) => p * v + (dot < 0 ? -q : q) * b[i]);
}

export function readClips(file: GltfFile, tree: Tree, locals: Mat4[], rig: Rig, build: Builder): Clip[] {
	const clips: Clip[] = [], nodes = listOf(file.json.nodes);
	let shapes = 0, other = 0;
	// Only the joints and what is above them has to be worked out.
	const needed = new Uint8Array(nodes.length);
	for (const joint of rig.nodes) for (let node = joint; node >= 0 && !needed[node]; node = tree.parents[node]) needed[node] = 1;
	const order = tree.order.filter((node) => needed[node]);
	for (const [i, animation] of listOf(file.json.animations).entries()) {
		if (listOf(animation?.channels).some((c) => c.target?.path === 'weights')) shapes++;
		const tracks = readTracks(animation, file).filter((track) => needed[track.node]);
		if (!tracks.length) {
			if (!listOf(animation?.channels).some((c) => c.target?.path === 'weights')) other++;
			continue;
		}
		// Clips cut out of a longer timeline start late. Standing still until then is not part of the motion.
		const moving = tracks.filter((track) => track.times.length > 1);
		const start = Math.min(...(moving.length ? moving : tracks).map((track) => track.times[0])), end = Math.max(...tracks.map((track) => track.times[track.times.length - 1]));
		const byNode = new Map<number, Track[]>();
		for (const track of tracks) byNode.set(track.node, [...(byNode.get(track.node) ?? []), track]);
		const worldsAt = (seconds: number) => {
			const worlds: Mat4[] = [];
			for (const node of order) {
				const own = byNode.get(node);
				let local = locals[node];
				if (own) {
					const parts = partsOf(nodes[node]);
					for (const track of own) parts[track.slot] = valueAt(track, start + seconds);
					local = compose(parts);
				}
				worlds[node] = tree.parents[node] < 0 ? local : mul(worlds[tree.parents[node]], local);
			}
			return worlds;
		};
		clips.push(makeClip(String(animation.name || `clip_${i + 1}`), Number.isFinite(end - start) ? Math.max(0, end - start) : 0, rig.nodes, worldsAt));
	}
	if (shapes) build.note(`${count(shapes, 'clip')} also move blend shapes (e.g. faces), which are not read.`);
	if (other) build.note(`${count(other, 'clip')} move nothing that can be seen and were left out.`);
	return clips;
}
