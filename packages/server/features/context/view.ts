/** Answer of the plugin method `context.view`. Mirrored from packages/plugin/features/context/view.ts. */
export interface View {
	mode: string;
	selected: string[];
	faces?: string[];
	texture?: string;
	animation?: string;
	tick?: number;
	keys?: string[];
	paused: boolean;
	edited: Record<string, number>;
}
