import type { Mappings, MinecraftVersion } from '../mod.ts';

/**
 * Just enough of the game's classes, written from their public signatures, to compile and run a generated class
 * without Minecraft. No game code: the bodies only record what they are given.
 */
export function stubs(mappings: Mappings, version: MinecraftVersion): Record<string, string> {
	const old = version === '1.20.1';
	const m = mappings === 'mojmap';
	const n = m
		? { geom: 'net.minecraft.client.model.geom', build: 'net.minecraft.client.model.geom.builders', model: 'net.minecraft.client.model', entity: 'net.minecraft.world.entity', id: 'net.minecraft.resources', anim: 'net.minecraft.client.animation' }
		: { geom: 'net.minecraft.client.model', build: 'net.minecraft.client.model', model: 'net.minecraft.client.render.entity.model', entity: 'net.minecraft.entity', id: 'net.minecraft.util', anim: 'net.minecraft.client.render.entity.animation' };
	const ID = m ? 'ResourceLocation' : 'Identifier', LAYER = m ? 'ModelLayerLocation' : 'EntityModelLayer', POSE = m ? 'PartPose' : 'ModelTransform', GROW = m ? 'CubeDeformation' : 'Dilation';
	const CUBES = m ? 'CubeListBuilder' : 'ModelPartBuilder', PART = m ? 'PartDefinition' : 'ModelPartData', MESH = m ? 'MeshDefinition' : 'ModelData', DONE = m ? 'LayerDefinition' : 'TexturedModelData', BASE = m ? 'HierarchicalModel' : 'SinglePartEntityModel';
	const DEF = m ? 'AnimationDefinition' : 'Animation', CHANNEL = m ? 'AnimationChannel' : 'Transformation', HELP = m ? 'KeyframeAnimations' : 'AnimationHelper';
	const files: Record<string, string> = {};
	const file = (pkg: string, name: string, body: string, imports: string[] = []) => {
		files[`${pkg.replaceAll('.', '/')}/${name}.java`] = `package ${pkg};\n${['java.util.*', 'java.util.stream.*', ...imports.filter((i) => i.slice(0, i.lastIndexOf('.')) !== pkg)].map((i) => `import ${i};`).join('\n')}\n${body}\n`;
	};
	file(n.entity, 'Entity', 'public class Entity {}');
	// The constructor is private from 1.21 on: a class written for 1.20.1 must fail here.
	file(n.id, ID, `public class ${ID} { ${old ? 'public' : 'private'} ${ID}(String space, String path) {} ${old ? '' : `public static ${ID} ${m ? 'fromNamespaceAndPath' : 'of'}(String space, String path) { return new ${ID}(space, path); }`} }`);
	file(m ? n.geom : n.model, LAYER, `public final class ${LAYER} { public ${LAYER}(${ID} model, String layer) {} }`, [`${n.id}.${ID}`]);
	file(n.geom, POSE, `public class ${POSE} { public final float[] v; ${POSE}(float... v) { this.v = v; }
		public static ${POSE} ${m ? 'offset' : 'pivot'}(float x, float y, float z) { return new ${POSE}(x, y, z, 0, 0, 0); }
		public static ${POSE} ${m ? 'offsetAndRotation' : 'of'}(float x, float y, float z, float a, float b, float c) { return new ${POSE}(x, y, z, a, b, c); } }`);
	file(n.build, GROW, `public class ${GROW} { public static final ${GROW} NONE = new ${GROW}(0.0F); public final float by; public ${GROW}(float by) { this.by = by; } }`);
	const [UV, MIRROR, BOX] = m ? ['texOffs', 'mirror', 'addBox'] : ['uv', 'mirrored', 'cuboid'];
	file(n.build, CUBES, `public class ${CUBES} { public final List<float[]> cubes = new ArrayList<>(); int u, v; boolean mirror;
		public static ${CUBES} create() { return new ${CUBES}(); }
		public ${CUBES} ${UV}(int u, int v) { this.u = u; this.v = v; return this; }
		public ${CUBES} ${MIRROR}() { return ${MIRROR}(true); }
		public ${CUBES} ${MIRROR}(boolean on) { mirror = on; return this; }
		public ${CUBES} ${BOX}(float x, float y, float z, float w, float h, float d) { return ${BOX}(x, y, z, w, h, d, ${GROW}.NONE); }
		public ${CUBES} ${BOX}(float x, float y, float z, float w, float h, float d, ${GROW} grow) { cubes.add(new float[] {u, v, mirror ? 1 : 0, x, y, z, w, h, d, grow.by}); return this; } }`);
	file(n.build, PART, `public class ${PART} { public final Map<String, ${PART}> children = new LinkedHashMap<>(); public final List<float[]> cubes; public final float[] pose;
		${PART}(List<float[]> cubes, float[] pose) { this.cubes = cubes; this.pose = pose; }
		public ${PART} ${m ? 'addOrReplaceChild' : 'addChild'}(String name, ${CUBES} builder, ${POSE} pose) { ${PART} part = new ${PART}(builder.cubes, pose.v); if (children.put(name, part) != null) throw new IllegalStateException("replaced " + name); return part; } }`, [`${n.geom}.${POSE}`]);
	file(n.build, MESH, `public class ${MESH} { private final ${PART} root = new ${PART}(new ArrayList<>(), new float[6]); public ${PART} getRoot() { return root; } }`);
	file(n.build, DONE, `public class ${DONE} { public final ${MESH} mesh; public final int width, height; ${DONE}(${MESH} mesh, int w, int h) { this.mesh = mesh; width = w; height = h; }
		public static ${DONE} ${m ? 'create' : 'of'}(${MESH} mesh, int w, int h) { return new ${DONE}(mesh, w, h); } }`);
	file(n.geom, 'ModelPart', `public final class ModelPart { final Map<String, ModelPart> children = new LinkedHashMap<>(); public final String name;
		public ModelPart(String name, ${PART} data) { this.name = name; data.children.forEach((key, part) -> children.put(key, new ModelPart(key, part))); }
		public ModelPart getChild(String name) { ModelPart part = children.get(name); if (part == null) throw new NoSuchElementException(name); return part; }
		public void ${m ? 'resetPose' : 'resetTransform'}() {}
		public Stream<ModelPart> ${m ? 'getAllParts' : 'traverse'}() { return Stream.concat(Stream.of(this), children.values().stream().flatMap(ModelPart::${m ? 'getAllParts' : 'traverse'})); } }`, [`${n.build}.${PART}`]);
	const [ROOT, ANGLES] = m ? ['root', 'setupAnim'] : ['getPart', 'setAngles'];
	file(n.model, 'EntityModel', `public abstract class EntityModel<T extends Entity> { public abstract void ${ANGLES}(T entity, float a, float b, float c, float d, float e); }`, [`${n.entity}.Entity`]);
	file(n.model, BASE, `public abstract class ${BASE}<E extends Entity> extends EntityModel<E> { public abstract ModelPart ${ROOT}(); }`, [`${n.entity}.Entity`, `${n.geom}.ModelPart`]);
	file('org.joml', 'Vector3f', 'public class Vector3f { public final float x, y, z; public Vector3f(float x, float y, float z) { this.x = x; this.y = y; this.z = z; } }');
	const joml = ['org.joml.Vector3f'];
	const [ROT, POS, SCALE, SMOOTH] = m ? ['ROTATION', 'POSITION', 'SCALE', 'CATMULLROM'] : ['ROTATE', 'TRANSLATE', 'SCALE', 'CUBIC'];
	const [DEG, MOVE, GROWN] = m ? ['degreeVec', 'posVec', 'scaleVec'] : ['createRotationalVector', 'createTranslationalVector', 'createScalingVector'];
	file(n.anim, 'Keyframe', `public record Keyframe(float timestamp, Vector3f target, ${CHANNEL}.Interpolation interpolation) {}`, joml);
	file(n.anim, CHANNEL, `public record ${CHANNEL}(Target target, Keyframe... keyframes) { public interface Target {} public interface Interpolation {}
		public static class Targets { public static final Target ${POS} = new Target() {}, ${ROT} = new Target() {}, ${SCALE} = new Target() {}; }
		public static class Interpolations { public static final Interpolation LINEAR = new Interpolation() {}, ${SMOOTH} = new Interpolation() {}; } }`);
	file(n.anim, HELP, `public class ${HELP} { public static Vector3f ${MOVE}(float x, float y, float z) { return new Vector3f(x, -y, z); }
		public static Vector3f ${DEG}(float x, float y, float z) { return new Vector3f(x * 0.017453292F, y * 0.017453292F, z * 0.017453292F); }
		public static Vector3f ${GROWN}(double x, double y, double z) { return new Vector3f((float) (x - 1), (float) (y - 1), (float) (z - 1)); } }`, joml);
	const [START, ADD] = m ? ['withLength', 'addAnimation'] : ['create', 'addBoneAnimation'];
	file(n.anim, DEF, `public record ${DEF}(float length, boolean looping, Map<String, List<${CHANNEL}>> bones) {
		public static class Builder { final float length; boolean loop; final Map<String, List<${CHANNEL}>> bones = new LinkedHashMap<>(); Builder(float length) { this.length = length; }
			public static Builder ${START}(float length) { return new Builder(length); } public Builder looping() { loop = true; return this; }
			public Builder ${ADD}(String bone, ${CHANNEL} channel) { bones.computeIfAbsent(bone, k -> new ArrayList<>()).add(channel); return this; }
			public ${DEF} build() { return new ${DEF}(length, loop, bones); } } }`);
	file('check', 'Main', `public class Main {
		public static void main(String[] args) throws Exception {
			Class<?> type = Class.forName(args[0]);
			${DONE} layer = (${DONE}) type.getMethod("${m ? 'createBodyLayer' : 'getTexturedModelData'}").invoke(null);
			Object model = type.getConstructor(ModelPart.class).newInstance(new ModelPart("<top>", layer.mesh.getRoot()));
			System.out.println("size " + layer.width + " " + layer.height);
			System.out.println("root " + ((${BASE}<?>) model).${ROOT}().name);
			((${BASE}<Entity>) model).${ANGLES}(null, 0, 0, 0, 0, 0);
			dump("", layer.mesh.getRoot());
			if (args.length > 1) for (var field : Class.forName(args[1]).getFields()) { ${DEF} clip = (${DEF}) field.get(null); System.out.println("clip " + field.getName() + " " + clip.length() + " " + clip.looping() + " " + clip.bones().values().stream().flatMap(List::stream).mapToInt(c -> c.keyframes().length).sum()); }
		}
		static void dump(String path, ${PART} part) {
			part.children.forEach((name, child) -> { System.out.println("part " + path + name + "|" + path + "|" + Arrays.toString(child.pose) + "|" + child.cubes.stream().map(Arrays::toString).collect(Collectors.joining(";"))); dump(path + name + "/", child); });
		} }`, [`${n.build}.${DONE}`, `${n.build}.${PART}`, `${n.geom}.ModelPart`, `${n.model}.${BASE}`, `${n.entity}.Entity`, `${n.anim}.${DEF}`]);
	return files;
}

/** What a layer needs on top of that, and a program that prints which picture it draws at some moments. */
export function layerStubs(mappings: Mappings, version: MinecraftVersion): Record<string, string> {
	const m = mappings === 'mojmap', old = version === '1.20.1';
	const n = m
		? { pose: 'com.mojang.blaze3d.vertex.PoseStack', consumer: 'com.mojang.blaze3d.vertex.VertexConsumer', model: 'net.minecraft.client.model.EntityModel', buffers: 'net.minecraft.client.renderer.MultiBufferSource', type: 'net.minecraft.client.renderer.RenderType', parent: 'net.minecraft.client.renderer.entity.RenderLayerParent', base: 'net.minecraft.client.renderer.entity.layers.RenderLayer', overlay: 'net.minecraft.client.renderer.texture.OverlayTexture', id: 'net.minecraft.resources.ResourceLocation', entity: 'net.minecraft.world.entity.Entity' }
		: { pose: 'net.minecraft.client.util.math.MatrixStack', consumer: 'net.minecraft.client.render.VertexConsumer', model: 'net.minecraft.client.render.entity.model.EntityModel', buffers: 'net.minecraft.client.render.VertexConsumerProvider', type: 'net.minecraft.client.render.RenderLayer', parent: 'net.minecraft.client.render.entity.feature.FeatureRendererContext', base: 'net.minecraft.client.render.entity.feature.FeatureRenderer', overlay: 'net.minecraft.client.render.OverlayTexture', id: 'net.minecraft.util.Identifier', entity: 'net.minecraft.entity.Entity' };
	const own = (path: string) => path.split('.').at(-1)!, files: Record<string, string> = {};
	const all = Object.values(n).map((path) => `import ${path};`).join('\n');
	const file = (path: string, body: string) => { files[`${path.replaceAll('.', '/')}.java`] = `package ${path.slice(0, path.lastIndexOf('.'))};\n${all.split('\n').filter((line) => line !== `import ${path};`).join('\n')}\n${body}\n`; };
	file(n.pose, `public class ${own(n.pose)} {}`);
	file(n.consumer, `public record ${own(n.consumer)}(String of) {}`);
	file(n.overlay, `public class OverlayTexture { public static final int ${m ? 'NO_OVERLAY' : 'DEFAULT_UV'} = 655360; }`);
	file(n.entity, 'public class Entity {}');
	file(n.id, `public record ${own(n.id)}(String path) { ${old ? `public ${own(n.id)}(String space, String path) { this(space + ":" + path); }` : `public static ${own(n.id)} ${m ? 'fromNamespaceAndPath' : 'of'}(String space, String path) { return new ${own(n.id)}(space + ":" + path); }`} }`);
	file(n.type, `public record ${own(n.type)}(String of) { public static ${own(n.type)} ${m ? 'eyes' : 'getEyes'}(${own(n.id)} id) { return new ${own(n.type)}("eyes " + id.path()); } public static ${own(n.type)} ${m ? 'entityCutoutNoCull' : 'getEntityCutoutNoCull'}(${own(n.id)} id) { return new ${own(n.type)}("cutout " + id.path()); } }`);
	file(n.buffers, `public interface ${own(n.buffers)} { ${own(n.consumer)} getBuffer(${own(n.type)} type); }`);
	file(n.model, `public class EntityModel<T extends Entity> { public void ${m ? 'renderToBuffer' : 'render'}(${own(n.pose)} pose, ${own(n.consumer)} to, int light, int overlay${old ? ', float r, float g, float b, float a' : ''}) { System.out.println(to.of() + " " + light); } }`);
	file(n.parent, `public interface ${own(n.parent)}<T extends Entity, M extends EntityModel<T>> { M getModel(); }`);
	file(n.base, `public abstract class ${own(n.base)}<T extends Entity, M extends EntityModel<T>> { private final ${own(n.parent)}<T, M> parent; public ${own(n.base)}(${own(n.parent)}<T, M> parent) { this.parent = parent; } public M ${m ? 'getParentModel' : 'getContextModel'}() { return parent.getModel(); } public abstract void render(${own(n.pose)} pose, ${own(n.buffers)} buffers, int light, T entity, float a, float b, float c, float d, float e, float f); }`);
	file('check.Layer', `public class Layer { public static void main(String[] args) { EntityModel<Entity> model = new EntityModel<>(); ${own(n.parent)}<Entity, EntityModel<Entity>> parent = () -> model;
		var layer = new com.example.client.model.ThingEffectLayer<Entity, EntityModel<Entity>>(parent);
		for (float age : new float[] {0, 2.9F, 3, 17.5F, 18}) layer.render(new ${own(n.pose)}(), type -> new ${own(n.consumer)}(type.of()), 7, new Entity(), 0, 0, 0, age, 0, 0); } }`);
	return files;
}

/** The same for a block: a class made of the lines that bb_export prints, and what it answers for each direction. */
export function blockStubs(mappings: Mappings, lines: string[]): Record<string, string> {
	const m = mappings === 'mojmap';
	const start = 'In the constructor: ', body = lines.filter((line) => !line.startsWith('Block properties') && !line.startsWith(start));
	const [BOX, JOIN, SHAPES, VIEW, CONTEXT, PLACE, STATES, HOME] = m
		? ['box', 'or', 'Shapes', 'BlockGetter', 'CollisionContext', 'BlockPlaceContext', 'StateDefinition', 'BlockStateProperties']
		: ['createCuboidShape', 'union', 'VoxelShapes', 'BlockView', 'ShapeContext', 'ItemPlacementContext', 'StateManager', 'Properties'];
	const [SHAPE, DEFINE, PLACED] = m ? ['getShape', 'createBlockStateDefinition', 'getStateForPlacement'] : ['getOutlineShape', 'appendProperties', 'getPlacementState'];
	const files = {
		Direction: 'public enum Direction { NORTH, SOUTH, WEST, EAST; public enum Axis { X, Y, Z } public Axis getAxis() { return this == WEST || this == EAST ? Axis.X : Axis.Z; } public Direction getOpposite() { return values()[ordinal() ^ 1]; } }',
		DirectionProperty: 'public class DirectionProperty {}',
		[HOME]: `public class ${HOME} { public static final DirectionProperty HORIZONTAL_FACING = new DirectionProperty(); }`,
		BlockState: `public class BlockState { final Direction facing; BlockState(Direction facing) { this.facing = facing; } public Direction ${m ? 'getValue' : 'get'}(DirectionProperty p) { return facing; } public BlockState ${m ? 'setValue' : 'with'}(DirectionProperty p, Direction d) { return new BlockState(d); } }`,
		[STATES]: `public class ${STATES}<O, S> { public BlockState ${m ? 'any' : 'getDefaultState'}() { return new BlockState(null); } public static class Builder<O, S> { public Builder<O, S> add(DirectionProperty... p) { return this; } } }`,
		VoxelShape: 'public record VoxelShape(String boxes) {}',
		[SHAPES]: `public class ${SHAPES} { public static VoxelShape ${JOIN}(VoxelShape first, VoxelShape... more) { String all = first.boxes(); for (VoxelShape s : more) all += " " + s.boxes(); return new VoxelShape(all); } }`,
		BlockPos: 'public class BlockPos {}', [VIEW]: `public interface ${VIEW} {}`, [CONTEXT]: `public interface ${CONTEXT} {}`,
		[PLACE]: `public class ${PLACE} { public Direction ${m ? 'getHorizontalDirection' : 'getHorizontalPlayerFacing'}() { return Direction.SOUTH; } }`,
		Block: `public class Block { protected final ${STATES}<Block, BlockState> stateDefinition = new ${STATES}<>(); private BlockState state = new BlockState(Direction.NORTH);
			protected ${STATES}<Block, BlockState> getStateManager() { return stateDefinition; }
			protected final void ${m ? 'registerDefaultState' : 'setDefaultState'}(BlockState s) { state = s; } public final BlockState ${m ? 'defaultBlockState' : 'getDefaultState'}() { return state; }
			public static VoxelShape ${BOX}(double a, double b, double c, double d, double e, double f) { return new VoxelShape(a + "," + b + "," + c + "," + d + "," + e + "," + f); }
			protected VoxelShape ${SHAPE}(BlockState s, ${VIEW} l, BlockPos p, ${CONTEXT} c) { return null; } protected void ${DEFINE}(${STATES}.Builder<Block, BlockState> b) {} public BlockState ${PLACED}(${PLACE} c) { return state; } }`,
		Thing: `public class Thing extends Block { public Thing() { ${lines.filter((line) => line.startsWith(start)).map((line) => line.slice(start.length)).join(' ')} }\n${body.join('\n')}
			public static void main(String[] args) { Thing t = new Thing(); System.out.println(t.${PLACED}(new ${PLACE}()).facing); for (Direction d : Direction.values()) System.out.println(d + " " + t.${SHAPE}(new BlockState(d), null, null, null).boxes()); } }`,
	};
	return Object.fromEntries(Object.entries(files).map(([name, text]) => [`thing/${name}.java`, `package thing;\n${text}\n`]));
}
