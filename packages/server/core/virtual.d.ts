declare module 'virtual:server-features' {
	const features: import('./api.ts').ServerFeature[];
	export default features;
}
