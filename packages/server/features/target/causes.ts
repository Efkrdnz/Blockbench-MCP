import { type Cube, type Snapshot, type Vec3 } from '@bbmcp/contract';

const size = (cube: Cube) => cube.to.map((v, i) => v - cube.from[i]) as Vec3;
const show = (v: Vec3) => v.map((value) => Math.round(value * 1e5) / 1e5).join(',');
const lowest = (cube: Cube) => cube.from.map((v, i) => Math.min(v, cube.to[i])) as Vec3;

/** Sizes a hair short of a whole number: box UV rounds down, so the texture is laid out for a pixel less than anyone meant. */
export function shortCubes(cubes: Cube[]): { cube: Cube; message: string }[] {
	return cubes.filter((cube) => cube.boxUv).flatMap((cube) => {
		const now = size(cube).map(Math.abs) as Vec3, meant = now.map((v) => (Math.abs(v - Math.round(v)) < 0.02 ? Math.round(v) : v)) as Vec3;
		const { uv } = cube.faces.north, laid = [Math.abs(uv[2] - uv[0]), Math.abs(uv[3] - uv[1]), Math.abs(cube.faces.east.uv[2] - cube.faces.east.uv[0])];
		const axis = meant.findIndex((v, i) => v % 1 === 0 && Math.abs(laid[i] - (v - 1)) < 1e-3);
		if (axis < 0) return [];
		const change = JSON.stringify({ ref: cube.ref, from: lowest(cube).map((v) => Math.round(v * 2) / 2), size: meant });
		return [{ cube, message: `is a hair short of ${meant[axis]} px along ${'xyz'[axis]}. Box UV rounds down, so its texture is laid out for ${meant[axis] - 1} px and stretched. Fix: bb_edit change [${change}]` }];
	});
}

/** One line per cube instead of one per face, with the cause and the way out where they are known. */
export function explain(snapshot: Snapshot, differences: string[]): string[] {
	const groups = new Map<string, { ref: string; what: string; sides: string[] }>();
	const other: string[] = [];
	for (const line of differences) {
		const found = /^(\S+~\w+) (north|east|south|west|up|down): (.*)$/.exec(line);
		if (!found) {
			other.push(line);
			continue;
		}
		const [, ref, side, what] = found, key = `${ref} ${what}`;
		groups.set(key, { ref, what, sides: [...(groups.get(key)?.sides ?? []), side] });
	}
	const cubes = new Map(snapshot.cubes.map((cube) => [cube.ref as string, cube]));
	return [...[...groups.values()].map(({ ref, what, sides }) => {
		const cube = cubes.get(ref);
		const reversed = cube && size(cube).some((v) => v < 0);
		const cause = reversed ? `. Cause: its size is ${show(size(cube))}, "to" lies before "from", and the game lays out its texture the other way. Fix: bb_edit change [${JSON.stringify({ ref, from: lowest(cube), size: size(cube).map(Math.abs) })}]` : '';
		return `${ref} ${sides.join(', ')}: ${what}${cause}`;
	}), ...other];
}
