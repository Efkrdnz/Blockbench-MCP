import type { Snapshot } from '@bbmcp/contract';
import type { Rig } from '../harness/rig.ts';

/** Builds one of the quality samples in the real Blockbench, as the user would: one step for the model, no tools of ours. */
export async function place(rig: Rig, name: string, sample: Snapshot): Promise<void> {
	await rig.reset();
	await rig.tool('bb_project', { action: 'new', name, target: sample.meta.target, texture_size: [sample.project.uvWidth, sample.project.uvHeight] });
	const { pixels, motion: _motion, ...rest } = sample;
	const [picture] = Object.values(pixels ?? {});
	await rig.user('Place sample', (s: Omit<Snapshot, 'pixels' | 'motion'>, data: string | null) => {
		const B = window as any;
		const groups = new Map<string, any>();
		for (const b of s.bones) groups.set(b.ref, new B.Group({ name: b.name, origin: b.pivot, rotation: b.rotation }, b.uuid).addTo(b.parent ? groups.get(b.parent) : 'root').init());
		for (const c of s.cubes) {
			new B.Cube({ name: c.name, from: c.from, to: c.to, origin: c.origin, rotation: c.rotation, inflate: c.inflate, box_uv: c.boxUv, uv_offset: c.uvOffset, mirror_uv: c.mirrorUv }, c.uuid).addTo(c.parent ? groups.get(c.parent) : 'root').init();
		}
		const [t] = s.textures;
		if (t && data) {
			const texture = new B.Texture({ name: t.name }, t.uuid);
			texture.canvas.width = texture.width = t.width;
			texture.canvas.height = texture.height = t.height;
			texture.internal = true;
			texture.ctx.putImageData(new ImageData(Uint8ClampedArray.from(atob(data), (ch) => ch.charCodeAt(0)), t.width, t.height), 0, 0);
			texture.source = texture.canvas.toDataURL('image/png', 1);
			texture.img.update_from_canvas = true;
			texture.img.src = texture.source;
			texture.add(false);
			for (const c of s.cubes) for (const [face, f] of Object.entries(B.Cube.all.find((x: any) => x.uuid === c.uuid).faces) as any) {
				const from = (c.faces as any)[face];
				f.texture = from.texture ? texture.uuid : false;
				if (!c.boxUv) Object.assign(f, { uv: from.uv, rotation: from.rotation });
			}
		}
		for (const a of s.animations) {
			const clip = new B.Animation({ name: a.name, loop: a.loop, length: a.length / 20, snapping: 20 }).add(false);
			for (const track of a.tracks) {
				const animator = clip.getBoneAnimator(groups.get(track.bone));
				for (const k of track.keys) animator.addKeyframe({ channel: track.channel, time: k.t / 20, interpolation: k.interp, data_points: [{ x: k.v[0], y: k.v[1], z: k.v[2] }] });
			}
		}
	}, rest, picture ? Buffer.from(picture).toString('base64') : null);
	await new Promise((done) => setTimeout(done, 80));
}
