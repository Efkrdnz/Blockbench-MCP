import { readFileSync, rmSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import type { FaceName, Snapshot, Vec3 } from '@bbmcp/contract';
import { bone, cube, fixture, model } from '@bbmcp/contract/fixtures';
import { fakeRunner, reply } from '@bbmcp/server/testing';
import { describe, expect, test } from 'vitest';
import { direction, fit, frontArrow, project, VIEWS, type ViewName } from '../camera.ts';
import { arrange, extentOf } from '../filmstrip.ts';
import { encodeGif } from '../gif.ts';
import { encodePng, hex, Image } from '../image.ts';
import vision from '../index.ts';
import { lanes, tellingFrames } from '../motion.ts';
import { boundsOf, buildScene, scenePoints, shadeOf, type Scene } from '../scene.ts';
import { captionOf, parseViews } from '../studio.ts';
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

/** A GIF decoder of its own, written after the specification, so that the encoder is not measured by itself. */
function readGif(bytes: Uint8Array): { width: number; height: number; loops: boolean; frames: { image: Image; delay: number }[] } {
	const short = (i: number) => bytes[i] | (bytes[i + 1] << 8);
	expect(Buffer.from(bytes.subarray(0, 6)).toString()).toBe('GIF89a');
	const width = short(6), height = short(8), colors = 2 << (bytes[10] & 7);
	const color = (i: number) => [...bytes.subarray(13 + i * 3, 16 + i * 3)] as [number, number, number];
	const frames: { image: Image; delay: number }[] = [];
	const canvas = new Image(width, height);
	let at = 13 + colors * 3, delay = 0, hole = -1, loops = false;
	const blocks = () => {
		const out: number[] = [];
		for (; bytes[at]; at += bytes[at] + 1) out.push(...bytes.subarray(at + 1, at + 1 + bytes[at]));
		at++;
		return out;
	};
	while (bytes[at] !== 0x3b) {
		if (bytes[at] === 0x21) {
			const kind = bytes[at + 1];
			at += 2;
			if (kind === 0xf9) [delay, hole] = [short(at + 2), bytes[at + 1] & 1 ? bytes[at + 4] : -1];
			else loops = Buffer.from(bytes.subarray(at + 1, at + 12)).toString() === 'NETSCAPE2.0';
			blocks();
			continue;
		}
		expect(bytes[at]).toBe(0x2c);
		const [x, y, w, h] = [1, 3, 5, 7].map((i) => short(at + i)), bits = bytes[at + 10];
		at += 11;
		const data = blocks(), pixels: number[] = [], clear = 1 << bits;
		let table: number[][] = [], size = bits + 1, buffer = 0, filled = 0, last: number[] | null = null;
		const reset = () => ((table = Array.from({ length: clear + 2 }, (_, i) => [i])), (size = bits + 1), (last = null));
		reset();
		for (const byte of data) {
			buffer |= byte << filled;
			filled += 8;
			let done = false;
			while (filled >= size) {
				const code = buffer & ((1 << size) - 1);
				buffer >>>= size;
				filled -= size;
				if (code === clear) {
					reset();
					continue;
				}
				if (code === clear + 1) {
					done = true;
					break;
				}
				const run: number[] = table[code] ?? [...last!, last![0]];
				pixels.push(...run);
				if (last && table.length < 4096) table.push([...last, run[0]]);
				if (table.length === 1 << size && size < 12) size++;
				last = run;
			}
			if (done) break;
		}
		expect(pixels).toHaveLength(w * h);
		pixels.forEach((p, i) => p !== hole && canvas.set(x + (i % w), y + Math.floor(i / w), color(p)));
		const image = new Image(width, height);
		image.blit(canvas, 0, 0);
		frames.push({ image, delay });
	}
	return { width, height, loops, frames };
}

describe('GIF', () => {
	test('few colours come back exactly, still pictures included', () => {
		const pictures = [0, 1, 2, 2, 3].map((k) => {
			const image = new Image(37, 23, hex('#cfd5dd'));
			image.rect(3 + 5 * k, 4, 9, 9, hex('#4c7a3e'));
			image.set(5 + 5 * k, 6, hex('#ff2010'));
			return image;
		});
		const gif = readGif(encodeGif(pictures, [5, 5, 10, 5, 60]));
		expect([gif.width, gif.height, gif.loops]).toEqual([37, 23, true]);
		expect(gif.frames.map((f) => f.delay)).toEqual([5, 5, 10, 5, 60]);
		gif.frames.forEach((frame, i) => expect(frame.image).toEqual(pictures[i]));
	});
	test('thousands of colours and a full table: every pixel stays close', () => {
		const noise = (seed: number) => {
			const image = new Image(200, 150);
			let v = seed;
			for (let i = 0; i < image.data.length; i++) image.data[i] = 60 + (((v = (v * 1103515245 + 12345) >>> 0) >>> 16) % 100);
			return image;
		};
		const pictures = [noise(1), noise(2)];
		const { frames } = readGif(encodeGif(pictures, [5, 5]));
		frames.forEach(({ image }, f) => {
			let off = 0;
			image.data.forEach((v, i) => (off += Math.abs(v - pictures[f].data[i])));
			expect(off / image.data.length).toBeLessThan(9);
		});
	});
});

test('sides are as bright as Minecraft makes them', () => {
	expect(([[0, 1, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, -1, 0]] as Vec3[]).map(shadeOf)).toEqual([1, 0.8, 0.8, 0.6, 0.6, 0.5]);
});
test('a free angle is written so that one can read it', () => {
	expect([captionOf(25, 30), captionOf(-40, 15), captionOf(180, 40), captionOf(215, -5), captionOf(0, 0), captionOf(70, 0)]).toEqual([
		'front +25\u00b0 to left, 30\u00b0 above', 'front +40\u00b0 to right, 15\u00b0 above', 'back, 40\u00b0 above', 'back +35\u00b0 to right, 5\u00b0 below', 'front', 'left +20\u00b0 to front',
	]);
});

describe('bb_look', () => {
	test('light is explained once, true colours never need it', async () => {
		const { run } = fakeRunner(vision, fixture('creature'));
		expect((await run('bb_look', { show: 'unlit' })).text).not.toMatch(/Light as in the game/);
		expect((await run('bb_look', {})).text).toMatch(/left and right 60%.*"unlit" has the true colours/);
		expect((await run('bb_look', {})).text).not.toMatch(/Light as in the game/);
	}, 30_000);
	test('a size is honoured, or it says why not', async () => {
		const { run } = fakeRunner(vision, fixture('creature'));
		const wide = async (args: Record<string, unknown>) => { const { images, text } = await run('bb_look', args); return { width: images![0].width!, height: images![0].height!, bytes: images![0].data.length, text: text! }; };
		const usual = await wide({ views: ['left', 'front_left'] }), large = await wide({ views: ['left', 'front_left'], size: 700 });
		const scale = (text: string) => Number(/1 model px = ([\d.]+)/.exec(text)![1]);
		expect(scale(large.text) / scale(usual.text)).toBeGreaterThan(1.2);
		expect(large.text).not.toMatch(/instead of/);
		const single = await wide({ views: ['35/20'], size: 1920 });
		expect(single.width).toBe(1920);
		expect(single.bytes).toBeLessThan(1_000_000);
		expect((await wide({ size: 1500 })).text).toMatch(/px wide instead of 1500/);
	}, 30_000);
	test('game: views turn the model, and what does nothing is named', async () => {
		const { run } = fakeRunner(vision, fixture('creature'));
		const one = await run('bb_look', { show: 'game', views: ['front_left'] }), same = await run('bb_look', { show: 'game' });
		expect(one.images![0].data).toEqual(same.images![0].data);
		const two = await run('bb_look', { show: 'game', views: ['front_left', 'back_left', 'top'], size: 500, focus: ['head'] });
		expect(two.images![0].height).toBeGreaterThan(one.images![0].height! / 2);
		expect(two.images![0].data).not.toEqual(one.images![0].data);
		expect(two.text).toMatch(/One row each: front_left, back_left\./);
		expect(two.text).toMatch(/Not shown: top/);
		expect(two.text).toMatch(/focus, size do nothing/);
	});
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
	test('the silhouette of an empty texture is the solid shape, and nobody is told twice', async () => {
		const bare = fixture('creature'), plain = fixture('creature');
		bare.pixels![bare.textures[0].ref].fill(0);
		for (const c of plain.cubes) for (const side of SIDES) c.faces[side].texture = null;
		const empty = fakeRunner(vision, bare);
		const answer = await empty.run('bb_look', { show: 'silhouette' });
		expect(answer.images![0].data).toEqual((await fakeRunner(vision, plain).run('bb_look', { show: 'silhouette' })).images![0].data);
		expect(answer.text).toMatch(/Still empty: \S+~\w+\./);
		expect(answer.text).not.toMatch(/INVISIBLE|see-through/);
		const first = await empty.run('bb_look', {});
		expect(first.text).not.toMatch(/empty|INVISIBLE/);
		expect(first.text).toContain('Nothing is painted yet');
		expect(first.images![0].data).toEqual((await empty.run('bb_look', { show: 'clay' })).images![0].data);
	});
	test('a part without paint is clay among painted ones, and a pattern names several parts', async () => {
		const model = fixture('creature'), tail = model.cubes.find(({ name }) => name === 'tail')!;
		for (const side of SIDES) tail.faces[side].uv = [60, 60, 61, 61];
		model.pixels![model.textures[0].ref].fill(0, (60 * 64 + 60) * 4, (60 * 64 + 61) * 4);
		const { run } = fakeRunner(vision, model);
		expect((await run('bb_look', { views: ['back'] })).text).toMatch(/tail~\w+\. Drawn as clay here, INVISIBLE in the game/);
		expect((await run('bb_look', { views: ['front'], highlight: ['*_eye'] })).text).toMatch(/1 = (left|right)_eye~\w+, 2 = (left|right)_eye~/);
		expect((await run('bb_look', { focus: ['horn_*'] })).error!.code).toBe('NOT_FOUND');
	});
	test('a model with every face switched off says so', async () => {
		const bare = fixture('creature');
		for (const c of bare.cubes) for (const side of SIDES) c.faces[side].enabled = false;
		expect((await fakeRunner(vision, bare).run('bb_look', {})).error).toMatchObject({ message: expect.stringContaining('switched off'), next: expect.stringContaining('bb_uv') });
	});
	test('faces without paint are named once, and again only after they had paint', async () => {
		const snapshot = dice(), data = snapshot.pixels!['t~000009'];
		const { run, bridge } = fakeRunner(vision, snapshot);
		const paint = (side: FaceName, alpha: number) => {
			data[SIDES.indexOf(side) * 4 + 3] = alpha;
			bridge.snapshot = { ...bridge.snapshot, rev: bridge.snapshot.rev + 1 };
		};
		const said = async () => /New see-through faces, fine if meant: (.*)\./.exec((await run('bb_look', { show: 'unlit' })).text!)?.[1];
		expect(await said()).toBeUndefined();
		paint('down', 0);
		paint('up', 0);
		expect(await said()).toBe('dice~000002 up+down');
		expect(await said()).toBeUndefined();
		paint('north', 0);
		expect(await said()).toBe('dice~000002 north');
		paint('up', 255);
		expect(await said()).toBeUndefined();
		paint('up', 0);
		expect(await said()).toBe('dice~000002 up');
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
	test('any number of poses, one view or two, makes a picture that is not scaled down', async () => {
		const boar = [{ x: -20, y: -24, width: 44, height: 25 }, { x: -22, y: -26, width: 40, height: 33 }];
		for (const extents of [boar, boar.slice(0, 1)]) {
			for (const count of [3, 5, 8, 11, 15, 25]) {
				const plan = arrange(extents, count, 282);
				expect(plan.width).toBeLessThanOrEqual(1568);
				expect(plan.height).toBeLessThanOrEqual(1176);
				if (count > 4) expect(plan.width / plan.height, `${extents.length} views, ${count} poses`).toBeGreaterThan(1.1);
				if (count > 4) expect(plan.width / plan.height, `${extents.length} views, ${count} poses`).toBeLessThan(2.1);
				expect(plan.columns * Math.ceil(count / plan.columns)).toBeGreaterThanOrEqual(count);
			}
		}
		// 14 poses from two sides used to be a column of 642 x 2980.
		expect(arrange(boar, 15, 282).cells[0].width).toBeGreaterThan(210);
		const asked = arrange(boar, 4, 282, 300);
		expect([Math.round(asked.cells[0].width), asked.smaller]).toEqual([300, false]);
		expect(arrange(boar, 24, 282, 800).smaller).toBe(true);
		const { images } = await fakeRunner(vision, fixture('creature')).run('bb_filmstrip', { animation: clip.ref, count: 14 });
		expect(images![0].width! / images![0].height!).toBeGreaterThan(1.2);
	});
	test('the eyes of a player show the model as large as a straight view does', () => {
		const points = [...scenePoints(buildScene(fixture('creature')))];
		const bounds = boundsOf(points)!;
		const [left, player, corner] = parseViews(['left', 'player', 'front_left']).map((request) => extentOf(request.direction(bounds), points));
		expect(player.width / corner.width).toBeGreaterThan(0.8);
		expect(player.width / corner.width).toBeLessThan(1.4);
		expect([left.zoom, corner.zoom]).toEqual([1, 1]);
		// Nearly as far away as the player stands.
		expect(player.zoom).toBeGreaterThan(48);
	});
	test('saves a GIF inside the project folder and never over another file', async () => {
		const { run } = fakeRunner(vision, fixture('creature'));
		const path = `.cache/test-${process.pid}.gif`;
		try {
			const answer = await run('bb_filmstrip', { animation: clip.ref, ticks: [0, 8], gif: { path, size: 200 } });
			expect(answer.text).toMatch(/Saved a GIF of 19 pictures at 20 per second, 200 x \d+.*Tell the user/);
			const { frames, width } = readGif(readFileSync(path));
			expect(width).toBe(200);
			expect(frames.map(({ delay }) => delay)).toEqual([...Array(18).fill(5), 60]);
			expect(frames[8].image.data).not.toEqual(frames[0].image.data);
			expect((await run('bb_filmstrip', { animation: clip.ref, gif: { path } })).error).toMatchObject({ code: 'BAD_INPUT' });
			expect((await run('bb_filmstrip', { animation: clip.ref, gif: { path: '../../x.gif' } })).error).toMatchObject({ code: 'BAD_INPUT' });
			expect((await run('bb_filmstrip', { animation: clip.ref, gif: { path: 'x.png' } })).error).toMatchObject({ code: 'BAD_INPUT' });
			const idle = await run('bb_filmstrip', { animation: 'animation.creature.idle', gif: { path, overwrite: true, view: 'left', size: 160 } });
			expect(idle.text).toMatch(/GIF of 40 pictures/);
			expect(idle.text).not.toMatch(/Tell the user/);
		} finally {
			rmSync(path, { force: true });
		}
	});
});

test('a bone rotation moves what hangs on it', () => {
	const snapshot = model({ bones: [bone(1, 'arm', { pivot: [0, 8, 0], rotation: [0, 0, 90] })], cubes: [cube(2, 'hand', { parent: 'arm~000001', from: [-1, 0, -1], to: [1, 8, 1] })] });
	const xs = [...scenePoints(buildScene(snapshot))].map((p) => p[0]);
	expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([0, 8]);
});
