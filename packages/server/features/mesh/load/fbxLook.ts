import type { Beside, Material } from '../source.ts';
import { plain, toByte, toSrgb, type Builder } from './build.ts';
import { child, textOf, type FbxObject, type FbxScene, type Link } from './fbxFile.ts';
import { baseName, mimeOf, Pictures } from './pictures.ts';

const COLOR = /^(DiffuseColor|Diffuse|.*\|(baseColor|base_color_map|base_color|TEX_color_map|diffuseColor|diffuse_map|basecolor))$/i;
const LIGHT = /^(EmissiveColor|Emissive|.*\|(emissionColor|emit_color_map|emission_map|TEX_emissive_map))$/i;
const HOLES = /^(TransparentColor|TransparencyFactor|Opacity|.*\|(opacity|cutout_map|opacity_map))$/i;

export class FbxLooks {
	private readonly known = new Map<FbxObject, { index: number; uvSet: string }>();
	private readonly inside = new Map<FbxObject, number>();
	private readonly pictures: Pictures;
	private readonly level: (value: number) => number;

	constructor(private readonly scene: FbxScene, private readonly build: Builder, beside: Beside, name: string) {
		this.pictures = new Pictures(build, beside, [`${name}.fbm`]);
		// Blender writes colours as light, the others as they look on the screen.
		this.level = /blender/i.test(scene.creator) ? toSrgb : toByte;
	}

	async of(object: FbxObject): Promise<{ index: number; uvSet: string }> {
		const known = this.known.get(object);
		if (known) return known;
		const { props } = object, links = this.scene.under(object);
		const color = await this.texture(links, COLOR), light = await this.texture(links, LIGHT);
		const material: Material = { ...plain(object.name || 'material'), image: color.image, glowImage: light.image, cutout: links.some((link) => HOLES.test(link.property)) };
		// A picture takes the place of the colour, it is not tinted by it.
		const base = color.image !== null ? [1, 1, 1] : props.has('DiffuseColor') || !props.has('Diffuse') ? props.vector('DiffuseColor', [0.8, 0.8, 0.8]) : props.vector('Diffuse', [0.8, 0.8, 0.8]);
		const [r, g, b] = base.map(color.image !== null ? toByte : this.level);
		material.color = [r, g, b, this.alpha(object)];
		const strength = props.number('EmissiveFactor', 1);
		const glow = props.vector('EmissiveColor', [0, 0, 0]).map((v) => this.level(v * strength)) as [number, number, number];
		if (light.image !== null) material.glow = strength > 0 ? [255, 255, 255] : null;
		else if (!light.found && Math.max(...glow) > 0) material.glow = glow;
		if (!material.glow) material.glowImage = null;
		const made = { index: this.build.addMaterial(material), uvSet: color.uvSet };
		this.known.set(object, made);
		return made;
	}

	private alpha({ props }: FbxObject): number {
		const tint = props.vector('TransparentColor', [1, 1, 1]);
		const alpha = props.has('Opacity') ? props.number('Opacity', 1) : 1 - props.number('TransparencyFactor', 0) * ((tint[0] + tint[1] + tint[2]) / 3);
		// Several programs mix up the two ends of the scale. Nobody exports what cannot be seen.
		return toByte(alpha) || 255;
	}

	private async texture(links: Link[], wanted: RegExp) {
		const none = { image: null as number | null, uvSet: '', found: false };
		let texture = links.find((link) => wanted.test(link.property) && (link.object.kind === 'Texture' || link.object.kind === 'LayeredTexture'))?.object;
		if (texture?.kind === 'LayeredTexture') {
			this.build.note(`"${texture.name || 'A texture'}" is painted from several layers; only the lowest is read.`);
			texture = this.scene.under(texture, 'Texture')[0]?.object;
		}
		if (!texture) return none;
		const { props } = texture, set = props.text('UVSet');
		const near = (name: string, fallback: [number, number, number]) => props.vector(name, fallback).every((v, i) => Math.abs(v - fallback[i]) < 1e-4);
		if (!near('Scaling', [1, 1, 1]) || !near('Translation', [0, 0, 0]) || !near('Rotation', [0, 0, 0])) this.build.note(`The picture "${texture.name}" is moved, turned or scaled by its settings, which is not read; it may sit wrongly.`);
		return { image: await this.picture(texture), uvSet: set === 'default' ? '' : set, found: true };
	}

	private async picture(texture: FbxObject): Promise<number | null> {
		const video = this.scene.under(texture, 'Video')[0]?.object, source = video ?? texture;
		const known = this.inside.get(source);
		if (known !== undefined) return known;
		const names = [texture, video].flatMap((object) => (object ? ['RelativeFilename', 'FileName', 'Filename'].map((key) => textOf(child(object.node, key)?.values[0])) : [])).filter(Boolean);
		const content = child(video?.node, 'Content')?.values[0];
		if (content instanceof Uint8Array && content.length) {
			const name = baseName(names[0] ?? '') || texture.name || 'picture';
			const at = this.pictures.add({ name, bytes: content.slice(), mime: mimeOf(content, name) });
			this.inside.set(source, at);
			return at;
		}
		return names.length ? this.pictures.named(names[0]) : null;
	}
}
