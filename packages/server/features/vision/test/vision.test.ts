import { inflateSync } from 'node:zlib';
import type { FaceName, Snapshot, Vec3 } from '@bbmcp/contract';
import { bone, cube, fixture, model } from '@bbmcp/contract/fixtures';
import { fakeRunner, reply } from '@bbmcp/server/testing';
import { describe, expect, test } from 'vitest';
import { direction, fit, frontArrow, project, VIEWS, type ViewName } from '../camera.ts';
import { columnsFor } from '../filmstrip.ts';
import { encodePng, hex, Image } from '../image.ts';
import vision from '../index.ts';
import { lanes, tellingFrames } from '../motion.ts';
import { buildScene, scenePoints, type Scene } from '../scene.ts';
import { ALARM, drawView, INK, type Show, type View } from '../view.ts';

/** Reads our own PNGs back. */
function decode(png: Uint8Array): Image {
	const view = Buffer.from(png);
	const [width, height] = [view.readUInt32BE(16), view.readUInt32BE(20)];
	const length = view.readUInt32BE(33);
	const raw = inflateSync(view.subarray(41, 41 + length));
	const image = new Image(width, height);
	for (let y = 0; y < height; y++) {
		expect(raw[y * (width * 3 + 1)]).toBe(0);
		image.data.set(raw.subarray(y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1)), y * width * 3);
	}
	return image;
}
function draw(scene: Scene, view: ViewName, show: Show = 'unlit', size = 200): View {
	const [yaw, pitch] = VIEWS[view];
	const [camera] = fit([{ direction: direction(view, yaw, pitch), points: [...scenePoints(scene)] }], size, size, 10);
	return drawView(scene, camera, { show, width: size, height: size, background: [255, 255, 255], label: false });
}
const SIDES: FaceName[] = ['north', 'east', 'south', 'west', 'up', 'down'];
/** One texture, 6x1 pixels, each side of the cube in its own colour. */
function dice(): Snapshot {
	const c = cube(2, 'dice', { from: [-4, 0, -4], to: [4, 8, 4] });
	SIDES.forEach((side, i) => (c.faces[side] = { uv: [i, 0, i + 1, 1], texture: 't~000009', rotation: 0, enabled: true }));
	const pixels = new Uint8Array(24);
	SIDES.forEach((_side, i) => pixels.set([40 * i, 100, 200 - 30 * i, 255], i * 4));
	return model({
		cubes: [c], pixels: { 't~000009': pixels },
		textures: [{ kind: 'texture', ref: 't~000009', uuid: '00000900-0000-0000-0000-000000000000', name: 't', width: 6, height: 1, uvWidth: 6, uvHeight: 1, renderMode: 'default', hash: 'x' }],
	});
}

describe('drawing', () => {
	test('a PNG comes back as it was', () => {
		const image = new Image(7, 5, hex('#102030'));
		image.set(3, 2, [250, 128, 1]);
		image.text(0, 0, 'a', [255, 255, 255], 1);
		expect(decode(encodePng(image))).toEqual(image);
	});

	test('every named view shows the side it is called after; left is -x', () => {
		const scene = buildScene(dice());
		const wanted: [ViewName, FaceName][] = [['front', 'north'], ['back', 'south'], ['left', 'west'], ['right', 'east'], ['top', 'up'], ['bottom', 'down']];
		for (const [view, side] of wanted) {
			const { image, raster } = draw(scene, view);
			expect(scene.faces[raster.face[100 * raster.samples * raster.width + 100 * raster.samples]].side, view).toBe(side);
			expect(image.at(100, 100)).toEqual([40 * SIDES.indexOf(side), 100, 200 - 30 * SIDES.indexOf(side)]);
		}
		expect(frontArrow(direction('left', 90, 0))).toBe('\u2190 front');
		expect(frontArrow(direction('right', 270, 0))).toBe('front \u2192');
		expect(frontArrow(direction('top', 0, 90))).toBe('front \u2193');
		// Seen from the front, the creature's own left is on the right-hand side of the picture.
		const [camera] = fit([{ direction: direction('front', 0, 0), points: [[-8, 0, 0], [8, 8, 0]] }], 100, 100, 5);
		expect(project(camera, [-5, 0, 0])[0]).toBeGreaterThan(project(camera, [5, 0, 0])[0]);
	});

	test('straight views draw texture pixels at a whole size, and one scale holds for all', () => {
		const points: Vec3[] = [[-5, 0, -9], [5, 13, 11]];
		const cameras = fit((['front', 'left', 'front_left'] as const).map((name) => ({ direction: direction(name, VIEWS[name][0], VIEWS[name][1]), points })), 480, 480, 30);
		expect(new Set(cameras.map((c) => c.scale)).size).toBe(1);
		expect(Number.isInteger(cameras[0].scale)).toBe(true);
	});

	test('two faces in one place are striped, touching and buried ones are not', () => {
		const pair = (from: Vec3, to: Vec3) => buildScene(model({ cubes: [cube(1, 'a', { from: [0, 0, 0], to: [8, 8, 8] }), cube(2, 'b', { from, to })] }));
		const fight = draw(pair([2, 2, 0], [6, 6, 8]), 'front', 'clay');
		expect([...fight.clashes.keys()]).toEqual(['a~000001 and b~000002']);
		expect(countOf(fight.image, ALARM)).toBeGreaterThan(500);
		for (const view of ['front', 'front_left', 'top', 'back_right', 'left'] as const) {
			expect(draw(pair([8, 0, 0], [12, 8, 8]), view, 'clay').clashes.size, `side by side, ${view}`).toBe(0);
			expect(draw(pair([2, 8, 2], [6, 12, 6]), view, 'clay').clashes.size, `on top, ${view}`).toBe(0);
			expect(draw(pair([2, 2, 0.02], [6, 6, 8.02]), 'front', 'clay').clashes.size, 'a hair behind').toBe(0);
		}
	});

	test('a silhouette is solid, and holes in the texture are holes in the shape', () => {
		const snapshot = dice();
		const full = countOf(draw(buildScene(snapshot), 'front', 'silhouette').image, INK);
		expect(full).toBeGreaterThan(20_000);
		snapshot.pixels!['t~000009'][3] = 0;
		// Now one looks through the front onto the back.
		expect(countOf(draw(buildScene(snapshot), 'front', 'silhouette').image, INK)).toBeGreaterThan(full * 0.99);
		snapshot.pixels!['t~000009'][2 * 4 + 3] = 0;
		expect(countOf(draw(buildScene(snapshot), 'front', 'silhouette').image, INK)).toBe(0);
	});
});
function countOf(image: Image, color: readonly number[]): number {
	let count = 0;
	for (let i = 0; i < image.data.length; i += 3) if (color.every((v, k) => image.data[i + k] === v)) count++;
	return count;
}

describe('bb_look', () => {
	test('records what was shown, for the stage gates', async () => {
		const { run, runner } = fakeRunner(vision, fixture('creature'));
		await run('bb_look', {});
		await run('bb_look', { show: 'silhouette' });
		await run('bb_look', { show: 'silhouette', only: ['head'], views: ['front'] });
		await run('bb_look', { yaw: 10, pitch: 5 });
		expect(runner.session.looks.map(({ kind, views }) => [kind, views])).toEqual([
			['sheet', ['front_left', 'front', 'left', 'back_right']],
			['silhouette', ['front', 'left', 'front_left', 'top']],
			['silhouette', ['front (partial)']],
			['sheet', ['10/5']],
		]);
	});
	test('says what it cannot do and records nothing then', async () => {
		const { run, runner } = fakeRunner(vision, fixture('creature'));
		expect((await run('bb_look', { views: ['sideways'] })).error).toMatchObject({ code: 'BAD_INPUT' });
		expect((await run('bb_look', { highlight: ['wing'] })).error).toMatchObject({ code: 'NOT_FOUND' });
		expect((await fakeRunner(vision, model()).run('bb_look')).error).toMatchObject({ code: 'NOT_FOUND' });
		expect(runner.session.looks).toEqual([]);
	});
	test('a bone name that is also a cube name means the bone', async () => {
		const { run } = fakeRunner(vision, fixture('creature'));
		expect((await run('bb_look', { highlight: ['tail', 'right_eye'], views: ['back'] })).text).toMatch(/1 = tail~b00008, 2 = right_eye~c00002/);
	});
	test('fits any number of views into a picture a model can take in', async () => {
		const { run } = fakeRunner(vision, fixture('item'));
		for (let n = 1; n <= 8; n++) {
			const [image] = (await run('bb_look', { views: Object.keys(VIEWS).slice(0, n), size: 1024 })).images!;
			expect(Math.max(image.width!, image.height!)).toBeLessThanOrEqual(1568);
		}
	});
	test('uv: planted faults are named, the clean model is not blamed', async () => {
		const clean = (await fakeRunner(vision, fixture('block')).run('bb_look', { show: 'uv' })).text!;
		expect(clean).not.toMatch(/Overlapping|Outside|another size|Nothing painted/);
		const bad = fixture('block');
		const [foot, cage] = bad.cubes;
		foot.faces.north.uv = [0, 0, 24, 2];
		cage.faces.up.uv = [60, 60, 68, 68];
		const text = (await fakeRunner(vision, bad).run('bb_look', { show: 'uv' })).text!;
		expect(text).toMatch(/Overlapping \(magenta\): .*1N/);
		expect(text).toMatch(/Outside the texture: 2U/);
		expect(text).toMatch(/another size than the usual 1x1: 1N 2x1/);
		expect(text).toMatch(/Nothing painted: 2U/);
	});
});

describe('bb_compare', () => {
	const setup = (change: (snapshot: Snapshot) => void) => {
		const old = { ...fixture('creature'), epoch: 'e', rev: 3 };
		const now = { ...fixture('creature'), epoch: 'e', rev: 4 };
		change(now);
		return fakeRunner(vision, now, {
			'vision.recall': ({ rev }: { rev?: number }) => {
				if (rev === undefined) return { revisions: [2, 3, 4] };
				const { pixels, motion: _motion, ...snapshot } = old;
				return reply({ snapshot, meshes: [] }, { files: old.textures.map((t) => ({ mime: 'application/x-rgba', data: pixels![t.ref] })) });
			},
		});
	};
	test('picks the sides where the change shows', async () => {
		const { run } = setup((now) => {
			const tail = now.cubes.find((c) => c.name === 'tail')!;
			tail.to = [tail.to[0], tail.to[1], tail.to[2] + 4];
		});
		const answer = await run('bb_compare');
		expect(answer.text).toContain('Rev 3 compared with rev 4 (now)');
		expect(answer.text).toMatch(/new/);
		// The tail cannot be seen from the front.
		expect(answer.text).not.toMatch(/\bfront:/);
	});
	test('says so when nothing can be seen', async () => {
		const answer = await setup((now) => (now.bones[1].pivot = [0, 7, 2])).run('bb_compare', { views: ['front'], show: 'silhouette' });
		expect(answer.text).toMatch(/pivot/);
		const same = await setup(() => {}).run('bb_compare');
		expect(same.text).toContain('They are the same');
		expect(same.images).toBeUndefined();
	});
});

describe('bb_filmstrip', () => {
	const snapshot = fixture('creature');
	const clip = snapshot.animations.find((a) => a.name.endsWith('bite'))!;
	const motion = snapshot.motion!.find((m) => m.animation === clip.ref)!;

	test('finds the fastest moment of each bone', () => {
		const all = lanes(snapshot, clip, motion);
		expect(all.map((lane) => lane.name).sort()).toEqual(['body', 'head', 'jaw']);
		expect(all.find((lane) => lane.name === 'head')!.peakAt).toBe(7);
		expect(all.find((lane) => lane.name === 'jaw')!.keys).toEqual([0, 7, 9]);
	});
	test('chosen poses include the strike, even when there is room for few', () => {
		const all = lanes(snapshot, clip, motion);
		const times = motion.frames.map((frame) => frame.t);
		const keys = [0, 5, 6, 7, 8, 9, 11, 18];
		for (const count of [4, 6, 8, 12]) {
			const picked = tellingFrames(times, keys, all, count, false);
			expect(picked).toHaveLength(count);
			expect(picked[0]).toBe(0);
			expect(picked.at(-1)).toBe(18);
			expect(picked.some((t) => t === 6 || t === 7)).toBe(true);
			expect(picked.some((t) => t === 8 || t === 9)).toBe(true);
		}
		// The end of a loop is its beginning and not worth a picture.
		expect(tellingFrames(times, [0, 9, 18], all, 5, true)).not.toContain(18);
		expect(tellingFrames([0], [], [], 8, false)).toEqual([0]);
	});
	test('answers with one picture and the facts', async () => {
		const { run, runner } = fakeRunner(vision, fixture('creature'));
		expect((await run('bb_filmstrip')).error).toMatchObject({ code: 'AMBIGUOUS' });
		const answer = await run('bb_filmstrip', { animation: clip.ref, ticks: [0, 6, 8] });
		expect(answer.images).toHaveLength(1);
		expect(answer.text).toMatch(/head~b00002: fastest 4\.\d+ px\/tick at 7/);
		expect(answer.text).toMatch(/Lowest point: y -1\.25 at tick 9/);
		expect(runner.session.looks[0]).toMatchObject({ kind: 'filmstrip', views: [clip.ref, 'left', 'front_left'] });
		expect((await run('bb_filmstrip', { animation: clip.ref, range: [30, 40] })).error).toMatchObject({ code: 'BAD_INPUT' });
	});
	test('a clip of length 0 and a still clip do not break it', async () => {
		const still = fixture('creature');
		still.animations = [{ ...clip, length: 0, tracks: [] }];
		still.motion = [{ ...motion, frames: [{ t: 0, bones: {} }] }];
		expect((await fakeRunner(vision, still).run('bb_filmstrip')).text).toContain('Nothing moves');
	});
	test('no half-empty rows when it can be helped', () => {
		expect([3, 4, 6, 8, 9, 10].map((n) => columnsFor(n, 4))).toEqual([3, 4, 3, 4, 3, 4]);
	});
});

test('a bone rotation moves what hangs on it', () => {
	const snapshot = model({ bones: [bone(1, 'arm', { pivot: [0, 8, 0], rotation: [0, 0, 90] })], cubes: [cube(2, 'hand', { parent: 'arm~000001', from: [-1, 0, -1], to: [1, 8, 1] })] });
	const xs = [...scenePoints(buildScene(snapshot))].map((p) => p[0]);
	expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([0, 8]);
});
