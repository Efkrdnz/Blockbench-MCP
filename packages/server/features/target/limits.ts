import { type Ref, type Snapshot, type TargetProfile } from '@bbmcp/contract';
import { shortCubes } from './causes.ts';
import { framePictures, glowMasks, mainTexture } from './glow.ts';
import { rootBone } from './javaModel.ts';
import { exportedCubes } from './quads.ts';

export interface Problem {
	/** `error`: the game would refuse the file or show something else. `note`: good to know. */
	severity: 'error' | 'note';
	message: string;
	refs: Ref[];
}

const GECKO_ARMOR = ['armorHead', 'armorBody', 'armorRightArm', 'armorLeftArm', 'armorRightLeg', 'armorLeftLeg', 'armorRightBoot', 'armorLeftBoot'];
const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;

/** What in this model the target cannot hold. Taste is judged elsewhere; this is about what the game can load. */
export function limitProblems(snapshot: Snapshot, profile: TargetProfile): Problem[] {
	const out: Problem[] = [];
	const report = (severity: Problem['severity'], refs: Ref[], message: string) => {
		if (refs.length) out.push({ severity, message, refs });
	};
	const cubes = exportedCubes(snapshot);
	const pick = (test: (cube: (typeof cubes)[number]) => boolean) => cubes.filter(test).map((cube) => cube.ref);
	const { limits } = profile;

	if (snapshot.project.format !== profile.format) {
		return [{ severity: 'error', refs: [snapshot.project.ref], message: `the project is a ${snapshot.project.format} project, this target needs ${profile.format}. Create a new project for the target with bb_project` }];
	}
	if (!cubes.length) return [{ severity: 'error', refs: [snapshot.project.ref], message: 'there is no cube to export' }];

	if (limits.bounds) {
		const { min, max } = limits.bounds;
		report('error', pick((cube) => cube.from.some((v, i) => v - cube.inflate < min[i] - 1e-6) || cube.to.some((v, i) => v + cube.inflate > max[i] + 1e-6)), `reach outside ${min[0]}..${max[0]}`);
	}
	if (limits.singleAxis) report('error', pick((cube) => cube.rotation.filter((v) => !near(v, 0)).length > 1), 'turn around more than one axis');
	const { cubeAngles } = limits;
	if (cubeAngles) report('error', pick((cube) => cube.rotation.some((v) => !cubeAngles.some((angle) => near(v, angle)))), `have an angle other than ${cubeAngles.join(', ')}`);
	if (limits.wholeSizes) {
		// GeckoLib rounds the size down for box UV like Blockbench does; the game's own models do not round.
		const short = profile.format === 'modded_entity' ? [] : shortCubes(cubes);
		for (const { cube, message } of short) report('note', [cube.ref], message);
		const fractional = pick((cube) => cube.boxUv && !short.some((one) => one.cube === cube) && cube.to.some((v, i) => !near((v - cube.from[i]) % 1, 0) && !near(Math.abs((v - cube.from[i]) % 1), 1)));
		report(profile.format === 'modded_entity' ? 'error' : 'note', fractional, profile.format === 'modded_entity' ? 'have box UV and a size that is not whole pixels: the game would shift their texture. Use a whole size and inflate' : 'have box UV and a size that is not whole pixels: texture pixels will not be square there');
	}
	if (profile.boxUv && profile.format === 'modded_entity') report('error', pick((cube) => !cube.boxUv), 'use per-face UV, which the game does not know for entities');
	const faces = (cube: (typeof cubes)[number]) => Object.values(cube.faces).filter((face) => face.enabled);
	if (!profile.singleTexture) {
		report('error', pick((cube) => faces(cube).some((face) => !face.texture)), 'have faces without a texture, which show up purple and black. Assign a texture or switch the face off');
		report('error', pick((cube) => !faces(cube).length), 'have no visible face');
	}
	if (!snapshot.textures.length) out.push({ severity: 'error', refs: [snapshot.project.ref], message: 'has no texture yet' });
	else if (profile.singleTexture) {
		const taken = [mainTexture(snapshot).ref, ...glowMasks(snapshot).map(({ mask }) => mask.ref), ...framePictures(snapshot).map(({ ref }) => ref)];
		report('note', snapshot.textures.map((t) => t.ref).filter((ref) => !taken.includes(ref)), `left out: this target takes one texture (${taken[0]}) and one glow mask for it`);
	}

	if (profile.bones) {
		const exported = snapshot.bones.filter((bone) => bone.export);
		for (const name of new Set(exported.map((bone) => bone.name))) {
			const same = exported.filter((bone) => bone.name === name);
			if (same.length > 1) report('error', same.map((bone) => bone.ref), `share the name "${name}". Animations find bones by name`);
		}
		report('error', snapshot.bones.filter((bone) => /["\\\n]/.test(bone.name) || !bone.name.trim()).map((bone) => bone.ref), 'have a name that cannot be written to the file');
		const off = new Set(snapshot.bones.filter((bone) => !bone.export).map((bone) => bone.ref));
		report('error', exported.filter((bone) => bone.parent && off.has(bone.parent)).map((bone) => bone.ref), 'are exported, but the bone they hang on is not');
	}
	if (profile.format === 'modded_entity' && snapshot.animations.some((animation) => animation.tracks.some((track) => track.bone.startsWith('root~'))) && !rootBone(snapshot)) {
		report('error', snapshot.bones.filter((bone) => bone.name === 'root').map((bone) => bone.ref), 'is animated but is not the only top bone. The game takes the name "root" for the whole model: rename it, or put everything inside it');
	}
	if (profile.id === 'geckolib4.armor') {
		const names = new Set(snapshot.bones.map((bone) => bone.name));
		const missing = GECKO_ARMOR.filter((name) => !names.has(name));
		if (missing.length === GECKO_ARMOR.length) out.push({ severity: 'error', refs: [snapshot.project.ref], message: `needs bones called ${GECKO_ARMOR.join(', ')}: GeckoLib attaches armour by these names` });
		else if (missing.length) out.push({ severity: 'note', refs: [snapshot.project.ref], message: `has no ${missing.join(', ')}, so nothing shows on those parts of the player` });
	}
	const lost = snapshot.others.filter((node) => !(profile.format === 'geckolib_model' && node.type === 'locator'));
	report(lost.some((node) => node.type === 'mesh') ? 'error' : 'note', lost.map((node) => node.ref), 'cannot be part of this format and are left out');

	if (profile.format === 'java_block') {
		for (const texture of snapshot.textures) {
			const frames = texture.height / texture.width;
			const odd = [texture.width, texture.height].some((size) => Math.log2(size) % 1 !== 0) && !(texture.frameTime !== undefined && frames % 1 === 0 && Math.log2(texture.width) % 1 === 0);
			if (odd) report('note', [texture.ref], `is ${texture.width}x${texture.height}. Sizes that are not powers of two lower the mipmap quality of every block in the game`);
		}
	}
	return out;
}

export function describeProblem({ severity, refs, message }: Problem): string {
	const shown = refs.length > 6 ? `${refs.slice(0, 6).join(', ')} +${refs.length - 6}` : refs.join(', ');
	return `[${severity}] ${shown}: ${message}.`;
}
