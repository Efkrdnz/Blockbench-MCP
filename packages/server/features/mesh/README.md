# mesh: a 3D file becomes a Minecraft model

`bb_mesh` reads a file (GLB, glTF, binary FBX, OBJ, STL, PLY), says what it found and what it had to assume, and divides it into parts that the AI names and
corrects. `bb_cast` makes cubes of the parts (`shape`), brings the colours over (`colour`) and the movements of a skeleton (`motion`). Files stay where they
are: the server reads the path the user gave. The plugin half only decodes pictures, because Electron can and Node cannot.

| File | What it does |
| --- | --- |
| `load/` | one loader per file type, all end in `SourceMesh` (`source.ts`) |
| `stage.ts` | upright, facing north, the wanted size, on the floor |
| `volume.ts` | which cells are inside, for hollow, open, inverted and overlapping surfaces; thin skins |
| `atoms.ts` | smallest pieces: joints, else objects and loose pieces, cut where something grows out of a lump; left and right alike |
| `group.ts` | which pieces are one part, what hangs on what, names |
| `parts.ts` | what the AI changes: cut, split, join, rename, parent, set |
| `fit.ts`, `frame.ts`, `bent.ts`, `cast.ts` | few boxes per part: whole pixels, turned as the part leans, a row where it bends, planes where it is thin |
| `axes.ts` | foot, post and cap share an axis, nearly square is square, blocks stay in their room |
| `space.ts` | boxes that must touch, must not flicker |
| `shape.ts`, `plan.ts` | through the ordinary `bb_build` plan, so undo, checks and the user's own edits work as always |
| `bake.ts`, `colour.ts` | colour of each texture pixel from the surface behind it, then a few ramps in clean patches |
| `glow.ts` | what shines in the file, and where |
| `motion.ts`, `keys.ts` | clips of the skeleton on the bones of the model, with few keys |
| `picture.ts`, `show.ts` | file and model side by side, rulers, how much of the outlines agrees |

## Decisions

- **Cells are only for measuring.** The solid has 2 or 4 cells to a pixel; the model is made of boxes that each win a contest for how much they cover against
  how much air they take in. A box after the first has to stick out by about a pixel, or it is paint. So nothing ends as a heap of voxels.
- **The AI is the one who knows.** Without a skeleton or names a file only gives `part1`, `part2`. The tool says so and shows rulers; `parts` is meant to be used.
- **A pair stays a pair.** What is alike left and right is cut and built alike, down to the pixel.
- **Limbs, sails and other objects of the file are not swallowed** by the body, even where one box would hold both.
- **Legs bend once.** More turned boxes follow the muscles better and look worse.
- **Planes have their holes at once**, so `shape` paints them, and nothing else.
- **A renamed part is the same bone.** Calling `shape` again keeps its animations.
- **Movements only turn the bones** below the first. The file bends a skin over joints that the model does not have; copied positions tear stiff cubes apart.
  A bone aims at where its end lies in the file, a walk that walks away is put back on its spot and the speed is told.
- **A blade ends in a point**: its last piece stops earlier and one or two narrower ones go on (`point` in `bent.ts`).
- The numbers in `cast.ts` (`STEPS`), `open.ts` (`GROUPING`) and `group.ts` were set by eye on a fox, a dragon, a sabre and a street lantern.

## What two fresh AIs did with it

Two AIs that saw only the tools turned the dragon (69 cubes) and the lantern (26 cubes) into good models. Both used `bb_mesh` to measure, to name parts and to
compare, and took the palette, but rebuilt most cubes by hand: the boxes of `shape` were off by a pixel here and there and too plain. The fixes that followed
(shared axes, part edits in one call, clearer texts) have not been tried by a fresh AI again. So `shape` is a start, and the measuring is worth as much as it.

## Weak spots

- Sizes come from the file. What a modder would exaggerate, a lamp, a head, a horn, stays as small and plain as it is there.
- Dark things of one material, like the iron bands on a wooden post, can end up as the darkest shade of the wood.

- Faces: eyes and mouths are smaller than a pixel in most files. They come out as a patch or not at all and have to be painted by hand.
- Noise in the source (dirt, painted light) becomes patches. Fewer ramps help, material steps of `bb_paint` over them help more.
- What lies behind a frame, such as glass, takes the colour of the frame.
- Blocks may only turn by 22.5 degrees about one axis: braces and curves become steps there.
- A creature that stands askew in the file, or holds its limbs together, is divided badly. `split` with lines is the tool for that.
- Opening a large creature takes 4 to 8 seconds, mostly in `group.ts`.

## Not read

Draco and meshopt compression, text FBX and FBX before 7.0, `.blend`, `.max`, `.usd`: the error says how to export instead. Blend shapes, KTX2, TGA, DDS and
PSD pictures are left out with a note.

## Not verified

FBX files from Maya, 3ds Max and Mixamo (only from Blender 5 and built by hand), Windows paths, and how any of it looks in the running game.
