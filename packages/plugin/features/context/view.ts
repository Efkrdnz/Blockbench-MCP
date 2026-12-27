import { BBAnimation, toTicks, type MethodContext } from '../../core/api.ts';

/** What the user is doing in Blockbench right now. Mirrored in packages/server/features/context/view.ts. */
export interface View {
	mode: string;
	/** Selected bones, cubes and others. Parts inside a selected bone are left out. */
	selected: string[];
	/** Per-face UV: faces picked in the UV editor, for a single selected cube. */
	faces?: string[];
	/** Paint mode. */
	texture?: string;
	/** Animate mode. */
	animation?: string;
	tick?: number;
	keys?: string[];
	paused: boolean;
	/** uuid to the revision in which the user last changed it. */
	edited: Record<string, number>;
}

/** The selection without the parts that are only selected because their bone is. */
export function topSelection(): BB.Node[] {
	const picked = new Set<BB.Node>([...((Group as any).multi_selected as BB.Group[]), ...Outliner.selected]);
	const inside = (node: BB.Node) => {
		for (let at = node.parent; at && at !== 'root'; at = at.parent) if (picked.has(at)) return true;
		return false;
	};
	return [...picked].filter((node) => !inside(node));
}

export function readView(ctx: MethodContext, paused: boolean): View {
	const top = topSelection();
	const view: View = { mode: Modes.selected?.id ?? 'edit', selected: top.map(ctx.ref), paused, edited: {} };

	const [only] = top;
	if (top.length === 1 && only instanceof (Cube as any) && !only.box_uv && (view.mode === 'edit' || view.mode === 'paint')) {
		const faces: string[] = UVEditor.getSelectedFaces(only) ?? [];
		if (faces.length && faces.length < 6) view.faces = [...faces];
	}
	if (view.mode === 'paint' && Texture.selected) view.texture = ctx.ref(Texture.selected);
	if (view.mode === 'animate' && BBAnimation.selected) {
		view.animation = ctx.ref(BBAnimation.selected);
		view.tick = toTicks(Timeline.time);
		const keys = (Timeline.selected as BB.Keyframe[]).map((key) => `${key.animator ? ctx.ref({ name: key.animator.name, uuid: key.animator.uuid }) : '?'}.${key.channel}@${toTicks(key.time)}`);
		if (keys.length) view.keys = keys;
	}
	for (const { actor, rev, diff } of ctx.state.entries) {
		if (actor === 'user') for (const item of [...diff.added, ...diff.changed]) view.edited[item.uuid] = rev;
	}
	return view;
}
