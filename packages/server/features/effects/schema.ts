import { stepLabel, vec3 } from '@bbmcp/contract/schemas';
import { z } from '../../core/api.ts';

export const KINDS = ['electric', 'aura', 'flame', 'sparks', 'smoke', 'slash'] as const;
export type EffectKind = (typeof KINDS)[number];
export const STRENGTHS = ['calm', 'normal', 'wild'] as const;
export type Strength = (typeof STRENGTHS)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must look like #a1b2c3');
export const effectInput = z.strictObject({
	name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'use small letters, digits and _').describe('e.g. lightning. Parts are called lightning_1, lightning_2'),
	kind: z.enum(KINDS).describe('electric: bolts over the body and arcs that leave its outline. aura: energy that licks off the outline. flame: fire. sparks: single bright pixels that fly off. smoke: puffs that rise and dissolve. slash: a crescent sweep, played once'),
	around: z.array(z.string()).min(1).optional().describe('Cubes or bones it plays on, * allowed: ["blade*"]. Only the parts that carry the effect, without the grip. Their shape is measured, so the effect fits around it and nothing is drawn inside it'),
	courses: z.array(z.strictObject({
		points: z.array(vec3).min(2).max(24).describe('Model pixels, from where it starts to its tip. Only the large bends, the jags are made'),
		branches: z.number().int().min(0).max(6).optional().describe('Default 2'),
	})).min(1).max(6).optional().describe('electric: where bolts run, on the body or freely between two points. Left out with around: along the body by itself. flame, aura: a line that burns by itself, without around; a ribbon, or a corona when the last point is the first one again'),
	at: vec3.optional().describe('flame, smoke, sparks, slash without around: the middle of its foot, slash: its centre'),
	size: z.tuple([z.number().min(2).max(64), z.number().min(2).max(64)]).optional().describe('With at: width and height in pixels'),
	flow: vec3.optional().describe('aura, flame, smoke: the way the tongues go. Default [0,1,0], up'),
	reach: z.number().min(1).max(24).optional().describe('How far it stands off the body, pixels. Default from the size of the body: 3 to 8, aura 5 to 10, flame 5 to 14'),
	colors: z.array(hex).min(2).max(5).optional().describe('From the dark outer edge to the bright core, e.g. ["#4a1a8c","#a64dff","#f4e2ff"]. Or ramp'),
	ramp: z.string().optional().describe('Palette ramp instead of colors'),
	strength: z.enum(STRENGTHS).default('normal').describe('How much of it at once'),
	frames: z.number().int().min(4).max(40).optional().describe('Default 16 for aura and flame, others 8. On an entity all effects share one number, and its whole texture is stored that many times'),
	frametime: z.number().int().min(1).max(20).optional().describe('Ticks per frame. Default electric, aura and flame 2, others 3'),
	planes: z.number().int().min(1).max(12).optional().describe('At most this many planes. Default 6, aura and flame 8. With at: 2 crossed ones, 4 stand in a square and give a broad fire or cloud an inside'),
	glow: z.boolean().optional().describe('Full light in the dark. Default true, smoke false'),
	density: z.union([z.literal(1), z.literal(2)]).optional().describe('Block and item models: 2 = pixels half as large. Default: as the model'),
	seed: z.number().int().min(0).max(9999).default(0).describe('Another number draws other shapes with the same settings'),
	bone: z.string().optional().describe('Bone it moves with. Default: the one that holds all parts of around'),
});
export const input = {
	label: stepLabel.describe('What this is, for the undo history'),
	effects: z.array(effectInput).min(1).max(6),
	replace: z.boolean().default(false).describe('Draw effects that exist under these names again, with what you pass now'),
	show: z.boolean().default(true).describe('Return pictures'),
	gif: z.strictObject({
		path: z.string().regex(/\.gif$/i, 'must end in .gif').describe('Where to save it inside the project folder'),
		view: z.string().default('front_left').describe('Name as in bb_look, or "yaw/pitch"'),
		size: z.number().int().min(120).max(960).default(480),
		night: z.boolean().default(false).describe('Dark surroundings: only what glows keeps its colour'),
		overwrite: z.boolean().default(false),
	}).optional().describe('Also save the moving picture for the user'),
	sprites: z.strictObject({
		folder: z.string().describe('Folder inside the project, e.g. src/main/resources/assets/<mod>'),
		mod: z.string().regex(/^[a-z0-9_.-]+$/).describe('Mod id'),
		overwrite: z.boolean().default(false),
	}).optional().describe('Also write the frames of each effect as particle sprites: textures/particle/<name>_0.png and so on, and particles/<name>.json. For slash, and for anything that should fly away from the model or play once'),
};
export type EffectInput = z.infer<typeof effectInput>;
export type Input = z.infer<z.ZodObject<typeof input>>;
