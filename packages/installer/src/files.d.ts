/** What the installer carries, put into the bundle by build.mjs. */
declare module 'virtual:payload' {
	export const server: string;
	export const plugin: string;
	export const skill: string;
	/** The extension for Claude Desktop, base64. */
	export const desktop: string;
}
declare const __VERSION__: string;
