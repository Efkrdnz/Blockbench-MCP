import { resolveRef, TARGETS, ToolError, type Animation, type Channel, type FaceName, type Snapshot, type TargetId, type Vec3 } from '@bbmcp/contract';
import { blockCode, fillsBlock, onBorder, outline } from './blockCode.ts';
import { readBlockModel, type BlockModelJson, type DisplayJson } from './blockModel.ts';
import { explain } from './causes.ts';
import { bakedKeys, boneOf, checkTracks, gameKeys, isExpression, LIMITS, type GameKey, type GameTrack, type Player } from './curves.ts';
import { blendTicks } from '../animation/seams.ts';
import { Rig } from '../animation/space.ts';
import { controllerCode } from './controller.ts';
import { clipKind } from '@bbmcp/quality';
import { asLines, overSeam } from './spline.ts';
import { playGeoAnimations, writeGeoAnimations, type Effects, type GeoAnimationJson } from './geoAnimation.ts';
import { readGeo, type GeoJson } from './geoModel.ts';
import { effectNotes, framePictures, glowMasks, light, litTextures, mainTexture, maskNotes, overlay, shiningQuads } from './glow.ts';
import { animationConstants, javaClasses, playJavaAnimations, readJavaModel, writeEffectLayer, writeJavaAnimations, writeJavaModel } from './javaModel.ts';
import { resourceName, unique } from './names.ts';
import { paths, type Destination, type Kind } from './placement.ts';
import { decodePng, encodePng } from './png.ts';
import { compareBones, compareQuads, snapshotQuads } from './quads.ts';
import { otherSide } from './sides.ts';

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
	/** What to write in the mod to use the result. */
	usage: string[];
}
export interface BundleOptions {
	target: TargetId;
	kind: Kind;
	to: Destination;
	companions: boolean;
	/** Texture of the breaking particles: a resource such as minecraft:block/stone, or a texture of the model. */
	particle?: string;
	/** Blocks: the front turns towards whoever places it. Undefined: nobody has thought about it. */
	facing?: boolean;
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
export function buildBundle(snapshot: Snapshot, compiled: Compiled, options: BundleOptions): Bundle {
	const bundle = build(snapshot, compiled, options);
	bundle.differences = explain(snapshot, bundle.differences);
	return bundle;
}

function build(snapshot: Snapshot, compiled: Compiled, { target, kind, to, companions, particle, facing }: BundleOptions): Bundle {
	const bundle: Bundle = { files: [], differences: [], checked: [], notes: [], usage: [] };
	const at = paths(target, kind, to);
	const profile = TARGETS[target];
	const quads = snapshotQuads(snapshot);

	if (profile.format === 'java_block') {
		const { model, textures } = compiled.block!;
		const used = new Set(quads.map((quad) => quad.texture));
		const chosen = particleOf(snapshot, particle ?? textures.find((t) => t.particle)?.ref ?? textures.find((t) => used.has(t.ref))?.ref);
		const links = nameTextures(bundle, snapshot, textures.map((t) => t.ref).filter((ref) => used.has(ref) || ref === chosen.ref), at, to.name);
		const glows = glowMasks(snapshot).filter(({ base }) => used.has(base.ref));
		for (const glow of glows) {
			const name = `${links.get(glow.base.ref)!.split('/').at(-1)}_emissive`;
			pushTexture(bundle, snapshot, glow.mask.ref, at.texture(name), 'glow mask');
			links.set(glow.mask.ref, at.textureLink(name));
			bundle.notes.push(...maskNotes(snapshot, glow));
		}
		const out: BlockModelJson = {};
		if (model.parent) out.parent = model.parent;
		// Without a parent a block has no idea how to lie in a hand.
		else if (kind === 'block') out.parent = 'minecraft:block/block';
		const lights = to.loader === 'forge' || to.loader === 'neoforge';
		const shining = lights ? glows.flatMap((glow) => shiningQuads(snapshot, glow, quads)) : [];
		const inModel = textures.filter((t) => links.has(t.ref) && (shining.length || used.has(t.ref) || t.ref === chosen.ref));
		out.textures = Object.fromEntries(inModel.map((t) => [t.id, links.get(t.ref)!]));
		if (chosen.link ?? chosen.ref) out.textures.particle = chosen.link ?? links.get(chosen.ref!)!;
		if (kind === 'block') warnParticle(bundle, snapshot, chosen.ref);
		const { textures: _textures, parent: _parent, ...rest } = model;
		if (kind === 'block' && rest.elements) {
			rest.elements = structuredClone(rest.elements);
			const culled = cull(out, rest.elements);
			if (culled) bundle.notes.push(`cullface set on ${culled} face${culled === 1 ? '' : 's'} at the block border, so that a solid neighbour hides ${culled === 1 ? 'it' : 'them'}.`);
		}
		const key = to.loader !== 'forge' && to.minecraft !== '1.20.1' ? 'neoforge_data' : 'forge_data';
		const lit = litTextures(snapshot), effects = new Set(textures.filter(({ ref }) => lit.has(ref) && used.has(ref)).map(({ id }) => `#${id}`));
		if (effects.size) {
			rest.elements = structuredClone(rest.elements!);
			// Other loaders skip what they do not know. Only where Fabric is certain it would be a false promise.
			if (to.loader === 'fabric') bundle.notes.push('The effect moves, but it does not shine: the block and item models of this version cannot light single faces, Forge and NeoForge added that themselves. It is as bright as its surroundings. A GeckoLib item, block or entity shines on every loader.');
			else bundle.notes.push(`The effect shines at full light (${key}), on ${light(rest.elements, effects, key)} faces${to.loader ? '' : ', in Forge and NeoForge only'}.${kind === 'block' ? ' It lights nothing around it: for that add .lightLevel(state -> 7) to the block\'s properties.' : ''}`);
		}
		if (shining.length) {
			const ids = new Map(textures.map((t) => [t.ref, t.id]));
			rest.elements = [...rest.elements!, ...glows.flatMap((glow) => overlay(snapshot, glow, rest.elements!, ids, key))];
			bundle.notes.push(`The glow mask lies over the model once more at full light (${key}), on ${shining.length} face${shining.length === 1 ? '' : 's'}.${kind === 'block' ? ' It lights nothing around it: for that add .lightLevel(state -> 7) to the block\'s properties.' : ''}`);
		} else if (glows.length) {
			bundle.notes.push(`The game's block and item models know no glow mask, so nothing shines yet. ${lights ? 'No face shows a pixel of it.' : `In a Forge or NeoForge mod the export lights these faces; elsewhere give the whole block light with ${to.mappings === 'yarn' ? '.luminance' : '.lightLevel'}(state -> 7).`}`);
		}
		const clear = clearest([...used].map((ref) => seeThrough(snapshot, ref)));
		const own = rest.render_type;
		// The mask is mostly empty: a solid model would draw that black. Item models know their render type themselves.
		if ((lights && shining.length) || (to.loader !== 'fabric' && effects.size) || (lights && (kind === 'block' && clear !== 'solid'))) rest.render_type ??= clear === 'soft' ? 'minecraft:translucent' : 'minecraft:cutout';
		if (!own && rest.render_type && !shining.length && !effects.size) bundle.notes.push(`"render_type": "${rest.render_type}" is in the model, because it has ${clear === 'soft' ? 'half transparent' : 'empty'} pixels. Nothing to register in code.`);
		// As the plants of the game: corners of a sheet have nothing to be darkened by.
		const sheets = !!rest.elements?.length && rest.elements.every((element) => element.from.some((v, i) => v === element.to[i]) && element.shade === false);
		if (sheets) rest.ambientocclusion ??= false;
		const text = toJson({ ...out, ...rest });
		bundle.files.unshift({ path: at.blockModel, data: text, what: `${kind} model` });

		const back = new Map([...links].map(([ref, link]) => [link, ref]));
		const read = readBlockModel(JSON.parse(text)).map((quad) => ({ ...quad, texture: back.get(quad.texture!) }));
		compare(bundle, [...quads, ...shining], read);
		if (kind === 'block') {
			const ends = [0, 1, 2].map((i) => [Math.min, Math.max].map((most) => most(...quads.flatMap((quad) => quad.corners.map(({ at }) => at[i])))));
			const out = ends.flatMap(([low, high], i) => (low < -4 || high > 20 ? [`${'xyz'[i]} ${+low.toFixed(1)}..${+high.toFixed(1)}`] : []));
			if (out.length) bundle.notes.push(`Written as a block, and it reaches far out of its own 0..16: ${out.join(', ')}. If it is held in the hand, pass kind: "item".`);
		}
		if (kind === 'item' && !Object.keys(compiled.display).length) bundle.notes.push('No display values yet: the item will sit wrong in the hand and the inventory. Set them with bb_display.');
		if (companions && kind === 'block') starters(bundle, at, to, { parent: `${to.modId}:block/${to.name}` }, facing);
		if (kind === 'item') return bundle;
		bundle.usage.push(...blockCode({ to, facing: !!facing, full: clear === 'solid' && fillsBlock(snapshot), sheets, boxes: outline(snapshot) }));
		const other = facing === undefined && otherSide(snapshot);
		if (other) bundle.notes.push(`The ${other} looks clearly different from the front, but the blockstate has one variant, so the front always points north. Pass facing: true for a block that turns towards the player, facing: false if it should not.`);
		if (!rest.render_type && clear !== 'solid') {
			const type = clear === 'soft' ? 'translucent' : 'cutout';
			bundle.usage.push(to.mappings === 'yarn' || to.loader === 'fabric'
				? `In the client initializer: BlockRenderLayerMap.INSTANCE.putBlock(<the block>, ${to.mappings === 'yarn' ? `RenderLayer.get${type[0].toUpperCase()}${type.slice(1)}()` : `RenderType.${type}()`}); Without it the empty pixels are black.`
				: `Forge and NeoForge: add "render_type": "minecraft:${type}" to the model. Fabric: BlockRenderLayerMap. Without it the empty pixels are black.`);
		}
		return bundle;
	}

	const texture = mainTexture(snapshot), pictures = framePictures(snapshot);
	// What a layer plays must not stand still on the body as well.
	const still = pictures.length ? withoutFrames(snapshot, texture, pictures) : snapshot;
	pushTexture(bundle, still, texture.ref, at.texture(to.name));
	const soft = seeThrough(snapshot, texture.ref) === 'soft';
	const [glow] = glowMasks(snapshot);
	if (glow) {
		// GeckoLib looks for exactly this name beside the texture. The game itself has no rule, its own mobs use _eyes.
		// GeckoLib takes the rhythm of the mask from the texture itself.
		pushTexture(bundle, snapshot, glow.mask.ref, at.texture(to.name + MASK[profile.format]), 'glow mask', false);
		bundle.notes.push(...maskNotes(snapshot, glow));
	}
	const identifier = (path: string) => {
		const make = to.mappings === 'yarn' ? (to.minecraft === '1.20.1' ? 'new Identifier' : 'Identifier.of') : to.minecraft === '1.20.1' ? 'new ResourceLocation' : 'ResourceLocation.fromNamespaceAndPath';
		return `${make}("${to.modId}", "${path}")`;
	};

	if (profile.format === 'geckolib_model') {
		const geo = structuredClone(compiled.geo!);
		geo['minecraft:geometry'][0].description.identifier = `geometry.${to.name}`;
		// 4.999999999 is what a computer makes of 5. Blockbench lays out box UV for 5, GeckoLib would for 4.
		for (const cube of geo['minecraft:geometry'][0].bones?.flatMap((bone) => bone.cubes ?? []) ?? []) cube.size = cube.size.map((v) => (Math.abs(v - Math.round(v)) < 1e-7 ? Math.round(v) : v)) as Vec3;
		const text = toJson(geo);
		bundle.files.unshift({ path: at.geo, data: text, what: 'GeckoLib model' });
		const read = readGeo(JSON.parse(text));
		compare(bundle, quads, read.quads);
		bundle.differences.push(...compareBones(snapshot, read.bones));
		bundle.checked.push(`${read.bones.size} bones`);
		if (snapshot.animations.length) {
			// GeckoLib takes a key at 0 only as the first one, so behind another key it sits a ten-thousandth of a second earlier.
			const shape = (keys: GameKey[], clip: Animation, channel: Channel) => (to.minecraft === '1.20.1' ? asLines(keys, clip, channel) : overSeam(keys, clip, -0.002));
			const write = (clips: Clip[]) => toJson(writeGeoAnimations(shaped(clips, shape).map((clip) => ({ ...clip, effects: compiled.effects?.[clip.animation.name] }))));
			const text = animate(bundle, snapshot, { write, play: (text) => playGeoAnimations(JSON.parse(text) as GeoAnimationJson, to.minecraft), expressions: true });
			bundle.files.push({ path: at.animations, data: text, what: 'GeckoLib animations' });
		}
		const chosen = particleOf(snapshot, particle ?? texture.ref);
		const particles = { particle: chosen.link ?? at.textureLink(to.name) };
		if (target === 'geckolib4.item' || (target === 'geckolib4.block' && companions)) {
			const item: BlockModelJson = { parent: 'builtin/entity', textures: particles };
			if (Object.keys(compiled.display).length) item.display = compiled.display;
			else bundle.notes.push('No display values yet: the item will sit wrong in the hand and the inventory. Set them with bb_display.');
			bundle.files.push({ path: at.itemModel, data: toJson(item), what: 'item model with the display values' });
			readBlockModel(item);
		}
		if (target === 'geckolib4.block' && companions) {
			warnParticle(bundle, snapshot, chosen.ref);
			bundle.files.push({ path: at.blockModel, data: toJson({ textures: particles }), what: 'block model for the breaking particles', starter: true });
			bundle.files.push({ path: at.blockstate, data: toJson({ variants: { '': { model: `${to.modId}:block/${to.name}` } } }), what: 'blockstate', starter: true });
		}
		if (at.group === 'armor') bundle.usage.push(`Files lie under geo/armor, animations/armor and textures/armor. Point your GeoModel at ${to.modId}:geo/armor/${to.name}.geo.json.`);
		else bundle.usage.push(`new Defaulted${at.group[0].toUpperCase()}${at.group.slice(1)}GeoModel<>(${identifier(to.name)}) finds all of them.`);
		if (target === 'geckolib4.block') bundle.usage.push(...blockCode({ to, facing: !!facing, full: false, boxes: outline(snapshot, true) }));
		if (soft) bundle.usage.push(to.mappings === 'yarn'
			? 'Half transparent pixels, in the GeoModel: @Override public RenderLayer getRenderType(T animatable, Identifier texture) { return RenderLayer.getEntityTranslucent(texture); }'
			: 'Half transparent pixels, in the GeoModel: @Override public RenderType getRenderType(T animatable, ResourceLocation texture) { return RenderType.entityTranslucent(texture); }');
		if (glow) bundle.usage.push('Glow: addRenderLayer(new AutoGlowingGeoLayer<>(this)); in the constructor of the renderer.');
		if (snapshot.animations.length) bundle.usage.push(`Animation names: ${snapshot.animations.map((a) => a.name).join(', ')}`);
		if (target === 'geckolib4.entity') bundle.usage.push(...controllerCode(snapshot, to.minecraft, blendTicks(new Rig(snapshot))));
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
		const text = animate(bundle, snapshot, { write: (clips) => writeJavaAnimations(shaped(clips, (keys, clip) => overSeam(keys, clip)), to), play: (text) => playJavaAnimations(text, names), expressions: false });
		bundle.files.push({ path: at.javaAnimations, data: text, what: 'animation class' });
		bundle.usage.push(`In the model's ${to.mappings === 'yarn' ? 'setAngles: this.updateAnimation(entity.idleState' : 'setupAnim: this.animate(entity.idleState'}, ${classes.animations}.${[...names.values()][0]}, ageInTicks). Constants: ${[...names.values()].join(', ')}`);
		const walk = snapshot.animations.find(({ name, loop }) => loop === 'loop' && clipKind(name) === 'walk');
		if (walk) bundle.usage.push(`The walk fades in and out by itself with ${to.mappings === 'yarn' ? `this.animateMovement(${classes.animations}.${names.get(walk.name)}, limbAngle, limbDistance, 2.0F, 2.5F)` : `this.animateWalk(${classes.animations}.${names.get(walk.name)}, limbSwing, limbSwingAmount, 2.0F, 2.5F)`}, and its steps follow the speed: no AnimationState for it. All clips that play add up, so one that plays once has to begin and end at rest.`);
		if (snapshot.animations.some((animation) => animation.loop === 'once')) bundle.notes.push('The game holds the last frame of an animation that does not loop until its AnimationState is stopped.');
	}
	bundle.usage.unshift(`Register ${classes.model}.LAYER with ${classes.model}::${to.mappings === 'yarn' ? 'getTexturedModelData' : 'createBodyLayer'}, then build the model from context.${to.mappings === 'yarn' ? 'getPart' : 'bakeLayer'}(${classes.model}.LAYER) in the renderer.`);
	if (soft) bundle.usage.push(`Half transparent pixels: call super(${to.mappings === 'yarn' ? 'RenderLayer::getEntityTranslucent' : 'RenderType::entityTranslucent'}); first in the constructor of ${classes.model}.`);
	if (pictures.length) {
		const [{ frametime, glow }] = effectNotes(snapshot).length ? effectNotes(snapshot) : [{ frametime: 2, glow: true }];
		pictures.forEach(({ ref }, i) => pushTexture(bundle, snapshot, ref, at.texture(`${to.name}_fx_${i + 1}`), `effect frame ${i + 1}`));
		bundle.files.push({ path: at.javaLayer, data: writeEffectLayer(to, { path: at.textureFile(`${to.name}_fx_#`), frames: pictures.length, ticks: frametime, glow }), what: 'layer class that plays the effect' });
		bundle.usage.push(`Effect: ${to.mappings === 'yarn' ? 'addFeature' : 'addLayer'}(new ${classes.layer}<>(this)); in the constructor of the renderer. Without it the effect is not there.`);
	}
	if (glow) {
		const link = identifier(at.textureFile(`${to.name}_eyes`));
		bundle.usage.push(to.mappings === 'yarn'
			? `Glow: addFeature(new EyesFeatureRenderer<>(this) { public RenderLayer getEyesTexture() { return RenderLayer.getEyes(${link}); } }); in the constructor of the renderer.`
			: `Glow: addLayer(new EyesLayer<>(this) { public RenderType renderType() { return RenderType.eyes(${link}); } }); in the constructor of the renderer.`);
	}
	return bundle;
}

/** The texture without the pixels of the frames. */
function withoutFrames(snapshot: Snapshot, texture: Snapshot['textures'][number], pictures: Snapshot['textures']): Snapshot {
	const own = snapshot.pixels![texture.ref].slice();
	for (const { ref } of pictures) snapshot.pixels![ref].forEach((v, i) => { if (i % 4 === 3 && v) own.fill(0, i - 3, i + 1); });
	return { ...snapshot, pixels: { ...snapshot.pixels, [texture.ref]: own } };
}

const MASK = { geckolib_model: '_glowmask', modded_entity: '_eyes', java_block: '_emissive' } as const;

/** A resource of the game or another mod is taken as it is, everything else has to be a texture of the model. */
function particleOf(snapshot: Snapshot, wanted: string | undefined): { link?: string; ref?: string } {
	if (!wanted) return {};
	if (/^([a-z0-9_.-]+:)?(block|item)\/[a-z0-9_./-]+$/.test(wanted) && !wanted.endsWith('.png')) return { link: wanted.includes(':') ? wanted : `minecraft:${wanted}` };
	const named = snapshot.textures.find((texture) => texture.name === wanted || texture.name === `${wanted}.png`);
	if (!named && wanted.includes(':')) throw new ToolError('BAD_INPUT', `"${wanted}" is not the name of a block or item texture.`, 'Write it like minecraft:block/spruce_planks, or name a texture of the model.');
	return { ref: named?.ref ?? resolveRef(snapshot.textures, wanted, 'texture').ref };
}

/** Each particle shows a random quarter of the picture, empty pixels included. */
function warnParticle(bundle: Bundle, snapshot: Snapshot, ref: string | undefined): void {
	const texture = snapshot.textures.find((t) => t.ref === ref);
	if (!texture) return;
	// The game drops what is less than a tenth opaque. Of a film strip the first frame counts.
	const pixels = snapshot.pixels![texture.ref].subarray(0, texture.width * Math.round(texture.width * (texture.uvHeight / texture.uvWidth)) * 4);
	let empty = 0;
	for (let at = 3; at < pixels.length; at += 4) if (pixels[at] < 26) empty++;
	const share = empty / (pixels.length / 4);
	if (share > 0.2) bundle.notes.push(`Breaking particles come from the whole of ${texture.ref}, and ${Math.round(share * 100)}% of it is transparent: many would be invisible. Pass particle, a vanilla texture of the same material such as minecraft:block/spruce_planks.`);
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
const shaped = (clips: Clip[], shape: (keys: GameKey[], animation: Animation, channel: Channel) => GameKey[]): Clip[] =>
	clips.map(({ animation, tracks }) => ({ animation, tracks: tracks.map((track) => ({ ...track, keys: shape(track.keys, animation, track.channel) })) }));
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

function pushTexture(bundle: Bundle, snapshot: Snapshot, ref: string, path: string, what = 'texture', moves = true): void {
	const texture = snapshot.textures.find((t) => t.ref === ref)!;
	const pixels = snapshot.pixels![ref];
	const data = encodePng(pixels, texture.width, texture.height);
	bundle.files.push({ path, data, what });
	const read = decodePng(data);
	if (read.width !== texture.width || !Buffer.from(read.rgba).equals(Buffer.from(pixels))) bundle.differences.push(`${ref}: the picture changed while it was written`);
	bundle.checked.push(`${texture.width}x${texture.height} ${what}`);
	const frames = texture.height / texture.width / (texture.uvHeight / texture.uvWidth);
	if (moves && frames > 1 && frames % 1 === 0) {
		const animation = { ...(texture.uvWidth === texture.uvHeight ? {} : { width: texture.width, height: texture.height / frames }), frametime: texture.frameTime ?? 1, ...(texture.frameInterpolate ? { interpolate: true } : {}), ...(texture.frameOrder ? { frames: texture.frameOrder } : {}) };
		bundle.files.push({ path: `${path}.mcmeta`, data: toJson({ animation }), what: `${frames} frames` });
	}
}

/** Gives faces on the border their cullface where nobody has set one, and says how many. */
function cull(head: BlockModelJson, elements: NonNullable<BlockModelJson['elements']>): number {
	let count = 0;
	for (const element of elements) {
		const quads = readBlockModel({ ...head, elements: [element] });
		Object.entries(element.faces).forEach(([side, face], i) => {
			if (face.cullface || !onBorder(quads[i], side as FaceName)) return;
			face.cullface = side;
			count++;
		});
	}
	return count;
}

function starters(bundle: Bundle, at: ReturnType<typeof paths>, to: Destination, item: BlockModelJson, facing?: boolean): void {
	const model = `${to.modId}:block/${to.name}`;
	const variants = facing ? Object.fromEntries(['north', 'east', 'south', 'west'].map((side, i) => [`facing=${side}`, { model, ...(i && { y: i * 90 }) }])) : { '': { model } };
	bundle.files.push({ path: at.blockstate, data: toJson({ variants }), what: facing ? 'blockstate, four directions' : 'blockstate', starter: true });
	bundle.files.push({ path: at.itemModel, data: toJson(item), what: 'item model', starter: true });
}

type Clear = 'solid' | 'holes' | 'soft';
const clearest = (all: Clear[]): Clear => (['soft', 'holes'] as const).find((one) => all.includes(one)) ?? 'solid';
/** What the pixels on faces that are drawn ask of the game: nothing, holes, or half transparent colours. */
function seeThrough(snapshot: Snapshot, ref: string | undefined): Clear {
	const texture = snapshot.textures.find((t) => t.ref === ref);
	const pixels = texture && snapshot.pixels?.[texture.ref];
	if (!texture || !pixels) return 'solid';
	const scale = texture.width / texture.uvWidth;
	const count = { solid: 0, holes: 0, soft: 0 };
	for (const cube of snapshot.cubes) for (const face of Object.values(cube.faces)) {
		if (!face.enabled || face.texture !== ref) continue;
		const [x1, x2] = [face.uv[0], face.uv[2]].map((v) => Math.round(v * scale)).sort((a, b) => a - b);
		const [y1, y2] = [face.uv[1], face.uv[3]].map((v) => Math.round(v * scale)).sort((a, b) => a - b);
		for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) {
			// Cutout shows everything above a tenth, and shows it solid.
			const alpha = pixels[(y * texture.width + x) * 4 + 3] ?? 255;
			count[alpha === 255 ? 'solid' : alpha > 25 && alpha < 230 ? 'soft' : 'holes']++;
		}
	}
	// A few half transparent pixels are a slip, not glass, and must not cost the whole block its sharp edges.
	return count.soft > Math.max(3, (count.soft + count.solid) * 0.02) ? 'soft' : count.holes || count.soft ? 'holes' : 'solid';
}
