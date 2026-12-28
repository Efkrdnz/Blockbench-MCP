import type { DisplayValues, Matrix } from '@bbmcp/contract';
import { CHAIN, EYE, groundHeight, PLAYER } from './stage.ts';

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
 * The chains of moves in stage.ts are the game's.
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
		put(item, CHAIN.firstperson);
		scene.add(item);
		camera = new THREE.PerspectiveCamera(EYE.fov, EYE.aspect, 0.1, 800);
	} else if (view === 'ground') {
		item.position.y = groundHeight((display[SLOT.ground] ?? NONE).scale[1]);
		scene.add(item, box([-24, -16, -24], [48, 16, 48], spare));
		camera = closeUp(item, [-0.4, 0.45, -0.8]);
	} else {
		const player = new THREE.Group();
		player.scale.set(-1, -1, 1);
		player.position.y = PLAYER.height;
		const part = (at: [number, number, number], from: [number, number, number], size: [number, number, number], turn = 0) => {
			const group = new THREE.Group();
			group.position.set(...at);
			group.rotation.x = rad(turn);
			group.add(box(from, size, spare));
			player.add(group);
		};
		part([0, 0, 0], [-4, -8, -4], [8, 8, 8]);
		part([0, 0, 0], [-4, 0, -2], [8, 12, 4]);
		part([5, 2, 0], [-1, -2, -2], [4, 12, 4]);
		part([-1.9, 12, 0], [-2, 0, -2], [4, 12, 4]);
		part([1.9, 12, 0], [-2, 0, -2], [4, 12, 4]);
		part(PLAYER.shoulder, [-3, -2, -2], [4, 12, 4], PLAYER.armTurn);
		put(item, CHAIN.thirdperson);
		scene.add(player, item);
		// The player looks north; seen from their right and a little from the front.
		camera = closeUp(item, [0.86, 0.22, -0.46]);
	}
	camera.updateProjectionMatrix();

	const { renderer } = Screencam.NoAAPreview;
	renderer.setPixelRatio(1);
	renderer.setClearColor(0x9fb4c8, 1);
	/** The renderer draws every picture into the same canvas. */
	const shoot = (width: number, height: number): HTMLCanvasElement => {
		renderer.setSize(width, height, false);
		renderer.render(scene, camera);
		return renderer.domElement;
	};
	try {
		// First person is a whole screen, because what counts is how much of it the item covers.
		const picture = view === 'gui' ? slotSheet(shoot, options.size) : shoot(view === 'firstperson' ? Math.round((options.size * 16) / 9) : options.size, options.size);
		const { width, height } = picture, url = picture.toDataURL('image/png');
		return { data: Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)), width, height };
	} finally {
		renderer.setClearColor(0x000000, 0);
		for (const thing of spare) thing.dispose();
	}
}

/** GUI scales of the game. A slot is 18 pixels wide at scale 1, the item in it 16. */
const SCALES = [4, 2, 1], SLOT_SIZE = 18, GAP = 6;
/** The slot enlarged, beside it as the game draws it at GUI scale 4, 2 and 1, and below the smallest one again with every pixel enlarged. */
function slotSheet(shoot: (width: number, height: number) => HTMLCanvasElement, size: number): HTMLCanvasElement {
	const sheet = document.createElement('canvas'), true4 = SLOT_SIZE * SCALES[0];
	const factor = Math.max(1, Math.floor((size - true4 - GAP) / SLOT_SIZE));
	const right = Math.max(SCALES.reduce((sum, scale) => sum + SLOT_SIZE * scale + GAP, -GAP), SLOT_SIZE * factor);
	[sheet.width, sheet.height] = [size + GAP + right, size];
	const paper = sheet.getContext('2d')!;
	paper.imageSmoothingEnabled = false;
	paper.fillStyle = '#c6c6c6';
	paper.fillRect(0, 0, sheet.width, sheet.height);
	paper.drawImage(shoot(size, size), 0, 0);
	let x = size + GAP;
	for (const scale of SCALES) {
		const side = SLOT_SIZE * scale;
		paper.drawImage(shoot(side, side), x, 0);
		if (scale === 1) paper.drawImage(sheet, x, 0, side, side, size + GAP, true4 + GAP, side * factor, side * factor);
		x += side + GAP;
	}
	return sheet;
}

function put(object: any, m: Matrix) {
	object.matrixAutoUpdate = false;
	object.matrix.set(...m, 0, 0, 0, 1);
}
/** A camera on that side of the item, as near as it can be and still show all of it. */
function closeUp(item: any, from: [number, number, number]) {
	item.updateMatrixWorld(true);
	const ball = new THREE.Box3().setFromObject(item).getBoundingSphere(new THREE.Sphere());
	const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 800);
	camera.position.set(...from).normalize().multiplyScalar(Math.max(ball.radius * 1.15, 6) / Math.sin(rad(17.5))).add(ball.center);
	camera.lookAt(ball.center);
	return camera;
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
