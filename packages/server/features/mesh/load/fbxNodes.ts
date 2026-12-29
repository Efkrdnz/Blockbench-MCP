import type { Mat4 } from '../source.ts';
import { damaged } from './build.ts';
import type { FbxObject, FbxScene } from './fbxFile.ts';
import { chain, euler, identity, invert, mul, scaling, translation } from './matrix.ts';
import { orderOf, type Tree } from './rig.ts';

type V3 = [number, number, number];
const ORDERS = ['XYZ', 'XZY', 'YZX', 'YXZ', 'ZXY', 'ZYX', 'XYZ'];
const ZERO: V3 = [0, 0, 0], ONE: V3 = [1, 1, 1];

/** Translation, rotation (degrees) and scale: the part of a node that clips move. */
export type Pose = [V3, V3, V3];
interface Frame {
	pose: Pose;
	order: string;
	pre: Mat4;
	post: Mat4;
	/** Before and after the turn: rotation offset and pivot, pivot back, scaling offset and pivot, pivot back. */
	turnAt: Mat4;
	between: Mat4;
	end: Mat4;
	/** How the scale of the parent is passed on. */
	inherit: number;
	/** Moves only the mesh of the node, not what hangs on it. */
	geometry: Mat4;
}

const shift = (v: V3, sign = 1) => translation(sign * v[0], sign * v[1], sign * v[2]);

function frameOf({ props }: FbxObject, moved: boolean): Frame {
	// Without this switch FBX ignores the extra turns and the order.
	const active = props.number('RotationActive', 0) !== 0;
	const vector = (name: string, fallback = ZERO) => props.vector(name, fallback);
	const pivot = vector('RotationPivot'), scalePivot = vector('ScalingPivot');
	const scale = vector('Lcl Scaling', ONE);
	return {
		pose: [vector('Lcl Translation'), vector('Lcl Rotation'), moved ? (scale.map((v) => (Math.abs(v) < 1e-6 ? 1 : v)) as V3) : scale],
		order: active ? (ORDERS[props.number('RotationOrder', 0)] ?? 'XYZ') : 'XYZ',
		pre: active ? euler(...vector('PreRotation')) : identity(),
		post: (active && invert(euler(...vector('PostRotation')))) || identity(),
		turnAt: mul(shift(vector('RotationOffset')), shift(pivot)),
		between: chain(shift(pivot, -1), shift(vector('ScalingOffset')), shift(scalePivot)),
		end: shift(scalePivot, -1),
		inherit: props.number('InheritType', 0),
		geometry: chain(shift(vector('GeometricTranslation')), euler(...vector('GeometricRotation')), scaling(...vector('GeometricScaling', ONE))),
	};
}

const linear = (m: Mat4): Mat4 => {
	const out = m.slice();
	out[12] = out[13] = out[14] = 0;
	return out;
};

/** The models of a scene and where they are. */
export class FbxNodes {
	readonly models: FbxObject[];
	readonly at = new Map<FbxObject, number>();
	readonly tree: Tree;
	readonly frames: Frame[];

	constructor(scene: FbxScene, moved: Set<FbxObject>) {
		this.models = scene.of('Model');
		this.models.forEach((model, i) => this.at.set(model, i));
		const parents = Int32Array.from(this.models, (model) => {
			const above = scene.above(model, 'Model').find((link) => !link.property);
			return above ? this.at.get(above.object)! : -1;
		});
		const order = orderOf(parents);
		if (!order) throw damaged('its objects hang on each other in a circle');
		this.frames = this.models.map((model) => frameOf(model, moved.has(model)));
		this.tree = { names: this.models.map((model, i) => model.name || `node_${i}`), parents, order, world: [] };
		this.tree.world = this.worlds(order, (node) => this.frames[node].pose);
	}

	/** Matrices in the scene, by the FBX SDK's rule for nodes: T·Roff·Rp·Rpre·R·Rpost⁻¹·Rp⁻¹·Soff·Sp·S·Sp⁻¹. */
	worlds(order: number[], poseOf: (node: number) => Pose): Mat4[] {
		const { parents } = this.tree, worlds: Mat4[] = [];
		// Pure turns, needed only by nodes that treat the scale of their parent in a special way.
		const turns: Mat4[] = [], scales: Mat4[] = [];
		for (const node of order) {
			const frame = this.frames[node], [t, r, s] = poseOf(node), parent = parents[node];
			const turn = chain(frame.pre, euler(r[0], r[1], r[2], frame.order), frame.post), scale = scaling(...s);
			const local = chain(shift(t), frame.turnAt, turn, frame.between, scale, frame.end);
			scales[node] = scale;
			if (parent < 0) {
				worlds[node] = local;
				turns[node] = turn;
				continue;
			}
			turns[node] = mul(turns[parent], turn);
			const world = mul(worlds[parent], local);
			const plainScale = frame.inherit === 1 ? null : passed(frame.inherit, worlds[parent], turns[parent], scales[parent]);
			if (plainScale) {
				const full = chain(turns[parent], turn, plainScale, scale);
				for (let i = 0; i < 12; i++) world[i] = full[i];
			}
			worlds[node] = world;
		}
		return worlds;
	}
}
/** The scale a child takes over: 0 = applied after its own turn, 2 = the same without the parent's own. */
function passed(inherit: number, world: Mat4, turn: Mat4, own: Mat4): Mat4 | null {
	const back = invert(turn);
	if (!back) return null;
	const scale = mul(back, linear(world));
	if (inherit !== 2) return scale;
	const without = invert(own);
	return without ? mul(scale, without) : null;
}
