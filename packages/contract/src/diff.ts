import type { Ref } from './handles.ts';
import { allItems, FACES, type Animation, type Cube, type ItemKind, type ModelItem, type Snapshot, type Texture } from './model.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface ItemHead {
	ref: Ref;
	uuid: string;
	kind: ItemKind;
	/** Parent handle for bones and cubes. */
	parent?: Ref | null;
	/** Short facts worth showing, e.g. `4x12x4 at -2,0,-2`. */
	note?: string;
}
export interface ItemChange {
	ref: Ref;
	uuid: string;
	kind: ItemKind;
	/** Path to [old, new]. null stands for "did not exist". */
	fields: Record<string, [Json, Json]>;
}
export interface Diff {
	added: ItemHead[];
	removed: ItemHead[];
	changed: ItemChange[];
}

/** Value of the `pixels` field in a texture change: where the picture changed and how much. */
export interface PixelChange {
	/** x, y, width, height in bitmap pixels. */
	rect: [number, number, number, number];
	count: number;
}

export type Actor = 'user' | 'ai' | 'external';
export interface JournalEntry {
	rev: number;
	/** Milliseconds since 1970. */
	at: number;
	/** external: changed outside the undo history, author unknown (file reloaded, project settings, another plugin). */
	actor: Actor;
	/** AI session that made the change. */
	client?: string;
	label: string;
	diff: Diff;
}

export function emptyDiff(): Diff {
	return { added: [], removed: [], changed: [] };
}
export function isEmptyDiff(diff: Diff | undefined): boolean {
	return !diff || (diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0);
}
export function diffUuids(diff: Diff): string[] {
	return [...diff.added, ...diff.removed, ...diff.changed].map((item) => item.uuid);
}

const num = (value: number) => Math.round(value * 10000) / 10000;
const size = (cube: Cube) => cube.to.map((v, i) => num(v - cube.from[i])).join('x');

export function headOf(item: ModelItem): ItemHead {
	const head: ItemHead = { ref: item.ref, uuid: item.uuid, kind: item.kind };
	if ('parent' in item) head.parent = item.parent;
	switch (item.kind) {
		case 'cube':
			head.note = `${size(item)} at ${item.from.map(num).join(',')}`;
			break;
		case 'bone':
			head.note = `pivot ${item.pivot.map(num).join(',')}`;
			break;
		case 'texture':
			head.note = `${item.width}x${item.height}`;
			break;
		case 'animation':
			head.note = `${num(item.length)} ticks, ${item.loop}`;
			break;
		case 'other':
			head.note = item.type;
	}
	return head;
}

/**
 * Flat list of comparable fields. Vectors stay whole, keyframes get a path such as `left_leg~1a2b3c.rotation@5`.
 * `index` is left out: inserting one node would mark every later sibling as changed. So are face textures where the
 * whole model has one: they follow the texture list, and a new texture would mark every cube.
 */
export function fieldsOf(item: ModelItem, singleTexture = false): Record<string, Json> {
	switch (item.kind) {
		case 'bone': {
			const { name, parent, pivot, rotation, visible, export: exported } = item;
			return { name, parent, pivot, rotation, visible, export: exported };
		}
		case 'cube': {
			const { name, parent, from, to, origin, rotation, inflate, boxUv, shade, visible, export: exported } = item;
			const out: Record<string, Json> = { name, parent, from, to, origin, rotation, inflate, boxUv, shade, visible, export: exported };
			if (boxUv) {
				out.uvOffset = item.uvOffset;
				out.mirrorUv = item.mirrorUv;
			}
			for (const face of FACES) {
				const data = item.faces[face];
				if (!boxUv) {
					out[`${face}.uv`] = data.uv;
					out[`${face}.rotation`] = data.rotation;
				}
				if (!singleTexture) out[`${face}.texture`] = data.texture;
				out[`${face}.enabled`] = data.enabled;
				if (data.cullface) out[`${face}.cullface`] = data.cullface;
				if (data.tint !== undefined) out[`${face}.tint`] = data.tint;
			}
			return out;
		}
		case 'other': {
			const { name, parent, position, rotation, visible, hash } = item;
			const out: Record<string, Json> = { name, parent, visible, hash };
			if (position) out.position = position;
			if (rotation) out.rotation = rotation;
			return out;
		}
		case 'texture': {
			const { name, width, height, uvWidth, uvHeight, renderMode, frameTime, frameOrder, frameInterpolate, layers } = item;
			const out: Record<string, Json> = { name, size: [width, height], uvSize: [uvWidth, uvHeight], renderMode };
			if (frameTime !== undefined) out.frameTime = frameTime;
			if (frameOrder) out.frameOrder = frameOrder;
			if (frameInterpolate) out.frameInterpolate = true;
			for (const layer of layers ?? []) {
				const { uuid, ...rest } = layer;
				out[`layer.${uuid.slice(0, 6)}`] = rest as unknown as Json;
			}
			return out;
		}
		case 'animation':
			return animationFields(item);
	}
}

function animationFields(item: Animation): Record<string, Json> {
	const out: Record<string, Json> = { name: item.name, length: item.length, loop: item.loop };
	for (const track of item.tracks) {
		for (const key of track.keys) {
			const { t, ...rest } = key;
			out[`${track.bone}.${track.channel}@${num(t)}`] = rest as unknown as Json;
		}
	}
	(item.effects ?? []).forEach((effect, i) => {
		out[`${effect.channel}@${num(effect.t)}#${i}`] = effect.value;
	});
	return out;
}

export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
	if (a === b) return true;
	if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-5;
	if (a === null || b === null || a === undefined || b === undefined || typeof a !== 'object' || typeof b !== 'object') return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
	}
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const key of keys) if (!sameJson(a[key], b[key])) return false;
	return true;
}

function compareFields(before: Record<string, Json>, after: Record<string, Json>): Record<string, [Json, Json]> {
	const fields: Record<string, [Json, Json]> = {};
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (!sameJson(before[key], after[key])) fields[key] = [before[key] ?? null, after[key] ?? null];
	}
	return fields;
}

function projectFields(snapshot: Snapshot): Record<string, Json> {
	const { name, boxUv, uvWidth, uvHeight, format, javaBlockVersion, display } = snapshot.project;
	const { target, stage, brief, locks, palette, waivers, ext } = snapshot.meta;
	const out: Record<string, Json> = { name, format, boxUv, uvSize: [uvWidth, uvHeight] };
	if (javaBlockVersion) out.javaBlockVersion = javaBlockVersion;
	for (const [slot, values] of Object.entries(display ?? {})) out[`display.${slot}`] = values as unknown as Json;
	const meta = { target, stage, brief, locks, palette, waivers } as Record<string, unknown>;
	for (const [key, value] of Object.entries(meta)) if (value !== undefined) out[key] = value as Json;
	for (const [key, value] of Object.entries(ext ?? {})) out[`ext.${key}`] = value as Json;
	return out;
}

/** Changed pixels between two RGBA buffers of the same size, or null when identical. */
export function pixelChange(before: Uint8Array | Uint8ClampedArray, after: Uint8Array | Uint8ClampedArray, width: number): PixelChange | null {
	let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, count = 0;
	for (let i = 0; i < after.length; i += 4) {
		// Colour under alpha 0 is invisible, and browsers do not preserve it reliably.
		if (before[i + 3] === 0 && after[i + 3] === 0) continue;
		if (before[i] === after[i] && before[i + 1] === after[i + 1] && before[i + 2] === after[i + 2] && before[i + 3] === after[i + 3]) continue;
		const p = i / 4, x = p % width, y = (p - x) / width;
		count++;
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	}
	return count ? { rect: [x0, y0, x1 - x0 + 1, y1 - y0 + 1], count } : null;
}

function texturePixels(before: Snapshot, after: Snapshot, a: Texture, b: Texture): Json | undefined {
	if (a.hash === b.hash) return undefined;
	const old = before.pixels?.[a.ref], now = after.pixels?.[b.ref];
	if (old && now && old.length === now.length && a.width === b.width) {
		const change = pixelChange(old, now, b.width);
		return change ? (change as unknown as Json) : undefined;
	}
	return { rect: [0, 0, b.width, b.height], count: b.width * b.height };
}

export function diffSnapshots(before: Snapshot, after: Snapshot): Diff {
	const diff = emptyDiff();
	const single = before.project.singleTexture && after.project.singleTexture;
	const old = new Map(allItems(before).map((item) => [item.uuid, item]));
	for (const item of allItems(after)) {
		const previous = old.get(item.uuid);
		if (!previous || previous.kind !== item.kind) {
			diff.added.push(headOf(item));
			continue;
		}
		old.delete(item.uuid);
		const fields = compareItems(fieldsOf(previous, single), fieldsOf(item, single));
		if (item.kind === 'texture') {
			const pixels = texturePixels(before, after, previous as Texture, item);
			if (pixels !== undefined) fields.pixels = [null, pixels];
		}
		if (Object.keys(fields).length) diff.changed.push({ ref: item.ref, uuid: item.uuid, kind: item.kind, fields });
	}
	for (const item of old.values()) diff.removed.push(headOf(item));
	if (!after.project.boneRig) for (const head of diff.added) if (head.kind === 'bone') head.note = 'folder';

	const project = compareFields(projectFields(before), projectFields(after));
	if (Object.keys(project).length) {
		diff.changed.push({ ref: after.project.ref, uuid: after.project.uuid, kind: 'project', fields: project });
	}
	return diff;
}

const HANDLE = /^.*(~[0-9a-f]{6})(\..*)?$/;
const identity = (text: string) => text.replace(HANDLE, '$1$2');

/** Like compareFields, but a renamed parent, texture or bone (new handle, same identity) is not a change. */
function compareItems(before: Record<string, Json>, after: Record<string, Json>): Record<string, [Json, Json]> {
	const names = new Map<string, string>();
	const strip = (fields: Record<string, Json>) => {
		const out: Record<string, Json> = {};
		for (const [key, value] of Object.entries(fields)) {
			const id = identity(key);
			names.set(id, key);
			out[id] = typeof value === 'string' && (key === 'parent' || key.endsWith('.texture')) ? identity(value) : value;
		}
		return out;
	};
	const [a, b] = [strip(before), strip(after)];
	const fields: Record<string, [Json, Json]> = {};
	for (const id of Object.keys(compareFields(a, b))) {
		const key = names.get(id)!;
		const raw = (from: Record<string, Json>) => from[key] ?? Object.entries(from).find(([k]) => identity(k) === id)?.[1] ?? null;
		fields[key] = [raw(before), raw(after)];
	}
	return fields;
}

/**
 * Folds consecutive diffs into one: first old value, last new value. Things that were added and removed again vanish,
 * and fields that returned to their first value vanish too.
 */
export function mergeDiffs(diffs: readonly Diff[]): Diff {
	const added = new Map<string, ItemHead>();
	const removed = new Map<string, ItemHead>();
	const changed = new Map<string, ItemChange>();
	for (const diff of diffs) {
		for (const head of diff.removed) {
			changed.delete(head.uuid);
			if (!added.delete(head.uuid)) removed.set(head.uuid, head);
		}
		for (const head of diff.added) {
			removed.delete(head.uuid);
			added.set(head.uuid, { ...head });
		}
		for (const item of diff.changed) {
			const fresh = added.get(item.uuid);
			if (fresh) {
				fresh.ref = item.ref;
				continue;
			}
			const seen = changed.get(item.uuid);
			if (!seen) {
				changed.set(item.uuid, { ...item, fields: { ...item.fields } });
				continue;
			}
			seen.ref = item.ref;
			for (const [key, [from, to]] of Object.entries(item.fields)) {
				if (key === 'pixels') {
					seen.fields[key] = [null, unionPixels(seen.fields[key]?.[1], to)];
					continue;
				}
				const first = key in seen.fields ? seen.fields[key][0] : from;
				if (sameJson(first, to)) delete seen.fields[key];
				else seen.fields[key] = [first, to];
			}
			if (Object.keys(seen.fields).length === 0) changed.delete(item.uuid);
		}
	}
	return { added: [...added.values()], removed: [...removed.values()], changed: [...changed.values()] };
}

function unionPixels(a: Json | undefined, b: Json): Json {
	if (!a) return b;
	const p = a as unknown as PixelChange, q = b as unknown as PixelChange;
	const x = Math.min(p.rect[0], q.rect[0]), y = Math.min(p.rect[1], q.rect[1]);
	const right = Math.max(p.rect[0] + p.rect[2], q.rect[0] + q.rect[2]);
	const bottom = Math.max(p.rect[1] + p.rect[3], q.rect[1] + q.rect[3]);
	return { rect: [x, y, right - x, bottom - y], count: Math.min(p.count + q.count, (right - x) * (bottom - y)) };
}
