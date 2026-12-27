import { makeRef, type Motion, type MotionFrame, type Vec3 } from '@bbmcp/contract';
import { toSeconds, toTicks } from './snapshot.ts';

const round = (value: number) => Math.round(value * 1e4) / 1e4 || 0;
const MAX_FRAMES = 1200;

/** Lets Blockbench evaluate the pose at every step, so easing, splines and Molang are exactly what the user sees. */
export function sampleMotion(animations: BB.Animation[], step = 1): Motion[] {
	const time = Timeline.time;
	const degrees = 180 / Math.PI;
	try {
		return animations.map((animation) => {
			const length = toTicks(animation.length);
			const frames: MotionFrame[] = [];
			for (let t = 0; t <= length + 1e-6 && frames.length < MAX_FRAMES; t += step) {
				Timeline.time = toSeconds(t);
				Animator.showDefaultPose(true);
				Animator.stackAnimations([animation], false, 0, { effects: false });
				const bones: MotionFrame['bones'] = {};
				for (const group of Group.all) {
					const { mesh } = group;
					const position: Vec3 = [round(mesh.position.x), round(mesh.position.y), round(mesh.position.z)];
					const rotation: Vec3 = [round(mesh.rotation.x * degrees), round(mesh.rotation.y * degrees), round(mesh.rotation.z * degrees)];
					const scale: Vec3 = [round(mesh.scale.x), round(mesh.scale.y), round(mesh.scale.z)];
					const rest = mesh.fix_position && mesh.fix_rotation && mesh.position.distanceTo(mesh.fix_position) < 1e-4 && scale.every((v) => v === 1)
						&& Math.abs(mesh.rotation.x - mesh.fix_rotation.x) + Math.abs(mesh.rotation.y - mesh.fix_rotation.y) + Math.abs(mesh.rotation.z - mesh.fix_rotation.z) < 1e-6;
					if (!rest) bones[makeRef(group.name, group.uuid)] = { position, rotation, scale };
				}
				frames.push({ t: round(t), bones });
			}
			return { animation: makeRef(animation.name, animation.uuid), step, frames };
		});
	} finally {
		Timeline.time = time;
		Animator.showDefaultPose();
		if (Modes.animate) Animator.preview();
	}
}
