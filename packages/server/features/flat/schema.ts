import { vec3 } from '@bbmcp/contract/schemas';
import { FACES } from '@bbmcp/contract';
import { z } from '../../core/api.ts';
import { SIDES } from '../modeling/space.ts';
import { HOLDS } from './place.ts';

const rows = z.array(z.string().min(1)).min(1).max(128);
const point = z.tuple([z.number(), z.number()]);
export const FORMS = ['single', 'cross', 'hash', 'fan', 'row', 'thick'] as const;

export const strokeInput = z.strictObject({
	points: z.array(point).min(2).max(8).describe('Where it runs, from the root to the tip. 2: straight, 3 or more: a curve through them. x, y in pixels, 0,0 top left; may start outside'),
	width: z.union([z.number().min(1).max(24), z.array(z.number().min(0.5).max(24)).min(2).max(6)]).describe('Pixels. [3,2,1] gets thinner from start to end'),
	ramp: z.string().optional().describe('Palette ramp. Wide strokes get a lit and a dark side'),
	level: z.number().int().min(1).optional().describe('Its main shade, default the middle one'),
	color: z.string().optional().describe('Instead of ramp: one flat colour'),
	shading: z.enum(['lit', 'flat']).optional(),
	dark: z.enum(['start', 'end', 'none']).optional().describe('Which end is one shade darker. Default start, where it grows'),
});

export const planeInput = z.strictObject({
	name: z.string().min(1).describe('What it is: left_wing, mane, fern. Copies become mane_1, mane_2'),
	bone: z.string().nullable().optional().describe('Bone it moves with'),
	rows: rows.optional().describe('The drawing, one string per pixel row, one character per model pixel. Palette letters or your legend; . is empty. Draw larger than needed, empty rims are cut off'),
	strokes: z.array(strokeInput).min(1).max(60).optional().describe('Hair, grass, feathers, flames, veins as lines that get thinner, drawn in this order under `rows`. In rows then . keeps and _ erases'),
	size: point.optional().describe('Width and height of the canvas when only strokes are given'),
	like: z.string().optional().describe('Instead of a drawing: the one of this other plane, from this call or the model'),
	legend: z.record(z.string(), z.string()).optional().describe('Characters for this drawing alone'),
	flip: z.boolean().optional().describe('Mirror the drawing left to right'),
	at: vec3.optional().describe('Point in the model where the held edge sits, absolute pixels. Or use `on`'),
	on: z.strictObject({ cube: z.string(), side: z.enum(SIDES), shift: vec3.optional() }).optional().describe('Instead of `at`: the middle of that side of a cube, then moved by shift. Follows the angle of the cube'),
	hold: z.enum(HOLDS).optional().describe('Edge of the drawing that sits there; it grows away from it. bottom: stands (default). top: hangs. left, right: sticks out sideways'),
	root: z.number().optional().describe('Pixel column (row for left and right) of that edge which sits exactly there, e.g. where the stem is; counted in the drawing as you wrote it, before flip. Default: the middle'),
	facing: z.enum(FACES).optional().describe('Side from which you see the drawing as you wrote it. north = front (default), west = the creature\'s own left, up = from above with its north edge on top. From behind it is mirrored by itself'),
	turn: z.number().min(-180).max(180).optional().describe('Degrees around the direction it grows in, like a page around its spine'),
	tilt: z.number().min(-180).max(180).optional().describe('Degrees around the held edge. Positive leans away from the side it faces'),
	roll: z.number().min(-180).max(180).optional().describe('Degrees in its own plane, clockwise as seen'),
	form: z.enum(FORMS).optional().describe('cross: planes through one line, for plants, flames, chains. hash: four planes as # from above, for crops and tufts of grass. fan: copies that spread from the held edge. row: copies side by side. thick: the drawing cut out of a plate, for blades, emblems, keys; built from boxes, and every step in the outline costs one'),
	count: z.number().int().min(2).max(24).optional().describe('Copies. Default: cross 2, fan 3, row 3'),
	spread: z.number().min(0).max(360).optional().describe('fan: degrees between the first and the last, default 30. row: neighbours lean apart by this, default 0'),
	by: z.enum(['tilt', 'roll', 'turn']).optional().describe('fan: which angle spreads. tilt (default): a tuft that opens; roll: feathers side by side; turn: a rosette. row: which angle alternates'),
	step: vec3.optional().describe('row: from one copy to the next, e.g. [0,0,3]'),
	gap: z.number().min(1).max(32).optional().describe('hash: distance of parallel planes, default 8'),
	depth: z.number().int().min(1).max(8).optional().describe('thick: pixels, default 1. With `at` half of it lies before that point and half behind, with `on` all of it lies on the side'),
	joints: z.array(z.strictObject({ at: z.number().int().min(1).describe('Pixels from the held edge'), angle: z.number().min(-90).max(90).optional().describe('Resting bend, positive away from the side it faces') })).min(1).max(8).optional().describe('Cuts one drawing into pieces that hinge on each other: wing, cape, long hair, drooping leaf'),
	bones: z.boolean().optional().describe('A bone for each piece, with its pivot on the held edge or joint, so that it can be animated by itself. Default: with joints'),
	mirror: z.boolean().optional().describe('Also make the other side. Use a left_ name'),
	light: z.enum(['even', 'shaded']).optional().describe('Block and item models only. even: same brightness from every side, as vanilla plants. Default even, for thick shaded'),
});

const side = rows.optional();
export const shellInput = z.strictObject({
	name: z.string().min(1).describe('e.g. moss, torn_cloak, trim'),
	over: z.string().describe('Cube it lies over. It moves with it'),
	grow: z.number().min(0.1).max(4).optional().describe('Pixels it stands off, default 0.25. Hair and cloth 0.5'),
	hang: z.number().int().min(0).max(48).optional().describe('Pixels it reaches down past the cube: skirt, fringe, cape'),
	legend: z.record(z.string(), z.string()).optional().describe('Characters for this shell alone'),
	around: side.describe('The four sides as one strip: east, north, west, south'),
	north: side, east: side, south: side, west: side, up: side, down: side,
});

export const drawInput = {
	label: z.string().min(1).max(60).describe('What this is, for the undo history, e.g. "mane"'),
	planes: z.array(planeInput).max(40).default([]),
	shells: z.array(shellInput).max(12).default([]).describe('A thin layer over a cube, with holes: moss, snow, cloth, hair, armour trim. Rows per side as in planes, from its top left corner; sides without rows stay open'),
	legend: z.record(z.string(), z.string()).optional().describe('Characters for all rows: {"o":"#d96a1c"} or a whole ramp, dark to light: {"1234":"leaf"}. Palette letters always work'),
	texture: z.string().optional().describe('Texture to draw on. Needed when the model has several. Block and item models: an unknown name makes a new one'),
	replace: z.boolean().default(false).describe('Planes and cubes that exist under these names are drawn again in place, keeping animations. A cube becomes flat'),
	translucent: z.boolean().optional().describe('Allow half transparent #rrggbbaa. Only for glass, ghosts, slime; most targets show pixels fully or not at all'),
	show: z.boolean().default(true).describe('Return pictures'),
};
export type DrawInput = z.infer<z.ZodObject<typeof drawInput>>;
export type PlaneInput = z.infer<typeof planeInput>;
export type ShellInput = z.infer<typeof shellInput>;
