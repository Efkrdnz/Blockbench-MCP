import type { Ref, Vec3 } from './contract.ts';
import { distance } from './colour.ts';
import { contains, type CubeFacts, type FaceFacts, type Facts } from './facts.ts';
import { dims, names, num, plural } from './geometry.ts';
import { at, cells, coherence, distinctFaces, gradientCells, nearTwins, pillow, ramps, specks, stripes } from './pixels.ts';
import { chainsIn, joint } from './joined.ts';
import type { Finding, Rule, Severity } from './types.ts';

const find = (rule: string, severity: Severity, refs: Ref[], message: string, extra: Partial<Finding> = {}): Finding => ({ rule, severity, refs: [...new Set(refs)], message, ...extra });
const label = (face: FaceFacts) => `${face.cube.cube.name} ${face.face}`;
const cubesOf = (faces: readonly FaceFacts[]) => [...new Set(faces.map((face) => face.cube.ref))];
const oneColour = (face: FaceFacts) => {
	const list = cells(face);
	return list.length > 0 && list.every(({ c }) => c.hex === list[0].c.hex);
};
const areaOf = (faces: readonly FaceFacts[]) => faces.reduce((sum, face) => sum + face.area * face.exposed, 0);
const visible = (facts: Facts) => facts.cubes.flatMap((cube) => cube.faces).filter((face) => face.texture && face.exposed > 0.05);

/** The texel size most of the model has. */
function habit(faces: readonly FaceFacts[]): number {
	const votes = new Map<string, number>();
	for (const face of faces) for (const d of face.density) if (d > 0) votes.set(num(d), (votes.get(num(d)) ?? 0) + face.area);
	return Number([...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 1);
}
const density: Rule = {
	id: 'uv.density', area: 'uv', severity: 'tell', from: 'uv',
	about: 'pixels of different sizes on one model',
	check(facts) {
		const faces = visible(facts).filter((face) => face.size.every((side) => side >= 0.99) && !(face.grid && oneColour(face)));
		if (!faces.length) return [];
		const usual = habit(faces);
		const off = faces.filter((face) => face.density.some((d) => Math.abs(d / usual - 1) > 0.01) && Math.abs(face.density[0] / face.density[1] - 1) <= 0.01);
		const out: Finding[] = [];
		if (off.length) {
			const [first] = [...off].sort((a, b) => b.area - a.area);
			out.push(find('uv.density', areaOf(off) / areaOf(faces) > 0.03 ? 'tell' : 'note', cubesOf(off), `${plural(off.length, 'face')} with ${first.density[0] > usual ? 'finer' : 'coarser'} pixels than the rest: ${names(off.map((f) => `${label(f)} (${num(f.density[0])} per px)`))}.`, {
				limit: `${num(usual)} texture pixels per model pixel, like the rest`, fix: `Give each face a UV area of its own size: ${label(first)} is ${num(first.size[0])}x${num(first.size[1])}.`,
			}));
		}
		// Asked for: nothing to say.
		const wanted = facts.brief?.pixels ?? 1;
		if (usual > wanted + 0.01) out.push(find('uv.density', 'note', [], `The texture is ${num(usual)} times as fine as Minecraft's own.`, { measured: `${num(usual)} per px`, limit: '1', fix: 'Fine for a deliberate high resolution style, if the whole mod has it. Next to vanilla it looks foreign: 1 texture pixel per model pixel blends in.' }));
		return out;
	},
};
const stretch: Rule = {
	id: 'uv.stretch', area: 'uv', severity: 'tell', from: 'uv',
	about: 'pixels that are not square',
	check(facts) {
		const faces = visible(facts).filter((face) => face.size.every((side) => side >= 0.99) && !(face.grid && oneColour(face)));
		const bad = faces.filter(({ density: [x, y] }) => Math.abs(x / y - 1) > 0.01 || x === 0 || y === 0);
		if (!bad.length) return [];
		const [first] = [...bad].sort((a, b) => b.area - a.area);
		return [find('uv.stretch', areaOf(bad) / areaOf(faces) > 0.03 ? 'tell' : 'note', cubesOf(bad), `${plural(bad.length, 'stretched face')}: ${names(bad.map((f) => `${label(f)} ${num(f.density[0])}x${num(f.density[1])}`))} texture pixels per model pixel.`, {
			limit: 'square pixels', fix: `${label(first)} is ${num(first.size[0])}x${num(first.size[1])}: give it a UV area of that size.`,
		})];
	},
};
const uvBounds: Rule = {
	id: 'uv.bounds', area: 'uv', severity: 'error', from: 'uv',
	about: 'faces that reach outside the texture',
	check(facts) {
		const bad = visible(facts).filter(({ data, texture }) => {
			const [x1, y1, x2, y2] = data.uv;
			return Math.min(x1, x2) < -0.01 || Math.min(y1, y2) < -0.01 || Math.max(x1, x2) > texture!.uvWidth + 0.01 || Math.max(y1, y2) > texture!.uvHeight + 0.01;
		});
		return bad.length ? [find('uv.bounds', 'error', cubesOf(bad), `${plural(bad.length, 'face')} outside the ${bad[0].texture!.uvWidth}x${bad[0].texture!.uvHeight} texture: ${names(bad.map((f) => `${label(f)} uses ${f.data.uv.map((v) => num(v)).join(', ')}`), 3)}.`, { fix: 'Move the UV inside, or make the texture larger.' })] : [];
	},
};
/** Never laid out nor painted: a new cube has its faces at 0,0. Other rules say that it is empty. */
const fresh = (cube: CubeFacts) => cube.faces.every(({ data: { uv: [x1, y1, x2, y2] }, grid }) => (cube.cube.boxUv || (Math.min(x1, x2) === 0 && Math.min(y1, y2) === 0)) && !grid?.rgb.some((v) => v >= 0)) && (!cube.cube.boxUv || cube.cube.uvOffset.every((v) => v === 0));
const overlap: Rule = {
	id: 'uv.overlap', area: 'uv', severity: 'tell', from: 'uv',
	about: 'different cubes that share texture pixels by accident',
	check(facts) {
		// Blocks reuse one 16x16 picture on purpose. This is about unwrapped skins.
		if (facts.kind === 'block' && facts.snapshot.textures.length !== 1) return [];
		if (facts.snapshot.textures.some((t) => t.uvWidth <= 16 && t.uvHeight <= 16)) return [];
		const rects = visible(facts).filter((face) => !face.cube.overlay).map((face) => {
			const [x1, y1, x2, y2] = face.data.uv;
			return { face, x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) };
		}).filter((r) => r.x2 > r.x1 && r.y2 > r.y1);
		const pairs = new Map<string, { a: CubeFacts; b: CubeFacts; area: number }>();
		for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
			const [p, q] = [rects[i], rects[j]];
			if (fresh(p.face.cube) || fresh(q.face.cube)) continue;
			if (p.face.cube === q.face.cube || p.face.texture !== q.face.texture) continue;
			// The same box twice, as on a pair of legs, shares its skin on purpose.
			if (p.face.cube.size.every((v, k) => Math.abs(v - q.face.cube.size[k]) < 0.01)) continue;
			// One drawing used twice, as on the planes of a cross.
			if (p.x1 === q.x1 && p.y1 === q.y1 && p.x2 === q.x2 && p.y2 === q.y2) continue;
			const w = Math.min(p.x2, q.x2) - Math.max(p.x1, q.x1), h = Math.min(p.y2, q.y2) - Math.max(p.y1, q.y1);
			if (w <= 0.01 || h <= 0.01) continue;
			const key = `${p.face.cube.ref} ${q.face.cube.ref}`;
			const entry = pairs.get(key) ?? { a: p.face.cube, b: q.face.cube, area: 0 };
			entry.area += w * h;
			pairs.set(key, entry);
		}
		const bad = [...pairs.values()].filter((pair) => pair.area >= 4).sort((x, y) => y.area - x.area);
		if (!bad.length) return [];
		const shared = bad.reduce((sum, pair) => sum + pair.area, 0), total = rects.reduce((sum, r) => sum + (r.x2 - r.x1) * (r.y2 - r.y1), 0);
		return [find('uv.overlap', shared / total > 0.12 ? 'tell' : 'note', bad.flatMap(({ a, b }) => [a.ref, b.ref]), `Cubes of different size share texture pixels: ${names(bad.map(({ a, b, area }) => `${a.cube.name} and ${b.cube.name} (${num(area, 0)} px)`), 3)}. Painting one repaints the other.`, {
			measured: `${num((shared / total) * 100, 0)}% shared`, limit: '12%', fix: 'Give each of them its own place on the texture. Only equal parts, like left and right legs, should share.',
		})];
	},
};

const colourLimit = (pixels: number) => (pixels <= 300 ? 28 : pixels <= 1200 ? 40 : 80);
const colours: Rule = {
	id: 'tex.colors', area: 'texture', severity: 'tell', from: 'colour_block',
	about: 'more colours than a person would mix',
	check: (facts) =>
		facts.used.flatMap((used) => {
			const limit = Number(facts.limit('colors') ?? colourLimit(used.pixels)), count = used.colours.size;
			return count > limit ? [find('tex.colors', 'tell', [used.texture.ref], `${used.texture.name} shows ${count} colours on ${used.pixels} visible pixels.`, { measured: `${count} colours`, limit: String(limit), fix: 'Choose 5 or 6 shades per large material, 2 to 4 for accents, and map every pixel to the nearest one.' })] : [];
		}),
};
const twins: Rule = {
	id: 'tex.near_dupes', area: 'texture', severity: 'tell', from: 'colour_block',
	about: 'shades nobody can tell apart',
	check: (facts) =>
		facts.used.flatMap((used) => {
			const count = used.colours.size, near = nearTwins(used);
			return count >= 16 && near / count > 0.8 ? [find('tex.near_dupes', 'tell', [used.texture.ref], `${near} of the ${count} colours in ${used.texture.name} have an almost equal partner.`, { measured: `${num((near / count) * 100, 0)}%`, limit: '80%', fix: 'Merge them into clear steps, about 8 to 15% apart in lightness.' })] : [];
		}),
};
const straight: Rule = {
	id: 'tex.straight_ramp', area: 'texture', severity: 'tell', from: 'colour_block',
	about: 'shades made by only making one colour darker',
	check(facts) {
		const all = facts.used.flatMap((used) => ramps(used).filter((ramp) => ramp.range > 0.12 && ramp.pixels > 30).map((ramp) => ({ used, ramp })));
		if (!all.length || all.some(({ ramp }) => Math.abs(ramp.turn) >= 0.9)) return [];
		return [find('tex.straight_ramp', 'tell', [...new Set(all.map(({ used }) => used.texture.ref))], `${all.length > 1 ? `None of the ${all.length} ramps changes` : 'The ramp does not change'} its hue between shadow and light: ${names(all.map(({ ramp }) => `${ramp.shades[0].c.hex} to ${ramp.shades[ramp.shades.length - 1].c.hex}`), 3)}. That is one colour multiplied by a number.`, {
			measured: `${num(Math.max(...all.map(({ ramp }) => Math.abs(ramp.turn))), 1)} degrees`, limit: '1 degree', fix: 'Move the shadows 10 to 20 degrees towards blue or purple and the lights towards yellow.',
		})];
	},
};
const extremes: Rule = {
	id: 'tex.pure_black_white', area: 'texture', severity: 'tell', from: 'colour_block',
	about: '#000000 and #ffffff as normal colours',
	check: (facts) =>
		facts.used.flatMap((used) => {
			const black = used.colours.get(0) ?? 0, white = used.colours.get(0xffffff) ?? 0, share = (black + white) / used.pixels;
			return share > 0.06 ? [find('tex.pure_black_white', 'tell', [used.texture.ref], `${num(share * 100, 0)}% of ${used.texture.name} is pure ${black >= white ? 'black' : 'white'}${black && white ? ' or ' + (black >= white ? 'white' : 'black') : ''}.`, { measured: `${num(share * 100, 1)}%`, limit: '6%', fix: `Use the darkest or lightest shade of the material instead, for example ${black >= white ? '#1b1626 for black' : '#eef0e6 for white'}.` })] : [];
		}),
};

/** Lightning and sparks are scattered pixels on purpose. */
const isEffect = (facts: Facts, { cube }: CubeFacts) => cube.name.replace(/_\d+$/, '') in ((facts.snapshot.meta.ext?.effects ?? {}) as object);
const roomy = (facts: Facts) => distinctFaces(facts.painted).filter((face) => face.grid!.w >= 4 && face.grid!.h >= 4 && !isEffect(facts, face.cube));
const pixelsOf = (faces: readonly FaceFacts[]) => faces.reduce((sum, face) => sum + face.grid!.w * face.grid!.h, 0);
const orphans: Rule = {
	id: 'tex.orphans', area: 'texture', severity: 'note', from: 'texture',
	about: 'single pixels that belong to nothing',
	check(facts) {
		const faces = roomy(facts), total = pixelsOf(faces);
		if (total < 64) return [];
		const found = faces.map((face) => ({ face, list: specks(face) })).filter(({ list }) => list.length).sort((a, b) => b.list.length - a.list.length);
		const count = found.reduce((sum, { list }) => sum + list.length, 0), rate = (count / total) * 256;
		if (rate <= 8 || count < 4) return [];
		return [find('tex.orphans', 'note', cubesOf(found.map((f) => f.face)), `${count} single pixels stand alone, most on ${names(found.map(({ face, list }) => `${label(face)} at ${list.slice(0, 3).map(({ x, y }) => `${x},${y}`).join(' ')}`), 3)}.`, { measured: `${num(rate, 1)} per 16x16`, limit: '8', fix: 'Join them into groups of 2 to 4 pixels or remove them. Keep single pixels for eyes, rivets and glints.' })];
	},
};
const noise: Rule = {
	id: 'tex.noise', area: 'texture', severity: 'tell', from: 'texture',
	about: 'pixels that look rolled with dice',
	check(facts) {
		// On a strip a few pixels wide every seam or cord is a large jump. Only faces with room can be noisy.
		const faces = roomy(facts);
		const { order, contrast, cells: count } = coherence(faces);
		if (count < 100 || contrast < 0.012) return [];
		// How far from zero pure chance gets with this many pixels.
		const limit = 0.08 + 0.6 / Math.sqrt(count);
		if (order > limit) return [];
		const worst = roomy(facts).map((face) => ({ face, order: coherence([face]).order })).filter((f) => f.order < 0.25).sort((a, b) => b.face.area - a.face.area).map((f) => f.face);
		return [find('tex.noise', 'tell', cubesOf(worst.length ? worst : faces), `Neighbouring pixels have nothing to do with each other: the texture reads as noise${worst.length ? `, most of all on ${names(worst.map(label), 3)}` : ''}.`, {
			measured: `order ${num(order)}`, limit: `${num(limit)}, vanilla mobs are around 0.5`, fix: 'Start again from a flat base. Place shades as clusters with a shape: a shadow under an edge, a worn corner, a seam.',
		})];
	},
};
const gradient: Rule = {
	id: 'tex.gradient', area: 'texture', severity: 'tell', from: 'texture',
	about: 'airbrushed runs of tiny steps',
	check(facts) {
		const faces = distinctFaces(facts.painted), total = pixelsOf(faces);
		const smooth = faces.map((face) => ({ face, n: gradientCells(face) })).filter(({ n }) => n > 0).sort((a, b) => b.n - a.n);
		const share = smooth.reduce((sum, { n }) => sum + n, 0) / (total || 1);
		return share > 0.09 ? [find('tex.gradient', 'tell', cubesOf(smooth.map((s) => s.face)), `Smooth gradients on ${names(smooth.map(({ face }) => label(face)))}.`, { measured: `${num(share * 100, 0)}% of the pixels`, limit: '9%', fix: 'Replace each run with 2 or 3 flat shades and a clear border between them.' })] : [];
	},
};
const banding: Rule = {
	id: 'tex.banding', area: 'texture', severity: 'tell', from: 'texture',
	about: 'whole rows that get darker line by line',
	check(facts) {
		const bad = distinctFaces(facts.painted).map((face) => ({ face, ...stripes(face) })).filter(({ count }) => count >= 5).sort((a, b) => b.count - a.count);
		return bad.length ? [find('tex.banding', 'tell', cubesOf(bad.map((b) => b.face)), `Stripe gradients: ${names(bad.map(({ face, count, across }) => `${label(face)} has ${count} ${across ? 'rows' : 'columns'} in a row, each one shade ${face.grid ? 'further' : ''}`), 3)}.`, { limit: '4', fix: 'Break the lines: let shades interlock in steps of 2 to 4 pixels, and stop the shadow where the shape ends.' })] : [];
	},
};
const pillows: Rule = {
	id: 'tex.pillow', area: 'texture', severity: 'tell', from: 'texture',
	about: 'dark rim and light middle on every face',
	check(facts) {
		const judged = roomy(facts).map((face) => ({ face, p: pillow(face) })).filter((f) => f.p);
		if (judged.length < 3) return [];
		const bad = judged.filter(({ p }) => p!.edge > 0.35 && p!.edge > p!.light && p!.lift > 0.04).map((f) => f.face);
		const share = bad.reduce((sum, face) => sum + face.area, 0) / judged.reduce((sum, { face }) => sum + face.area, 0);
		return share > 0.6 ? [find('tex.pillow', 'tell', cubesOf(bad), `${bad.length} of ${judged.length} faces are shaded from the edges inward: ${names(bad.map(label))}. The light comes from nowhere.`, { measured: `${num(share * 100, 0)}% of the shaded area`, limit: '60%', fix: 'Light from the top left: light on the upper and left edges only, shadow below and right, and some faces without any rim.' })] : [];
	},
};
const flat: Rule = {
	id: 'tex.flat', area: 'texture', severity: 'tell', from: 'final',
	about: 'faces left in one colour',
	check(facts) {
		// A top of which only a rim shows is no large face.
		const faces = facts.painted.filter((face) => face.area * face.exposed >= 16 && face.exposed > 0.5);
		const plain = faces.filter(oneColour).sort((a, b) => b.area - a.area);
		const share = areaOf(plain) / (areaOf(faces) || 1);
		return share > 0.35 ? [find('tex.flat', 'tell', cubesOf(plain), `${plural(plain.length, 'large face')} still in one flat colour: ${names(plain.map(label))}.`, { measured: `${num(share * 100, 0)}% of the large faces`, limit: '35%', fix: 'Shade the faces people see most. Calm is good, empty is not: one shadow edge and one or two marks are enough.' })] : [];
	},
};
const softAlpha: Rule = {
	id: 'tex.soft_alpha', area: 'texture', severity: 'tell', from: 'texture',
	about: 'half transparent pixels where the game knows only on and off',
	check: (facts) =>
		facts.limit('translucent') ? [] : facts.used.flatMap((used) => (used.soft >= 4 && used.soft / used.pixels > 0.002 ? [find('tex.soft_alpha', 'tell', [used.texture.ref], `${used.soft} visible pixels of ${used.texture.name} are half transparent. Cutout rendering shows them solid or not at all.`, { measured: `${num((used.soft / used.pixels) * 100, 1)}%`, fix: 'Make each pixel fully solid or fully clear. For glass, slime or ghosts set limits.translucent in the brief.' })] : [])),
};
/** Clothes, armour, moss: slightly grown and wrapped around something. Its open sides are the point of it. */
const shell = (cube: CubeFacts, all: CubeFacts[]) => {
	const { inflate } = cube.cube, centre = cube.min.map((v, i) => (v + cube.max[i]) / 2) as Vec3;
	return inflate > 0 && inflate <= 1 && all.some((other) => other !== cube && other.cube.inflate < inflate && contains(other, centre));
};
const unpainted: Rule = {
	id: 'tex.unpainted', area: 'texture', severity: 'error', from: 'texture',
	about: 'visible faces without a picture',
	check(facts) {
		if (!facts.snapshot.textures.length) return [];
		const out: Finding[] = [];
		const unset = facts.cubes.flatMap((cube) => cube.faces).filter((face) => !face.texture && face.exposed > 0.05);
		if (unset.length) out.push(find('tex.unpainted', 'error', cubesOf(unset), `${plural(unset.length, 'visible face')} without a texture: ${names(unset.map(label))}. The game shows the purple and black pattern there.`, { fix: 'Assign the texture, or switch the face off.' }));
		const empty = facts.cubes.filter((cube) => !cube.plane && !cube.overlay && !shell(cube, facts.cubes) && cube.faces.some((face) => face.grid?.rgb.some((v) => v >= 0))).flatMap((cube) => cube.faces).filter((face) => face.grid && face.exposed > 0.2 && face.area >= 1 && face.grid.rgb.every((v) => v < 0));
		const blank = facts.cubes.filter((cube) => !cube.overlay && !isEffect(facts, cube) && cube.faces.length && cube.faces.every((face) => face.grid && face.grid.rgb.every((v) => v < 0)));
		if (empty.length) out.push(find('tex.unpainted', 'note', cubesOf(empty), `Holes: ${names(empty.map(label))} ${empty.length > 1 ? 'have' : 'has'} no pixels, while the rest of the cube does.`, { fix: 'Paint the face, or switch it off if nobody can see it.' }));
		if (blank.length) out.push(find('tex.unpainted', 'tell', blank.map((c) => c.ref), `${plural(blank.length, 'cube')} completely invisible, because no pixel is painted: ${names(blank.map((c) => `${c.cube.name} ${dims(c)}`))}.`, { fix: 'Paint it or delete it.' }));
		return out;
	},
};
const seam: Rule = {
	id: 'tex.tile_seam', area: 'texture', severity: 'note', from: 'texture',
	about: 'full block faces whose edges do not meet when the block repeats',
	check(facts) {
		if (facts.kind !== 'block') return [];
		const bad = distinctFaces(facts.painted).filter((face) => face.size[0] === 16 && face.size[1] === 16 && face.exposed > 0.9).map((face) => {
			const { w, h } = face.grid!;
			const step = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => (a && b ? distance(a, b) : 0);
			let inner = 0, count = 0, across = 0, down = 0;
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
				if (x + 1 < w) inner += step(at(face, x, y), at(face, x + 1, y));
				if (y + 1 < h) inner += step(at(face, x, y), at(face, x, y + 1));
				count += Number(x + 1 < w) + Number(y + 1 < h);
			}
			for (let y = 0; y < h; y++) across += step(at(face, w - 1, y), at(face, 0, y)) / h;
			for (let x = 0; x < w; x++) down += step(at(face, x, h - 1), at(face, x, 0)) / w;
			return { face, ratio: Math.max(across, down) / Math.max(inner / count, 0.01), across: across > down };
		}).filter(({ ratio }) => ratio > 2.6);
		return bad.length ? [find('tex.tile_seam', 'note', cubesOf(bad.map((b) => b.face)), `${names(bad.map(({ face, across }) => `${label(face)} (${across ? 'left to right' : 'top to bottom'})`))} will show a seam when blocks stand side by side.`, { measured: `${num(Math.max(...bad.map((b) => b.ratio)), 1)} times the usual step`, limit: '2.6', fix: 'For terrain, continue the shades of one edge on the opposite edge. A machine or chest with a frame may ignore this.' })] : [];
	},
};

/**
 * A pattern that starts again on every cube of a ring or a horn shows how the model is built. On horns that people painted the step over a
 * border is as large as inside a cube (0.02 against 0.03). Steps along straight, stacked boxes say nothing: people leave them too.
 */
const broken: Rule = {
	id: 'tex.broken_surface', area: 'texture', severity: 'tell', from: 'texture',
	about: 'the paint of a ring, horn or curved rim starts again on every cube',
	check(facts) {
		const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
		return chainsIn(facts).flatMap(({ cubes, links }) => {
			const joints = links.flatMap(([a, b]) => joint(a, b) ?? []);
			const bad = joints.filter(({ over, inside, line }) => over > inside * 2 + 0.03 || (line > 0.06 && over < 0.05));
			if (bad.length < 3 || bad.length < joints.length / 2) return [];
			const [over, inside] = [middle(joints.map((j) => Math.max(j.over, j.line))), middle(joints.map((j) => j.inside))];
			if (over < 0.08) return [];
			return [find('tex.broken_surface', 'tell', bad.flatMap((j) => j.cubes.map(({ ref }) => ref)), `${plural(cubes.length, 'cube')} form one surface, but the paint breaks at ${bad.length} of ${joints.length} borders: ${names(bad.map(({ cubes: [a, b] }) => `${a.cube.name} | ${b.cube.name}`))}.`, {
				measured: `lightness step ${num(over)} over the borders, ${num(inside)} inside the cubes`, limit: 'over a border no larger than inside',
				fix: 'Paint them in one bb_paint material step with surface (round, bevel, ridge, flat, hollow), then draw on them with side "along". For real joints, plates or bricks use surface "apart".',
			})];
		});
	},
};

export const uvRules: Rule[] = [uvBounds, density, stretch, overlap];
export const textureRules: Rule[] = [unpainted, softAlpha, noise, gradient, banding, pillows, straight, colours, twins, extremes, flat, orphans, seam, broken];
