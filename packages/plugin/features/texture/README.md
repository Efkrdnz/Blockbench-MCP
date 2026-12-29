# UV and texture (plugin half)

`packages/server/features/texture` holds the four tools (`bb_uv`, `bb_palette`, `bb_paint`, `bb_texture`) and builds colour ramps.
Everything that touches pixels happens here.

| | |
|---|---|
| `surface.ts` | A face as a painter sees it, upright from outside, and the bitmap pixel behind each of its pixels |
| `ops.ts` | The paint steps. No randomness, no blur, no gradient, on purpose |
| `material.ts`, `tiles.ts` | The ground of 16 materials. Marks drawn by hand in `tiles.ts`, boards, bricks and wraps by rule. Placed on the model's own grid, so they run on over cubes |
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
- Shells (inflate up to 1) cast no shadow and do not count as cover, because they are usually torn open.
- The guide's recipes (`packages/server/features/guide/materials.ts`) name these steps. Change both together.

## Not verified

- Nothing was looked at inside Minecraft: glow masks, frame order and blending are only checked in Blockbench.
- GPU rendering. The live tests use software rendering.
- Seven trials with AIs that saw only the tools painted three known models. They kept little of `material` on small parts and redrew it with grids. The last changes to `light` (covered slivers) and to `side` with shells came after those trials.
- Textures that Blockbench links to a file on disk, and a user who paints in another program at the same time.
- `per_texture_uv_size` formats (Bedrock block) and meshes. No target of ours uses them.
- Play order and blending of animated textures are stored, but a call that changes only those has no undo step yet (they are not in the snapshot).
