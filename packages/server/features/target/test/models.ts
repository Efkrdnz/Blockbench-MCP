import { boxUvFaces, FACES, makeRef, type Bone, type Cube, type CubeFaceData, type FaceName, type Snapshot, type Vec2, type Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';

let counter = 0;
const uuid = () => `${(++counter).toString(16).padStart(6, '0')}00-0000-4000-8000-000000000000`;

/** A model that uses everything formats disagree about: mirrored, inflated and turned cubes in turned bones, flat planes. */
export function awkward(format: 'geckolib_model' | 'modded_entity' = 'modded_entity'): Snapshot {
	const model = fixture('creature');
	model.project.format = format;
	model.meta = { v: 1, target: format === 'modded_entity' ? 'vanilla_entity.1_20_1' : 'geckolib4.entity' };
	model.animations = [];
	delete model.motion;
	const texture = model.textures[0].ref;
	const bone = (name: string, parent: Bone | null, pivot: Vec3, rotation: Vec3 = [0, 0, 0]): Bone => {
		const id = uuid();
		return { kind: 'bone', ref: makeRef(name, id), uuid: id, name, parent: parent?.ref ?? null, index: 0, pivot, rotation, visible: true, export: true };
	};
	const cube = (name: string, parent: Bone | null, from: Vec3, size: Vec3, uv: Vec2, more: Partial<Cube> = {}): Cube => {
		const id = uuid();
		const faces = Object.fromEntries(FACES.map((face) => [face, { uv: boxUvFaces(size, uv, more.mirrorUv)[face], texture, rotation: 0, enabled: true } satisfies CubeFaceData])) as Record<FaceName, CubeFaceData>;
		return { kind: 'cube', ref: makeRef(name, id), uuid: id, name, parent: parent?.ref ?? null, index: 0, from, to: from.map((v, i) => v + size[i]) as Vec3, origin: from, rotation: [0, 0, 0], inflate: 0, boxUv: true, uvOffset: uv, mirrorUv: false, shade: true, visible: true, export: true, faces, ...more };
	};
	const root = bone('root', null, [0, 0, 0]);
	const arm = bone('left arm', root, [3, 10, 1], [20, 30, -40]);
	const hand = bone('class', arm, [5, 4, 2], [-15, 5, 60]);
	model.bones = [root, arm, hand];
	model.cubes = [
		cube('mirrored', arm, [1, 2, -3], [3, 7, 5], [3, 5], { mirrorUv: true }),
		cube('turned', hand, [4, 1, 0], [2, 4, 3], [20, 8], { rotation: [10, -20, 35], origin: [5, 4, 1] }),
		cube('turned too', hand, [7, 1, 0], [1, 4, 3], [20, 18], { rotation: [10, -20, 35], origin: [5, 4, 1] }),
		cube('grown', hand, [-4, 1, 0], [2, 4, 3], [20, 28], { inflate: 0.25, mirrorUv: true, rotation: [0, 45, 0], origin: [-3, 0, 1] }),
		cube('plane', arm, [0, 12, 0], [6, 0, 5], [0, 40]),
	];
	return model;
}
