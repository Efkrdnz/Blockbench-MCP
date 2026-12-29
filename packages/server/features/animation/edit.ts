import { resolveRef, ToolError, type Animation, type Channel, type Key, type KeyValue, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { easing } from './easing.ts';
import { soften } from './flow.ts';
import { byTime, curveOf, fitTrack, isNumeric, numericTrack, playable, roundFor, shiftLoop, tidy, TOLERANCE, type Playback } from './keys.ts';

export const OPS = ['set', 'delete', 'shift', 'retime', 'scale', 'ease', 'mirror', 'bake', 'smooth'] as const;
export interface Op {
	op: (typeof OPS)[number];
	bones?: string[];
	channels?: ('rot' | 'pos' | 'scale')[];
	from?: number;
	to?: number;
	t?: number;
	v?: KeyValue[];
	ease?: string;
	by?: number;
	factor?: number;
	ticks?: number;
}
type Track = { bone: Ref; channel: Channel; keys: Key[] };
const CHANNEL = { rot: 'rotation', pos: 'position', scale: 'scale' } as const;

/** The other side's name: left_arm and right_arm, arm_l and arm_r, LeftArm and RightArm. null for a middle bone. */
export function otherSide(name: string): string | null {
	const swap = (word: string) => {
		const other = word.toLowerCase() === 'left' ? 'right' : 'left';
		return word === word.toUpperCase() ? other.toUpperCase() : word[0] === word[0].toUpperCase() ? other[0].toUpperCase() + other.slice(1) : other;
	};
	if (/left|right/i.test(name)) return name.replace(/left|right/i, swap);
	const short = /(^|[_.-])([lrLR])(?=$|[_.-]|\d)/;
	if (short.test(name)) return name.replace(short, (_all, gap: string, side: string) => gap + ({ l: 'r', r: 'l', L: 'R', R: 'L' } as Record<string, string>)[side]);
	return null;
}
const negative = (v: KeyValue): KeyValue => (typeof v === 'number' ? -v || 0 : `-(${v})`);
function mirrored(channel: Channel, v: readonly KeyValue[]): Key['v'] {
	const [x, y, z] = v;
	if (channel === 'rotation') return [x, negative(y), negative(z)];
	return channel === 'position' ? [negative(x), y, z] : [x, y, z];
}

export interface Edited {
	tracks: Track[];
	length: number;
	notes: string[];
}

/** Applies the operations to a copy of the clip's tracks and returns the tracks that changed, complete. */
export function edit(snapshot: Snapshot, clip: Animation, ops: Op[], options: { length: number; loop: Animation['loop']; playback: Playback }): Edited {
	const { loop, playback } = options;
	let { length } = options;
	const notes: string[] = [];
	const tracks = new Map<string, Track>(clip.tracks.map((track) => [`${track.bone} ${track.channel}`, { ...track, keys: structuredClone(track.keys) }]));
	const touched = new Set<string>();
	const find = (name: string) => resolveRef(snapshot.bones, name, 'bone').ref;
	const put = (bone: Ref, channel: Channel, keys: Key[]) => {
		const id = `${bone} ${channel}`;
		tracks.set(id, { bone, channel, keys: byTime(keys).map(tidy) });
		touched.add(id);
	};
	const get = (bone: Ref, channel: Channel) => tracks.get(`${bone} ${channel}`)?.keys ?? [];
	const need = (op: Op, ...fields: (keyof Op)[]) => {
		const missing = fields.filter((field) => op[field] === undefined);
		if (missing.length) throw new ToolError('BAD_INPUT', `"${op.op}" needs ${missing.join(' and ')}.`);
	};

	for (const op of ops) {
		const wanted = op.bones?.map(find);
		const channels = op.channels?.map((c) => CHANNEL[c]);
		const inRange = (key: Key) => key.t >= (op.from ?? 0) - 1e-6 && key.t <= (op.to ?? Infinity) + 1e-6;
		const chosen = () => {
			const list = [...tracks.values()].filter((track) => (!wanted || wanted.includes(track.bone)) && (!channels || channels.includes(track.channel)) && track.keys.length);
			if (!list.length) throw new ToolError('NOT_FOUND', `"${op.op}" finds no keys${wanted ? ` on ${wanted.join(', ')}` : ''} in ${clip.ref}.`, 'bb_motion shows which bones have keys.');
			return list;
		};
		const numbers = (track: Track) => {
			if (!numericTrack(track.keys)) throw new ToolError('BAD_INPUT', `${track.bone} ${track.channel} is written in Molang, so "${op.op}" cannot work on it.`, 'Replace it with bb_keys op "set", or leave the bone out.');
			return track.keys;
		};
		switch (op.op) {
			case 'set': {
				need(op, 'bones', 't', 'v');
				if (op.t! > length) throw new ToolError('BAD_INPUT', `Tick ${op.t} is behind the end of the clip (${length}).`, 'Pass length to make the clip longer.');
				if (op.ease && op.ease !== 'hold') easing(op.ease);
				const text = op.v!.find((v) => typeof v === 'string');
				if (text !== undefined && !playback.molang) throw new ToolError('TARGET_LIMIT', `${playback.label} cannot play Molang.`, 'Use numbers, or a wave in bb_animate.');
				if ((channels?.length ?? 1) !== 1) throw new ToolError('BAD_INPUT', '"set" writes one channel at a time.');
				const channel = channels?.[0] ?? 'rotation';
				for (const bone of wanted!) {
					const keys = byTime(get(bone, channel)).filter((key) => Math.abs(key.t - op.t!) > 0.01);
					const old = get(bone, channel).find((key) => Math.abs(key.t - op.t!) <= 0.01);
					const before = [...keys].reverse().find((key) => key.t < op.t!);
					const value = [...op.v!] as Key['v'];
					const after = keys.find((key) => key.t > op.t!);
					// Between smooth keys it is one of them.
					const interp = !op.ease && (old ?? before ?? after)?.interp === 'catmullrom' && (old ?? after ?? before)?.interp === 'catmullrom' ? 'catmullrom' : 'linear';
					const key: Key = op.ease === 'hold' && before ? { t: op.t!, v: [...(before.post ?? before.v)], post: value, interp: 'linear' } : { t: op.t!, v: value, interp, easing: op.ease ?? old?.easing };
					// The two ends of a loop are one moment.
					const twin = loop === 'loop' && (op.t === 0 || op.t === length) ? keys.find((key) => key.t === length - op.t!) : undefined;
					put(bone, channel, [...keys.filter((key) => key !== twin), key, ...(twin ? [{ ...twin, v: [...op.v!] as Key['v'], post: undefined }] : [])]);
				}
				break;
			}
			case 'delete':
				for (const track of chosen()) put(track.bone, track.channel, track.keys.filter((key) => !inRange(key)));
				break;
			case 'shift': {
				need(op, 'by');
				const by = Math.round(op.by!);
				for (const track of chosen()) {
					if (loop === 'loop' && op.from === undefined && op.to === undefined) {
						put(track.bone, track.channel, shiftLoop(playable(numbers(track), track.channel, playback, loop).keys, by, length, track.channel, playback));
						continue;
					}
					// The rest pose at 0 stays, so that the bone starts later instead of jumping.
					const moving = track.keys.filter((key) => inRange(key) && (key.t > 0 || op.from !== undefined));
					const fixed = track.keys.filter((key) => !moving.includes(key));
					const moved = moving.map((key) => ({ ...key, t: Math.min(length, Math.max(0, key.t + by)) }));
					const clash = moved.find((key, i) => fixed.some((other) => Math.abs(other.t - key.t) < 0.5) || moved.some((other, k) => k !== i && Math.abs(other.t - key.t) < 0.5));
					if (clash && clash.t < length) throw new ToolError('BAD_INPUT', `Shifting ${track.bone} by ${by} puts two keys on tick ${clash.t}.`, 'Shift by less, or shift the keys around them too.');
					// Keys pushed over the end meet there. The later one is where the bone was going.
					const kept = moved.filter((key, i) => !moved.some((other, k) => k > i && other.t === key.t));
					if (kept.length < moved.length) notes.push(`${track.bone} ${track.channel}: ${moved.length - kept.length} keys fell off the end of the clip.`);
					put(track.bone, track.channel, [...fixed, ...kept]);
				}
				break;
			}
			case 'retime': {
				need(op, 'from', 'to', 'ticks');
				const [from, to, ticks] = [op.from!, op.to!, Math.round(op.ticks!)];
				if (!(to > from) || ticks < 1) throw new ToolError('BAD_INPUT', '"retime" needs from before to, and at least 1 tick.');
				const change = ticks - (to - from);
				const at = (t: number) => (t <= from ? t : t >= to ? t + change : from + Math.round(((t - from) / (to - from)) * ticks));
				for (const track of chosen()) {
					const keys: Key[] = [];
					for (const key of track.keys) {
						const t = at(key.t);
						const same = keys.findIndex((other) => Math.abs(other.t - t) < 0.5);
						// In a squeezed stretch the later key wins, but never over the ends of the stretch.
						if (same >= 0 && keys[same].t === from) continue;
						if (same >= 0) keys.splice(same, 1);
						keys.push({ ...key, t });
					}
					if (keys.length < track.keys.length) notes.push(`${track.bone} ${track.channel}: ${track.keys.length - keys.length} keys had no room and were merged.`);
					put(track.bone, track.channel, keys);
				}
				if (!wanted && !channels) length += change;
				break;
			}
			case 'scale': {
				need(op, 'factor');
				for (const track of chosen()) {
					const rest = track.channel === 'scale' ? 1 : 0;
					const grow = (v: Key['v']) => v.map((x) => (typeof x === 'number' ? rest + (x - rest) * op.factor! : rest ? `1 + (${x} - 1) * ${op.factor}` : `(${x}) * ${op.factor}`)) as Key['v'];
					const neat = (v: Key['v']) => (isNumeric(v) ? roundFor(track.channel, v) : v);
					const big = (h: { t: Vec3; v: Vec3 }) => ({ t: h.t, v: h.v.map((x) => x * op.factor!) as Vec3 });
					put(track.bone, track.channel, track.keys.map((key) => !inRange(key) ? key : { ...key, v: neat(grow(key.v)), post: key.post && neat(grow(key.post)), handles: key.handles && { left: big(key.handles.left), right: big(key.handles.right) } }));
				}
				break;
			}
			case 'ease': {
				need(op, 'ease');
				if (op.ease === 'hold') throw new ToolError('BAD_INPUT', '"hold" belongs to a single key.', 'Use op "set" with ease "hold".');
				easing(op.ease);
				for (const track of chosen()) {
					const first = byTime(track.keys)[0];
					const bad = !numericTrack(track.keys);
					put(track.bone, track.channel, track.keys.map((key) => (key === first || !inRange(key) || bad ? key : { ...key, interp: 'linear', easing: op.ease, easingArgs: undefined, handles: undefined })));
				}
				break;
			}
			case 'mirror': {
				const partner = (bone: Ref): Ref | null => {
					const { name } = snapshot.bones.find((b) => b.ref === bone)!;
					const other = otherSide(name);
					if (!other) return null;
					const hits = snapshot.bones.filter((b) => b.name.toLowerCase() === other.toLowerCase());
					if (hits.length !== 1) throw new ToolError('NOT_FOUND', `${bone} has no partner called ${other}.`, 'Mirroring goes by names: left_arm and right_arm, or arm_l and arm_r.');
					return hits[0].ref;
				};
				const moving = [...new Set([...tracks.values()].map((track) => track.bone))];
				// A side without keys is flipped too: it hands its stillness to the other one.
				const source = wanted ?? [...new Set(moving.flatMap((bone) => [bone, partner(bone) ?? bone]))];
				// Read everything first: flipping a whole clip swaps the sides.
				const flipped = source.flatMap((bone) => {
					const to = partner(bone);
					if (!to && wanted) throw new ToolError('BAD_INPUT', `${bone} is neither left nor right.`, 'Leave bones out to flip the whole clip.');
					return (channels ?? (['rotation', 'position', 'scale'] as Channel[])).map((channel) => ({
						bone: to ?? bone, channel,
						keys: get(bone, channel).map((key) => ({
							...key, v: mirrored(channel, key.v), post: key.post && mirrored(channel, key.post),
							handles: key.handles && { left: { t: key.handles.left.t, v: mirrored(channel, key.handles.left.v) as Vec3 }, right: { t: key.handles.right.t, v: mirrored(channel, key.handles.right.v) as Vec3 } },
						})),
					}));
				});
				for (const { bone, channel, keys } of flipped) {
					if (!keys.length && !get(bone, channel).length) continue;
					const by = Math.round(op.by ?? 0);
					if (!by || !keys.length) put(bone, channel, keys);
					else if (loop === 'loop') put(bone, channel, shiftLoop(playable(numbers({ bone, channel, keys }), channel, playback, loop).keys, by, length, channel, playback));
					else put(bone, channel, keys.map((key) => ({ ...key, t: key.t === 0 ? 0 : Math.min(length, Math.max(1, key.t + by)) })).filter((key, i, all) => !all.some((other, k) => k > i && other.t === key.t)));
				}
				break;
			}
			case 'smooth': {
				const width = Math.min(6, op.ticks ?? 2);
				for (const track of chosen()) {
					const curve = curveOf(byTime(numbers(track)), loop);
					// Outside from..to it stays as it is, and the way in and out is soft too.
					const sharp = [op.from, op.to].filter((t) => t !== undefined), soft = soften(curve, Math.floor(length), loop === 'loop', width, sharp);
					put(track.bone, track.channel, fitTrack((t) => (t >= (op.from ?? 0) && t <= (op.to ?? length) ? soft(t) : curve(Math.min(t, length))), Math.floor(length), track.channel, loop === 'loop', TOLERANCE[track.channel] / 2));
				}
				break;
			}
			case 'bake':
				for (const track of chosen()) {
					const keys = byTime(numbers(track));
					const odd = keys.some((key) => !Number.isInteger(key.t)) || keys.some((key) => key.interp === 'bezier');
					const curve = curveOf(keys, loop);
					put(track.bone, track.channel, odd ? fitTrack(curve, Math.floor(length), track.channel, loop === 'loop') : playable(keys, track.channel, playback, loop).keys);
				}
				break;
		}
	}

	// A first key somewhere in the middle would bend the bone for the whole clip.
	const existed = new Set(clip.tracks.map((track) => `${track.bone} ${track.channel}`));
	for (const id of touched) {
		const { bone, channel, keys } = tracks.get(id)!;
		if (existed.has(id) || !keys.length || keys[0].t === 0 || !ops.some((op) => op.op === 'set')) continue;
		const rest = (t: number): Key => ({ t, v: channel === 'scale' ? [1, 1, 1] : [0, 0, 0], interp: 'linear' });
		put(bone, channel, [rest(0), ...keys, ...(loop === 'loop' && keys[keys.length - 1].t < length ? [rest(length)] : [])]);
		notes.push(`${bone} ${channel} had no keys, so it starts${loop === 'loop' ? ' and ends' : ''} at rest.`);
	}

	const out = [...touched].map((id) => tracks.get(id)!);
	for (const track of out) {
		const { bone, channel, keys } = track;
		if (keys.some((key) => key.t > length + 1e-6)) throw new ToolError('BAD_INPUT', `${bone} ${channel} has keys behind the end of the clip (${length} ticks).`, 'Pass a longer length, or delete them first.');
		// Only what this call wrote is made playable. Keys of the user that nobody asked about stay as they are.
		if (keys.some((key) => key.easing && playback.id !== 'geckolib')) {
			track.keys = playable(byTime(keys), channel, playback, loop).keys;
			if (!notes.some((note) => note.includes('no easings'))) notes.push(`${playback.label} has no easings, so they were written as extra keys.`);
		}
	}
	return { tracks: out, length, notes };
}
