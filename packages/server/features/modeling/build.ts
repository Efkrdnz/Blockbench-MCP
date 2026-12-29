import { FACES, parseRef, ToolError, type FaceName, type Snapshot, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import type { Change } from '../../../plugin/features/modeling/wire.ts';
import { planChain, type ChainPlan } from './chain.ts';
import { Draft, type DraftBone, type DraftCube, type DraftNode } from './draft.ts';
import { apart, findJoint, pickSupport, type Joint, type JointHint, type Part } from './joints.ts';
import { mirrorPart, sideOf, twinOf } from './mirror.ts';
import { isCore, plainName, sided } from './names.ts';
import { boneAngles, checkBounds, cubeAngles, limitsOf, nearly, onGrid, Snaps, wholeSize, type Limits } from './snap.ts';
import { spreadChains, spreadCubes, trimNames, trimPiece } from './rows.ts';
import type { BuildInput } from './schema.ts';
import { add, centreOf, map3, round, same, SIDE, sizeOf, subtract, tidy, TOUCH } from './space.ts';

export interface Plan {
	change: Change;
	snaps: Snaps;
	lines: string[];
	/** Worth saying once per project, not every time. */
	once: string[];
}

export function planBuild(snapshot: Snapshot, asked: BuildInput): Plan {
	try {
		return plan(snapshot, asked);
	} catch (error) {
		// The other side is made last, so nothing in the same call can hang on it.
		const twins = [...asked.bones, ...asked.cubes].some(({ mirror }) => mirror) ? [...asked.bones, ...asked.cubes].map(({ name }) => sided(name).twin) : [];
		const twin = error instanceof ToolError && error.code === 'NOT_FOUND' && twins.find((name) => error.message.includes(`"${name}"`));
		if (!twin) throw error;
		throw new ToolError('NOT_FOUND', `${twin} does not exist yet: \`mirror\` makes it at the end of this call.`, `Make what belongs only to ${twin} in a second call. What both sides have goes into the one you mirror.`);
	}
}
function plan(snapshot: Snapshot, asked: BuildInput): Plan {
	const draft = new Draft(snapshot);
	const limits = limitsOf(snapshot);
	const snaps = new Snaps();
	const lines: string[] = [];
	const { exact, replace } = asked;
	if (!asked.bones.length && !asked.cubes.length && !asked.chain.length && !asked.trim.length) throw new ToolError('BAD_INPUT', 'Nothing to build: bones, cubes, chain and trim are empty.');
	const named = exact ? asked : plainNames(asked, snaps);
	const { cubes: rows, aside, swung } = spreadCubes(named.cubes);
	const input = { ...named, cubes: rows, chain: spreadChains(named.chain) };
	const chains = input.chain.map((item) => planChain(item, limits, snapshot.project.eulerOrder, snaps));
	const bones = [...input.bones, ...chains.flatMap((chain) => chain.bones)], cubes = inOrder([...input.cubes, ...chains.flatMap((chain) => chain.cubes)]);
	/** Worked out here, so nothing about it may be rounded. */
	const worked = new Set<object>(chains.flatMap((chain) => [...chain.bones, ...chain.cubes]));
	// The copies of a row have the same to say as the first one.
	const row = (name: string) => named.chain.find((item) => item.repeat && name.startsWith(`${item.name}_`) && !input.chain.some((own) => own === item))?.name ?? name;
	const speaking = chains.filter((_chain, i) => input.chain.findIndex(({ name }) => row(name) === row(input.chain[i].name)) === i);
	lines.push(...speaking.flatMap((chain) => chain.lines));

	// 1. bones, still without joints
	const places: { node: DraftNode; index: number }[] = [];
	const built: DraftBone[] = [];
	const joints: { bone: DraftBone; hint: JointHint }[] = [];
	const mirrors: (DraftBone | DraftCube)[] = [];
	for (const item of bones) {
		if (built.some((bone) => bone.name === item.name)) throw new ToolError('BAD_INPUT', `Two bones are called "${item.name}".`, 'Every bone needs its own name.');
		const old = draft.taken('bone', item.name) as DraftBone | undefined;
		if (old && !replace) throw new ToolError('BAD_INPUT', `There already is a bone ${draft.ref(old)}.`, 'To add cubes put its handle in `bone`. To rebuild it pass replace: true. To change it use bb_edit.');
		const parent = parentFor(draft, item.parent, old);
		const bone = old ?? draft.insert(draft.newBone({ name: item.name, parent }));
		if (old && old.parent !== parent) draft.place(old, parent);
		if (item.rotation || old) {
			const asked = item.rotation ?? ([0, 0, 0] as Vec3);
			bone.rotation = snaps.vector(draft.ref(bone), 'rotation', asked, boneAngles(item.name, asked, limits, exact || worked.has(item)));
		}
		if (item.visible !== undefined) bone.visible = item.visible;
		if (item.export !== undefined) bone.export = item.export;
		if (item.pivot) bone.pivot = tidy(item.pivot);
		if (!item.pivot || item.joint) joints.push({ bone, hint: item.joint ?? 'auto' });
		if (item.mirror) mirrors.push(bone);
		if (item.index !== undefined) places.push({ node: bone, index: item.index });
		built.push(bone);
	}

	// 2. cubes
	const listed = new Set<string>(), unknown = new Map<string, string[]>();
	// A border is measured on the cube it belongs to, so it comes when that one stands.
	const borders = input.trim.flatMap((item) => trimNames(item).map((_name, i) => () => trimPiece(draft, item, i)));
	for (const next of [...cubes.map((item) => () => item), ...borders]) {
		const item = next(), given = exact || worked.has(item) || !cubes.includes(item);
		const old = draft.taken('cube', item.name) as DraftCube | undefined;
		if (old && (listed.has(old.uuid) || !replace) && !exact) {
			throw new ToolError('BAD_INPUT', `There already is a cube ${draft.ref(old)}.`, listed.has(old.uuid) ? 'Every cube needs its own name.' : 'Change it with bb_edit, or rebuild it with replace: true.');
		}
		const reuse = replace ? candidate(draft, item, listed, exact) : undefined;
		const parent = parentFor(draft, item.bone, reuse);
		const placed = placeCube(draft, item, snaps, given, !limits.angles), { size } = placed, from = add(swung.get(item)?.(placed.from) ?? placed.from, aside.get(item) ?? [0, 0, 0]);
		const to = tidy(add(from, size));
		const cube = reuse ?? draft.insert(draft.newCube({ name: item.name, parent, from, to }));
		if (reuse) {
			const before = sizeOf(reuse);
			Object.assign(reuse, { from, to });
			if (reuse.parent !== parent) draft.place(reuse, parent);
			keepDensity(reuse, before);
		}
		const ref = draft.ref(cube);
		const asked = item.rotation ?? ([0, 0, 0] as Vec3);
		cube.rotation = snaps.vector(ref, 'rotation', asked, cubeAngles(item.name, asked, limits, given));
		cube.origin = item.pivot ? tidy(item.pivot) : tidy(centreOf(cube));
		cube.inflate = item.inflate ?? 0;
		if (item.box_uv !== undefined) cube.boxUv = item.box_uv;
		if (item.uv) cube.uvOffset = item.uv;
		if (item.mirror_uv !== undefined) cube.mirrorUv = item.mirror_uv;
		if (item.shade !== undefined) cube.shade = item.shade;
		if (item.visible !== undefined) cube.visible = item.visible;
		if (item.export !== undefined) cube.export = item.export;
		if (!reuse) firstFaces(draft, cube);
		if (item.faces) for (const name of readFaces(draft, cube, item.faces, exact)) unknown.set(name, [...(unknown.get(name) ?? []), item.name]);
		checkBounds(item.name, from, to, limits);
		listed.add(cube.uuid);
		if (item.index !== undefined) places.push({ node: cube, index: item.index });
		if (item.mirror) mirrors.push(cube);
	}
	for (const [name, parts] of unknown) lines.push(`No texture is called "${name}"${snapshot.textures.length ? `, there is ${snapshot.textures.map((t) => t.name).join(', ')}` : ''}. ${[...new Set(parts)].join(', ')} kept what they had.`);
	if (replace) {
		// The other side is made again further down. Its cubes stay, so that they keep their place on the texture.
		const twins = new Set(mirrors.flatMap((node) => sided(node.name).twin ?? []));
		const families = [...input.chain, ...named.chain.filter((item) => item.repeat), ...named.cubes.filter((item) => item.repeat), ...input.trim], now = new Set([...bones, ...cubes, ...input.trim.flatMap((item) => trimNames(item).map((name) => ({ name })))].map(({ name }) => name));
		for (const { name, mirror } of families) for (const own of mirror ? [name, sided(name).twin ?? name] : [name]) dropOldRow(draft, own, own === name ? now : new Set([...now].map((part) => sided(part).twin ?? '')));
		for (const bone of built) for (const child of draft.childrenOf(bone.uuid)) if (child.kind === 'cube' && !listed.has(child.uuid) && !twins.has(child.name)) draft.remove(child);
	}

	lines.push(...chains.flatMap(({ roots }) => peeking(draft, roots)));

	// 3. joints, now that every shape is known
	lines.push(...settleJoints(draft, joints));

	// 4. the other side
	lines.push(...sideMistakes(draft, limits, [...built, ...draft.cubes.filter((cube) => listed.has(cube.uuid))]));
	for (const part of mirrors) {
		if (mirrors.some((outer) => outer !== part && draft.inside(part, outer.uuid))) continue;
		const { overlap, kept } = mirrorPart(draft, part, { snaps, mayRename: true });
		if (kept.length) lines.push(`Still there on the other side, without a counterpart: ${kept.join(', ')}.`);
		if (overlap.length) lines.push(`${overlap.join(', ')} reaches across the middle and overlaps its twin.`);
	}

	for (const { node, index } of places.sort((a, b) => a.index - b.index)) draft.place(node, node.parent, index);
	const folders = bones.length && !limits.bones ? ['Bones are only folders in this format: they group cubes in the outliner and never turn.'] : [];
	const change = draft.change(input.label);
	if (replace) lines.push(...rebuilt(draft, change));
	return { change, snaps, lines, once: [...folders, ...outerFaces(draft), ...speaking.flatMap(({ hints }) => hints)] };
}

/** As listed, except that a cube waits for the one it stands on, which may be part of a chain. */
function inOrder(cubes: BuildInput['cubes']): BuildInput['cubes'] {
	const waiting = [...cubes], out: BuildInput['cubes'] = [];
	while (waiting.length) {
		const names = new Set(waiting.map(({ name }) => name)), next = waiting.findIndex(({ name, on }) => !on || on.cube === name || !names.has(on.cube));
		out.push(...waiting.splice(Math.max(0, next), 1));
	}
	return out;
}
/** Names as Java and the outliner like them, wherever this call mentions them. */
function plainNames(input: BuildInput, snaps: Snaps): BuildInput {
	const plain = new Map<string, string>();
	const rename = <T extends { name: string }>(kind: 'bone' | 'cube') => (item: T): T => {
		const name = plainName(kind, item.name, snaps);
		plain.set(item.name, name);
		return { ...item, name };
	};
	const out = { ...input, bones: input.bones.map(rename('bone')), cubes: input.cubes.map(rename('cube')), chain: input.chain.map(rename('cube')), trim: input.trim.map(rename('cube')) };
	const known = <T extends string | null | undefined>(ref: T) => (ref && plain.has(ref) ? (plain.get(ref) as T) : ref);
	for (const item of out.bones) item.parent = known(item.parent);
	for (const item of [...out.cubes, ...out.chain, ...out.trim]) item.bone = known(item.bone);
	for (const item of out.cubes) if (item.on) item.on = { ...item.on, cube: known(item.on.cube) };
	for (const item of out.trim) item.cube = known(item.cube);
	return out;
}
/** A chain or a row that is built again with fewer cubes, or as a blade, loses the rest. */
function dropOldRow(draft: Draft, name: string, now: Set<string>): void {
	const own = new RegExp(`^${name.replace(/[^\w]/g, '\\$&')}(_((edge|tip)_)?\\d+)+$`);
	for (const node of [...draft.nodes.values()]) if (own.test(node.name) && !now.has(node.name) && !node.fresh && draft.nodes.has(node.uuid)) draft.remove(node);
}
/** The list of single changes is long and may be cut. This says that nothing got lost. */
function rebuilt(draft: Draft, change: Change): string[] {
	const name = (uuid: string) => draft.nodes.get(uuid)?.name ?? draft.original(uuid)!.name;
	const list = (uuids: string[]) => `${uuids.length} (${uuids.slice(0, 12).map(name).join(', ')}${uuids.length > 12 ? ` and ${uuids.length - 12} more` : ''})`;
	const kept = change.update.map(({ uuid }) => uuid), made = change.create.map(({ uuid }) => uuid);
	if (!kept.length && !change.remove.length) return [];
	return [`Rebuilt in place: ${kept.length ? list(kept) : 'nothing'}. New: ${made.length ? list(made) : 'none'}. Removed, because this call does not list them: ${change.remove.length ? list(change.remove) : 'none'}.`];
}
/** The root of a chain sits in something. Where that is a little too narrow, its end shows on the outside. */
function peeking(draft: Draft, roots: ChainPlan['roots']): string[] {
	for (const { name, corners } of roots) {
		const root = draft.taken('cube', name)!;
		for (const holder of draft.cubes) {
			if (holder.parent !== root.parent || holder.rotation.some((v) => v !== 0) || roots.some((other) => other.name === holder.name)) continue;
			const off = corners.map((corner) => Math.max(...map3((i) => Math.max(holder.from[i] - corner[i], corner[i] - holder.to[i])))), most = Math.max(...off);
			if (off.some((v) => v < -TOUCH) && most > TOUCH && most < 1) return [`The root of ${name} is not quite inside ${holder.name}: a corner stands ${round(most, 0.1)} px out of it. Move \`at\` or make ${holder.name} bigger.`];
		}
	}
	return [];
}

/** Which face of a left part looks outwards is mixed up again and again while painting. */
export function outerFaces(draft: Draft): string[] {
	const side = (node: DraftCube) => (sideOf(draft, node) === 'left' ? 'west' : 'east');
	for (const cube of draft.cubes) {
		if (sided(cube.name).side !== 'left') continue;
		const twin = twinOf(draft, cube);
		if (twin?.kind === 'cube' && side(cube) !== side(twin)) return [`Outer faces: ${side(cube)} on left parts, ${side(twin)} on right parts. The other one looks inwards.`];
	}
	return [];
}

type CubeInput = BuildInput['cubes'][number];

/** Left out means: stay where you are, or the top level for something new. */
function parentFor(draft: Draft, asked: string | null | undefined, old: DraftNode | undefined): string | null {
	if (asked === undefined) return old?.parent ?? null;
	return asked === null ? null : draft.bone(asked).uuid;
}
/** The cube a rebuilt one takes over from. Exported specs may hold the same name in several bones. */
function candidate(draft: Draft, item: CubeInput, listed: Set<string>, exact: boolean): DraftCube | undefined {
	const hits = draft.cubes.filter((cube) => cube.name === item.name && !listed.has(cube.uuid));
	if (!item.bone) return hits[0];
	const { uuid } = draft.bone(item.bone);
	return hits.find((cube) => cube.parent === uuid) ?? (exact ? undefined : hits[0]);
}

/** Size first, then position: a side that had to be rounded keeps the middle of the cube where it was asked for. */
function placeCube(draft: Draft, item: CubeInput, snaps: Snaps, exact: boolean, free: boolean): { from: Vec3; size: Vec3 } {
	if (!item.from === !item.on) throw new ToolError('BAD_INPUT', `"${item.name}" needs either \`from\` or \`on\`.`);
	const place = free && item.rotation?.some((a) => a % 90 !== 0) ? nearly : onGrid;
	const known = draft.taken('cube', item.name);
	const ref = known ? draft.ref(known) : item.name;
	if (item.size.some((v) => v < 0)) wholeSize(item.name, item.size);
	const size = exact ? tidy(item.size) : snaps.vector(ref, 'size', item.size, wholeSize(item.name, item.size));
	let from: Vec3;
	if (item.on) {
		const base = draft.cube(item.on.cube);
		const { box } = draft.asPart(base);
		const { axis, sign } = SIDE[item.on.side];
		from = map3((i) => (box.min[i] + box.max[i] - size[i]) / 2);
		from[axis] = sign > 0 ? box.max[axis] : box.min[axis] - size[axis];
		from = add(from, item.on.shift ?? [0, 0, 0]);
		return { from: exact ? tidy(from) : place(from), size };
	}
	if (exact) return { from: tidy(item.from!), size };
	const centred = same(size, item.size) ? item.from! : subtract(add(item.from!, map3((i) => item.size[i] / 2)), map3((i) => size[i] / 2));
	return { from: snaps.vector(ref, 'from', item.from!, place(centred)), size };
}

/** One texture pixel per model pixel from the start, wearing what the neighbours wear. */
function firstFaces(draft: Draft, cube: DraftCube): void {
	// Formats with one texture assign it themselves.
	const texture = draft.snapshot.project.singleTexture ? undefined : (commonTexture(draft, cube) ?? false);
	const size = sizeOf(cube);
	for (const face of FACES) {
		cube.faces[face].uv = [0, 0, ...flat(size, face)] as Vec4;
		cube.faces[face].texture = texture;
	}
}
const flat = ([x, y, z]: Vec3, face: FaceName): Vec2 => (face === 'up' || face === 'down' ? [x, z] : face === 'east' || face === 'west' ? [z, y] : [x, y]);

function commonTexture(draft: Draft, cube: DraftCube): string | null {
	const count = new Map<string, number>();
	const siblings = draft.childrenOf(cube.parent).filter((n): n is DraftCube => n.kind === 'cube' && n !== cube && !n.fresh);
	for (const other of siblings.length ? siblings : draft.cubes) for (const { texture } of Object.values(other.faces)) if (texture) count.set(texture, (count.get(texture) ?? 0) + 1);
	return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? draft.snapshot.textures[0]?.uuid ?? null;
}

/**
 * A resized cube without box UV would stretch its picture. Faces that were one to one stay one to one: they show more
 * or less of the texture. Returns whether anything had to give.
 */
export function keepDensity(cube: DraftCube, before: Vec3): boolean {
	const now = sizeOf(cube);
	if (cube.boxUv || same(before, now)) return false;
	let changed = false;
	for (const face of FACES) {
		const data = cube.faces[face];
		const turned = data.rotation % 180 !== 0;
		const was = flat(before, face), will = flat(now, face);
		if (turned) (was.reverse(), will.reverse());
		const [x1, y1, x2, y2] = data.uv;
		if (Math.abs(Math.abs(x2 - x1) - was[0]) > 0.01 || Math.abs(Math.abs(y2 - y1) - was[1]) > 0.01) continue;
		if (same(was, will)) continue;
		// The lower corner stays, whichever way the face is flipped.
		const [left, top] = [Math.min(x1, x2), Math.min(y1, y2)];
		const [w, h] = will;
		data.uv = [x1 > x2 ? left + w : left, y1 > y2 ? top + h : top, x1 > x2 ? left : left + w, y1 > y2 ? top : top + h];
		changed = true;
	}
	return changed;
}

/** Returns the textures that do not exist. */
function readFaces(draft: Draft, cube: DraftCube, faces: NonNullable<CubeInput['faces']>, exact: boolean): string[] {
	const { project, textures } = draft.snapshot, missing: string[] = [];
	for (const face of FACES) {
		const data = faces[face];
		if (data === undefined) continue;
		const before = cube.faces[face].texture;
		if (data === false) {
			cube.faces[face].texture = null;
			continue;
		}
		// Left out it stays as it is. A spec says of every face what it wears, also that it wears nothing.
		let texture = cube.fresh && exact ? (project.singleTexture ? undefined : false) : before === null ? (project.singleTexture ? undefined : (commonTexture(draft, cube) ?? false)) : before;
		if (data.texture !== undefined) {
			const found = textureCalled(textures, data.texture);
			if (found) texture = found.uuid;
			else if (exact) missing.push(data.texture);
			else throw new ToolError('NOT_FOUND', `${cube.name} ${face}: no texture is called "${data.texture}".`, textures.length ? `There is ${textures.map((t) => t.ref).join(', ')}. Leave \`texture\` out to keep what the face wears.` : 'There is none yet. Leave `texture` out and make it with bb_texture.');
		}
		cube.faces[face] = { uv: data.uv, rotation: data.rotation ?? 0, texture, cullface: data.cullface ?? '', tint: data.tint ?? -1 };
	}
	return missing;
}
/** By handle, or by its name with or without .png as long as only one has it. */
function textureCalled(textures: Snapshot['textures'], asked: string): Snapshot['textures'][number] | undefined {
	const plain = (name: string) => name.toLowerCase().replace(/\.png$/, '');
	const known = textures.find((t) => t.ref === asked) ?? textures.find((t) => t.uuid.replace(/-/g, '').slice(0, 6) === parseRef(asked).id);
	if (known) return known;
	const hits = [(t: { name: string }) => t.name === asked, (t: { name: string }) => plain(t.name) === plain(asked)].map((test) => textures.filter(test)).find((list) => list.length) ?? [];
	if (hits.length > 1) throw new ToolError('AMBIGUOUS', `${hits.length} textures are called "${asked}".`, `Use a handle: ${hits.map((t) => t.ref).join(', ')}.`);
	return hits[0];
}

/** What a bone can hang on: the cubes of the nearest bone above it, or else something bigger it touches. */
export function supports(draft: Draft, bone: DraftBone): Part[] {
	return holder(draft, bone).parts;
}
/** `home`: the bone it really touches, when that is neither its parent nor further up. */
function holder(draft: Draft, bone: DraftBone): { parts: Part[]; home?: DraftBone } {
	const mine = draft.solids(bone).map(draft.asPart);
	const elsewhere = () => {
		const candidates = draft.cubes.filter((cube) => !draft.inside(cube, bone.uuid) && draft.comparable(cube, bone));
		const [part] = pickSupport(mine, candidates.map(draft.asPart));
		return { parts: part ? [part] : [], cube: candidates.find((cube) => cube.name === part?.name) };
	};
	for (let up = draft.parentOf(bone); up; up = draft.parentOf(up)) {
		const own = draft.childrenOf(up.uuid).filter((n) => n.kind === 'cube').map(draft.asPart);
		if (!own.length) continue;
		// A hair's breadth from its parent it still belongs there, whatever else it brushes against.
		if (!mine.length || apart(mine, own) <= 1) return { parts: own };
		const { parts, cube } = elsewhere();
		const home = cube && draft.parentOf(cube);
		return home ? { parts, ...(draft.inside(bone, home.uuid) ? {} : { home }) } : { parts: own };
	}
	return { parts: isCore(bone.name) || !mine.length ? [] : elsewhere().parts };
}
export function jointOf(draft: Draft, bone: DraftBone, hint: JointHint = 'auto'): (Joint & { home?: string }) | null {
	const own = draft.solids(bone);
	if (!own.length) return null;
	const { parts, home } = holder(draft, bone);
	return { ...findJoint(own.map(draft.asPart), parts, hint), ...(home ? { home: home.name } : {}) };
}
/** Parts that hang on another bone than their parent, one line per place. */
export function misplaced(draft: Draft, found: readonly { bone: DraftBone; home?: string }[]): string[] {
	const by = new Map<string, DraftBone[]>();
	for (const { bone, home } of found) if (home) by.set(home, [...(by.get(home) ?? []), bone]);
	return [...by].map(([home, bones]) => `${bones.map((b) => b.name).join(', ')} ${bones.length > 1 ? 'touch' : 'touches'} ${home}, not ${draft.parentOf(bones[0])!.name}, and would stay behind when ${home} moves. If that is not meant, bb_edit with parent: "${home}".`);
}

export function settleJoints(draft: Draft, wanted: readonly { bone: DraftBone; hint: JointHint }[]): string[] {
	const found = new Map<string, string[]>(), doubts: string[] = [], loose: string[] = [], homes: { bone: DraftBone; home?: string }[] = [];
	if (!draft.snapshot.project.boneRig) return [];
	for (const { bone, hint } of wanted) {
		const holds = !draft.childrenOf(bone.uuid).some((n) => n.kind === 'cube');
		const joint = holds && !bone.parent && hint === 'auto' ? null : jointOf(draft, bone, hint);
		if (!joint) {
			// A holder such as `root` stands on the ground, an empty one inside turns with its parent.
			bone.pivot = draft.parentOf(bone)?.pivot ?? [draft.plane, 0, draft.plane];
			continue;
		}
		bone.pivot = joint.pivot;
		homes.push({ bone, home: joint.home });
		if (joint.gap) loose.push(`${bone.name} does not touch ${joint.on}, ${joint.gap} px apart.`);
		else found.set(joint.why, [...(found.get(joint.why) ?? []), bone.name]);
		if (joint.doubt) doubts.push(`${bone.name}: ${joint.doubt}. If so, set joint, e.g. "back" or "front", with bb_edit.`);
	}
	return [...(found.size ? [`Pivots: ${[...found].map(([why, names]) => `${names.join(', ')} (${why})`).join('; ')}.`] : []), ...misplaced(draft, homes), ...doubts, ...loose];
}

/** The most common mix-up: the creature looks at you, so its left is on your right. */
function sideMistakes(draft: Draft, limits: Limits, nodes: readonly (DraftBone | DraftCube)[]): string[] {
	// In a picture of a weapon, left is where the picture has it.
	if (!limits.bones || /item/.test(draft.snapshot.meta.target ?? '')) return [];
	const wrong = nodes.filter((node) => {
		const { side } = sided(node.name), real = sideOf(draft, node);
		return side && real && side !== real;
	});
	const top = wrong.filter((node) => !wrong.some((outer) => outer !== node && draft.inside(node, outer.uuid)));
	if (!top.length) return [];
	return [`Sides look swapped: ${top.map((n) => `${n.name} is at ${sideOf(draft, n) === 'left' ? '-x' : '+x'}`).join(', ')}. The creature faces north, its own left is -x.`];
}
