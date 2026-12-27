declare module 'virtual:plugin-features' {
	const features: import('./api.ts').PluginFeature[];
	export default features;
}
