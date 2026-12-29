import { deflateSync } from 'node:zlib';
import { ToolError } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { loadFile } from '../load/index.ts';
import { invert, mul } from '../load/matrix.ts';
import { readMap } from '../load/mtl.ts';
import { Triangulator } from '../load/triangulate.ts';
import type { Beside, Mat4, SourceMesh } from '../source.ts';

const utf8 = (text: string) => new TextEncoder().encode(text);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3);
const nothing: Beside = async () => null;
const folder = (files: Record<string, Uint8Array | string>): Beside => async (name) => (typeof files[name] === 'string' ? utf8(files[name]) : (files[name] ?? null));
const load = (name: string, data: Uint8Array | string, files?: Record<string, Uint8Array | string>) => loadFile(name, typeof data === 'string' ? utf8(data) : data, files ? folder(files) : nothing);
const refusal = async (loading: Promise<unknown>) => {
	const error = await loading.then(() => null, (e) => e);
	expect(error).toBeInstanceOf(ToolError);
	expect(error.code).toBe('BAD_INPUT');
	return `${error.message} ${error.next}`;
};
const round = (values: ArrayLike<number>, digits = 3) => Array.from(values, (v) => Number(v.toFixed(digits)) + 0);
/** Corners of each triangle, turned so that the smallest comes first. The winding stays. */
const triangles = (m: SourceMesh, digits = 3) => Array.from({ length: m.index.length / 3 }, (_, t) => {
	const c = [0, 1, 2].map((k) => round(m.position.subarray(m.index[t * 3 + k] * 3, m.index[t * 3 + k] * 3 + 3), digits).join());
	const first = c.indexOf([...c].sort()[0]);
	return [...c.slice(first), ...c.slice(0, first)].join(' ');
});
const point = (m: SourceMesh, vertex: number) => round(m.position.subarray(vertex * 3, vertex * 3 + 3));
/** Six times the volume; positive when the surface looks outwards. */
const volume = (m: SourceMesh) => {
	let sum = 0;
	for (let i = 0; i < m.index.length; i += 3) {
		const [a, b, c] = [0, 1, 2].map((k) => m.position.subarray(m.index[i + k] * 3, m.index[i + k] * 3 + 3));
		sum += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
	}
	return Number(sum.toFixed(3));
};
/** Points of the model at a moment of a clip, as the skin moves them. */
const posed = (m: SourceMesh, seconds: number, clip = 0) => {
	const poses = m.clips[clip].sample(seconds).map((now, i) => mul(now, invert(m.joints[i].rest)!));
	return Array.from({ length: m.position.length / 3 }, (_, v) => {
		const [x, y, z] = m.position.subarray(v * 3, v * 3 + 3), out = [0, 0, 0];
		let held = 0;
		for (let k = v * 4; k < v * 4 + 4; k++) {
			const w = m.skin!.weight[k], q = poses[m.skin!.joint[k]];
			held += w;
			if (w) for (let a = 0; a < 3; a++) out[a] += w * (q[a] * x + q[a + 4] * y + q[a + 8] * z + q[a + 12]);
		}
		return round(held ? out : [x, y, z]);
	});
};
const TETRA = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], TETRA_FACES = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];

// ---------------------------------------------------------------- glTF

/** Collects lists into one data block. */
class Bin {
	accessors: any[] = [];
	views: any[] = [];
	bytes: number[] = [];
	view(data: ArrayBufferView, more = {}) {
		while (this.bytes.length % 4) this.bytes.push(0);
		this.views.push({ buffer: 0, byteOffset: this.bytes.length, byteLength: data.byteLength, ...more });
		this.bytes.push(...new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
		return this.views.length - 1;
	}
	add(data: Float32Array | Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array, type: string, more = {}) {
		const kinds: [any, number][] = [[Int8Array, 5120], [Uint8Array, 5121], [Int16Array, 5122], [Uint16Array, 5123], [Uint32Array, 5125], [Float32Array, 5126]];
		const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]!;
		this.accessors.push({ bufferView: this.view(data), componentType: kinds.find(([k]) => data instanceof k)![1], count: data.length / width, type, ...more });
		return this.accessors.length - 1;
	}
	floats = (list: number[], type: string) => this.add(Float32Array.from(list), type);
}
const jsonOf = (json: any, bin: Bin, uri?: string) => ({ asset: { version: '2.0' }, accessors: bin.accessors, bufferViews: bin.views, buffers: [{ byteLength: bin.bytes.length, ...(uri && { uri }) }], ...json });
function glb(json: any, bin: Bin): Uint8Array {
	const text = Buffer.from(JSON.stringify(jsonOf(json, bin))), a = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]), b = Buffer.alloc(Math.ceil(bin.bytes.length / 4) * 4);
	b.set(bin.bytes);
	const head = Buffer.alloc(20), mid = Buffer.alloc(8);
	head.write('glTF');
	head.writeUInt32LE(2, 4);
	head.writeUInt32LE(28 + a.length + b.length, 8);
	head.writeUInt32LE(a.length, 12);
	head.write('JSON', 16);
	mid.writeUInt32LE(b.length, 0);
	mid.write('BIN\0', 4);
	return new Uint8Array(Buffer.concat([head, a, mid, b]));
}
/** A tetrahedron as mesh 0, with whatever else belongs to it. */
function tetra(rest: any = {}, attributes: (bin: Bin) => Record<string, number> = () => ({}), primitive: any = {}) {
	const bin = new Bin();
	const position = bin.floats(TETRA, 'VEC3'), indices = bin.add(Uint16Array.from(TETRA_FACES), 'SCALAR');
	const more = attributes(bin);
	const json = { nodes: [{ mesh: 0, name: 'body' }], meshes: [{ name: 'tetra', primitives: [{ attributes: { POSITION: position, ...more }, indices, ...primitive }] }], ...(typeof rest === 'function' ? rest(bin) : rest) };
	return glb(json, bin);
}

describe('glTF', () => {
	test('places nodes by matrices and by parts; what they mirror still looks outwards', async () => {
		const m = await load('a.glb', tetra({
			nodes: [
				{ name: 'root', matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1], children: [1, 2] },
				{ name: 'moved', mesh: 0, translation: [1, 2, 3], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 1, 1] },
				{ name: 'mirrored', mesh: 0, scale: [-1, 1, 1] },
			],
		}));
		expect(m).toMatchObject({ format: 'glb', unit: 1, up: { axis: 'y', sign: 1, known: true }, front: { axis: 'z', sign: 1, known: false }, joints: [], skin: null, clips: [], notes: [], uv: null, color: null });
		expect(m.objects).toEqual([{ name: 'moved' }, { name: 'mirrored' }]);
		// By hand: stretched, turned from x to y and shifted by the node, then turned again and shifted by 10 by the root.
		expect([0, 1, 2, 3].map((v) => point(m, v))).toEqual([[8, 1, 3], [8, 0, 3], [6, 1, 3], [8, 1, 4]]);
		const parts = [0, 1].map((o) => ({ ...m, index: m.index.filter((_, i) => m.object[Math.floor(i / 3)] === o) }));
		expect(parts.map(volume)).toEqual([2, 1]);
	});

	test('whole and packed numbers, sparse changes, strides, strips and fans', async () => {
		const bin = new Bin();
		const half = bin.add(Int16Array.from([0, 0, 0, 0, 32767, 0, 0, 0, 0, 32767, 0, 0, 32767, 32767, 0, 0]), 'VEC3', { normalized: true, count: 4 });
		bin.views[bin.accessors[half].bufferView].byteStride = 8;
		const at = bin.view(Uint8Array.of(3)), by = bin.view(Int16Array.of(32767, 32767, -32767));
		bin.accessors[half].sparse = { count: 1, indices: { bufferView: at, componentType: 5121 }, values: { bufferView: by } };
		const strip = await load('a.glb', glb({ meshes: [{ primitives: [{ attributes: { POSITION: half }, mode: 5 }, { attributes: { POSITION: half }, mode: 1 }] }], nodes: [{ mesh: 0, scale: [2, 2, 2] }] }, bin));
		expect(triangles(strip)).toEqual(['0,0,0 2,0,0 0,2,0', '0,2,0 2,0,0 2,2,-2']);
		expect(strip.objects).toEqual([{ name: 'object_1' }]);
		const flat = new Bin(), square = flat.floats([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 'VEC3'), order = flat.add(Uint8Array.of(0, 1, 2, 3), 'SCALAR');
		const fan = await load('a.glb', glb({ meshes: [{ primitives: [{ attributes: { POSITION: square }, indices: order, mode: 6 }] }], nodes: [{ mesh: 0 }] }, flat));
		expect(triangles(fan)).toEqual(['0,0,0 1,0,0 1,1,0', '0,0,0 1,1,0 0,1,0']);
	});

	test('colours come out as a screen shows them; texture transforms and the second uv set are applied', async () => {
		const file = tetra((bin: Bin) => ({
			images: [{ name: 'skin', mimeType: 'image/png', bufferView: bin.view(PNG) }, { name: 'unused', mimeType: 'image/png', bufferView: bin.view(PNG) }],
			textures: [{ source: 0 }, { source: 1 }],
			materials: [
				{ name: 'unused', pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
				{
					name: 'leaf', alphaMode: 'MASK', emissiveFactor: [0.1, 0, 0], extensions: { KHR_materials_emissive_strength: { emissiveStrength: 5 } },
					pbrMetallicRoughness: { baseColorFactor: [0.5, 0, 1, 0.5], baseColorTexture: { index: 0, texCoord: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0.25], rotation: Math.PI / 2, scale: [2, 1], texCoord: 1 } } } },
				},
			],
		}), (bin) => ({
			TEXCOORD_0: bin.floats([9, 9, 9, 9, 9, 9, 9, 9], 'VEC2'),
			TEXCOORD_1: bin.add(Uint8Array.from([0, 0, 255, 0, 0, 255, 255, 255]), 'VEC2', { normalized: true }),
			COLOR_0: bin.add(Uint16Array.from([65535, 0, 32768, 65535, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'VEC4', { normalized: true }),
		}), { material: 1 });
		const m = await load('a.glb', file);
		expect(m.materials).toEqual([{ name: 'leaf', color: [188, 0, 255, 128], image: 0, glow: [188, 0, 0], glowImage: null, cutout: true }]);
		expect(m.images).toEqual([{ name: 'skin', mime: 'image/png', bytes: PNG }]);
		expect([...m.color!.subarray(0, 8)]).toEqual([255, 0, 188, 255, 0, 0, 0, 0]);
		// Rotation as the extension defines it: u' = s·c·u + s·v + offset, v' = -s·u + c·v + offset.
		expect([0, 1, 2, 3].map((v) => round(m.uv!.subarray(v * 2, v * 2 + 2)))).toEqual([[0.5, 0.25], [1.5, 0.25], [0.5, -1.75], [1.5, -1.75]]);
	});

	test('solid materials ignore alpha; the older gloss materials give their colour', async () => {
		const m = await load('a.glb', tetra({ materials: [{ pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 0.2] }, extensions: { KHR_materials_pbrSpecularGlossiness: { diffuseFactor: [1, 0.2140411, 0, 0.3] } } }] }, (bin) => ({ COLOR_0: bin.floats(Array(16).fill(0.5), 'VEC4') }), { material: 0 }));
		expect(m.materials[0]).toMatchObject({ name: 'material_0', color: [255, 127, 0, 255], cutout: false });
		expect([...m.color!.subarray(0, 4)]).toEqual([188, 188, 188, 255]);
	});

	test('a .gltf finds its data and pictures inside and beside it, and says what is missing', async () => {
		const bin = new Bin(), position = bin.floats(TETRA, 'VEC3');
		const json = (uri: string, image: string) => JSON.stringify(jsonOf({ nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: position }, material: 0 }] }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }], textures: [{ source: 0 }], images: [{ uri: image }] }, bin, uri));
		const data = Uint8Array.from(bin.bytes), beside = { 'my model.bin': data, 'textures/a b.png': PNG };
		const outside = await load('x.gltf', json('my%20model.bin', 'textures/a%20b.png'), beside);
		expect(outside).toMatchObject({ format: 'gltf', images: [{ name: 'a%20b.png', mime: 'image/png' }], notes: [] });
		const inside = await load('x.gltf', json(`data:application/octet-stream;base64,${Buffer.from(data).toString('base64')}`, `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`));
		expect(inside.images[0].bytes).toEqual(PNG);
		const lost = await load('x.gltf', json('my%20model.bin', 'gone.png'), beside);
		expect(lost.materials[0].image).toBeNull();
		expect(lost.notes.join()).toContain('"gone.png" is not beside the file');
		expect(await refusal(load('x.gltf', json('my%20model.bin', 'gone.png')))).toContain('"my%20model.bin" is not beside it');
	});

	const turnX = [Math.SQRT1_2, 0, 0, Math.SQRT1_2], backX = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
	/**
	 * A stick bound in a space where z is up, under a node that stands it up, as many converters write it. The hip rests
	 * at 0, the head at 1 on the stick. `hip` is the pose the file was saved in.
	 */
	const stick = (hip: any, animation: (bin: Bin) => any, nodes: any[] = [], meshes: any[] = []) => {
		const bin = new Bin();
		const position = bin.floats([0, 0, 0, 0.1, 0, 1, 0, 0, 2, 0, 0.1, 1], 'VEC3'), indices = bin.add(Uint8Array.of(0, 1, 2, 0, 2, 3), 'SCALAR');
		const joints = bin.add(Uint8Array.from([1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]), 'VEC4'), weights = bin.floats([1, 0, 0, 0, 0.5, 0.5, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0], 'VEC4');
		// Inverse bind matrices: head one up, hip at the origin.
		const inverse = bin.floats([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'MAT4');
		return glb({
			nodes: [{ name: 'Z_UP', rotation: backX, children: [1, 3] }, { name: 'hip', children: [2], ...hip }, { name: 'head', translation: [0, 0, 1], children: nodes.map((_, i) => i + 4) }, { name: 'skin', mesh: 0, skin: 0, translation: [50, 0, 0] }, ...nodes],
			scenes: [{ nodes: [0] }], scene: 0,
			meshes: [{ primitives: [{ attributes: { POSITION: position, JOINTS_0: joints, WEIGHTS_0: weights }, indices }] }, ...meshes.map((make) => make(bin))],
			skins: [{ joints: [2, 1], inverseBindMatrices: inverse }],
			animations: [animation(bin)],
		}, bin);
	};
	const headTurns = (bin: Bin) => ({ name: 'nod', channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }], samplers: [{ input: bin.floats([2, 3], 'SCALAR'), output: bin.floats([0, 0, 0, 1, ...turnX], 'VEC4') }] });

	test('skins stand in their bind pose in the scene, joints and clips in the same space', async () => {
		const m = await load('a.glb', stick({}, headTurns));
		expect([0, 1, 2, 3].map((v) => point(m, v))).toEqual([[0, 0, 0], [0.1, 1, 0], [0, 2, 0], [0, 1, -0.1]]);
		expect(m.joints.map(({ name, parent }) => [name, parent])).toEqual([['hip', -1], ['head', 0]]);
		expect(round(m.joints[1].rest.subarray(12, 15))).toEqual([0, 1, 0]);
		expect([...m.skin!.joint.subarray(0, 1), ...m.skin!.weight.subarray(4, 12)]).toEqual([0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]);
		// The clip starts at its first key.
		expect(m.clips.map(({ name, length }) => [name, length])).toEqual([['nod', 1]]);
		expect(posed(m, 0)).toEqual([0, 1, 2, 3].map((v) => point(m, v)));
		expect(posed(m, 1)[2]).toEqual([0, 1, 1]);
		expect(posed(m, 0.5)[2]).toEqual([0, 1.707, 0.707]);
		expect(posed(m, 99)).toEqual(posed(m, 1));
	});

	test('a file saved in the middle of a movement is still read in its bind pose', async () => {
		const m = await load('a.glb', stick({ rotation: [Math.sin(Math.PI / 12), 0, 0, Math.cos(Math.PI / 12)], translation: [0, 0, 5] }, headTurns));
		expect(point(m, 2)).toEqual([0, 2, 0]);
		expect(posed(m, 0)[2]).toEqual([0, 6.732, 1]);
	});

	test('things hanging on a joint follow it', async () => {
		const hat = (bin: Bin) => ({ primitives: [{ attributes: { POSITION: bin.floats([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3') } }] });
		const m = await load('a.glb', stick({}, headTurns, [{ name: 'hat', mesh: 1, translation: [0, 0, 1] }], [hat]));
		expect(m.objects.map((o) => o.name)).toEqual(['skin', 'hat']);
		const top = m.index[m.object.indexOf(1) * 3];
		expect(point(m, top)).toEqual([0, 2, 0]);
		expect([m.skin!.joint[top * 4], m.skin!.weight[top * 4]]).toEqual([1, 1]);
		expect(posed(m, 1)[top]).toEqual([0, 1, 1]);
	});

	test('nodes that move without a skin become joints; steps, curves and still tracks', async () => {
		const m = await load('a.glb', tetra((bin: Bin) => ({
			nodes: [{ name: 'door', children: [1], scale: [0, 0, 0] }, { mesh: 0, name: 'leaf', translation: [1, 0, 0] }, { mesh: 0, name: 'wall' }],
			animations: [
				{ name: 'open', channels: [['translation', 0, 0], ['scale', 1, 0], ['translation', 2, 2]].map(([path, sampler, node]) => ({ sampler, target: { node, path } })), samplers: [
					{ input: bin.floats([0, 1], 'SCALAR'), interpolation: 'CUBICSPLINE', output: bin.floats([0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0], 'VEC3') },
					{ input: bin.floats([0, 0.5], 'SCALAR'), interpolation: 'STEP', output: bin.floats([1, 1, 1, 2, 2, 2], 'VEC3') },
					{ input: bin.floats([0, 1], 'SCALAR'), output: bin.floats([0, 0, 0, 0, 0, 0], 'VEC3') },
				] },
				{ name: 'smile', channels: [{ sampler: 0, target: { node: 1, path: 'weights' } }], samplers: [] },
			],
		})));
		expect(m.joints.map((j) => j.name)).toEqual(['door']);
		expect(m.clips.map((c) => c.name)).toEqual(['open']);
		expect(m.notes.join()).toContain('blend shapes');
		// Rests at full size, although the file says size zero.
		const first = m.index[m.object.indexOf(m.objects.findIndex((o) => o.name === 'leaf')) * 3];
		expect(point(m, first)).toEqual([1, 0, 0]);
		// Hermite at 0.25: 0.140625 · 4 + 0.15625, then the leaf 1 further on.
		expect(posed(m, 0.25)[first]).toEqual([1.719, 0, 0]);
		expect(posed(m, 0.5)[first]).toEqual([3, 0, 0]);
		const wall = m.index[m.object.indexOf(m.objects.findIndex((o) => o.name === 'wall')) * 3];
		expect(m.skin!.weight[wall * 4]).toBe(0);
	});

	test('refuses what it cannot read, in words that help', async () => {
		expect(await refusal(load('a.glb', tetra({ extensionsRequired: ['KHR_draco_mesh_compression'] })))).toContain('Draco');
		expect(await refusal(load('a.glb', tetra({ extensionsRequired: ['EXT_meshopt_compression'] })))).toContain('meshopt');
		expect(await refusal(load('a.gltf', JSON.stringify({ asset: { version: '1.0' } })))).toContain('glTF 1.0');
		expect(await refusal(load('a.glb', tetra({ nodes: [{ mesh: 0, children: [1] }, { children: [0] }] })))).toContain('circle');
		expect(await refusal(load('a.glb', tetra({ nodes: [{ mesh: 7 }] })))).toContain('mesh 7');
		expect(await refusal(load('a.glb', tetra({ accessors: [{ componentType: 5126, count: 1e9, type: 'VEC3' }, { componentType: 5125, count: 3, type: 'SCALAR' }] })))).toContain('million');
		expect(await refusal(load('a.gltf', JSON.stringify({ asset: { version: '2.0' }, nodes: [] })))).toContain('no surfaces');
		const ktx = await load('a.glb', tetra({ extensionsRequired: ['KHR_texture_basisu'], images: [{ uri: 'a.ktx2' }], textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] }, undefined, { material: 0 }));
		expect(ktx.materials[0].image).toBeNull();
		expect(ktx.notes.join()).toContain('KTX2');
	});
});

// ---------------------------------------------------------------- OBJ

describe('OBJ', () => {
	test('faces of any kind, negative numbers, joined lines, objects and materials', async () => {
		const mtl = ['newmtl skin', 'Kd 0.8 0.8 0.8', 'map_Kd -s 2 1 -o 0.5 0 -clamp on C:\\art\\my skin.png', 'newmtl glass', 'Kd 1 0.5 0', 'd 0.5', 'Ke 0 0 1', 'newmtl unused', 'map_Kd gone.png'].join('\r\n');
		const m = await load('box.obj', [
			'# made by hand', 'mtllib box colours.mtl', 'o Left', 'v 0 0 0', 'v 1 0 0', 'v 1e0 1.0 0', 'v 0 1 -0', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1', 'usemtl skin',
			'f 1/1/1 2/2/1 \\', ' 3/3/1 4/4/1', 'o Right', 'usemtl glass', 'v 0 0 1 1.0', 'f -5//1 -4//-1 -1//1', 'f 1 2 5 # the same again', 'l 1 2', 'f 1 2',
		].join('\r\n'), { 'box colours.mtl': mtl, 'my skin.png': PNG });
		expect(triangles(m)).toEqual(['0,0,0 1,0,0 1,1,0', '0,0,0 1,1,0 0,1,0', '0,0,0 1,0,0 0,0,1', '0,0,0 1,0,0 0,0,1']);
		expect(m).toMatchObject({ format: 'obj', unit: null, up: { axis: 'y', sign: 1, known: false }, notes: [], objects: [{ name: 'Left' }, { name: 'Right' }], images: [{ name: 'my skin.png', mime: 'image/png' }] });
		expect(m.materials).toEqual([
			{ name: 'skin', color: [255, 255, 255, 255], image: 0, glow: null, glowImage: null, cutout: false },
			{ name: 'glass', color: [255, 128, 0, 128], image: null, glow: [0, 0, 255], glowImage: null, cutout: false },
		]);
		// v counts from the bottom in the file; the map is doubled and shifted.
		expect(round(m.uv!.subarray(0, 8))).toEqual([0.5, 1, 2.5, 1, 2.5, 0, 0.5, 0]);
	});

	test('a missing material file or picture is a note, unknown materials keep their names', async () => {
		const text = 'mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl stone\nf 1 2 3\ng door\nusemtl wood\nf 1 2 3';
		const bare = await load('a.obj', text);
		expect(bare.materials.map((x) => x.name)).toEqual(['stone', 'wood']);
		expect(bare.objects).toEqual([{ name: 'a' }, { name: 'door' }]);
		expect(bare.notes.join()).toContain('"a.mtl" is not beside the OBJ');
		const half = await load('a.obj', text, { 'a.mtl': 'newmtl stone\nKd 0.5 0.5 0.5\nmap_Ke lamp.png' });
		expect(half.materials[0]).toMatchObject({ color: [128, 128, 128, 255], glow: null, glowImage: null });
		expect(half.notes).toHaveLength(2);
	});

	test('vertex colours, and light colours from Blender', async () => {
		const m = await load('a.obj', 'v 0 0 0 1 0 0\nv 1 0 0 0 0.5 0\nv 0 1 0 0 0 1\nmtllib a.mtl\nusemtl a\nf 1 2 3', { 'a.mtl': '# Blender 5.3.1 MTL File\nnewmtl a\nKd 0.5 0.5 0.5' });
		expect([...m.color!]).toEqual([255, 0, 0, 255, 0, 128, 0, 255, 0, 0, 255, 255]);
		expect(m.materials[0].color).toEqual([188, 188, 188, 255]);
	});

	test('options of a map', () => {
		expect(readMap('-blendu off -bm 0.5 -o 1 2 3 textures/a b.png')).toEqual({ path: 'textures/a b.png', move: [1, 1, 1, 2] });
		expect(readMap('-s 1 1 1 12.png')).toEqual({ path: '12.png', move: null });
		expect(readMap('-mm 0 1 -imfchan r a.png').path).toBe('a.png');
	});

	test('concave polygons are cut without covering what is outside', async () => {
		// A U shape: a fan from the first corner would cover the gap.
		const u = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]];
		for (const turn of [0, 3, 5]) {
			const corners = [...u.slice(turn), ...u.slice(0, turn)];
			const m = await load('u.obj', `${corners.map(([x, y]) => `v ${x} 0 ${-y}`).join('\n')}\nf ${corners.map((_, i) => i + 1).join(' ')}`);
			const areas = Array.from({ length: m.index.length / 3 }, (_, t) => {
				const [a, b, c] = [0, 1, 2].map((k) => m.position.subarray(m.index[t * 3 + k] * 3, m.index[t * 3 + k] * 3 + 3));
				return ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])) / 2;
			});
			expect(areas).toHaveLength(6);
			expect(Math.min(...areas)).toBeGreaterThan(0);
			expect(areas.reduce((a, b) => a + b)).toBeCloseTo(7);
		}
	});

	test('a tangled polygon with very many corners does not hang', () => {
		const tri = new Triangulator(), n = 60_000;
		tri.room(n);
		for (let i = 0; i < n; i++) tri.corners.set([Math.sin(i * 1.7) * (i % 7), Math.cos(i * 2.3) * (i % 5), 0], i * 3);
		const start = performance.now();
		expect(tri.cut(n)).toBe(n - 2);
		expect(tri.tangled).toBe(1);
		expect(performance.now() - start).toBeLessThan(10_000);
	});
});

// ---------------------------------------------------------------- STL

const stl = (faces: number[][], header = '') => {
	const out = Buffer.alloc(84 + faces.length * 50);
	out.write(header);
	out.writeUInt32LE(faces.length, 80);
	faces.forEach((face, f) => face.forEach((v, i) => out.writeFloatLE(v, 84 + f * 50 + 12 + i * 4)));
	return new Uint8Array(out);
};
const SOUP = [0, 1, 2, 3].map((t) => TETRA_FACES.slice(t * 3, t * 3 + 3).flatMap((v) => TETRA.slice(v * 3, v * 3 + 3)));

describe('STL', () => {
	test('binary, also when it starts with "solid", with equal points joined', async () => {
		const m = await load('part.stl', stl(SOUP, 'solid made by some CAD program'));
		expect(m).toMatchObject({ format: 'stl', up: { axis: 'z', sign: 1, known: false }, front: { axis: 'y', sign: -1, known: false }, objects: [{ name: 'part' }] });
		expect([m.position.length / 3, m.index.length / 3, volume(m)]).toEqual([4, 4, 1]);
	});
	test('text, with several bodies', async () => {
		const body = (name: string, faces: number[][]) => `solid ${name}\n${faces.map((f) => `facet normal 0 0 0\n  outer loop\n${[0, 3, 6].map((i) => `    vertex ${f[i]} ${f[i + 1].toExponential(3)} ${f[i + 2]}`).join('\n')}\n  endloop\nendfacet`).join('\n')}\nendsolid ${name}\n`;
		const m = await load('x.stl', body('left arm', SOUP.slice(0, 2)) + body('right', SOUP.slice(2)));
		expect(m.objects).toEqual([{ name: 'left arm' }, { name: 'right' }]);
		expect([m.position.length / 3, volume(m)]).toEqual([4, 1]);
	});
	test('a file that was cut off is refused', async () => {
		expect(await refusal(load('part.stl', stl(SOUP).subarray(0, 200)))).toContain('should have 4 triangles, but ends after 2');
	});
});

// ---------------------------------------------------------------- PLY

describe('PLY', () => {
	const head = (style: string, more = '') => `ply\nformat ${style} 1.0\ncomment TextureFile skin.png\nelement vertex 4\nproperty float x\nproperty double y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n${more}element extra 2\nproperty list uchar short things\nproperty int one\nelement face 2\nproperty uchar flags\nproperty list ushort int vertex_indices\nend_header\n`;
	const points = [[0, 0, 0, 255, 0, 0], [1, 0, 0, 0, 255, 0], [1, 1, 0, 0, 0, 255], [0, 1, 0, 9, 9, 9]], faces = [[0, 1, 2, 3], [0, 2, 1]];
	const check = (m: SourceMesh) => {
		expect(triangles(m)).toEqual(['0,0,0 1,0,0 1,1,0', '0,0,0 1,1,0 0,1,0', '0,0,0 1,1,0 1,0,0']);
		expect([...m.color!]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 9, 9, 255]);
		expect(m).toMatchObject({ format: 'ply', up: { axis: 'z', known: false }, materials: [{ image: 0 }] });
	};
	test('text and both byte orders', async () => {
		const files = { 'skin.png': PNG };
		check(await load('a.ply', `${head('ascii')}${points.map((p) => p.join(' ')).join('\n')}\n2 5 6 1\n0 2\n${faces.map((f) => `7 ${f.length} ${f.join(' ')}`).join('\n')}\n`, files));
		for (const little of [true, false]) {
			const out: Buffer[] = [Buffer.from(head(little ? 'binary_little_endian' : 'binary_big_endian'))];
			const put = (size: number, how: (view: DataView) => void) => {
				const data = new DataView(new ArrayBuffer(size));
				how(data);
				out.push(Buffer.from(data.buffer));
			};
			for (const [x, y, z, ...rgb] of points) put(19, (d) => {
				d.setFloat32(0, x, little);
				d.setFloat64(4, y, little);
				d.setFloat32(12, z, little);
				rgb.forEach((v, i) => d.setUint8(16 + i, v));
			});
			put(9, (d) => d.setUint8(0, 2));
			put(5, () => {});
			for (const f of faces) put(3 + f.length * 4, (d) => {
				d.setUint16(1, f.length, little);
				f.forEach((v, i) => d.setInt32(3 + i * 4, v, little));
			});
			check(await load('a.ply', new Uint8Array(Buffer.concat(out)), files));
		}
	});
	test('uv per point and per corner, colours as fractions and per face', async () => {
		const point = 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n';
		const perPoint = await load('a.ply', `${point}property float s\nproperty float t\nproperty float red\nproperty float green\nproperty float blue\nelement face 1\nproperty list uchar int vertex_index\nend_header\n0 0 0 0 0 1 0.5 0\n1 0 0 1 0 0 0 0\n0 1 0 0 1 0 0 0\n3 0 1 2`);
		expect([...perPoint.uv!]).toEqual([0, 1, 1, 1, 0, 0]);
		expect([...perPoint.color!.subarray(0, 4)]).toEqual([255, 128, 0, 255]);
		const perCorner = await load('a.ply', `${point}element face 2\nproperty list uchar int vertex_indices\nproperty list uchar float texcoord\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2 6 0 0 1 0 0 1 255 0 0\n3 0 2 1 6 0.5 0.5 0 1 1 0 0 255 0`);
		expect(perCorner.position.length / 3).toBe(6);
		const at = perCorner.index[3];
		expect([...perCorner.uv!.subarray(at * 2, at * 2 + 2), ...perCorner.color!.subarray(at * 4, at * 4 + 4)]).toEqual([0.5, 0.5, 0, 255, 0, 255]);
	});
	test('point clouds are refused, points that do not exist are left out', async () => {
		const text = (faces: string, n: number) => `ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face ${n}\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n${faces}`;
		expect(await refusal(load('a.ply', text('', 0)))).toContain('point cloud');
		expect((await load('a.ply', text('3 0 1 2\n3 0 1 9\n3 0 1 -1', 3))).notes).toEqual(['2 triangles pointed to corners that do not exist and were left out.']);
		expect(await refusal(load('a.ply', text('3 0 1', 1)))).toContain('ends in the middle');
	});
});

// ---------------------------------------------------------------- FBX

/** A node of an FBX file: name, values, children. Values: numbers with a type letter in front, texts, bytes. */
type V = [type: string, value: any] | string | Uint8Array;
type N = [name: string, values: V[], children?: N[]];
function fbx(nodes: N[], { version = 7400, packed = false } = {}): Uint8Array {
	const wide = version >= 7500, encoder = new TextEncoder();
	const pack = (kind: string, value: any): Buffer => {
		const sizes: Record<string, number> = { Y: 2, I: 4, F: 4, D: 8, L: 8 }, b = Buffer.alloc(sizes[kind.toUpperCase()] ?? 1);
		if (kind === 'Y') b.writeInt16LE(value);
		else if (/i/i.test(kind)) b.writeInt32LE(value);
		else if (/f/i.test(kind)) b.writeFloatLE(value);
		else if (/d/i.test(kind)) b.writeDoubleLE(value);
		else if (/l/i.test(kind)) b.writeBigInt64LE(BigInt(value));
		else b[0] = Number(value);
		return b;
	};
	const value = (v: V): Buffer => {
		if (typeof v === 'string' || v instanceof Uint8Array) {
			const bytes = typeof v === 'string' ? encoder.encode(v) : v;
			return Buffer.concat([Buffer.from(typeof v === 'string' ? 'S' : 'R'), pack('I', bytes.length), bytes]);
		}
		const [kind, data] = v;
		if (kind === kind.toUpperCase()) return Buffer.concat([Buffer.from(kind), pack(kind, data)]);
		const raw = Buffer.concat(Array.from(data as number[], (x) => pack(kind, x))), body = packed ? deflateSync(raw) : raw;
		return Buffer.concat([Buffer.from(kind), pack('I', data.length), pack('I', packed ? 1 : 0), pack('I', body.length), body]);
	};
	const word = (n: number) => (wide ? pack('L', n) : pack('I', n));
	const node = ([name, values, children]: N, at: number): Buffer => {
		const props = Buffer.concat(values.map(value)), title = Buffer.from(name);
		let end = at + (wide ? 25 : 13) + title.length + props.length;
		const inner: Buffer[] = [];
		for (const c of children ?? []) end += inner[inner.push(node(c, end)) - 1].length;
		if (children) end += inner[inner.push(Buffer.alloc(wide ? 25 : 13)) - 1].length;
		return Buffer.concat([word(end), word(values.length), word(props.length), Buffer.from([title.length]), title, props, ...inner]);
	};
	const head = Buffer.concat([Buffer.from('Kaydara FBX Binary  \0\x1a\0', 'latin1'), pack('I', version)]);
	const out: Uint8Array[] = [head];
	let at = head.length;
	for (const n of nodes) at += out[out.push(node(n, at)) - 1].length;
	return new Uint8Array(Buffer.concat([...out, Buffer.alloc((wide ? 25 : 13) + 160)]));
}
const props = (values: Record<string, number | string | number[]>): N => ['Properties70', [], Object.entries(values).map(([key, v]): N => {
	const kind = Array.isArray(v) ? ['Vector3D', 'Vector'] : typeof v === 'string' ? ['KString', ''] : /Active/.test(key) ? ['bool', ''] : /Order|Type$/.test(key) ? ['enum', ''] : /Axis/.test(key) ? ['int', 'Integer'] : ['double', 'Number'];
	const type = kind[0] === 'double' || Array.isArray(v) ? 'D' : 'I';
	return ['P', [key, ...kind, '', ...(typeof v === 'string' ? [v] : [v].flat().map((x): V => [type, x]))]];
})];
const object = (kind: string, id: number, name: string, sort: string, children: N[]): N => [kind, [['L', id], `${name}\0\x01${kind}`, sort], children];
const scene = (objects: N[], links: [number, number, string?][], settings: Record<string, any> = { UpAxis: 1, UpAxisSign: 1, FrontAxis: 2, FrontAxisSign: 1, CoordAxis: 0, CoordAxisSign: 1, UnitScaleFactor: 1 }): N[] => [
	['GlobalSettings', [], [props(settings)]], ['Objects', [], objects], ['Connections', [], links.map(([from, to, by]) => ['C', [by ? 'OP' : 'OO', ['L', from], ['L', to], ...(by ? [by] : [])]])],
];
const mesh = (id: number, points: number[], polygons: number[][], more: N[] = []): N => object('Geometry', id, 'Mesh', 'Mesh', [['Vertices', [['d', points]]], ['PolygonVertexIndex', [['i', polygons.flatMap((p) => p.map((v, i) => (i === p.length - 1 ? -v - 1 : v)))]]], ...more]);

const layer = (kind: string, how: string, lists: N[], reference = 'IndexToDirect'): N => [`LayerElement${kind}`, [['I', 0]], [['Name', ['']], ['MappingInformationType', [how]], ['ReferenceInformationType', [reference]], ...lists]];
const FACES = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];

describe('FBX', () => {
	/** Points of an object. */
	const points = (m: SourceMesh, name: string, digits = 3) => {
		const o = m.objects.findIndex((x) => x.name === name), out = new Set<string>();
		m.index.forEach((v, i) => m.object[Math.floor(i / 3)] === o && out.add(round(m.position.subarray(v * 3, v * 3 + 3), digits).join()));
		return [...out].sort();
	};

	test('pivots, offsets, turning orders and geometric transforms, for narrow and wide files', async () => {
		const a = { RotationActive: 1, 'Lcl Translation': [1, 2, 3], 'Lcl Rotation': [20, 30, 40], 'Lcl Scaling': [2, 2, 2], PreRotation: [10, -20, 30], PostRotation: [5, 15, -25], RotationOrder: 4, RotationPivot: [1, 0, 0.5], RotationOffset: [0.2, 0.3, 0.4], ScalingPivot: [0, 1, 0], ScalingOffset: [0.1, 0, -0.1] };
		// Without RotationActive the first turn and the order do not count.
		const b = { 'Lcl Translation': [0, 1, 0], 'Lcl Rotation': [15, 25, 35], PreRotation: [90, 0, 0], RotationOrder: 2, 'Lcl Scaling': [2, 2, -2], GeometricTranslation: [0.5, 0, 0], GeometricRotation: [0, 0, 90], GeometricScaling: [1, 1, 2] };
		const nodes = scene([mesh(10, TETRA, FACES), object('Model', 1, 'A', 'Null', [props(a)]), object('Model', 2, 'B', 'Mesh', [props(b)]), object('Model', 3, 'C', 'Mesh', [props(a)])], [[1, 0], [2, 1], [3, 0], [10, 2], [10, 3]]);
		for (const options of [{ version: 7400 }, { version: 7700, packed: true }]) {
			const m = await load('a.fbx', fbx(nodes, options));
			// The same file, opened in Blender 5.3.
			expect(points(m, 'C', 2)).toEqual(['1.09,1.74,3.11', '3.04,1.98,2.73', '3.04,3.66,3.81', '3.49,0.93,4.37']);
			expect(points(m, 'B', 2)).toEqual(['-0.11,3.31,3.43', '-1.54,3.78,-4.43', '-3.23,0.83,3.84', '2.29,0.17,2.8']);
			expect(volume(m)).toBeGreaterThan(0);
			expect(m).toMatchObject({ format: 'fbx', unit: 0.01, up: { axis: 'y', sign: 1, known: true }, front: { axis: 'z', sign: 1, known: true } });
		}
	});

	test('three ways to pass on the scale of a parent', async () => {
		const child = (id: number, inherit: number) => object('Model', id, `i${inherit}`, 'Mesh', [props({ InheritType: inherit, 'Lcl Rotation': [90, 0, 0] })]);
		const m = await load('a.fbx', fbx(scene([mesh(10, TETRA, FACES), object('Model', 1, 'A', 'Null', [props({ 'Lcl Scaling': [1, 1, 3] })]), child(2, 0), child(3, 1), child(4, 2)], [[1, 0], [2, 1], [3, 1], [4, 1], [10, 2], [10, 3], [10, 4]])));
		expect(points(m, 'i0')).toEqual(['0,-3,0', '0,0,0', '0,0,1', '1,0,0']);
		expect(points(m, 'i1')).toEqual(['0,-1,0', '0,0,0', '0,0,3', '1,0,0']);
		expect(points(m, 'i2')).toEqual(['0,-1,0', '0,0,0', '0,0,1', '1,0,0']);
	});

	test('uv, colours, materials per polygon, pictures inside and beside, axes and units', async () => {
		const quad = mesh(10, [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0], [[0, 1, 2, 3], [1, 4, 2]], [
			layer('UV', 'ByPolygonVertex', [['UV', [['d', [0, 0, 1, 0, 1, 1, 0, 1]]]], ['UVIndex', [['i', [0, 1, 2, 3, 0, 1, 2]]]]]),
			layer('Color', 'ByVertice', [['Colors', [['d', [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 0.5, 0, 0, 0, 1]]]]], 'Direct'),
			layer('Material', 'ByPolygon', [['Materials', [['i', [1, 0]]]]]),
		]);
		const nodes = scene([
			quad, object('Model', 1, 'Wand', 'Mesh', []),
			object('Material', 20, 'Holz', '', [props({ DiffuseColor: [1, 0.5, 0], Opacity: 0.5 })]), object('Material', 21, 'Haut', '', [props({ DiffuseColor: [0, 0, 0], EmissiveColor: [0, 0, 1], EmissiveFactor: 0.5 })]),
			object('Texture', 30, 'skin', '', [['RelativeFilename', ['..\\tex\\skin.png']]]), object('Video', 31, 'skin', 'Clip', [['Content', [PNG]]]),
			object('Texture', 32, 'wood', '', [['FileName', ['C:\\art\\wood.png']], ['RelativeFilename', ['']]]),
		], [[1, 0], [10, 1], [20, 1], [21, 1], [30, 21, 'DiffuseColor'], [31, 30], [32, 20, 'DiffuseColor'], [32, 20, 'TransparentColor']], { UpAxis: 2, UpAxisSign: 1, FrontAxis: 1, FrontAxisSign: -1, UnitScaleFactor: 2.54 });
		const m = await load('haus.fbx', fbx(nodes), { 'haus.fbm/wood.png': PNG });
		expect(m).toMatchObject({ unit: 0.0254, up: { axis: 'z', sign: 1, known: true }, front: { axis: 'y', sign: -1, known: true }, notes: [] });
		expect(m.materials).toEqual([
			{ name: 'Holz', color: [255, 255, 255, 128], image: 0, glow: null, glowImage: null, cutout: true },
			{ name: 'Haut', color: [255, 255, 255, 255], image: 1, glow: [0, 0, 128], glowImage: null, cutout: false },
		]);
		expect(m.images.map((x) => [x.name, x.mime])).toEqual([['wood.png', 'image/png'], ['skin.png', 'image/png']]);
		expect([...m.material].map((i) => m.materials[i].name)).toEqual(['Haut', 'Haut', 'Holz']);
		expect(round(m.uv!.subarray(0, 8))).toEqual([0, 1, 1, 1, 1, 0, 0, 0]);
		expect([...m.color!.subarray(0, 16)]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]);
		const plain = await load('haus.fbx', fbx(nodes));
		expect(plain.materials.find((x) => x.name === 'Holz')).toMatchObject({ color: [255, 128, 0, 128], image: null });
		expect(plain.notes.join()).toContain('"wood.png" is not beside the file');
	});

	const TICKS = 46186158000;
	const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
	const cluster = (id: number, held: number[], weights: number[], link: number[], back: number[]) => object('Deformer', id, '', 'Cluster', [['Indexes', [['i', held]]], ['Weights', [['d', weights]]], ['Transform', [['d', back]]], ['TransformLink', [['d', link]]]]);
	const curve = (id: number, times: number[], values: number[], flags: number, slopes = [0, 0]) => object('AnimationCurve', id, '', '', [['KeyTime', [['l', times.map((t) => Math.round(t * TICKS))]]], ['KeyValueFloat', [['f', values]]], ['KeyAttrFlags', [['i', [flags]]]], ['KeyAttrDataFloat', [['f', [...slopes, 0, 0]]]], ['KeyAttrRefCount', [['i', [times.length]]]]]);
	/** Two joints, one above the other; the scene is saved with the upper one bent, and the mesh node moved away. */
	const rig = (flags = 4, slopes?: number[]) => scene([
		mesh(10, [0, 0, 0, 0.1, 1, 0, 0, 2, 0], [[0, 1, 2]]), object('Model', 1, 'body', 'Mesh', [props({ 'Lcl Translation': [9, 9, 9] })]),
		object('Model', 2, 'root', 'LimbNode', []), object('Model', 3, 'hip', 'LimbNode', []), object('Model', 4, 'head', 'LimbNode', [props({ 'Lcl Translation': [0, 1, 0], 'Lcl Rotation': [0, 0, 45] })]),
		object('Deformer', 40, '', 'Skin', []), cluster(41, [0, 1], [1, 0.5], at(0, 0, 0), at(0, 0, 0)), cluster(42, [1, 2], [0.5, 1], at(0, 1, 0), at(0, -1, 0)),
		object('AnimationStack', 50, 'nod', '', []), object('AnimationLayer', 51, 'base', '', []), object('AnimationCurveNode', 52, 'R', '', [props({ 'd|X': 0, 'd|Y': 0, 'd|Z': 0 })]), curve(53, [1, 2], [0, 90], flags, slopes),
	], [[1, 0], [10, 1], [2, 0], [3, 2], [4, 3], [40, 10], [41, 40], [42, 40], [3, 41], [4, 42], [51, 50], [52, 51], [52, 4, 'Lcl Rotation'], [53, 52, 'd|Z']]);

	test('skins rest where they were bound, whatever pose the scene was saved in; clips move them', async () => {
		const m = await load('a.fbx', fbx(rig()));
		expect([0, 1, 2].map((v) => point(m, v))).toEqual([[0, 0, 0], [0.1, 1, 0], [0, 2, 0]]);
		expect(m.joints.map(({ name, parent, rest }) => [name, parent, rest[13]])).toEqual([['root', -1, 0], ['hip', 0, 0], ['head', 1, 1]]);
		expect([...m.skin!.weight.subarray(4, 6)]).toEqual([0.5, 0.5]);
		expect(m.clips.map(({ name, length }) => [name, length])).toEqual([['nod', 1]]);
		expect(posed(m, 0)[2]).toEqual([0, 2, 0]);
		expect(posed(m, 1)[2]).toEqual([-1, 1, 0]);
		expect(posed(m, 0.5)[2]).toEqual([-0.707, 1.707, 0]);
	});
	test('curves that hold or ease', async () => {
		expect(posed(await load('a.fbx', fbx(rig(2))), 0.9)[2]).toEqual([0, 2, 0]);
		// Flat at both ends: at a third of the time 7/27 of the way.
		const angle = (90 * 7 * Math.PI) / 27 / 180;
		expect(posed(await load('a.fbx', fbx(rig(8 | 0x400))), 1 / 3)[2]).toEqual(round([-Math.sin(angle), 1 + Math.cos(angle), 0]));
	});
	test('old and text files are refused with a way out', async () => {
		expect(await refusal(load('a.fbx', fbx([], { version: 6100 })))).toContain('version 6.1');
		expect(await refusal(load('a.fbx', '; FBX 7.4.0 project file\n'))).toContain('text (ASCII)');
		expect(await refusal(load('a.fbx', 'hello there'))).toContain('damaged');
	});
});

// ---------------------------------------------------------------- all kinds

test('the content decides what a file is, not its name', async () => {
	expect((await load('model.obj', stl(SOUP))).format).toBe('stl');
	expect((await load('model.stl', tetra())).format).toBe('glb');
	expect((await load('model', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')).format).toBe('obj');
	expect(await refusal(load('a.blend', 'BLENDER-v300'))).toContain('Blender project');
	expect(await refusal(load('a.zip', 'PK\x03\x04'))).toContain('Unpack');
	expect(await refusal(load('a.usdz', 'PK\x03\x04'))).toContain('USD');
	expect(await refusal(load('a.dae', '<?xml version="1.0"?><COLLADA>'))).toContain('Collada');
	expect(await refusal(load('a.max', 'whatever'))).toContain('GLB');
	expect(await refusal(load('a.xyz', 'whatever'))).toContain('.xyz');
	expect(await refusal(load('a.glb', ''))).toContain('empty');
});

test('points without a valid position and triangles without surface are dropped', async () => {
	const m = await load('a.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv nan 0 0\nv 1e999 0 0\nv 5 5 5\nf 1 2 3\nf 1 2 4\nf 1 2 5\nf 1 1 2\nf 1 2 77');
	expect([m.index.length, m.position.length]).toEqual([3, 9]);
	expect(m.notes.join(' ')).toMatch(/2 corner points had no valid position.*1 triangle pointed to corners that do not exist/);
});

test('damaged files give a clear refusal or a model, never anything else', async () => {
	const samples: Record<string, Uint8Array> = {
		'a.glb': tetra((bin: Bin) => ({ skins: [{ joints: [0] }], nodes: [{ mesh: 0, skin: 0 }], animations: [{ channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }], samplers: [{ input: bin.floats([0, 1], 'SCALAR'), output: bin.floats([0, 0, 0, 1, 1, 1], 'VEC3') }] }] })),
		'a.stl': stl(SOUP),
		'a.ply': utf8('ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar uchar vertex_indices\nend_header\n' + '\0'.repeat(36) + '\x03\x00\x01\x02'),
		'a.obj': utf8('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'),
		'a.fbx': fbx(scene([mesh(10, TETRA, FACES, [layer('UV', 'ByPolygonVertex', [['UV', [['d', [0, 0, 1, 1]]]], ['UVIndex', [['i', [0, 1, 0, 1]]]]])]), object('Model', 1, 'A', 'Mesh', [props({ 'Lcl Rotation': [1, 2, 3] })])], [[1, 0], [10, 1]]), { packed: true }),
	};
	let seed = 7;
	const random = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
	for (const [name, good] of Object.entries(samples)) {
		for (let i = 0; i < 600; i++) {
			const bad = i % 3 ? good.slice() : good.slice(0, random(good.length));
			if (i % 3) for (let k = 0; k <= i % 5; k++) bad[random(bad.length)] = [0, 255, random(256)][random(3)];
			const error = await loadFile(name, bad, nothing).then(() => null, (e) => e);
			if (error) expect(error, `${name} ${i}`).toBeInstanceOf(ToolError);
		}
	}
}, 60_000);
