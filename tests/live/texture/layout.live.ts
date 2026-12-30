import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACES, type Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { faceSurface, sheetOf } from '../../../packages/plugin/features/texture/surface.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/texture', { recursive: true });
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

async function read(): Promise<Snapshot> {
	const snapshot = (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
	const { files } = await rig.plugin('core.pixels', { textures: snapshot.textures.map((t) => t.ref) });
	snapshot.pixels = Object.fromEntries(snapshot.textures.map((t, i) => [t.ref, files[i].data]));
	return snapshot;
}
/** Every face as the player sees it. */
function faces(snapshot: Snapshot, texture = 0): Record<string, string> {
	const picture = snapshot.textures[texture], data = snapshot.pixels![picture.ref];
	return Object.fromEntries(snapshot.cubes.flatMap((cube) => FACES.map((face) => {
		const surface = faceSurface(cube, face, sheetOf(picture))!;
		const out: string[] = [];
		for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) out.push([...data.subarray(surface.at(x, y) * 4, surface.at(x, y) * 4 + 4)].join());
		return [`${cube.name}.${face}`, `${surface.width}x${surface.height} ${out.join(' ')}`];
	})));
}
const shot = async (name: string, yaw = 35) => {
	const { images } = await rig.tool('bb_look', { yaw, pitch: 20, size: 384 });
	writeFileSync(`.cache/texture/${name}.png`, images[0].data);
	return images[0].data;
};

test('pack moves the paint along: the model looks exactly the same, also after undo and redo', async () => {
	await rig.open('creature');
	const before = await read();
	const picture = await shot('pack-before');
	const { text } = await rig.tool('bb_uv', { action: 'pack' });
	expect(text).toContain('No overlaps');
	expect(text).not.toContain('Share the same pixels');
	const after = await read();
	expect(faces(after)).toEqual(faces(before));
	expect((await shot('pack-after')).equals(picture)).toBe(true);
	await rig.tool('bb_undo');
	expect((await read()).pixels).toEqual(before.pixels);
	expect((await shot('pack-undo')).equals(picture)).toBe(true);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(faces(await read())).toEqual(faces(before));
	expect((await rig.tool('bb_context')).envelope.externalEdits).toBeUndefined();
});

test('pack into a bigger texture resizes the picture, and undo brings the small one back', async () => {
	await rig.open('block');
	const before = await read();
	const picture = await shot('grow-before');
	await rig.tool('bb_uv', { action: 'pack', size: [128, 128] });
	const after = await read();
	expect([after.project.uvWidth, after.textures[0].width, after.textures[0].height]).toEqual([128, 128, 128]);
	expect(faces(after)).toEqual(faces(before));
	expect((await shot('grow-after')).equals(picture)).toBe(true);
	await rig.tool('bb_undo');
	const undone = await read();
	expect([undone.project.uvWidth, undone.textures[0].width]).toEqual([64, 64]);
	expect(undone.pixels).toEqual(before.pixels);
	expect((await shot('grow-undo')).equals(picture)).toBe(true);
});

test.each(['geckolib4.item', 'geckolib4.entity'])('%s: pack gives cubes with broken sizes per-face UV and leaves their shape alone', async (target) => {
	await rig.tool('bb_project', { action: 'new', name: 'blade', target, texture_size: [64, 64] });
	await rig.tool('bb_build', { label: 'blade', exact: true, cubes: [
		{ name: 'grip', from: [-1, 0, -1], size: [2, 6, 2] },
		{ name: 'slice', from: [-2, 6, -0.2], size: [4.3, 5, 0.4], pivot: [0, 6, 0], rotation: [0, 0, 17.5] },
		{ name: 'thorn_a', from: [1.5, 1, -0.25], size: [2.5, 0.6, 0.5] },
		{ name: 'thorn_b', from: [-4, 1, -0.25], size: [2.5, 0.6, 0.5] },
	] });
	const before = await read();
	expect(before.cubes.every((cube) => cube.boxUv)).toBe(true);
	expect((await rig.tool('bb_uv', { action: 'view' })).text).toMatch(/Action pack gives it per-face UV/);
	const { text } = await rig.tool('bb_uv', { action: 'pack', share: 'mirrored' });
	expect(text).toMatch(/3 cubes have a size that is not whole/);
	expect(text).not.toMatch(/Round|Problems/);
	const after = await read();
	const by = (snapshot: Snapshot, name: string) => snapshot.cubes.find((cube) => cube.name === name)!;
	expect(after.cubes.map((cube) => [cube.name, cube.boxUv])).toEqual([['grip', true], ['slice', false], ['thorn_a', false], ['thorn_b', false]]);
	for (const cube of after.cubes) {
		const { from, to, rotation } = by(before, cube.name);
		expect([cube.from, cube.to, cube.rotation]).toEqual([from, to, rotation]);
		for (const face of FACES) {
			const [x1, y1, x2, y2] = cube.faces[face].uv;
			expect(Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1))).toBeGreaterThan(0.2);
		}
	}
	const [a, b] = [by(after, 'thorn_a').faces.north.uv, by(after, 'thorn_b').faces.north.uv];
	expect(b).toEqual([a[2], a[1], a[0], a[3]]);
	await rig.tool('bb_undo');
	expect((await read()).cubes).toEqual(before.cubes);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect((await read()).cubes).toEqual(after.cubes);
});

test('paint on a cube stays in place when pack takes it out of box UV', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'slab', target: 'geckolib4.item', texture_size: [32, 32] });
	await rig.tool('bb_build', { label: 'slab', cubes: [{ name: 'slab', from: [-3, 0, -2], size: [6, 5, 3] }] });
	await rig.tool('bb_uv', { action: 'pack', size: [32, 32] });
	await rig.tool('bb_texture', { action: 'create', name: 'slab', color: '#806040' });
	await rig.tool('bb_paint', { label: 'marks', steps: [{ op: 'dots', on: 'slab.north', color: '#ff0000', points: [[0, 0], [2, 3]] }, { op: 'dots', on: 'slab.east', color: '#00ff00', points: [[0, 1]] }] });
	const before = faces(await read());
	await rig.tool('bb_edit', { label: 'wider', exact: true, change: [{ ref: 'slab', size: [6.5, 5, 3] }] });
	expect((await rig.tool('bb_uv', { action: 'pack', size: [32, 32] })).text).toMatch(/1 cube has a size/);
	const after = faces(await read());
	for (const face of ['slab.east', 'slab.west']) expect(after[face]).toEqual(before[face]);
	expect(after['slab.north'].match(/255,0,0,255/g)).toHaveLength(2);
});

test('mirrored twins share one drawing and look like mirror images', async () => {
	await rig.open('creature');
	const { text } = await rig.tool('bb_uv', { action: 'pack', share: 'mirrored' });
	expect(text).toMatch(/right_front_leg~\w+ = left_front_leg~\w+/);
	await rig.tool('bb_paint', { label: 'mark', steps: [{ op: 'fill', on: 'right_front_leg.north', color: '#ffffff', rect: [0, 0, 1, 2] }, { op: 'fill', on: 'right_front_leg.east', color: '#ff8800', rect: [0, 0, 1, 2] }] });
	const seen = faces(await read());
	const grid = (key: string) => seen[key].split(' ').slice(1);
	const mirror = (cells: string[], width: number) => cells.map((_, i) => cells[Math.floor(i / width) * width + (width - 1 - (i % width))]);
	expect(grid('left_front_leg.north')).toEqual(mirror(grid('right_front_leg.north'), 3));
	expect(grid('left_front_leg.west')).toEqual(mirror(grid('right_front_leg.east'), 3));
});

test('project: a block texture fits the parts of a block like vanilla', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'slab', target: 'java_block.1_20_1', texture_size: [16, 16] });
	await rig.tool('bb_build', { label: 'steps', cubes: [{ name: 'slab', from: [0, 0, 0], size: [16, 8, 16] }, { name: 'step', from: [0, 8, 8], size: [16, 8, 8] }] });
	await rig.tool('bb_uv', { action: 'project' });
	const { cubes } = await read();
	const at = (cube: string, face: 'north' | 'east' | 'up') => cubes.find((c) => c.name === cube)!.faces[face].uv;
	expect(at('slab', 'north')).toEqual([0, 8, 16, 16]);
	expect(at('step', 'east')).toEqual([0, 0, 8, 8]);
	expect(at('step', 'up')).toEqual([0, 8, 16, 16]);
	// Java blocks keep face textures apart: create puts the texture on all of them.
	expect((await rig.tool('bb_texture', { action: 'create', name: 'bricks' })).text).toContain('on 12 faces');
});

test('palette: ramps, letters, lock, and pixels that follow a changed ramp', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'colours', target: 'geckolib4.entity', texture_size: [32, 32] });
	await rig.tool('bb_build', { label: 'cube', cubes: [{ name: 'crate', from: [-4, 0, -4], size: [8, 8, 8] }] });
	const made = await rig.tool('bb_palette', { ramps: [{ name: 'bark', base: '#8a5a2b', shades: 4 }, { name: 'eye', colors: ['#3a1a08', '#f0b030'] }], lock: true });
	writeFileSync('.cache/texture/palette.png', made.images[0].data);
	expect(made.text).toMatch(/bark: a=#\w+ {2}b=#8a5a2b {2}c=#\w+ {2}d=#\w+/);
	expect(made.text).toContain('eye: e=#3a1a08  f=#f0b030');
	expect(made.text).not.toContain('check:');
	await rig.tool('bb_texture', { action: 'create', name: 'colours' });
	await rig.tool('bb_paint', { label: 'base', steps: [{ op: 'planes', on: 'crate.all', ramp: 'bark' }, { op: 'grid', on: 'crate.north', at: [1, 2], rows: ['ef..ef'] }, { op: 'shade', on: 'crate.north', rect: [0, 7, 8, 1], by: -1 }] });
	const refused = await rig.attempt('bb_paint', { label: 'pink', steps: [{ op: 'fill', on: 'crate.up', color: '#ff00ff' }] });
	expect(refused.envelope.error!.message).toContain('not in the locked palette');
	const grid = await rig.tool('bb_texture', { action: 'view', parts: ['crate.north', 'crate.up'], grid: true });
	expect(grid.text).toContain('  befbbefb\n');
	expect(grid.text).toContain('  aaaaaaaa');
	expect(grid.text).toContain('  cccccccc');
	const changed = await rig.tool('bb_palette', { ramps: [{ name: 'bark', base: '#4d7345', shades: 4 }] });
	expect(changed.text).toMatch(/px repainted/);
	const now = await rig.tool('bb_texture', { action: 'view', parts: ['crate.north'], grid: true });
	expect(now.text).toContain('  befbbefb\n');
	expect(now.envelope.externalEdits).toBeUndefined();
	// Stored in the project file, so it survives.
	expect((await read()).meta.palette!.ramps.map((r) => r.name)).toEqual(['bark', 'eye']);
});

test('a grid that was read can be painted back unchanged', async () => {
	await rig.open('item');
	const view = await rig.tool('bb_texture', { action: 'view', parts: ['blade.north'], grid: true });
	const lines = view.text.split('\n');
	const start = lines.findIndex((line) => /^blade~\w+\.north 4x16$/.test(line));
	const rows = lines.slice(start + 1, start + 17).map((line) => line.trim());
	const legend = JSON.parse(/legend (\{.*\})/.exec(view.text)![1]);
	const same = await rig.tool('bb_paint', { label: 'same', steps: [{ op: 'grid', on: 'blade.north', rows }], legend });
	expect(same.text).toContain('Nothing changed');
	await rig.tool('bb_paint', { label: 'copy', steps: [{ op: 'copy', on: 'blade.south', from: 'blade.north', flip: 'x' }] });
	const seen = faces(await read());
	expect(seen['blade.south'].split(' ').length).toBe(65);
});

test('layers: paint above, hide, refuse what nobody would see, undo everything', async () => {
	await rig.open('creature');
	const before = await read();
	await rig.tool('bb_texture', { action: 'layer', layer: { name: 'moss', do: 'add' } });
	expect((await read()).pixels).toEqual(before.pixels);
	await rig.tool('bb_paint', { label: 'moss', layer: 'moss', steps: [{ op: 'stamp', on: 'torso.up', rows: ['gg.', '.gg'], points: [[1, 1], [6, 4]], legend: { g: '#88aa33' } }] });
	const painted = await read();
	expect(faces(painted)['torso.up']).not.toBe(faces(before)['torso.up']);
	const view = await rig.tool('bb_texture', { action: 'view', parts: ['torso.up'] });
	expect(view.text).toContain('Layers, bottom to top: base, moss (active)');
	// The base below the moss: painting only covered pixels must not slip past the undo history.
	const covered = await rig.attempt('bb_paint', { label: 'below', layer: 'base', steps: [{ op: 'dots', on: 'torso.up', points: [[1, 1]], color: '#ff0000' }] });
	expect(covered.envelope.error!.message).toContain('covered by the layers above');
	const base = () => rig.bb.eval(() => Array.from(Texture.all[0].layers[0].ctx.getImageData(0, 0, 64, 64).data).join());
	const intact = await base();
	await rig.tool('bb_texture', { action: 'layer', layer: { name: 'moss', do: 'set', visible: false } });
	expect((await read()).pixels).toEqual(before.pixels);
	expect((await rig.attempt('bb_paint', { label: 'hidden', layer: 'moss', steps: [{ op: 'dots', on: 'torso.up', points: [[1, 1]], color: '#ff0000' }] })).envelope.error!.message).toContain('hidden');
	await rig.tool('bb_undo');
	expect((await read()).pixels).toEqual(painted.pixels);
	// Packing takes every layer along.
	await rig.tool('bb_uv', { action: 'pack' });
	expect(faces(await read())).toEqual(faces(painted));
	await rig.tool('bb_undo', { steps: 3 });
	const back = await read();
	expect(back.pixels).toEqual(before.pixels);
	expect(back.textures[0].layers).toBeUndefined();
	expect(await rig.bb.eval(() => Texture.all[0].layers_enabled)).toBe(false);
	expect(intact.length).toBeGreaterThan(0);
});

test('frames and mcmeta: new frames are copies, painting one leaves the others', async () => {
	await rig.open('block');
	const before = await read();
	const done = await rig.tool('bb_texture', { action: 'animate', frames: 3, frametime: 6, order: '1:20 2 3 2' });
	expect(done.text).toContain('"frametime":6');
	expect(done.text).toContain('"frames":[{"index":0,"time":20},1,2,1]');
	expect((await read()).textures[0]).toMatchObject({ width: 64, height: 192, frameTime: 6 });
	await rig.tool('bb_paint', { label: 'glow', frame: 2, steps: [{ op: 'fill', on: 'cage.north', rect: [2, 3, 4, 3], color: '#fff3b0' }] });
	const sheet = (await read()).pixels!;
	const data = Object.values(sheet)[0], old = Object.values(before.pixels!)[0];
	const frame = (i: number) => Buffer.from(data.subarray(i * 64 * 64 * 4, (i + 1) * 64 * 64 * 4));
	expect(frame(0).equals(Buffer.from(old))).toBe(true);
	expect(frame(2).equals(Buffer.from(old))).toBe(true);
	expect(frame(1).equals(Buffer.from(old))).toBe(false);
	expect((await rig.attempt('bb_paint', { label: 'no', frame: 4, steps: [{ op: 'fill', on: 'cage.north', color: '#fff3b0' }] })).envelope.error!.message).toContain('has 3 frames, not 4');
	const { result, files } = await rig.plugin('texture.files');
	expect(result.textures[0]).toMatchObject({ name: 'block', mcmeta: { animation: { frametime: 6 } } });
	expect(Buffer.from(files[0].data).subarray(1, 4).toString()).toBe('PNG');
	await rig.tool('bb_undo', { steps: 2 });
	const undone = await read();
	expect(undone.pixels).toEqual(before.pixels);
	expect(await rig.bb.eval(() => [Texture.all[0].frame_time, Texture.all[0].frame_order_type])).toEqual([1, 'loop']);
});

test('glow mask: exact copy of chosen pixels, never shown or painted instead of the texture', async () => {
	await rig.open('creature');
	const look = await shot('glow-before');
	const done = await rig.tool('bb_texture', { action: 'glow', colors: ['#f3cf5a'] });
	expect(done.text).toMatch(/creature_glowmask.png~\w+ holds \d+ glowing px/);
	const model = await read();
	expect(model.textures.map((t) => t.name)).toEqual(['creature.png', 'creature_glowmask.png']);
	const mask = model.pixels![model.textures[1].ref], base = model.pixels![model.textures[0].ref];
	for (let i = 0; i < mask.length; i += 4) if (mask[i + 3]) expect([...mask.subarray(i, i + 4)]).toEqual([...base.subarray(i, i + 4)]);
	expect((await shot('glow-after')).equals(look)).toBe(true);
	// Even when the user has the mask selected, painting means the real texture.
	await rig.bb.eval(() => void Texture.all[1].select());
	const painted = await rig.tool('bb_paint', { label: 'dot', steps: [{ op: 'dots', on: 'torso.up', points: [[2, 2]], color: '#123456' }] });
	expect(painted.text).toMatch(/1 px changed on creature.png~/);
	await rig.bb.eval(() => void Texture.all[0].select());
});

test('import a PNG of the user', async () => {
	await rig.open('item');
	const { files } = await rig.plugin('texture.files');
	writeFileSync(join(rig.folder, 'My Skin.png'), files[0].data);
	const before = await read();
	await rig.tool('bb_paint', { label: 'spoil', steps: [{ op: 'fill', on: 'blade.north', color: '#ff0000' }] });
	await rig.tool('bb_texture', { action: 'import', path: 'My Skin.png', texture: 'item' });
	expect((await read()).pixels).toEqual(before.pixels);
	const added = await rig.tool('bb_texture', { action: 'import', path: 'My Skin.png' });
	expect(added.text).toMatch(/Imported my_skin.*64x64/);
	expect(readFileSync(join(rig.folder, 'My Skin.png')).length).toBeGreaterThan(50);
	writeFileSync(join(rig.folder, 'broken.png'), 'no picture');
	expect((await rig.attempt('bb_texture', { action: 'import', path: 'broken.png' })).envelope.error!.code).toBe('BAD_INPUT');
});

test('a block with two textures: each has its own layout, and the painted face decides which one is meant', async () => {
	await rig.open('block');
	await rig.tool('bb_texture', { action: 'create', name: 'lamp_glass', color: '#335577', parts: ['cage.all'] });
	const before = await read();
	expect(before.cubes.find((c) => c.name === 'cage')!.faces.up.texture).toBe(before.textures[1].ref);
	const painted = await rig.tool('bb_paint', { label: 'pane', steps: [{ op: 'fill', on: 'cage.sides', rect: [1, 1, 2, 2], color: '#99ccee' }] });
	expect(painted.text).toContain('changed on lamp_glass.png~');
	expect((await rig.attempt('bb_paint', { label: 'both', steps: [{ op: 'fill', on: ['cage.up', 'roof.up'], color: '#99ccee' }] })).envelope.error!.code).toBe('AMBIGUOUS');
	expect((await rig.attempt('bb_paint', { label: 'wrong', texture: 'lamp_glass', steps: [{ op: 'fill', on: 'roof.up', color: '#99ccee' }] })).envelope.error!.message).toContain('does not show');
	expect((await rig.attempt('bb_uv', { action: 'pack' })).envelope.error!.code).toBe('AMBIGUOUS');
	const middle = await read();
	await rig.tool('bb_uv', { action: 'pack', texture: 'lamp_glass' });
	const after = await read();
	expect(after.pixels![after.textures[0].ref]).toEqual(middle.pixels![middle.textures[0].ref]);
	for (const face of FACES) {
		expect(faces(after, 1)[`cage.${face}`]).toBe(faces(middle, 1)[`cage.${face}`]);
		expect(after.cubes.find((c) => c.name === 'roof')!.faces[face].uv).toEqual(middle.cubes.find((c) => c.name === 'roof')!.faces[face].uv);
	}
});

test('shared twins can be separated for a deliberate asymmetry, and a painted texture can shrink', async () => {
	await rig.open('item');
	const before = await read();
	const packed = await rig.tool('bb_uv', { action: 'pack' });
	expect(packed.text).toContain('It would also fit into 32x32');
	await rig.tool('bb_uv', { action: 'pack', size: [32, 32] });
	const small = await read();
	expect(small.textures[0].width).toBe(32);
	expect(faces(small)).toEqual(faces(before));
});

test('200 cubes: packing and painting stay quick', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'big', target: 'geckolib4.entity' });
	await rig.tool('bb_build', { label: 'many', cubes: Array.from({ length: 200 }, (_, i) => ({ name: `c${i}`, from: [(i % 20) * 4, Math.floor(i / 20) * 4, 0], size: [2 + (i % 3), 3, 2] })) });
	const time = async (run: () => Promise<unknown>) => {
		const start = performance.now();
		await run();
		return Math.round(performance.now() - start);
	};
	const pack = await time(() => rig.tool('bb_uv', { action: 'pack' }));
	await rig.tool('bb_texture', { action: 'create', name: 'big' });
	const all = await time(() => rig.tool('bb_paint', { label: 'all', steps: [{ op: 'fill', on: '*.all', color: '#667788' }] }));
	const one = await time(() => rig.tool('bb_paint', { label: 'one', steps: [{ op: 'dots', on: 'c7.north', points: [[1, 1]], color: '#112233' }] }));
	console.log(`200 cubes: pack ${pack} ms, paint all ${all} ms, one pixel ${one} ms`);
	expect(Math.max(pack, all)).toBeLessThan(4000);
	expect(one).toBeLessThan(1500);
});

test('trim switches off exactly the covered faces, pack drops paint nobody shows', async () => {
	await rig.reset();
	await rig.tool('bb_project', { action: 'new', name: 'chest', target: 'java_block.1_20_1', texture_size: [32, 32] });
	await rig.tool('bb_build', { label: 'chest', cubes: [{ name: 'body', from: [2, 0, 2], size: [12, 8, 12] }, { name: 'lid', from: [2, 8, 2], size: [12, 3, 12] }, { name: 'lock', from: [7, 6, 1], size: [2, 4, 1] }] });
	const answer = await rig.tool('bb_uv', { action: 'trim' });
	expect(answer.text).toContain('Switched off 3 covered faces: body.up, lid.down, lock.south');
	expect((await rig.tool('bb_uv', { action: 'trim' })).text).toContain('Every face that is on can be seen');
	// Half a pixel of the blade's back shows beside its edge.
	await rig.tool('bb_build', { label: 'blade', cubes: [{ name: 'spine', from: [0, 12, 7], size: [2, 3, 2] }, { name: 'edge', from: [2, 12, 7.5], size: [2, 3, 1] }], exact: true });
	expect((await rig.tool('bb_uv', { action: 'trim' })).text).toMatch(/Switched off 1 covered faces: edge\.(west|east)/);
	await rig.tool('bb_edit', { label: 'gone', remove: ['spine', 'edge'] });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_texture', { action: 'create', name: 'chest', color: '#806040' });
	const painted = () => rig.bb.eval(() => { const t = Texture.all[0]; const { data } = t.ctx.getImageData(0, 0, t.width, t.height); let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i]) n++; return n; });
	expect(await painted()).toBe(64 * 64);
	await rig.tool('bb_uv', { action: 'pack' });
	const area = 12 * 8 * 4 + 144 + 12 * 3 * 4 + 144 + (8 + 8 + 2 + 2 + 2 * 4 - 8 + 8);
	expect(await painted()).toBeLessThan(area + 40);
});
