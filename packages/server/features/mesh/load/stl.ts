import type { Beside, SourceMesh } from '../source.ts';
import { Builder, count, damaged, plain, tooBig, MAX_TRIANGLES } from './build.ts';
import { Scanner } from './text.ts';
import { bitsOf, Welder } from './weld.ts';

const HEAD = 84, FACET = 50;
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const startsSolid = (bytes: Uint8Array) => /^\s*solid\b/i.test(String.fromCharCode(...bytes.subarray(0, 32)));

/** Many binary files start with "solid" too, so the length decides first. */
function isText(bytes: Uint8Array): boolean {
	if (bytes.length >= HEAD && HEAD + view(bytes).getUint32(80, true) * FACET === bytes.length) return false;
	return startsSolid(bytes) && !bytes.subarray(0, 512).includes(0);
}
export const looksLikeStl = (bytes: Uint8Array) => isText(bytes) || (bytes.length > HEAD && HEAD + view(bytes).getUint32(80, true) * FACET === bytes.length);

export async function loadStl(bytes: Uint8Array, _beside: Beside, name = 'model'): Promise<SourceMesh> {
	const build = new Builder('stl');
	build.addMaterial(plain('material'));
	const weld = new Welder();
	const corner = (x: number, y: number, z: number) => {
		const id = weld.find(bitsOf(x), bitsOf(y), bitsOf(z), 0);
		return id === build.vertices ? build.vertex(x, y, z) : id;
	};
	if (isText(bytes)) readText(bytes, build, corner, name);
	else readBinary(bytes, build, corner, name);
	return build.finish({ up: { axis: 'z', sign: 1, known: false }, front: { axis: 'y', sign: -1, known: false }, unit: null });
}

type Corner = (x: number, y: number, z: number) => number;

function readBinary(bytes: Uint8Array, build: Builder, corner: Corner, name: string) {
	if (bytes.length < HEAD) throw damaged('it is too short for an STL');
	const data = view(bytes), triangles = data.getUint32(80, true), held = Math.floor((bytes.length - HEAD) / FACET);
	if (triangles > held) throw damaged(`it should have ${triangles} triangles, but ends after ${held}`);
	if (triangles > MAX_TRIANGLES) throw tooBig();
	const object = build.addObject(name);
	const at3 = (at: number) => corner(data.getFloat32(at, true), data.getFloat32(at + 4, true), data.getFloat32(at + 8, true));
	for (let t = 0, at = HEAD + 12; t < triangles; t++, at += FACET) build.triangle(at3(at), at3(at + 12), at3(at + 24), 0, object);
}

function readText(bytes: Uint8Array, build: Builder, corner: Corner, name: string) {
	const text = new Scanner(bytes);
	const objects = new Map<string, number>();
	const objectOf = (label: string) => objects.get(label) ?? objects.set(label, build.addObject(label)).get(label)!;
	let object = -1, broken = 0;
	const loop: number[] = [];
	const close = () => {
		// A facet has three corners, but some programs write whole convex polygons.
		if (loop.length >= 3) for (let i = 2; i < loop.length; i++) build.triangle(loop[0], loop[i - 1], loop[i], 0, object < 0 ? (object = objectOf(name)) : object);
		else if (loop.length) broken++;
		loop.length = 0;
	};
	for (text.space(); !text.done; text.space()) {
		const word = text.word().toLowerCase();
		if (word === 'vertex') loop.push(corner(text.number(), text.number(), text.number()));
		else if (word === 'endloop' || word === 'endfacet' || word === 'facet') close();
		else if (word === 'solid') object = objectOf(text.line() || name);
	}
	close();
	if (broken) build.note(`${count(broken, 'facet')} had fewer than three corners and were left out.`);
}
