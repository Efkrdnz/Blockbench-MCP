import { emptyMeta, type ProjectMeta } from '@bbmcp/contract';

/**
 * Our data lives in the project as an extra property, so it is saved inside the .bbmodel. Without the plugin installed,
 * Blockbench keeps the unknown field untouched.
 */
export function installMeta(): () => void {
	const property = new Property(ModelProject, 'object', 'bbmcp', { exposed: false, default: () => undefined });
	return () => property.delete();
}

export function readMeta(project: BB.Project): ProjectMeta {
	const stored = project.bbmcp;
	if (!stored || typeof stored !== 'object' || stored.v !== 1) return emptyMeta();
	return structuredClone(stored);
}
export function writeMeta(project: BB.Project, meta: ProjectMeta): void {
	const out = structuredClone(meta) as unknown as Record<string, unknown>;
	for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
	project.bbmcp = out;
	project.saved = false;
}
