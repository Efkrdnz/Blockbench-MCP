import { apply, multiply, rotation, ToolError, translation, type Animation, type Channel, type Matrix, type Snapshot, type Vec2, type Vec3 } from '@bbmcp/contract';
import { spline, type GameTrack, type Player } from './curves.ts';
import type { Mappings, MinecraftVersion } from './mod.ts';
import { className, constantName, unique, variableName } from './names.ts';
import { exportedCubes, transformQuad, type BoneFrame, type Quad } from './quads.ts';

/** Everything that differs between Mojang and Yarn names. The versions differ only in how a resource location is made. */
const NAMES = {
	mojmap: {
		imports: [
			'net.minecraft.client.model.HierarchicalModel',
			'net.minecraft.client.model.geom.ModelLayerLocation',
			'net.minecraft.client.model.geom.ModelPart',
			'net.minecraft.client.model.geom.PartPose',
			'net.minecraft.client.model.geom.builders.CubeDeformation',
			'net.minecraft.client.model.geom.builders.CubeListBuilder',
			'net.minecraft.client.model.geom.builders.LayerDefinition',
			'net.minecraft.client.model.geom.builders.MeshDefinition',
			'net.minecraft.client.model.geom.builders.PartDefinition',
			'net.minecraft.resources.ResourceLocation',
			'net.minecraft.world.entity.Entity',
		],
		base: 'HierarchicalModel',
		layer: 'ModelLayerLocation',
		location: { '1.20.1': (id: string, path: string) => `new ResourceLocation("${id}", "${path}")`, '1.21.1': (id: string, path: string) => `ResourceLocation.fromNamespaceAndPath("${id}", "${path}")` },
		create: 'public static LayerDefinition createBodyLayer()',
		mesh: 'MeshDefinition',
		part: 'PartDefinition',
		rootPart: 'getRoot',
		child: 'addOrReplaceChild',
		cubes: 'CubeListBuilder.create()',
		uv: 'texOffs',
		mirror: 'mirror',
		box: 'addBox',
		grow: 'CubeDeformation',
		pose: 'PartPose.offset',
		turned: 'PartPose.offsetAndRotation',
		finish: (width: number, height: number) => `LayerDefinition.create(mesh, ${width}, ${height})`,
		getRoot: 'root',
		setAngles: 'setupAnim',
		reset: 'this.root().getAllParts().forEach(ModelPart::resetPose);',
	},
	yarn: {
		imports: [
			'net.minecraft.client.model.Dilation',
			'net.minecraft.client.model.ModelData',
			'net.minecraft.client.model.ModelPart',
			'net.minecraft.client.model.ModelPartBuilder',
			'net.minecraft.client.model.ModelPartData',
			'net.minecraft.client.model.ModelTransform',
			'net.minecraft.client.model.TexturedModelData',
			'net.minecraft.client.render.entity.model.EntityModelLayer',
			'net.minecraft.client.render.entity.model.SinglePartEntityModel',
			'net.minecraft.entity.Entity',
			'net.minecraft.util.Identifier',
		],
		base: 'SinglePartEntityModel',
		layer: 'EntityModelLayer',
		location: { '1.20.1': (id: string, path: string) => `new Identifier("${id}", "${path}")`, '1.21.1': (id: string, path: string) => `Identifier.of("${id}", "${path}")` },
		create: 'public static TexturedModelData getTexturedModelData()',
		mesh: 'ModelData',
		part: 'ModelPartData',
		rootPart: 'getRoot',
		child: 'addChild',
		cubes: 'ModelPartBuilder.create()',
		uv: 'uv',
		mirror: 'mirrored',
		box: 'cuboid',
		grow: 'Dilation',
		pose: 'ModelTransform.pivot',
		turned: 'ModelTransform.of',
		finish: (width: number, height: number) => `TexturedModelData.of(mesh, ${width}, ${height})`,
		getRoot: 'getPart',
		setAngles: 'setAngles',
		reset: 'this.getPart().traverse().forEach(ModelPart::resetTransform);',
	},
} as const;

export interface JavaOptions {
	name: string;
	modId: string;
	/** Package of the model class. */
	package: string;
	minecraft: MinecraftVersion;
	mappings: Mappings;
}
export const javaClasses = (name: string) => ({ model: `${className(name)}Model`, animations: `${className(name)}Animations`, layer: `${className(name)}EffectLayer` });

const float = (value: number, digits = 4): string => {
	const text = String(Math.round(value * 10 ** digits) / 10 ** digits || 0);
	return `${text.includes('.') ? text : `${text}.0`}F`;
};
const floats = (values: readonly number[], digits?: number) => values.map((v) => float(v, digits)).join(', ');
const radians = (degrees: number) => (degrees * Math.PI) / 180;
const note = (options: JavaOptions) => `/** Written by Blockbench MCP for Minecraft ${options.minecraft}. Change the model in Blockbench and export it again. */`;

interface Part {
	name: string;
	parent: Part | null;
	pivot: Vec3;
	rotation: Vec3;
	cubes: Snapshot['cubes'];
	/** Carries cubes with a rotation of their own, which the game knows only for parts. */
	helper: boolean;
}

function parts(snapshot: Snapshot): Part[] {
	const names = new Set(snapshot.bones.map((bone) => bone.name));
	const cubes = exportedCubes(snapshot);
	const out: Part[] = [];
	const straight = (cube: (typeof cubes)[number]) => cube.rotation.every((v) => v === 0);
	const add = (part: Part) => {
		out.push(part);
		return part;
	};
	const fill = (part: Part, own: typeof cubes) => {
		part.cubes = own.filter(straight);
		const helpers = new Map<string, Part>();
		for (const cube of own.filter((c) => !straight(c))) {
			const key = JSON.stringify([cube.origin, cube.rotation]);
			let helper = helpers.get(key);
			if (!helper) helpers.set(key, (helper = add({ name: unique(`${cube.name}_turned`, names), parent: part, pivot: cube.origin, rotation: cube.rotation, cubes: [], helper: true })));
			helper.cubes.push(cube);
		}
	};
	const visit = (ref: string | null, parent: Part | null) => {
		for (const bone of snapshot.bones.filter((b) => b.parent === ref && b.export)) {
			const part = add({ name: bone.name, parent, pivot: bone.pivot, rotation: bone.rotation, cubes: [], helper: false });
			fill(part, cubes.filter((cube) => cube.parent === bone.ref));
			visit(bone.ref, part);
		}
	};
	visit(null, null);
	const loose = cubes.filter((cube) => cube.parent === null);
	if (loose.length) fill(add({ name: unique('loose_cubes', names), parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0], cubes: [], helper: true }), loose);
	return out;
}

/** The game's animation code takes the name "root" for the part that the model hands out as its root. */
export function rootBone(snapshot: Snapshot): string | null {
	const top = snapshot.bones.filter((bone) => bone.parent === null && bone.export);
	return top.length === 1 && top[0].name === 'root' && !exportedCubes(snapshot).some((cube) => cube.parent === null) ? 'root' : null;
}

export function writeJavaModel(snapshot: Snapshot, options: JavaOptions): string {
	const n = NAMES[options.mappings];
	const { model } = javaClasses(options.name);
	const all = parts(snapshot);
	const taken = new Set(['mesh', 'parts', 'root', 'entity']);
	const variables = new Map(all.map((part) => [part, part.name === 'root' && !part.parent ? unique('rootPart', taken) : unique(variableName(part.name), taken)]));
	const lines: string[] = [];
	const indent = '\t\t';
	for (const part of all) {
		const from = part.parent?.pivot;
		const offset: Vec3 = from ? [from[0] - part.pivot[0], from[1] - part.pivot[1], part.pivot[2] - from[2]] : [-part.pivot[0], 24 - part.pivot[1], part.pivot[2]];
		const turned = part.rotation.some((v) => v !== 0);
		const pose = turned ? `${n.turned}(${floats(offset)}, ${floats([radians(-part.rotation[0]), radians(-part.rotation[1]), radians(part.rotation[2])], 6)})` : `${n.pose}(${floats(offset)})`;
		const cubes = part.cubes.map((cube) => {
			const size = cube.to.map((v, i) => v - cube.from[i]);
			const corner = [part.pivot[0] - cube.to[0], part.pivot[1] - cube.to[1], cube.from[2] - part.pivot[2]];
			const grow = cube.inflate ? `, new ${n.grow}(${float(cube.inflate)})` : '';
			const box = `.${n.uv}(${cube.uvOffset.join(', ')})${cube.mirrorUv ? `.${n.mirror}()` : ''}.${n.box}(${floats([...corner, ...size])}${grow})${cube.mirrorUv ? `.${n.mirror}(false)` : ''}`;
			return `\n${indent}\t\t${box}`;
		});
		const used = all.some((other) => other.parent === part);
		const start = used ? `${n.part} ${variables.get(part)} = ` : '';
		lines.push(`${indent}${start}${part.parent ? variables.get(part.parent) : 'parts'}.${n.child}("${part.name}", ${n.cubes}${cubes.join('')}${cubes.length ? `,\n${indent}\t\t` : ', '}${pose});`);
	}
	const imports = n.imports.filter((name) => !/CubeDeformation|Dilation/.test(name) || snapshot.cubes.some((cube) => cube.inflate));
	return `package ${options.package};

${imports.map((name) => `import ${name};`).join('\n')}

${note(options)}
public class ${model}<T extends Entity> extends ${n.base}<T> {
	public static final ${n.layer} LAYER = new ${n.layer}(${n.location[options.minecraft](options.modId, options.name)}, "main");

	private final ModelPart root;

	public ${model}(ModelPart root) {
		this.root = ${rootBone(snapshot) ? 'root.getChild("root")' : 'root'};
	}

	${n.create} {
		${n.mesh} mesh = new ${n.mesh}();
		${n.part} parts = mesh.${n.rootPart}();

${lines.join('\n\n')}

		return ${n.finish(snapshot.project.uvWidth, snapshot.project.uvHeight)};
	}

	@Override
	public ModelPart ${n.getRoot}() {
		return this.root;
	}

	@Override
	public void ${n.setAngles}(T entity, float limbSwing, float limbSwingAmount, float ageInTicks, float netHeadYaw, float headPitch) {
		${n.reset}
	}
}
`;
}

const LAYER_NAMES = {
	mojmap: {
		imports: ['com.mojang.blaze3d.vertex.PoseStack', 'net.minecraft.client.model.EntityModel', 'net.minecraft.client.renderer.MultiBufferSource', 'net.minecraft.client.renderer.RenderType', 'net.minecraft.client.renderer.entity.RenderLayerParent', 'net.minecraft.client.renderer.entity.layers.RenderLayer', 'net.minecraft.client.renderer.texture.OverlayTexture', 'net.minecraft.resources.ResourceLocation', 'net.minecraft.world.entity.Entity'],
		base: 'RenderLayer', parent: 'RenderLayerParent', id: 'ResourceLocation', pose: 'PoseStack', buffers: 'MultiBufferSource', type: 'RenderType',
		glow: 'RenderType.eyes', plain: 'RenderType.entityCutoutNoCull', model: 'getParentModel()', draw: 'renderToBuffer', none: 'OverlayTexture.NO_OVERLAY',
	},
	yarn: {
		imports: ['net.minecraft.client.render.OverlayTexture', 'net.minecraft.client.render.RenderLayer', 'net.minecraft.client.render.VertexConsumerProvider', 'net.minecraft.client.render.entity.feature.FeatureRenderer', 'net.minecraft.client.render.entity.feature.FeatureRendererContext', 'net.minecraft.client.render.entity.model.EntityModel', 'net.minecraft.client.util.math.MatrixStack', 'net.minecraft.entity.Entity', 'net.minecraft.util.Identifier'],
		base: 'FeatureRenderer', parent: 'FeatureRendererContext', id: 'Identifier', pose: 'MatrixStack', buffers: 'VertexConsumerProvider', type: 'RenderLayer',
		glow: 'RenderLayer.getEyes', plain: 'RenderLayer.getEntityCutoutNoCull', model: 'getContextModel()', draw: 'render', none: 'OverlayTexture.DEFAULT_UV',
	},
} as const;
/** The class that shows one picture after the other over the model, as the game's own glowing eyes are drawn. */
export function writeEffectLayer(options: JavaOptions, textures: { path: string; frames: number; ticks: number; glow: boolean }): string {
	const n = LAYER_NAMES[options.mappings], name = javaClasses(options.name).layer, { path, frames, ticks, glow } = textures;
	const colour = options.minecraft === '1.20.1' ? ', 1.0F, 1.0F, 1.0F, 1.0F' : '';
	return `package ${options.package};

${n.imports.map((name) => `import ${name};`).join('\n')}

${note(options)}
public class ${name}<T extends Entity, M extends EntityModel<T>> extends ${n.base}<T, M> {
	private static final int TICKS_PER_FRAME = ${ticks};
	private static final ${n.type}[] FRAMES = new ${n.type}[${frames}];

	static {
		for (int i = 0; i < FRAMES.length; i++) {
			FRAMES[i] = ${glow ? n.glow : n.plain}(${NAMES[options.mappings].location[options.minecraft](options.modId, `${path}`).replace(/"([^"]*)#([^"]*)"\)$/, '"$1" + (i + 1) + "$2")')});
		}
	}

	public ${name}(${n.parent}<T, M> parent) {
		super(parent);
	}

	@Override
	public void render(${n.pose} pose, ${n.buffers} buffers, int light, T entity, float limbSwing, float limbSwingAmount, float partialTick, float ageInTicks, float netHeadYaw, float headPitch) {
		${n.type} frame = FRAMES[(int) (ageInTicks / TICKS_PER_FRAME) % FRAMES.length];
		this.${n.model}.${n.draw}(pose, buffers.getBuffer(frame), ${glow ? '15728880' : 'light'}, ${n.none}${colour});
	}
}
`;
}

const ANIMATION_NAMES = {
	mojmap: {
		imports: ['AnimationChannel', 'AnimationDefinition', 'Keyframe', 'KeyframeAnimations'].map((name) => `net.minecraft.client.animation.${name}`),
		type: 'AnimationDefinition',
		start: 'AnimationDefinition.Builder.withLength',
		add: 'addAnimation',
		track: 'AnimationChannel',
		target: { rotation: 'AnimationChannel.Targets.ROTATION', position: 'AnimationChannel.Targets.POSITION', scale: 'AnimationChannel.Targets.SCALE' },
		vector: { rotation: 'KeyframeAnimations.degreeVec', position: 'KeyframeAnimations.posVec', scale: 'KeyframeAnimations.scaleVec' },
		into: { linear: 'AnimationChannel.Interpolations.LINEAR', catmullrom: 'AnimationChannel.Interpolations.CATMULLROM' },
	},
	yarn: {
		imports: ['Animation', 'AnimationHelper', 'Keyframe', 'Transformation'].map((name) => `net.minecraft.client.render.entity.animation.${name}`),
		type: 'Animation',
		start: 'Animation.Builder.create',
		add: 'addBoneAnimation',
		track: 'Transformation',
		target: { rotation: 'Transformation.Targets.ROTATE', position: 'Transformation.Targets.TRANSLATE', scale: 'Transformation.Targets.SCALE' },
		vector: { rotation: 'AnimationHelper.createRotationalVector', position: 'AnimationHelper.createTranslationalVector', scale: 'AnimationHelper.createScalingVector' },
		into: { linear: 'Transformation.Interpolations.LINEAR', catmullrom: 'Transformation.Interpolations.CUBIC' },
	},
} as const;
const SIGNS: Record<Channel, Vec3> = { rotation: [-1, -1, 1], position: [-1, 1, 1], scale: [1, 1, 1] };

export function animationConstants(animations: Animation[], model: string): Map<string, string> {
	const taken = new Set<string>();
	return new Map(animations.map((animation) => [animation.name, unique(constantName(animation.name, model), taken)]));
}

export function writeJavaAnimations(clips: { animation: Animation; tracks: GameTrack[] }[], options: JavaOptions): string {
	const n = ANIMATION_NAMES[options.mappings];
	const constants = animationConstants(clips.map((clip) => clip.animation), options.name);
	const body = clips.map(({ animation, tracks }) => {
		const channels = tracks.map(({ bone, channel, keys }) => {
			const rows = keys.map((key) => {
				const vector = key.v.map((v, i) => (v as number) * SIGNS[channel][i]);
				return `\t\t\t\tnew Keyframe(${float(key.t / 20)}, ${n.vector[channel]}(${floats(vector)}), ${n.into[key.into]})`;
			});
			return `\t\t\t.${n.add}("${bone}", new ${n.track}(${n.target[channel]},\n${rows.join(',\n')}))`;
		});
		return `\tpublic static final ${n.type} ${constants.get(animation.name)} = ${n.start}(${float(animation.length / 20)})${animation.loop === 'loop' ? '.looping()' : ''}\n${channels.join('\n')}${channels.length ? '\n' : ''}\t\t\t.build();`;
	});
	return `package ${options.package};

${n.imports.map((name) => `import ${name};`).join('\n')}

${note(options)}
public final class ${javaClasses(options.name).animations} {
	private ${javaClasses(options.name).animations}() {
	}

${body.join('\n\n')}
}
`;
}

// Reading it back

const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:E-?\d+)?F?`;
const list = (text: string) => text.split(',').map((part) => Number(part.trim().replace(/F$/, '')));
const broken = (what: string) => new ToolError('INTERNAL', `The generated Java could not be read back: ${what}.`, 'Report this as a bug.');

/** Reads the class and builds the cubes the way the game's own model code does. */
export function readJavaModel(source: string): { quads: Quad[]; bones: Map<string, BoneFrame> } {
	const size = /(?:LayerDefinition\.create|TexturedModelData\.of)\(mesh, (\d+), (\d+)\)/.exec(source);
	if (!size) throw broken('no texture size');
	const [width, height] = [Number(size[1]), Number(size[2])];
	const statement = /(?:(?:PartDefinition|ModelPartData) (\w+) = )?(\w+)\.(?:addOrReplaceChild|addChild)\("([^"]+)",\s*(?:CubeListBuilder|ModelPartBuilder)\.create\(\)([\s\S]*?),\s*(PartPose|ModelTransform)\.(\w+)\(([^)]*)\)\);/g;
	const world = new Map<string, Matrix>([['parts', [-1, 0, 0, 0, 0, -1, 0, 24, 0, 0, 1, 0]]]);
	const siblings = new Set<string>();
	const quads: Quad[] = [];
	const bones = new Map<string, BoneFrame>();
	for (const [, variable, parent, name, cubes, , pose, values] of source.matchAll(statement)) {
		const above = world.get(parent);
		if (!above) throw broken(`part "${name}" hangs on an unknown part`);
		if (siblings.has(`${parent}/${name}`)) throw broken(`part "${name}" exists twice`);
		siblings.add(`${parent}/${name}`);
		const numbers = list(values);
		const turned = pose === 'offsetAndRotation' || pose === 'of';
		if (numbers.length !== (turned ? 6 : 3) || numbers.some(Number.isNaN)) throw broken(`the pose of "${name}"`);
		let matrix = multiply(above, translation(numbers.slice(0, 3) as Vec3));
		if (turned) matrix = multiply(matrix, rotation(numbers.slice(3).map((v) => (v * 180) / Math.PI) as Vec3));
		if (variable) world.set(variable, matrix);
		// The game's model space counts x and y the other way round.
		bones.set(name, [apply(matrix, [0, 0, 0]), apply(matrix, [-1, 0, 0]), apply(matrix, [0, -1, 0])]);
		quads.push(...readCubes(cubes, name).map((quad) => {
			for (const corner of quad.corners) corner.uv = [corner.uv[0] / width, corner.uv[1] / height];
			return transformQuad(quad, matrix);
		}));
	}
	const expected = source.match(/\.(?:addOrReplaceChild|addChild)\(/g)?.length ?? 0;
	if (bones.size !== expected) throw broken(`${expected - bones.size} parts`);
	return { quads, bones };
}

function readCubes(chain: string, part: string): Quad[] {
	let uv: Vec2 = [0, 0], mirror = false, count = 0;
	const quads: Quad[] = [];
	const call = new RegExp(String.raw`\.(texOffs|uv|mirror|mirrored|addBox|cuboid)\(((?:${NUMBER}(?:, )?)*)(?:new (?:CubeDeformation|Dilation)\((${NUMBER})\)|(false))?\)`, 'g');
	for (const [, method, values, grow, off] of chain.matchAll(call)) {
		if (method === 'texOffs' || method === 'uv') uv = list(values) as Vec2;
		else if (method === 'mirror' || method === 'mirrored') mirror = !off;
		else quads.push(...boxQuads(list(values.replace(/, $/, '')), uv, mirror, grow ? list(grow)[0] : 0, `${part} cube ${count++}`));
	}
	return quads;
}

/** The game's cube: box UV from the size as it is, without rounding. */
export function boxQuads([x, y, z, w, h, d]: number[], [u, v]: Vec2, mirror: boolean, grow: number, label: string): Quad[] {
	let [x1, x2] = [x - grow, x + w + grow];
	if (mirror) [x1, x2] = [x2, x1];
	const [y1, y2, z1, z2] = [y - grow, y + h + grow, z - grow, z + d + grow];
	const quad = (side: string, corners: Vec3[], left: number, top: number, right: number, bottom: number): Quad => ({
		label: `${label} ${side}`,
		corners: [
			{ at: corners[0], uv: [right, top] },
			{ at: corners[1], uv: [left, top] },
			{ at: corners[2], uv: [left, bottom] },
			{ at: corners[3], uv: [right, bottom] },
		],
	});
	// The model stands on its head in the game: y points down, so "down" is the side that ends up on top.
	return [
		quad('top', [[x2, y1, z2], [x1, y1, z2], [x1, y1, z1], [x2, y1, z1]], u + d, v, u + d + w, v + d),
		quad('bottom', [[x2, y2, z1], [x1, y2, z1], [x1, y2, z2], [x2, y2, z2]], u + d + w, v + d, u + d + w + w, v),
		quad('right side', [[x1, y1, z1], [x1, y1, z2], [x1, y2, z2], [x1, y2, z1]], u, v + d, u + d, v + d + h),
		quad('front', [[x2, y1, z1], [x1, y1, z1], [x1, y2, z1], [x2, y2, z1]], u + d, v + d, u + d + w, v + d + h),
		quad('left side', [[x2, y1, z2], [x2, y1, z1], [x2, y2, z1], [x2, y2, z2]], u + d + w, v + d, u + d + w + d, v + d + h),
		quad('back', [[x1, y1, z2], [x2, y1, z2], [x2, y2, z2], [x1, y2, z2]], u + d + w + d, v + d, u + d + w + d + w, v + d + h),
	];
}

/** Plays the animation class as `KeyframeAnimations` / `AnimationHelper` do. */
export function playJavaAnimations(source: string, names: Map<string, string>): Player {
	interface Clip {
		length: number;
		looping: boolean;
		tracks: Map<string, { t: number; v: Vec3; curved: boolean }[]>;
	}
	const channels: Record<string, Channel> = { ROTATION: 'rotation', ROTATE: 'rotation', POSITION: 'position', TRANSLATE: 'position', SCALE: 'scale' };
	const clips = new Map<string, Clip>();
	for (const [, name, length, looping, body] of source.matchAll(/public static final \w+ (\w+) = [\w.]+\(([\d.]+)F\)(\.looping\(\))?([\s\S]*?)\.build\(\);/g)) {
		const tracks: Clip['tracks'] = new Map();
		for (const [, bone, target, rows] of body.matchAll(/\.(?:addAnimation|addBoneAnimation)\("([^"]+)", new \w+\(\w+\.Targets\.(\w+),([\s\S]*?\))\)\)(?=\s*(?:\.|$))/g)) {
			const channel = channels[target];
			const keys = [...rows.matchAll(/new Keyframe\((-?[\d.]+)F, [\w.]+\(([^)]*)\), [\w.]+\.(\w+)\)?/g)].map(([, t, v, into]) => ({
				t: Number(t),
				v: list(v).map((value, i) => value * SIGNS[channel][i]) as Vec3,
				curved: into === 'CATMULLROM' || into === 'CUBIC',
			}));
			if (keys.some((key, i) => i > 0 && key.t <= keys[i - 1].t)) throw broken(`${name} ${bone} has keys out of order`);
			tracks.set(`${bone}\n${channel}`, keys);
		}
		clips.set(name, { length: Number(length), looping: !!looping, tracks });
	}
	return (animation, bone, channel, tick) => {
		const clip = clips.get(names.get(animation) ?? '');
		const keys = clip?.tracks.get(`${bone}\n${channel}`);
		if (!clip || !keys?.length) return null;
		const time = tick / 20;
		const at = keys.findIndex((key) => time <= key.t);
		const from = Math.max(0, (at < 0 ? keys.length : at) - 1), to = Math.min(keys.length - 1, from + 1);
		const part = to === from ? 0 : Math.min(1, Math.max(0, (time - keys[from].t) / (keys[to].t - keys[from].t)));
		return [0, 1, 2].map((axis) => {
			const value = (i: number) => keys[Math.min(keys.length - 1, Math.max(0, i))].v[axis];
			return keys[to].curved ? spline(part, value(from - 1), value(from), value(to), value(to + 1)) : value(from) + (value(to) - value(from)) * part;
		}) as Vec3;
	};
}
