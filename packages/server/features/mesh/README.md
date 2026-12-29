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
| `forms.ts` | what a part is decides how it is built: blade, horn, tail, limb, grip, pommel, and the blocks of a trunk |
| `head.ts` | a head becomes skull, snout, jaw and ears or horns |
| `guess.ts` | names for a creature without a skeleton, from where its parts are |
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
- **Legs are straight boxes on top of each other**: thigh, shank, foot, cut where the leg gets thinner (`leg` in `forms.ts`). Turned pieces followed the
  muscles better, looked worse and came apart. They stand half a pixel out of the body, or they would vanish in its side.
- **A blade is two rows**, a thick back and a thin edge, each along its own side of the outline. So a straight edge with a round belly works.
- **Nothing floats.** What does not reach its holder grows, or moves there with all that hangs on it.
- **Surfaces are drawn, not sampled**: `finish` of the reference feature cleans the shades of each part. Points that no cube of their part covers do not
  colour its neighbours, so iron on wood stays iron.
- **Planes have their holes at once**, so `shape` paints them, and nothing else.
- **A renamed part is the same bone.** Calling `shape` again keeps its animations.
- **Movements only turn the bones** below the first. The file bends a skin over joints that the model does not have; copied positions tear stiff cubes apart.
  A bone aims at where its end lies in the file, a walk that walks away is put back on its spot and the speed is told.
- **A blade ends in a point**: its last piece stops earlier and one or two narrower ones go on (`point` in `bent.ts`).
- The numbers in `cast.ts` (`STEPS`), `open.ts` (`GROUPING`) and `group.ts` were set by eye on an animal, a dragon, a sabre and a street lantern.

## What fresh AIs did with it

Twelve runs with AIs that saw only the tools: a dragon, a lantern, and ten times the sabre or an animal, the last six on improved drafts. All ended in good models
(sabre 31 to 58 cubes, animal 37 to 85). **Of the ten, none kept a single cube of the draft where it was**, not even of the last one, which follows the outline of the file closely.
They say why: a model that somebody can call made needs a head, fur, claws and proportions that are decided, not measured.

What they did keep: the size, the division into parts with names and bones, most pivots, the materials and their places, the measurements on the rulers, and in
the last run the walk of the file. So `shape` is a proportioned skeleton with a stand-in for each part, and the texts say so. Do not tune it further in the hope
that it will be kept; tune the measuring, the joints and the movements.

## Weak spots

- Sizes come from the file. What a modder would exaggerate, a lamp, a head, a horn, stays as small and plain as it is there.
- The division into parts still depends on the size a file is opened at: at some sizes a paw or a shin is a part of its own, at others not.
- The front of a leg that leans in the file stands straight.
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
