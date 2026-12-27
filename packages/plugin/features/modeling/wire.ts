import type { FaceName, Vec2, Vec3, Vec4 } from '@bbmcp/contract';

/** What the server sends after it has worked out everything: plain facts, addressed by uuid. */
export interface BoneFields {
	name: string;
	pivot: Vec3;
	rotation: Vec3;
	visible: boolean;
	export: boolean;
}
export interface FaceFields {
	uv: Vec4;
	/** uuid, null: face switched off, false: nothing assigned. Left out: whatever Blockbench gives a new cube. */
	texture?: string | null | false;
	rotation: number;
	cullface: string;
	tint: number;
}
export interface CubeFields {
	name: string;
	from: Vec3;
	to: Vec3;
	origin: Vec3;
	rotation: Vec3;
	inflate: number;
	boxUv: boolean;
	uvOffset: Vec2;
	mirrorUv: boolean;
	shade: boolean;
	visible: boolean;
	export: boolean;
	faces: Partial<Record<FaceName, Partial<FaceFields>>>;
}

export type Creation = { uuid: string; parent: string | null; /** Copy everything we do not know about from this one. */ like?: string } & (
	| { kind: 'bone'; fields: BoneFields }
	| { kind: 'cube'; fields: CubeFields }
);
export type Update = { uuid: string } & ({ kind: 'bone'; fields: Partial<BoneFields> } | { kind: 'cube'; fields: Partial<CubeFields> });

export interface Change {
	label: string;
	/** The state this was worked out from. If the model has moved on, nothing happens and `stale` comes back. */
	basis: { epoch: string; rev: number };
	/** Parents before children. */
	create: Creation[];
	update: Update[];
	/** Locators, meshes and the like, moved along with their bone. */
	shift: { uuid: string; by: Vec3 }[];
	remove: string[];
	/** Complete list of children wherever it changed. `null` is the top level. */
	order: { parent: string | null; children: string[] }[];
}
export type Applied = { stale: true } | { stale: false };
