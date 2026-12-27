import { TARGETS, type Animation, type Snapshot, type TargetId } from '@bbmcp/contract';
import { readBlockModel, type BlockModelJson, type DisplayJson } from './blockModel.ts';
import { bakedKeys, boneOf, checkTracks, gameKeys, isExpression, LIMITS, type GameTrack, type Player } from './curves.ts';
import { playGeoAnimations, writeGeoAnimations, type Effects, type GeoAnimationJson } from './geoAnimation.ts';
import { readGeo, type GeoJson } from './geoModel.ts';
import { animationConstants, javaClasses, playJavaAnimations, readJavaModel, writeJavaAnimations, writeJavaModel } from './javaModel.ts';
import { resourceName, unique } from './names.ts';
import { paths, type Destination, type Kind } from './placement.ts';
import { decodePng, encodePng } from './png.ts';
import { compareBones, compareQuads, snapshotQuads } from './quads.ts';

export interface OutputFile {
	path: string;
	data: string | Uint8Array;
	/** For the report. */
	what: string;
	/** Only written when it is not there yet: files that belong to the mod's author. */
	starter?: boolean;
}
export interface Bundle {
	files: OutputFile[];
	/** Where the files, read as the game reads them, do not show the model. */
	differences: string[];
	/** What was compared. */
	checked: string[];
	notes: string[];
	/** One line of code that uses the result. */
	usage: string[];
}
/** What Blockbench's own exporter delivers. */
export interface Compiled {
	block?: { model: BlockModelJson; textures: { id: string; ref: string; particle: boolean }[] };
	geo?: GeoJson;
	effects?: Record<string, Effects>;
	display: Record<string, DisplayJson>;
}

/** Tabs, with vectors on one line. */
export function toJson(value: unknown): string {
	return `${JSON.stringify(value, null, '\t').replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_all, list: string) => `[${list.replace(/\s*\n\s*/g, ' ')}]`)}\n`;
}

/** `snapshot` needs pixels, and motion when the target has animations. */
export function buildBundle(snapshot: Snapshot, compiled: Compiled, target: TargetId, kind: Kind, to: Destination, companions: boolean): Bundle {
	const bundle: Bundle = { files: [], differences: [], checked: [], notes: [], usage: [] };
	const at = paths(target, kind, to);
	const profile = TARGETS[target];
	const quads = snapshotQuads(snapshot);

	if (profile.format === 'java_block') {
		const { model, textures } = compiled.block!;
		const used = new Set(quads.map((quad) => quad.texture));
		const links = nameTextures(bundle, snapshot, textures.filter((t) => used.has(t.ref) || t.particle).map((t) => t.ref), at, to.name);
		const out: BlockModelJson = {};
		if (model.parent) out.parent = model.parent;
		// Without a parent a block has no idea how to lie in a hand.
		else if (kind === 'block') out.parent = 'minecraft:block/block';
		out.textures = Object.fromEntries(textures.filter((t) => links.has(t.ref)).map((t) => [t.id, links.get(t.ref)!]));
		const particle = textures.find((t) => t.particle && links.has(t.ref)) ?? textures.find((t) => links.has(t.ref));
		if (particle) out.textures.particle = links.get(particle.ref)!;
		const { textures: _textures, parent: _parent, ...rest } = model;
		const text = toJson({ ...out, ...rest });
		bundle.files.push({ path: at.blockModel, data: text, what: `${kind} model` });

		const back = new Map([...links].map(([ref, link]) => [link, ref]));
		const read = readBlockModel(JSON.parse(text)).map((quad) => ({ ...quad, texture: back.get(quad.texture!) }));
		compare(bundle, quads, read);
		if (kind === 'item' && !Object.keys(compiled.display).length) bundle.notes.push('No display values yet: the item will sit wrong in the hand and the inventory. Set them with bb_display.');
		if (companions && kind === 'block') starters(bundle, at, to, { parent: `${to.modId}:block/${to.name}` });
		if (kind === 'block' && [...used].some((ref) => hasHoles(snapshot, ref))) {
			bundle.notes.push(`The texture has transparent pixels. ${to.mappings === 'yarn' ? 'Register the block with BlockRenderLayerMap as cutout' : 'Add "render_type": "minecraft:cutout" to the model or set the cutout render type in code'}, otherwise they show up black.`);
		}
		return bundle;
	}

	const [texture] = snapshot.textures;
	pushTexture(bundle, snapshot, texture.ref, at.texture(to.name));
	const location = `"${to.modId}", "${to.name}"`;

	if (profile.format === 'geckolib_model') {
		const geo = structuredClone(compiled.geo!);
		geo['minecraft:geometry'][0].description.identifier = `geometry.${to.name}`;
		const text = toJson(geo);
		bundle.files.unshift({ path: at.geo, data: text, what: 'GeckoLib model' });
		const read = readGeo(JSON.parse(text));
		compare(bundle, quads, read.quads);
		bundle.differences.push(...compareBones(snapshot, read.bones));
		bundle.checked.push(`${read.bones.size} bones`);
		if (snapshot.animations.length) {
			const write = (clips: Clip[]) => toJson(writeGeoAnimations(clips.map((clip) => ({ ...clip, effects: compiled.effects?.[clip.animation.name] }))));
			const text = animate(bundle, snapshot, { write, play: (text) => playGeoAnimations(JSON.parse(text) as GeoAnimationJson, to.minecraft), expressions: true });
			bundle.files.push({ path: at.animations, data: text, what: 'GeckoLib animations' });
		}
		if (target === 'geckolib4.item' || (target === 'geckolib4.block' && companions)) {
			const item: BlockModelJson = { parent: 'builtin/entity' };
			item.textures = { particle: at.textureLink(to.name) };
			if (Object.keys(compiled.display).length) item.display = compiled.display;
			else bundle.notes.push('No display values yet: the item will sit wrong in the hand and the inventory. Set them with bb_display.');
			bundle.files.push({ path: at.itemModel, data: toJson(item), what: 'item model with the display values' });
			readBlockModel(item);
		}
		if (target === 'geckolib4.block' && companions) {
			bundle.files.push({ path: at.blockModel, data: toJson({ textures: { particle: at.textureLink(to.name) } }), what: 'block model for the breaking particles', starter: true });
			bundle.files.push({ path: at.blockstate, data: toJson({ variants: { '': { model: `${to.modId}:block/${to.name}` } } }), what: 'blockstate', starter: true });
		}
		const maker = to.minecraft === '1.20.1' ? `new ResourceLocation(${location})` : `ResourceLocation.fromNamespaceAndPath(${location})`;
		const id = to.mappings === 'yarn' ? maker.replace('ResourceLocation.fromNamespaceAndPath', 'Identifier.of').replace('ResourceLocation', 'Identifier') : maker;
		if (at.group === 'armor') bundle.usage.push(`Files lie under geo/armor, animations/armor and textures/armor. Point your GeoModel at ${to.modId}:geo/armor/${to.name}.geo.json.`);
		else bundle.usage.push(`new Defaulted${at.group[0].toUpperCase()}${at.group.slice(1)}GeoModel<>(${id}) finds all of them.`);
		if (snapshot.animations.length) bundle.usage.push(`Animation names: ${snapshot.animations.map((a) => a.name).join(', ')}`);
		return bundle;
	}

	const classes = javaClasses(to.name);
	const model = writeJavaModel(snapshot, to);
	bundle.files.unshift({ path: at.javaModel, data: model, what: 'model class' });
	const read = readJavaModel(model);
	compare(bundle, quads, read.quads);
	bundle.differences.push(...compareBones(snapshot, read.bones));
	bundle.checked.push(`${read.bones.size} parts`);
	if (snapshot.animations.length) {
		const names = animationConstants(snapshot.animations, to.name);
		const text = animate(bundle, snapshot, { write: (clips) => writeJavaAnimations(clips, to), play: (text) => playJavaAnimations(text, names), expressions: false });
		bundle.files.push({ path: at.javaAnimations, data: text, what: 'animation class' });
		bundle.usage.push(`In the model's ${to.mappings === 'yarn' ? 'setAngles: this.updateAnimation(entity.idleState' : 'setupAnim: this.animate(entity.idleState'}, ${classes.animations}.${[...names.values()][0]}, ageInTicks). Constants: ${[...names.values()].join(', ')}`);
		if (snapshot.animations.some((animation) => animation.loop === 'once')) bundle.notes.push('The game holds the last frame of an animation that does not loop until its AnimationState is stopped.');
	}
	bundle.usage.unshift(`Register ${classes.model}.LAYER with ${classes.model}::${to.mappings === 'yarn' ? 'getTexturedModelData' : 'createBodyLayer'}, then build the model from context.${to.mappings === 'yarn' ? 'getPart' : 'bakeLayer'}(${classes.model}.LAYER) in the renderer.`);
	return bundle;
}

function compare(bundle: Bundle, model: ReturnType<typeof snapshotQuads>, file: ReturnType<typeof snapshotQuads>): void {
	const { expected, differences } = compareQuads(model, file);
	bundle.checked.push(`${expected} faces with their texture`);
	bundle.differences.push(...differences);
}

interface Clip {
	animation: Animation;
	tracks: GameTrack[];
}
interface Format {
	write(clips: Clip[]): string;
	play(text: string): Player;
	/** Whether the format can hold expressions such as math.sin(query.anim_time). */
	expressions: boolean;
}
/**
 * Writes the keys as they are, plays the result as the game would and compares it with Blockbench. A curve that comes
 * out differently is written again as one key per tick, so that the game shows what the user saw.
 */
function animate(bundle: Bundle, snapshot: Snapshot, format: Format): string {
	const motionOf = (animation: Animation) => snapshot.motion?.find((motion) => motion.animation === animation.ref);
	const clips = snapshot.animations.map((animation): Clip => ({
		animation,
		tracks: animation.tracks.flatMap((track): GameTrack[] => {
			const bone = boneOf(snapshot, track.bone);
			if (!bone) {
				bundle.notes.push(`${animation.name} has keys for ${track.bone}, a bone that does not exist any more. They were left out.`);
				return [];
			}
			const motion = motionOf(animation);
			if (!format.expressions && track.keys.some((key) => isExpression(key) || (key.post && isExpression({ v: key.post }))) && motion) {
				return [{ bone: bone.name, channel: track.channel, keys: bakedKeys(snapshot, track, motion), baked: 'expressions' }];
			}
			return [{ bone: bone.name, channel: track.channel, keys: gameKeys(track) }];
		}),
	}));
	const check = (play: Player) => clips.flatMap((clip) => {
		const motion = motionOf(clip.animation);
		return motion ? checkTracks(snapshot, clip.animation, motion, play).map((result) => ({ ...result, clip, motion })) : [];
	});

	let text = format.write(clips);
	const first = check(format.play(text));
	for (const { clip, track, motion, off } of first) {
		if (off <= LIMITS[track.channel]) continue;
		const name = boneOf(snapshot, track.bone)!.name;
		const written = clip.tracks.find((t) => t.bone === name && t.channel === track.channel)!;
		written.keys = bakedKeys(snapshot, track, motion);
		written.baked = track.keys.find((key) => key.interp !== 'linear')?.interp ?? 'easing';
	}
	const baked = clips.flatMap(({ animation, tracks }) => tracks.filter((t) => t.baked).map((t) => `${animation.name} ${t.bone} ${t.channel} (${t.baked})`));
	if (baked.length) {
		text = format.write(clips);
		bundle.notes.push(`Written as one key per tick, because the game would play these curves differently from Blockbench: ${baked.slice(0, 8).join(', ')}${baked.length > 8 ? ` and ${baked.length - 8} more` : ''}.`);
	}
	const last = check(format.play(text));
	for (const { clip, track, off, at } of last) {
		if (off > LIMITS[track.channel] * 1.5) bundle.differences.push(`${clip.animation.name} ${track.bone} ${track.channel}: off by ${off.toFixed(3)} at tick ${at}`);
	}
	const unknown = last.filter((result) => result.unknown);
	if (unknown.length) bundle.notes.push(`Not compared, only the game can evaluate expressions: ${unknown.map(({ clip, track }) => `${clip.animation.name} ${track.bone} ${track.channel}`).join(', ')}.`);
	bundle.checked.push(`${last.length - unknown.length} animated channels at every tick`);
	return text;
}

function nameTextures(bundle: Bundle, snapshot: Snapshot, refs: string[], at: ReturnType<typeof paths>, model: string): Map<string, string> {
	const taken = new Set<string>();
	return new Map(refs.map((ref) => {
		const texture = snapshot.textures.find((t) => t.ref === ref)!;
		const own = resourceName(texture.name);
		// `side.png` would collide with the next model's side.
		const name = unique(refs.length === 1 || !own ? model : own.startsWith(model) ? own : `${model}_${own}`, taken);
		pushTexture(bundle, snapshot, ref, at.texture(name));
		return [ref, at.textureLink(name)];
	}));
}

function pushTexture(bundle: Bundle, snapshot: Snapshot, ref: string, path: string): void {
	const texture = snapshot.textures.find((t) => t.ref === ref)!;
	const pixels = snapshot.pixels![ref];
	const data = encodePng(pixels, texture.width, texture.height);
	bundle.files.push({ path, data, what: 'texture' });
	const read = decodePng(data);
	if (read.width !== texture.width || !Buffer.from(read.rgba).equals(Buffer.from(pixels))) bundle.differences.push(`${ref}: the picture changed while it was written`);
	bundle.checked.push(`${texture.width}x${texture.height} texture`);
	const frames = texture.height / texture.width / (texture.uvHeight / texture.uvWidth);
	if (frames > 1 && frames % 1 === 0) {
		const animation = { frametime: texture.frameTime ?? 1, ...(texture.frameInterpolate ? { interpolate: true } : {}), ...(texture.frameOrder ? { frames: texture.frameOrder } : {}) };
		bundle.files.push({ path: `${path}.mcmeta`, data: toJson({ animation }), what: `${frames} frames` });
	}
}

function starters(bundle: Bundle, at: ReturnType<typeof paths>, to: Destination, item: BlockModelJson): void {
	bundle.files.push({ path: at.blockstate, data: toJson({ variants: { '': { model: `${to.modId}:block/${to.name}` } } }), what: 'blockstate', starter: true });
	bundle.files.push({ path: at.itemModel, data: toJson(item), what: 'item model', starter: true });
}

/** Any see-through pixel on a face that is drawn. */
function hasHoles(snapshot: Snapshot, ref: string | undefined): boolean {
	const texture = snapshot.textures.find((t) => t.ref === ref);
	const pixels = texture && snapshot.pixels?.[texture.ref];
	if (!texture || !pixels) return false;
	const scale = [texture.width / texture.uvWidth, texture.width / texture.uvWidth];
	return snapshot.cubes.some((cube) => Object.values(cube.faces).some((face) => {
		if (!face.enabled || face.texture !== ref) return false;
		const [x1, x2] = [face.uv[0], face.uv[2]].map((v) => Math.round(v * scale[0])).sort((a, b) => a - b);
		const [y1, y2] = [face.uv[1], face.uv[3]].map((v) => Math.round(v * scale[1])).sort((a, b) => a - b);
		for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) if ((pixels[(y * texture.width + x) * 4 + 3] ?? 255) < 255) return true;
		return false;
	}));
}
