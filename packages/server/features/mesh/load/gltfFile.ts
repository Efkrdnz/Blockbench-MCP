import { ToolError } from '@bbmcp/contract';
import type { Beside } from '../source.ts';
import { damaged, MAX_VERTICES, tooBig } from './build.ts';
import { findBeside } from './pictures.ts';

interface Named { name?: string }
export interface TextureInfo { index: number; texCoord?: number; extensions?: { KHR_texture_transform?: { offset?: number[]; rotation?: number; scale?: number[]; texCoord?: number } } }
export interface GltfMaterial extends Named {
	pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: TextureInfo };
	emissiveFactor?: number[];
	emissiveTexture?: TextureInfo;
	alphaMode?: string;
	extensions?: {
		KHR_materials_pbrSpecularGlossiness?: { diffuseFactor?: number[]; diffuseTexture?: TextureInfo };
		KHR_materials_emissive_strength?: { emissiveStrength?: number };
	};
}
export interface Primitive { attributes: Record<string, number>; indices?: number; material?: number; mode?: number; targets?: Record<string, number>[]; extensions?: Record<string, unknown> }
export interface GltfNode extends Named { children?: number[]; mesh?: number; skin?: number; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; weights?: number[]; extensions?: Record<string, unknown> }
export interface Sampler { input: number; output: number; interpolation?: string }
export interface GltfAnimation extends Named { channels: { sampler: number; target: { node?: number; path: string } }[]; samplers: Sampler[] }
interface SparsePart { bufferView: number; byteOffset?: number; componentType: number }
interface Accessor { bufferView?: number; byteOffset?: number; componentType: number; normalized?: boolean; count: number; type: string; sparse?: { count: number; indices: SparsePart; values: SparsePart } }
interface BufferView { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: Record<string, unknown> }
interface GltfImage extends Named { uri?: string; bufferView?: number; mimeType?: string }
export interface Gltf {
	asset?: { version?: string };
	scene?: number;
	scenes?: { nodes?: number[] }[];
	nodes?: GltfNode[];
	meshes?: (Named & { primitives: Primitive[]; weights?: number[] })[];
	materials?: GltfMaterial[];
	textures?: { source?: number; extensions?: Record<string, { source?: number }> }[];
	images?: GltfImage[];
	skins?: { joints: number[]; inverseBindMatrices?: number; skeleton?: number }[];
	animations?: GltfAnimation[];
	accessors?: Accessor[];
	bufferViews?: BufferView[];
	buffers?: { uri?: string; byteLength: number }[];
	extensionsRequired?: string[];
}

export function listOf<T>(value: T[] | undefined): T[] {
	if (!Array.isArray(value)) return [];
	if (value.includes(null as T)) throw damaged('a list in its description has an empty place');
	return value;
}
/** Entry of a list, or a clear refusal. */
export function entry<T>(list: T[] | undefined, index: unknown, what: string): T {
	const found = Array.isArray(list) && Number.isInteger(index) ? list[index as number] : undefined;
	if (!found || typeof found !== 'object') throw damaged(`it refers to ${what} ${String(index).slice(0, 20)}, which does not exist`);
	return found;
}
const whole = (value: unknown, what: string): number => {
	if (value === undefined) return 0;
	if (!Number.isInteger(value) || (value as number) < 0) throw damaged(`${what} is ${String(value).slice(0, 20)}`);
	return value as number;
};

const JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
export async function openGltf(bytes: Uint8Array, beside: Beside): Promise<GltfFile> {
	let text = bytes, bin: Uint8Array | null = null;
	if (bytes[0] === 0x67) {
		const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (bytes.length < 20) throw damaged('it ends in its header');
		if (data.getUint32(4, true) !== 2) throw old();
		text = bytes.subarray(0, 0);
		for (let at = 12; at + 8 <= bytes.length;) {
			const size = data.getUint32(at, true), kind = data.getUint32(at + 4, true);
			if (at + 8 + size > bytes.length) throw damaged(`it should be ${data.getUint32(8, true)} bytes long, but ends after ${bytes.length}`);
			const chunk = bytes.subarray(at + 8, at + 8 + size);
			if (kind === JSON_CHUNK && !text.length) text = chunk;
			else if (kind === BIN_CHUNK) bin ??= chunk;
			at += 8 + size;
		}
	}
	let json: Gltf;
	try {
		json = JSON.parse(new TextDecoder().decode(text));
	} catch {
		throw damaged('its description (JSON) cannot be read');
	}
	if (!json || typeof json !== 'object') throw damaged('its description (JSON) is empty');
	if (/^[01]\./.test(String(json.asset?.version))) throw old();
	const buffers = new Map<number, Uint8Array>();
	for (const [i, buffer] of listOf(json.buffers).entries()) {
		if (buffer?.uri === undefined) {
			if (i === 0 && bin) buffers.set(i, bin);
			continue;
		}
		const found = await readUri(String(buffer.uri), beside);
		if (!found) throw new ToolError('BAD_INPUT', `The model's data file "${shortUri(buffer.uri)}" is not beside it.`, 'Put it into the same folder, or export the model as one GLB file.');
		buffers.set(i, found);
	}
	return new GltfFile(json, buffers);
}
const old = () => new ToolError('BAD_INPUT', 'The file is glTF 1.0, which is not read.', 'Export it again as glTF 2.0 (GLB), e.g. from Blender.');
export const shortUri = (uri: unknown) => (String(uri).startsWith('data:') ? 'inside the file' : String(uri).slice(0, 200));

export async function readUri(uri: string, beside: Beside): Promise<Uint8Array | null> {
	if (uri.startsWith('data:')) {
		const comma = uri.indexOf(',');
		if (comma < 0) return null;
		if (/;base64$/i.test(uri.slice(0, comma))) return new Uint8Array(Buffer.from(uri.slice(comma + 1), 'base64'));
		return new Uint8Array(Buffer.from(unescapeUri(uri.slice(comma + 1)), 'latin1'));
	}
	return (await findBeside(beside, unescapeUri(uri))) ?? findBeside(beside, uri);
}
function unescapeUri(uri: string) {
	try {
		return decodeURIComponent(uri);
	} catch {
		return uri;
	}
}

const WIDTHS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const SIZES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const DIVISORS: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
export interface Numbers { data: Float32Array | Uint32Array; width: number; count: number }

export class GltfFile {
	private readonly known = new Map<string, Numbers>();
	/** Numbers that may still be unpacked. Small files can ask for endless zeros. */
	private left = 4e8;
	constructor(readonly json: Gltf, private readonly buffers: Map<number, Uint8Array>) {}

	view(index: number | undefined): { bytes: Uint8Array; stride: number } {
		const view = entry(this.json.bufferViews, index, 'buffer view');
		if (view.extensions && Object.keys(view.extensions).some((name) => /meshopt/.test(name)) && !this.buffers.has(view.buffer)) throw compressed('meshopt');
		const buffer = this.buffers.get(view.buffer);
		if (!buffer) throw damaged(`its data block ${view.buffer} is missing`);
		const from = whole(view.byteOffset, 'a data offset'), size = whole(view.byteLength, 'a data length');
		if (from + size > buffer.length) throw damaged(`its description speaks of data up to byte ${from + size}, but there are only ${buffer.length}`);
		return { bytes: buffer.subarray(from, from + size), stride: whole(view.byteStride, 'a data stride') };
	}

	/** Real values; whole numbers stay whole unless the file says that they are fractions. */
	numbers(index: number | undefined): Numbers {
		return this.read(index, false);
	}
	/** Indices and joint numbers. */
	integers(index: number | undefined): Numbers & { data: Uint32Array } {
		return this.read(index, true) as Numbers & { data: Uint32Array };
	}
	private read(index: number | undefined, integer: boolean): Numbers {
		const key = `${index} ${integer}`, known = this.known.get(key);
		if (known) return known;
		const a = entry(this.json.accessors, index, 'accessor');
		const width = WIDTHS[a.type], size = SIZES[a.componentType], count = whole(a.count, 'the length of a list');
		if (!width || !size) throw damaged(`a list has the unknown type ${String(a.type).slice(0, 20)} ${String(a.componentType).slice(0, 20)}`);
		if (count > MAX_VERTICES) throw tooBig();
		if ((this.left -= count * width) < 0) throw damaged('its lists are larger than anything a model needs');
		const divide = !integer && a.normalized ? (DIVISORS[a.componentType] ?? 1) : 1;
		let data: Float32Array | Uint32Array;
		if (a.bufferView === undefined) data = integer ? new Uint32Array(count * width) : new Float32Array(count * width);
		else {
			const { bytes, stride } = this.view(a.bufferView);
			data = unpack(bytes, whole(a.byteOffset, 'a data offset'), count, width, a.componentType, stride, integer, divide);
		}
		if (a.sparse) {
			const n = whole(a.sparse.count, 'the length of a list');
			if (n > count) throw damaged('a sparse list replaces more values than there are');
			const { indices, values } = a.sparse;
			const at = unpack(this.view(indices?.bufferView).bytes, whole(indices.byteOffset, 'a data offset'), n, 1, indices.componentType, 0, true, 1);
			const by = unpack(this.view(values?.bufferView).bytes, whole(values.byteOffset, 'a data offset'), n, width, a.componentType, 0, integer, divide);
			for (let i = 0; i < n; i++) if (at[i] < count) for (let k = 0; k < width; k++) data[at[i] * width + k] = by[i * width + k];
		}
		const out = { data, width, count };
		this.known.set(key, out);
		return out;
	}
}
export const compressed = (how: string) => new ToolError('BAD_INPUT', `The model is packed with ${how} compression, which is not read.`, 'Export it without compression (in Blender: glTF export, switch off "Compression"), or unpack it with "gltf-transform copy in.glb out.glb".');

function unpack(bytes: Uint8Array, from: number, count: number, width: number, kind: number, stride: number, integer: boolean, divide: number) {
	const size = SIZES[kind], out = integer ? new Uint32Array(count * width) : new Float32Array(count * width);
	if (!size) throw damaged('a list has an unknown type');
	const step = stride || size * width;
	if (count && from + step * (count - 1) + size * width > bytes.length) throw damaged('a list reaches beyond the end of its data');
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let i = 0, to = 0; i < count; i++) {
		for (let k = 0, at = from + i * step; k < width; k++, at += size) {
			const value = kind === 5126 ? data.getFloat32(at, true) : kind === 5125 ? data.getUint32(at, true) : kind === 5123 ? data.getUint16(at, true)
				: kind === 5121 ? data.getUint8(at) : kind === 5122 ? data.getInt16(at, true) : data.getInt8(at);
			out[to++] = divide === 1 ? value : Math.max(-1, value / divide);
		}
	}
	return out;
}
