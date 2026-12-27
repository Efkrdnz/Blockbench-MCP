import { mkdirSync, writeFileSync } from 'node:fs';
import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { direction, fit } from '../../../packages/server/features/vision/camera.ts';
import { encodePng, Image } from '../../../packages/server/features/vision/image.ts';
import { buildScene, scenePoints, type Mesh } from '../../../packages/server/features/vision/scene.ts';
import { parseViews, userCamera, type Desk } from '../../../packages/server/features/vision/studio.ts';
import { drawView } from '../../../packages/server/features/vision/view.ts';
import { openRig, type Rig } from '../harness/rig.ts';

/** Our pictures against Blockbench's own 3D view, pixel by pixel. */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/vision', { recursive: true });
	await rig.bb.eval(() => {
		settings.shading.value = false;
		Canvas.updateShading();
	});
});
afterAll(async () => {
	await rig?.bb.eval(() => {
		settings.shading.value = true;
		Canvas.updateShading();
	});
	await rig?.close();
});
beforeEach(async () => {
	expect(rig.bb.errors).toEqual([]);
	await rig.reset();
	// Closing the last tab makes Blockbench itself complain about its start screen.
	await rig.bb.eval(() => new Promise((resolve) => setTimeout(resolve, 50)));
	rig.bb.errors.length = 0;
});

const SIZE = 320;
const PAPER = [255, 0, 255] as const;
const ANGLES: [number, number][] = [[0, 0], [90, 0], [180, 0], [270, 0], [0, 90], [0, -90], [35, 25], [-50, 40], [145, 25], [215, -30]];

async function take(motion?: string): Promise<{ snapshot: Snapshot; meshes: Mesh[] }> {
	const { result } = await rig.plugin('core.snapshot');
	const snapshot = result.snapshot as Snapshot;
	const { files } = await rig.plugin('core.pixels', { textures: snapshot.textures.map((t) => t.ref) });
	snapshot.pixels = Object.fromEntries(snapshot.textures.map((t, i) => [t.ref, files[i].data]));
	if (motion) snapshot.motion = (await rig.plugin('core.motion', { animations: [motion] })).result.motion;
	const { meshes } = (await rig.plugin('vision.meshes')).result;
	return { snapshot, meshes };
}

/** What Blockbench draws with the same camera, RGB. */
async function blockbench(camera: { right: Vec3; up: Vec3; forward: Vec3; scale: number; cx: number; cy: number }, pose?: { animation: string; tick: number }): Promise<Uint8Array> {
	const text = await rig.bb.eval((camera: any, size: number, paper: number[], pose: any) => {
		if (pose) {
			(window as any).Timeline.time = pose.tick / 20;
			Animator.showDefaultPose(true);
			Animator.stackAnimations([(window as any).Animation.all.find((a: any) => a.name === pose.animation)], false, 0, { effects: false });
		}
		const eye = new THREE.OrthographicCamera(-camera.cx / camera.scale, (size - camera.cx) / camera.scale, camera.cy / camera.scale, (camera.cy - size) / camera.scale, 0.1, 2000);
		const back = camera.forward.map((v: number) => -v);
		eye.matrixAutoUpdate = false;
		eye.matrix.set(...[0, 1, 2].flatMap((i) => [camera.right[i], camera.up[i], back[i], back[i] * 500 + Canvas.scene.position.toArray()[i]]), 0, 0, 0, 1);
		eye.matrixWorld.copy(eye.matrix);
		eye.matrixWorldInverse.copy(eye.matrix).invert();
		const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
		renderer.setPixelRatio(1);
		renderer.setSize(size, size, false);
		renderer.setClearColor(new THREE.Color(paper[0] / 255, paper[1] / 255, paper[2] / 255), 1);
		let out: Uint8Array | undefined;
		Canvas.withoutGizmos(() => {
			renderer.render(Canvas.scene, eye);
			const gl = renderer.getContext();
			out = new Uint8Array(size * size * 4);
			gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, out);
		});
		renderer.dispose();
		renderer.forceContextLoss();
		if (pose) Animator.showDefaultPose();
		let bytes = '';
		for (let i = 0; i < out!.length; i += 0x4000) bytes += String.fromCharCode(...out!.subarray(i, i + 0x4000));
		return btoa(bytes);
	}, camera, SIZE, PAPER, pose);
	const raw = Buffer.from(text, 'base64');
	const out = new Uint8Array(SIZE * SIZE * 3);
	for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) for (let k = 0; k < 3; k++) out[(y * SIZE + x) * 3 + k] = raw[((SIZE - 1 - y) * SIZE + x) * 4 + k];
	return out;
}

/** Share of the model's pixels that differ, not counting pixels where a one-pixel shift explains it (edges). */
async function mismatch(name: string, options: { pose?: { animation: string; tick: number } } = {}): Promise<number[]> {
	const { snapshot, meshes } = await take(options.pose?.animation);
	const frame = options.pose && snapshot.motion![0].frames.find((f) => f.t === options.pose!.tick);
	const scene = buildScene(snapshot, { meshes, frame });
	const points = [...scenePoints(scene)];
	const out: number[] = [];
	for (const [yaw, pitch] of ANGLES) {
		const [fitted] = fit([{ direction: direction(`${yaw}/${pitch}`, yaw, pitch), points }], SIZE, SIZE, 20);
		// Off the pixel grid, so that no edge lies exactly on a sample point.
		const camera = { ...fitted, scale: fitted.scale + 0.137, cx: fitted.cx + 0.31, cy: fitted.cy + 0.23 };
		const view = drawView(scene, camera, { show: 'unlit', width: SIZE, height: SIZE, background: PAPER, samples: 1, label: false });
		const ours = view.image.data;
		const theirs = await blockbench(camera, options.pose);
		let wrong = 0, model = 0;
		const same = (x: number, y: number, dx: number, dy: number) => {
			const [i, j] = [(y * SIZE + x) * 3, ((y + dy) * SIZE + x + dx) * 3];
			return [0, 1, 2].every((k) => Math.abs(ours[i + k] - theirs[j + k]) <= 3);
		};
		for (let y = 1; y < SIZE - 1; y++) {
			for (let x = 1; x < SIZE - 1; x++) {
				// Two faces in one place: either is right.
				if (view.raster.clash[y * SIZE + x] >= 0) continue;
				const i = (y * SIZE + x) * 3;
				if (theirs[i] !== PAPER[0] || theirs[i + 1] !== PAPER[1] || theirs[i + 2] !== PAPER[2]) model++;
				if (!same(x, y, 0, 0) && ![-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => same(x, y, dx, dy)))) wrong++;
			}
		}
		expect(model).toBeGreaterThan(500);
		out.push(wrong / model);
		if (wrong / model > 0.002) {
			const both = new Image(SIZE * 2, SIZE);
			for (const [k, data] of [ours, theirs].entries()) for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) both.set(x + k * SIZE, y, [data[(y * SIZE + x) * 3], data[(y * SIZE + x) * 3 + 1], data[(y * SIZE + x) * 3 + 2]]);
			writeFileSync(`.cache/vision/mismatch-${name}-${yaw}-${pitch}.png`, encodePng(both));
		}
	}
	console.log(name, out.map((v) => v.toFixed(4)).join(' '));
	return out;
}

test.each(['creature', 'block', 'item'] as const)('%s looks as in Blockbench from ten sides', async (name) => {
	await rig.open(name);
	for (const share of await mismatch(name)) expect(share).toBeLessThan(0.002);
});

test('a pose looks as in Blockbench', async () => {
	await rig.open('creature');
	for (const share of await mismatch('pose', { pose: { animation: 'animation.creature.bite', tick: 7 } })) expect(share).toBeLessThan(0.002);
});

/** A picture in which every pixel is different, so that a wrong turn or mirror cannot go unnoticed. */
const paintAll = () =>
	rig.user('Paint', () => {
		const size = 64;
		const t = new Texture({ name: 'all.png' });
		t.canvas.width = t.width = t.canvas.height = t.height = size;
		(t as any).internal = true;
		const data = t.ctx.createImageData(size, size);
		for (let i = 0; i < size * size; i++) data.data.set([(i % size) * 4, Math.floor(i / size) * 4, (i * 37) % 200, 255], i * 4);
		t.ctx.putImageData(data, 0, 0);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const cube of Cube.all) for (const face of Object.values(cube.faces)) face.texture = t.uuid;
	});

test('mirrored and inflated box UV, nested turned bones, a flat plane', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'boxes', target: 'geckolib4.entity', texture_size: [64, 64] });
	await rig.user('Build', () => {
		const outer = new Group({ name: 'outer', origin: [1, 4, 2], rotation: [10, 35, -20] }).addTo('root' as any).init();
		const inner = new Group({ name: 'inner', origin: [3, 9, -1], rotation: [-40, 15, 25] }).addTo(outer).init();
		new Cube({ name: 'plain', from: [-4, 0, -3], to: [4, 6, 3], box_uv: true, uv_offset: [0, 0] }).addTo(outer).init();
		new Cube({ name: 'mirror', from: [5, 2, -3], to: [9, 9, 4], box_uv: true, uv_offset: [3, 20], mirror_uv: true }).addTo(outer).init();
		new Cube({ name: 'fat', from: [-2, 9, -2], to: [3, 13, 2], box_uv: true, uv_offset: [30, 7], inflate: 0.5, rotation: [0, 22.5, 0], origin: [0, 10, 0] }).addTo(inner).init();
		new Cube({ name: 'plane', from: [-9, 3, 0], to: [-4, 12, 0], box_uv: true, uv_offset: [40, 40] }).addTo(inner).init();
	});
	await paintAll();
	for (const share of await mismatch('boxes')) expect(share).toBeLessThan(0.002);
});

test('turned and mirrored face UV, switched off faces, an animated picture', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'faces', target: 'java_block.1_20_1', texture_size: [16, 16] });
	await rig.user('Build', () => {
		const a = new Cube({ name: 'a', from: [2, 0, 2], to: [12, 8, 10] }).init();
		Object.values(a.faces).forEach((face: any, i) => {
			face.uv = i % 2 ? [12, 1, 3, 9] : [1, 14, 13, 4];
			face.rotation = [90, 180, 270, 0, 90, 270][i];
		});
		const b = new Cube({ name: 'b', from: [5, 8, 4], to: [11, 14, 12], rotation: [0, 0, 22.5], origin: [8, 8, 8] }).init();
		b.faces.up.texture = null;
		b.faces.south.uv = [2, 2, 5.5, 9];
		b.faces.north.uv = [9, 3, 2, 12];
	});
	await rig.user('Paint', () => {
		const t = new Texture({ name: 'strip.png' });
		t.canvas.width = t.width = 32;
		t.canvas.height = t.height = 96;
		(t as any).internal = true;
		const data = t.ctx.createImageData(32, 96);
		for (let i = 0; i < 32 * 96; i++) data.data.set([(i % 32) * 8, Math.floor(i / 32) * 2, (i * 37) % 200, (i % 32) % 7 === 3 ? 0 : 255], i * 4);
		t.ctx.putImageData(data, 0, 0);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		(t as any).uv_width = (t as any).uv_height = 16;
		for (const cube of Cube.all) for (const face of Object.values(cube.faces)) if (face.texture !== null) face.texture = t.uuid;
	});
	const { snapshot } = await take();
	expect(snapshot.textures[0]).toMatchObject({ width: 32, height: 96, uvWidth: 16, uvHeight: 16 });
	for (const share of await mismatch('faces')) expect(share).toBeLessThan(0.002);
});

test('meshes in a free project', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'free', format: 'free', texture_size: [64, 64] });
	await rig.user('Build', () => {
		const { Mesh } = window as any;
		const bone = new Group({ name: 'bone', origin: [2, 3, 1], rotation: [20, 30, 0] }).addTo('root' as any).init();
		const mesh = new Mesh({ name: 'wedge', origin: [1, 2, 0], rotation: [0, 25, 10], vertices: { a: [0, 0, 0], b: [8, 0, 0], c: [8, 0, 8], d: [0, 0, 8], e: [4, 9, 4] } });
		const { MeshFace } = window as any;
		mesh.addFaces(...[['a', 'b', 'e'], ['b', 'c', 'e'], ['c', 'd', 'e'], ['d', 'a', 'e'], ['a', 'b', 'c', 'd']].map((vertices) => new MeshFace(mesh, { vertices, uv: Object.fromEntries(vertices.map((key, i) => [key, [[0, 0], [20, 3], [17, 22], [2, 19]][i]])) })));
		mesh.addTo(bone).init();
		new Cube({ name: 'cube', from: [-6, 0, -4], to: [-1, 5, 3] }).addTo(bone).init();
	});
	await rig.user('Paint', () => {
		const t = new Texture({ name: 'all.png' });
		t.canvas.width = t.width = t.canvas.height = t.height = 64;
		(t as any).internal = true;
		const data = t.ctx.createImageData(64, 64);
		for (let i = 0; i < 4096; i++) data.data.set([(i % 64) * 4, Math.floor(i / 64) * 4, (i * 37) % 200, 255], i * 4);
		t.ctx.putImageData(data, 0, 0);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const element of Outliner.elements as any[]) for (const face of Object.values(element.faces) as any[]) face.texture = t.uuid;
	});
	const { meshes } = await take();
	expect(meshes).toHaveLength(1);
	for (const share of await mismatch('mesh')) expect(share).toBeLessThan(0.002);
});

test('half transparent pixels, seen on nothing and on something', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'glass', target: 'java_block.1_20_1', texture_size: [16, 16] });
	await rig.user('Build', () => {
		new Cube({ name: 'glass', from: [2, 0, 2], to: [14, 12, 14] }).init();
		for (const face of Object.values(Cube.all[0].faces)) face.uv = [0, 0, 12, 12];
	});
	await rig.user('Paint', () => {
		const t = new Texture({ name: 'glass.png' });
		t.canvas.width = t.width = t.canvas.height = t.height = 16;
		(t as any).internal = true;
		const data = t.ctx.createImageData(16, 16);
		for (let i = 0; i < 256; i++) data.data.set([(i % 16) * 16, 200, 90, [255, 128, 40][i % 3]], i * 4);
		t.ctx.putImageData(data, 0, 0);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const face of Object.values(Cube.all[0].faces)) face.texture = t.uuid;
	});
	for (const share of await mismatch('glass')) expect(share).toBeLessThan(0.002);
});

test.each(['creature', 'block'] as const)('"user" is what the user sees: %s', async (name) => {
	await rig.open(name);
	for (const parallel of [false, true]) {
		const theirs = await rig.bb.eval((parallel: boolean, paper: number[]) => {
			const preview = (window as any).Preview.selected;
			preview.setProjectionMode(parallel);
			preview.camera.position.set(-31, 26, -40);
			preview.controls.target.set(2, 5, -1);
			preview.controls.update();
			preview.camera.updateMatrixWorld();
			const [width, height] = [Math.round(preview.width), Math.round(preview.height)];
			const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
			renderer.setPixelRatio(1);
			renderer.setSize(width, height, false);
			renderer.setClearColor(new THREE.Color(paper[0] / 255, paper[1] / 255, paper[2] / 255), 1);
			let url = '';
			Canvas.withoutGizmos(() => {
				renderer.render(Canvas.scene, preview.camera);
				url = '';
				const gl = renderer.getContext();
				const out = new Uint8Array(width * height * 4);
				gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
				for (let i = 0; i < out.length; i += 0x4000) url += String.fromCharCode(...out.subarray(i, i + 0x4000));
			});
			renderer.dispose();
			renderer.forceContextLoss();
			return { width, height, data: btoa(url) };
		}, parallel, PAPER);
		const raw = Buffer.from(theirs.data, 'base64');
		const { snapshot, meshes } = await take();
		const seen = (await rig.plugin('vision.desk')).result as Desk;
		const [request] = parseViews(['user'], seen);
		const { camera } = userCamera(request.direction({ min: [0, 0, 0], max: [1, 1, 1] }), seen.camera, theirs.width, theirs.height);
		const scene = buildScene(snapshot, { meshes });
		const { image, raster } = drawView(scene, camera, { show: 'unlit', width: theirs.width, height: theirs.height, background: PAPER, samples: 1, label: false });
		let wrong = 0, model = 0;
		for (let y = 2; y < theirs.height - 2; y++) {
			for (let x = 2; x < theirs.width - 2; x++) {
				if (raster.face[y * theirs.width + x] < 0) continue;
				model++;
				const near = [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => image.at(x, y).every((v, k) => Math.abs(v - raw[((theirs.height - 1 - y - dy) * theirs.width + x + dx) * 4 + k]) <= 3)));
				if (!near) wrong++;
			}
		}
		expect(model).toBeGreaterThan(2000);
		expect(wrong / model, parallel ? 'parallel' : 'perspective').toBeLessThan(0.004);
	}
});

test('Blockbench reported no errors', () => {
	expect(rig.bb.errors).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
});
