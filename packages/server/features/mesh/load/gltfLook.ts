import type { Beside, Material } from '../source.ts';
import { plain, toByte, toSrgb, type Builder } from './build.ts';
import { entry, readUri, shortUri, type GltfFile, type GltfMaterial, type TextureInfo } from './gltfFile.ts';
import { baseName, mimeOf } from './pictures.ts';

export interface Look {
	/** Index in the builder. */
	material: number;
	/** Which set of uv it uses. */
	set: number;
	/** Applied to u, v: a·u + c·v + e, b·u + d·v + f. */
	move: [number, number, number, number, number, number] | null;
	/** Alpha means nothing here, whatever the vertices and the picture hold. */
	solid: boolean;
}

const lightOf = (factor: number[] | undefined, i: number, fallback: number) => (Array.isArray(factor) && Number.isFinite(factor[i]) ? factor[i] : fallback);

/** Materials and pictures, each read when the first triangle needs it. */
export class Looks {
	private readonly known = new Map<number, Look>();
	private readonly pictures = new Map<number, number | null>();
	constructor(private readonly file: GltfFile, private readonly build: Builder, private readonly beside: Beside) {}

	async of(index: number | undefined): Promise<Look> {
		const key = index ?? -1;
		const known = this.known.get(key);
		if (known) return known;
		const look = index === undefined ? { material: this.build.addMaterial(plain('default')), set: 0, move: null, solid: true } : await this.read(entry(this.file.json.materials, index, 'material'), index);
		this.known.set(key, look);
		return look;
	}

	private async read(source: GltfMaterial, index: number): Promise<Look> {
		const pbr = source.pbrMetallicRoughness, gloss = source.extensions?.KHR_materials_pbrSpecularGlossiness;
		const factor = gloss?.diffuseFactor ?? pbr?.baseColorFactor, texture = gloss?.diffuseTexture ?? pbr?.baseColorTexture;
		const solid = source.alphaMode !== 'MASK' && source.alphaMode !== 'BLEND';
		const material: Material = {
			...plain(String(source.name || `material_${index}`)),
			color: [toSrgb(lightOf(factor, 0, 1)), toSrgb(lightOf(factor, 1, 1)), toSrgb(lightOf(factor, 2, 1)), solid ? 255 : toByte(lightOf(factor, 3, 1))],
			image: await this.picture(texture),
			cutout: !solid,
		};
		const strength = source.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
		const glow = [0, 1, 2].map((i) => toSrgb(lightOf(source.emissiveFactor, i, 0) * strength)) as [number, number, number];
		if (Math.max(...glow) > 0) {
			material.glowImage = await this.picture(source.emissiveTexture);
			// A light picture that is missing must not make the whole part shine.
			if (!source.emissiveTexture || material.glowImage !== null) material.glow = glow;
		}
		const main = material.image !== null ? texture! : material.glowImage !== null ? source.emissiveTexture! : undefined;
		const place = placeOf(main);
		if (material.image !== null && material.glowImage !== null) {
			const other = placeOf(source.emissiveTexture);
			if (other.set !== place.set || String(other.move) !== String(place.move)) this.build.note(`The light picture of "${material.name}" lies differently on the model than its colour picture; the place of the colour picture is used.`);
		}
		return { material: this.build.addMaterial(material), ...place, solid };
	}

	private async picture(info: TextureInfo | undefined): Promise<number | null> {
		if (!info) return null;
		const texture = entry(this.file.json.textures, info.index, 'texture');
		const webp = texture.extensions?.EXT_texture_webp?.source, source = texture.source ?? webp;
		if (source === undefined) {
			this.build.note(texture.extensions?.KHR_texture_basisu ? 'Pictures compressed as KTX2 are not read, so those parts have only a plain colour. An export with PNG or JPEG pictures keeps them.' : 'A texture without a picture was left out.');
			return null;
		}
		const known = this.pictures.get(source);
		if (known !== undefined) return known;
		const image = entry(this.file.json.images, source, 'picture');
		const uri = image.uri === undefined ? null : String(image.uri);
		const name = String(image.name || (uri && !uri.startsWith('data:') ? baseName(uri) : `picture_${source}`));
		let bytes = uri !== null ? await readUri(uri, this.beside) : this.file.view(image.bufferView).bytes;
		let at: number | null = null;
		if (!bytes?.length) this.build.note(`The picture "${uri ? shortUri(uri) : name}" is not beside the file, so its parts have only a plain colour.`);
		else {
			const mime = mimeOf(bytes, name, image.mimeType);
			if (mime === 'image/ktx2') this.build.note('Pictures compressed as KTX2 are not read, so those parts have only a plain colour. An export with PNG or JPEG pictures keeps them.');
			else at = this.build.images.push({ name, bytes: (bytes = bytes.slice()), mime }) - 1;
		}
		this.pictures.set(source, at);
		return at;
	}
}

function placeOf(info: TextureInfo | undefined): Pick<Look, 'set' | 'move'> {
	const change = info?.extensions?.KHR_texture_transform;
	const set = change?.texCoord ?? info?.texCoord ?? 0;
	if (!change) return { set, move: null };
	const [x, y] = [lightOf(change.offset, 0, 0), lightOf(change.offset, 1, 0)], [sx, sy] = [lightOf(change.scale, 0, 1), lightOf(change.scale, 1, 1)];
	const c = Math.cos(change.rotation ?? 0), s = Math.sin(change.rotation ?? 0);
	return { set, move: [c * sx, -s * sx, s * sy, c * sy, x, y] };
}
