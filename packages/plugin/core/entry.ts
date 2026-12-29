import { CONTRACT_VERSION, PLUGIN_ID, type ProjectMeta } from '@bbmcp/contract';
import features from 'virtual:plugin-features';
import type { ActiveCall, ConnectionStatus, Core, Method } from './api.ts';
import { installSettings } from './config.ts';
import { Connection } from './connection.ts';
import { Dispatcher } from './dispatcher.ts';
import { Journal } from './journal.ts';
import { installMeta, readMeta, writeMeta } from './meta.ts';
import { moveNotes } from './notes.ts';
import { repairAnimationUndo } from './undo.ts';
import { expectReload, settleTextures, texturesOf } from './textures.ts';

declare const __VERSION__: string;
declare const require: (id: string) => any;

let stop: (() => void) | undefined;

function start(): () => void {
	const timers: Core['timers'] = typeof require === 'function' ? require('timers') : window;
	const cleanup: (() => void)[] = [];
	const journal = new Journal();
	const listeners = { call: new Set<(call: ActiveCall) => void>(), connection: new Set<(status: ConnectionStatus) => void>() };

	cleanup.push(installMeta());
	cleanup.push(repairAnimationUndo());
	cleanup.push(installSettings(() => connection.restart()));

	const methods = new Map<string, Method>();
	for (const feature of features) {
		for (const [name, method] of Object.entries(feature.methods)) {
			if (!name.startsWith(`${feature.id}.`)) throw new Error(`Method ${name} must start with "${feature.id}."`);
			if (methods.has(name)) throw new Error(`Two features define ${name}`);
			methods.set(name, method);
		}
	}

	// Who is acting? Methods run one at a time and edits are synchronous, so a counter around them is enough.
	let ai = 0;
	const asAi = <T>(run: () => T): T => {
		ai++;
		let result: T;
		try {
			result = run();
		} finally {
			ai--;
		}
		return result;
	};

	let pointers = 0;
	const down = () => void (pointers = 1);
	const up = () => void (pointers = 0);
	window.addEventListener('pointerdown', down, true);
	window.addEventListener('pointerup', up, true);
	window.addEventListener('pointercancel', up, true);
	window.addEventListener('blur', up);
	cleanup.push(() => {
		window.removeEventListener('pointerdown', down, true);
		window.removeEventListener('pointerup', up, true);
		window.removeEventListener('pointercancel', up, true);
		window.removeEventListener('blur', up);
	});

	const dispatcher = new Dispatcher({
		journal,
		methods,
		timers,
		asAi,
		isPaused: () => core.paused,
		pointerDown: () => pointers > 0,
		onCall: (call) => notify(listeners.call, call),
		announce: () => announce(),
	});
	const connection = new Connection(
		timers,
		() => ({ instance, blockbench: Blockbench.version, plugin: __VERSION__, projects: journal.list(), methods: [...methods.keys()] }),
		(request) => dispatcher.handle(request),
		(status) => notify(listeners.connection, status),
	);
	const instance = crypto.randomUUID();

	const core: Core = {
		journal,
		timers,
		paused: false,
		get connection() {
			return connection.status;
		},
		record: (actor, label) => journal.record({ actor, label, textures: 'all' }),
		setLocks(uuids) {
			const project = Project as BB.Project;
			if (!project) return;
			const meta: ProjectMeta = { ...readMeta(project), locks: uuids.length ? [...uuids].sort() : undefined };
			writeMeta(project, meta);
			journal.record({ actor: 'user', label: 'Change locks' });
		},
		emit: (name, data) => connection.send({ t: 'event', name, data }),
		on(event: string, listener: any) {
			if (event === 'entry') return journal.onEntry(listener);
			const set = listeners[event as 'call' | 'connection'] as Set<unknown>;
			set.add(listener);
			return () => set.delete(listener);
		},
		projects: () => journal.list(),
	};

	// Blockbench events. `finished_edit` comes after the history entry exists.
	const listen = (event: string, handler: (data: any) => void) => {
		Blockbench.on(event, handler);
		cleanup.push(() => Blockbench.removeListener(event, handler));
	};
	listen('finished_edit', (data) => {
		if (ai || !Project) return;
		const step = Undo.history[Undo.index - 1];
		const textures = [...(data?.aspects?.textures ?? []), ...(data?.aspects?.layers ?? []).map((layer: any) => layer.texture)].map((t: any) => t?.uuid).filter(Boolean);
		journal.record({ actor: 'user', label: step?.action ?? 'Edit', step, textures });
	});
	for (const event of ['undo', 'redo'] as const) {
		listen(event, ({ entry }) => {
			if (Project) moveNotes(Project as BB.Project, entry, event);
			if (ai) return;
			const project = Project;
			const label = `${event === 'undo' ? 'Undo' : 'Redo'}: ${entry?.action ?? ''}`;
			const textures = texturesOf(entry);
			journal.record({ actor: 'user', label, textures });
			// Pictures come back a moment later.
			expectReload(textures);
			if (textures.length) void settleTextures().then(() => Project === project && journal.record({ actor: 'user', label, textures }));
		});
	}

	// A file's textures finish loading after the project is there. That is not an edit.
	listen('load_project', () => {
		const project = Project as BB.Project;
		expectReload(Texture.all.map((texture) => texture.uuid));
		void settleTextures().then(() => {
			if (project && Project === project && journal.of(project).rev === 0) journal.rebase(project);
		});
	});

	let announced = '';
	const announce = () => {
		const projects = journal.list();
		const key = JSON.stringify(projects.map(({ rev: _rev, ...rest }) => rest));
		if (key === announced) return;
		announced = key;
		connection.send({ t: 'projects', projects });
	};
	for (const event of ['select_project', 'new_project', 'setup_project', 'load_project', 'close_project', 'unselect_project', 'save_project']) {
		listen(event, () => timers.setTimeout(announce, 0));
	}
	cleanup.push(journal.onEntry(() => announce()));
	listeners.connection.add(() => (announced = ''));
	// Renames and "save as" have no event.
	const pulse = timers.setInterval(announce, 1000);
	cleanup.push(() => timers.clearInterval(pulse));

	for (const feature of features) {
		const undo = feature.setup?.(core);
		if (undo) cleanup.push(undo);
	}
	connection.start();
	(window as any).__bbmcp = core;

	return () => {
		connection.stop();
		for (const undo of cleanup.reverse()) {
			try {
				undo();
			} catch (error) {
				console.error('[bbmcp] unload:', error);
			}
		}
		delete (window as any).__bbmcp;
	};
}

function notify<T>(set: Set<(value: T) => void>, value: T): void {
	for (const listener of set) {
		try {
			listener(value);
		} catch (error) {
			console.error('[bbmcp] listener:', error);
		}
	}
}

BBPlugin.register(PLUGIN_ID, {
	title: 'Blockbench MCP',
	author: 'Efkrdnz',
	description: `Lets an AI assistant build with you in the open project. Contract ${CONTRACT_VERSION}.`,
	icon: 'smart_toy',
	version: __VERSION__,
	min_version: '5.2.0',
	variant: 'desktop',
	tags: ['Minecraft: Java Edition', 'Tool'],
	onload() {
		stop = start();
	},
	onunload() {
		stop?.();
		stop = undefined;
	},
});
