import { CONTRACT_VERSION, makeRef, resolveRef, ToolError, type Attachment, type Peer, type Response, type Snapshot } from '@bbmcp/contract';
import type { ServerFeature } from './api.ts';
import type { Bridge, OutgoingRequest } from './link.ts';
import { Runner } from './runner.ts';

export interface FakeCall extends OutgoingRequest {}
/** Answers one plugin method. Return a value, or `{ result, files, sync }` built with `reply()`. */
export type FakeMethod = (params: any, call: FakeCall) => unknown;

const REPLY = Symbol('reply');
export function reply(result: unknown, extra: { files?: Attachment[]; sync?: Partial<NonNullable<Response['sync']>> } = {}) {
	return { [REPLY]: true, result, ...extra };
}

/**
 * A stand-in for Blockbench: serves a fixture snapshot and the methods you give it, and records every call.
 * Lets server features be tested without a running Blockbench.
 */
export class FakeBridge implements Bridge {
	peers: Peer[];
	calls: FakeCall[] = [];
	snapshot: Snapshot;
	methods: Record<string, FakeMethod>;

	constructor(snapshot: Snapshot, methods: Record<string, FakeMethod> = {}) {
		this.snapshot = snapshot;
		this.methods = methods;
		const { uuid, name, format } = snapshot.project;
		this.peers = [
			{
				instance: 'fake',
				blockbench: '5.2.4',
				plugin: CONTRACT_VERSION,
				methods: Object.keys(methods),
				projects: [{ ref: makeRef(name, uuid), uuid, name, format, active: true, epoch: snapshot.epoch, rev: snapshot.rev }],
			},
		];
	}
	async ready(): Promise<void> {}
	onEvent(): void {}
	async request(call: OutgoingRequest): Promise<Response> {
		this.calls.push(call);
		const base = { project: this.snapshot.project.ref, epoch: this.snapshot.epoch, rev: this.snapshot.rev };
		try {
			const answer = (await this.#answer(call)) as { [REPLY]?: true; result?: unknown; files?: Attachment[]; sync?: object };
			if (answer?.[REPLY]) return { t: 'res', id: 0, ok: true, result: answer.result, files: answer.files, sync: { ...base, ...answer.sync } };
			return { t: 'res', id: 0, ok: true, result: answer, sync: base };
		} catch (error) {
			return { t: 'res', id: 0, ok: false, error: ToolError.from(error).toBody(), sync: base };
		}
	}
	#answer(call: OutgoingRequest): unknown {
		const own = this.methods[call.method];
		if (own) return own(call.params, call);
		const { pixels, motion, ...snapshot } = this.snapshot;
		switch (call.method) {
			case 'core.snapshot':
				return { snapshot: structuredClone(snapshot) };
			case 'core.pixels':
				return reply({}, {
					files: (call.params as { textures: string[] }).textures.map((ref) => {
						const texture = resolveRef(this.snapshot.textures, ref, 'texture');
						return { mime: 'application/x-rgba', data: pixels![texture.ref], width: texture.width, height: texture.height };
					}),
				});
			case 'core.motion':
				return { motion: motion ?? [] };
		}
		throw new ToolError('INTERNAL', `FakeBridge has no method ${call.method}`);
	}
}

/** Runs one feature (or several) against a fixture. */
export function fakeRunner(features: ServerFeature | ServerFeature[], snapshot: Snapshot, methods?: Record<string, FakeMethod>) {
	const bridge = new FakeBridge(snapshot, methods);
	const runner = new Runner([features].flat(), bridge, { roots: [process.cwd()], script: false });
	return { runner, bridge, run: runner.run.bind(runner) };
}
