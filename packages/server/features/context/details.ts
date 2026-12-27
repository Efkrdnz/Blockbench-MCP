import {
	allItems, boneTransforms, cubeCorners, cubeTransform, FACES, IDENTITY, resolveRef, type Animation, type Bone, type Cube, type Key, type ModelItem, type OtherNode,
	type Snapshot, type Texture,
} from '@bbmcp/contract';
import { BONE_HEAD, flags, nodeLine, Tree, type Marks } from './outline.ts';
import { num, some, vec } from './text.ts';

/** Everything known about single parts, as lines that can be paged through. */
export function detailLines(snapshot: Snapshot, refs: readonly string[], marks: Marks): string[] {
	// Look all of them up first: one wrong handle refuses the call instead of answering half of it.
	const items = refs.map((ref) => resolveRef(allItems(snapshot) as (ModelItem & { name: string })[], ref, 'part'));
	return items.flatMap((item) => {
		switch (item.kind) {
			case 'bone': return boneLines(snapshot, item, marks);
			case 'cube': return cubeLines(snapshot, item, marks);
			case 'texture': return textureLines(snapshot, item, marks);
			case 'animation': return animationLines(item, marks);
			case 'other': return otherLines(item, marks);
		}
	});
}

const parentOf = (item: { parent: string | null }) => (item.parent ? ` in ${item.parent}` : ' at the top level');
const uvNote = (cube: Cube) => (cube.boxUv ? ` uv ${vec(cube.uvOffset)}` : '');

function movedBy(snapshot: Snapshot, bone: string): string {
	const moves = snapshot.animations.flatMap((animation) => {
		const own = animation.tracks.filter((track) => track.bone === bone);
		return own.length ? [`${animation.ref} (${own.map((track) => `${track.channel} ${track.keys.length} keys`).join(', ')})`] : [];
	});
	return moves.length ? `moved by ${some(moves, 8)}` : 'not animated';
}

function boneLines(snapshot: Snapshot, bone: Bone, marks: Marks): string[] {
	const head = [`bone ${nodeLine(bone, marks)}${parentOf(bone)}`, `  ${movedBy(snapshot, bone.ref)}`];
	if (head.length !== BONE_HEAD) throw new Error('BONE_HEAD is out of step');
	return [...head, ...new Tree(snapshot).flat(bone.ref, 1).map(({ node, level }) => `${'  '.repeat(level)}${nodeLine(node, marks)}${node.kind === 'cube' ? uvNote(node) : ''}`)];
}

function cubeLines(snapshot: Snapshot, cube: Cube, marks: Marks): string[] {
	const out = [`cube ${nodeLine(cube, marks)}${parentOf(cube)}`, `  from ${vec(cube.from)} to ${vec(cube.to)}, pivot ${vec(cube.origin)}`];
	const transform = cubeTransform(snapshot, cube, boneTransforms(snapshot));
	if (transform.some((v, i) => Math.abs(v - IDENTITY[i]) > 1e-6)) {
		const corners = cubeCorners(cube, transform);
		const range = (axis: number) => `${num(Math.min(...corners.map((c) => c[axis])))}..${num(Math.max(...corners.map((c) => c[axis])))}`;
		out.push(`  really at x ${range(0)}, y ${range(1)}, z ${range(2)} once all rotations are applied`);
	}
	out.push(cube.boxUv ? `  box UV at ${vec(cube.uvOffset)}${cube.mirrorUv ? ', mirrored' : ''}` : '  per-face UV');
	for (const name of FACES) {
		const face = cube.faces[name];
		if (!face.enabled) {
			out.push(`  ${name}: ${face.texture ? 'off' : 'no texture'}, uv ${vec(face.uv)}`);
			continue;
		}
		const extra = [face.rotation ? `turned ${face.rotation}` : '', face.cullface ? `cullface ${face.cullface}` : '', face.tint !== undefined ? `tint ${face.tint}` : ''].filter(Boolean);
		out.push(`  ${name}: uv ${vec(face.uv)} on ${face.texture ?? 'no texture yet'}${extra.length ? `, ${extra.join(', ')}` : ''}`);
	}
	if (!cube.shade) out.push('  shading off');
	return out;
}

function textureLines(snapshot: Snapshot, texture: Texture, marks: Marks): string[] {
	const out = [`texture ${texture.ref} ${texture.width}x${texture.height} px, UV space ${texture.uvWidth}x${texture.uvHeight}, ${texture.renderMode}${texture.frameTime ? `, ${texture.frameTime} ticks per frame` : ''}${flags(texture, marks)}`];
	for (const layer of texture.layers ?? []) {
		out.push(`  layer ${layer.name}: ${layer.size.join('x')} at ${layer.offset.join(',')}, ${num(layer.opacity)}%${layer.blend === 'default' ? '' : ` ${layer.blend}`}${layer.visible ? '' : ', hidden'}`);
	}
	for (const cube of snapshot.cubes) {
		const faces = FACES.filter((name) => cube.faces[name].enabled && cube.faces[name].texture === texture.ref);
		if (faces.length) out.push(`  ${cube.ref}: ${faces.map((name) => `${name} ${vec(cube.faces[name].uv)}`).join('; ')}`);
	}
	return out;
}

const KEYS_PER_LINE = 8;
function animationLines(animation: Animation, marks: Marks): string[] {
	const out = [`animation ${animation.ref} ${num(animation.length)} ticks, ${animation.loop}${flags(animation, marks)}`];
	for (const { bone, channel, keys } of animation.tracks) {
		for (let i = 0; i < keys.length; i += KEYS_PER_LINE) {
			out.push(`  ${bone} ${channel}${i ? ' (continued)' : ''}: ${keys.slice(i, i + KEYS_PER_LINE).map(keyText).join(' | ')}`);
		}
	}
	for (const { t, channel, value } of animation.effects ?? []) out.push(`  ${channel} at ${num(t)}: ${value}`);
	return out;
}
function keyText(key: Key): string {
	const ease = key.easing ?? (key.interp === 'linear' ? '' : key.interp);
	const args = key.easingArgs?.length ? `(${key.easingArgs.map(num).join(',')})` : '';
	return `${num(key.t)} [${vec(key.v)}]${key.post ? ` then [${vec(key.post)}]` : ''}${ease ? ` ${ease}${args}` : ''}`;
}

function otherLines(item: OtherNode, marks: Marks): string[] {
	return [`${nodeLine(item, marks)}${parentOf(item)}${item.rotation ? `, rot ${vec(item.rotation)}` : ''}`];
}
