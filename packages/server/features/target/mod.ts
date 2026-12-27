import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileAccess } from '../../core/api.ts';
import { isModId } from './names.ts';

export const MINECRAFT = ['1.20.1', '1.21.1'] as const;
export type MinecraftVersion = (typeof MINECRAFT)[number];
export const MAPPINGS = ['mojmap', 'yarn'] as const;
export type Mappings = (typeof MAPPINGS)[number];
export type Loader = 'forge' | 'neoforge' | 'fabric';

export interface ModProject {
	/** As the caller wrote it, relative to the working folder. */
	folder: string;
	modId?: string;
	/** Exactly what the build files say, e.g. `1.21.4`. */
	minecraft?: string;
	loader?: Loader;
	mappings?: Mappings;
	/** Package of the mod's main class. */
	package?: string;
	/** Where assets and client classes go, relative to `folder`. */
	resources: string;
	java: string;
}

const META = [
	['src/main/resources/META-INF/neoforge.mods.toml', 'neoforge'],
	['src/main/templates/META-INF/neoforge.mods.toml', 'neoforge'],
	['src/main/resources/fabric.mod.json', 'fabric'],
	['src/main/resources/META-INF/mods.toml', 'forge'],
] as const;

/** Works out from the build files what kind of mod lies in a folder. Reads only, inside the folders the server may use. */
export async function inspectMod(files: FileAccess, folder: string): Promise<ModProject | null> {
	const text = async (path: string) => ((await files.exists(join(folder, path))) ? (await files.read(join(folder, path))).toString('utf8') : '');
	const gradle = `${await text('build.gradle')}\n${await text('build.gradle.kts')}`;
	const found = (await Promise.all(META.map(async ([path, loader]) => ({ path, loader, text: await text(path) })))).filter((entry) => entry.text);
	if (!gradle.trim() && !found.length) return null;

	const properties = new Map([...(await text('gradle.properties')).matchAll(/^\s*([\w.]+)\s*[=:]\s*(.*?)\s*$/gm)].map((match) => [match[1], match[2]]));
	const property = (...names: string[]) => names.map((name) => properties.get(name)).find(Boolean);
	/** `${mod_id}` in a file that Gradle fills in. */
	const filled = (value: string | undefined) => value?.replace(/\$\{(?:project\.)?(\w+)\}|\$(\w+)/g, (all, a, b) => properties.get(a ?? b) ?? all);

	const project: ModProject = { folder, resources: 'src/main/resources', java: 'src/main/java' };
	const meta = found[0];
	project.loader = meta?.loader ?? (/neoforged/.test(gradle) ? 'neoforge' : /minecraftforge/.test(gradle) ? 'forge' : /fabric-loom|fabricmc/.test(gradle) ? 'fabric' : undefined);
	const declared = meta?.path.endsWith('.json') ? /"id"\s*:\s*"([^"]+)"/.exec(meta.text)?.[1] : /^\s*modId\s*=\s*["']([^"']+)["']/m.exec(meta?.text ?? '')?.[1];
	const modId = [filled(declared), property('mod_id', 'modId', 'modid')].find((id) => id && isModId(id));
	if (modId) project.modId = modId;
	const minecraft = property('minecraft_version', 'minecraftVersion', 'mc_version') ?? /(?:net\.minecraftforge:forge:|com\.mojang:minecraft:)["']?\s*(1\.\d+(?:\.\d+)?)/.exec(gradle)?.[1] ?? neoForgeVersion(property('neo_version', 'neoforge_version') ?? /net\.neoforged:neoforge:([\d.]+)/.exec(gradle)?.[1]);
	if (minecraft && /^\d/.test(minecraft)) project.minecraft = minecraft;
	project.mappings = project.loader === 'fabric' && !/officialMojangMappings/.test(gradle) ? 'yarn' : 'mojmap';
	// Fabric projects may keep client code apart; a model class in main would not compile there.
	if (await files.exists(join(folder, 'src/client/java'))) project.java = 'src/client/java';
	const main = await mainPackage(await files.resolve(join(folder, 'src/main/java')), meta?.text ?? '');
	if (main) project.package = main;
	return project;
}

/** NeoForge numbers its releases after the game: 21.1.77 is for 1.21.1. */
function neoForgeVersion(version: string | undefined): string | undefined {
	const match = /^(\d+)\.(\d+)\./.exec(version ?? '');
	return match ? `1.${match[1]}${match[2] === '0' ? '' : `.${match[2]}`}` : undefined;
}

async function mainPackage(root: string, meta: string): Promise<string | undefined> {
	const entry = /"main"\s*:\s*\[\s*(?:\{[^}]*"value"\s*:\s*)?"([\w.]+)\.\w+"/.exec(meta)?.[1];
	if (entry) return entry;
	// The class with @Mod sits near the top. Source folders of big mods have thousands of files, so look level by level.
	let level = [root];
	for (let depth = 0; depth < 8 && level.length; depth++) {
		const next: string[] = [];
		for (const folder of level.slice(0, 200)) {
			for (const item of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
				const path = join(folder, item.name);
				if (item.isDirectory()) next.push(path);
				else if (item.name.endsWith('.java')) {
					const source = await readFile(path, 'utf8').catch(() => '');
					if (/^@Mod\s*\(/m.test(source)) return /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];
				}
			}
		}
		level = next;
	}
	return undefined;
}
