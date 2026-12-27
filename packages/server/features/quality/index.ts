import { stageIndex, type Diff, type Finding, type Snapshot } from '@bbmcp/contract';
import { keyOf, review as judge, shapeOf, type Area } from '@bbmcp/quality';
import { defineFeature, type Review, type ToolContext } from '../../core/api.ts';
import { brief } from './brief.ts';
import { isPainting, memoryOf, noteShape, requireNoErrors, requireOutline, type Memory } from './gates.ts';
import { review } from './review.ts';
import { waive } from './waive.ts';

const OWN = new Set(['bb_brief', 'bb_review', 'bb_waive']);
/** New findings shown after a change. More would bury the answer the AI asked for. */
const SHOWN = 4;

/** Which checks a change can affect. Geometry decides what is visible, so it touches the texture as well. */
function areasOf(changed: Diff): Set<Area> {
	const kinds = new Set([...changed.added, ...changed.removed, ...changed.changed].map((item) => item.kind));
	const out = new Set<Area>();
	if (kinds.has('bone') || kinds.has('cube')) for (const area of ['geometry', 'uv', 'texture'] as const) out.add(area);
	if (kinds.has('texture')) for (const area of ['uv', 'texture'] as const) out.add(area);
	if (kinds.has('animation')) out.add('animation');
	return out;
}
const loud = (findings: readonly Finding[]) => findings.filter((finding) => finding.severity !== 'note');
function remember(memory: Memory, area: Area, findings: readonly Finding[]): void {
	memory.known.set(area, new Map(findings.map((finding) => [keyOf(finding), finding])));
}

/** The state before the first change, so that old problems of the user's model are not reported as news. */
async function baseline(ctx: ToolContext, snapshot: Snapshot, memory: Memory): Promise<void> {
	const areas = (['geometry', 'uv', 'texture'] as const).filter((area) => !memory.known.has(area));
	if (!areas.length) return;
	const full = snapshot.textures.length ? await ctx.snapshot({ pixels: true }) : snapshot;
	for (const area of areas) remember(memory, area, full.cubes.length ? loud(judge(full, { areas: [area] }).findings) : []);
}

async function check(ctx: ToolContext, changed: Diff): Promise<Review | void> {
	const areas = areasOf(changed);
	if (!areas.size) return;
	const animated = [...changed.added, ...changed.changed].filter((item) => item.kind === 'animation').map((item) => item.ref);
	const plain = await ctx.snapshot({ pixels: areas.has('texture') || undefined });
	const memory = memoryOf(ctx, ctx.project().uuid, plain.epoch);
	noteShape(memory, plain.rev, shapeOf(plain));
	const fresh: Finding[] = [], resolved = new Set<string>(), standing = new Set<string>();

	for (const area of areas) {
		const before = memory.known.get(area) ?? new Map<string, Finding>();
		let now: Finding[];
		if (area === 'animation') {
			const alive = animated.filter((ref) => plain.animations.some((clip) => clip.ref === ref));
			const snapshot = alive.length ? await ctx.snapshot({ motion: alive }) : plain;
			const others = [...before.values()].filter((finding) => !finding.refs.some((ref) => animated.includes(ref)) && finding.refs.every((ref) => !changed.removed.some((gone) => gone.ref === ref)));
			now = [...others, ...(alive.length ? loud(judge(snapshot, { areas: [area], animations: alive }).findings) : [])];
		} else now = loud(judge(plain, { areas: [area] }).findings);
		const keys = new Set(now.map(keyOf));
		fresh.push(...now.filter((finding) => !before.has(keyOf(finding))));
		for (const finding of now) standing.add(finding.rule);
		for (const [key, finding] of before) if (!keys.has(key)) resolved.add(finding.rule);
		remember(memory, area, now);
	}
	const out: Review = {};
	if (fresh.length) {
		fresh.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
		out.findings = fresh.slice(0, SHOWN);
		if (fresh.length > SHOWN) out.more = fresh.length - SHOWN;
	}
	const done = [...resolved].filter((rule) => !standing.has(rule));
	if (done.length) out.resolved = done;
	const { stage } = plain.meta;
	if (stage && areas.has('animation') && stageIndex(stage) < stageIndex('anim_block')) out.next = `You are animating, but the stage is still ${stage}, so movement is not checked. Move on with bb_brief (stage anim_block).`;
	else if (stage && changed.changed.some((item) => item.kind === 'texture') && !isPainting(stage)) out.next = `You are painting, but the stage is still ${stage}, so pixels are not checked. Move on with bb_brief (stage colour_block or texture).`;
	else if (!memory.hinted && !plain.meta.brief && plain.cubes.length >= 2 && areas.has('geometry')) {
		memory.hinted = true;
		out.next = 'There is no brief yet. Write one with bb_brief: what it is, how big, which shape carries it.';
	}
	return out;
}

export default defineFeature({
	id: 'quality',
	tools: [brief, review, waive],

	async before({ tool, input }, ctx) {
		let snapshot: Snapshot;
		try {
			snapshot = await ctx.snapshot();
		} catch {
			// No project, or Blockbench went away: the tool itself says so better.
			return;
		}
		const memory = memoryOf(ctx, ctx.project().uuid, snapshot.epoch);
		noteShape(memory, snapshot.rev, shapeOf(snapshot));
		if (tool.effect !== 'read' && !OWN.has(tool.name)) {
			try {
				await baseline(ctx, snapshot, memory);
			} catch (error) {
				ctx.log(`quality baseline: ${String(error)}`);
			}
		}
		if (tool.name === 'bb_export' && !(input as { check_only?: boolean }).check_only) await requireNoErrors(ctx);
		// Only where the work follows stages. Repainting a model that somebody opened needs no ceremony.
		if (tool.name === 'bb_paint' && snapshot.meta.stage && !isPainting(snapshot.meta.stage)) await requireOutline(ctx, 'to paint');
	},

	async after({ tool }, ctx, changed) {
		return OWN.has(tool.name) ? undefined : check(ctx, changed);
	},
});
