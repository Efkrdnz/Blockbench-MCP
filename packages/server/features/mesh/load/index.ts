import { ToolError } from '@bbmcp/contract';
import type { Beside, SourceMesh } from '../source.ts';
import { loadFbx } from './fbx.ts';
import { loadGltf } from './gltf.ts';
import { loadObj } from './obj.ts';
import { baseName } from './pictures.ts';
import { loadPly } from './ply.ts';
import { loadStl, looksLikeStl } from './stl.ts';

const LOADERS = { glb: loadGltf, gltf: loadGltf, fbx: loadFbx, ply: loadPly, stl: loadStl, obj: loadObj };
type Kind = keyof typeof LOADERS;

const AS_GLB = 'Export the model as GLB (glTF binary) from the program it was made with. FBX, OBJ, STL and PLY work too.';
const OTHER: Record<string, [what: string, next: string]> = {
	blend: ['a Blender project', 'In Blender: File > Export > glTF 2.0, format "glTF Binary (.glb)".'],
	max: ['a 3ds Max project', AS_GLB],
	ma: ['a Maya project', AS_GLB],
	mb: ['a Maya project', AS_GLB],
	c4d: ['a Cinema 4D project', AS_GLB],
	ztl: ['a ZBrush project', AS_GLB],
	zpr: ['a ZBrush project', AS_GLB],
	skp: ['a SketchUp project', AS_GLB],
	dae: ['a Collada file', 'Open it in Blender (up to version 4) or another 3D program and export GLB.'],
	'3ds': ['an old 3D Studio file', 'Open it in a 3D program and export GLB.'],
	x: ['a DirectX model', 'Open it in a 3D program and export GLB.'],
	'3mf': ['a 3D printing package (3MF)', 'Export it as STL or OBJ from the slicer or CAD program.'],
	step: ['a CAD file', 'Export it as a mesh from the CAD program: STL or OBJ.'],
	stp: ['a CAD file', 'Export it as a mesh from the CAD program: STL or OBJ.'],
	iges: ['a CAD file', 'Export it as a mesh from the CAD program: STL or OBJ.'],
	usdz: ['an Apple USD package', 'Open it in Blender (File > Import > Universal Scene Description) and export GLB.'],
	usd: ['a USD scene', 'Open it in Blender (File > Import > Universal Scene Description) and export GLB.'],
	usdc: ['a USD scene', 'Open it in Blender (File > Import > Universal Scene Description) and export GLB.'],
	usda: ['a USD scene', 'Open it in Blender (File > Import > Universal Scene Description) and export GLB.'],
	vrml: ['a VRML scene', 'Open it in a 3D program and export GLB.'],
	wrl: ['a VRML scene', 'Open it in a 3D program and export GLB.'],
	zip: ['a packed folder', 'Unpack it first, then give the 3D file inside it.'],
	rar: ['a packed folder', 'Unpack it first, then give the 3D file inside it.'],
	'7z': ['a packed folder', 'Unpack it first, then give the 3D file inside it.'],
	gz: ['a packed file', 'Unpack it first, then give the 3D file inside it.'],
	bbmodel: ['a Blockbench model already', 'Open it with bb_project, action "open".'],
	png: ['a picture', 'Give a 3D file here: GLB, FBX, OBJ, STL or PLY.'],
	jpg: ['a picture', 'Give a 3D file here: GLB, FBX, OBJ, STL or PLY.'],
	mtl: ['only the colours of an OBJ model', 'Give the .obj file; the .mtl beside it is found by itself.'],
	bin: ['only the data of a glTF model', 'Give the .gltf file; the .bin beside it is found by itself.'],
};

/** Reads a 3D file of any kind we know. What it is, its content decides; the name counts only when the content is silent. */
export async function loadFile(name: string, bytes: Uint8Array, beside: Beside): Promise<SourceMesh> {
	const file = baseName(name), dot = file.lastIndexOf('.');
	const end = dot < 0 ? '' : file.slice(dot + 1).toLowerCase(), stem = dot > 0 ? file.slice(0, dot) : file;
	if (!bytes.length) throw new ToolError('BAD_INPUT', `${file} is empty.`, 'Export or download it again.');
	const kind = kindOf(bytes, end);
	if (!(kind in LOADERS)) {
		const [what, next] = OTHER[kind] ?? [end ? `a .${end.slice(0, 12)} file, which is not a 3D file this tool knows` : 'no 3D file this tool knows', AS_GLB];
		throw new ToolError('BAD_INPUT', `${file} is ${what}${OTHER[kind] && kind !== 'bbmodel' ? ' and cannot be read here' : ''}.`, next);
	}
	try {
		return await LOADERS[kind as Kind](bytes, beside, stem);
	} catch (error) {
		if (error instanceof ToolError) throw error;
		// Checks come first in every loader. This is for the damage nobody thought of.
		throw new ToolError('BAD_INPUT', `${file} is damaged or written in a way this reader does not know (${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}).`, 'Open it in Blender or another 3D program and export it as GLB.');
	}
}

function kindOf(bytes: Uint8Array, end: string): string {
	const head = String.fromCharCode(...bytes.subarray(0, 1024)), text = head.replace(/^\xef\xbb\xbf/, '').trimStart();
	const known = (kind: string) => (end in OTHER ? end : kind);
	if (head.startsWith('glTF')) return 'glb';
	if (head.startsWith('Kaydara FBX Binary')) return 'fbx';
	if (/^ply\s/.test(head)) return 'ply';
	if (/^;\s*FBX/.test(text)) {
		throw new ToolError('BAD_INPUT', 'The FBX is saved as text (ASCII), which is not read.', 'Export it as binary FBX, or better as GLB. The free Autodesk FBX Converter can also turn it into binary.');
	}
	if (head.startsWith('BLENDER') || (end === 'blend' && !text.startsWith('{'))) return 'blend';
	if (head.startsWith('PK\x03\x04')) return known('zip');
	if (head.startsWith('Rar!')) return 'rar';
	if (head.startsWith('7z\xbc\xaf')) return '7z';
	if (head.startsWith('\x1f\x8b')) return known('gz');
	if (head.startsWith('\x89PNG')) return 'png';
	if (head.startsWith('\xff\xd8\xff')) return 'jpg';
	if (/^<\?xml|^<COLLADA/.test(text)) return /COLLADA/.test(text) ? 'dae' : known('xml');
	if (text.startsWith('ISO-10303-21')) return 'step';
	if (text.startsWith('{')) return end === 'bbmodel' ? 'bbmodel' : 'gltf';
	if (looksLikeStl(bytes)) return 'stl';
	if (end in LOADERS || end in OTHER) return end;
	return /^\s*(v|o|g|mtllib|usemtl)\s+\S/m.test(text) ? 'obj' : 'unknown';
}
