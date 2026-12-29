import type { TargetId } from '@bbmcp/contract';
import type { Loader, Mappings, MinecraftVersion } from './mod.ts';
import { javaClasses } from './javaModel.ts';

export type Kind = 'block' | 'item';

export interface Destination {
	/** Folder of the mod project, or a plain folder when `mod` is false. Relative to the working folder. */
	folder: string;
	/** false: all files side by side, for a project that is not there yet. */
	mod: boolean;
	resources: string;
	java: string;
	modId: string;
	name: string;
	package: string;
	minecraft: MinecraftVersion;
	mappings: Mappings;
	loader?: Loader;
}

const join = (...parts: string[]) => parts.filter((part) => part && part !== '.').join('/');

/** Where each kind of file has to lie so that the game, or GeckoLib's Defaulted models, find it. */
export function paths(target: TargetId, kind: Kind, to: Destination) {
	const assets = (path: string) => (to.mod ? join(to.folder, to.resources, 'assets', to.modId, path) : join(to.folder, path.split('/').at(-1)!));
	const group = target === 'geckolib4.entity' || target.startsWith('vanilla_entity') ? 'entity' : target === 'geckolib4.armor' ? 'armor' : target === 'geckolib4.block' ? 'block' : target === 'geckolib4.item' ? 'item' : kind;
	const java = (file: string) => (to.mod ? join(to.folder, to.java, ...to.package.split('.'), `${file}.java`) : join(to.folder, `${file}.java`));
	const classes = javaClasses(to.name);
	return {
		group,
		/** Inside a plain folder the item model must not land on the block model. */
		blockModel: assets(`models/${kind}/${to.name}.json`),
		itemModel: to.mod ? assets(`models/item/${to.name}.json`) : join(to.folder, `${to.name}.item.json`),
		blockstate: to.mod ? assets(`blockstates/${to.name}.json`) : join(to.folder, `${to.name}.blockstate.json`),
		geo: assets(`geo/${group}/${to.name}.geo.json`),
		animations: assets(`animations/${group}/${to.name}.animation.json`),
		/** What the paths of the assets have in common. */
		assets: to.mod ? join(to.folder, to.resources, 'assets', to.modId) : to.folder,
		texture: (name: string) => assets(`textures/${group}/${name}.png`),
		/** Path in Java code. */
		textureFile: (name: string) => `textures/${group}/${name}.png`,
		/** Path inside a model file. */
		textureLink: (name: string) => `${to.modId}:${group}/${name}`,
		javaModel: java(classes.model),
		javaAnimations: java(classes.animations),
		javaLayer: java(classes.layer),
	};
}
