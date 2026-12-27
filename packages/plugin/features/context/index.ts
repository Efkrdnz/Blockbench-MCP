import { defineFeature, defineMethod, type Core } from '../../core/api.ts';
import { watchAuthors } from './attribution.ts';
import { installPanel } from './panel.ts';
import { readView } from './view.ts';

let live: Core | undefined;

export default defineFeature({
	id: 'context',
	methods: {
		'context.view': defineMethod<object, unknown>({
			mode: 'read',
			project: true,
			run: (_params, ctx) => readView(ctx, !!live?.paused),
		}),
		/** The journal after a revision, oldest first, without the undo steps. */
		'context.entries': defineMethod<{ after?: number }, unknown>({
			mode: 'read',
			project: true,
			run({ after = 0 }, ctx) {
				const { entries, rev } = ctx.state;
				return {
					now: Date.now(),
					rev,
					/** First revision that is still remembered. */
					oldest: entries[0]?.rev ?? rev + 1,
					entries: entries
						.filter((entry) => entry.rev > after)
						.map(({ step: _step, client, ...entry }) => ({ ...entry, mine: entry.actor === 'ai' && client === ctx.client.id })),
				};
			},
		}),
	},
	setup(core) {
		live = core;
		const cleanup = [watchAuthors(core), installPanel(core)];
		return () => {
			cleanup.reverse().forEach((undo) => undo());
			live = undefined;
		};
	},
});
