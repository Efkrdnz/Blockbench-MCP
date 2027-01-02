import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolError } from '@bbmcp/contract';
import type { FileAccess } from '../../core/api.ts';
import { inspectMod, type ModProject } from '../target/mod.ts';
import { kit } from './python.ts';
import { zip } from './zip.ts';

/** Minecraft version: folder in packages/kit/game. */
export const GAMES = { '1.21.1': 'neoforge-1.21.1', '1.21.4': 'neoforge-1.21.4', '1.20.1': 'forge-1.20.1' } as const;
export type Game = keyof typeof GAMES;
const RENDERER = 'AnimatedWeapons.java';

const ours = () => kit().json<Record<string, string>>('game.json');
const steps = (game: Game, name: string) => ours()[`${GAMES[game]}/STEPS.txt`].replaceAll('NAME', name);

/** Everything for somebody who puts it into a mod by hand. */
export function parcel(game: Game, name: string, files: Record<string, Uint8Array>, model: string): Buffer {
	return zip({
		'STEPS.txt': steps(game, name),
		[RENDERER]: ours()[`${GAMES[game]}/${RENDERER}`],
		...Object.fromEntries(Object.entries(files).map(([file, data]) => [`animated_weapons/${name}/${file}`, data])),
		[`${name}.bbmodel`]: model,
	});
}

/** Puts weapon and renderer into the mod in `folder`. Returns what it did and what is left to do. */
export async function deliver(access: FileAccess, folder: string, name: string, files: Record<string, Uint8Array>): Promise<string[]> {
	const mod = await inspectMod(access, folder);
	if (!mod) throw new ToolError('BAD_INPUT', `${await access.resolve(folder)} is no mod: there is no build.gradle in it.`, 'Give the folder that holds build.gradle, or run "game" without --mod for a zip.');
	const game = mod.minecraft as Game;
	if (!(game in GAMES) || mod.loader !== (game === '1.20.1' ? 'forge' : 'neoforge')) throw new ToolError('TARGET_LIMIT', `This mod is for ${mod.loader ?? 'an unknown loader'} and Minecraft ${mod.minecraft ?? 'of an unknown version'}. The renderer exists for ${Object.values(GAMES).join(', ')}.`, 'Tell the user. "game --version 1.21.1" gives a zip for one of these.');
	if (!mod.modId) throw new ToolError('BAD_INPUT', 'The build files do not say what the mod is called.', 'Put mod_id into gradle.properties, or take the zip.');
	const java = join(folder, 'src/main/java'), there = await find(access, java, RENDERER);
	if (there.length > 1) throw new ToolError('BAD_INPUT', `${RENDERER} is in the mod more than once: ${there.join(', ')}.`, 'Ask the user which one is right.');
	const done: string[] = [], put = async (path: string, data: string | Uint8Array) => void done.push(await access.write(path, data, { overwrite: true }));
	const pack = there.length ? /^\s*package\s+([\w.]+)\s*;/m.exec((await access.read(there[0])).toString('utf8'))?.[1] : home(mod, await readdir(await access.resolve(folder)).catch(() => []));
	if (!pack) throw new ToolError('BAD_INPUT', 'The class with @Mod was not found, so the package for the renderer is unknown.', 'Run "game" without --mod and place the files by hand.');
	const renderer = ours()[`${GAMES[game]}/${RENDERER}`].replace(/^package [\w.]+;[^\n]*/m, `package ${pack};`).replace(/(EventBusSubscriber\()(?!modid)/, `$1modid = "${mod.modId}", `);
	const target = there[0] ?? join(java, ...pack.split('.'), RENDERER);
	// A renderer that is there may have been changed by its owner.
	const own = there.length > 0 && (await access.read(target)).toString('utf8').replaceAll('\r\n', '\n') !== renderer;
	if (!there.length) await put(target, renderer);
	for (const [file, data] of Object.entries(files)) await put(join(folder, mod.resources, 'assets', mod.modId, 'animated_weapons', name, file), data);
	return [`Written into ${mod.modId} (${mod.loader} ${game}):`, ...done.map((path) => `  ${path}`), ...(own ? [`${target} was there already and is not the one that comes with bb_weapon. It was left as it is. If weapons look wrong with it, compare it with the one in the zip of "game".`] : []), 'Left to do, if the mod has no such item yet:', steps(game, name).split('ITEM\n')[1].replaceAll('<modid>', mod.modId).trimEnd()];
}

/** MCreator can empty its own package, so there the renderer stays outside of it. */
function home(mod: ModProject, files: string[]): string | undefined {
	if (files.some((file) => file.endsWith('.mcreator')) || mod.package?.startsWith('net.mcreator.')) return `net.${mod.modId}.client`;
	return mod.package && `${mod.package}.client`;
}
async function find(access: FileAccess, folder: string, name: string): Promise<string[]> {
	const root = await access.resolve(folder), all = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
	return all.filter((entry) => entry.isFile() && entry.name === name).map((entry) => join(entry.parentPath, entry.name));
}
