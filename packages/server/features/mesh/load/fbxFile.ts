import { inflateSync } from 'node:zlib';
import { ToolError } from '@bbmcp/contract';
import { damaged } from './build.ts';

type Numbers = Float64Array | Float32Array | Int32Array | BigInt64Array | Uint8Array;
interface Packed { type: string; length: number; packed: boolean; bytes: Uint8Array }
export type Value = number | bigint | boolean | string | Uint8Array | Packed;
export interface FbxNode { name: string; values: Value[]; children: FbxNode[] }

const MAGIC = 'Kaydara FBX Binary  \0';
const SIZES: Record<string, number> = { f: 4, d: 8, l: 8, i: 4, b: 1, c: 1 };
const decoder = new TextDecoder();
const isPacked = (value: Value | undefined): value is Packed => typeof value === 'object' && 'packed' in value;

export class FbxFile {
	readonly version: number;
	readonly root: FbxNode[];
	private readonly data: DataView;
	/** Bytes that may still be unpacked: a small file can hold endless zeros. */
	private left = 2 ** 30;

	constructor(private readonly bytes: Uint8Array) {
		if (bytes.length < 40 || decoder.decode(bytes.subarray(0, MAGIC.length)) !== MAGIC) throw damaged('its header is not that of an FBX');
		this.data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.version = this.data.getUint32(23, true);
		if (this.version < 7000 || this.version >= 8000) {
			throw new ToolError('BAD_INPUT', `The FBX has version ${(this.version / 1000).toFixed(1)}; only 7.1 to 7.7 are read.`, 'Convert it to FBX 2013 or newer (the free Autodesk FBX Converter can), or open it in Blender and export GLB.');
		}
		this.root = this.list(27, bytes.length, 0);
	}

	private list(from: number, end: number, depth: number): FbxNode[] {
		if (depth > 64) throw damaged('its parts are nested too deeply');
		const { data, bytes } = this, wide = this.version >= 7500, head = wide ? 25 : 13, out: FbxNode[] = [];
		const word = (at: number) => (wide ? Number(data.getBigUint64(at, true)) : data.getUint32(at, true));
		const step = wide ? 8 : 4;
		for (let at = from; at + head <= end;) {
			const stop = word(at), count = word(at + step), size = word(at + 2 * step), nameSize = bytes[at + 3 * step];
			if (stop === 0) break;
			const values = at + head + nameSize, children = values + size;
			if (stop > end || children > stop || count > size) throw damaged('its parts are longer than the file');
			const node: FbxNode = { name: decoder.decode(bytes.subarray(at + head, values)), values: [], children: [] };
			for (let i = 0, p = values; i < count; i++) p = this.value(p, children, node.values);
			if (children < stop) node.children = this.list(children, stop, depth + 1);
			out.push(node);
			at = stop;
		}
		return out;
	}

	private value(at: number, end: number, into: Value[]): number {
		const { data, bytes } = this;
		const need = (size: number) => {
			if (at + size > end) throw damaged('a value is longer than the part it is in');
		};
		need(1);
		const type = String.fromCharCode(bytes[at++]);
		const take = (size: number, value: () => Value) => {
			need(size);
			into.push(value());
			return at + size;
		};
		switch (type) {
			case 'C': return take(1, () => bytes[at] !== 0 && bytes[at] !== 70);
			case 'Y': return take(2, () => data.getInt16(at, true));
			case 'I': return take(4, () => data.getInt32(at, true));
			case 'F': return take(4, () => data.getFloat32(at, true));
			case 'D': return take(8, () => data.getFloat64(at, true));
			case 'L': return take(8, () => data.getBigInt64(at, true));
			case 'S':
			case 'R': {
				need(4);
				const size = data.getUint32(at, true);
				at += 4;
				return take(size, () => (type === 'S' ? decoder.decode(bytes.subarray(at, at + size)) : bytes.subarray(at, at + size)));
			}
			default: {
				if (!SIZES[type]) throw damaged(`a value has the unknown type "${type.replace(/[^\x20-\x7e]/, '?')}"`);
				need(12);
				const length = data.getUint32(at, true), packed = data.getUint32(at + 4, true) === 1, size = data.getUint32(at + 8, true);
				at += 12;
				return take(size, () => ({ type, length, packed, bytes: bytes.subarray(at, at + size) }));
			}
		}
	}

	/** The numbers of a list, unpacked. */
	numbers(node: FbxNode | undefined): Numbers {
		const value = node?.values[0];
		if (!isPacked(value)) return new Float64Array(0);
		const size = value.length * SIZES[value.type];
		if ((this.left -= size) < 0) throw damaged('its lists are larger than anything a model needs');
		let raw: Uint8Array;
		try {
			raw = value.packed ? inflateSync(value.bytes, { maxOutputLength: Math.max(1, size) }) : value.bytes;
		} catch {
			throw damaged(`the packed list "${node!.name}" cannot be unpacked`);
		}
		if (raw.length < size) throw damaged(`the list "${node!.name}" is shorter than it says`);
		// Typed arrays of wider numbers must start at a multiple of their size.
		const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + size) as ArrayBuffer;
		switch (value.type) {
			case 'd': return new Float64Array(buffer);
			case 'f': return new Float32Array(buffer);
			case 'i': return new Int32Array(buffer);
			case 'l': return new BigInt64Array(buffer);
			default: return new Uint8Array(buffer);
		}
	}
	/** Lists that must not hold 64 bit integers. */
	floats(node: FbxNode | undefined): ArrayLike<number> {
		const list = this.numbers(node);
		return list instanceof BigInt64Array ? Float64Array.from(list, Number) : list;
	}
}

export const child = (node: FbxNode | undefined, name: string) => node?.children.find((c) => c.name === name);
export const childrenOf = (node: FbxNode | undefined, name: string) => node?.children.filter((c) => c.name === name) ?? [];
export const textOf = (value: Value | undefined): string => (typeof value === 'string' ? value : '');
export const numberOf = (value: Value | undefined, fallback = 0): number => (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean' ? Number(value) : fallback);

/** Settings of an object ("Properties70"), with the defaults of its kind behind them. */
export class Props {
	private readonly values = new Map<string, Value[]>();
	constructor(node: FbxNode | undefined, private readonly behind?: Props) {
		for (const p of childrenOf(child(node, 'Properties70'), 'P')) this.values.set(textOf(p.values[0]), p.values.slice(4));
	}
	private find(name: string): Value[] | undefined {
		return this.values.get(name) ?? this.behind?.find(name);
	}
	/** Whether the object itself says it. */
	has(name: string) {
		return this.values.has(name);
	}
	number(name: string, fallback: number): number {
		const value = numberOf(this.find(name)?.[0], fallback);
		return Number.isFinite(value) ? value : fallback;
	}
	vector(name: string, fallback: [number, number, number]): [number, number, number] {
		const value = this.find(name);
		return value && value.length >= 3 ? (fallback.map((f, i) => (Number.isFinite(numberOf(value[i], NaN)) ? numberOf(value[i]) : f)) as [number, number, number]) : fallback;
	}
	text(name: string): string {
		return textOf(this.find(name)?.[0]);
	}
}

export interface FbxObject {
	id: number | bigint;
	kind: string;
	name: string;
	/** "Mesh", "LimbNode", "Skin", ... */
	sort: string;
	node: FbxNode;
	props: Props;
}
export interface Link { object: FbxObject; property: string }

/** Objects and what hangs on what. */
export class FbxScene {
	readonly objects = new Map<number | bigint, FbxObject>();
	readonly settings: Props;
	readonly creator: string;
	private readonly down = new Map<number | bigint, Link[]>();
	private readonly up = new Map<number | bigint, Link[]>();

	constructor(readonly file: FbxFile) {
		const top = (name: string) => file.root.find((node) => node.name === name);
		const templates = new Map<string, Props>();
		for (const type of childrenOf(top('Definitions'), 'ObjectType')) templates.set(textOf(type.values[0]), new Props(child(type, 'PropertyTemplate')));
		this.settings = new Props(top('GlobalSettings'));
		this.creator = `${textOf(top('Creator')?.values[0])} ${textOf(child(top('FBXHeaderExtension'), 'Creator')?.values[0])}`;
		for (const node of top('Objects')?.children ?? []) {
			const id = keyOf(node.values[0]);
			if (id === null) continue;
			this.objects.set(id, { id, kind: node.name, name: textOf(node.values[1]).split('\0')[0], sort: textOf(node.values[2]), node, props: new Props(node, templates.get(node.name)) });
		}
		for (const { values } of childrenOf(top('Connections'), 'C')) {
			const from = this.objects.get(keyOf(values[1])!), to = keyOf(values[2]);
			if (!from || to === null) continue;
			const property = textOf(values[3]);
			this.push(this.down, to, { object: from, property });
			const target = this.objects.get(to);
			if (target) this.push(this.up, from.id, { object: target, property });
		}
	}
	private push(map: Map<number | bigint, Link[]>, key: number | bigint, link: Link) {
		const list = map.get(key);
		if (list) list.push(link);
		else map.set(key, [link]);
	}
	/** What hangs on an object, in the order of the file. */
	under(object: FbxObject, kind?: string, sort?: string): Link[] {
		return (this.down.get(object.id) ?? []).filter((link) => (!kind || link.object.kind === kind) && (!sort || link.object.sort === sort));
	}
	/** What an object hangs on. */
	above(object: FbxObject, kind: string): Link[] {
		return (this.up.get(object.id) ?? []).filter((link) => link.object.kind === kind);
	}
	of(kind: string): FbxObject[] {
		return [...this.objects.values()].filter((object) => object.kind === kind);
	}
}
/** Ids have 64 bits. Most fit into a number, the others stay as they are. */
function keyOf(value: Value | undefined): number | bigint | null {
	if (typeof value === 'number') return value;
	if (typeof value !== 'bigint') return null;
	const small = Number(value);
	return Number.isSafeInteger(small) ? small : value;
}
