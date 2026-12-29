import { defineFeature, defineTool, z } from '../../core/api.ts';
import { encodePng, hex, Image, mix } from '../vision/image.ts';
import { CUTOUTS, FLAT } from './cutouts.ts';
import { EFFECTS } from './effects.ts';
import { MATERIALS as PAINT, type Material } from './materials.ts';
import { MESH } from './mesh.ts';
import { REFERENCE } from './reference.ts';
import { TOPICS as KINDS } from './topics.ts';

const TOPICS: Record<string, string> = { ...KINDS, reference: REFERENCE, mesh: MESH, flat: FLAT, effects: EFFECTS };
const MATERIALS: Record<string, Material> = { ...PAINT, ...CUTOUTS };

const names = [...Object.keys(TOPICS), ...Object.keys(MATERIALS)] as [string, ...string[]];
/** Characters in one answer. Some clients cut what is much longer. */
const ROOM = 14_000;
const PLATE = hex('#59616b'), INK = hex('#f2f2ee');

/** Two swatches: the way to do it, and the reflex beside it. */
export function swatches({ ramp, good, bad }: Material): Image {
	const zoom = Math.max(12, Math.min(24, Math.floor(200 / good.length)));
	const [width, height] = [good[0].length * zoom, good.length * zoom];
	const out = new Image(width * 2 + 48, height + 40, PLATE);
	[good, bad].forEach((rows, side) => {
		const left = 16 + side * (width + 16);
		out.text(left, 10, side ? 'NOT LIKE THIS' : 'LIKE THIS', INK, width < 160 ? 1 : 2);
		rows.forEach((row, y) => [...row].forEach((char, x) => {
			const color = char === '.' ? mix(PLATE, INK, 0.12) : hex(ramp[char.charCodeAt(0) - 97]);
			out.rect(left + x * zoom, 30 + y * zoom, zoom, zoom, color);
		}));
	});
	return out;
}

const guide = defineTool({
	name: 'bb_guide',
	title: 'How it is done by hand',
	description: [
		'Short craft notes: what makes a design, a shape, a material or a movement look hand-made, and the habits that give generated work away.',
		`Read design plus the kind of thing (${Object.keys(KINDS).filter((name) => name !== 'design').join(', ')}) before the brief, and each material before you paint it: ${Object.keys(PAINT).join(', ')}. Materials come with a picture of the right rhythm and of the usual mistake. Take over the rhythm, not the pixels.`,
		'reference: when the user gives a picture, a drawing or a sprite to build from. mesh: when it is a 3D file.',
		`flat: when a part is better drawn on a plane with bb_draw than built, and in which form. Outlines to draw: ${Object.keys(CUTOUTS).join(', ')}.`,
		'effects: lightning, auras, fire and slashes with bb_effect: how they move, their colours, what each target of the game can show.',
	].join('\n'),
	scope: 'global',
	effect: 'read',
	input: { topics: z.array(z.enum(names)).min(1).max(4).optional().describe('Left out: the list of topics') },
	async run({ topics }) {
		if (!topics) return { text: `Topics: ${Object.keys(TOPICS).join(', ')}.\nMaterials to paint: ${Object.keys(PAINT).join(', ')}.\nOutlines to draw: ${Object.keys(CUTOUTS).join(', ')}.`, next: 'Call bb_guide with up to 4 of them.' };
		const noteOf = (name: string) => {
			const material = MATERIALS[name];
			return `${name.toUpperCase()}\n${material ? `${material.text}\nThe left swatch, dark to light a to ${String.fromCharCode(96 + material.ramp.length)}:\n${material.good.join('\n')}` : TOPICS[name]}`;
		};
		// Whole notes only: the end of a cut one holds what to do last, and nobody asks for it.
		const shown: string[] = [], later: string[] = [], notes: string[] = [];
		for (const name of new Set(topics)) {
			const note = noteOf(name), used = notes.reduce((sum, text) => sum + text.length + 2, 0);
			if (notes.length && used + note.length > ROOM) later.push(name);
			else shown.push(name), notes.push(note);
		}
		const images = shown.filter((name) => name in MATERIALS).map((name) => {
			const image = swatches(MATERIALS[name]);
			return { mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label: `${name}: left like this, right the usual mistake` };
		});
		const text = notes.join('\n\n');
		return { text, whole: true, images, ...(later.length ? { next: `Not in this answer, because it would be too long: ${later.join(', ')}. Call bb_guide with topics ${JSON.stringify(later)} for the rest.` } : {}) };
	},
});

export default defineFeature({ id: 'guide', tools: [guide] });
