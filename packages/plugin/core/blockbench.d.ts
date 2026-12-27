/**
 * The parts of Blockbench's global API we rely on, typed loosely on purpose: the official types pull in Electron and Vue.
 * A feature that needs more adds its own `globals.d.ts` in its folder.
 */
declare namespace BB {
	type V2 = [number, number];
	type V3 = [number, number, number];
	type V4 = [number, number, number, number];
	interface Node {
		uuid: string;
		name: string;
		type: string;
		parent: Group | 'root';
		selected: boolean;
		locked: boolean;
		visibility: boolean;
		export: boolean;
		mesh: any;
		preview_controller: any;
		init(): this;
		addTo(parent: Group | 'root', index?: number): this;
		remove(undo?: boolean): void;
		extend(data: object): this;
		getUndoCopy(aspects?: object): any;
		getTypeBehavior(key: string): any;
		[key: string]: any;
	}
	interface Group extends Node {
		children: Node[];
		origin: V3;
		rotation: V3;
		forEachChild(cb: (node: Node) => void, type?: unknown, forSelf?: boolean): void;
	}
	interface CubeFace {
		uv: V4;
		/** uuid, null = no face, false = unassigned */
		texture: string | null | false;
		rotation: number;
		enabled: boolean;
		cullface: string;
		tint: number;
		getTexture(): Texture | null | undefined;
		extend(data: object): this;
		[key: string]: any;
	}
	interface Cube extends Node {
		from: V3;
		to: V3;
		origin: V3;
		rotation: V3;
		stretch: V3;
		inflate: number;
		box_uv: boolean;
		uv_offset: V2;
		mirror_uv: boolean;
		autouv: 0 | 1 | 2;
		shade: boolean;
		faces: Record<'north' | 'east' | 'south' | 'west' | 'up' | 'down', CubeFace>;
		size(axis?: number, floored?: boolean | 'box_uv'): any;
	}
	interface Texture {
		uuid: string;
		id: string;
		name: string;
		width: number;
		height: number;
		uv_width: number;
		uv_height: number;
		canvas: HTMLCanvasElement;
		ctx: CanvasRenderingContext2D;
		img: HTMLImageElement & { update_from_canvas?: boolean };
		source: string;
		internal: boolean;
		saved: boolean;
		layers: any[];
		layers_enabled: boolean;
		render_mode: string;
		frame_time: number;
		keep_size?: boolean;
		add(undo?: boolean): this;
		extend(data: object): this;
		getUndoCopy(bitmap?: boolean): any;
		updateChangesAfterEdit(): void;
		updateMaterial(): this;
		[key: string]: any;
	}
	interface Keyframe {
		uuid: string;
		time: number;
		channel: string;
		interpolation: 'linear' | 'catmullrom' | 'bezier' | 'step';
		data_points: any[];
		easing?: string;
		easingArgs?: number[];
		[key: string]: any;
	}
	interface Animator {
		uuid: string;
		name: string;
		type: string;
		keyframes: Keyframe[];
		channels: Record<string, any>;
		addKeyframe(data: object, uuid?: string): Keyframe;
		[key: string]: any;
	}
	interface Animation {
		uuid: string;
		name: string;
		/** Seconds. */
		length: number;
		loop: 'once' | 'loop' | 'hold';
		snapping: number;
		selected: boolean;
		animators: Record<string, Animator>;
		getBoneAnimator(node: Node): Animator | undefined;
		add(undo?: boolean): this;
		remove(undo?: boolean): this;
		extend(data: object): this;
		getUndoCopy(): any;
		[key: string]: any;
	}
	interface UndoEntry {
		before?: any;
		post?: any;
		action: string;
		type: 'edit' | 'selection';
		time: number;
	}
	interface UndoSystem {
		index: number;
		history: UndoEntry[];
		current_save?: any;
		initEdit(aspects: object, amended?: boolean): any;
		finishEdit(label: string, aspects?: object): UndoEntry | undefined;
		cancelEdit(revert?: boolean): void;
		undo(remote?: boolean, amended?: boolean): void;
		redo(remote?: boolean, amended?: boolean): void;
	}
	interface Project {
		uuid: string;
		name: string;
		format: any;
		box_uv: boolean;
		texture_width: number;
		texture_height: number;
		save_path: string;
		export_path: string;
		saved: boolean;
		locked: boolean;
		selected: boolean;
		undo: UndoSystem;
		elements: Node[];
		groups: Group[];
		textures: Texture[];
		animations: Animation[];
		nodes_3d: Record<string, any>;
		model_3d: any;
		/** Our own data, see core/meta.ts. */
		bbmcp?: any;
		select(): boolean;
		close(force?: boolean): Promise<boolean>;
		[key: string]: any;
	}
}

declare const Blockbench: any;
declare const BBPlugin: any;
declare const Project: BB.Project | 0;
declare const ModelProject: { all: BB.Project[]; properties: Record<string, any>; new (...args: any[]): BB.Project };
declare const Property: any;
declare const Setting: any;
declare const settings: Record<string, any>;
declare const Format: any;
declare const Formats: Record<string, any>;
declare const Codecs: Record<string, any>;
declare const Modes: any;
declare const Undo: BB.UndoSystem;
declare const UndoSystem: { save: new (aspects?: object) => any };
declare const Outliner: { root: BB.Node[]; elements: BB.Node[]; selected: BB.Node[]; [key: string]: any };
declare const OutlinerNode: { uuids: Record<string, BB.Node> };
declare const Group: { new (data?: object | string, uuid?: string): BB.Group; all: BB.Group[]; [key: string]: any };
declare const Cube: { new (data?: object, uuid?: string): BB.Cube; all: BB.Cube[]; [key: string]: any };
declare const Texture: { new (data?: object, uuid?: string): BB.Texture; all: BB.Texture[]; selected?: BB.Texture; [key: string]: any };
declare const Animator: any;
declare const Timeline: any;
declare const Keyframe: any;
declare const Canvas: any;
declare const Painter: any;
declare const Transformer: any;
declare const UVEditor: any;
declare const Screencam: any;
declare const MediaPreview: any;
declare const DefaultCameraPresets: any[];
declare const THREE: any;
declare const Dialog: any;
declare const Panels: any;
declare const Collection: { all: any[] } | undefined;
declare const newProject: (format: any) => boolean;
declare const loadModelFile: (file: { path: string; name: string; content: string }, args?: unknown) => void;
declare const updateSelection: () => void;
