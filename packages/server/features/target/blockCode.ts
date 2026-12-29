import { FACES, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { effectParts } from './glow.ts';
import type { Destination } from './placement.ts';
import { snapshotQuads, type Quad } from './quads.ts';

export type Box = [x1: number, y1: number, z1: number, x2: number, y2: number, z2: number];

const volume = ([x1, y1, z1, x2, y2, z2]: Box) => (x2 - x1) * (y2 - y1) * (z2 - z1);
/** Smallest box around everything that lies in `room`. */
function around(boxes: Box[], room: Box): Box | null {
	const parts = boxes.map((box) => box.map((v, i) => (i < 3 ? Math.max(v, room[i]) : Math.min(v, room[i]))) as Box).filter((part) => [0, 1, 2].every((i) => part[i + 3] - part[i] > 1e-6));
	return parts.length ? ([0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? Math.min : Math.max)(...parts.map((part) => part[i]))) as Box) : null;
}
/** Every way to cut a box in two along one axis, each half shrunk to what it holds. */
function halves(boxes: Box[], room: Box): [Box, Box][] {
	return [0, 1, 2].flatMap((axis) => {
		const cuts = [...new Set(boxes.flatMap((box) => [box[axis], box[axis + 3]]))].filter((at) => at > room[axis] && at < room[axis + 3]);
		return cuts.flatMap((at): [Box, Box][] => {
			const [low, high] = [[...room] as Box, [...room] as Box];
			low[axis + 3] = high[axis] = at;
			const [a, b] = [around(boxes, low), around(boxes, high)];
			return a && b ? [[a, b]] : [];
		});
	});
}

/** One to three boxes that follow the model inside its block. A further one has to save a tenth of the space. `centred`: built around x/z 0. */
export function outline(snapshot: Snapshot, centred = false): Box[] {
	const shift = centred ? [8, 0, 8] : [0, 0, 0];
	const parts = new Map<string, Vec3[]>(), effect = effectParts(snapshot), body = { ...snapshot, cubes: snapshot.cubes.filter(({ name }) => !effect(name)) };
	for (const { label, corners } of snapshotQuads(body)) {
		const cube = label.slice(0, label.lastIndexOf(' '));
		parts.set(cube, [...(parts.get(cube) ?? []), ...corners.map(({ at }) => at.map((v, i) => v + shift[i]) as Vec3)]);
	}
	const boxes = [...parts.values()].map((points): Box => {
		// Half pixels are fine enough to stand on. A flat plane gets a thickness, inwards where it lies on something.
		const high = [0, 1, 2].map((i) => Math.max(0.5, Math.min(16, Math.ceil(Math.max(...points.map((p) => p[i])) * 2 - 0.1) / 2)));
		const low = [0, 1, 2].map((i) => Math.min(high[i] - 0.5, Math.max(0, Math.floor(Math.min(...points.map((p) => p[i])) * 2 + 0.1) / 2)));
		return [...low, ...high] as Box;
	});
	const whole = around(boxes, [0, 0, 0, 16, 16, 16]);
	if (!whole) return [];
	const size = (list: Box[]) => list.reduce((sum, box) => sum + volume(box), 0);
	const least = (lists: Box[][]) => lists.reduce((best, list) => (size(list) < size(best) ? list : best));
	const two = halves(boxes, whole);
	const three = two.flatMap(([a, b]) => [...halves(boxes, a).map((cut) => [...cut, b]), ...halves(boxes, b).map((cut) => [a, ...cut])]);
	let best = [whole];
	for (const lists of [two, three]) if (lists.length && size(least(lists)) <= size(best) - volume(whole) * 0.1 * (lists[0].length - best.length)) best = least(lists);
	return best;
}

/** A quarter turn as a blockstate with y: 90 does it: north goes to east. */
const turned = ([x1, y1, z1, x2, y2, z2]: Box): Box => [16 - z2, y1, x1, 16 - z1, y2, x2];

/** The six sides of the block without a gap. Whether the paint has holes is for the caller to know. */
export function fillsBlock(snapshot: Snapshot): boolean {
	const covered = new Map(FACES.map((side) => [side, new Uint8Array(256)]));
	for (const quad of snapshotQuads(snapshot)) {
		const side = quad.label.slice(quad.label.lastIndexOf(' ') + 1) as FaceName;
		if (!onBorder(quad, side)) continue;
		const [[a1, a2], [b1, b2]] = [0, 1, 2].filter((axis) => axis !== BORDERS[side][0]).map((axis) => [Math.min, Math.max].map((most) => Math.round(most(...quad.corners.map(({ at }) => at[axis])))));
		for (let a = a1; a < a2; a++) covered.get(side)!.fill(1, a * 16 + b1, a * 16 + b2);
	}
	return [...covered.values()].every((side) => side.every(Boolean));
}

const BORDERS: Record<FaceName, [axis: number, at: number]> = { down: [1, 0], up: [1, 16], north: [2, 0], south: [2, 16], west: [0, 0], east: [0, 16] };
/** A face that a full block next door covers completely. */
export const onBorder = ({ corners }: Quad, side: FaceName): boolean =>
	corners.every(({ at }) => at.every((v, axis) => (axis === BORDERS[side][0] ? Math.abs(v - BORDERS[side][1]) < 1e-3 : v > -1e-3 && v < 16.001)));

interface Code {
	to: Destination;
	/** The front follows the player who places the block. */
	facing: boolean;
	/** Full and without holes: the game may leave out what lies behind it. */
	full: boolean;
	boxes: Box[];
	/** Only flat drawings, like grass or a flower. */
	sheets?: boolean;
}
/** What a mod has to say in Java about the block, the same for 1.20.1 and 1.21.1. */
export function blockCode({ to, facing, full, boxes, sheets }: Code): string[] {
	const n = to.mappings === 'yarn' ? YARN : MOJMAP;
	const out: string[] = [];
	if (!full) out.push(`Block properties: ${n.see}, because the model is no full cube.${sheets ? ` For a plant that one walks through also ${n.walk}.` : ''}`);
	if (facing) out.push(...n.facing);
	const whole = boxes.length === 1 && boxes[0].join() === '0,0,0,16,16,16';
	if (!boxes.length || whole) return out;
	const shape = (list: Box[]) => {
		const parts = list.map((box) => `${n.box}(${box.join(', ')})`);
		return parts.length > 1 ? `${n.join}(${parts.join(', ')})` : parts[0];
	};
	const key = (list: Box[]) => list.map(String).sort().join(' ');
	const ways = [boxes];
	for (let i = 0; i < 3; i++) ways.push(ways[i].map(turned));
	const [north, east, south, west] = ways.map(key);
	const field = (name: string, list: Box[]) => `private static final VoxelShape ${name} = ${shape(list)};`;
	let chosen = 'SHAPE';
	if (!facing || (north === east && north === south)) out.push(field('SHAPE', boxes));
	else if (north === south && east === west) {
		out.push(field('SHAPE', boxes), field('SIDEWAYS', ways[1]));
		chosen = `state.${n.get}(FACING).getAxis() == Direction.Axis.X ? SIDEWAYS : SHAPE`;
	} else {
		out.push(...['NORTH', 'EAST', 'SOUTH', 'WEST'].map((name, i) => field(name, ways[i])));
		chosen = `switch (state.${n.get}(FACING)) { case EAST -> EAST; case SOUTH -> SOUTH; case WEST -> WEST; default -> NORTH; }`;
	}
	out.push(`@Override public VoxelShape ${n.outline} { return ${chosen}; }`);
	return out;
}
const MOJMAP = {
	see: '.noOcclusion()', walk: '.noCollission()', box: 'Block.box', join: 'Shapes.or', get: 'getValue',
	outline: 'getShape(BlockState state, BlockGetter level, BlockPos pos, CollisionContext context)',
	facing: [
		'public static final DirectionProperty FACING = BlockStateProperties.HORIZONTAL_FACING;',
		'In the constructor: registerDefaultState(stateDefinition.any().setValue(FACING, Direction.NORTH));',
		'@Override protected void createBlockStateDefinition(StateDefinition.Builder<Block, BlockState> builder) { builder.add(FACING); }',
		'@Override public BlockState getStateForPlacement(BlockPlaceContext context) { return defaultBlockState().setValue(FACING, context.getHorizontalDirection().getOpposite()); }',
	],
};
const YARN: typeof MOJMAP = {
	see: '.nonOpaque()', walk: '.noCollision()', box: 'Block.createCuboidShape', join: 'VoxelShapes.union', get: 'get',
	outline: 'getOutlineShape(BlockState state, BlockView world, BlockPos pos, ShapeContext context)',
	facing: [
		'public static final DirectionProperty FACING = Properties.HORIZONTAL_FACING;',
		'In the constructor: setDefaultState(getStateManager().getDefaultState().with(FACING, Direction.NORTH));',
		'@Override protected void appendProperties(StateManager.Builder<Block, BlockState> builder) { builder.add(FACING); }',
		'@Override public BlockState getPlacementState(ItemPlacementContext context) { return getDefaultState().with(FACING, context.getHorizontalPlayerFacing().getOpposite()); }',
	],
};
