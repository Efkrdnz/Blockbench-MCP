import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRef, ToolError } from '@bbmcp/contract';
import type { Note, Place } from '../../../plugin/features/weapon/wire.ts';
import { defineFeature, defineTool, z, type Attachment, type ToolContext } from '../../core/api.ts';
import { openProjects } from '../../core/link.ts';
import { encodeGif } from '../vision/gif.ts';
import type { Image } from '../vision/image.ts';
import { deliver, GAMES, parcel, type Game } from './game.ts';
import { Busy, kit, Mistake, python, type Open, type Step } from './python.ts';
import { FILES, Shelf, type FileName } from './shelf.ts';

const PAGES = ['idea', 'build', 'motion', 'attacks'] as const;
type Page = (typeof PAGES)[number];
/** Moving pictures for the user, in this order. */
const FILMS = ['angles', 'turn', 'idle', 'swing', 'attacks'];
/** Seconds after which a call comes back to say that it is still at work: some programs give up on a tool after a minute. */
const PATIENT = Number(process.env.BBMCP_PATIENT) || 42;

interface Memory {
	pages: Set<Page>;
	/** Weapon name to the project that shows it, and to the time stamp of the files that were last built into it. */
	shown: Map<string, { uuid: string; at: number; full?: boolean }>;
	/** Which films were made from which files. */
	filmed: Map<string, number>;
	open: Open;
	/** Said about a build that was not finished in its own call. */
	said: Map<string, { label?: string; over: boolean }>;
}
const memoryOf = (ctx: ToolContext): Memory => {
	const known = ctx.session.data.get('weapon') as Memory | undefined;
	if (known) return known;
	const fresh: Memory = { pages: new Set(), shown: new Map(), filmed: new Map(), open: new Map(), said: new Map() };
	ctx.session.data.set('weapon', fresh);
	return fresh;
};

interface Work {
	ctx: ToolContext;
	memory: Memory;
	shelf: Shelf;
	text: string[];
	images: Attachment[];
	next?: string;
	/** When this call has to come back. */
	until: number;
}

/** The project in Blockbench that shows this weapon, if one is open. */
async function find({ ctx, memory, shelf }: Work): Promise<{ uuid: string; instance: string; note?: Note; same?: boolean } | undefined> {
	const open = openProjects(ctx.peers), known = memory.shown.get(shelf.name);
	for (const { uuid, instance, name } of open.filter((project) => project.uuid === known?.uuid || project.name === shelf.name)) {
		const { value } = await ctx.call<{ note?: Note; same?: boolean }>('weapon.note', {}, { project: uuid });
		if (value.note?.name === shelf.name) return { uuid, instance, ...value };
		if (uuid === known?.uuid) return { uuid, instance };
	}
	return undefined;
}

/** What was built goes into Blockbench, where the user sees it. */
async function place(work: Work, model: string, label: string, over: boolean, full: boolean): Promise<void> {
	const { ctx, memory, shelf } = work;
	let project = await find(work), fresh = false;
	if (!project) {
		const { value } = await ctx.call<{ uuid: string }>('core.new', { name: shelf.name, format: 'free' }, { project: null });
		await ctx.call('core.snapshot', {}, { project: value.uuid });
		project = { uuid: value.uuid, instance: openProjects(ctx.peers).find(({ uuid }) => uuid === value.uuid)!.instance };
		memory.shown.set(shelf.name, { uuid: value.uuid, at: 0 });
		fresh = true;
	}
	const params: Place = { label, name: shelf.name, content: model, note: { v: 1, name: shelf.name, files: { ...shelf.files }, at: shelf.at }, over };
	const { value } = await ctx.call<{ changed?: string[] }>('weapon.place', params, { project: project.uuid, timeout: 120_000 });
	if (value.changed) {
		throw new ToolError(
			'CONFLICT',
			`The model in Blockbench was changed after it was built from weapon.py${value.changed.length ? `: ${value.changed.join(', ')}` : ''}. Building it again would throw that away, so Blockbench still shows the changed one. Your file is kept.`,
			'If it was the user: put the same change into weapon.py, then call again with over: true. Or leave the file and go on with the other tools.',
		);
	}
	memory.shown.set(shelf.name, { uuid: project.uuid, at: shelf.at, full });
	shelf.save(`${shelf.name}.bbmodel`, model);
	if (fresh) work.text.push(`In Blockbench: ${makeRef(shelf.name, project.uuid)}`);
}

async function step(work: Work, ask: { line?: string; want?: ('model' | 'game')[]; full?: boolean }): Promise<Step> {
	const { ctx, memory, shelf } = work;
	try {
		const done = await python(ctx, { name: shelf.name, files: shelf.files, ...ask }, { open: memory.open, until: work.until, instance: openProjects(ctx.peers).find(({ uuid }) => uuid === memory.shown.get(shelf.name)?.uuid)?.instance });
		if (Object.keys(done.files).length) shelf.put(done.files);
		return done;
	} catch (error) {
		if (error instanceof Mistake && Object.keys(error.files).length) shelf.put(error.files);
		throw error;
	}
}

/** A page comes by itself when its step begins, once per session. */
function page(work: Work, name: Page, always = false): void {
	if (work.memory.pages.has(name) && !always) return;
	work.memory.pages.add(name);
	work.text.push(kit().json<Record<string, string>>('pages.json')[`${name}.md`].trim());
}
const picture = (data: Uint8Array): Attachment => ({ mime: 'image/png', data });

async function film(work: Work): Promise<void> {
	const { memory, shelf } = work, wanted = FILMS.filter((name) => name !== 'attacks' || shelf.files['attacks.py']);
	const file = (name: string) => `${shelf.name}-${name}.${name === 'angles' ? 'png' : 'gif'}`, key = (name: string) => `${shelf.name} ${name}`;
	let left = wanted.filter((name) => memory.filmed.get(key(name)) !== shelf.at || !existsSync(join(shelf.folder, file(name))));
	for (const name of left.slice()) {
		if (Date.now() > work.until) break;
		const shooting = await step(work, { line: `film ${name}`, full: true }).catch((error) => {
			if (error instanceof Busy) return undefined;
			throw error;
		});
		if (!shooting) break;
		const { pictures, film: shot } = shooting;
		if (shot) {
			const { data, size: [width, height], ms } = shot, length = width * height * 3;
			const frames = Array.from({ length: data.length / length }, (_, i) => ({ width, height, data: data.subarray(i * length, (i + 1) * length) }) as unknown as Image);
			shelf.save(file(name), encodeGif(frames, frames.map(() => Math.round(ms / 10))));
		} else shelf.save(file(name), pictures[0]);
		memory.filmed.set(key(name), shelf.at);
		left = left.filter((other) => other !== name);
	}
	const done = wanted.filter((name) => !left.includes(name));
	if (done.length) work.text.push(`For the user, in ${shelf.folder}: ${done.map(file).join(', ')}. You need not open them.`);
	if (left.length) work.next = `Run "film" again: ${left.join(', ')} still to do.`;
}

async function game(work: Work, words: string[]): Promise<void> {
	const { ctx, shelf } = work, { game: files, said } = await step(work, { want: ['game'], full: true });
	if (said) work.text.push(said);
	const at = words.indexOf('--mod');
	if (at >= 0) {
		const folder = words.slice(at + 1).join(' ') || '.';
		work.text.push(...(await deliver(ctx.files, folder, shelf.name, files)));
		work.next = 'Do what is left in the mod\'s own style, then run its build. Nothing counts as tested in the game until somebody has run it.';
		return;
	}
	const version = (words[words.indexOf('--version') + 1] ?? '') as Game, wanted = words.includes('--version') ? version : '1.21.1';
	if (!(wanted in GAMES)) throw new ToolError('BAD_INPUT', `There is no renderer for ${version}.`, `--version ${Object.keys(GAMES).join(' | ')}`);
	const { model } = await step(work, { want: ['model'], full: true });
	work.text.push(`For ${GAMES[wanted]}, without another mod: ${shelf.save(`${shelf.name}-${GAMES[wanted]}.zip`, parcel(wanted, shelf.name, files, model!))}. The steps are inside.`);
	work.next = 'To put it straight into a mod: "game --mod FOLDER", the folder with build.gradle.';
}

const HELP = `Commands: start --kind sword | sketch | look [--clay] [--zoom U0 U1] [--views front,back,side,angle,under] [--tick N] [--nofx] | check | hand | attacks | film | game [--version 1.21.1 | --mod FOLDER] | page ${PAGES.join(' | page ')}`;

/** One command. */
async function run(work: Work, line: string): Promise<void> {
	const { memory, shelf } = work, [command, ...words] = line.split(/\s+/);
	switch (command) {
		case 'wait': return;
		case 'page': {
			if (!PAGES.includes(words[0] as Page)) throw new ToolError('BAD_INPUT', `Pages: ${PAGES.join(', ')}.`);
			work.next = undefined;
			return page(work, words[0] as Page, true);
		}
		case 'start': {
			if (!shelf.empty && !words.includes('--again')) throw new ToolError('BAD_INPUT', `There is a weapon called ${shelf.name} already.`, 'Read its files with file: weapon.py and change it, pick another name, or start --again to begin from nothing.');
			shelf.clear();
			const { said } = await step(work, { line });
			page(work, 'idea');
			work.text.push(`sketch.py now:\n${said}`);
			work.next = 'Write three ideas into sketch.py with file and text. You see them in the answer.';
			return;
		}
		case 'film': return film(work);
		case 'game': return game(work, words);
	}
	if (shelf.empty) throw new ToolError('NOT_FOUND', `There is no weapon called ${shelf.name}.`, `Begin with run: "start --kind sword". There are: ${Shelf.names().join(', ') || 'none yet'}.`);
	const { said, pictures, ideas } = await step(work, { line });
	if (command === 'attacks' && pictures.length) page(work, 'attacks');
	if (said) work.text.push(said);
	work.images.push(...pictures.map(picture));
	if (command === 'sketch') {
		if (ideas.length > 1) work.next = `Take the best one. Only it in IDEAS, drawn again: clearer first, then richer, its second layer of form as shapes of their own. Then the model.${ideas.length < 3 ? ' (Three ideas that differ in their outline are worth it.)' : ''}`;
		else {
			page(work, 'build');
			if (!shelf.files['weapon.py'].includes('blade(') && !shelf.files['weapon.py'].includes('carve(')) work.text.push(`weapon.py begins like this; its colours, shapes and motion are yours:\n${shelf.files['weapon.py']}`);
			work.next = 'Good, or as good as you can make it? Then weapon.py, whole, with run: "look --clay". Else draw it once more.';
		}
	} else if (command === 'look' && !words.includes('--clay') && !memory.pages.has('motion')) work.next = 'When form and paint stand: run "page motion".';
	else if (command === 'hand') work.next = 'When it sits right: "check", then "film" for the user and "game" for the files. "attacks" gives it an own hold and a chain of cuts, for a weapon that is meant to be special or when the user asks.';
	else if (command === 'attacks') work.next = 'When the cuts are right: "film", then "game".';
}

const weapon = defineTool({
	name: 'bb_weapon',
	title: 'Make a weapon or tool',
	description: [
		'The way to make swords, axes, hammers, daggers, staffs and other things held in the hand, also from a picture: detailed, animated, with effects and a chain of left click attacks, for NeoForge 1.21.1 without GeckoLib (1.21.4 and Forge 1.20.1 too). It makes no inspect animation and no special attacks on other keys. Needs no other tool and no bb_guide, bb_brief or bb_target.',
		'You write two short Python files, sketch.py and weapon.py; the model is built from them and appears in Blockbench. What you have to know comes with the answers, step by step.',
		'Begin with name and run: "start --kind sword" (dagger, sword, katana, greatsword, axe, hammer, scythe, staff, spear). To change one that exists, read its file with file: "weapon.py".',
		HELP,
	].join('\n'),
	scope: 'global',
	effect: 'write',
	review: false,
	input: {
		name: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'a-z, 0-9 and _').describe('The item id, e.g. drowned_cutlass'),
		file: z.enum(FILES).optional().describe('With text or change: write it. Alone: read it. weapon.py is built at once'),
		text: z.string().optional().describe('The whole file'),
		change: z.array(z.strictObject({ old: z.string().min(1), new: z.string() })).optional().describe('Pieces of the file to replace. old stands in it exactly once'),
		run: z.string().optional().describe('A command, or several with ; between them. Done after the file is written'),
		label: z.string().max(60).optional().describe('What you did, for the user\'s undo history: Cracks in the hull'),
		over: z.boolean().optional().describe('Build although the model was changed in Blockbench since. Only after that change is in your file too, or when the user wants it gone'),
	},
	async run({ name, file, text, change, run: line, label, over = false }, ctx) {
		const shelf = new Shelf(name), work: Work = { ctx, memory: memoryOf(ctx), shelf, text: [], images: [], until: Date.now() + PATIENT * 1000 };
		const commands = (line ?? '').split(/[;\n]/).map((part) => part.trim().replace(/^(python3? )?(wk\.py )?/, '')).filter(Boolean), reading = text === undefined && !change?.length && commands.every((command) => command.startsWith('page'));
		if (!ctx.peers.length && !reading) await ctx.call('core.ping', {}, { project: null });
		const shown = await find(work);
		if (shown) {
			if (shown.note && shelf.follow(shown.note)) work.text.push('The files were taken from the model in Blockbench, which is newer than the copy on this computer.');
			if (!work.memory.shown.has(name)) work.memory.shown.set(name, { uuid: shown.uuid, at: shown.note?.at ?? 0 });
		} else work.memory.shown.delete(name);

		if (!file && !commands.length) return { text: `${shelf.empty ? `There is no ${name} yet. Begin with run: "start --kind sword".` : `${name}: ${Object.keys(shelf.files).join(', ')} in ${shelf.folder}`}\n${HELP}` };
		if (file) {
			if (text !== undefined || change?.length) {
				write(shelf, file, text, change);
				work.memory.said.delete(name);
				// What belongs to a file follows it without being asked for.
				if (!commands.length && file === 'sketch.py') commands.push('sketch');
				if (!commands.length && file === 'attacks.py') commands.push('attacks');
			} else {
				if (!shelf.files[file]) throw new ToolError('NOT_FOUND', `${name} has no ${file} yet.`, file === 'attacks.py' ? 'run: "attacks" makes it.' : undefined);
				work.text.push(shelf.files[file]);
			}
		}
		// The first command sees to it that Blockbench shows what weapon.py says now.
		const model = async (full = !/\blive\s*=\s*(?!False)|\bfire\(|\bbolt\(|\bmist\(|\brays\(|\bstar\(/.test(shelf.files['weapon.py'] ?? '')) => {
			const shown = work.memory.shown.get(name);
			if (shelf.empty || (shown?.at === shelf.at && (shown.full || !full)) || !/^\s*[^#\n]*\b(blade|carve|plate|loft|turned|ring|rail|bar|box|facet|ball|sheet|ribbon|links)\(/m.test(shelf.files['weapon.py'])) return;
			const done = await step(work, { want: ['model'], full });
			if (done.said && shown?.at !== shelf.at) work.text.push(done.said);
			const before = work.memory.said.get(name);
			await place(work, done.model!, label ?? before?.label ?? (shown?.at === shelf.at ? 'Moving light' : 'Build the weapon'), over || !!before?.over, full);
			work.memory.said.delete(name);
		};
		const left = [...commands];
		try {
			if (file === 'weapon.py' && (text !== undefined || change?.length)) await model();
			for (const command of commands) {
				if (!/^(start|page|sketch)\b/.test(command)) await model(/^(film|game)\b/.test(command) || undefined);
				await run(work, command);
				left.shift();
			}
		} catch (error) {
			if (!(error instanceof Busy)) throw error;
			if (label || over) work.memory.said.set(name, { label, over });
			work.text.push(`Still at work after ${PATIENT} seconds. Nothing is lost: your file is saved, and it goes on by itself.`);
			return { text: work.text.join('\n\n'), whole: true, quiet: true, images: work.images, next: `Call again with name and run: "${left.join('; ') || 'wait'}", without file. That call gets the result.` };
		}
		if (file && !commands.length && !work.text.length) work.text.push('Built. Look at it with run: "look".');
		return { text: work.text.join('\n\n'), whole: true, quiet: true, images: work.images, next: work.next };
	},
});

function write(shelf: Shelf, file: FileName, text: string | undefined, change: { old: string; new: string }[] | undefined): void {
	let whole = text ?? shelf.files[file];
	if (whole === undefined) throw new ToolError('NOT_FOUND', `There is no ${file} yet.`, 'Send it whole, as text.');
	for (const [i, { old, new: now }] of (change ?? []).entries()) {
		const found = whole.split(old).length - 1;
		if (found !== 1) throw new ToolError('BAD_INPUT', `Change ${i + 1}: its old text stands ${found} times in ${file}, it has to be exactly once. Nothing was changed.`, found ? 'Take a longer piece.' : `Read ${file} with file alone if you are not sure what it says.`);
		whole = whole.replace(old, () => now);
	}
	shelf.put({ [file]: whole });
}

export default defineFeature({ id: 'weapon', tools: [weapon] });
