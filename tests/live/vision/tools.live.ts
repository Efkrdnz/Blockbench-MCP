import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig, type ToolAnswer } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/vision', { recursive: true });
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

/** For a human or an AI to look at. */
function keep(name: string, answer: ToolAnswer): void {
	answer.images.forEach((image, i) => writeFileSync(`.cache/vision/${name}${i ? `-${i + 1}` : ''}.png`, image.data));
}
const size = ({ data }: { data: Buffer }) => [data.readUInt32BE(16), data.readUInt32BE(20)];

/** Everything about the user's screen that a careless tool would disturb. */
const desk = async () => {
	const state = await rig.bb.eval(() => {
		const { Preview, Timeline, Animation } = window as any;
		const preview = Preview.selected;
		return {
			camera: [preview.camera.position.toArray(), preview.camera.quaternion.toArray(), preview.camera.zoom, preview.controls.target.toArray(), preview.isOrtho],
			canvases: Preview.all.map((p: any) => [p.canvas.width, p.canvas.height]),
			selected: [Outliner.selected.map((e) => e.name), Group.all.filter((g) => g.selected).map((g) => g.name), Texture.selected?.name],
			keys: Timeline.selected?.length,
			mode: Modes.selected.id,
			tool: (window as any).Toolbox.selected.id,
			time: Timeline.time,
			clip: Animation.selected?.name,
			pose: Group.all.map((g: any) => [...g.mesh.rotation.toArray().slice(0, 3), ...g.mesh.position.toArray()]),
			visible: Outliner.elements.map((e) => e.visibility),
			undo: [Undo.index, Undo.history.length, !!Undo.current_save],
			saved: (Project as any).saved,
			project: (Project as any).name,
		};
	});
	// The orbit controls recompute the camera every frame and drift by 1e-14.
	return JSON.parse(JSON.stringify(state, (_key, value) => (typeof value === 'number' ? Math.round(value * 1e6) / 1e6 + 0 : value)));
};

const CALLS: [string, Record<string, unknown>][] = [
	['bb_look', {}],
	['bb_look', { show: 'silhouette', scale_with: ['player', 'door', 'block'] }],
	['bb_look', { show: 'uv' }],
	['bb_look', { show: 'rig' }],
	['bb_look', { show: 'game' }],
	['bb_look', { views: ['user', 'player'], highlight: ['selection', 'head'] }],
	['bb_look', { animation: 'animation.creature.bite', tick: 7, focus: ['jaw'], show: 'clay' }],
	['bb_compare', { from: 0 }],
	['bb_filmstrip', { animation: 'animation.creature.bite' }],
];

test.each(['edit', 'paint', 'animate'])('nothing on the user\'s screen moves in %s mode', async (mode) => {
	await rig.open('creature');
	await rig.user('Move', () => {
		Cube.all.find((c) => c.name === 'torso')!.to[1] += 1;
	});
	await rig.bb.eval((mode: string) => {
		const { Preview, Timeline, Animation } = window as any;
		Preview.selected.camera.position.set(-31, 22, -47);
		Preview.selected.controls.target.set(1, 6, 2);
		Preview.selected.controls.update();
		Modes.options[mode].select();
		if (mode === 'animate') {
			Animation.all.find((a: any) => a.name.endsWith('idle')).select();
			Timeline.setTime(0.65);
			Animator.preview();
		}
		(mode === 'animate' ? Group.all.find((g) => g.name === 'head') : Cube.all.find((c) => c.name === 'skull'))!.select();
		return new Promise((resolve) => setTimeout(resolve, 150));
	}, mode);
	const before = await desk();
	expect(before.mode).toBe(mode);
	const { rev } = (await rig.tool('bb_context')).envelope;
	for (const [tool, args] of CALLS) {
		const answer = await rig.tool(tool, args);
		keep(`${mode}-${CALLS.findIndex((c) => c[1] === args)}-${tool}`, answer);
		expect(answer.images.length, `${tool} ${JSON.stringify(args)}`).toBeGreaterThan(0);
		for (const image of answer.images) expect(Math.max(...size(image))).toBeLessThanOrEqual(1568);
		expect(answer.envelope.changed).toBeUndefined();
		expect(answer.envelope.rev).toBe(rev);
		expect(await desk(), `${tool} ${JSON.stringify(args)}`).toEqual(before);
	}
	expect(rig.bb.dialogs).toEqual([]);
});

test('looking works while the user drags, and leaves the open undo step alone', async () => {
	await rig.open('creature');
	await rig.bb.eval(() => {
		const cube = Cube.all.find((c) => c.name === 'skull')!;
		Undo.initEdit({ elements: [cube] });
		cube.to[1] += 3;
	});
	expect((await rig.tool('bb_look', { views: ['front'] })).images).toHaveLength(1);
	expect(await rig.bb.eval(() => !!Undo.current_save)).toBe(true);
	await rig.bb.eval(() => void Undo.finishEdit('Drag'));
	expect(await rig.bb.eval(() => Undo.history.length)).toBe(1);
});

test('the same model gives the same picture, byte by byte, whatever the user\'s screen shows', async () => {
	await rig.open('creature');
	const shots = async () => [(await rig.tool('bb_look')).images[0], (await rig.tool('bb_look', { show: 'silhouette' })).images[0], (await rig.tool('bb_filmstrip', { animation: 'animation.creature.idle' })).images[0]];
	const first = await shots();
	await rig.bb.eval(() => {
		Modes.options.animate.select();
		(window as any).BarItems.view_mode.set('wireframe');
		(window as any).BarItems.view_mode.onChange();
		Cube.all[0].select();
	});
	const second = await shots();
	await rig.bb.eval(() => {
		(window as any).BarItems.view_mode.set('textured');
		(window as any).BarItems.view_mode.onChange();
	});
	await rig.reset();
	await rig.open('creature');
	const third = await shots();
	for (const [i, picture] of first.entries()) {
		expect(second[i].data.equals(picture.data)).toBe(true);
		expect(third[i].data.equals(picture.data)).toBe(true);
	}
});

/** A minimised window gets no animation frames and must not be needed for drawing. A real one cannot be minimised on the test screen. */
test('works without the window being drawn', async () => {
	await rig.open('creature');
	await rig.bb.eval(() => {
		const w = window as any;
		w.__raf = w.requestAnimationFrame;
		// Kept, not dropped: one of them is the loop that draws the window and refreshes the toolbars.
		w.__held = [];
		w.requestAnimationFrame = (then: FrameRequestCallback) => w.__held.push(then);
		w.__draws = 0;
		for (const kind of [WebGLRenderingContext, WebGL2RenderingContext]) {
			for (const name of ['drawElements', 'drawArrays'] as const) {
				const original = (kind.prototype as any)[name];
				(kind.prototype as any)[name] = function (...args: unknown[]) {
					w.__draws++;
					return original.apply(this, args);
				};
				(w.__restore ??= []).push(() => ((kind.prototype as any)[name] = original));
			}
		}
		// Frames that were already asked for.
		return new Promise((resolve) => setTimeout(resolve, 200)).then(() => (w.__draws = 0));
	});
	try {
		for (const [tool, args] of CALLS.filter(([, args]) => !JSON.stringify(args).includes('selection') && args.from === undefined)) expect((await rig.tool(tool, args)).images.length).toBeGreaterThan(0);
		expect(await rig.bb.eval(() => (window as any).__draws)).toBe(0);
	} finally {
		await rig.bb.eval(() => {
			const w = window as any;
			for (const undo of w.__restore) undo();
			w.requestAnimationFrame = w.__raf;
			for (const then of w.__held) w.requestAnimationFrame(then);
			w.__held = [];
		});
	}
});

test('compare: user edits, own edits, undo, textures, any two revisions', async () => {
	await rig.open('creature');
	await rig.tool('bb_look');
	await rig.user('Raise head', () => {
		for (const cube of Cube.all.filter((c) => ['skull', 'left_eye', 'right_eye'].includes(c.name))) {
			cube.from[1] += 2;
			cube.to[1] += 2;
		}
	});
	// No argument: what has changed since I looked?
	const edited = await rig.tool('bb_compare');
	keep('compare-user', edited);
	expect(edited.text).toContain('Rev 0 compared with rev 1 (now)');
	expect(edited.text).toContain('THE USER EDITED');
	expect(edited.text).toMatch(/\d gone/);
	expect(edited.text).toMatch(/skull~\w+: from/);

	await rig.tool('bb_build', { label: 'spike', cubes: [{ name: 'spike', bone: 'body', from: [-1, 10, 2], size: [2, 3, 2], uv: [12, 1] }] });
	await rig.user('Paint', () => {
		const t = Texture.all[0];
		t.ctx.fillStyle = '#ff2010';
		t.ctx.fillRect(6, 24, 3, 2);
		t.updateChangesAfterEdit();
	});
	const painted = await rig.tool('bb_compare', { from: 2, views: ['front'] });
	keep('compare-paint', painted);
	expect(painted.images).toHaveLength(2);
	expect(painted.text).toContain('6 px differ');
	expect(painted.text).toMatch(/front: [\d.]+ recoloured\./);

	// Undo brings the pixels back, and the picture says so.
	await rig.bb.eval(() => void (Undo as any).undo());
	await rig.tool('bb_undo');
	const back = await rig.tool('bb_compare', { from: 1 });
	expect(back.text).toContain('They are the same');
	expect(back.images).toHaveLength(0);
	// What was undone can still be shown.
	const old = await rig.tool('bb_compare', { from: 1, to: 2, show: 'silhouette' });
	keep('compare-old', old);
	expect(old.text).toMatch(/\+ cube spike~/);
	expect(old.text).toMatch(/\d new/);

	const missing = await rig.attempt('bb_compare', { from: 99 });
	expect(missing.envelope.error).toMatchObject({ code: 'NOT_FOUND' });
	expect(missing.envelope.error!.next).toMatch(/^Kept: 0-\d/);

	// Another AI can look back as well.
	const other = await rig.another();
	expect((await other.tool('bb_compare', { from: 0, to: 1 })).images.length).toBe(1);
});

test('a clip becomes a GIF in the project folder', async () => {
	await rig.open('creature');
	const answer = await rig.tool('bb_filmstrip', { animation: 'animation.creature.bite', count: 12, gif: { path: 'previews/bite.gif', overwrite: true } });
	keep('filmstrip-12', answer);
	const [width, height] = size(answer.images[0]);
	expect(width / height).toBeGreaterThan(1.1);
	const path = /kB: (.*?\.gif)/.exec(answer.text)![1];
	const gif = readFileSync(path);
	writeFileSync('.cache/vision/bite.gif', gif);
	expect(gif.subarray(0, 6).toString()).toBe('GIF89a');
	expect(gif.readUInt16LE(6)).toBe(480);
	expect(gif.at(-1)).toBe(0x3b);
	expect((await rig.attempt('bb_filmstrip', { animation: 'animation.creature.bite', gif: { path: 'previews/bite.gif' } })).envelope.error).toMatchObject({ code: 'BAD_INPUT' });
});

test('planted flaws can be seen', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'flaws', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', {
		label: 'flaws', bones: [{ name: 'body', pivot: [0, 0, 0] }],
		cubes: [
			{ name: 'crate', bone: 'body', from: [-4, 0, -4], size: [8, 8, 8], uv: [0, 0] },
			{ name: 'belt', bone: 'body', from: [-3, 2, -4], size: [6, 2, 8], uv: [0, 16] },
		],
	});
	const clay = await rig.tool('bb_look', { show: 'clay' });
	keep('flaw-clash', clay);
	expect(clay.text).toMatch(/Faces in the same place.*belt~\w+ and crate~\w+/);
	await rig.user('Paint', () => {
		const t = new Texture({ name: 'skin.png' });
		t.canvas.width = t.width = t.canvas.height = t.height = 32;
		(t as any).internal = true;
		t.ctx.fillStyle = '#88aa55';
		t.ctx.fillRect(0, 0, 32, 15);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
	});
	const bare = await rig.tool('bb_look');
	keep('flaw-bare', bare);
	expect(bare.text).toMatch(/belt~.*INVISIBLE/);
	const uv = await rig.tool('bb_look', { show: 'uv' });
	keep('flaw-uv', uv);
	expect(uv.images).toHaveLength(2);
	expect(uv.text).toMatch(/Nothing painted: 2N/);
});

test('a big model answers quickly', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'big', target: 'geckolib4.entity', texture_size: [256, 256] });
	await rig.user('Build', () => {
		for (let i = 0; i < 200; i++) new Cube({ name: `c${i}`, from: [(i % 10) * 6 - 30, Math.floor(i / 50) * 7, (Math.floor(i / 10) % 5) * 6 - 15], to: [(i % 10) * 6 - 25, Math.floor(i / 50) * 7 + 5, (Math.floor(i / 10) % 5) * 6 - 9], box_uv: true, uv_offset: [(i % 8) * 24, Math.floor(i / 8) * 10], rotation: [i, i * 2, 0] }).init();
	});
	const start = Date.now();
	keep('big', await rig.tool('bb_look'));
	const took = Date.now() - start;
	console.log(`200 cubes, four views: ${took} ms`);
	expect(took).toBeLessThan(8000);
});

test('Blockbench reported no errors of ours', () => {
	expect((rig.bb.errors as string[]).filter((error) => !error.includes('bundle.js'))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
});
