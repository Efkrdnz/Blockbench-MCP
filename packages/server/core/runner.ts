import { randomUUID } from 'node:crypto';
import { isEmptyDiff, mergeDiffs, resolveRef, ToolError, type Diff, type Envelope, type OpenProject, type Seen, type Snapshot, type Sync } from '@bbmcp/contract';
import { z, type CallOptions, type CallResult, type ServerFeature, type Session, type SnapshotOptions, type ToolContext, type ToolDefinition } from './api.ts';
import type { Config } from './config.ts';
import { fileAccess } from './files.ts';
import { openProjects, type Bridge } from './link.ts';
import { buildRegistry, type Registry } from './registry.ts';

export function newSession(): Session {
	return { id: randomUUID(), seen: new Map(), looks: [], data: new Map() };
}

const projectField = z.string().optional().describe('Project handle such as frog~1a2b3c. Needed only when several projects are open.');
const revField = z.number().int().optional().describe('Revision your plan is based on. Default: the newest one you were shown. The call fails with CONFLICT if someone else changed the same parts since.');

export function inputSchema(tool: ToolDefinition): z.ZodObject {
	return z.strictObject({
		...tool.input,
		...(tool.scope === 'project' ? { project: projectField } : {}),
		...(tool.scope === 'project' && tool.effect !== 'read' ? { rev: revField } : {}),
	});
}

/** `topic` for `topics`, or one thing where a list is wanted: there is no doubt what was meant, so it works. Anything else stays an error. */
function asMeant(schema: z.ZodObject, args: Record<string, unknown>): Record<string, unknown> {
	const isList = (field: unknown): boolean => {
		const { type, innerType } = (field as z.core.$ZodType & { def: { type: string; innerType?: unknown } }).def;
		return type === 'array' || (!!innerType && isList(innerType));
	};
	return Object.fromEntries(Object.entries(args).map(([key, value]) => {
		const other = key.endsWith('s') ? key.slice(0, -1) : `${key}s`, name = !(key in schema.shape) && other in schema.shape && !(other in args) ? other : key, field = schema.shape[name];
		if (!field || value === undefined || value === null) return [name, value];
		return [name, isList(field) ? (Array.isArray(value) ? value : [value]) : name !== key && Array.isArray(value) && value.length === 1 ? value[0] : value];
	}));
}

interface Collected {
	project?: string;
	rev?: number;
	mine: Diff[];
	user: Diff[];
	external: Diff[];
	peers: Diff[];
	reset: boolean;
}

/** Runs tools: validates, routes, keeps track of what this AI has seen, and builds the envelope. */
export class Runner {
	readonly registry: Registry;
	readonly session: Session;
	readonly #bridge: Bridge;
	readonly #files;
	readonly #snapshots = new Map<string, Snapshot>();
	#queue: Promise<unknown> = Promise.resolve();

	constructor(features: readonly ServerFeature[], bridge: Bridge, config: Pick<Config, 'roots' | 'script'>, session = newSession()) {
		this.registry = buildRegistry(features, config);
		this.#bridge = bridge;
		this.#files = fileAccess(config.roots);
		this.session = session;
	}

	/** Never throws. Calls run one after another, so parallel tool calls cannot mix up what the AI has seen. */
	run(name: string, args: Record<string, unknown> = {}): Promise<Envelope> {
		const result = this.#queue.then(() => this.#run(name, args));
		this.#queue = result;
		return result;
	}

	async #run(name: string, args: Record<string, unknown>): Promise<Envelope> {
		const collected: Collected = { mine: [], user: [], external: [], peers: [], reset: false };
		try {
			const tool = this.registry.tools.get(name);
			if (!tool) throw new ToolError('NOT_FOUND', `There is no tool called ${name}.`);
			// AIs pass `project` everywhere once they had to pass it somewhere.
			const { project: _unused, ...others } = args;
			const schema = inputSchema(tool), given = tool.scope === 'global' && !('project' in tool.input) ? others : args, first = schema.safeParse(given), meant = first.success ? undefined : schema.safeParse(asMeant(schema, given)), parsed = meant?.success ? meant : first;
			if (!parsed.success) {
				const problems = parsed.error.issues.slice(0, 6).map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`);
				if (parsed.error.issues.some(({ code, path }) => code === 'unrecognized_keys' && !path.length)) problems.push(`${name} takes ${Object.keys(schema.shape).join(', ') || 'no arguments'}`);
				throw new ToolError('BAD_INPUT', problems.join('; '), 'Nothing was changed. Fix the arguments and call again.');
			}
			const { project, rev, ...rest } = parsed.data as { project?: string; rev?: number };
			// Global tools may have a `project` argument of their own.
			const input = tool.scope === 'project' ? rest : parsed.data;
			const ctx = this.#context(tool, project, rev, collected);
			const call = { tool, input: input as Record<string, unknown> };
			if (tool.scope === 'project') {
				await this.#bridge.ready();
				for (const feature of this.registry.features) await feature.before?.(call, ctx);
			}
			const output = await tool.run(input as never, ctx);
			const envelope = this.#envelope(collected);
			envelope.ok = true;
			if (output.text) envelope.text = output.text;
			if (output.whole) envelope.whole = true;
			if (output.images?.length) envelope.images = output.images;
			if (output.snapped?.length) envelope.snapped = output.snapped;
			if (output.next) envelope.next = output.next;
			if (envelope.changed) {
				if (tool.review !== false) await this.#review(call, ctx, envelope);
				// The checks read the model again. What the user did meanwhile counts as told, so it has to be in this answer.
				const { rev, reset, userEdits, externalEdits, peerEdits } = this.#envelope(collected);
				Object.assign(envelope, JSON.parse(JSON.stringify({ rev, reset, userEdits, externalEdits, peerEdits })));
				if (output.quiet) delete envelope.changed;
			}
			return envelope;
		} catch (thrown) {
			const envelope = this.#envelope(collected);
			const error = ToolError.from(thrown);
			if (error.code === 'INTERNAL') console.error(`[bbmcp] ${name}:`, thrown);
			envelope.ok = false;
			envelope.error = error.toBody();
			return envelope;
		}
	}

	async #review(call: { tool: ToolDefinition; input: Record<string, unknown> }, ctx: ToolContext, envelope: Envelope): Promise<void> {
		for (const feature of this.registry.features) {
			// The change is already made. A broken check must not turn success into failure.
			let review;
			try {
				review = await feature.after?.(call, ctx, envelope.changed!);
			} catch (error) {
				console.error(`[bbmcp] after-hook of ${feature.id}:`, error);
			}
			if (!review) continue;
			if (review.findings?.length) envelope.findings = [...(envelope.findings ?? []), ...review.findings];
			if (review.resolved?.length) envelope.resolved = [...(envelope.resolved ?? []), ...review.resolved];
			if (review.more) envelope.moreFindings = (envelope.moreFindings ?? 0) + review.more;
			if (review.next && !envelope.next) envelope.next = review.next;
		}
	}

	#envelope(collected: Collected): Envelope {
		const envelope: Envelope = { ok: true };
		if (collected.project) envelope.project = collected.project;
		if (collected.rev !== undefined) envelope.rev = collected.rev;
		if (collected.reset) envelope.reset = true;
		const put = (key: 'changed' | 'userEdits' | 'externalEdits' | 'peerEdits', diffs: Diff[]) => {
			const merged = mergeDiffs(diffs);
			if (!isEmptyDiff(merged)) envelope[key] = merged;
		};
		put('changed', collected.mine);
		put('userEdits', collected.user);
		put('externalEdits', collected.external);
		put('peerEdits', collected.peers);
		return envelope;
	}

	#find(handle: string | undefined): OpenProject & { instance: string } {
		if (!this.#bridge.peers.length) throw new ToolError('NO_BLOCKBENCH', 'The connection to Blockbench was just lost.', 'If it was closed, ask the user to open it again. Then call bb_status and bb_context.');
		const projects = openProjects(this.#bridge.peers);
		if (!projects.length) throw new ToolError('NO_PROJECT', 'No project is open in Blockbench.', 'Create one with bb_project.');
		if (handle) {
			try {
				return resolveRef(projects, handle, 'project');
			} catch (error) {
				const list = projects.map((p) => p.ref).join(', ');
				if (error instanceof ToolError && error.code === 'NOT_FOUND') throw new ToolError('NO_PROJECT', `No open project matches "${handle}".`, `Open projects: ${list}.`);
				throw error;
			}
		}
		if (projects.length === 1) return projects[0];
		throw new ToolError('AMBIGUOUS', `${projects.length} projects are open.`, `Pass project: ${projects.map((p) => `${p.ref}${p.active ? ' (the tab the user is on)' : ''}`).join(', ')}.`);
	}

	#context(tool: ToolDefinition, handle: string | undefined, rev: number | undefined, collected: Collected): ToolContext {
		const { session } = this;
		const files = this.#files;
		const bridge = this.#bridge;
		let changes = 0;
		/**
		 * What the AI knew when this tool call began. Every request of the call is measured against it: if a tool reads the
		 * model first and then writes, a user edit in between is still a conflict, because the AI has not been told yet.
		 */
		const known = new Map<string, Seen | undefined>();

		const absorb = (uuid: string, sync: Sync) => {
			session.seen.set(uuid, { epoch: sync.epoch, rev: sync.rev });
			collected.project = sync.project;
			collected.rev = sync.rev;
			if (sync.reset) collected.reset = true;
			if (sync.mine) collected.mine.push(sync.mine);
			// Same starting point every time, so the newest answer contains the earlier ones.
			collected.user = sync.user ? [sync.user] : [];
			collected.external = sync.external ? [sync.external] : [];
			collected.peers = sync.peers ? [sync.peers] : [];
			if (sync.mine && !isEmptyDiff(sync.mine)) changes++;
		};
		const project = () => this.#find(handle);

		const call = async <T>(method: string, params: unknown = {}, options: CallOptions = {}): Promise<CallResult<T>> => {
			await bridge.ready();
			const target = options.project === null || (options.project === undefined && tool.scope === 'global') ? null : options.project ? this.#find(options.project) : project();
			const instance = target?.instance ?? options.instance ?? bridge.peers[0].instance;
			let seen: Seen | undefined;
			if (target) {
				if (!known.has(target.uuid)) {
					const last = session.seen.get(target.uuid);
					known.set(target.uuid, rev === undefined ? last : { epoch: last?.epoch ?? target.epoch, rev });
				}
				seen = known.get(target.uuid);
			}
			const response = await bridge.request({ instance, method, params, project: target?.uuid, seen, tool: tool.name }, options.timeout);
			if (response.sync) absorb(target?.uuid ?? response.sync.project, response.sync);
			if (!response.ok) throw ToolError.fromBody(response.error);
			if (changes > 1 && method !== 'core.meta') console.error(`[bbmcp] ${tool.name} changed the model ${changes} times: that is ${changes} undo steps for one call`);
			return { value: response.result as T, files: response.files ?? [], sync: response.sync };
		};

		const snapshot = async (options: SnapshotOptions = {}): Promise<Snapshot> => {
			const target = project();
			const cached = this.#snapshots.get(target.uuid);
			const { value } = await call<{ same: true } | { snapshot: Snapshot }>('core.snapshot', cached ? { have: { epoch: cached.epoch, rev: cached.rev } } : {});
			let current: Snapshot;
			if ('same' in value) current = cached!;
			else {
				current = value.snapshot;
				current.pixels = {};
				// Unchanged pictures stay valid across revisions.
				for (const texture of current.textures) {
					const old = cached?.textures.find((t) => t.uuid === texture.uuid && t.hash === texture.hash);
					const pixels = old && cached?.pixels?.[old.ref];
					if (pixels) current.pixels[texture.ref] = pixels;
				}
				this.#snapshots.set(target.uuid, current);
			}
			const wanted = options.pixels === true ? current.textures.map((t) => t.ref) : (options.pixels ?? []).map((ref) => resolveRef(current.textures, ref, 'texture').ref);
			const missing = wanted.filter((ref) => !current.pixels![ref]);
			if (missing.length) {
				const { files } = await call('core.pixels', { textures: missing });
				missing.forEach((ref, i) => (current.pixels![ref] = files[i].data));
			}
			const result: Snapshot = { ...current };
			if (!options.pixels) delete result.pixels;
			if (options.motion) {
				const animations = options.motion === true ? current.animations.map((a) => a.ref) : options.motion;
				result.motion = (await call<{ motion: Snapshot['motion'] }>('core.motion', { animations }, { timeout: 60_000 })).value.motion;
			}
			return result;
		};

		return {
			tool: tool.name,
			session,
			files,
			get peers() {
				return bridge.peers;
			},
			project,
			call,
			snapshot,
			log: (message) => console.error(`[bbmcp] ${tool.name}: ${message}`),
		};
	}
}
