import type { Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { bedrockJobs, geckoJobs, geckoSkins, type Job } from '../../../packages/quality/test/calibration/bedrock.ts';
import { save } from '../../../packages/quality/test/calibration/store.ts';
import { openRig, type Rig } from '../harness/rig.ts';

/**
 * Runs only with BBMCP_BEDROCK_PACK=<Mojang/bedrock-samples>/resource_pack. Lets Blockbench import every vanilla mob and
 * keeps the snapshots in .cache, where the calibration script measures them. Nothing of it may be committed.
 */
const pack = process.env.BBMCP_BEDROCK_PACK;
/** Folders `assets/<mod>` of GeckoLib mods, separated by commas. Only their rigs and clips are read. */
const mods = (process.env.BBMCP_GECKO_MODS ?? '').split(',').filter(Boolean);
let rig: Rig;
beforeAll(async () => {
	if (pack || mods.length) rig = await openRig();
}, 60_000);
afterAll(() => rig?.close());

test.skipIf(!pack)('collect vanilla mobs', { timeout: 900_000 }, async () => {
	await collect(bedrockJobs(pack!), (job) => (job.assembled ? 'vanilla' : 'vanilla-parts'));
});
test.skipIf(!mods.length)('collect GeckoLib clips', { timeout: 900_000 }, async () => {
	await collect(mods.flatMap(geckoJobs), () => 'rigs');
});

test.skipIf(!mods.length)('collect painted GeckoLib models', { timeout: 900_000 }, async () => {
	await collect(mods.flatMap(geckoSkins), () => 'painted');
});

async function collect(jobs: Job[], set: (job: Job) => string): Promise<void> {
	expect(jobs.length).toBeGreaterThan(0);
	const failed: string[] = [];
	for (const job of jobs) {
		try {
			save(set(job), job.name, await load(job));
		} catch (error) {
			failed.push(`${job.name}: ${String(error).slice(0, 200)}`);
		}
	}
	console.log(`${jobs.length} models, ${jobs.reduce((n, job) => n + Object.keys(job.animations).length, 0)} clips, failed:`, failed);
	expect(failed.length).toBeLessThan(jobs.length / 10);
}

async function load(job: Job): Promise<Snapshot> {
	await rig.reset();
	await rig.bb.eval(async (name: string, geometry: any, picture: { width: number; height: number; data: string } | null, animations: any) => {
		const B = window as any;
		B.newProject(B.Formats.geckolib_model);
		B.Project.name = name;
		if (picture && !geometry.description.texture_width) [geometry.description.texture_width, geometry.description.texture_height] = [picture.width, picture.height];
		B.Codecs.bedrock.parseGeometry({ name, object: geometry }, { switch_to_existing_tab: false });
		if (picture) {
			const t = new Texture({ name: `${name}.png` });
			t.canvas.width = t.width = picture.width;
			t.canvas.height = t.height = picture.height;
			t.internal = true;
			const bytes = Uint8ClampedArray.from(atob(picture.data), (c) => c.charCodeAt(0));
			t.ctx.putImageData(new ImageData(bytes, picture.width, picture.height), 0, 0);
			t.source = t.canvas.toDataURL('image/png', 1);
			t.img.update_from_canvas = true;
			t.img.src = t.source;
			t.add(false);
		}
		if (Object.keys(animations).length) {
			B.Animator.loadFile({ json: { format_version: '1.8.0', animations }, path: '' });
			for (const clip of B.Animation.all) {
				const last = Math.max(0, ...Object.values<any>(clip.animators).flatMap((a) => a.keyframes.map((k: any) => k.time)));
				if (!clip.length || clip.length < last) clip.length = last;
			}
		}
		B.Canvas.updateAll();
		return 0;
	}, job.name, job.geometry, job.picture ? { width: job.picture.width, height: job.picture.height, data: Buffer.from(job.picture.rgba).toString('base64') } : null, job.animations);
	await new Promise((done) => setTimeout(done, 60));
	const { result } = await rig.plugin('core.snapshot');
	const snapshot = result.snapshot as Snapshot;
	const { files } = await rig.plugin('core.pixels', { textures: snapshot.textures.map((t) => t.ref) });
	snapshot.pixels = Object.fromEntries(snapshot.textures.map((t, i) => [t.ref, files[i].data]));
	snapshot.motion = (await rig.plugin('core.motion', { animations: snapshot.animations.map((a) => a.ref) })).result.motion;
	return snapshot;
}
