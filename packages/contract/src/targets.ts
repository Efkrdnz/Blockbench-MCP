import type { Vec3 } from './model.ts';

export const TARGET_IDS = [
	'java_block.1_20_1',
	'java_block.1_21_1',
	'geckolib4.entity',
	'geckolib4.block',
	'geckolib4.item',
	'geckolib4.armor',
	'vanilla_entity.1_20_1',
	'vanilla_entity.1_21_1',
] as const;
export type TargetId = (typeof TARGET_IDS)[number];

const NAMES = [
	'linear',
	...['Quad', 'Cubic', 'Quart', 'Quint', 'Sine', 'Expo', 'Circ', 'Back', 'Elastic', 'Bounce'].flatMap((n) => [
		`easeIn${n}`,
		`easeOut${n}`,
		`easeInOut${n}`,
	]),
];
/**
 * Names the GeckoLib plugin 4.2.5 registers, without its `step`: that one is a staircase, with another number of stairs in
 * Blockbench than in the game. A hold is `interp: 'step'`.
 */
export const GECKOLIB_EASINGS: readonly string[] = NAMES;

export interface TargetProfile {
	id: TargetId;
	label: string;
	/** Blockbench format id. */
	format: 'java_block' | 'geckolib_model' | 'modded_entity';
	/** Name of a Blockbench plugin that provides the format. */
	needsPlugin?: 'geckolib';
	/** Set on the project when it is created. */
	projectSettings: Record<string, string>;
	boxUv: boolean;
	singleTexture: boolean;
	bones: boolean;
	animation: boolean;
	limits: {
		/** Allowed corner range, or null for unlimited. */
		bounds: { min: Vec3; max: Vec3 } | null;
		/** Angles a cube may have. null: free. */
		cubeAngles: number[] | null;
		/** true: a cube may turn around one axis only. */
		singleAxis: boolean;
		/** Box UV formats read whole-pixel sizes. */
		wholeSizes: boolean;
	};
	/** What the exported file keeps as clean keys. Everything else is written as one key per tick. */
	interpolations: readonly string[];
	easings: readonly string[];
}

const BLOCK_LIMITS: TargetProfile['limits'] = {
	bounds: { min: [-16, -16, -16], max: [32, 32, 32] },
	cubeAngles: [-45, -22.5, 0, 22.5, 45],
	singleAxis: true,
	wholeSizes: false,
};
const FREE: TargetProfile['limits'] = { bounds: null, cubeAngles: null, singleAxis: false, wholeSizes: true };

function block(id: TargetId, version: string): TargetProfile {
	return {
		id,
		label: `Java block/item model, Minecraft ${version}`,
		format: 'java_block',
		// Without this a new project allows free angles that 1.20.1 and 1.21.1 cannot load.
		projectSettings: { java_block_version: '1.9.0' },
		boxUv: false,
		singleTexture: false,
		bones: false,
		animation: false,
		limits: BLOCK_LIMITS,
		interpolations: [],
		easings: [],
	};
}
function gecko(kind: 'Entity' | 'Block' | 'Item' | 'Armor'): TargetProfile {
	return {
		id: `geckolib4.${kind.toLowerCase()}` as TargetId,
		label: `GeckoLib 4 ${kind.toLowerCase()} (Forge 1.20.1, NeoForge and Fabric 1.21.1)`,
		format: 'geckolib_model',
		needsPlugin: 'geckolib',
		projectSettings: { geckolib_model_type: kind.toUpperCase() },
		boxUv: true,
		singleTexture: true,
		bones: true,
		animation: true,
		limits: FREE,
		interpolations: ['linear', 'catmullrom', 'step'],
		easings: GECKOLIB_EASINGS,
	};
}
function entity(id: TargetId, version: string): TargetProfile {
	return {
		id,
		label: `Vanilla-style Java entity, Minecraft ${version}`,
		format: 'modded_entity',
		projectSettings: {},
		boxUv: true,
		singleTexture: true,
		bones: true,
		animation: true,
		limits: FREE,
		interpolations: ['linear', 'catmullrom'],
		easings: [],
	};
}

export const TARGETS: Record<TargetId, TargetProfile> = {
	'java_block.1_20_1': block('java_block.1_20_1', '1.20.1'),
	'java_block.1_21_1': block('java_block.1_21_1', '1.21.1'),
	'geckolib4.entity': gecko('Entity'),
	'geckolib4.block': gecko('Block'),
	'geckolib4.item': gecko('Item'),
	'geckolib4.armor': gecko('Armor'),
	'vanilla_entity.1_20_1': entity('vanilla_entity.1_20_1', '1.20.1'),
	'vanilla_entity.1_21_1': entity('vanilla_entity.1_21_1', '1.21.1'),
};
