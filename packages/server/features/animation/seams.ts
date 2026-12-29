import { apply, subtract, type Animation, type Ref, type Snapshot } from '@bbmcp/contract';
import { clipKind } from '@bbmcp/quality';
import { liveOf } from './blend.ts';
import { round, type Playback } from './keys.ts';
import { length, type Pose, type Rig } from './space.ts';

/** Widest distance between two poses, over the far ends of all bones. */
function apart(rig: Rig, a: Pose, b: Pose): { by: number; bone: Ref } {
	let most = { by: 0, bone: '' as Ref };
	for (const { ref } of rig.snapshot.bones) {
		const cubes = rig.cubes(ref, false);
		if (!cubes.length) continue;
		const [m, n] = [rig.world(ref, a), rig.world(ref, b)];
		for (const point of cubes.flatMap((cube) => rig.corners(cube))) {
			const by = length(subtract(apply(m, point), apply(n, point)));
			if (by > most.by) most = { by, bone: ref };
		}
	}
	return most;
}
type Edge = { clip: string } | null;
/** Pixels per tick at which a blend still looks like a movement and not like a cut. */
const EASY = 1.6;

/** What happens when the game goes from one clip to the next, for the pairs a creature needs. */
export function seams(rig: Rig, playback: Playback, recipes: Record<string, { input: { start?: Edge; end?: Edge } }> = {}): string[] {
	const { snapshot } = rig, clips = snapshot.animations.filter((clip) => clip.tracks.length);
	if (clips.length < 2) return [];
	const loops = clips.filter(({ loop }) => loop === 'loop'), idle = loops.find(({ name }) => clipKind(name) === 'idle') ?? loops[0];
	const live = (clip: Animation, t = 0) => liveOf(snapshot, { clip: clip.ref, t }, '');
	const lines: string[] = [];
	if (playback.id === 'vanilla') {
		// Clips add up there, so a clip that plays once has to begin and end in nothing.
		const rest: Pose = () => undefined;
		for (const clip of clips.filter(({ loop }) => loop !== 'loop')) {
			const [start, end] = [apart(rig, rest, live(clip).pose(0)), apart(rig, rest, live(clip, clip.length).pose(0))];
			for (const [side, { by, bone }] of [['start', start], ['end', end]] as const) if (by > 0.5) lines.push(`${clip.ref} jumps at its ${side}: ${bone} is ${round(by, 1)} px from rest. Vanilla adds clips up and blends nothing, so let it ${side} at rest.`);
		}
		return lines;
	}
	const joined = (clip: Animation, side: 'start' | 'end', other: Animation) => {
		const edge = recipes[clip.ref]?.input[side];
		return !!edge && [other.ref, other.name].includes(edge.clip);
	};
	/** Another clip already leads from the one to the other. */
	const bridged = (a: Animation, b: Animation) => clips.some((clip) => joined(clip, 'start', a) && joined(clip, 'end', b));
	const pairs: [Animation, Animation][] = [];
	for (const clip of clips) if (idle && clip !== idle) pairs.push([idle, clip], [clip, idle]);
	const moves = loops.filter((clip) => clip !== idle);
	for (const clip of clips.filter(({ loop }) => loop !== 'loop')) for (const move of moves) pairs.push([move, clip]);
	const bones = (clip: Animation) => new Set(clip.tracks.map(({ bone }) => bone));
	const made = pairs.filter(([a, b]) => bridged(a, b) || joined(a, 'end', b));
	const rows = pairs.filter((pair) => !made.includes(pair)).map(([a, b]) => {
		// A loop is left at any moment: take the worst of a few.
		const leaving = a.loop === 'loop' ? [0, 0.25, 0.5, 0.75].map((x) => x * a.length) : [a.length], goal = live(b).pose(0);
		const gap = leaving.map((t) => apart(rig, live(a, t).pose(0), goal)).reduce((x, y) => (y.by > x.by ? y : x));
		return { a, b, gap, ticks: Math.min(12, Math.max(3, Math.ceil(gap.by / EASY))) };
	}).sort((x, y) => y.gap.by - x.gap.by);
	for (const { a, b, gap, ticks } of rows.slice(0, 6)) lines.push(`${a.name} to ${b.name}: ${a.loop === 'loop' ? 'at its worst moment ' : ''}${round(gap.by, 1)} px (${gap.bone})${gap.by > 1 ? `, blend over ${ticks} ticks` : ', fits'}.`);
	if (rows.length > 6) lines.push(`${rows.length - 6} more pairs are closer than that.`);
	if (made.length) lines.push(`Joined by start, end or a clip in between: ${made.slice(0, 6).map(([a, b]) => `${a.name} to ${b.name}`).join(', ')}.`);
	const wide = rows.filter(({ a, b, gap }) => gap.by > EASY * 12 && a.loop === 'loop' && b.loop === 'loop');
	if (wide.length) lines.push(`${wide[0].a.name} to ${wide[0].b.name} is too far for a blend: make a clip for it with start and end in bb_animate, 8 to 16 ticks.`);
	const own = idle && clips.filter((clip) => clip !== idle).flatMap((clip) => [...bones(clip)].filter((bone) => !bones(idle).has(bone)));
	if (own?.length) lines.push(`${[...new Set(own)].slice(0, 5).join(', ')}${new Set(own).size > 5 ? ` and ${new Set(own).size - 5} more` : ''} ${new Set(own).size > 1 ? 'have' : 'has'} no keys in ${idle.name}. GeckoLib brings such bones back to rest in 5 ticks, whatever the blend takes: getBoneResetTime() should return the same number.`);
	return lines;
}
/** The number for the controller: enough for most pairs, without making a blow late. */
export function blendTicks(rig: Rig): number {
	const { snapshot } = rig, loops = snapshot.animations.filter(({ loop, tracks }) => loop === 'loop' && tracks.length);
	const pose = (clip: Animation, t: number) => liveOf(snapshot, { clip: clip.ref, t }, '').pose(0);
	const gaps = loops.flatMap((a) => loops.filter((b) => b !== a).map((b) => apart(rig, pose(a, a.length / 2), pose(b, 0)).by));
	return Math.min(8, Math.max(4, Math.ceil(Math.max(0, ...gaps) / EASY)));
}
