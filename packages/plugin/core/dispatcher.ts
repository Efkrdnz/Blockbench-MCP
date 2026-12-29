import { makeRef, resolveRef, ToolError, type Attachment, type ClientInfo, type ProjectMeta, type Request, type Response, type Sync } from '@bbmcp/contract';
import { BBAnimation } from './globals.ts';
import type { ActiveCall, Core, Method, MethodContext } from './api.ts';
import type { Journal } from './journal.ts';
import { readMeta, writeMeta } from './meta.ts';
import { sampleMotion } from './motion.ts';
import { noteChange, ownStep } from './notes.ts';
import { settleTextures } from './textures.ts';
import { busyWith, transact } from './transact.ts';

const BUSY_PATIENCE = 4000;

export interface DispatcherOptions {
	journal: Journal;
	methods: Map<string, Method>;
	timers: Core['timers'];
	isPaused: () => boolean;
	pointerDown: () => boolean;
	/** Marks everything that happens inside as ours, so event listeners do not blame the user. */
	asAi: <T>(run: () => T) => T;
	onCall: (call: ActiveCall) => void;
	/** Tells the hub about opened, closed or renamed projects now, so the caller can address a new one at once. */
	announce: () => void;
}

/** Runs requests one after another: two AI sessions can never interleave inside one model. */
export class Dispatcher {
	readonly #options: DispatcherOptions;
	#queue: Promise<unknown> = Promise.resolve();
	constructor(options: DispatcherOptions) {
		this.#options = options;
	}

	handle(request: Request): Promise<Response> {
		const result = this.#queue.then(() => this.#handle(request));
		this.#queue = result;
		return result;
	}

	async #handle(request: Request): Promise<Response> {
		const { journal, methods, onCall } = this.#options;
		const client: ClientInfo = request.client ?? { id: 'unknown', name: 'unknown' };
		const call: Omit<ActiveCall, 'phase'> = { id: request.id, client, tool: request.tool ?? request.method, method: request.method };
		onCall({ ...call, phase: 'start' });

		let back: BB.Project | undefined;
		let sync: (() => Sync) | undefined;
		try {
			const method = methods.get(request.method);
			if (!method) throw new ToolError('INTERNAL', `The Blockbench plugin has no method ${request.method}.`, 'The plugin is older than the server: update it.');
			if (method.mode === 'write') await this.#idle();

			let context = {} as MethodContext;
			const files: Attachment[] = [];
			if (method.project) {
				const project = this.#project(request.project);
				call.project = project.uuid;
				if (project !== Project) {
					if (method.mode === 'read') await this.#idle();
					back = (Project || undefined) as BB.Project | undefined;
					if (!project.select()) throw new ToolError('USER_BUSY', 'Blockbench cannot switch projects right now.', 'Try again in a moment.');
				}
				await settleTextures();
				const state = journal.of(project);
				// Anything not seen by an event yet belongs in the journal before we answer or change something.
				journal.record({ actor: 'external', label: 'Change outside the undo history' });
				const from = state.rev;
				sync = () => journal.sync(state, client, request.seen, from);
				context = this.#context(request, client, project, files);
			} else {
				Object.assign(context, { client, tool: request.tool ?? request.method, attach: (file: Attachment) => files.push(file) });
			}
			const result = await this.#options.asAi(() => method.run(request.params as never, context));
			onCall({ ...call, phase: 'end', ok: true });
			if (!method.project && method.mode === 'write') {
				// A project that was just created or loaded starts from here.
				const fresh = journal.current();
				if (fresh?.rev === 0) journal.rebase(fresh.project);
			}
			if (method.mode === 'write') this.#options.announce();
			const response: Response = { t: 'res', id: request.id, ok: true, result: result ?? null };
			if (sync) response.sync = sync();
			if (files.length) response.files = files;
			return response;
		} catch (thrown) {
			const error = ToolError.from(thrown);
			if (error.code === 'INTERNAL') console.error(`[bbmcp] ${request.method}:`, thrown);
			onCall({ ...call, phase: 'end', ok: false, error: error.message });
			const response: Response = { t: 'res', id: request.id, ok: false, error: error.toBody() };
			if (sync) response.sync = sync();
			return response;
		} finally {
			// The user keeps the tab they were on.
			if (back && ModelProject.all.includes(back)) back.select();
		}
	}

	#project(handle: string | undefined): BB.Project {
		if (!ModelProject.all.length) throw new ToolError('NO_PROJECT', 'No project is open in Blockbench.', 'Create one with bb_project.');
		if (handle) return resolveRef(ModelProject.all, handle, 'project');
		if (ModelProject.all.length === 1) return ModelProject.all[0];
		throw new ToolError('AMBIGUOUS', 'Several projects are open.', `Pass one of: ${ModelProject.all.map((p) => makeRef(p.name, p.uuid)).join(', ')}.`);
	}

	/** Waits for the end of a drag or brush stroke. Writing in the middle would destroy the user's undo step. */
	async #idle(): Promise<void> {
		const { timers, isPaused, pointerDown } = this.#options;
		if (isPaused()) throw new ToolError('USER_BUSY', 'The user paused the AI in Blockbench.', 'Stop editing and tell the user you will go on when they press resume.');
		const until = Date.now() + BUSY_PATIENCE;
		for (;;) {
			const doing = busyWith(pointerDown());
			if (!doing) return;
			if (Date.now() > until) throw new ToolError('USER_BUSY', `The user is ${doing} right now. Nothing was changed.`, 'Wait a few seconds and call again.');
			await new Promise<void>((resolve) => timers.setTimeout(resolve, 50));
		}
	}

	#context(request: Request, client: ClientInfo, project: BB.Project, files: Attachment[]): MethodContext {
		const { journal } = this.#options;
		const state = journal.of(project);
		const seen = request.seen;
		const pick = <T extends { name: string; uuid: string }>(items: readonly T[], ref: string, kind: string) => resolveRef(items, ref, kind);
		const owner = `${client.id} ${request.tool ?? request.method}`;
		return {
			client,
			tool: request.tool ?? request.method,
			project,
			state,
			snapshot: () => state.shadow,
			transact: (options, edit) => {
				if (Project !== project) throw new ToolError('INTERNAL', 'The active project changed during the call.');
				const doing = busyWith(this.#options.pointerDown());
				if (doing) throw new ToolError('USER_BUSY', `The user started ${doing}. Nothing was changed.`, 'Wait a few seconds and call again.');
				const done = this.#options.asAi(() => transact(journal, { client, seen }, options, edit));
				if (done.entry?.step) ownStep(done.entry.step, owner);
				return done;
			},
			setMeta: (patch: Partial<ProjectMeta>, label: string) => {
				if ('locks' in patch) throw new ToolError('LOCKED', 'Only the user can change locks.');
				const before = readMeta(project);
				writeMeta(project, { ...before, ...patch });
				if (Project === project) noteChange(owner, before, readMeta(project));
				journal.record({ actor: 'ai', client, label });
			},
			record: (label) => void journal.record({ actor: 'ai', client, label, textures: 'all' }),
			node: (ref) => pick([...Group.all, ...Outliner.elements], ref, 'part'),
			bone: (ref) => pick(Group.all, ref, 'bone'),
			cube: (ref) => pick(Cube.all, ref, 'cube'),
			texture: (ref) => pick(Texture.all, ref, 'texture'),
			animation: (ref) => pick(BBAnimation.all, ref, 'animation'),
			ref: (item) => makeRef(item.name, item.uuid),
			attach: (file) => void files.push(file),
			motion: (animations, step) => sampleMotion(animations, step),
		};
	}
}
