import type { Clip } from '../source.ts';
import { count, damaged, type Builder } from './build.ts';
import { child, type FbxObject, type FbxScene } from './fbxFile.ts';
import type { FbxNodes, Pose } from './fbxNodes.ts';
import { makeClip, type Rig } from './rig.ts';

/** FBX counts time in these per second. */
const TICKS = 46186158000;
const CONSTANT = 2, LINEAR = 4, NEXT = 0x100, AUTO = 0x100, TCB = 0x200, USER = 0x400, CLAMPED = 0x1000 | 0x4000, WEIGHTED = 0x3000000;
const CHANNELS = ['Lcl Translation', 'Lcl Rotation', 'Lcl Scaling'];

interface Curve { times: Float64Array; values: ArrayLike<number>; flags: Int32Array; slopes: Float32Array }
/** Per node, channel and axis: a curve, or the value it is held at. */
type Moves = Map<number, (Curve | number | null)[][]>;

function readCurve(scene: FbxScene, { node }: FbxObject): Curve | null {
	const { file } = scene;
	const times = Float64Array.from(file.floats(child(node, 'KeyTime')), (t) => t / TICKS);
	const values = file.floats(child(node, 'KeyValueFloat')), n = times.length;
	if (!n) return null;
	if (values.length < n) throw damaged('an animation has fewer values than moments');
	const flags = new Int32Array(n).fill(LINEAR), slopes = new Float32Array(n * 2);
	// Settings are stored once for a run of keys that share them.
	const own = file.floats(child(node, 'KeyAttrFlags')), data = file.numbers(child(node, 'KeyAttrDataFloat')), runs = file.floats(child(node, 'KeyAttrRefCount'));
	const settings = new Float32Array(data.buffer as ArrayBuffer, 0, data.byteLength >> 2);
	for (let i = 0, run = 0; run < runs.length && i < n; run++) {
		for (let k = 0; k < runs[run] && i < n; k++, i++) {
			flags[i] = own[run] ?? LINEAR;
			slopes[i * 2] = settings[run * 4] || 0;
			slopes[i * 2 + 1] = settings[run * 4 + 1] || 0;
		}
	}
	return { times, values, flags, slopes };
}

/** Slope at a key whose tangents FBX works out by itself: along the line between its neighbours. */
function autoSlope({ times, values, flags }: Curve, i: number): number {
	if (i === 0 || i === times.length - 1) return 0;
	const before = values[i] - values[i - 1], after = values[i + 1] - values[i];
	if (flags[i] & CLAMPED && before * after <= 0) return 0;
	const span = times[i + 1] - times[i - 1];
	return span > 0 ? (before + after) / span : 0;
}
function valueAt(curve: Curve, time: number): number {
	const { times, values, flags, slopes } = curve, last = times.length - 1;
	if (!(time > times[0])) return values[0];
	if (time >= times[last]) return values[last];
	let lo = 0, hi = last;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (times[mid] <= time) lo = mid;
		else hi = mid;
	}
	const a = values[lo], b = values[hi], span = times[hi] - times[lo], t = span > 0 ? (time - times[lo]) / span : 0, flag = flags[lo];
	if (flag & CONSTANT) return flag & NEXT ? b : a;
	if (flag & LINEAR) return a + (b - a) * t;
	const given = (i: number) => !(flags[i] & (AUTO | TCB)) || (flags[i] & USER) !== 0;
	const out = given(lo) ? slopes[lo * 2] : autoSlope(curve, lo), into = given(hi) ? slopes[lo * 2 + 1] : autoSlope(curve, hi);
	const t2 = t * t, t3 = t2 * t;
	return (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * span * out + (3 * t2 - 2 * t3) * b + (t3 - t2) * span * into;
}

export class FbxMotion {
	/** Models that a clip really moves. Many programs write curves for everything, also for what stands still. */
	readonly moved = new Set<FbxObject>();
	private readonly curves = new Map<FbxObject, Curve | null>();

	constructor(private readonly scene: FbxScene) {
		for (const node of scene.of('AnimationCurveNode')) {
			const targets = scene.above(node, 'Model').filter(({ object, property }) => CHANNELS.includes(property) && !this.moved.has(object));
			if (!targets.length) continue;
			const axes = this.axes(node);
			for (const { object, property } of targets) {
				const rest = object.props.vector(property, property === 'Lcl Scaling' ? [1, 1, 1] : [0, 0, 0]);
				const near = (value: number, i: number) => Math.abs(value - rest[i]) <= 1e-4 * (1 + Math.abs(rest[i]));
				if (!axes.every((axis, i) => axis === null || (typeof axis === 'number' ? near(axis, i) : Array.prototype.every.call(axis.values, (value: number) => near(value, i))))) this.moved.add(object);
			}
		}
	}
	/** x, y and z of a curve node: a curve, a fixed value, or null when it says nothing. */
	private axes(node: FbxObject): (Curve | number | null)[] {
		const found = this.scene.under(node, 'AnimationCurve');
		return ['d|X', 'd|Y', 'd|Z'].map((axis) => {
			const curve = found.find((link) => link.property === axis)?.object;
			if (curve && !this.curves.has(curve)) this.curves.set(curve, readCurve(this.scene, curve));
			return (curve && this.curves.get(curve)) ?? (node.props.has(axis) ? node.props.number(axis, 0) : null);
		});
	}

	clips(nodes: FbxNodes, rig: Rig, build: Builder): Clip[] {
		const { scene } = this;
		const { tree } = nodes, clips: Clip[] = [];
		const needed = new Uint8Array(nodes.models.length);
		for (const joint of rig.nodes) for (let node = joint; node >= 0 && !needed[node]; node = tree.parents[node]) needed[node] = 1;
		const order = tree.order.filter((node) => needed[node]);
		let layered = 0, still = 0, eased = false;
		for (const [i, stack] of scene.of('AnimationStack').entries()) {
			const moves: Moves = new Map(), curves: Curve[] = [];
			let used = 0;
			for (const { object: layer } of scene.under(stack, 'AnimationLayer')) {
				let adds = false;
				for (const { object } of scene.under(layer, 'AnimationCurveNode')) {
					for (const { object: model, property } of scene.above(object, 'Model')) {
						const node = nodes.at.get(model)!, channel = CHANNELS.indexOf(property);
						if (channel < 0 || !needed[node]) continue;
						const axes = this.axes(object);
						const channels = moves.get(node) ?? moves.set(node, []).get(node)!;
						// Layers above the first add to it in ways that differ from program to program.
						if (channels[channel]) continue;
						channels[channel] = axes;
						for (const axis of axes) if (axis && typeof axis === 'object') curves.push(axis);
						adds = true;
					}
				}
				if (adds) used++;
			}
			if (used > 1) layered++;
			if (!curves.length) {
				still++;
				continue;
			}
			eased ||= curves.some(({ flags }) => flags.some((flag) => flag & WEIGHTED && !(flag & (CONSTANT | LINEAR))));
			const moving = curves.filter((curve) => curve.times.length > 1), timed = moving.length ? moving : curves;
			let start = Infinity, end = -Infinity;
			for (const { times } of timed) [start, end] = [Math.min(start, times[0]), Math.max(end, times[times.length - 1])];
			// The clip may be a piece of a longer timeline that was exported as a whole.
			const from = stack.props.number('LocalStart', 0) / TICKS, to = stack.props.number('LocalStop', 0) / TICKS;
			if (to > from && from < end && to > start) [start, end] = [Math.max(start, from), Math.min(end, to)];
			const poseOf = (time: number) => (node: number): Pose => {
				const { pose } = nodes.frames[node], channels = moves.get(node);
				if (!channels) return pose;
				return pose.map((rest, c) => (channels[c] ? rest.map((v, axis) => {
					const move = channels[c][axis];
					return move === null ? v : typeof move === 'number' ? move : valueAt(move, time);
				}) : rest)) as Pose;
			};
			clips.push(makeClip(stack.name || `clip_${i + 1}`, Number.isFinite(end - start) ? Math.max(0, end - start) : 0, rig.nodes, (seconds) => nodes.worlds(order, poseOf(start + seconds))));
		}
		if (layered) build.note(`${count(layered, 'clip')} mix several animation layers; only the first is read for each part.`);
		if (still) build.note(`${count(still, 'clip')} move nothing that can be seen and were left out.`);
		if (eased) build.note('Some motion curves have weighted handles; between keys the motion is close, not exact.');
		return clips;
	}
}
