import type { Beside, Mat4, SourceMesh } from '../source.ts';
import { Builder, damaged, toByte, toSrgb } from './build.ts';
import { compressed, entry, listOf, openGltf, type GltfFile, type Primitive } from './gltfFile.ts';
import { Looks, type Look } from './gltfLook.ts';
import { localOf, movedNodes, readClips } from './gltfMotion.ts';
import { identity, invert, mul } from './matrix.ts';
import { makeRig, orderOf, type PlacedSkin, type Skin, type Tree } from './rig.ts';

const HARMLESS = /^(KHR_materials_|KHR_mesh_quantization|KHR_texture_transform|KHR_texture_basisu|EXT_texture_webp|KHR_lights_punctual|KHR_animation_pointer|KHR_xmp)/;

export async function loadGltf(bytes: Uint8Array, beside: Beside): Promise<SourceMesh> {
	const file = await openGltf(bytes, beside), { json } = file;
	const build = new Builder(bytes[0] === 0x67 ? 'glb' : 'gltf');
	const required = listOf(json.extensionsRequired).map(String);
	if (required.includes('KHR_draco_mesh_compression')) throw compressed('Draco');
	if (required.some((name) => /meshopt/.test(name))) throw compressed('meshopt');
	const strange = required.filter((name) => !HARMLESS.test(name));
	if (strange.length) build.note(`The file relies on ${strange.join(', ')}, which is not read; something may be missing.`);

	const moved = movedNodes(file), nodes = listOf(json.nodes);
	const locals = nodes.map((node, i) => localOf(entry(nodes, i, 'node'), moved.has(i)));
	const tree = readTree(file, locals), seen = visible(file, tree);
	const meshes = seen.filter((i) => nodes[i].mesh !== undefined);
	const skins = readSkins(file, tree, new Set(meshes.map((i) => nodes[i].skin)));
	const rigid = meshes.filter((i) => nodes[i].skin === undefined);
	const rig = makeRig(tree, skins, moved, new Set(rigid));
	const looks = new Looks(file, build, beside);
	const append = new Appender(file, build);
	for (const i of meshes) {
		const node = nodes[i], mesh = entry(json.meshes, node.mesh, 'mesh');
		const object = build.addObject(String(node.name || mesh.name || ''));
		if (node.extensions?.EXT_mesh_gpu_instancing) build.note(`"${tree.names[i]}" is repeated many times by instancing; only one is read.`);
		const skin = node.skin === undefined ? null : (rig.skins[node.skin] ?? null), { matrix, joint } = rig.place(i);
		for (const primitive of listOf(mesh.primitives)) {
			if ((primitive.mode ?? 4) < 4) continue; // points and lines
			const look = await looks.of(primitive.material);
			append.primitive(primitive, look, object, skin, matrix, joint, node.weights ?? mesh.weights);
		}
	}
	const clips = rig.joints.length ? readClips(file, tree, locals, rig, build) : [];
	return build.finish({ joints: rig.joints, clips, up: { axis: 'y', sign: 1, known: true }, front: { axis: 'z', sign: 1, known: false }, unit: 1 });
}

function readTree({ json }: GltfFile, locals: Mat4[]): Tree {
	const nodes = listOf(json.nodes), parents = new Int32Array(nodes.length).fill(-1);
	nodes.forEach((node, i) => {
		for (const child of listOf(node.children)) {
			entry(nodes, child, 'node');
			if (parents[child] >= 0 || child === i) throw damaged(`its node ${child} hangs in two places`);
			parents[child] = i;
		}
	});
	const order = orderOf(parents);
	if (!order) throw damaged('its nodes hang on each other in a circle');
	const world: Mat4[] = [];
	for (const node of order) world[node] = parents[node] < 0 ? locals[node] : mul(world[parents[node]], locals[node]);
	return { names: nodes.map((node, i) => String(node.name || `node_${i}`)), parents, order, world };
}
/** Nodes of the scene the file shows, in order. */
function visible({ json }: GltfFile, tree: Tree): number[] {
	const scene = listOf(json.scenes)[json.scene ?? 0];
	if (!scene) return tree.order;
	const roots = new Set(listOf(scene.nodes)), shown = new Uint8Array(tree.names.length);
	return tree.order.filter((node) => (shown[node] = roots.has(node) || shown[tree.parents[node]] ? 1 : 0));
}

function readSkins(file: GltfFile, tree: Tree, used: Set<number | undefined>): Skin[] {
	const nodes = listOf(file.json.nodes);
	return listOf(file.json.skins).map((skin, s) => {
		const joints = used.has(s) ? listOf(skin?.joints) : [];
		for (const joint of joints) entry(nodes, joint, 'node');
		const inverse = skin.inverseBindMatrices === undefined ? null : file.numbers(skin.inverseBindMatrices);
		if (inverse && (inverse.width !== 16 || inverse.count < joints.length)) throw damaged('a skin has fewer matrices than joints');
		const bind = joints.map((joint, i) => (inverse ? (invert(Float64Array.from(inverse.data.subarray(i * 16, i * 16 + 16))) ?? tree.world[joint]) : identity()));
		const own = new Set(joints), root = joints.find((joint) => !own.has(tree.parents[joint]));
		const above = root === undefined || tree.parents[root] < 0 ? identity() : tree.world[tree.parents[root]];
		const mesh = nodes.findIndex((node) => node.skin === s);
		return { joints, bind, guesses: [above, identity(), ...(mesh < 0 ? [] : [tree.world[mesh]])] };
	});
}

class Appender {
	/** New number of each vertex of the primitive at hand. Shared lists of points can be far longer than one primitive needs. */
	private place = new Int32Array(0);
	constructor(private readonly file: GltfFile, private readonly build: Builder) {}

	primitive(source: Primitive, look: Look, object: number, skin: PlacedSkin | null, matrix: Mat4, joint: number, shape: number[] | undefined) {
		const { file, build } = this, attributes = source.attributes ?? {};
		if (attributes.POSITION === undefined || (source.extensions?.KHR_draco_mesh_compression && entry(file.json.accessors, attributes.POSITION, 'accessor').bufferView === undefined)) {
			if (source.extensions?.KHR_draco_mesh_compression) throw compressed('Draco');
			return build.note('A part without points was left out.');
		}
		const points = file.numbers(attributes.POSITION);
		if (points.width !== 3) throw damaged('its points are not x, y, z');
		const of = (name: string, width: number) => {
			if (attributes[name] === undefined) return null;
			const list = file.numbers(attributes[name]);
			return list.count >= points.count && list.width >= width ? list : null;
		};
		const uv = of(`TEXCOORD_${look.set}`, 2), color = of('COLOR_0', 3);
		const holds = skin ? [0, 1].flatMap((i) => {
			const weights = of(`WEIGHTS_${i}`, 4);
			if (!weights || attributes[`JOINTS_${i}`] === undefined) return [];
			const joints = file.integers(attributes[`JOINTS_${i}`]);
			return joints.count >= points.count && joints.width === 4 ? [{ weights: weights.data, joints: joints.data }] : [];
		}) : [];
		const shapes = Array.isArray(shape) ? listOf(source.targets).flatMap((target, i) => (shape[i] && target?.POSITION !== undefined ? [{ by: shape[i], data: file.numbers(target.POSITION).data }] : [])) : [];
		if (source.targets?.length) build.note(`Blend shapes (e.g. faces) are not read; the model is taken ${shapes.length ? 'as the file shows it' : 'without them'}.`);

		if (this.place.length < points.count) this.place = new Int32Array(points.count).fill(-1);
		const { place } = this, firstVertex = build.vertices, firstTriangle = build.triangles, move = look.move, used: number[] = [];
		const add = (i: number) => {
			if (i >= points.count) return 0xffffffff;
			if (place[i] >= 0) return place[i];
			let x = points.data[i * 3], y = points.data[i * 3 + 1], z = points.data[i * 3 + 2];
			for (const { by, data } of shapes) {
				x += by * (data[i * 3] ?? 0);
				y += by * (data[i * 3 + 1] ?? 0);
				z += by * (data[i * 3 + 2] ?? 0);
			}
			const at = (place[i] = build.vertex(x, y, z));
			used.push(i);
			if (uv) {
				const u = uv.data[i * uv.width], v = uv.data[i * uv.width + 1];
				if (move) build.setUv(at, move[0] * u + move[2] * v + move[4], move[1] * u + move[3] * v + move[5]);
				else build.setUv(at, u, v);
			}
			if (color) {
				const c = color.data, k = i * color.width;
				build.setColor(at, toSrgb(c[k]), toSrgb(c[k + 1]), toSrgb(c[k + 2]), color.width > 3 && !look.solid ? toByte(c[k + 3]) : 255);
			}
			if (skin) for (const { weights, joints } of holds) for (let n = i * 4; n < i * 4 + 4; n++) if (weights[n] > 0 && joints[n] < skin.joint.length) build.hold(at, skin.joint[joints[n]], weights[n]);
			if (!holds.length && joint >= 0) build.hold(at, joint, 1);
			return at;
		};
		const index = source.indices === undefined ? null : file.integers(source.indices).data;
		const n = index ? index.length : points.count, corner = (i: number) => add(index ? index[i] : i);
		const { material } = look, mode = source.mode ?? 4;
		if (mode === 4) for (let i = 0; i + 2 < n; i += 3) build.triangle(corner(i), corner(i + 1), corner(i + 2), material, object);
		else if (mode === 5) for (let i = 0; i + 2 < n; i++) build.triangle(corner(i), corner(i + 1 + (i % 2)), corner(i + 2 - (i % 2)), material, object);
		else if (mode === 6) for (let i = 1; i + 1 < n; i++) build.triangle(corner(i), corner(i + 1), corner(0), material, object);
		else throw damaged(`a part is drawn in the unknown way ${String(mode).slice(0, 20)}`);

		if (skin && holds.length) {
			if (skin.each) this.pose(firstVertex, used, holds, skin);
			else build.move(firstVertex, skin.whole);
			build.unmirror(firstTriangle, skin.whole);
		} else {
			const whole = skin ? skin.whole : matrix;
			build.move(firstVertex, whole);
			build.unmirror(firstTriangle, whole);
		}
		for (const i of used) place[i] = -1;
	}

	/** Brings points to the common rest pose when their skin was bound in another one. */
	private pose(first: number, used: number[], holds: { weights: ArrayLike<number>; joints: ArrayLike<number> }[], skin: PlacedSkin) {
		const p = this.build.position;
		for (let i = 0; i < used.length; i++) {
			const at = (first + i) * 3, x = p[at], y = p[at + 1], z = p[at + 2], sum = [0, 0, 0];
			let all = 0;
			for (const { weights, joints } of holds) for (let n = used[i] * 4; n < used[i] * 4 + 4; n++) {
				const w = weights[n], m = skin.each![joints[n]];
				if (!(w > 0) || !m) continue;
				all += w;
				for (let k = 0; k < 3; k++) sum[k] += w * (m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]);
			}
			const m = skin.whole;
			for (let k = 0; k < 3; k++) p[at + k] = all ? sum[k] / all : m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12];
		}
	}
}
