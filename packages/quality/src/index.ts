import { parseRef, stageIndex, type Finding, type Ref, type Snapshot, type StageId, type Waiver } from './contract.ts';
import { animationRules } from './animation.ts';
import { gatherFacts, type Facts } from './facts.ts';
import { flatRules } from './flat.ts';
import { geometryRules } from './geometry.ts';
import { textureRules, uvRules } from './texture.ts';
import { cellsOf } from './space.ts';
import type { Area, Report, ReviewOptions, Rule } from './types.ts';

export type { Area, Report, ReviewOptions, Rule } from './types.ts';
export { buried, gatherFacts, type Facts } from './facts.ts';
export { DETAIL, detailOf, LEVELS, pictureOf, SMOOTH_MOST, type Detail, type Level } from './detail.ts';

export { slices, slim, SLIM, type SlimPart } from './slim.ts';

export const RULES: readonly Rule[] = [...geometryRules, ...uvRules, ...textureRules, ...flatRules, ...animationRules];
export const AREAS: readonly Area[] = ['geometry', 'uv', 'texture', 'animation'];
const WEIGHT = { error: 0, tell: 1, note: 2 };

/**
 * Without a declared stage the content decides, and only as far as it goes: a model nobody has painted is not judged as
 * unpainted, and "final" is never assumed. A model with parts is past "brief", whatever was declared.
 */
export function guessStage(snapshot: Snapshot): StageId {
	if (snapshot.meta.stage && !(snapshot.meta.stage === 'brief' && snapshot.cubes.length)) return snapshot.meta.stage;
	if (snapshot.animations.some((clip) => clip.tracks.length)) return 'anim_polish';
	if (snapshot.textures.length) return 'texture';
	return snapshot.cubes.length > 2 ? 'form' : 'blockout';
}

/** Runs the rules that make sense at this stage. Pure: same snapshot, same report. */
export function review(snapshot: Snapshot, options: ReviewOptions = {}): Report {
	const stage = options.stage ?? guessStage(snapshot);
	const areas = new Set(options.areas ?? AREAS);
	const seen: Snapshot = options.animations ? { ...snapshot, animations: snapshot.animations.filter((clip) => options.animations!.includes(clip.ref)) } : snapshot;
	const facts = gatherFacts(seen, { target: options.target, brief: options.brief, stage });
	const report: Report = { stage, findings: [], waived: [], checked: [], blind: [] };
	if (areas.has('texture') && snapshot.textures.length && !snapshot.pixels) report.blind.push('texture');
	if (areas.has('animation') && seen.animations.some((clip) => clip.tracks.length && !snapshot.motion?.some((m) => m.animation === clip.ref))) report.blind.push('animation');
	if (!facts.cubes.length) return report;

	const waivers = options.waivers ?? snapshot.meta.waivers ?? [];
	for (const rule of RULES) {
		if (options.rules ? !options.rules.includes(rule.id) : !areas.has(rule.area) || stageIndex(stage) < stageIndex(rule.from)) continue;
		if ((rule.area === 'uv' || rule.area === 'texture') && !snapshot.textures.length) continue;
		if (rule.area === 'animation' && !seen.animations.length) continue;
		report.checked.push(rule.id);
		for (const finding of rule.check(facts)) {
			const waiver = waivers.find((w) => covers(w, finding));
			if (waiver) report.waived.push({ finding, waiver });
			else report.findings.push(finding);
		}
	}
	report.findings.sort((a, b) => WEIGHT[a.severity] - WEIGHT[b.severity]);
	return report;
}

/** A waiver without parts covers the rule on the whole model. With parts, every part of the finding must be named. */
export function covers(waiver: Waiver, finding: Finding): boolean {
	return waiver.rule === finding.rule && (!waiver.refs?.length || (finding.refs.length > 0 && finding.refs.every((ref) => waiver.refs!.some((known) => sameRef(known, ref)))));
}
/** The name in a handle may be stale after a rename. The part after the ~ is not. */
function sameRef(a: Ref, b: Ref): boolean {
	const [p, q] = [parseRef(a), parseRef(b)];
	return p.id && q.id ? p.id === q.id : a === b;
}
/** Same problem on the same parts, whatever the numbers say now. */
export function keyOf(finding: Finding): string {
	return `${finding.rule} ${finding.refs.map((ref) => parseRef(ref).id ?? ref).sort().join(' ')}`;
}
/** The outline from the front, the side and above, as filled cells of one pixel. */
export type Shape = ReadonlySet<string>[];
export function shapeOf(snapshot: Snapshot): Shape {
	const facts = gatherFacts({ ...snapshot, textures: [], pixels: undefined, animations: [] }, { stage: 'blockout' });
	return facts.cubes.length ? cellsOf(facts.cubes) : [];
}
/** Would a person call these two outlines the same? A cube that grew inside the body, or a pixel at the rim, changes nothing. */
export function sameShape(a: Shape, b: Shape, share = 0.04): boolean {
	if (a === b) return true;
	return a.length === b.length && a.every((cells, i) => {
		const other = b[i], most = Math.max(cells.size, other.size);
		let common = 0;
		for (const cell of cells) if (other.has(cell)) common++;
		return cells.size + other.size - 2 * common <= Math.max(2, most * share);
	});
}
export { clipKind, strikingChain, stutterOf } from './motion.ts';
