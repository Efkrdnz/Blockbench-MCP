/** The browser has its own `Animation` type, so Blockbench's class needs another name in TypeScript. */
export const BBAnimation = (globalThis as any).Animation as {
	new (data?: object): BB.Animation;
	/** Animations and animation controllers alike have `type`; this list holds animations only. */
	all: BB.Animation[];
	selected: BB.Animation | null;
};
