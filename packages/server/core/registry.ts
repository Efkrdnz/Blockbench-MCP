import type { ServerFeature, ToolDefinition } from './api.ts';

export interface Registry {
	features: ServerFeature[];
	tools: Map<string, ToolDefinition>;
}

/** Fails loudly at start-up: a clash between two features must never depend on load order. */
export function buildRegistry(features: readonly ServerFeature[], config: { script: boolean }): Registry {
	const ids = new Set<string>();
	const tools = new Map<string, ToolDefinition>();
	for (const feature of features) {
		if (ids.has(feature.id)) throw new Error(`Two features are called "${feature.id}"`);
		ids.add(feature.id);
		for (const tool of feature.tools) {
			if (!/^bb_[a-z]+$/.test(tool.name)) throw new Error(`Tool name "${tool.name}" must look like bb_word`);
			if (tools.has(tool.name)) throw new Error(`Two features define ${tool.name}`);
			for (const reserved of ['project', 'rev']) {
				if (tool.scope === 'project' && reserved in tool.input) throw new Error(`${tool.name} declares "${reserved}", which is added automatically`);
			}
			if (!tool.enabled || tool.enabled(config)) tools.set(tool.name, tool);
		}
	}
	return { features: [...features], tools };
}
