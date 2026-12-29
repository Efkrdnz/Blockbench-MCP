import { multiply, rotation, ToolError, translation, type FaceName, type Vec3, type Vec4 } from '@bbmcp/contract';
import { transformQuad, type Quad } from './quads.ts';

/** Reads a block or item model as Minecraft 1.20.1 and 1.21.1 do, and fails where they would fail. */
export interface BlockModelJson {
	parent?: string;
	textures?: Record<string, string>;
	elements?: ElementJson[];
	display?: Record<string, DisplayJson>;
	[key: string]: unknown;
}
export interface DisplayJson {
	rotation?: Vec3;
	translation?: Vec3;
	scale?: Vec3;
}
interface ElementJson {
	name?: string;
	from: Vec3;
	to: Vec3;
	rotation?: { angle: number; axis: string; origin: Vec3; rescale?: boolean };
	shade?: boolean;
	faces: Partial<Record<FaceName, { uv?: Vec4; texture: string; rotation?: number; cullface?: string; tintindex?: number }>>;
}

const DIRECTIONS = ['down', 'up', 'north', 'south', 'west', 'east'];
export const DISPLAY_SLOTS = ['thirdperson_righthand', 'thirdperson_lefthand', 'firstperson_righthand', 'firstperson_lefthand', 'gui', 'head', 'ground', 'fixed'] as const;
export type DisplaySlotName = (typeof DISPLAY_SLOTS)[number];

/** Corner order of the game per face: 0 is taken from the low (0) or high (1) end of each axis. */
const CORNERS: Record<FaceName, [number, number, number][]> = {
	down: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
	up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
	north: [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
	south: [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
	west: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
	east: [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]],
};

const refuse = (what: string) => new ToolError('TARGET_LIMIT', `Minecraft would refuse the exported model: ${what}.`);
function numbers(value: unknown, count: number, what: string): number[] {
	if (!Array.isArray(value) || value.length !== count || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) throw refuse(`${what} must be ${count} numbers`);
	return value;
}

/** Returns quads whose `texture` is the resolved resource location. */
export function readBlockModel(model: BlockModelJson): Quad[] {
	const resolve = (link: string): string => {
		for (let depth = 0; link.startsWith('#'); depth++) {
			const next = model.textures?.[link.slice(1)];
			if (!next || depth > 8) throw refuse(`texture ${link} is not defined`);
			link = next;
		}
		return link;
	};
	for (const [key, value] of Object.entries(model.textures ?? {})) {
		if (typeof value !== 'string') throw refuse(`texture "${key}" must be text`);
		if (!value.startsWith('#') && !/^([a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(value)) throw refuse(`"${value}" is not a legal texture path`);
	}
	for (const [slot, display] of Object.entries(model.display ?? {})) {
		for (const field of ['rotation', 'translation', 'scale'] as const) if (display[field]) numbers(display[field], 3, `display ${slot} ${field}`);
	}
	return (model.elements ?? []).flatMap((element, index) => {
		const name = element.name ?? `element ${index}`;
		const from = numbers(element.from, 3, `${name} "from"`), to = numbers(element.to, 3, `${name} "to"`);
		if ([...from, ...to].some((v) => v < -16 || v > 32)) throw refuse(`${name} reaches outside -16..32`);
		if (!element.faces || !Object.keys(element.faces).length) throw refuse(`${name} has no faces`);
		let turn = null;
		if (element.rotation) {
			const { angle, axis, origin } = element.rotation;
			if (![-45, -22.5, 0, 22.5, 45].includes(angle)) throw refuse(`${name} is turned by ${angle}, allowed are 0, 22.5 and 45 degrees either way`);
			if (!['x', 'y', 'z'].includes(axis)) throw refuse(`${name} turns around "${axis}"`);
			const pivot = numbers(origin, 3, `${name} rotation origin`) as Vec3;
			const angles = ['x', 'y', 'z'].map((a) => (a === axis ? angle : 0)) as Vec3;
			turn = multiply(multiply(translation(pivot), rotation(angles)), translation(pivot.map((v) => -v) as Vec3));
		}
		return Object.entries(element.faces).map(([side, face]): Quad => {
			if (!DIRECTIONS.includes(side)) throw refuse(`${name} has a face called "${side}"`);
			if (typeof face.texture !== 'string') throw refuse(`${name} ${side} has no texture`);
			if (face.cullface !== undefined && !DIRECTIONS.includes(face.cullface)) throw refuse(`${name} ${side} has cullface "${face.cullface}"`);
			const turned = face.rotation ?? 0;
			if (![0, 90, 180, 270].includes(turned)) throw refuse(`${name} ${side} turns its texture by ${turned}`);
			if (!face.uv) throw refuse(`${name} ${side} has no uv, the game would guess one`);
			const uv = numbers(face.uv, 4, `${name} ${side} uv`);
			const corners = CORNERS[side as FaceName].map((ends, i) => {
				const at = ends.map((end, axis) => (end ? to[axis] : from[axis])) as Vec3;
				const k = (i + turned / 90) % 4;
				return { at, uv: [uv[k === 0 || k === 1 ? 0 : 2] / 16, uv[k === 0 || k === 3 ? 1 : 3] / 16] as [number, number] };
			});
			const quad: Quad = { corners: corners as Quad['corners'], texture: resolve(face.texture), label: `${name} ${side}` };
			return turn ? transformQuad(quad, turn) : quad;
		});
	});
}
