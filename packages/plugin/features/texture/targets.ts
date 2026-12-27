import { FACES, ToolError, type FaceName } from '@bbmcp/contract';

export const TARGETS_HELP = 'Write a face as cube.north (east, south, west, up, down), cube.sides, cube.around (the four sides as one strip), cube.all, or "texture" for the flat picture. leg*.all takes several cubes.';
const GROUPS: Record<string, (FaceName | 'around')[]> = { sides: ['east', 'north', 'west', 'south'], all: [...FACES], around: ['around'] };

/** Splits `left.leg~3f9a2c.north` into the cube and its faces. Cube names may contain dots. */
export function splitTarget(target: string): { name: string; faces: (FaceName | 'around')[]; exact: boolean } {
	const dot = target.lastIndexOf('.');
	const suffix = dot < 0 ? '' : target.slice(dot + 1).toLowerCase();
	const faces = GROUPS[suffix] ?? ((FACES as readonly string[]).includes(suffix) ? [suffix as FaceName] : undefined);
	const name = faces ? target.slice(0, dot) : target;
	if (!name) throw new ToolError('BAD_INPUT', `"${target}" names no cube.`, TARGETS_HELP);
	return { name, faces: faces ?? GROUPS.all, exact: suffix !== 'all' && suffix !== 'sides' && !!faces };
}
