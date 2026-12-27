import type { Ref } from '@bbmcp/contract';
import { BBAnimation, defineFeature, defineMethod, toTicks } from '../../core/api.ts';
import { follow, History } from './history.ts';
import { meshesOf } from './meshes.ts';

const history = new History();

/**
 * Pictures are drawn by the server from the model data. This half only reads: it never moves a camera, changes the
 * selection or renders into the user's window.
 */
export default defineFeature({
	id: 'vision',
	setup: (core) => follow(core, history),
	methods: {
		/** Where the user is looking from, what they selected, and the pose on their screen. */
		'vision.desk': defineMethod<object, unknown>({
			mode: 'read',
			project: true,
			run(_params, ctx) {
				const { Preview } = window as any;
				const preview = Preview.selected ?? Preview.all[0];
				const { camera } = preview;
				const { elements } = camera.matrixWorld;
				const axis = (i: number) => [elements[i * 4], elements[i * 4 + 1], elements[i * 4 + 2]];
				// Selecting a bone also selects everything in it. Only what the user clicked is news.
				const inside = (node: BB.Node): boolean => !!node.parent && node.parent !== 'root' && (Group.all as any[]).some((group) => group === node.parent && group.selected);
				const selected: Ref[] = [...Group.all, ...Outliner.elements].filter((node) => node.selected && !inside(node)).map((node) => ctx.ref(node));
				const animation = Modes.animate ? BBAnimation.selected : null;
				return {
					camera: {
						// Block models are drawn half a block away from their coordinates.
						eye: camera.position.clone().sub(Canvas.scene.position).toArray(), right: axis(0), up: axis(1), back: axis(2),
						width: preview.width, height: preview.height,
						// Height of the view in model pixels, or the opening angle.
						...(preview.isOrtho ? { tall: (camera.top - camera.bottom) / camera.zoom } : { fov: camera.fov, zoom: camera.zoom }),
					},
					selected,
					...(animation ? { pose: { animation: ctx.ref(animation), tick: toTicks(Timeline.time) } } : {}),
				};
			},
		}),

		'vision.meshes': defineMethod<object, unknown>({ mode: 'read', project: true, run: () => ({ meshes: meshesOf() }) }),

		/** An earlier revision with its pixels. Without `rev`: which ones there are. */
		'vision.recall': defineMethod<{ rev?: number }, unknown>({
			mode: 'read',
			project: true,
			run({ rev }, ctx) {
				if (rev === undefined) return { revisions: history.revisions(ctx.state) };
				const { snapshot, meshes } = history.recall(ctx.state, rev);
				const { pixels, ...rest } = snapshot;
				for (const texture of rest.textures) {
					ctx.attach({ mime: 'application/x-rgba', data: pixels![texture.ref], width: texture.width, height: texture.height, label: texture.ref });
				}
				return { snapshot: rest, meshes };
			},
		}),
	},
});
