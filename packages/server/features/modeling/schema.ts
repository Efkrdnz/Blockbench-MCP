import { stepLabel, vec2, vec3, vec4 } from '@bbmcp/contract/schemas';
import { z } from '../../core/api.ts';
import { JOINTS } from './joints.ts';
import { SIDES } from './space.ts';

const joint = z.enum(JOINTS);
const face = z.union([
	z.literal(false),
	z.strictObject({ uv: vec4, rotation: z.number().optional(), texture: z.string().optional().describe('Handle or name. Left out: what it wears now'), cullface: z.string().optional(), tint: z.number().optional() }),
]);
const hidden = z.boolean().optional();

export const label = stepLabel.describe('What this does, for the undo history, e.g. "left arm"');
export const exact = z.boolean().default(false).describe('Take numbers as they are instead of snapping them. For a spec from bb_measure, not for new parts.');

export const boneInput = z.strictObject({
	name: z.string().min(1).describe('e.g. left_front_leg'),
	parent: z.string().nullable().optional().describe('Handle, or name of a bone in this call. Leave out for the top level'),
	pivot: vec3.optional().describe('Leave out: the joint is found where the part meets its parent'),
	joint: joint.optional().describe('Which edge of that place is the hinge, e.g. back for a jaw. Default auto'),
	rotation: vec3.optional().describe('Resting angle in degrees. +x lifts the front, +y turns to its own left, +z lowers its own left side'),
	mirror: z.boolean().optional().describe('Also make the other side, with everything in this bone. It is made last: nothing in the same call can go into it'),
	index: z.number().int().min(0).optional().describe('Position in the outliner'),
	visible: hidden,
	export: hidden,
});
const repeat = z.strictObject({
	count: z.number().int().min(2).max(32),
	step: vec3.optional().describe('From one copy to the next'),
	around: z.strictObject({ center: vec3, axis: z.enum(['x', 'y', 'z']), degrees: z.number().min(-1440).max(1440).default(360) }).optional().describe('A ring or an arch. The first copy stands where it is, with its own `rotation`, the others turn around that point, 360 all the way round, less for an arch from the first to the last. Cubes: instead of `step`. Chains: thorns around a club, horns of a crown; together with `step` each copy also moves on along the body, a spiral (degrees 720: twice around). Where the target turns cubes by one axis only, chains take count 2 or 4'),
	longer: z.array(z.number().int().min(0).max(16)).min(1).max(32).optional().describe('Pixels added per copy, used in turn: [0, 1, 0, 2]. Grows away from what it stands on. Teeth, spines and fingers are never all equal'),
	turn: vec3.optional().describe('Cubes: degrees from one copy to the next, the middle one keeps `rotation`: a fan'),
	skip: z.array(z.number().int().min(1)).optional().describe('Copies left out, counted from 1: a missing tooth'),
}).optional().describe('A row of the same thing, called name_1, name_2, ... With `on` the whole row is centred there');
export const cubeInput = z.strictObject({
	name: z.string().min(1).describe('What it is: snout, left_ear, lid'),
	bone: z.string().nullable().optional().describe('Bone it belongs to: handle, or name from this call'),
	size: vec3.describe('Whole pixels. One side 0 makes a plane; for a drawn shape use bb_draw'),
	from: vec3.optional().describe('Lowest corner, absolute. Or use `on`'),
	on: z
		.strictObject({ cube: z.string(), side: z.enum(SIDES), shift: vec3.optional() })
		.optional()
		.describe('Instead of `from`: centred on that side of another cube, then moved by `shift`'),
	rotation: vec3.optional().describe('As for bones'),
	pivot: vec3.optional().describe('Point the cube itself turns around. Default: its centre'),
	inflate: z.number().optional().describe('Grows it on all sides without changing its UV, e.g. 0.25 for a second skin. Not against flicker: it moves the outline too'),
	mirror: z.boolean().optional().describe('Also make the other side, e.g. eyes inside one head bone'),
	repeat,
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

const heading = z.union([z.enum(SIDES), vec3]);
export const chainInput = z.strictObject({
	name: z.string().min(1).describe('e.g. left_tusk. Segments become left_tusk_1, left_tusk_2, ...'),
	bone: z.string().nullable().optional(),
	at: vec3.describe('Middle of the end it grows from'),
	direction: heading.describe('Where it starts to go: a side (top = up), or a vector'),
	toward: heading.describe('The side it bends to. With `sword` the side that cuts'),
	segments: z.array(z.strictObject({
		length: z.number().positive(),
		bend: z.number().min(-90).max(90).optional().describe('Degrees against the segment before; the first one against `direction`. Negative bends away'),
		width: z.number().positive().optional().describe('Across the bend: what is seen from the edge when the chain bends in the plane of a blade, 1 to 2 there. Needed for the first, later ones follow `taper`'),
		depth: z.number().positive().optional().describe('In the plane of the bend. Without any depth the chain is square: a finger, a tail. For flat claws on a weapon give it, 2 to 4 at the root'),
		name: z.string().min(1).optional(),
	})).min(1).max(40).optional().describe('One row of cubes: tail, horn, branch'),
	blade: z.strictObject({
		length: z.number().min(4).max(80).describe('Along the back, the outer side of the curve'),
		width: z.number().min(2).max(24).describe('Across the root, from back to edge'),
		thickness: z.number().min(1).max(12).default(2).describe('Seen from the edge. On a weapon 1 to 2, thicker ones look like fingers; a tusk or horn of a large creature may have 3 or more'),
		bend: z.number().min(10).max(180).describe('Degrees in all. It narrows only while it bends, so 45 or more'),
		lean: z.number().min(-45).max(45).default(0).describe('Start against `direction`. Negative leans back first, for a sweep'),
		tip: z.number().min(1).max(6).default(1).describe('Width of the point'),
	}).optional().describe('Instead of segments, for what is wider than thick or should be smooth: fang, claw, sickle, tusk. Two rows of cubes, back and edge, so neither outline has steps'),
	sword: z.strictObject({
		length: z.number().min(8).max(80).describe('From the root to the point'),
		width: z.number().min(2).max(12).describe('At the root: 3 dagger, 4 sabre, 5 katana or longsword'),
		upper: z.number().min(2).max(14).optional().describe('Width further up. 1 less than `width` for a curved blade that narrows, as a katana does; more for the belly of a scimitar or a leaf'),
		thickness: z.number().min(2).max(8).default(2).describe('Of the back. The edge is half as thick. 2 is right up to about 60 px, 3 for a great sword of 80'),
		curve: z.number().min(-24).max(24).default(0).describe('Pixels the point lies behind the root, away from the edge: a sixth of the length for a katana or sabre, a quarter to a third for a scimitar. Negative bends to the edge'),
		arc: z.boolean().default(true).describe('Where cubes turn in steps of 22.5 degrees: quarter-pixel steps on both sides of the joint make a curve of it, 20 to 30 cubes. false: one bare joint, 8 cubes, an angular blade'),
		double: z.boolean().default(false).describe('Edges on both sides, a ridge in the middle'),
		edge: z.number().min(1).max(8).optional().describe('How much of the width is thin, on each side that cuts. Default about half in all'),
		tip: z.enum(['slant', 'point', 'clip']).optional().describe('slant: the edge runs up to the back, katana and sabre. point: from both sides. clip: a long cut on the back, falchion and knife. Default slant, always so with a curve. point with double'),
		groove: z.boolean().default(false).describe('Two rails instead of a whole back up to two thirds. The back needs 3 px'),
		chips: z.array(z.strictObject({ at: z.number().positive().describe('Pixels from the root'), length: z.number().min(1).max(6).default(2), depth: z.number().min(1).max(4).default(1) })).max(4).default([]).describe('Pieces out of the edge'),
	}).optional().describe('Instead of segments, for long blades, straight or slightly curved: sword, katana, sabre, scimitar, dagger, glaive. `toward` is the side that cuts. Becomes blade_1 (back), blade_edge_1, blade_tip_1'),
	taper: z.number().min(0).default(0).describe('Pixels each segment is thinner than the one before. Bends of 30 to 45 hide that step best. Where angles are free (GeckoLib) 0.5 works, and so do widths and depths such as 2.5: a claw then gets thinner without ledges'),
	edge: z.enum(['outer', 'center', 'inner']).optional().describe('What runs on without a step while it gets thinner. Default outer (away from `toward`), center with bones'),
	bones: z.boolean().optional().describe('A bone per segment, each inside the one before: for tails and tentacles that move'),
	mirror: hidden,
	repeat,
});
export const trimInput = z.strictObject({
	name: z.string().min(1).describe('What it is: shoulder_rim, lid_band'),
	cube: z.string().describe('The plate, lid or panel it borders: handle, or name from this call'),
	side: z.enum(SIDES).describe('Which side of that cube'),
	edges: z.array(z.enum(SIDES)).min(1).max(4).optional().describe('Only along these edges, e.g. ["bottom"]. Default: all four'),
	width: z.number().int().min(1).max(8).default(1),
	proud: z.number().int().min(1).max(8).default(1).describe('How far it stands in front'),
	bone: z.string().nullable().optional().describe('Default: that of the cube'),
	mirror: hidden,
});

export const buildInput = {
	label,
	bones: z.array(boneInput).default([]).describe('Parents before children'),
	cubes: z.array(cubeInput).default([]),
	chain: z.array(chainInput).default([]).describe('Bent, tapering rows of cubes: horn, fang, tusk, tail, claw, branch, and the blades of swords. Each needs `segments`, `blade` or `sword`'),
	trim: z.array(trimInput).default([]).describe('Raised borders on one side of a cube: rim of an armour plate, frame of a door, band of a lid. Follows the angle of the cube'),
	replace: z.boolean().default(false).describe('Bones and cubes that already exist under these names are reshaped in place, keeping animations and textures. Cubes of those bones that are not listed are removed.'),
	exact,
};
export type BuildInput = z.infer<z.ZodObject<typeof buildInput>>;

export const changeInput = z.strictObject({
	ref: z.string().describe('Handle or unique name of a bone or cube. mane_* takes all of that name'),
	name: z.string().optional(),
	move: vec3.optional().describe('Moves it, a bone with everything inside'),
	size: vec3.optional().describe('Cube: new size'),
	hold: z.enum(['center', ...SIDES]).optional().describe('Cube: what stays in place while the size changes. A side also keeps the middle of the other two axes. Default: the lowest corner, and the middle for parts centred left to right'),
	from: vec3.optional().describe('Cube: new lowest corner, read as in bb_build, before the cube turns. Its pivot comes along, so a turned cube keeps its angle and moves along x, y, z. Pass pivot too if that should stay'),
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
	remove: z.array(z.string()).default([]).describe('Then these go, bones with everything inside. mane_* takes all of that name'),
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
