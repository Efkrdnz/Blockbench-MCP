import { stepLabel, vec3 } from '@bbmcp/contract/schemas';
import { z } from '../../core/api.ts';
import { FINISHES, type Finish } from './finish.ts';
import { FORMS } from './relief.ts';

const spot = z.tuple([z.number(), z.number()]);
const sides = z.array(z.enum(['left', 'right', 'top', 'bottom'])).min(1).max(4);

export const referenceInput = {
	picture: z.string().optional().describe('Path of the file (png, jpg, webp, gif, svg). "blockbench": the newest reference picture the user dragged into the Blockbench window, "blockbench:name" a certain one. Left out: the one already read, e.g. to change size'),
	kind: z.enum(['auto', 'picture', 'sprite']).default('auto').describe('sprite: pixel art, every pixel is kept exactly. picture: drawing, render or photo. auto finds out'),
	size: z.number().int().min(6).max(160).optional().describe('Longer side of the thing in model pixels. Default from the level of detail in the brief and what the target allows. Sprites keep their own size'),
	up: z.union([z.literal('auto'), z.literal('as_is'), z.strictObject({ from: spot, to: spot })]).optional().describe('What becomes upright. {from, to}: two picture points, e.g. from the pommel to the tip. auto (default) turns long things upright along their axis; as_is keeps the picture as it hangs'),
	around: z.array(spot).min(3).max(80).optional().describe('For photos and any picture without a plain background: an outline around the thing in picture pixels, a little too wide rather than too tight. Everything outside is background. Look at the picture first and follow the thing closely, 12 to 40 points'),
	empty: z.array(spot).max(20).optional().describe('Picture points that are background but were taken for the thing (a gap between claws)'),
	solid: z.array(spot).max(20).optional().describe('Picture points that belong to the thing but were cut away (white parts on white)'),
};

export const ROLES = {
	blade: 'thin at its sharp sides, thicker behind them',
	mass: 'guard, head of a tool, body: rounded, the thickest part. On a weapon with a blade only a little more than the blade',
	body: 'club, mace, hammer head, staff, orb, log: as deep as it is wide, whatever else is thin on the weapon',
	grip: 'a stick: about as deep as it is wide, slim enough for a hand',
	spike: 'claw, horn, fang, branch: gets thinner to its tip, flat on a weapon',
	gem: 'round and deeper than what is around it',
	plate: 'even thickness: shield, sheet of metal, board',
	drawing: 'no thickness: cloth, hair, feathers, leaves, membranes',
} as const;
export type Role = keyof typeof ROLES;

export const partInput = z.strictObject({
	name: z.string().min(1).describe('blade, guard, left_claw. Naming a part again changes only the fields you give'),
	area: z.union([z.literal('rest'), z.array(spot).min(3).max(60), z.array(z.array(spot).min(3).max(60)).min(1).max(8)]).optional().describe('Outline around its pixels in grid coordinates of bb_reference (x right, y down), one polygon or several. Be generous towards the outside: only filled pixels count. Later parts take pixels from earlier ones. "rest": whatever no other part has'),
	only: z.array(z.string()).min(1).optional().describe('Within the area only pixels of these materials, as bb_reference names them. Picks bone tips out of dark claws'),
	role: z.enum(Object.keys(ROLES) as [Role, ...Role[]]).optional().describe(Object.entries(ROLES).map(([name, what]) => `${name}: ${what}`).join('. ')),
	depth: z.number().multipleOf(0.5).min(0).max(24).optional().describe('Thickness in the middle, model pixels or halves. Leave it out: it follows from the role and the length of the thing, as on hand-made models. A blade 48 px long is 2 thick, its guard 3, a claw 1.5. Broad in the picture does not mean deep'),
	cross: z.enum(['round', 'square']).optional().describe('body: seen along its length. Default round'),
	sharp: sides.optional().describe('blade: sides with a cutting edge, seen in the grid. Default both long sides. A sword with one edge has a thick back'),
	bevel: z.number().int().min(1).max(12).optional().describe('blade: pixels from the cutting edge to the full depth, for a real wedge: depth 4, bevel 4 gives 1/2/3/4'),
	turn: z.union([z.enum(['none', 'auto', 'follow']), z.number().min(-180).max(180)]).optional().describe('style pixel only; smooth turns every box by itself. How slanted parts avoid stairs, for pictures only. follow: 2 to 4 boxes along the curve of a claw, horn, tail or arm, each thinner than the one before (default for spikes from detail "detailed" on, when they are long enough; if it looks like broken bars, take none). A number or auto: the whole part on its own pixel grid, clockwise in steps of 22.5 degrees, auto along its long side; for slanted things at least 4 px wide. none: pixels of the main grid'),
	swell: z.number().min(1).max(2).optional().describe('Larger than in the picture, from its root. Small models need their claws and horns too large, 1.3 to 1.6, or they end as stubs'),
	over: z.number().multipleOf(0.5).min(0.5).max(4).optional().describe('Lies on top of what is behind it and stands out by this much on both sides, 0.5 is enough on a weapon: gem in a guard, scale, rivet. The way to relief: a brow, a scale, a ridge of a few pixels'),
	ramp: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/).optional().describe('Name of its colours. Parts of the same material share one name. A ramp that the palette has is used, else it is made from the picture'),
	shades: z.number().int().min(2).max(7).optional().describe('Shades of a new ramp, default 5, 4 for small parts'),
	finish: z.enum(Object.keys(FINISHES) as [Finish, ...Finish[]]).optional().describe(`How it is drawn. Sampled pixels look like a shrunken photo, so light and dark of the picture are redrawn as clear shapes. Default from the role: blade blade, mass, plate and gem planes, spike horn, grip round. ${Object.entries(FINISHES).map(([name, what]) => `${name}: ${what}`).join('. ')}`),
	rows: z.array(z.string().min(1)).max(160).optional().describe('Your own pixels over the sampled ones, one string per row, starting at rows_at. 1 to 7: shade of its ramp, letters: palette, . keeps the pixel, _ empties it. A shade on an empty pixel fills it, so a part can also grow'),
	rows_at: z.tuple([z.number().int(), z.number().int()]).optional().describe('Grid position of the first character of rows. grid: true prints it with each part. Default: top left corner of the part'),
	streaks: z.enum(['remove', 'keep']).optional().describe('Lines of light on it, such as lightning: remove (default) paints the surface below, because bb_effect draws them in front. keep: painted glow such as runes and cracks'),
});
export type PartInput = z.infer<typeof partInput>;

export const traceInput = {
	label: stepLabel.default('from the picture').describe('For the undo history'),
	parts: z.array(partInput).max(40).default([]).describe('New parts, or changes to parts traced before. Order matters where areas overlap'),
	style: z.enum(['smooth', 'pixel']).optional().describe('smooth (default for pictures): boxes turned along the drawn outline, straight edges without stairs, claws and tips that get narrower to a point, blades with a thin edge and a thick middle. pixel: boxes on the pixel grid with every step, for whoever wants the look of an enlarged vanilla item. Sprites are always pixel'),
	remove: z.array(z.string()).default([]).describe('Traced parts to take away; their pixels go to "rest" or stay empty'),
	at: vec3.optional().describe('Where the middle of its lower edge stands. Default: centred in the block or on the ground'),
	detail: z.enum(['plain', 'standard', 'detailed', 'showpiece']).optional().describe('Only when it should differ from the brief'),
	pixels: z.union([z.literal(1), z.literal(2)]).optional().describe('Texture pixels per model pixel for the new texture. Left out: from the brief, else 2 for a detailed or showpiece model in style smooth, because turned boxes need finer pixels to carry a drawing, and 1 for all others. 2 takes twice as much drawing over from the picture, for a showpiece that is looked at closely. An existing texture keeps its own; then every model of the mod should have it'),
};
export type TraceInput = z.infer<z.ZodObject<typeof traceInput>>;

export const faceInput = z.strictObject({
	face: z.string().describe('cube.side, e.g. head.north. The cube needs its place on the texture first (bb_uv pack)'),
	corners: z.array(spot).length(4).describe('Where the corners of that side are in the picture, picture pixels: top left, top right, bottom right, bottom left as you look at the side. A side seen at an angle is straightened'),
	also: z.array(z.string()).optional().describe('Other sides that get the same pixels, e.g. the hidden back'),
	mirror: z.array(z.string()).optional().describe('Other sides that get them mirrored, e.g. head.east for head.west'),
	ramp: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/).describe('Name of its colours. An existing ramp is used, else it is made from these pixels'),
	shades: z.number().int().min(2).max(7).optional(),
});
export const skinInput = {
	label: stepLabel.default('skin from the picture'),
	view: z.enum(['left', 'right', 'front', 'back', 'top']).optional().describe('The side of the model that the picture shows straight on. Then everything goes by itself: the model is laid over the picture as in bb_match, each cube takes the piece it covers, in its main material only and without the drawn outlines, the far side gets it mirrored, and the sides nobody sees carry its bands of shade around. Instead of faces'),
	parts: z.array(z.string()).optional().describe('view: only these bones or cubes'),
	ramps: z.record(z.string(), z.string()).optional().describe('view: ramp per bone or cube, e.g. {"shell":"clay","body":"skin"}. A name from the materials of bb_reference also says which colour to take there: {"belly":"orange"}. Left out: the main material under each cube'),
	faces: z.array(faceInput).max(60).default([]).describe('Single sides by their corners, for pictures taken at an angle'),
	texture: z.string().optional().describe('Needed when the model has several'),
};

export const matchInput = {
	view: z.string().default('front').describe('The side the picture shows: front, left, back, right, top, or "yaw/pitch" such as "35/25" for a picture taken at an angle'),
	parts: z.array(z.string()).optional().describe('Only these bones or cubes, without effects for example'),
};
export { FORMS };
