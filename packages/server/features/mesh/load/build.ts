import { ToolError } from '@bbmcp/contract';
import type { Joint, Mat4, Material, Picture, SourceMesh } from '../source.ts';
import { det } from './matrix.ts';
import { leaning } from './rig.ts';

export const MAX_TRIANGLES = 5_000_000;
export const MAX_VERTICES = 3 * MAX_TRIANGLES;
const LAST = 0xffff;

export const damaged = (what: string) => new ToolError('BAD_INPUT', `The file is damaged: ${what}.`, 'Export or download it again.');
export const tooBig = () => new ToolError('BAD_INPUT', `The model has more than ${MAX_TRIANGLES / 1e6} million triangles.`, 'Reduce it first, e.g. with the Decimate modifier in Blender. A Minecraft model needs only the rough form.');
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function grown<T extends Float32Array | Uint32Array | Uint16Array | Uint8Array>(old: T, size: number): T {
	const next = new (old.constructor as new (size: number) => T)(size);
	next.set(old);
	return next;
}

export const plain = (name: string): Material => ({ name, color: [255, 255, 255, 255], image: null, glow: null, glowImage: null, cutout: false });

/** Collects vertices and triangles in growing typed arrays; `finish` throws out what cannot be used. */
export class Builder {
	vertices = 0;
	triangles = 0;
	position = new Float32Array(3 * 1024);
	private uv: Float32Array | null = null;
	private color: Uint8Array | null = null;
	private joint: Uint16Array | null = null;
	private weight: Float32Array | null = null;
	private index = new Uint32Array(3 * 1024);
	private material = new Uint16Array(1024);
	private object = new Uint16Array(1024);
	readonly materials: Material[] = [];
	readonly images: Picture[] = [];
	readonly objects: { name: string }[] = [];
	readonly notes: string[] = [];
	private overflow = false;

	constructor(private readonly format: SourceMesh['format']) {}

	note(text: string) {
		if (!this.notes.includes(text)) this.notes.push(text);
	}
	/** Number of a new material or object. After 65536 the last one takes everything. */
	addMaterial(material: Material): number {
		return this.add(this.materials, material);
	}
	addObject(name: string): number {
		return this.add(this.objects, { name: name || `object_${this.objects.length + 1}` });
	}
	private add<T>(list: T[], item: T) {
		if (list.length <= LAST) return list.push(item) - 1;
		this.overflow = true;
		return LAST;
	}

	vertex(x: number, y: number, z: number): number {
		const at = this.vertices * 3;
		if (at === this.position.length) this.moreVertices();
		this.position[at] = x;
		this.position[at + 1] = y;
		this.position[at + 2] = z;
		return this.vertices++;
	}
	private moreVertices() {
		if (this.vertices >= MAX_VERTICES) throw tooBig();
		const room = Math.min(this.vertices * 2, MAX_VERTICES);
		this.position = grown(this.position, room * 3);
		if (this.uv) this.uv = grown(this.uv, room * 2);
		if (this.color) this.color = grown(this.color, room * 4).fill(255, this.color.length);
		if (this.joint) this.joint = grown(this.joint, room * 4);
		if (this.weight) this.weight = grown(this.weight, room * 4);
	}
	/** 0,0 is the top left. */
	setUv(vertex: number, u: number, v: number) {
		this.uv ??= new Float32Array((this.position.length / 3) * 2);
		this.uv[vertex * 2] = u;
		this.uv[vertex * 2 + 1] = v;
	}
	setColor(vertex: number, r: number, g: number, b: number, a: number) {
		this.color ??= new Uint8Array((this.position.length / 3) * 4).fill(255);
		this.color[vertex * 4] = r;
		this.color[vertex * 4 + 1] = g;
		this.color[vertex * 4 + 2] = b;
		this.color[vertex * 4 + 3] = a;
	}
	/** Keeps the four strongest. Weights are brought to a sum of 1 at the end. */
	hold(vertex: number, joint: number, weight: number) {
		if (!(weight > 0 && weight < Infinity)) return;
		this.joint ??= new Uint16Array((this.position.length / 3) * 4);
		this.weight ??= new Float32Array((this.position.length / 3) * 4);
		let weakest = vertex * 4;
		for (let i = weakest; i < vertex * 4 + 4; i++) {
			if (this.weight[i] > 0 && this.joint[i] === joint) return void (this.weight[i] += weight);
			if (this.weight[i] < this.weight[weakest]) weakest = i;
		}
		if (weight <= this.weight[weakest]) return;
		this.joint[weakest] = joint;
		this.weight[weakest] = weight;
	}
	triangle(a: number, b: number, c: number, material: number, object: number) {
		if (this.triangles === this.material.length) {
			if (this.triangles >= MAX_TRIANGLES) throw tooBig();
			const room = Math.min(this.triangles * 2, MAX_TRIANGLES);
			this.index = grown(this.index, room * 3);
			this.material = grown(this.material, room);
			this.object = grown(this.object, room);
		}
		const at = this.triangles * 3;
		this.index[at] = a;
		this.index[at + 1] = b;
		this.index[at + 2] = c;
		this.material[this.triangles] = material;
		this.object[this.triangles++] = object;
	}
	/** Moves vertices from `first` on. */
	move(first: number, matrix: Mat4) {
		const p = this.position, m = matrix;
		for (let i = first * 3; i < this.vertices * 3; i += 3) {
			const x = p[i], y = p[i + 1], z = p[i + 2];
			p[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
			p[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
			p[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
		}
	}
	/** Turns triangles from `first` on, when `matrix` mirrored them. */
	unmirror(first: number, matrix: Mat4) {
		if (det(matrix) >= 0) return;
		for (let i = first * 3; i < this.triangles * 3; i += 3) {
			const b = this.index[i + 1];
			this.index[i + 1] = this.index[i + 2];
			this.index[i + 2] = b;
		}
	}
	tangled(polygons: number) {
		if (polygons) this.note(`${count(polygons, 'polygon')} cross themselves or have too many corners and were cut into triangles roughly.`);
	}

	finish(rest: Pick<SourceMesh, 'up' | 'front' | 'unit'> & { joints?: Joint[]; clips?: SourceMesh['clips'] }): SourceMesh {
		const { index, position, vertices } = this;
		const bad = new Uint8Array(vertices);
		let notNumbers = 0, badIndex = 0, kept = 0;
		for (let i = 0; i < vertices; i++) {
			// Anything beyond 1e30 is noise too, and squares of it overflow.
			if (Math.abs(position[i * 3]) < 1e30 && Math.abs(position[i * 3 + 1]) < 1e30 && Math.abs(position[i * 3 + 2]) < 1e30) continue;
			bad[i] = 1;
			notNumbers++;
		}
		const place = new Int32Array(vertices).fill(-1);
		const materials = new Int32Array(this.materials.length).fill(-1), objects = new Int32Array(this.objects.length).fill(-1);
		for (let t = 0; t < this.triangles; t++) {
			const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
			if (a >= vertices || b >= vertices || c >= vertices) {
				badIndex++;
				continue;
			}
			// Strips and lazy exporters are full of triangles without any surface.
			if (bad[a] || bad[b] || bad[c] || a === b || b === c || a === c) continue;
			place[a] = place[b] = place[c] = 0;
			index[kept * 3] = a;
			index[kept * 3 + 1] = b;
			index[kept * 3 + 2] = c;
			materials[(this.material[kept] = this.material[t])] = 0;
			objects[(this.object[kept++] = this.object[t])] = 0;
		}
		if (notNumbers) this.note(`${count(notNumbers, 'corner point')} had no valid position; the triangles there were left out.`);
		if (badIndex) this.note(`${count(badIndex, 'triangle')} pointed to corners that do not exist and were left out.`);
		if (this.overflow) this.note('The file has more than 65536 objects or materials; the rest was put into the last one.');
		if (!kept) throw new ToolError('BAD_INPUT', 'The file holds no surfaces that could be read.', this.notes.length ? `Reading it gave: ${this.notes.join(' ')}` : 'Export the model as a mesh with faces, best as GLB.');

		// Only what triangles use stays: stray points would spoil every measurement.
		let used = 0;
		for (let i = 0; i < vertices; i++) if (place[i] === 0) place[i] = used++;
		const pick = <T extends Float32Array | Uint16Array | Uint8Array>(from: T, width: number): T => {
			const out = new (from.constructor as new (size: number) => T)(used * width);
			for (let i = 0; i < vertices; i++) {
				if (place[i] < 0) continue;
				for (let k = 0, to = place[i] * width, at = i * width; k < width; k++) out[to + k] = from[at + k];
			}
			return out;
		};
		const outIndex = new Uint32Array(kept * 3);
		for (let i = 0; i < kept * 3; i++) outIndex[i] = place[index[i]];
		const outMaterial = this.material.slice(0, kept), outObject = this.object.slice(0, kept);
		const newMaterials = this.materials.filter((_, i) => materials[i] === 0), newObjects = this.objects.filter((_, i) => objects[i] === 0);
		for (let i = 0, n = 0; i < materials.length; i++) if (materials[i] === 0) materials[i] = n++;
		for (let i = 0, n = 0; i < objects.length; i++) if (objects[i] === 0) objects[i] = n++;
		for (let t = 0; t < kept; t++) {
			outMaterial[t] = materials[outMaterial[t]];
			outObject[t] = objects[outObject[t]];
		}
		const uv = this.uv && pick(this.uv, 2);
		if (uv) for (let i = 0; i < uv.length; i++) if (!Number.isFinite(uv[i])) uv[i] = 0;
		const joints = rest.joints ?? [];
		let skin: SourceMesh['skin'] = null;
		if (joints.length && this.joint && this.weight) {
			skin = { joint: pick(this.joint, 4), weight: pick(this.weight, 4) };
			const w = skin.weight;
			for (let i = 0; i < w.length; i += 4) {
				const sum = w[i] + w[i + 1] + w[i + 2] + w[i + 3];
				if (sum > 0) for (let k = i; k < i + 4; k++) w[k] /= sum;
			}
		}
		const lean = leaning(joints, rest.clips ?? [], rest.up.axis);
		if (lean) this.note(`At rest the model lies turned by about ${lean} degrees; every clip stands it up differently. The upright one is most likely that of the clips.`);
		return {
			format: this.format,
			position: pick(position, 3),
			index: outIndex,
			uv,
			color: this.color && pick(this.color, 4),
			material: outMaterial,
			object: outObject,
			...this.usedImages(newMaterials),
			objects: newObjects,
			joints,
			skin,
			clips: rest.clips ?? [],
			up: rest.up,
			front: rest.front,
			unit: rest.unit,
			notes: this.notes,
		};
	}
	private usedImages(materials: Material[]) {
		const images: Picture[] = [], seen = new Map<number, number>();
		const move = (from: number | null) => {
			if (from === null) return null;
			if (!seen.has(from)) seen.set(from, images.push(this.images[from]) - 1);
			return seen.get(from)!;
		};
		return { materials: materials.map((m) => ({ ...m, image: move(m.image), glowImage: move(m.glowImage) })), images };
	}
}

/** Colour value 0..1 as it is stored for light, to the 0..255 of a picture. */
export function toSrgb(linear: number): number {
	const v = linear <= 0 || Number.isNaN(linear) ? 0 : linear >= 1 ? 1 : linear;
	return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
}
export const toByte = (value: number) => (value > 0 ? Math.min(255, Math.round(value * 255)) : 0);
