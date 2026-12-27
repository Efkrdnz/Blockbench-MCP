import { diffUuids } from '@bbmcp/contract';
import { BBAnimation, type ActiveCall, type Core, type Entry } from '../../core/api.ts';
import { t } from './text.ts';
import { topSelection } from './view.ts';

const SHOWN = 12;
/** Core methods that concern no project. After every other one the caller knows everything up to that moment. */
const NO_PROJECT = new Set(['core.ping', 'core.new', 'core.load', 'core.select']);

interface Row {
	rev: number;
	label: string;
	count: number;
	at: number;
	uuids: string[];
}
interface Item {
	uuid: string;
	name: string;
	icon: string;
}

/** A small panel: is the AI connected, what is it doing, pause, locks, recent changes. */
export function installPanel(core: Core): () => void {
	const cleanup: (() => void)[] = [];
	/** Newest revision any AI session has been told about, per project. */
	const told = new WeakMap<BB.Project, number>();
	let call: ActiveCall | undefined;

	const data = {
		status: 'searching' as 'refused' | 'searching' | 'connected' | 'working' | 'paused',
		line: '',
		problem: '',
		paused: false,
		unseen: 0,
		lockLabel: '',
		lockOn: true,
		locks: [] as Item[],
		rows: [] as (Row & { when: string })[],
	};

	const refresh = () => {
		const { connection } = core;
		const who = friendly(call?.client.name);
		const working = call?.phase === 'start';
		data.paused = core.paused;
		data.status = core.paused ? 'paused' : connection.state === 'connected' ? (working ? 'working' : 'connected') : connection.state;
		if (core.paused) data.line = t('paused');
		else if (connection.state === 'refused') data.line = t('refused');
		else if (connection.state === 'searching') data.line = t('searching');
		else data.line = !call ? t('waiting') : working ? t('working', who, call.tool) : t('idle', who);
		data.problem = connection.state === 'refused' ? (connection.message ?? '') : call?.phase === 'end' && call.ok === false ? t('failed', call.error ?? '') : '';

		const project = Project as BB.Project | 0;
		const state = project ? core.journal.of(project) : null;
		const entries = state?.entries ?? [];
		const since = (project && told.get(project)) ?? 0;
		data.unseen = call && project ? entries.filter((entry) => entry.actor !== 'ai' && entry.rev > since).length : 0;
		data.rows = entries.filter((entry) => entry.actor === 'ai').slice(-SHOWN).reverse().map((entry) => ({ ...row(entry), when: ago(entry.at) }));

		const locks = lockedUuids();
		data.locks = locks.map(describe).filter((item): item is Item => !!item);
		const target = lockTarget();
		const [first] = target;
		data.lockOn = !target.length || target.some((item) => !locks.includes(item.uuid));
		data.lockLabel = !first ? t('lockNone') : t(data.lockOn ? 'lock' : 'unlock', target.length > 1 ? t('parts', target.length) : first.name);
	};
	let queued = false;
	/** Several events in a row cost one redraw. */
	const later = () => {
		if (queued) return;
		queued = true;
		core.timers.setTimeout(() => {
			queued = false;
			refresh();
		}, 30);
	};

	cleanup.push(
		core.on('connection', later),
		core.on('entry', later),
		core.on('call', (next) => {
			call = next;
			if (next.phase === 'end' && Project && !NO_PROJECT.has(next.method)) told.set(Project, core.journal.of(Project).rev);
			later();
		}),
	);
	for (const event of ['update_selection', 'select_project', 'unselect_project', 'load_project', 'select_mode', 'select_texture', 'select_animation', 'finished_edit', 'undo', 'redo']) {
		Blockbench.on(event, later);
		cleanup.push(() => Blockbench.removeListener(event, later));
	}
	const clock = core.timers.setInterval(later, 30_000);
	cleanup.push(() => core.timers.clearInterval(clock));

	const toggleLock = (items: { uuid: string }[]) => {
		if (!items.length) return;
		const locks = new Set(lockedUuids());
		const lock = items.some((item) => !locks.has(item.uuid));
		for (const { uuid } of items) lock ? locks.add(uuid) : locks.delete(uuid);
		core.setLocks([...locks]);
		refresh();
	};
	const togglePause = () => {
		core.paused = !core.paused;
		refresh();
	};

	const pauseAction = new Action('blockbench_mcp_pause', { name: t('menuPause'), icon: 'pause', category: 'tools', click: togglePause });
	const lockAction = new Action('blockbench_mcp_lock', { name: t('menuLock'), icon: 'lock', category: 'edit', condition: () => !!lockTarget().length, click: () => toggleLock(lockTarget()) });
	for (const type of [Cube, Group] as any[]) type.prototype.menu.addAction(lockAction, '#manage');
	const forItem = { id: 'blockbench_mcp_lock_item', name: t('menuLock'), icon: 'lock', click: (item: { uuid: string }) => toggleLock([item]) };
	const itemMenus = [Texture.prototype.menu, (BBAnimation as any).prototype.menu];
	for (const menu of itemMenus) menu.addAction(forItem, '#manage');
	cleanup.push(() => {
		for (const menu of itemMenus) menu.removeAction(forItem);
		for (const type of [Cube, Group] as any[]) type.prototype.menu.removeAction(lockAction);
		pauseAction.delete();
		lockAction.delete();
	});

	refresh();
	const style = Blockbench.addCSS(CSS);
	const panel = new Panel('blockbench_mcp', {
		name: t('title'),
		icon: 'smart_toy',
		condition: () => !!Project,
		default_position: { slot: 'right_bar', float_position: [0, 0], float_size: [300, 340], height: 250, folded: false, sidebar_index: 20 },
		growable: false,
		resizable: true,
		component: {
			data: () => data,
			methods: { t, togglePause, toggleLock: () => toggleLock(lockTarget()), unlock: (item: Item) => toggleLock([item]), show },
			template: TEMPLATE,
		},
	});
	cleanup.push(() => {
		style?.delete?.();
		panel.inside_vue?.$destroy();
		panel.delete();
	});
	return () => cleanup.reverse().forEach((undo) => undo());
}

function row(entry: Entry): Row {
	const uuids = [...new Set(diffUuids(entry.diff))];
	return { rev: entry.rev, label: entry.label, count: uuids.length, at: entry.at, uuids };
}
/** `claude-code 2.1.358` is what the client calls itself; people know it by another name. */
function friendly(name = ''): string {
	if (/^claude-code\b/i.test(name)) return 'Claude Code';
	if (/^codex\b/i.test(name)) return 'Codex';
	return !name || name === 'AI session' ? 'AI' : name;
}
function ago(at: number): string {
	const minutes = Math.floor((Date.now() - at) / 60_000);
	return minutes < 1 ? t('now') : minutes < 60 ? t('minutes', minutes) : t('hours', Math.floor(minutes / 60));
}
function lockedUuids(): string[] {
	const locks = Project && Project.bbmcp?.locks;
	return Array.isArray(locks) ? [...locks] : [];
}

/** What the lock button is about: the animation, the texture or the selected parts, depending on the mode. */
function lockTarget(): { uuid: string; name: string }[] {
	if (!Project) return [];
	if (Modes.animate) return BBAnimation.selected ? [BBAnimation.selected] : [];
	if (Modes.paint) return Texture.selected ? [Texture.selected] : [];
	return topSelection();
}
/** null for parts that were deleted: their lock comes back with them on undo. */
function describe(uuid: string): Item | null {
	const node = OutlinerNode.uuids[uuid];
	if (node) return { uuid, name: node.name, icon: node instanceof (Group as any) ? 'folder' : 'fa-cube' };
	const texture = Texture.all.find((item) => item.uuid === uuid);
	if (texture) return { uuid, name: texture.name, icon: 'image' };
	const animation = BBAnimation.all.find((item) => item.uuid === uuid);
	return animation ? { uuid, name: animation.name, icon: 'movie' } : null;
}

/** Selects what an AI step touched, so that the user sees where it was. */
function show({ uuids }: Row): void {
	const nodes = uuids.map((uuid) => OutlinerNode.uuids[uuid]).filter(Boolean);
	if (nodes.length && !Modes.animate) {
		unselectAllElements();
		for (const node of nodes) node instanceof (Group as any) ? node.multiSelect() : node.markAsSelected();
		updateSelection();
		return;
	}
	const texture = Texture.all.find((item) => uuids.includes(item.uuid));
	if (texture) return void texture.select();
	const animation = BBAnimation.all.find((item) => uuids.includes(item.uuid));
	if (animation && Modes.animate) animation.select();
}

const TEMPLATE = `
<div class="bbmcp">
	<div class="bbmcp_status" :class="'bbmcp_' + status"><i class="bbmcp_dot"></i><span>{{ line }}</span></div>
	<div v-if="problem" class="bbmcp_problem">{{ problem }}</div>
	<div class="bbmcp_buttons">
		<button @click="togglePause()" :title="t('pauseHint')"><i class="material-icons">{{ paused ? 'play_arrow' : 'pause' }}</i>{{ paused ? t('resume') : t('pause') }}</button>
		<button @click="toggleLock()" :disabled="lockLabel === t('lockNone')" :title="t('lockHint')"><i class="material-icons">{{ lockOn ? 'lock' : 'lock_open' }}</i><span>{{ lockLabel }}</span></button>
	</div>
	<div class="bbmcp_seen">{{ unseen > 1 ? t('unseen', unseen) : unseen ? t('unseenOne') : t('seen') }}</div>
	<template v-if="locks.length">
		<h4>{{ t('locked') }}</h4>
		<ul><li v-for="item in locks" :key="item.uuid">
			<i v-if="item.icon.startsWith('fa')" class="fas fa_big" :class="item.icon"></i><i v-else class="material-icons">{{ item.icon }}</i>
			<span class="bbmcp_name">{{ item.name }}</span>
			<i class="material-icons bbmcp_unlock" @click="unlock(item)" :title="t('unlock', item.name)">lock_open</i>
		</li></ul>
	</template>
	<h4>{{ t('recent') }}</h4>
	<div v-if="!rows.length" class="bbmcp_none">{{ t('none') }}</div>
	<ul v-else class="bbmcp_rows"><li v-for="row in rows" :key="row.rev" class="bbmcp_row" @click="show(row)" :title="t('select')">
		<span class="bbmcp_name">{{ row.label }}</span><span class="bbmcp_count">{{ row.count }}</span><span class="bbmcp_when">{{ row.when }}</span>
	</li></ul>
</div>`;

const CSS = `
.bbmcp { padding: 6px 10px 10px; overflow-y: auto; max-height: 100%; }
.bbmcp_status { display: flex; align-items: baseline; gap: 8px; }
.bbmcp_dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--color-subtle_text); }
.bbmcp_connected .bbmcp_dot { background: #4caf50; }
.bbmcp_working .bbmcp_dot { background: var(--color-accent); }
.bbmcp_paused .bbmcp_dot { background: #e0a030; }
.bbmcp_refused .bbmcp_dot { background: var(--color-error, #e05050); }
.bbmcp_problem, .bbmcp_seen, .bbmcp_none { color: var(--color-subtle_text); margin-top: 4px; overflow-wrap: anywhere; }
.bbmcp_buttons { display: flex; gap: 6px; margin-top: 8px; }
.bbmcp_buttons button { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 0 10px 0 6px; }
.bbmcp_buttons button:last-child { flex: 1 1 auto; }
.bbmcp_buttons button span, .bbmcp_name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bbmcp h4 { margin: 10px 0 2px; font-size: 1em; color: var(--color-subtle_text); }
.bbmcp_rows { max-height: 156px; overflow-y: auto; }
.bbmcp li { display: flex; align-items: center; gap: 6px; height: 26px; }
.bbmcp li .bbmcp_name { flex: 1 1 auto; }
.bbmcp_unlock, .bbmcp_row { cursor: pointer; }
.bbmcp_unlock:hover, .bbmcp_row:hover { color: var(--color-light); }
.bbmcp_count, .bbmcp_when { flex: none; color: var(--color-subtle_text); }
.bbmcp_when { min-width: 44px; text-align: right; }
`;
