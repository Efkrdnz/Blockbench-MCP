import { apply, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { project } from './camera.ts';
import type { Scene } from './scene.ts';
import { INK, mark, PAPER, type View } from './view.ts';
import { textWidth } from './image.ts';
import { num } from './studio.ts';

const MOST = 40;

/** Pivots as numbered dots, joined to the pivot of the bone they hang on. Returns the legend. */
export function drawRig(snapshot: Snapshot, scene: Scene, views: View[]): string {
	if (!snapshot.project.boneRig) return 'This format has no bones: folders do not move anything.';
	const bones = snapshot.bones.filter((bone) => bone.visible).slice(0, MOST);
	if (!bones.length) return 'There are no bones yet.';
	const at = new Map<Ref, Vec3>(bones.map((bone) => [bone.ref, apply(scene.bones.get(bone.ref)!, bone.pivot)]));
	for (const { image, camera } of views) {
		const place = (ref: Ref) => project(camera, at.get(ref)!);
		for (const bone of bones) {
			if (!bone.parent || !at.has(bone.parent)) continue;
			const [x1, y1] = place(bone.ref), [x2, y2] = place(bone.parent);
			image.line(x1, y1, x2, y2, PAPER, { thick: 4 });
			image.line(x1, y1, x2, y2, INK, { thick: 2 });
		}
		const taken: [number, number, number, number][] = [];
		bones.forEach((bone, i) => {
			const [x, y] = place(bone.ref);
			image.disc(x, y, 6, PAPER);
			image.disc(x, y, 4, mark(i));
			// Pivots often lie on top of each other: move the number until it has room of its own.
			const text = String(i + 1);
			const [w, h] = [textWidth(text) + 4, 18];
			const spots = [0, 1, 2, 3, 4].flatMap((ring) => [[8, -20], [8, 6], [-8 - w, -20], [-8 - w, 6]].map(([dx, dy]) => [x + dx + Math.sign(dx) * ring * 14, y + dy + Math.sign(dy) * ring * 8]));
			const free = spots.find(([sx, sy]) => sx > 0 && sy > 0 && sx + w < image.width && sy + h < image.height && taken.every(([tx, ty, tw, th]) => sx + w < tx || tx + tw < sx || sy + h < ty || ty + th < sy)) ?? spots[0];
			taken.push([free[0], free[1], w, h]);
			image.line(x, y, free[0] + w / 2, free[1] + h / 2, mark(i));
			image.tag(free[0], free[1], text, PAPER, mark(i));
		});
	}
	const legend = bones.map((bone, i) => `${i + 1} ${bone.ref}${bone.parent ? ` in ${bones.findIndex((b) => b.ref === bone.parent) + 1}` : ''} at ${bone.pivot.map(num).join(',')}`);
	const more = snapshot.bones.length - bones.length;
	return `Pivots: ${legend.join('; ')}.${more > 0 ? ` ${more} more bones are not shown.` : ''}`;
}
