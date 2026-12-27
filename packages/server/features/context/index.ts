import type { Snapshot } from '@bbmcp/contract';
import { defineFeature, defineTool } from '../../core/api.ts';

/** Thin first version, just enough for the end-to-end test. Session 1 replaces this folder. */
const context = defineTool({
	name: 'bb_context',
	title: 'Read the model',
	description: 'Outline of the model: bones and cubes as a tree with handles, sizes and positions, then textures and animations.',
	scope: 'project',
	effect: 'read',
	input: {},
	async run(_input, ctx) {
		return { text: outline(await ctx.snapshot()) };
	},
});

function outline(snapshot: Snapshot): string {
	const { project, meta, bones, cubes, others, textures, animations } = snapshot;
	const lines = [`${meta.target ?? project.format} · ${project.boxUv ? 'box UV' : 'per-face UV'} · UV space ${project.uvWidth}x${project.uvHeight} · ${bones.length} bones, ${cubes.length} cubes`];
	const visit = (parent: string | null, depth: number) => {
		const pad = '  '.repeat(depth);
		const children = [...bones, ...cubes, ...others].filter((node) => node.parent === parent).sort((a, b) => a.index - b.index);
		for (const node of children) {
			if (node.kind === 'bone') {
				lines.push(`${pad}${node.ref} pivot ${node.pivot}${node.rotation.some(Boolean) ? ` rot ${node.rotation}` : ''}`);
				visit(node.ref, depth + 1);
			} else if (node.kind === 'cube') {
				lines.push(`${pad}${node.ref} ${node.to.map((v, i) => v - node.from[i]).join('x')} at ${node.from}${node.rotation.some(Boolean) ? ` rot ${node.rotation}` : ''}`);
			} else lines.push(`${pad}${node.ref} (${node.type})`);
		}
	};
	visit(null, 0);
	for (const texture of textures) lines.push(`texture ${texture.ref} ${texture.width}x${texture.height}`);
	for (const animation of animations) lines.push(`animation ${animation.ref} ${animation.length} ticks, ${animation.loop}, ${animation.tracks.length} tracks`);
	return lines.join('\n');
}

export default defineFeature({ id: 'context', tools: [context] });
