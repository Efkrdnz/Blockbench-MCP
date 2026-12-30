import type { Core } from '../../core/api.ts';

declare const BARS: any;

/** The GeckoLib plugin's own spelling. Until 0.1.0 we wrote them in capitals, which it takes for no type at all. */
const KINDS = ['Entity', 'Block', 'Item', 'Armor', 'Object'];
const spelled = (type: unknown) => KINDS.find((kind) => kind.toUpperCase() === type) ?? type;

/**
 * How an item is held lives in `Project.display_settings`, but Blockbench saves, reads and shows it only while
 * `Format.display_mode` is on. The GeckoLib plugin turns that on for items when a tab is selected or a file is read, not
 * when a project becomes an item, and only for the exact word "Item". Without this the values are lost on saving.
 */
export function keepHeld(core: Core): () => void {
	const sync = () => {
		for (const project of ModelProject.all as BB.Project[]) {
			if (project.geckolib_model_type) project.geckolib_model_type = spelled(project.geckolib_model_type);
		}
		const project = Project as BB.Project | 0;
		if (!project || Format.id !== 'geckolib_model' || project.geckolib_model_type !== 'Item' || Format.display_mode) return;
		Format.display_mode = true;
		project.parent = 'builtin/entity';
		BARS.updateConditions();
	};
	// Comes before the GeckoLib plugin reads the type from the same object.
	const loading = ({ model }: { model?: Record<string, unknown> }) => {
		if (model?.geckolib_model_type) model.geckolib_model_type = spelled(model.geckolib_model_type);
	};
	// With display values Blockbench raises the file to a version that GeckoLib in the game refuses, although the plugin
	// has already taken the values out again.
	const compiled = ({ model }: { model: Record<string, unknown> }) => {
		if (Format.id === 'geckolib_model' && model.format_version === '1.21.110') model.format_version = Group.all.some((group) => (group as any).bedrock_binding) ? '1.16.0' : '1.12.0';
	};
	Blockbench.on('load_project', loading);
	Codecs.bedrock.on('compile', compiled);
	const off = core.on('call', sync);
	sync();
	return () => {
		off();
		Blockbench.removeListener('load_project', loading);
		Codecs.bedrock.removeListener('compile', compiled);
	};
}
