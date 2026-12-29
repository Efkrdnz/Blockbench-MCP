/** Runtime checks for the server side. The plugin never imports this file, so zod stays out of its bundle. */
import { z } from 'zod';
import { STAGES } from './stages.ts';
import { TARGET_IDS } from './targets.ts';

export const vec2 = z.tuple([z.number(), z.number()]);
export const vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const vec4 = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export const target = z.enum(TARGET_IDS);
export const stage = z.enum(STAGES);
/** Name of an undo step. A long one is cut instead of refusing the work it names. */
export const stepLabel = z.string().min(1).overwrite((text) => text.slice(0, 60));

const node = { ref: z.string(), uuid: z.string(), name: z.string(), parent: z.string().nullable(), index: z.number(), visible: z.boolean() };
const face = z.object({
	uv: vec4,
	texture: z.string().nullable(),
	rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
	enabled: z.boolean(),
	cullface: z.string().optional(),
	tint: z.number().optional(),
});
const keyValue = z.union([z.number(), z.string()]);
const keyVector = z.tuple([keyValue, keyValue, keyValue]);

export const snapshotSchema = z.object({
	epoch: z.string(),
	rev: z.number().int(),
	project: z.object({
		kind: z.literal('project'),
		ref: z.string(),
		uuid: z.string(),
		name: z.string(),
		format: z.string(),
		boxUv: z.boolean(),
		optionalBoxUv: z.boolean(),
		singleTexture: z.boolean(),
		boneRig: z.boolean(),
		animated: z.boolean(),
		uvWidth: z.number(),
		uvHeight: z.number(),
		eulerOrder: z.enum(['XYZ', 'ZYX']),
		javaBlockVersion: z.string().optional(),
		savePath: z.string().optional(),
		saved: z.boolean(),
		display: z.record(z.string(), z.object({ rotation: vec3, translation: vec3, scale: vec3 })).optional(),
	}),
	meta: z.looseObject({ v: z.literal(1), target: target.optional(), stage: stage.optional(), locks: z.array(z.string()).optional() }),
	bones: z.array(z.object({ kind: z.literal('bone'), ...node, pivot: vec3, rotation: vec3, export: z.boolean() })),
	cubes: z.array(
		z.object({
			kind: z.literal('cube'),
			...node,
			from: vec3,
			to: vec3,
			origin: vec3,
			rotation: vec3,
			inflate: z.number(),
			boxUv: z.boolean(),
			uvOffset: vec2,
			mirrorUv: z.boolean(),
			shade: z.boolean(),
			export: z.boolean(),
			faces: z.object({ north: face, east: face, south: face, west: face, up: face, down: face }),
		}),
	),
	others: z.array(z.object({ kind: z.literal('other'), type: z.string(), ...node, position: vec3.optional(), rotation: vec3.optional(), hash: z.string() })),
	textures: z.array(
		z.object({
			kind: z.literal('texture'),
			ref: z.string(),
			uuid: z.string(),
			name: z.string(),
			width: z.number(),
			height: z.number(),
			uvWidth: z.number(),
			uvHeight: z.number(),
			renderMode: z.string(),
			frameTime: z.number().optional(),
			frameOrder: z.array(z.union([z.number(), z.object({ index: z.number(), time: z.number() })])).optional(),
			frameInterpolate: z.boolean().optional(),
			layers: z.array(z.looseObject({ name: z.string(), uuid: z.string() })).optional(),
			hash: z.string(),
		}),
	),
	animations: z.array(
		z.object({
			kind: z.literal('animation'),
			ref: z.string(),
			uuid: z.string(),
			name: z.string(),
			length: z.number(),
			loop: z.enum(['once', 'loop', 'hold']),
			tracks: z.array(
				z.object({
					bone: z.string(),
					channel: z.enum(['rotation', 'position', 'scale']),
					keys: z.array(
						z.object({
							t: z.number(),
							v: keyVector,
							post: keyVector.optional(),
							interp: z.enum(['linear', 'catmullrom', 'bezier', 'step']),
							easing: z.string().optional(),
							easingArgs: z.array(z.number()).optional(),
							handles: z.any().optional(),
						}),
					),
				}),
			),
			effects: z.array(z.object({ t: z.number(), channel: z.string(), value: z.string() })).optional(),
		}),
	),
	pixels: z.record(z.string(), z.instanceof(Uint8Array)).optional(),
	motion: z.array(z.any()).optional(),
});

/** Handshake check in the hub. */
export const helloSchema = z.discriminatedUnion('role', [
	z.object({
		t: z.literal('hello'),
		role: z.literal('plugin'),
		contract: z.string(),
		token: z.string(),
		peer: z.object({
			instance: z.string().min(1),
			blockbench: z.string(),
			plugin: z.string(),
			projects: z.array(z.any()),
			methods: z.array(z.string()),
		}),
	}),
	z.object({
		t: z.literal('hello'),
		role: z.literal('client'),
		contract: z.string(),
		token: z.string(),
		client: z.object({ id: z.string().min(1), name: z.string() }),
	}),
]);
