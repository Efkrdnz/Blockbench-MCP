import { ToolError, type Vec2, type Vec3 } from '@bbmcp/contract';
import { defineFeature, defineMethod } from '../../core/api.ts';

/** Thin first version, just enough for the end-to-end test. Session 3 replaces this folder. */
interface BuildParams {
	label: string;
	bones: { name: string; parent?: string; pivot: Vec3; rotation?: Vec3 }[];
	cubes: { name: string; bone?: string; from: Vec3; size: Vec3; pivot?: Vec3; rotation?: Vec3; inflate?: number; uv?: Vec2 }[];
}

export default defineFeature({
	id: 'modeling',
	methods: {
		'modeling.build': defineMethod<BuildParams, unknown>({
			mode: 'write',
			project: true,
			run({ label, bones, cubes }, ctx) {
				const { value } = ctx.transact({ label }, () => {
					const made = new Map<string, BB.Group>();
					const find = (name: string | undefined): BB.Group | 'root' => (name ? (made.get(name) ?? ctx.bone(name)) : 'root');
					for (const { name, parent, pivot, rotation } of bones) {
						if (made.has(name)) throw new ToolError('BAD_INPUT', `Two bones are called "${name}".`);
						const bone = new Group({ name, origin: pivot, rotation: rotation ?? [0, 0, 0] });
						made.set(name, bone.addTo(find(parent)).init());
					}
					const refs = [...made.values()].map(ctx.ref);
					for (const { name, bone, from, size, pivot, rotation, inflate, uv } of cubes) {
						const cube = new Cube({
							name,
							from,
							to: from.map((v, i) => v + size[i]),
							origin: pivot ?? from.map((v, i) => v + size[i] / 2),
							rotation: rotation ?? [0, 0, 0],
							inflate: inflate ?? 0,
							box_uv: ctx.project.box_uv,
							uv_offset: uv ?? [0, 0],
						});
						refs.push(ctx.ref(cube.addTo(find(bone)).init()));
					}
					return refs;
				});
				return { refs: value };
			},
		}),
	},
});
