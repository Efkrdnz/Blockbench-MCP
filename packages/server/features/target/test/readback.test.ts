import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { readBlockModel, type BlockModelJson } from '../blockModel.ts';
import { readGeo, type GeoJson } from '../geoModel.ts';
import { readJavaModel, writeJavaModel, type JavaOptions } from '../javaModel.ts';
import { MAPPINGS, MINECRAFT } from '../mod.ts';
import { decodePng, encodePng } from '../png.ts';
import { compareBones, compareQuads, snapshotQuads } from '../quads.ts';
import { awkward } from './models.ts';

const options: JavaOptions = { name: 'awkward', modId: 'testmod', package: 'com.example.client.model', minecraft: '1.20.1', mappings: 'mojmap' };

/** The block model of a snapshot, written here by hand so that the reader is not tested against itself. */
function blockJson(model: Snapshot): BlockModelJson {
	const { uvWidth, uvHeight } = model.project;
	return {
		textures: { 0: 'testmod:block/thing' },
		elements: model.cubes.map((cube) => {
			const axis = cube.rotation.findIndex((v) => v !== 0);
			return {
				name: cube.name,
				from: [...cube.from] as Vec3,
				to: [...cube.to] as Vec3,
				...(axis < 0 ? {} : { rotation: { angle: cube.rotation[axis], axis: 'xyz'[axis], origin: cube.origin } }),
				faces: Object.fromEntries(Object.entries(cube.faces).map(([side, face]) => [side, { uv: face.uv.map((v, i) => (v * 16) / (i % 2 ? uvHeight : uvWidth)) as never, texture: '#0', ...(face.rotation ? { rotation: face.rotation } : {}) }])),
			};
		}),
	};
}
const oneTexture = (model: Snapshot) => snapshotQuads(model).map(({ texture: _texture, ...quad }) => quad);
const readBlock = (json: BlockModelJson) => readBlockModel(json).map(({ texture: _texture, ...quad }) => quad);

describe('block models', () => {
	const model = fixture('block');
	model.cubes[0].faces.north.rotation = 90;
	model.cubes[0].faces.up.rotation = 270;
	model.cubes[1].faces.east.uv.reverse();

	test('every face is found again, turned textures included', () => {
		const result = compareQuads(oneTexture(model), readBlock(blockJson(model)));
		expect(result).toEqual({ expected: model.cubes.length * 6, differences: [] });
	});

	test.each<[string, (json: BlockModelJson) => void, RegExp]>([
		['a moved corner', (json) => (json.elements![0].from[0] += 0.05), /foot~\w+ west: missing or in another place/],
		['a shifted texture', (json) => (json.elements![2].faces.north!.uv![0] += 0.25), /roof~\w+ north: right place, wrong part/],
		['a turned texture', (json) => (json.elements![2].faces.south!.rotation = 90), /roof~\w+ south/],
		['a missing face', (json) => delete json.elements![1].faces.up, /cage~\w+ up: missing/],
		['an extra element', (json) => json.elements!.push(structuredClone(json.elements![0])), /in the file has no counterpart/],
		['a rotation the other way', (json) => (json.elements![4].rotation!.angle *= -1), /brace/],
	])('%s is noticed', (_name, damage, message) => {
		const json = blockJson(model);
		damage(json);
		expect(compareQuads(oneTexture(model), readBlock(json)).differences.join('\n')).toMatch(message);
	});

	test.each<[string, (json: BlockModelJson) => void, RegExp]>([
		['a free angle', (json) => (json.elements![4].rotation!.angle = 17), /turned by 17/],
		['a corner outside', (json) => (json.elements![0].to[1] = 33), /outside -16\.\.32/],
		['a texture nobody defined', (json) => (json.elements![0].faces.up!.texture = '#missing'), /#missing is not defined/],
		['capital letters in a path', (json) => (json.textures![0] = 'testmod:block/Thing'), /not a legal texture path/],
		['three-axis rotation of newer versions', (json) => (json.elements![4].rotation = { x: 10, y: 0, z: 5, origin: [0, 0, 0] } as never), /would refuse/],
	])('%s is refused like the game does', (_name, damage, message) => {
		const json = blockJson(model);
		damage(json);
		expect(() => readBlockModel(json)).toThrow(message);
	});
});

describe('Java classes', () => {
	for (const minecraft of MINECRAFT) {
		for (const mappings of MAPPINGS) {
			test(`${mappings} ${minecraft}: written, read back, same picture and same bones`, () => {
				const model = awkward();
				const read = readJavaModel(writeJavaModel(model, { ...options, minecraft, mappings }));
				expect(compareQuads(snapshotQuads(model), read.quads)).toEqual({ expected: 4 * 6 + 2, differences: [] });
				expect(compareBones(model, read.bones)).toEqual([]);
			});
		}
	}
	test('the creature too', () => {
		const model = fixture('creature');
		const read = readJavaModel(writeJavaModel(model, options));
		expect(compareQuads(snapshotQuads(model), read.quads).differences).toEqual([]);
	});

	test.each<[string, (source: string) => string, RegExp]>([
		['a lost mirror', (s) => s.replace('.mirror()', ''), /mirrored~\w+ north: right place, wrong part/],
		['another corner', (s) => s.replace('.addBox(', '.addBox(1'), /missing or in another place/],
		['another texture spot', (s) => s.replace('texOffs(20, 8)', 'texOffs(21, 8)'), /turned~\w+ \w+: right place, wrong part/],
	])('%s is noticed', (_name, damage, message) => {
		const model = awkward();
		const source = writeJavaModel(model, options);
		const damaged = damage(source);
		expect(damaged).not.toBe(source);
		expect(compareQuads(snapshotQuads(model), readJavaModel(damaged).quads).differences.join('\n')).toMatch(message);
	});
	test('a pivot in another place is noticed even when the picture is the same', () => {
		const model = awkward();
		const read = readJavaModel(writeJavaModel(model, options));
		model.bones[2].rotation = [0, 0, 0];
		expect(compareBones(model, read.bones)).toHaveLength(1);
	});
	test('a part that the reader does not understand is an error, not a gap', () => {
		const source = writeJavaModel(awkward(), options).replace('PartPose.offset(', 'PartPose.somewhere(1.0F, ');
		expect(() => readJavaModel(source)).toThrow(/could not be read back/);
	});
});

describe('geo models', () => {
	const geo = (): GeoJson => ({
		format_version: '1.12.0',
		'minecraft:geometry': [{ description: { identifier: 'geometry.x', texture_width: 64, texture_height: 64 }, bones: [{ name: 'a', pivot: [-1, 2, 3] }, { name: 'b', parent: 'a', cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] }] }] }],
	});
	test('x runs the other way in the file', () => {
		const read = readGeo(geo());
		expect(read.bones.get('a')![0]).toEqual([1, 2, 3]);
		expect(Math.min(...read.quads.flatMap((quad) => quad.corners.map((c) => c.at[0])))).toBe(-1);
	});
	test('what GeckoLib would refuse or mix up is refused', () => {
		const twice = geo();
		twice['minecraft:geometry'][0].bones![1].name = 'a';
		expect(() => readGeo(twice)).toThrow(/two bones/);
		const lost = geo();
		lost['minecraft:geometry'][0].bones![1].parent = 'z';
		expect(() => readGeo(lost)).toThrow(/not in the file/);
		expect(() => readGeo({ ...geo(), format_version: '1.21.0' })).toThrow(/format version/);
	});
});

test('PNG files keep every pixel, half transparent ones too', () => {
	const pixels = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) % 256);
	const file = encodePng(pixels, 5, 3);
	expect(decodePng(file)).toEqual({ width: 5, height: 3, rgba: pixels });
	file[45] ^= 1;
	expect(() => decodePng(file)).toThrow();
});
