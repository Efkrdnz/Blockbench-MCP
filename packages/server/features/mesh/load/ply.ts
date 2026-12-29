import { ToolError } from '@bbmcp/contract';
import type { Beside, SourceMesh } from '../source.ts';
import { Builder, damaged, MAX_TRIANGLES, MAX_VERTICES, plain, toByte, tooBig } from './build.ts';
import { Pictures } from './pictures.ts';
import { Scanner } from './text.ts';
import { Triangulator } from './triangulate.ts';
import { bitsOf, Welder } from './weld.ts';

const KINDS: Record<string, string> = {
	char: 'i1', int8: 'i1', uchar: 'u1', uint8: 'u1', short: 'i2', int16: 'i2', ushort: 'u2', uint16: 'u2',
	int: 'i4', int32: 'i4', uint: 'u4', uint32: 'u4', float: 'f4', float32: 'f4', double: 'f8', float64: 'f8',
};
interface Property { name: string; kind: string; list: string | null }
interface Element { name: string; count: number; properties: Property[] }
type Read = (kind: string) => number;

export async function loadPly(bytes: Uint8Array, beside: Beside, name = 'model'): Promise<SourceMesh> {
	const { style, elements, pictures: written, body } = readHeader(bytes);
	const build = new Builder('ply');
	const pictures = new Pictures(build, beside);
	const image = written[0] ? await pictures.named(written[0]) : null;
	if (written.length > 1) build.note(`The file names ${written.length} pictures; only the first is used.`);
	build.addMaterial({ ...plain('material'), image });
	const object = build.addObject(name);

	const vertex = elements.find((e) => e.name === 'vertex'), face = elements.find((e) => e.name === 'face');
	if (!vertex) throw damaged('it has no list of points');
	if (!face?.count) {
		throw new ToolError('BAD_INPUT', elements.some((e) => e.name === 'tristrips') ? 'The surface is stored as triangle strips, which are not read.' : 'The file is a point cloud: it has points, but no surfaces.', 'Turn it into a mesh with faces first (Blender or MeshLab can do that) and export it as GLB or PLY.');
	}
	if (vertex.count > MAX_VERTICES || face.count > MAX_TRIANGLES) throw tooBig();

	const read = style === 'ascii' ? textReader(bytes, body) : binaryReader(bytes, body, style === 'binary_little_endian');
	for (const element of elements) {
		if (element === vertex) readVertices(vertex, read, build);
		else if (element === face) {
			readFaces(face, read, build, object);
			break;
		} else skip(element, read);
	}
	return build.finish({ up: { axis: 'z', sign: 1, known: false }, front: { axis: 'y', sign: -1, known: false }, unit: null });
}

function readHeader(bytes: Uint8Array) {
	const text = new Scanner(bytes), elements: Element[] = [], pictures: string[] = [];
	let style = '';
	text.line();
	for (; ;) {
		if (text.done || elements.length > 1000) throw damaged('the header of the PLY does not end');
		const line = text.line(), [word, ...rest] = line.split(/\s+/);
		if (word === 'end_header') break;
		if (word === 'format') style = rest[0];
		else if (word === 'comment' && rest[0] === 'TextureFile') pictures.push(line.replace(/^comment\s+TextureFile\s+/, ''));
		else if (word === 'element') {
			const count = Number(rest[1]);
			if (!Number.isInteger(count) || count < 0) throw damaged(`the header gives "${rest[1]}" as the number of "${rest[0]}"`);
			elements.push({ name: rest[0], count, properties: [] });
		} else if (word === 'property' && elements.length) {
			const list = rest[0] === 'list';
			const kinds = (list ? rest.slice(1, 3) : rest.slice(0, 1)).map((kind) => KINDS[kind]);
			if (kinds.some((kind) => !kind)) throw damaged(`the header names an unknown type in "${line.slice(0, 80)}"`);
			elements.at(-1)!.properties.push({ name: rest.at(-1)!, kind: kinds.at(-1)!, list: list ? kinds[0] : null });
		}
	}
	if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(style)) throw damaged(`"${style}" is no kind of PLY`);
	return { style, elements, pictures, body: text.at };
}

function textReader(bytes: Uint8Array, from: number): Read {
	const text = new Scanner(bytes);
	text.at = from;
	return () => {
		text.space();
		if (text.done) throw damaged('it ends in the middle of the data');
		return text.number();
	};
}
function binaryReader(bytes: Uint8Array, from: number, little: boolean): Read {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let at = from;
	return (kind) => {
		const here = at;
		at += kind.charCodeAt(1) - 48;
		if (at > bytes.length) throw damaged('it ends in the middle of the data');
		switch (kind) {
			case 'i1': return data.getInt8(here);
			case 'u1': return data.getUint8(here);
			case 'i2': return data.getInt16(here, little);
			case 'u2': return data.getUint16(here, little);
			case 'i4': return data.getInt32(here, little);
			case 'u4': return data.getUint32(here, little);
			case 'f4': return data.getFloat32(here, little);
			default: return data.getFloat64(here, little);
		}
	};
}
function listLength(property: Property, read: Read): number {
	const n = read(property.list!);
	if (!Number.isInteger(n) || n < 0) throw damaged(`a list "${property.name}" has the length ${n}`);
	return n;
}
function skip(element: Element, read: Read) {
	// Without properties there is nothing to read, whatever the count says.
	if (element.properties.length) for (let i = 0; i < element.count; i++) for (const property of element.properties) skipOne(property, read);
}
function skipOne(property: Property, read: Read) {
	for (let n = property.list ? listLength(property, read) : 1; n > 0; n--) read(property.kind);
}

const COLOR = [/^(diffuse_)?r(ed)?$/, /^(diffuse_)?g(reen)?$/, /^(diffuse_)?b(lue)?$/, /^(diffuse_)?a(lpha)?$/];
const UV = [/^(s|u|texture_u|texture_s)$/, /^(t|v|texture_v|texture_t)$/];
/** Colours come as bytes, as 16 bit numbers or as 0..1. */
const colorByte = (value: number, kind: string) => (kind === 'u1' ? value : kind[0] === 'f' ? toByte(value) : kind === 'u2' ? value / 257 : value);

/** Which property fills which of the wanted slots; -1 for none. */
const slots = (element: Element, wanted: RegExp[]) => element.properties.map((p) => (p.list ? -1 : wanted.findIndex((test) => test.test(p.name))));

function readVertices(element: Element, read: Read, build: Builder) {
	const slot = slots(element, [/^x$/, /^y$/, /^z$/, ...COLOR, ...UV]), { properties } = element;
	if (![0, 1, 2].every((i) => slot.includes(i))) throw damaged('its points have no x, y and z');
	const colored = [3, 4, 5].every((i) => slot.includes(i)), mapped = [7, 8].every((i) => slot.includes(i));
	const values = new Float64Array(9);
	values[6] = 255;
	for (let i = 0; i < element.count; i++) {
		for (let p = 0; p < properties.length; p++) {
			const property = properties[p], to = slot[p];
			if (property.list) skipOne(property, read);
			else {
				const value = read(property.kind);
				if (to >= 0) values[to] = to > 2 && to < 7 ? colorByte(value, property.kind) : value;
			}
		}
		const at = build.vertex(values[0], values[1], values[2]);
		if (colored) build.setColor(at, values[3], values[4], values[5], values[6]);
		if (mapped) build.setUv(at, values[7], 1 - values[8]);
	}
}

function readFaces(element: Element, read: Read, build: Builder, object: number) {
	const { properties } = element, tri = new Triangulator(), weld = new Welder();
	const points = build.vertices, extra: number[] = [];
	const slot = slots(element, COLOR);
	const faceColor = [0, 1, 2].every((i) => slot.includes(i));
	let corners: number[] = [], uv: number[] = [];
	const color = [255, 255, 255, 255];
	/** A corner with its own uv or colour needs a point of its own. */
	const corner = (point: number, u: number, v: number, own: boolean) => {
		if (!own || point >= points) return point;
		const id = weld.find(point, bitsOf(u), bitsOf(v), (color[0] << 24) | (color[1] << 16) | (color[2] << 8) | color[3]);
		if (id < extra.length) return extra[id];
		const { position } = build;
		const at = build.vertex(position[point * 3], position[point * 3 + 1], position[point * 3 + 2]);
		if (faceColor) build.setColor(at, color[0], color[1], color[2], color[3]);
		if (uv.length) build.setUv(at, u, 1 - v);
		extra.push(at);
		return at;
	};
	for (let f = 0; f < element.count; f++) {
		corners = [];
		uv = [];
		for (let p = 0; p < properties.length; p++) {
			const property = properties[p];
			const list = /^vert(ex|ices)_ind(ex|ices)$/.test(property.name) ? corners : property.name === 'texcoord' ? uv : null;
			if (property.list && list) for (let n = listLength(property, read); n > 0; n--) list.push(read(property.kind));
			else if (!property.list && slot[p] >= 0) color[slot[p]] = Math.round(colorByte(read(property.kind), property.kind));
			else skipOne(property, read);
		}
		const n = corners.length, own = faceColor || uv.length >= n * 2;
		if (n < 3) continue;
		if (uv.length < n * 2) uv = [];
		tri.room(n);
		const at = corners.map((point, i) => corner(point >= 0 && point < points ? point : 0xffffffff, uv[i * 2] ?? 0, uv[i * 2 + 1] ?? 0, own));
		const { position } = build;
		for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) tri.corners[i * 3 + k] = position[at[i] * 3 + k];
		for (let t = 0, made = tri.cut(n); t < made; t++) build.triangle(at[tri.out[t * 3]], at[tri.out[t * 3 + 1]], at[tri.out[t * 3 + 2]], 0, object);
	}
	build.tangled(tri.tangled);
}
