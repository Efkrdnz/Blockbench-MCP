import { ToolError, type FaceName } from '@bbmcp/contract';
import { BBAnimation, defineFeature, defineMethod } from '../../core/api.ts';
import type { Applied, BoneFields, Change, CubeFields } from './wire.ts';

/**
 * This half only carries out. Everything that needs thinking (snapping, joints, mirroring, names) happens in the
 * server half, where it can be tested without Blockbench.
 */
export default defineFeature({
	id: 'modeling',
	methods: {
		'modeling.apply': defineMethod<Change, Applied>({
			mode: 'write',
			project: true,
			run(change, ctx) {
				const { epoch, rev } = ctx.snapshot();
				if (epoch !== change.basis.epoch || rev !== change.basis.rev) return { stale: true };

				const gone = new Set<string>();
				const collect = (node: BB.Node) => {
					gone.add(node.uuid);
					(node as BB.Group).children?.forEach(collect);
				};
				for (const uuid of change.remove) collect(live(uuid));
				// Removing a bone takes its tracks out of every animation.
				const animations = gone.size ? BBAnimation.all.filter((clip) => Object.keys(clip.animators).some((id) => gone.has(id))) : [];

				ctx.transact({ label: change.label, animations }, () => {
					for (const { uuid, parent, like, ...item } of change.create) {
						if (OutlinerNode.uuids[uuid]) throw new ToolError('INTERNAL', `The id ${uuid} is taken.`);
						const source = like ? live(like) : undefined;
						const node = item.kind === 'bone' ? new Group(leftovers(source, Group.properties), uuid) : new Cube(leftovers(source, Cube.properties), uuid);
						if (item.kind === 'bone') setBone(node as BB.Group, item.fields);
						else setCube(node as BB.Cube, item.fields);
						if (!source) node.color = markerOf(item.fields.name);
						node.addTo(parent ? (live(parent) as BB.Group) : 'root').init();
						// init() gives every face the default texture in formats that have only one.
						if (item.kind === 'cube') setFaces(node as BB.Cube, item.fields.faces);
					}
					for (const item of change.update) {
						if (item.kind === 'bone') setBone(live(item.uuid) as BB.Group, item.fields);
						else setCube(live(item.uuid) as BB.Cube, item.fields);
					}
					for (const { uuid, by } of change.shift) {
						const node = live(uuid);
						const at = Array.isArray(node.position) ? node.position : node.origin;
						if (!Array.isArray(at)) throw new ToolError('BAD_INPUT', `"${node.name}" (${node.type}) cannot be moved by this tool.`, 'Move the bone without it, or ask the user to move it.');
						by.forEach((v, i) => (at[i] += v));
					}
					for (const { parent, children } of change.order) {
						const to = parent ? (live(parent) as BB.Group) : 'root';
						for (const uuid of children) {
							const node = live(uuid);
							if (node.parent !== to) node.addTo(to);
						}
					}
					for (const uuid of change.remove) if (OutlinerNode.uuids[uuid]) live(uuid).remove(false);
					for (const { parent, children } of change.order) {
						const list = parent ? (live(parent) as BB.Group).children : Outliner.root;
						const rank = new Map(children.map((uuid, i) => [uuid, i]));
						list.sort((a, b) => (rank.get(a.uuid) ?? Infinity) - (rank.get(b.uuid) ?? Infinity));
					}
				});
				return { stale: false };
			},
		}),
	},
});

function live(uuid: string): BB.Node {
	const node = OutlinerNode.uuids[uuid];
	if (!node) throw new ToolError('NOT_FOUND', `A part of this plan (${uuid.slice(0, 6)}) does not exist any more.`, 'Call bb_context and plan again.');
	return node;
}

/** Settings of the original that a copy should keep and that our contract does not know, e.g. light emission or a marker colour. */
function leftovers(source: BB.Node | undefined, properties: Record<string, unknown>): object {
	if (!source) return {};
	const data: Record<string, unknown> = { color: source.color };
	for (const key of Object.keys(properties)) if (source[key] !== undefined) data[key] = structuredClone(source[key]);
	delete data.locked;
	return data;
}

/** Untextured cubes are drawn in their marker colour. Twins share one, so that a first shape is easier to read. */
function markerOf(name: string): number {
	let sum = 0;
	for (const letter of name.toLowerCase().replace(/left|right/, '')) sum = (sum * 31 + letter.charCodeAt(0)) % 9973;
	return sum % 8;
}

function setBone(bone: BB.Group, fields: Partial<BoneFields>): void {
	if (fields.name !== undefined) bone.name = fields.name;
	if (fields.pivot) bone.origin = [...fields.pivot];
	if (fields.rotation) bone.rotation = [...fields.rotation];
	if (fields.visible !== undefined) bone.visibility = fields.visible;
	if (fields.export !== undefined) bone.export = fields.export;
}
function setCube(cube: BB.Cube, fields: Partial<CubeFields>): void {
	if (fields.name !== undefined) cube.name = fields.name;
	if (fields.from) cube.from = [...fields.from];
	if (fields.to) cube.to = [...fields.to];
	if (fields.origin) cube.origin = [...fields.origin];
	if (fields.rotation) cube.rotation = [...fields.rotation];
	if (fields.inflate !== undefined) cube.inflate = fields.inflate;
	if (fields.boxUv !== undefined) cube.box_uv = fields.boxUv;
	if (fields.uvOffset) cube.uv_offset = [...fields.uvOffset];
	if (fields.mirrorUv !== undefined) cube.mirror_uv = fields.mirrorUv;
	if (fields.shade !== undefined) cube.shade = fields.shade;
	if (fields.visible !== undefined) cube.visibility = fields.visible;
	if (fields.export !== undefined) cube.export = fields.export;
	if (fields.faces) setFaces(cube, fields.faces);
}
function setFaces(cube: BB.Cube, faces: CubeFields['faces']): void {
	for (const [name, data] of Object.entries(faces)) {
		const face = cube.faces[name as FaceName];
		if (data.uv) face.uv = [...data.uv];
		if (data.texture !== undefined) face.texture = data.texture;
		if (data.rotation !== undefined) face.rotation = data.rotation;
		if (data.cullface !== undefined) face.cullface = data.cullface;
		if (data.tint !== undefined) face.tint = data.tint;
	}
}
