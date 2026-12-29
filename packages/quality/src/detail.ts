import type { Brief, Snapshot } from './contract.ts';
import type { Facts } from './facts.ts';

/** How much real form the user wants. The brief says it, and every tool that talks about the amount of form asks here. */
export const DETAIL = ['plain', 'standard', 'detailed', 'showpiece'] as const;
export type Detail = (typeof DETAIL)[number];
type Kind = Facts['kind'];
export interface Level {
	/** Cubes that models of this level usually have. An orientation, never a target. */
	usual: Record<Kind, [number, number]>;
	/** From here on the count itself is worth a word. */
	most: Record<Kind, number>;
	/** Share of the surface that the four largest unbroken sides may take. Left out: big calm boxes are the style. */
	bare?: Partial<Record<Kind, number>>;
	/** Where the form of this level goes. */
	form: string;
	/** The second look at the form stage. */
	pass?: string;
	texture: string;
}
/** Where the numbers come from: see "Detail levels" in the README. */
export const LEVELS: Record<Detail, Level> = {
	plain: {
		usual: { entity: [4, 15], block: [1, 8], item: [2, 8] }, most: { entity: 24, block: 16, item: 14 },
		form: 'One box per body part, as vanilla does it. Everything else is paint.',
		texture: 'One texture pixel per model pixel, a 64 px sheet or less.',
	},
	standard: {
		usual: { entity: [12, 30], block: [4, 16], item: [6, 18] }, most: { entity: 40, block: 30, item: 30 },
		form: 'As few cubes as the silhouette needs. Boxes break where the body bends, details are paint.',
		texture: 'One texture pixel per model pixel, a 64 px sheet, 128 for something large.',
	},
	detailed: {
		usual: { entity: [40, 80], block: [16, 40], item: [18, 45] }, most: { entity: 95, block: 50, item: 55 }, bare: { entity: 0.2, item: 0.25 },
		form: 'Every main part gets its second form: thigh, shin and foot instead of a leg; brow, muzzle and a jaw with teeth instead of a head; fingers or claws; one worn layer that stands 1 px proud, such as a collar, plates or straps. What is flatter than 1 px stays paint.',
		pass: 'Then go over the largest plain sides once: split them where the thing has a joint, a seam or an edge.',
		texture: 'One texture pixel per model pixel, unless the user wants finer ones: then set pixels: 2 and read bb_guide fine. The larger surface needs a larger sheet, usually 128 px.',
	},
	showpiece: {
		usual: { entity: [80, 180], block: [40, 80], item: [40, 90] }, most: { entity: 220, block: 100, item: 110 }, bare: { entity: 0.15, item: 0.2 },
		form: 'Three sizes everywhere the eye goes: the mass, its plates or muscles, then rims, teeth, rivets with depth, chipped edges. Layers overlap like real armour and show a gap. About half of the small forms belong to the focal point, and one large area stays calm so that it counts.',
		pass: 'Then work outside in, one region per call: head, chest, hands, feet. Look after each. Delete whatever does not read from 8 blocks away.',
		texture: 'One texture pixel per model pixel, unless the user wants finer ones: then set pixels: 2 and read bb_guide fine. Usually a 128 px sheet, 256 for something larger than a player.',
	},
};

/** Nothing said means standard, or what a picture asked for that the model is made from: see `pictureOf`. */
export function detailOf(brief: Brief | undefined, meta?: Pick<Snapshot['meta'], 'ext'>): Detail {
	const known = (name: unknown) => DETAIL.find((level) => level === name);
	return known(brief?.detail) ?? known(pictureOf(meta)?.detail) ?? 'standard';
}
/** What bb_reference and bb_trace have written down about the picture. */
export function pictureOf(meta?: Pick<Snapshot['meta'], 'ext'>): { detail?: string; style?: string; built?: Record<string, string> } | undefined {
	return meta?.ext?.reference as { detail?: string; style?: string; built?: Record<string, string> } | undefined;
}
/** Cubes for something traced along a smooth outline. A curve needs several where a box needed one. */
export const SMOOTH_MOST: Record<Detail, number> = { plain: 30, standard: 55, detailed: 95, showpiece: 145 };
