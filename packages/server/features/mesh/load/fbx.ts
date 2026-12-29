import type { Beside, Mat4, SourceMesh } from '../source.ts';
import { Builder, MAX_TRIANGLES, plain, toByte, tooBig } from './build.ts';
import { child, childrenOf, FbxFile, FbxScene, numberOf, textOf, type FbxNode, type FbxObject } from './fbxFile.ts';
import { FbxLooks } from './fbxLook.ts';
import { FbxMotion } from './fbxMotion.ts';
import { FbxNodes } from './fbxNodes.ts';
import { identity, invert, mul } from './matrix.ts';
import { makeRig, type PlacedSkin, type Skin } from './rig.ts';
import { Triangulator } from './triangulate.ts';
import { bitsOf, Welder } from './weld.ts';

/** One mesh on one model. */
interface Part { model: number; geometry: FbxObject; skin: number; held: Held | null }
/** Points held by joints: four per point, joint numbers count within the skin. */
interface Held { joint: Uint16Array; weight: Float32Array; matrix: Mat4 }

export async function loadFbx(bytes: Uint8Array, beside: Beside, name = 'model'): Promise<SourceMesh> {
	const scene = new FbxScene(new FbxFile(bytes)), build = new Builder('fbx');
	const motion = new FbxMotion(scene), nodes = new FbxNodes(scene, motion.moved), { tree } = nodes;
	const skins: Skin[] = [], parts: Part[] = [];
	let shapes = false, curved = false;
	for (const node of tree.order) {
		for (const { object: geometry } of scene.under(nodes.models[node], 'Geometry')) {
			if (geometry.sort !== 'Mesh') {
				curved ||= /Nurb|Patch|Curve|Boundary|Trim/i.test(geometry.sort);
				continue;
			}
			shapes ||= scene.under(geometry, 'Deformer', 'BlendShape').length > 0;
			const skin = readSkin(scene, nodes, geometry, tree.world[node]);
			parts.push({ model: node, geometry, skin: skin ? skins.push(skin.skin) - 1 : -1, held: skin?.held ?? null });
		}
	}
	addUnheldParents(scene, nodes, skins);
	if (shapes) build.note('Blend shapes (e.g. faces) are not read; the model is taken without them.');
	if (curved) build.note('The file holds curved surfaces (NURBS), which are not read. Convert them to a mesh before exporting.');
	const rig = makeRig(tree, skins, new Set([...motion.moved].map((model) => nodes.at.get(model)!)), new Set(parts.filter((part) => part.skin < 0).map((part) => part.model)));

	const looks = new FbxLooks(scene, build, beside, name), meshes = new Map<FbxObject, Geometry>();
	let none = -1, work = 0;
	for (const part of parts) {
		const model = nodes.models[part.model];
		const mesh = meshes.get(part.geometry) ?? meshes.set(part.geometry, new Geometry(scene.file, part.geometry.node)).get(part.geometry)!;
		// One mesh can stand in the scene thousands of times.
		if ((work += mesh.size) > 12 * MAX_TRIANGLES) throw tooBig();
		const materials: { index: number; uvSet: string }[] = [];
		for (const { object } of scene.under(model, 'Material')) materials.push(await looks.of(object));
		if (!materials.length) materials.push({ index: none < 0 ? (none = build.addMaterial(plain('default'))) : none, uvSet: '' });
		const { matrix, joint } = rig.place(part.model), shape = nodes.frames[part.model].geometry;
		const object = build.addObject(model.name || part.geometry.name);
		if (part.held) mesh.add(build, materials, object, mul(part.held.matrix, shape), part.held, rig.skins[part.skin], -1);
		else mesh.add(build, materials, object, mul(matrix, shape), null, null, joint);
	}
	const clips = rig.joints.length ? motion.clips(nodes, rig, build) : [];
	const axis = (key: string, fallback: number) => {
		const at = scene.settings.number(`${key}Axis`, fallback);
		return { axis: (['x', 'y', 'z'] as const)[at] ?? 'y', sign: scene.settings.number(`${key}AxisSign`, 1) < 0 ? (-1 as const) : (1 as const), known: scene.settings.has(`${key}Axis`) };
	};
	// The unit is given in centimetres.
	const unit = scene.settings.number('UnitScaleFactor', 1) / 100;
	return build.finish({ joints: rig.joints, clips, up: axis('Up', 1), front: axis('Front', 2), unit: unit > 0 ? unit : null });
}

/** Clusters say which points a joint holds, and where joint and mesh were when they were bound. */
function readSkin(scene: FbxScene, nodes: FbxNodes, geometry: FbxObject, world: Mat4): { skin: Skin; held: Held } | null {
	const { file } = scene;
	const clusters = scene.under(geometry, 'Deformer', 'Skin').flatMap(({ object }) => scene.under(object, 'Deformer', 'Cluster')).flatMap(({ object }) => {
		const link = scene.under(object, 'Model')[0]?.object;
		return link ? [{ object, node: nodes.at.get(link)! }] : [];
	});
	if (!clusters.length) return null;
	const points = Math.floor(file.floats(child(geometry.node, 'Vertices')).length / 3);
	const joint = new Uint16Array(points * 4), weight = new Float32Array(points * 4);
	const bind: Mat4[] = [], places: Mat4[] = [];
	clusters.forEach(({ object, node }, c) => {
		const at = matrixOf(file, child(object.node, 'TransformLink')) ?? nodes.tree.world[node];
		bind.push(at);
		const mesh = matrixOf(file, child(object.node, 'Transform'));
		const indexes = file.floats(child(object.node, 'Indexes')), weights = file.floats(child(object.node, 'Weights'));
		if (mesh && indexes.length) places.push(mul(at, mesh));
		for (let i = 0; i < indexes.length; i++) {
			const point = indexes[i], w = weights[i];
			if (!(point >= 0 && point < points) || !(w > 0 && w < Infinity)) continue;
			let weakest = point * 4;
			for (let k = weakest; k < point * 4 + 4; k++) if (weight[k] < weight[weakest]) weakest = k;
			if (w <= weight[weakest]) continue;
			joint[weakest] = c;
			weight[weakest] = w;
		}
	});
	// Every cluster tells where the mesh was. If they contradict each other, the scene has to do.
	const [first] = places;
	const agree = first && places.every((m) => m.every((v, i) => Math.abs(v - first[i]) <= 1e-3 * (1 + Math.abs(first[i]))));
	return { skin: { joints: clusters.map(({ node }) => node), bind, guesses: [identity()] }, held: { joint, weight, matrix: agree ? first : world } };
}
function matrixOf(file: FbxFile, node: FbxNode | undefined): Mat4 | null {
	const list = file.floats(node);
	if (list.length < 16) return null;
	const out = Float64Array.from({ length: 16 }, (_, i) => list[i]);
	return out.every(Number.isFinite) && invert(out) ? out : null;
}

/** Joints that hold no points have no cluster, but the ones below hang on them. */
function addUnheldParents(scene: FbxScene, nodes: FbxNodes, skins: Skin[]) {
	const { parents, world } = nodes.tree;
	const bound = new Map<number, Mat4>();
	for (const skin of skins) skin.joints.forEach((node, i) => bound.has(node) || bound.set(node, skin.bind[i]));
	const poses = new Map<number, Mat4>();
	for (const pose of scene.of('Pose')) {
		if (pose.sort !== 'BindPose') continue;
		for (const entry of childrenOf(pose.node, 'PoseNode')) {
			const id = child(entry, 'Node')?.values[0];
			const model = typeof id === 'bigint' || typeof id === 'number' ? (scene.objects.get(numberOf(id)) ?? scene.objects.get(id)) : undefined;
			const at = model && nodes.at.get(model), matrix = matrixOf(scene.file, child(entry, 'Matrix'));
			if (at !== undefined && matrix) poses.set(at, matrix);
		}
	}
	for (const skin of skins) {
		for (let i = 0; i < skin.joints.length; i++) {
			const node = skin.joints[i], parent = parents[node];
			if (parent < 0 || bound.has(parent) || !['LimbNode', 'Root', 'Limb'].includes(nodes.models[parent].sort)) continue;
			const back = invert(world[node]);
			const matrix = poses.get(parent) ?? (back ? mul(mul(skin.bind[i], back), world[parent]) : world[parent]);
			bound.set(parent, matrix);
			// The loop goes on to it, and so to its own parent.
			skin.joints.push(parent);
			skin.bind.push(matrix);
		}
	}
}

interface Layer { how: string; values: ArrayLike<number>; index: ArrayLike<number> | null; name: string }

class Geometry {
	private readonly points: ArrayLike<number>;
	private readonly corners: ArrayLike<number>;
	private readonly uvs: Layer[];
	private readonly color: Layer | null;
	private readonly material: Layer | null;

	constructor(file: FbxFile, node: FbxNode) {
		this.points = file.floats(child(node, 'Vertices'));
		this.corners = file.floats(child(node, 'PolygonVertexIndex'));
		if (this.corners.length > 6 * MAX_TRIANGLES) throw tooBig();
		const layers = (kind: string, values: string, index: string): Layer[] => childrenOf(node, kind).map((layer) => ({
			how: textOf(child(layer, 'MappingInformationType')?.values[0]),
			values: file.floats(child(layer, values)),
			index: /Index/.test(textOf(child(layer, 'ReferenceInformationType')?.values[0])) && child(layer, index) ? file.floats(child(layer, index)) : null,
			name: textOf(child(layer, 'Name')?.values[0]),
		})).filter((layer) => layer.values.length);
		this.uvs = layers('LayerElementUV', 'UV', 'UVIndex');
		this.color = layers('LayerElementColor', 'Colors', 'ColorIndex')[0] ?? null;
		// Here the list itself holds the numbers of the materials, whatever the reference type says.
		this.material = layers('LayerElementMaterial', 'Materials', '')[0] ?? null;
	}

	/** Number of corners. */
	get size() {
		return this.corners.length;
	}

	add(build: Builder, materials: { index: number; uvSet: string }[], object: number, matrix: Mat4, held: Held | null, skin: PlacedSkin | null, joint: number) {
		const { points, corners } = this, count = Math.floor(points.length / 3), first = build.vertices, firstTriangle = build.triangles;
		const wanted = materials.find((material) => material.uvSet)?.uvSet, uv = this.uvs.find((layer) => layer.name === wanted) ?? this.uvs[0] ?? null;
		if (this.uvs.length > 1 && materials.some((material) => material.uvSet && material.uvSet !== uv?.name)) build.note('Some pictures use a second set of uv, which is not read; they may sit wrongly.');
		const tri = new Triangulator(), weld = new Welder(), { color } = this;
		const full = skin ? mul(skin.whole, matrix) : matrix;
		let polygon = 0, start = 0, at = new Uint32Array(64);
		const add = (corner: number, point: number) => {
			if (!(point >= 0 && point < count)) return 0xffffffff;
			const u = uv ? pick(uv, corner, point, polygon) : -1, c = color ? pick(color, corner, point, polygon) : -1;
			let [x, y, rgb, alpha] = [0, 0, -1, 0];
			if (uv && u >= 0 && u * 2 + 1 < uv.values.length) [x, y] = [uv.values[u * 2], 1 - uv.values[u * 2 + 1]];
			if (color && c >= 0 && c * 4 + 3 < color.values.length) {
				const v = color.values;
				rgb = (toByte(v[c * 4]) << 16) | (toByte(v[c * 4 + 1]) << 8) | toByte(v[c * 4 + 2]);
				alpha = toByte(v[c * 4 + 3]);
			}
			const id = first + weld.find(point, bitsOf(x), bitsOf(y), rgb < 0 ? -1 : ((alpha << 24) | rgb) ^ 0x55555555);
			if (id < build.vertices) return id;
			build.vertex(points[point * 3], points[point * 3 + 1], points[point * 3 + 2]);
			if (uv) build.setUv(id, x, y);
			if (rgb >= 0) build.setColor(id, rgb >> 16, (rgb >> 8) & 255, rgb & 255, alpha);
			if (held && skin) for (let k = point * 4; k < point * 4 + 4; k++) build.hold(id, skin.joint[held.joint[k]], held.weight[k]);
			else if (joint >= 0) build.hold(id, joint, 1);
			from.push(point);
			return id;
		};
		/** Point of each new vertex, for the pose. */
		const from: number[] = [];
		for (let i = 0; i < corners.length; i++) {
			if (corners[i] >= 0) continue;
			const n = i - start + 1;
			if (n > at.length) at = new Uint32Array(n * 2);
			if (n >= 3) {
				tri.room(n);
				for (let k = 0; k < n; k++) {
					const point = k === n - 1 ? -corners[i] - 1 : corners[start + k];
					at[k] = add(start + k, point);
					for (let axis = 0; axis < 3; axis++) tri.corners[k * 3 + axis] = points[point * 3 + axis];
				}
				const slot = this.material ? (this.material.how === 'AllSame' ? this.material.values[0] : (this.material.values[polygon] ?? 0)) : 0;
				const { index } = materials[slot] ?? materials[0];
				for (let t = 0, made = tri.cut(n); t < made; t++) build.triangle(at[tri.out[t * 3]], at[tri.out[t * 3 + 1]], at[tri.out[t * 3 + 2]], index, object);
			}
			start = i + 1;
			polygon++;
		}
		if (start < corners.length) build.note('A mesh ends in the middle of a polygon; that one was left out.');
		build.tangled(tri.tangled);
		if (held && skin?.each) this.pose(build, first, from, held, skin, matrix);
		else build.move(first, full);
		build.unmirror(firstTriangle, full);
	}

	/** Brings points to the common rest pose when their skin was bound in another one. */
	private pose(build: Builder, first: number, from: number[], held: Held, skin: PlacedSkin, matrix: Mat4) {
		build.move(first, matrix);
		const p = build.position;
		from.forEach((point, i) => {
			const at = (first + i) * 3, x = p[at], y = p[at + 1], z = p[at + 2], sum = [0, 0, 0];
			let all = 0;
			for (let k = point * 4; k < point * 4 + 4; k++) {
				const w = held.weight[k], m = skin.each![held.joint[k]];
				if (!(w > 0)) continue;
				all += w;
				for (let axis = 0; axis < 3; axis++) sum[axis] += w * (m[axis] * x + m[axis + 4] * y + m[axis + 8] * z + m[axis + 12]);
			}
			const m = skin.whole;
			for (let axis = 0; axis < 3; axis++) p[at + axis] = all ? sum[axis] / all : m[axis] * x + m[axis + 4] * y + m[axis + 8] * z + m[axis + 12];
		});
	}
}
/** Which entry of a layer belongs to a corner; -1 for none. */
function pick({ how, index }: Layer, corner: number, point: number, polygon: number): number {
	const at = how === 'ByPolygonVertex' ? corner : how === 'ByVertice' || how === 'ByVertex' ? point : how === 'ByPolygon' ? polygon : how === 'AllSame' ? 0 : -1;
	return at < 0 || !index ? at : (index[at] ?? -1);
}
