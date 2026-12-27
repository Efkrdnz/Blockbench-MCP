import type { DisplayValues } from '@bbmcp/contract';

export type DisplayView = 'gui' | 'firstperson' | 'thirdperson' | 'ground';
interface Options {
	size: number;
	/** How far the model sits above the item's centre, in pixels. */
	lift: number;
	/** true: the model is built around x/z 0. false: around the middle of a block. */
	centred: boolean;
}

const NONE: DisplayValues = { rotation: [0, 0, 0], translation: [0, 0, 0], scale: [1, 1, 1] };
const SLOT: Record<DisplayView, string> = { gui: 'gui', firstperson: 'firstperson_righthand', thirdperson: 'thirdperson_righthand', ground: 'ground' };
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * Shows the item where the game puts it, in a scene of its own: the user's view, mode and selection are not touched.
 * The chains of moves are the game's: item in hand 0.56 / -0.52 / -0.72 blocks from the eye; in third person on the
 * right arm of a player who holds something.
 */
export function drawDisplay(view: DisplayView, display: Record<string, DisplayValues>, options: Options): { data: Uint8Array; width: number; height: number } {
	const scene = new THREE.Scene();
	const spare: { dispose(): void }[] = [];
	const item = placed(display[SLOT[view]] ?? NONE, options, spare);
	let camera;
	if (view === 'gui') {
		scene.add(item);
		// Looking along -z at the 16 pixels of a slot, with its border.
		const slot = plate(18, 18, 0x8b8b8b, spare);
		slot.position.z = -200;
		scene.add(slot);
		camera = new THREE.OrthographicCamera(-9, 9, 9, -9, 0.1, 800);
		camera.position.z = 400;
	} else if (view === 'firstperson') {
		item.position.set(0.56 * 16, -0.52 * 16, -0.72 * 16);
		scene.add(item);
		camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 800);
	} else if (view === 'ground') {
		item.position.y = 4;
		scene.add(item);
		const block = box([-24, -16, -24], [48, 16, 48], spare);
		scene.add(block);
		camera = new THREE.PerspectiveCamera(35, 1, 0.1, 800);
		camera.position.set(-22, 26, -44);
		camera.lookAt(0, 3, 0);
	} else {
		// Entity models are built upside down, 1.501 blocks above the ground.
		const player = new THREE.Group();
		player.scale.set(-1, -1, 1);
		player.position.y = 24.016;
		const part = (at: [number, number, number], from: [number, number, number], size: [number, number, number], turn = 0) => {
			const group = new THREE.Group();
			group.position.set(...at);
			group.rotation.x = turn;
			group.add(box(from, size, spare));
			player.add(group);
			return group;
		};
		part([0, 0, 0], [-4, -8, -4], [8, 8, 8]);
		part([0, 0, 0], [-4, 0, -2], [8, 12, 4]);
		part([5, 2, 0], [-1, -2, -2], [4, 12, 4]);
		part([-1.9, 12, 0], [-2, 0, -2], [4, 12, 4]);
		part([1.9, 12, 0], [-2, 0, -2], [4, 12, 4]);
		const arm = part([-5, 2, 0], [-3, -2, -2], [4, 12, 4], -Math.PI / 10);
		const hand = new THREE.Group();
		hand.rotation.x = -Math.PI / 2;
		const turned = new THREE.Group();
		turned.rotation.y = Math.PI;
		item.position.set(1, 2, -10);
		turned.add(item);
		hand.add(turned);
		arm.add(hand);
		scene.add(player);
		camera = new THREE.PerspectiveCamera(35, 1, 0.1, 800);
		// The player looks north; seen from the front, on the side of the right hand.
		camera.position.set(52, 30, -58);
		camera.lookAt(3, 17, -4);
	}
	camera.updateProjectionMatrix();

	const { renderer } = Screencam.NoAAPreview;
	renderer.setPixelRatio(1);
	// First person is a whole screen, because what counts is how much of it the item covers.
	const width = view === 'firstperson' ? Math.round((options.size * 16) / 9) : options.size, height = options.size;
	renderer.setSize(width, height, false);
	renderer.setClearColor(0x9fb4c8, 1);
	try {
		renderer.render(scene, camera);
		const picture: string = renderer.domElement.toDataURL('image/png');
		return { data: Uint8Array.from(atob(picture.slice(picture.indexOf(',') + 1)), (c) => c.charCodeAt(0)), width, height };
	} finally {
		renderer.setClearColor(0x000000, 0);
		for (const thing of spare) thing.dispose();
	}
}

/** The model with a slot's values applied: moved, turned, scaled, then centred. */
function placed(values: DisplayValues, { lift, centred }: Options, spare: { dispose(): void }[]) {
	const outer = new THREE.Group();
	const slot = new THREE.Group();
	slot.position.set(...values.translation);
	slot.rotation.set(rad(values.rotation[0]), rad(values.rotation[1]), rad(values.rotation[2]), 'XYZ');
	slot.scale.set(...values.scale.map((v) => v || 0.001));
	const model = new THREE.Group();
	model.position.set(centred ? 0 : -8, centred ? lift : -8, centred ? 0 : -8);
	const { model_3d } = Project as BB.Project;
	model_3d.updateMatrixWorld(true);
	const base = new THREE.Matrix4().copy(model_3d.matrixWorld).invert();
	for (const cube of Cube.all) {
		if (cube.export === false || !cube.visibility || !cube.mesh?.geometry) continue;
		// Shape and material are shared with Blockbench. Not the highlight, which would brighten what the user has selected.
		const geometry = new THREE.BufferGeometry();
		for (const [name, attribute] of Object.entries(cube.mesh.geometry.attributes)) if (name !== 'highlight') geometry.setAttribute(name, attribute);
		geometry.setIndex(cube.mesh.geometry.index);
		for (const { start, count, materialIndex } of cube.mesh.geometry.groups) geometry.addGroup(start, count, materialIndex);
		spare.push(geometry);
		const mesh = new THREE.Mesh(geometry, cube.mesh.material);
		mesh.matrixAutoUpdate = false;
		mesh.matrix.copy(base).multiply(cube.mesh.matrixWorld);
		model.add(mesh);
	}
	slot.add(model);
	outer.add(slot);
	return outer;
}

function box(from: [number, number, number], size: [number, number, number], spare: { dispose(): void }[]) {
	const geometry = new THREE.BoxGeometry(...size);
	// One grey per side, so that edges read without lights.
	const materials = [0x7d8791, 0x8d97a1, 0xa9b2ba, 0xa9b2ba, 0x98a2ab, 0x98a2ab].map((color) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
	spare.push(geometry, ...materials);
	const mesh = new THREE.Mesh(geometry, materials);
	mesh.position.set(...from.map((v, i) => v + size[i] / 2));
	return mesh;
}
function plate(width: number, height: number, color: number, spare: { dispose(): void }[]) {
	const geometry = new THREE.PlaneGeometry(width, height);
	const material = new THREE.MeshBasicMaterial({ color });
	spare.push(geometry, material);
	return new THREE.Mesh(geometry, material);
}
