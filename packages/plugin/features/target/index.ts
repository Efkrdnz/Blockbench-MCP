import { ToolError, type Vec3 } from '@bbmcp/contract';
import { BBAnimation, defineFeature, defineMethod, toTicks } from '../../core/api.ts';
import { drawDisplay, type DisplayView } from './display.ts';

export interface DisplayValues {
	rotation: Vec3;
	translation: Vec3;
	/** Negative: mirrored. */
	scale: Vec3;
}
type Slots = Record<string, Partial<DisplayValues> | null>;

declare const DisplayMode: any;
declare const DisplaySlot: new (id: string) => any;

function readDisplay(): Record<string, DisplayValues> {
	const out: Record<string, DisplayValues> = {};
	for (const [id, slot] of Object.entries((Project as BB.Project).display_settings as Record<string, any>)) {
		// A slot without values of its own is not written to the file.
		if (!slot?.export?.()) continue;
		out[id] = {
			rotation: slot.rotation.slice(),
			translation: slot.translation.slice(),
			scale: slot.scale.map((v: number, i: number) => (slot.mirror[i] ? -v : v)),
		};
	}
	return out;
}

/** Sound, particle and script keys of every animation, as the Bedrock format writes them. */
function effects(): Record<string, object> {
	const snapping = BBAnimation.all.map((animation) => [animation, animation.snapping] as const);
	try {
		// Blockbench rounds key times to the animation's own grid on export, 24 per second by default. That is not the game's grid.
		for (const [animation] of snapping) {
			const keys = animation.animators.effects?.keyframes ?? [];
			animation.snapping = keys.every((key) => toTicks(key.time) % 1 === 0) ? 20 : 120;
		}
		const { animations } = Animator.buildFile(null, true);
		const out: Record<string, object> = {};
		for (const [name, clip] of Object.entries(animations as Record<string, any>)) {
			const { sound_effects, particle_effects, timeline } = clip;
			if (sound_effects || particle_effects || timeline) out[name] = JSON.parse(JSON.stringify({ sound_effects, particle_effects, timeline }));
		}
		return out;
	} finally {
		for (const [animation, value] of snapping) animation.snapping = value;
	}
}

export default defineFeature({
	id: 'target',
	methods: {
		/** Blockbench's own export, as data. Nothing is written and no window opens. */
		'target.compile': defineMethod<{ what: 'java_block' | 'geo' | 'effects' }, unknown>({
			mode: 'read',
			project: true,
			run({ what }, ctx) {
				const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
				switch (what) {
					case 'java_block':
						return {
							model: plain(Codecs.java_block.compile({ raw: true, prevent_dialog: true })),
							textures: Texture.all.map((texture) => ({ id: String(texture.id), ref: ctx.ref(texture), particle: !!texture.particle })),
						};
					case 'geo':
						return { model: plain(Codecs.bedrock.compile({ raw: true })) };
					case 'effects':
						return { effects: effects() };
				}
			},
		}),

		/** Brings the project settings in line with a target of the same format. Not undoable in Blockbench, so it is only written to the journal. */
		/** The server follows this with `core.meta`, which writes the change into the journal once, with the target's name. */
		'target.settings': defineMethod<{ settings: Record<string, string> }, unknown>({
			mode: 'write',
			project: true,
			run({ settings }, ctx) {
				const changed = Object.entries(settings).filter(([key, value]) => ctx.project[key] !== value);
				for (const [key, value] of changed) ctx.project[key] = value;
				if (changed.length) {
					ctx.project.saved = false;
					Canvas.updateAllFaces();
				}
				return { changed: changed.map(([key]) => key) };
			},
		}),

		'target.display': defineMethod<object, unknown>({ mode: 'read', project: true, run: () => ({ display: readDisplay() }) }),

		'target.setDisplay': defineMethod<{ slots: Slots; label: string }, unknown>({
			mode: 'write',
			project: true,
			run({ slots, label }, ctx) {
				const ids = Object.keys(slots);
				const unknown = ids.filter((id) => !DisplayMode.slots.includes(id));
				if (unknown.length) throw new ToolError('BAD_INPUT', `Blockbench has no display slot ${unknown.join(', ')}.`);
				const { display_settings: store } = ctx.project;
				// Display values are not part of the model snapshot, so `ctx.transact` would see no change and drop the step.
				Undo.initEdit({ display_slots: ids });
				for (const [id, values] of Object.entries(slots)) {
					store[id] ??= new DisplaySlot(id);
					if (!values) store[id].default();
					else store[id].extend({ ...values, ...(values.scale ? { mirror: values.scale.map((v) => v < 0) } : {}) });
					store[id].update();
				}
				Undo.finishEdit(`AI: ${label}`);
				ctx.project.saved = false;
				return { display: readDisplay() };
			},
		}),

		'target.drawDisplay': defineMethod<{ views: DisplayView[]; size: number; lift: number; centred: boolean }, unknown>({
			mode: 'read',
			project: true,
			run({ views, size, lift, centred }, ctx) {
				const display = readDisplay();
				for (const view of views) ctx.attach({ mime: 'image/png', ...drawDisplay(view, display, { size, lift, centred }), label: LABELS[view] });
				return {};
			},
		}),
	},
});

const LABELS: Record<DisplayView, string> = { gui: 'inventory slot', firstperson: 'first person, right hand', thirdperson: 'third person, right hand', ground: 'lying on the ground, beside a block edge of 16 pixels' };
