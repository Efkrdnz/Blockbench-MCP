/** Bump the major number for any change that makes an older plugin or server unable to work with a newer one. */
export const CONTRACT_VERSION = '1.0.0';

export const DEFAULT_PORT = 39741;
export const PLUGIN_ID = 'blockbench_mcp';

export function sameMajor(a: string, b: string): boolean {
	return a.split('.')[0] === b.split('.')[0];
}
