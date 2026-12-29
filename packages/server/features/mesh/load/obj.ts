import { ToolError } from '@bbmcp/contract';
import type { Beside, Material, SourceMesh } from '../source.ts';
import { Builder, MAX_VERTICES, plain, tooBig } from './build.ts';
import { readMtl, type MtlMaterial } from './mtl.ts';
import { findBeside, Pictures } from './pictures.ts';
import { Scanner } from './text.ts';
import { Triangulator } from './triangulate.ts';
import { Welder } from './weld.ts';

/** Growing list of numbers, `width` per entry. */
class Table {
	data: Float32Array;
	count = 0;
	constructor(private readonly width: number) {
		this.data = new Float32Array(width * 1024);
	}
	push(a: number, b: number, c = 0, d = 0) {
		const at = this.count++ * this.width;
		if (at === this.data.length) {
			if (this.count > MAX_VERTICES) throw tooBig();
			const next = new Float32Array(this.data.length * 2);
			next.set(this.data);
			this.data = next;
		}
		this.data[at] = a;
		this.data[at + 1] = b;
		if (this.width > 2) this.data[at + 2] = c;
		if (this.width > 3) this.data[at + 3] = d;
	}
}

export async function loadObj(bytes: Uint8Array, beside: Beside, name = 'model'): Promise<SourceMesh> {
	const build = new Builder('obj');
	const library = await readLibraries(bytes, beside, build, name);
	const read = readFaces(bytes, build, library, name);
	const pictures = new Pictures(build, beside);
	for (const [i, wanted] of read.materials.entries()) {
		const material = build.materials[i];
		if (!wanted) continue;
		if (wanted.picture) material.image = await pictures.named(wanted.picture);
		if (material.image !== null) material.color = wanted.tinted;
		if (!wanted.glowPicture) continue;
		material.glowImage = await pictures.named(wanted.glowPicture);
		if (material.glowImage === null && !wanted.glows) material.glow = null;
	}
	return build.finish({ up: { axis: 'y', sign: 1, known: false }, front: { axis: 'z', sign: 1, known: false }, unit: null });
}

async function readLibraries(bytes: Uint8Array, beside: Beside, build: Builder, name: string) {
	const materials = new Map<string, MtlMaterial>();
	const text = new Scanner(bytes), lines: string[] = [];
	// "mtllib" may stand anywhere, but only at the start of a line.
	for (const word = new TextEncoder().encode('mtllib'); !text.done && lines.length < 100; text.nextLine()) {
		text.blanks();
		if (bytes[text.at] !== 109 || !word.every((c, i) => bytes[text.at + i] === c)) continue;
		text.word();
		text.blanks();
		const from = text.at;
		lines.push(text.line());
		text.at = from;
	}
	const missing: string[] = [];
	for (const line of new Set(lines)) {
		// The names may hold blanks, or there may be several.
		const whole = await findBeside(beside, line);
		if (whole) readMtl(whole, materials);
		else for (const part of /\.mtl\s+\S/i.test(line) ? line.split(/(?<=\.mtl)\s+/i) : [line]) {
			const found = await findBeside(beside, part);
			if (found) readMtl(found, materials);
			else missing.push(part);
		}
	}
	if (missing.length || !lines.length) {
		const own = await findBeside(beside, `${name}.mtl`);
		if (own) readMtl(own, materials);
		else if (missing.length) build.note(`The material file ${missing.map((part) => `"${part}"`).join(', ')} is not beside the OBJ, so ${materials.size ? 'some' : 'all'} colours and pictures are missing.`);
	}
	return materials;
}

function readFaces(bytes: Uint8Array, build: Builder, library: Map<string, MtlMaterial>, fallback: string) {
	const text = new Scanner(bytes), points = new Table(3), uvs = new Table(2);
	let colors: Table | null = null, bright = false;
	const tri = new Triangulator(), weld = new Welder();
	const materials: (MtlMaterial | null)[] = [], materialIds = new Map<string, number>(), objectIds = new Map<string, number>();
	let material = -1, object = '', group = '', objectId = -1, curves = false;
	let corner = new Uint32Array(64);

	// Groups are only the parts when the objects are none: many programs write one "o" and then a "g" per part, or the other way round.
	const several = objectNames(bytes);
	const nameNow = () => (several ? object : group || object) || fallback;
	const objectNow = () => {
		if (objectId >= 0) return objectId;
		const label = nameNow();
		return (objectId = objectIds.get(label) ?? objectIds.set(label, build.addObject(label)).get(label)!);
	};
	const use = (label: string) => {
		const known = materialIds.get(label);
		if (known !== undefined) return known;
		const found = library.get(label) ?? null;
		const made: Material = found ? { ...found.material, name: label } : plain(label);
		const id = build.addMaterial(made);
		materials[id] ??= found;
		materialIds.set(label, id);
		if (!found && library.size) build.note(`The material "${label}" is not in the material file.`);
		return id;
	};
	/** `v`, `v/t`, `v//n` or `v/t/n`, counted from 1, or from the end when negative. Returns the vertex. */
	const readCorner = () => {
		const v = text.number();
		let t = 0;
		if (bytes[text.at] === 47) {
			text.at++;
			if (bytes[text.at] !== 47) t = text.number();
			while (text.at < bytes.length && bytes[text.at] > 32) text.at++;
		}
		const point = v < 0 ? points.count + v : v - 1, at = t < 0 ? uvs.count + t : t - 1;
		if (!(point >= 0 && point < points.count)) return 0xffffffff;
		const uv = at >= 0 && at < uvs.count ? at : -1, move = uv < 0 ? null : (materials[material]?.move ?? null);
		const id = weld.find(point, uv, move ? material : -1, 0);
		if (id < build.vertices) return id;
		build.vertex(points.data[point * 3], points.data[point * 3 + 1], points.data[point * 3 + 2]);
		if (uv >= 0) {
			const u = uvs.data[uv * 2], w = uvs.data[uv * 2 + 1];
			if (move) build.setUv(id, u * move[0] + move[2], 1 - (w * move[1] + move[3]));
			else build.setUv(id, u, 1 - w);
		}
		if (colors && point < colors.count) {
			const c = colors.data, f = bright ? 1 : 255;
			build.setColor(id, byte(c[point * 4] * f), byte(c[point * 4 + 1] * f), byte(c[point * 4 + 2] * f), byte(c[point * 4 + 3] * f));
		}
		return id;
	};

	for (; !text.done; text.nextLine()) {
		text.blanks();
		const c = bytes[text.at], next = bytes[text.at + 1], ends = !(next > 32);
		if (c === 118 && ends) { // v
			text.at++;
			const x = text.number(), y = text.number(), z = text.number();
			points.push(x, y, z);
			if (text.lineEnds()) {
				colors?.push(1, 1, 1, 1);
				continue;
			}
			// x y z w, x y z r g b, or x y z r g b a.
			const r = text.number(), g = text.lineEnds() ? NaN : text.number(), b = text.lineEnds() ? NaN : text.number(), a = text.lineEnds() ? 1 : text.number();
			if (Number.isNaN(b)) colors?.push(1, 1, 1, 1);
			else {
				colors ??= new Table(4);
				while (colors.count < points.count - 1) colors.push(1, 1, 1, 1);
				if (Math.max(r, g, b) > 1.001) bright = true;
				colors.push(r, g, b, a);
			}
		} else if (c === 118 && next === 116) { // vt
			text.at += 2;
			const u = text.number();
			uvs.push(u, text.lineEnds() ? 0 : text.number());
		} else if (c === 102 && (ends || (next === 111 && !(bytes[text.at + 2] > 32)))) { // f, in very old files fo
			text.at += ends ? 1 : 2;
			if (material < 0) material = use('material');
			let n = 0;
			while (!text.lineEnds() && bytes[text.at] !== 35) {
				if (n === corner.length) {
					const more = new Uint32Array(n * 2);
					more.set(corner);
					corner = more;
				}
				corner[n++] = readCorner();
			}
			if (n < 3) continue;
			tri.room(n);
			for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) tri.corners[i * 3 + k] = build.position[corner[i] * 3 + k];
			const id = objectNow();
			for (let t = 0, made = tri.cut(n); t < made; t++) build.triangle(corner[tri.out[t * 3]], corner[tri.out[t * 3 + 1]], corner[tri.out[t * 3 + 2]], material, id);
		} else if (c === 111 && ends) { // o
			text.at++;
			object = text.lineEnds() ? '' : lineHere(text);
			group = '';
			objectId = -1;
		} else if (c === 103 && ends) { // g
			text.at++;
			group = text.lineEnds() ? '' : lineHere(text);
			objectId = -1;
		} else if (c === 117) {
			if (text.word() === 'usemtl') material = use(text.lineEnds() ? 'material' : lineHere(text));
		} else if (c === 99 || c === 115) {
			if (/^(cstype|curv2?|surf)$/.test(text.word())) curves = true;
		}
	}
	build.tangled(tri.tangled);
	if (curves) {
		const what = 'The file holds curved surfaces (NURBS), which are not read';
		if (!build.triangles) throw new ToolError('BAD_INPUT', `${what}.`, 'Convert them to a mesh before exporting, best as GLB.');
		build.note(`${what}.`);
	}
	return { materials };
}

const byte = (value: number) => (value > 0 ? Math.min(255, Math.round(value)) : 0);
/** Reads to the end of the line, but stays in it. */
function lineHere(text: Scanner): string {
	const from = text.at, line = text.line();
	text.at = from;
	return line;
}
/** Whether the file has at least two objects (`o`). */
function objectNames(bytes: Uint8Array): boolean {
	const text = new Scanner(bytes);
	let first: string | null = null;
	for (; !text.done; text.nextLine()) {
		text.blanks();
		if (bytes[text.at] !== 111 || bytes[text.at + 1] > 32) continue;
		text.at++;
		const label = lineHere(text);
		if (first !== null && label !== first) return true;
		first = label;
	}
	return false;
}
