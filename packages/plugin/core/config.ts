import { DEFAULT_PORT, PLUGIN_ID } from '@bbmcp/contract';

/** Replaced in a copy of the plugin by the installer, so that a fresh install is already paired. */
const BAKED = { token: '__BBMCP_TOKEN__', port: '__BBMCP_PORT__' };

export interface PluginConfig {
	port: number;
	token: string;
}

const PORT = `${PLUGIN_ID}_port`;
const TOKEN = `${PLUGIN_ID}_token`;
const SCRIPT = `${PLUGIN_ID}_script`;

export function installSettings(changed: () => void): () => void {
	const category = 'general';
	const made = [
		new Setting(PORT, { name: 'Blockbench MCP: port', description: 'Must match BBMCP_PORT of the server. Default 39741.', category, type: 'number', value: bakedPort(), min: 1, max: 65535, onChange: changed }),
		new Setting(TOKEN, { name: 'Blockbench MCP: pairing token', description: 'Content of the file .blockbench-mcp/token in your home folder. The installer fills it in.', category, type: 'password', value: '', onChange: changed }),
		new Setting(SCRIPT, { name: 'Blockbench MCP: allow scripts', description: 'Lets the AI run its own JavaScript inside Blockbench. Leave this off unless you need it.', category, type: 'toggle', value: false }),
	];
	return () => made.forEach((setting) => setting.delete());
}
const bakedPort = () => Number(BAKED.port) || DEFAULT_PORT;

export function readConfig(): PluginConfig {
	const token = String(settings[TOKEN]?.value ?? '').trim();
	return {
		port: Number(settings[PORT]?.value) || bakedPort(),
		token: token || (BAKED.token.startsWith('__') ? '' : BAKED.token),
	};
}
export const scriptsAllowed = () => settings[SCRIPT]?.value === true;
