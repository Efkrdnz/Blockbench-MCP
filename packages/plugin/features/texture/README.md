# UV and texture (plugin half)

`packages/server/features/texture` holds the four tools (`bb_uv`, `bb_palette`, `bb_paint`, `bb_texture`) and builds colour ramps.
Everything that touches pixels happens here.

| | |
|---|---|
| `surface.ts` | A face as a painter sees it, upright from outside, and the bitmap pixel behind each of its pixels |
| `ops.ts` | The paint steps. No randomness, no blur, no gradient, on purpose |
| `material.ts`, `tiles.ts`, `fine.ts` | The ground of 20 materials. Marks drawn by hand in `tiles.ts` and, for textures twice as fine, in `fine.ts`, boards, bricks, boulders and wraps by rule. Placed on the model's own grid, so they run on over cubes |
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
- With `side`, an erased shell still lies in front and takes the paint: leave it out of `on` to draw on the part behind it.
- Shells (inflate up to 1) cast no shadow and do not count as cover, because they are usually torn open.
- The guide's recipes (`packages/server/features/guide/materials.ts`) name these steps. Change both together.

## Not verified

- Nothing was looked at inside Minecraft: glow masks, frame order and blending are only checked in Blockbench.
- GPU rendering. The live tests use software rendering.
- Twenty-nine trials with AIs that saw only the tools painted three known models, a golem and a war axe. On animals they kept about three quarters of `material`, on small parts and weapons 10 to 50% as a plan of light and dark, and drew the rest with grids. One sharp border per blade, the longer `fringe` and the swap note were in the last two trials only, on a dagger and a boar, never on an axe. The advice on pale cracks and low lashings came after the last trial.
- Textures that Blockbench links to a file on disk, and a user who paints in another program at the same time.
- `per_texture_uv_size` formats (Bedrock block) and meshes. No target of ours uses them.
- Play order and blending of animated textures are stored, but a call that changes only those has no undo step yet (they are not in the snapshot).

## Two texture pixels per model pixel

One is the default and nothing leaves it by itself. `bb_texture create` with `density: 2`, or `pixels: 2` in the brief, makes the texture twice as large as the UV space. Everything counts texture pixels from there on.

- `fine.ts` holds a second drawing of every tile, made at that size. A test refuses an enlarged one.
- `fineness(plot)` is 1 or 2. Boards, bricks, wraps, fringes, boulders, metal, horn, blade, fitting and the bands of `light` ask it. Three and more pixels per model pixel use the fine drawings too, which look small there: not offered.
- `uv.density` is quiet when the brief asks for it.
- One density for the whole mod. The guide topic `fine` says when to choose it.

## Seams

Where turned parts overlap, a strip of a tenth of a pixel of the lower one stays in sight. Its top is lit fully beside a side at 60%, so it shines. `closeSeams` gives such strips the shade that looks like the face beside them. Only for pixels that a `material` or `planes` step of the same call laid, never for pixels that were filled or drawn: trials showed that anything more takes the brush out of the artist's hand. A shade of another material only where the own ramp ends before it is dark enough. A faint line can remain.
