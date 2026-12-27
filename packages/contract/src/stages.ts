/** Work order. Going back is always allowed. */
export const STAGES = ['brief', 'blockout', 'form', 'uv', 'colour_block', 'texture', 'anim_block', 'anim_polish', 'final'] as const;
export type StageId = (typeof STAGES)[number];

export function stageIndex(stage: StageId | undefined): number {
	return stage ? STAGES.indexOf(stage) : 0;
}
