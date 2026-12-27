import { vec2, vec3, vec4 } from '@bbmcp/contract/schemas';
import { z } from '../../core/api.ts';
import { JOINTS } from './joints.ts';
import { SIDES } from './space.ts';

const joint = z.enum(JOINTS);
const face = z.union([
	z.literal(false),
	z.strictObject({ uv: vec4, rotation: z.number().optional(), texture: z.string().optional(), cullface: z.string().optional(), tint: z.number().optional() }),
]);
const hidden = z.boolean().optional();

export const label = z.string().min(1).max(60).describe('What this does, for the undo history, e.g. "left arm"');
export const exact = z.boolean().default(false).describe('Take numbers as they are instead of snapping them. For a spec from bb_measure, not for new parts.');

export const boneInput = z.strictObject({
	name: z.string().min(1).describe('e.g. left_front_leg'),
	parent: z.string().nullable().optional().describe('Handle, or name of a bone in this call. Leave out for the top level'),
	pivot: vec3.optional().describe('Leave out: the joint is found where the part meets its parent'),
	joint: joint.optional().describe('Which edge of that place is the hinge, e.g. back for a jaw. Default auto'),
	rotation: vec3.optional().describe('Resting angle in degrees'),
	mirror: z.boolean().optional().describe('Also make the other side, with everything in this bone'),
	index: z.number().int().min(0).optional().describe('Position in the outliner'),
	visible: hidden,
	export: hidden,
});
export const cubeInput = z.strictObject({
	name: z.string().min(1).describe('What it is: snout, left_ear'),
	bone: z.string().nullable().optional().describe('Bone it belongs to: handle, or name from this call'),
	size: vec3.describe('Whole pixels. One side 0 makes a plane'),
	from: vec3.optional().describe('Lowest corner, absolute. Or use `on`'),
	on: z
		.strictObject({ cube: z.string(), side: z.enum(SIDES), shift: vec3.optional() })
		.optional()
		.describe('Instead of `from`: centred on that side of another cube, then moved by `shift`'),
	rotation: vec3.optional(),
	pivot: vec3.optional().describe('Point the cube itself turns around. Default: its centre'),
	inflate: z.number().optional().describe('Grows it on all sides without changing its UV, e.g. 0.25 for a second skin'),
	mirror: z.boolean().optional().describe('Also make the other side, e.g. eyes inside one head bone'),
	uv: vec2.optional().describe('Box UV offset. Leave out: bb_uv lays everything out'),
	index: z.number().int().min(0).optional(),
	// The rest only appears in exported specs.
	mirror_uv: hidden,
	box_uv: hidden,
	shade: hidden,
	visible: hidden,
	export: hidden,
	faces: z.strictObject({ north: face.optional(), east: face.optional(), south: face.optional(), west: face.optional(), up: face.optional(), down: face.optional() }).optional().describe('Per-face data from a spec. Leave out for new parts'),
});

export const buildInput = {
	label,
	bones: z.array(boneInput).default([]).describe('Parents before children'),
	cubes: z.array(cubeInput).default([]),
	replace: z.boolean().default(false).describe('Bones and cubes that already exist under these names are reshaped in place, keeping animations and textures. Cubes of those bones that are not listed are removed.'),
	exact,
};
export type BuildInput = z.infer<z.ZodObject<typeof buildInput>>;

export const changeInput = z.strictObject({
	ref: z.string().describe('Handle of a bone or cube'),
	name: z.string().optional(),
	move: vec3.optional().describe('Moves it, a bone with everything inside'),
	size: vec3.optional().describe('Cube: new size'),
	hold: z.enum(['center', ...SIDES]).optional().describe('Cube: what stays in place while the size changes. A side also keeps the middle of the other two axes. Default: the lowest corner, and the middle for parts centred left to right'),
	from: vec3.optional().describe('Cube: new lowest corner'),
	rotation: vec3.optional(),
	pivot: vec3.optional(),
	joint: joint.optional().describe('Bone: find the pivot again, see bb_build'),
	inflate: z.number().optional(),
	parent: z.string().nullable().optional().describe('Move into this bone, null for the top level. Its place in the model stays the same'),
	index: z.number().int().min(0).optional().describe('Position among its siblings'),
});
export const editInput = {
	label,
	change: z.array(changeInput).default([]).describe('Done first'),
	remove: z.array(z.string()).default([]).describe('Then these go, bones with everything inside'),
	copy: z
		.array(z.strictObject({ ref: z.string(), name: z.string(), parent: z.string().nullable().optional(), move: vec3.optional() }))
		.default([])
		.describe('Then copies are made, e.g. a second tail segment'),
	mirror: z
		.array(z.strictObject({ ref: z.string(), keep: z.array(z.string()).optional().describe('Parts of the other side to leave as they are') }))
		.default([])
		.describe('Last: the other side is made like this one. An existing twin is reshaped and keeps its UV and its extra parts'),
	exact,
};
export type EditInput = z.infer<z.ZodObject<typeof editInput>>;
