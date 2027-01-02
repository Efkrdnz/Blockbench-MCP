import { ToolError, type Snapshot } from '@bbmcp/contract';
import { BBAnimation, createTexture, defineFeature, defineMethod, type ProjectState } from '../../core/api.ts';
import { hashText } from '../../core/snapshot.ts';
import { Room, type Answer } from './room.ts';
import { noteOf, type Begin, type Begun, type Done, type Note, type Place } from './wire.ts';

let room: Room | undefined;
/** Running or finished steps, until somebody has fetched them. */
const jobs = new Map<number, Answer | null>();
let next = 1;

/** Weapons built from a file by the weapon kit, see packages/kit. */
export default defineFeature({
	id: 'weapon',
	setup(core) {
		room = new Room(core.timers);
		return () => {
			room?.destroy();
			room = undefined;
			jobs.clear();
		};
	},
	methods: {
		/** Starts a step in Python and returns at once: it may take a while, and others want to work here too. */
		'weapon.begin': defineMethod<Begin, Begun>({
			mode: 'read',
			project: false,
			async run({ version, parts, ask, patience }) {
				if (!room!.has(version)) {
					if (!parts) return { need: true };
					await room!.open(version, parts);
				}
				const job = next++;
				jobs.set(job, null);
				void room!.ask(ask, patience).then((answer) => jobs.has(job) && jobs.set(job, answer));
				return { job };
			},
		}),
		'weapon.fetch': defineMethod<{ job: number }, Done>({
			mode: 'read',
			project: false,
			run({ job }, ctx) {
				const answer = jobs.get(job);
				if (answer === null) return { busy: true };
				if (!answer) throw new ToolError('NOT_FOUND', 'That step is not known here any more.', 'Blockbench was restarted. Call again.');
				jobs.delete(job);
				if (answer.problem) return { problem: answer.problem };
				const { pictures = [], game = {}, frames, ...rest } = answer.value as { pictures?: Uint8Array[]; game?: Record<string, Uint8Array>; frames?: Uint8Array };
				const labels: string[] = [];
				const attach = (label: string, mime: string, data: Uint8Array) => {
					labels.push(label);
					ctx.attach({ mime, data });
				};
				for (const picture of pictures) attach('picture', 'image/png', picture);
				for (const [name, data] of Object.entries(game)) attach(name, 'application/octet-stream', data);
				if (frames) attach('frames', 'application/octet-stream', frames);
				return { answer: rest as unknown as Done['answer'], labels };
			},
		}),

		/** The model takes the place of the one in the project, as one undo step. */
		'weapon.place': defineMethod<Place, { changed?: string[] }>({
			mode: 'write',
			project: true,
			async run({ label, content, note, over }, ctx) {
				const model = JSON.parse(content) as Model, snapshot = ctx.snapshot(), before = noteOf(snapshot.meta);
				if (before && !over) {
					const changed = touched(ctx.state, before, snapshot);
					if (changed) return { changed };
				}
				const pictures = await Promise.all(model.textures.map(({ source }) => decode(source)));
				const fresh = !snapshot.cubes.length;
				ctx.transact({ label, textures: 'all', animations: 'all' }, () => {
					for (const clip of BBAnimation.all.slice()) if (!model.animations.some(({ name }) => name === clip.name)) clip.remove(false);
					for (const node of Outliner.root.slice()) node.remove(false);
					for (const texture of Texture.all.slice()) texture.remove(true);
					ctx.project.texture_width = model.resolution.width;
					ctx.project.texture_height = model.resolution.height;
					// A new id each time: undo would take a new texture with the old id for the old one.
					const textures = model.textures.map(({ uuid: _uuid, name, source: _source, width: _w, height: _h, ...settings }, i) => {
						const { width, height, data } = pictures[i], texture = createTexture({ name, width, height, pixels: data, renderMode: settings.render_mode as 'default' });
						texture.extend(settings);
						return texture;
					});
					const nodes = new Map<string, BB.Node>();
					for (const { children: _children, ...data } of model.groups) nodes.set(data.uuid, new Group(data, data.uuid));
					for (const data of model.elements) nodes.set(data.uuid, new Cube(data, data.uuid));
					const hang = (branch: Branch, parent: BB.Group | 'root') => {
						const node = nodes.get(typeof branch === 'string' ? branch : branch.uuid)!;
						node.addTo(parent).init();
						if (typeof branch === 'string') return;
						(node as any).isOpen = parent === 'root';
						for (const child of branch.children) hang(child, node as BB.Group);
					};
					for (const branch of model.outliner) hang(branch, 'root');
					for (const data of model.elements) {
						const cube = nodes.get(data.uuid) as BB.Cube;
						for (const [side, face] of Object.entries(data.faces) as [keyof BB.Cube['faces'], { texture: number | null }][]) cube.faces[side].texture = face.texture === null ? null : textures[face.texture].uuid;
					}
					for (const { uuid: _uuid, ...data } of model.animations) {
						// The clip itself stays: undo brings a removed one back under another name, because its name is still taken then.
						const clip = BBAnimation.all.find(({ name }) => name === data.name);
						for (const id of Object.keys(clip?.animators ?? {})) delete clip!.animators[id];
						if (clip) clip.extend(data);
						else new BBAnimation(data).add(false);
					}
				});
				const now: Note = { ...note, form: form(ctx.snapshot()) };
				ctx.setMeta({ ext: { ...ctx.snapshot().meta.ext, weapon: now as never } }, label);
				built.set(ctx.project, ctx.state.rev);
				if (fresh) face(snapshot.project.uuid);
				(window as any).TextureAnimator?.updateButton?.();
				return {};
			},
		}),

		/** What the model was built from, and whether it still looks like that. */
		'weapon.note': defineMethod<object, { note?: Note; same?: boolean }>({
			mode: 'read',
			project: true,
			run(_params, ctx) {
				const snapshot = ctx.snapshot(), note = noteOf(snapshot.meta);
				return note ? { note, same: note.form === form(snapshot) } : {};
			},
		}),
	},
});

type Branch = string | { uuid: string; children: Branch[] };
interface Model {
	resolution: { width: number; height: number };
	textures: ({ uuid: string; name: string; source: string; width: number; height: number } & Record<string, unknown>)[];
	groups: ({ uuid: string; children?: unknown } & Record<string, unknown>)[];
	elements: ({ uuid: string; faces: Record<string, { texture: number | null }> } & Record<string, unknown>)[];
	outliner: Branch[];
	animations: ({ uuid: string } & Record<string, unknown>)[];
}

/** Everything a person could change on purpose, without what Blockbench notes by itself. */
function form({ bones, cubes, textures, animations }: Snapshot): string {
	return hashText(JSON.stringify([
		bones.map(({ name, parent, pivot, rotation }) => [name, parent, pivot, rotation]),
		cubes.map(({ name, parent, from, to, origin, rotation, inflate, faces }) => [name, parent, from, to, origin, rotation, inflate, faces]),
		textures.map(({ name, hash, frameTime }) => [name, hash, frameTime]),
		animations.map(({ name, length, loop, tracks }) => [name, length, loop, tracks]),
	]));
}
/** What was done to it since it was built, in the words of the history. */
function touched({ project, entries }: ProjectState, note: Note, snapshot: Snapshot): string[] | undefined {
	if (note.form === form(snapshot)) return undefined;
	const since = built.get(project) ?? Infinity;
	return [...new Set(entries.filter((entry) => entry.rev > since).map((entry) => entry.label))].slice(-5);
}
/** Revision in which the model was last built, for this run of Blockbench. */
const built = new WeakMap<object, number>();

/** Pixels of a PNG in a data address. */
async function decode(source: string): Promise<ImageData> {
	const bitmap = await createImageBitmap(await (await fetch(source)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), pen = canvas.getContext('2d', { willReadFrequently: true })!;
	pen.drawImage(bitmap, 0, 0);
	return pen.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** A weapon is many blocks long. The first time the user should see all of it, from its drawn side. */
function face(uuid: string): void {
	const view = (window as any).Preview?.selected;
	if (!view || (Project as BB.Project)?.uuid !== uuid) return;
	const box = new (window as any).THREE.Box3();
	for (const cube of Cube.all) if (cube.mesh) box.expandByObject(cube.mesh);
	if (box.isEmpty()) return;
	const { THREE } = window as any, centre = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
	const far = (Math.max(size.y, size.x) / 2 / Math.tan(((view.camera.fov ?? 45) * Math.PI) / 360)) * 1.25;
	view.controls.target.copy(centre);
	view.camera.position.set(centre.x - far * 0.3, centre.y + far * 0.12, centre.z - far);
	view.camera.zoom = 1;
	view.camera.updateProjectionMatrix();
	view.controls.update();
}
