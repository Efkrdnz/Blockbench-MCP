import { mkdirSync, writeFileSync } from 'node:fs';
import { FIXTURES, fixture, fixturePath, serialise, type FixtureName } from '@bbmcp/contract/fixtures';
import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { snapshotSchema } from '@bbmcp/contract/schemas';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

/**
 * Without BBMCP_WRITE_FIXTURES: opens every fixture and checks that Blockbench still says what the JSON says.
 * With it (`npm run fixtures`): builds the models again and writes both files.
 */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

async function read(): Promise<Snapshot> {
	const { result } = await rig.plugin('core.snapshot');
	const snapshot = result.snapshot as Snapshot;
	const { files } = await rig.plugin('core.pixels', { textures: snapshot.textures.map((t) => t.ref) });
	snapshot.pixels = Object.fromEntries(snapshot.textures.map((t, i) => [t.ref, files[i].data]));
	snapshot.motion = (await rig.plugin('core.motion', { animations: snapshot.animations.map((a) => a.ref) })).result.motion;
	delete snapshot.project.savePath;
	snapshot.project.saved = true;
	return snapshot;
}

if (process.env.BBMCP_WRITE_FIXTURES) {
	test.each(FIXTURES)('write %s', async (name) => {
		await RECIPES[name]();
		const { content } = (await rig.plugin('core.compile')).result;
		writeFileSync(fixturePath(name, 'bbmodel'), content);
		await rig.reset();
		await rig.open(name);
		const snapshot = await read();
		snapshotSchema.parse(snapshot);
		writeFileSync(fixturePath(name, 'json'), serialise(snapshot));
	});
} else {
	test.each(FIXTURES)('%s is what Blockbench says', async (name) => {
		await rig.open(name);
		expect((await rig.tool('bb_context')).envelope.rev).toBe(0);
		const now = { ...(await read()), epoch: 'fixture', rev: 0 };
		const stored = fixture(name);
		// The project gets a new identity each time it is opened.
		now.project = { ...now.project, uuid: stored.project.uuid, ref: stored.project.ref };
		expect(now).toEqual(stored);
		// For a human to look at.
		mkdirSync('.cache', { recursive: true });
		writeFileSync(`.cache/${name}.png`, (await rig.tool('bb_look', { yaw: 35 })).images[0].data);
	});
}

type Part = [name: string, bone: string | null, from: Vec3, size: Vec3, uv?: [number, number], rotation?: Vec3];
/** Builds with fixed ids, so that writing the fixtures again gives small differences. */
async function build(name: string, target: string, uv: [number, number], bones: [string, string | null, Vec3, Vec3?][], cubes: Part[]) {
	await rig.tool('bb_project', { action: 'new', name, target, texture_size: uv });
	await rig.user('Build', (bones: any[], cubes: Part[]) => {
		const id = (n: number, kind: string) => `${kind}${n.toString(16).padStart(5, '0')}00-0000-4000-8000-000000000000`;
		const made: Record<string, BB.Group> = {};
		bones.forEach(([name, parent, origin, rotation], i) => {
			made[name] = new Group({ name, origin, rotation: rotation ?? [0, 0, 0] }, id(i, 'b')).addTo(parent ? made[parent] : 'root').init();
		});
		cubes.forEach(([name, bone, from, size, uv, rotation], i) => {
			const to = from.map((v, a) => v + size[a]);
			new Cube({ name, from, to, origin: from.map((v, a) => (v + to[a]) / 2), rotation: rotation ?? [0, 0, 0], box_uv: (Project as any).box_uv, uv_offset: uv ?? [0, 0] }, id(i, 'c')).addTo(bone ? made[bone] : 'root').init();
		});
	}, bones, cubes);
}
/** Flat colours with a light top edge and a dark bottom edge per face, plus a few two-pixel marks. */
async function paint(name: string, size: number, ramps: Record<string, [string, string, string]>) {
	await rig.user('Paint', async (name: string, size: number, ramps: Record<string, [string, string, string]>) => {
		const t = new Texture({ name: `${name}.png` }, `a0000000-0000-4000-8000-000000000000`);
		t.canvas.width = t.width = size;
		t.canvas.height = t.height = size;
		t.internal = true;
		for (const cube of Cube.all) {
			const [dark, base, light] = ramps[cube.name.replace(/^(left|right)_/, '')] ?? ramps.default;
			for (const [f, face] of Object.values(cube.faces).entries()) {
				const scale = size / (Project as any).texture_width;
				const [x1, y1, x2, y2] = face.uv.map((v) => v * scale);
				const [x, y, w, h] = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
				t.ctx.fillStyle = base;
				t.ctx.fillRect(x, y, w, h);
				t.ctx.fillStyle = light;
				t.ctx.fillRect(x, y, w, 1);
				if (h > 2) {
					t.ctx.fillStyle = dark;
					t.ctx.fillRect(x, y + h - 1, w, 1);
					if (w > 4 && h > 4) t.ctx.fillRect(x + 1 + (f % 3), y + 2, 2, 1);
				}
			}
		}
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const cube of Cube.all) for (const face of Object.values(cube.faces)) face.texture = t.uuid;
	}, name, size, ramps);
	await rig.tool('bb_context');
}
/** Per-face UV, packed in rows at one pixel per unit. */
const unwrap = () =>
	rig.user('Unwrap', () => {
		let x = 0, y = 0, row = 0;
		const width = (Project as any).texture_width;
		for (const cube of Cube.all) {
			const [w, h, d] = cube.size();
			for (const [name, a, b] of [['north', w, h], ['east', d, h], ['south', w, h], ['west', d, h], ['up', w, d], ['down', w, d]] as [keyof typeof cube.faces, number, number][]) {
				if (x + a > width) [x, y, row] = [0, y + row, 0];
				cube.faces[name].uv = [x, y, x + a, y + b];
				x += a;
				row = Math.max(row, b);
			}
		}
	});

const RECIPES: Record<FixtureName, () => Promise<void>> = {
	async creature() {
		await build('creature', 'geckolib4.entity', [64, 64],
			[
				['root', null, [0, 0, 0]],
				['body', 'root', [0, 6, 2], [-10, 0, 0]],
				['head', 'body', [0, 9, -4]],
				['jaw', 'head', [0, 8, -3]],
				['right_front_leg', 'body', [4, 6, -2]],
				['left_front_leg', 'body', [-4, 6, -2]],
				['right_back_leg', 'root', [5, 5, 5]],
				['left_back_leg', 'root', [-5, 5, 5]],
				['tail', 'body', [0, 7, 7]],
			],
			[
				['torso', 'body', [-5, 4, -4], [10, 6, 11], [0, 0]],
				['skull', 'head', [-4, 7, -9], [8, 5, 6], [0, 17]],
				['right_eye', 'head', [2, 11, -8], [3, 3, 3], [28, 17]],
				['left_eye', 'head', [-5, 11, -8], [3, 3, 3], [28, 17]],
				['jaw', 'jaw', [-4, 5, -9], [8, 2, 6], [0, 28]],
				['right_front_leg', 'right_front_leg', [3, 0, -3], [3, 6, 3], [0, 36]],
				['left_front_leg', 'left_front_leg', [-6, 0, -3], [3, 6, 3], [0, 36]],
				['right_back_leg', 'right_back_leg', [4, 0, 2], [3, 5, 6], [12, 36]],
				['left_back_leg', 'left_back_leg', [-7, 0, 2], [3, 5, 6], [12, 36]],
				['tail', 'tail', [-1, 6, 7], [2, 2, 5], [30, 36]],
			],
		);
		await paint('creature', 64, { default: ['#2f4a35', '#4d7345', '#83a452'], eye: ['#8a4a1c', '#d98f2b', '#f3cf5a'], jaw: ['#8f8450', '#c4b873', '#e4dea0'] });
		await rig.user('Animate', () => {
			const { Animation } = window as any;
			let n = 0;
			const add = (clip: any, bone: string, channel: string, keys: [number, number, number, number, string?][]) => {
				const animator = clip.getBoneAnimator(Group.all.find((g) => g.name === bone));
				for (const [tick, x, y, z, easing] of keys) animator.addKeyframe({ channel, time: tick / 20, interpolation: 'linear', data_points: [{ x, y, z }], ...(easing ? { easing } : {}) }, `e${(n++).toString(16).padStart(7, '0')}-0000-4000-8000-000000000000`);
			};
			const make = (index: number, data: object) => {
				const clip = new Animation(data);
				clip.uuid = `f0000${index}00-0000-4000-8000-000000000000`;
				return clip.add(false);
			};
			const idle = make(1, { name: 'animation.creature.idle', length: 2, loop: 'loop' });
			add(idle, 'body', 'position', [[0, 0, 0, 0], [22, 0, 0.5, 0, 'easeInOutSine'], [40, 0, 0, 0, 'easeInOutSine']]);
			add(idle, 'head', 'rotation', [[0, 0, 0, 0], [25, -4, 0, 0, 'easeInOutSine'], [40, 0, 0, 0, 'easeInOutSine']]);
			add(idle, 'tail', 'rotation', [[0, 0, -6, 0], [18, 0, 8, 0, 'easeInOutSine'], [40, 0, -6, 0, 'easeInOutSine']]);
			const bite = make(2, { name: 'animation.creature.bite', length: 0.9, loop: 'once' });
			add(bite, 'head', 'rotation', [[0, 0, 0, 0], [6, 14, 0, 0, 'easeOutQuad'], [8, -22, 0, 0, 'easeInCubic'], [11, -16, 0, 0], [18, 0, 0, 0, 'easeInOutQuad']]);
			add(bite, 'jaw', 'rotation', [[0, 0, 0, 0], [7, 30, 0, 0, 'easeOutQuad'], [9, 0, 0, 0, 'easeInQuad']]);
			add(bite, 'body', 'rotation', [[0, 0, 0, 0], [5, 6, 0, 0, 'easeOutQuad'], [9, -8, 0, 0, 'easeInQuad'], [18, 0, 0, 0, 'easeInOutQuad']]);
		});
	},
	async block() {
		await build('block', 'java_block.1_20_1', [64, 64], [], [
			['foot', null, [2, 0, 2], [12, 2, 12]],
			['cage', null, [4, 2, 4], [8, 9, 8]],
			['roof', null, [3, 11, 3], [10, 2, 10]],
			['handle', null, [6, 13, 7], [4, 3, 2]],
			['brace', null, [12, 2, 7], [1, 9, 2], undefined, [0, 0, 22.5]],
		]);
		await unwrap();
		await paint('block', 64, { default: ['#3b3a45', '#5b5a66', '#85838c'], cage: ['#b0561f', '#e8973a', '#ffd873'] });
	},
	async item() {
		await build('item', 'java_block.1_21_1', [64, 64], [], [
			['grip', null, [7, 0, 7], [2, 8, 2]],
			['guard', null, [4, 8, 6], [8, 2, 4]],
			['blade', null, [6, 10, 7], [4, 16, 2]],
			['barb', null, [9, 20, 7], [3, 2, 2], undefined, [0, 0, 45]],
		]);
		await unwrap();
		await paint('item', 64, { default: ['#4a5a6e', '#8296a5', '#c3d3d4'], grip: ['#3d2320', '#6b3f2b', '#93603a'], guard: ['#7a4a1c', '#b98330', '#e6c35c'] });
	},
};
