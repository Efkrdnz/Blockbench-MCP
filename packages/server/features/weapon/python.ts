import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolError } from '@bbmcp/contract';
import { ENGINE, Pack } from '@bbmcp/kit/read';
import type { Ask, Begin, Begun, Done } from '../../../plugin/features/weapon/wire.ts';
import type { ToolContext } from '../../core/api.ts';

let pack: Pack | undefined;
/** kit.pack lies beside the built server. */
export function kit(): Pack {
	if (pack) return pack;
	const path = process.env.BBMCP_KIT || join(dirname(fileURLToPath(import.meta.url)), 'kit.pack');
	if (!existsSync(path)) throw new ToolError('NOT_FOUND', `The weapon kit is missing: ${path}.`, 'Ask the user to run the installer of Blockbench MCP again.');
	return (pack = new Pack(readFileSync(path)));
}

/** Seconds one step may take. */
const PATIENCE = 400;
/** Steps that were not finished when their call had to come back: what was asked, and the job that works on it. */
export type Open = Map<string, { job: number; instance?: string }>;
/** The step goes on in Blockbench; the same step asked again picks it up. */
export class Busy extends Error {}

export interface Step {
	said: string;
	files: Record<string, string>;
	ideas: string[];
	model?: string;
	pictures: Uint8Array[];
	game: Record<string, Uint8Array>;
	film?: { data: Uint8Array; size: [number, number]; ms: number };
}

/** One step of the kit, in the Python that runs in Blockbench. A mistake in the AI's file is a ToolError with its line. */
export async function python(ctx: ToolContext, ask: Ask, { open, until, instance }: { open: Open; until: number; instance?: string }): Promise<Step> {
	const old = ctx.peers.find((peer) => !instance || peer.instance === instance);
	if (old && !old.methods.includes('weapon.begin')) throw new ToolError('NO_BLOCKBENCH', 'The plugin in this Blockbench window is older than the server and cannot make weapons yet.', 'Ask the user to save, close Blockbench and open it again.');
	const at = { project: null, instance: instance ?? old?.instance, timeout: 60_000 }, { version } = kit();
	const begin = async (parts?: Begin['parts']) => (await ctx.call<Begun>('weapon.begin', { version, parts, ask, patience: PATIENCE } satisfies Begin, at)).value;
	const key = JSON.stringify(ask), running = open.get(key);
	let begun: Begun = running && running.instance === at.instance ? { job: running.job } : await begin();
	if (begun.need) begun = await begin(Object.fromEntries(ENGINE.map((name) => [name, { data: kit().packed(name).data.toString('base64'), gzip: kit().packed(name).gzip }])));
	open.set(key, { job: begun.job!, instance: at.instance });
	for (let wait = 60; ; wait = Math.min(wait * 1.4, 500)) {
		await new Promise((resolve) => setTimeout(resolve, wait));
		const { value, files } = await ctx.call<Done>('weapon.fetch', { job: begun.job }, at).catch((error) => {
			open.delete(key);
			throw error;
		});
		if (value.busy) {
			if (Date.now() > until) throw new Busy();
			continue;
		}
		open.delete(key);
		if (value.problem || !value.answer) throw new ToolError('INTERNAL', value.problem ?? 'Python gave no answer.', 'Call again. If it stays, tell the user.');
		const { answer, labels = [] } = value, { said, ok, model, ideas = [], size, ms } = answer;
		if (!ok) throw new Mistake(said, answer.files);
		const pick = (wanted: (label: string) => boolean) => files.flatMap(({ data }, i) => (wanted(labels[i]) ? [{ label: labels[i], data }] : []));
		const [frames] = pick((label) => label === 'frames');
		return {
			said, ideas, model, files: answer.files,
			pictures: pick((label) => label === 'picture').map(({ data }) => data),
			game: Object.fromEntries(pick((label) => label !== 'picture' && label !== 'frames' && /^\w[\w.-]*$/.test(label)).map(({ label, data }) => [label, data])),
			...(frames && size ? { film: { data: frames.data, size, ms: ms ?? 100 } } : {}),
		};
	}
}
/** The file or the command has a mistake. Files that were written before it still count. */
export class Mistake extends ToolError {
	readonly files: Record<string, string>;
	constructor(said: string, files: Record<string, string>) {
		super('BAD_INPUT', said || 'That did not work.', 'Your files are kept. Mend the place with change, or fix the command.');
		this.files = files;
	}
}
