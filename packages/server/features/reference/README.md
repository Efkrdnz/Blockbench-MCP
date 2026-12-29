# reference: from a picture or a sprite to a model

The AI understands the picture (what is blade, claw, grip), these tools measure, place, paint and compare. The plugin half (`packages/plugin/features/reference`)
only turns files into pixels, because Blockbench is a browser and reads every format. Building goes through `flat.apply`, so each call is one undo step.

| Tool | What it does |
| --- | --- |
| `bb_reference` | reads a file, or a picture the user dragged into Blockbench. Cuts the thing out, takes shine and lightning apart, turns it upright, lays a grid over it, names its materials |
| `bb_trace` | areas of that grid become parts: boxes with a thickness for their role, painted from the picture. Called again it touches only the named parts |
| `bb_skin` | lays the picture over a model that is built already: `view` for all of it at once, `faces` for single sides seen at an angle |
| `bb_match` | picture, model and difference from the same side, with two numbers |

| File | What it does |
| --- | --- |
| `cutout.ts` | background, soft shine, holes; for photos a rough outline that is pulled in to the thing. Pixel art without an empty pixel is a tile, all of it belongs to it |
| `sprite.ts` | finds pixel art, also enlarged, and brings it back to its own size |
| `grid.ts` | the model grid on the picture at any angle; which pixels are filled, tips included |
| `palette.ts`, `shade.ts` | materials, ramps, shades in clusters instead of noise, the drawn outline left out |
| `finish.ts` | how a part is drawn: light and dark of the picture turned into the clear shapes of a blade, claw, plate, scale, wrap; colours of another material inside a part (a glowing crack) |
| `bolts.ts`, `effects.ts` | lines of light, and the `bb_effect` call that follows from them |
| `relief.ts` | thickness from outline and role (sharp, round, plate, flat), few boxes from that, the rest one flat drawing in the middle |
| `arm.ts` | blades, crescents, scythes: each of the two edges as a few straight runs with one box on each, both running into the tip |
| `round.ts` | discs, rings, and boards of upright planks inside a rim |
| `smooth.ts`, `slabs.ts` | style smooth: the outline as few straight runs, covered with long turned boxes; who owns which place, layers of thickness, symmetry, no two faces in one plane |
| `fit.ts`, `horn.ts`, `round.ts` | moves boxes until they lie on the outline as well as they can; claws as one chain from root to tip; discs and rings with 8 or 16 sides |
| `edges.ts` | stairs and loose bits in an outline, how rich a picture is |
| `spine.ts` | curved claws as a few straight pieces |
| `plan.ts` | everything about one trace before anything is changed |
| `skin.ts`, `wrap.ts` | the picture on sides of cubes |
| `match.ts`, `show.ts` | comparison and the pictures in the answers |
| `state.ts` | what is remembered in the project (`ext.reference`), so that work goes on after a restart |

## Decisions

- **Smooth is the default for pictures, pixel for sprites.** A greedy cover with boxes inside the outline leaves crumbs at corners and splinters in claws, so its boxes are then settled: each may stick out a little where it lacks a little elsewhere, and one that adds nothing goes. Seen from the front all boxes of a part show one drawing. Broad blades and spikes go another way: their edge comes first, one box along each straight run of it, and the inside is filled afterwards.
- **Ink between parts is nobody's.** Thin lines in the colour of the drawn outline are left out where two parts meet, and stay where they lie inside one, as seams or scales.
- **An area is drawn roughly.** What lies up to 3 px outside it and belongs to nobody goes to the nearest part, strips left over beside a part go to that part. Otherwise a claw gets the corners of the area instead of its own.
- **Claws** (role spike) are chains whose neighbours share a point in the middle of the claw. What the first chain leaves over (a hand with several claws) grows out of it as more chains.
- **Alike on both sides** in the picture means alike in the model, also when areas are drawn a little off.
- **The shape number of `bb_match`** is the outline less stairs and loose bits: a staircase with 91% of the outline gets about 50, clean slanted edges with the same outline about 90.
- **Without a word about detail the picture decides**: corners of the outline tell a plank from a clawed sword.
- **Sprites** keep every pixel from the front and, mirrored, from behind. Only thickness is added.
- **Thickness** follows the role: a blade is thin at its sharp sides and towards its free end, `over` parts stand out on both sides. On a weapon that cuts (a part with role blade, longer than wide) the numbers come from its length: `slim()` in the quality package, measured on hand-made weapons. Broad in the picture says nothing about depth. Steps are half pixels; the narrow sides show half of a painted pixel then.
- **Level of detail** decides size on the grid, number of thicknesses, smallest box and budget of cubes. The front outline stays the same whatever the budget is.
- **`pixels: 2`** (or `pixels` in the brief) samples the picture twice as finely for the texture. Shape and boxes stay. For this `flat.apply` and `flat/sheet.ts` know patches with several pixels per model pixel.
- **Every part is redrawn** (`finish`). Sampled pixels look like a photo that was scaled down. Kuwahara's filter makes calm patches, small ones join their neighbours, and form comes from what the part is. `finish: picture` keeps the samples.
- **Straight parts share one plane** for what is too fine for a box. Two planes 0.05 px apart open a slit seen from the side.
- **Fronts stay in one piece** on the texture, so a part can be repainted like any sprite.

## Known weak spots, and what was not tested

- A photo needs an outline by hand (`around`). There is no recognition of things, and nothing works out the angle a photo was taken from, so bodies are measured by eye.
- Claws below 3 px become stubs without `swell`. A curved edge made of straight boxes keeps small notches at their joints, on Java models (22.5 degrees) visibly so.
- Inside a smooth part the boxes lie over each other at odd angles. Painted from the front nobody sees it; who paints cube by cube does.
- For plain things (a pole, planks, a socket) one clean cube by hand looks better than a traced part.
- The back is a mirror image. What only the side would show has to be built.
- `bb_skin view` gives each cube its main material; a face with eyes and mouth has to be painted afterwards. It paints whole model pixels, also on a finer texture.
- Targets with box UV only (vanilla entities) cannot be traced, only skinned.
- Not tested: inside the game, Blockbench on Windows and macOS. One photograph was tried (a cup on wood, free of rights), as a body built with `bb_build`.
