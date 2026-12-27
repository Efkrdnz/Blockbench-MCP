import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT } from '@bbmcp/contract';
import * as payload from 'virtual:payload';
import { loadToken } from '../../server/core/config.ts';
import { findBlockbench, installPlugin, isRunning, start } from './blockbench.ts';
import { addToClaude, addToCodex, checkClaude, checkCodex, NAME, removeFromClients, type ClientState } from './clients.ts';
import { probe } from './probe.ts';
import { sleep } from './run.ts';
import { bake, removeProgram, setupOf, writeProgram } from './setup.ts';

const HELP = `Blockbench MCP ${__VERSION__}

  install      put the server and the Blockbench plugin on this computer (also updates and repairs)
  doctor       check an installation and say what to do
  uninstall    take everything out again

  --yes            do not ask before starting
  --no-geckolib    leave the GeckoLib plugin alone
  --no-start       do not open Blockbench at the end`;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const { env } = process;
const setup = setupOf(env, env.BBMCP_PORT ? Number(env.BBMCP_PORT) : DEFAULT_PORT);
const say = (text = '') => console.log(text);
const good = (text: string) => say(`  OK    ${text}`);
const note = (text: string) => say(`  !     ${text}`);
let failed = false;
const bad = (text: string, fix: string) => {
	failed = true;
	say(`  X     ${text}\n        -> ${fix}`);
};

async function ask(question: string): Promise<string> {
	if (flag('yes') || !process.stdin.isTTY) return '';
	const reader = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await reader.question(question);
	reader.close();
	return answer.trim();
}

async function install(): Promise<void> {
	say(`Blockbench MCP ${__VERSION__}\n`);
	say(`This will
  - copy the program to ${setup.app}
  - add its plugin${flag('no-geckolib') ? '' : ', and the GeckoLib plugin if it is missing,'} to Blockbench, which opens and closes once for that
  - add "${NAME}" to Claude Code and Codex, whichever you have
It runs on this computer only and opens nothing to the network.\n`);
	await ask('Press Enter to start, or close this window. ');

	let binary = findBlockbench(env);
	while (!binary && process.stdin.isTTY && !flag('yes')) {
		const path = (await ask('\nBlockbench was not found. Drag Blockbench.exe into this window and press Enter: ')).replace(/^"|"$/g, '');
		if (!path) break;
		if (existsSync(path)) binary = path;
	}
	if (!binary) return bad('Blockbench was not found.', 'Install it from https://www.blockbench.net/downloads and run this again.');

	const open = isRunning(binary, env);
	const fresh = !existsSync(setup.plugin);
	const same = !fresh && readFileSync(setup.plugin, 'utf8') === bake(payload.plugin, loadToken(setup.home), setup.port);
	writeProgram(setup, payload, fileURLToPath(import.meta.url));
	good(`Program copied to ${setup.app}`);

	// An open Blockbench that already answers has the plugin. No need to disturb the user's work.
	if (open && !fresh && (await probe(setup, env, 4000)).connected) {
		good('Blockbench is open and connected');
		if (!same) note('The plugin was updated: Blockbench uses it from its next start.');
	} else {
		if (open) {
			say('\n  Blockbench is open. Save your work and close it: this goes on by itself.\n');
			const end = Date.now() + 30 * 60_000;
			while (isRunning(binary, env)) {
				if (Date.now() > end || flag('yes')) return bad('Blockbench is still open.', 'Close it and run this again.');
				await sleep(1000);
			}
		}
		say('  ...   Blockbench opens for a moment, please do not touch it');
		const done = await installPlugin(binary, setup.plugin, env, { geckolib: !flag('no-geckolib') });
		if (done.old) return bad(`Blockbench ${done.version} is too old for the plugin.`, 'Update Blockbench to 5.2 or newer and run this again.');
		good(`Plugin added to Blockbench ${done.version}`);
		if (done.geckolib === 'added') good('GeckoLib plugin added');
		else if (done.geckolib !== 'skipped' && done.geckolib !== 'already there') note(`The GeckoLib plugin is not there yet: ${done.geckolib}. In Blockbench: File > Plugins, search for GeckoLib. Only needed for GeckoLib models.`);
	}

	const clients = [addToClaude(setup, env), addToCodex(setup, env)].filter((state): state is ClientState => !!state);
	report(clients);

	if (flag('no-start')) return finish(clients);
	if (!isRunning(binary, env)) start(binary, env);
	await checkConnection(45_000);
	finish(clients);
}
function finish(clients: ClientState[]): void {
	if (failed) return say('\nNot finished: see the lines marked X.');
	const restart = clients.some(({ state }) => state === 'added') ? 'Close and reopen it if it is running now. ' : '';
	say(`\nDone. ${restart}Start your AI program in the folder of your mod and ask, for example:\n  "Look at what is open in Blockbench"`);
}

function report(clients: ClientState[]): void {
	if (!clients.length) {
		note(`Neither Claude Code nor Codex was found. Any other MCP program can use this command:\n        "${setup.node}" "${setup.server}"`);
	}
	for (const { client, state, note: more } of clients) {
		if (state === 'added') good(`${client}: added`);
		else if (state === 'already there') good(`${client}: set up`);
		else if (state === 'missing') bad(`${client} does not know the server.`, 'Run the installer again.');
		else bad(`${client} could not be set up.`, more ?? 'Run the installer again.');
		if (more && state !== 'failed') note(more);
	}
}
async function checkConnection(patience: number): Promise<void> {
	const { tools, connected, text } = await probe(setup, env, patience);
	if (!tools) return bad(`The server does not start: ${text}`, 'Run the installer again.');
	good(`Server starts, ${tools} tools`);
	if (connected) return good('Blockbench is connected');
	bad(`No connection to Blockbench: ${text.split('\n')[0]}`, /used by another program/.test(text)
		? `Another program uses port ${setup.port}. Set the environment variable BBMCP_PORT to another number and run the installer again.`
		: 'Open Blockbench. If it is open, look in File > Plugins for "Blockbench MCP", or run the installer again.');
}

async function doctor(): Promise<void> {
	say(`Blockbench MCP ${__VERSION__}: check\n`);
	const [major] = process.versions.node.split('.').map(Number);
	if (major >= 20) good(`Node ${process.versions.node}`);
	else bad(`Node ${process.versions.node} is too old.`, 'Install Node 20 or newer.');

	const binary = findBlockbench(env);
	if (binary) good(`Blockbench: ${binary}`);
	else bad('Blockbench was not found.', 'Install it from https://www.blockbench.net/downloads.');

	if (![setup.server, setup.plugin].every((file) => existsSync(file))) return bad(`Nothing is installed in ${setup.app}.`, 'Run the installer.');
	if (readFileSync(setup.server, 'utf8') !== payload.server) bad('The server is not the one that came with this version.', 'Run the installer again.');
	if (readFileSync(setup.plugin, 'utf8') !== bake(payload.plugin, loadToken(setup.home), setup.port)) bad('The plugin does not belong to this server.', 'Run the installer again.');
	else good('Server and plugin belong together');
	report([checkClaude(setup, env), checkCodex(setup, env)].filter((state): state is ClientState => !!state));
	await checkConnection(4000);
	say(failed ? '\nSee the lines marked X.' : '\nEverything works.');
}

async function uninstall(): Promise<void> {
	say(`This removes ${setup.app}, the plugin and "${NAME}" from Claude Code and Codex. Your models stay.`);
	await ask('Press Enter to remove it, or close this window. ');
	removed(removeFromClients(setup, env));
	const left = removeProgram(setup);
	good('Program and plugin removed. Blockbench drops the plugin from its list at its next start.');
	if (left.length) note(`In use right now, delete it later: ${left.join(', ')}`);
}
function removed(clients: ClientState[]): void {
	for (const { client, state, note: more } of clients) {
		if (state === 'removed') good(`${client}: removed`);
		else bad(`${client} still knows the server.`, more ?? '');
	}
}

try {
	const command = args.find((arg) => !arg.startsWith('--')) ?? 'install';
	if (flag('help')) say(HELP);
	else if (command === 'install') await install();
	else if (command === 'doctor') await doctor();
	else if (command === 'uninstall') await uninstall();
	else {
		say(HELP);
		failed = true;
	}
} catch (error) {
	bad((error as Error).message, 'Run it again. If it stays, send this text to the developer.');
}
process.exit(failed ? 1 : 0);
