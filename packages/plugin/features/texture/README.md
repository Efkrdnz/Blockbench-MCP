# UV and texture (plugin half)

`packages/server/features/texture` holds the four tools (`bb_uv`, `bb_palette`, `bb_paint`, `bb_texture`) and builds colour ramps.
Everything that touches pixels happens here.

| | |
|---|---|
| `surface.ts` | A face as a painter sees it, upright from outside, and the bitmap pixel behind each of its pixels |
| `ops.ts` | The paint steps. No randomness, no blur, no gradient, on purpose |
| `material.ts`, `tiles.ts` | The ground of 19 materials. Marks drawn by hand in `tiles.ts`, boards, bricks, boulders and wraps by rule. Placed on the model's own grid, so they run on over cubes |
| `limb.ts` | `horn` and `blade`: several cubes in a row as one long part, with root, tip, edge and back |
| `form.ts` | The model in space: what covers what, and the light step |
| `side.ts` | Several cubes as one picture from one side |
| `color.ts` | Palette shades, their letters in grids, stepping along a ramp |
| `pack.ts` | Layout at one texture pixel per model pixel, twins, vanilla projection for blocks |
| `check.ts` | Overlap, outside, density, half-pixel cubes. Technical faults only, taste belongs to the quality feature |
| `picture.ts` | Pictures for the AI: faces upright and enlarged, tiling, palette |

## Good to know

- `texture.files` returns every texture as PNG with the content of its `.mcmeta`. Meant for `bb_export`.
- A stroke that is fully covered by a higher layer is refused. The history compares what is visible, so it could not be undone.
- The glow mask is a copy made at one moment. `bb_paint` says when it no longer matches.
- `bb_undo` after a palette change takes back the pixels. The palette is a project note and stays.
- With one texture per model, painting never goes to a texture called `*_glowmask`, `*_eyes` or `*_emissive` unless it is named.

- `light` moves pixels along their ramp. Run twice it darkens twice: undo first.
- `light` on a whole `bb_paint` call reaches only pixels that got a new colour in it. Hand-drawn ones fall into contact shadow by one shade at most, so a drawing keeps its order.
- `fringe` throws its shadow at once: paint and light what lies below first, thin out the shell before it.
- Shells (inflate up to 1) cast no shadow and do not count as cover, because they are usually torn open.
- The guide's recipes (`packages/server/features/guide/materials.ts`) name these steps. Change both together.

## Not verified

- Nothing was looked at inside Minecraft: glow masks, frame order and blending are only checked in Blockbench.
- GPU rendering. The live tests use software rendering.
- Nineteen trials with AIs that saw only the tools painted three known models and a golem. On animals they kept about three quarters of `material`, on small parts (box, dagger, golem limbs) 10 to 35% as a plan of light and dark, and drew the rest with grids. The paler shadows of bone ramps, `horn` with amount calm and the swap note came after the last trial.
- Thin slivers where turned cubes of a blade overlap still show as fine lines from near.
- Textures that Blockbench links to a file on disk, and a user who paints in another program at the same time.
- `per_texture_uv_size` formats (Bedrock block) and meshes. No target of ours uses them.
- Play order and blending of animated textures are stored, but a call that changes only those has no undo step yet (they are not in the snapshot).

## Two texture pixels per model pixel

Not the default, and nothing switches it on by itself. `bb_texture create` with twice the UV size already works: faces, `side`, `light`, `fringe`, wraps and limbs count in texture pixels, `bb_uv pack` keeps the factor, and a live test covers it. What a good finer look still needs:

- **Tiles**: fur, moss, stone and the others are drawn for 1x. At 2x their marks are half as large and repeat twice as often, which looks finer but also grainier. They need a second set drawn at 48 to 64 px, not an enlarged one.
- **Defaults**: board, brick, wrap and fringe sizes and the bands of `light` are texture pixels. They have to grow with the density.
- **Rule**: `uv.density` notes a texture finer than Minecraft's own. It should be quiet when the brief asks for it, so the brief needs a field (contract, core).
- **Work**: four times the pixels to draw by hand. Grids of 24 px and more per face are where AIs miscount rows, so finer textures lean more on `material` and on `line` and `shade` with `side`.
- **Look**: next to vanilla blocks at 1x it reads as another style. One density for the whole mod.
