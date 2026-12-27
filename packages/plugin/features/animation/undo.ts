import { BBAnimation } from '../../core/api.ts';

/**
 * Blockbench's undo restores an animation by laying the saved copy over the current one. Two things survive that should
 * not: bones that had no track in the copy keep their keys, and the clip cannot become shorter than the keys it is
 * about to lose. Both are repaired right where the copy is applied, so that Ctrl+Z gives back exactly what was there,
 * for the user's own steps as well as for ours.
 */
export function repairAnimationUndo(): () => void {
	const prototype = BBAnimation.prototype as { extend(data: any): BB.Animation };
	const original = prototype.extend;
	const patched = function (this: BB.Animation, data: any) {
		// Only a full copy of this very clip, as made by getUndoCopy, carries its uuid, snapping and selection.
		const copy = data && data.uuid === this.uuid && typeof data.snapping === 'number' && typeof data.length === 'number' && 'selected' in data;
		if (copy) {
			for (const [id, animator] of Object.entries(this.animators)) {
				if (data.animators?.[id]) continue;
				for (const channel of Object.keys(animator.channels)) if (animator[channel]?.length) animator[channel].splice(0);
			}
		}
		const result = original.call(this, data);
		if (copy && this.length !== data.length) (this as any).setLength(data.length);
		return result;
	};
	prototype.extend = patched;
	return () => {
		// Someone may have wrapped it again since. Then leave it: our part does no harm.
		if (prototype.extend === patched) prototype.extend = original;
	};
}
