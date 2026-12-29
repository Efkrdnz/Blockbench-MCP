# target: Minecraft output

`bb_target` (what the model is for), `bb_export` (files into a mod) and `bb_display` (how an item is held and shown).
Owned by session 7. The plugin half is `packages/plugin/features/target`.

## An export is read back before it is written

Every file is read again the way the game reads it and compared with the open model: each textured face by its corners
and UV, each bone by its place and rotation, each animated channel on every tick. A difference stops the export and is
named. Curves a game would play differently are written as one key per tick, thinned out where the line is straight.

| Target | Files | Read back like |
| --- | --- | --- |
| `java_block.*` | model JSON with display values, textures, `.mcmeta`; for blocks a starter blockstate and item model | vanilla block models |
| `geckolib4.*` | `geo`, `animation`, texture; for items the item model with display values | GeckoLib 4.8 on that version |
| `vanilla_entity.*` | model class, animation class, texture; Mojang or Yarn names | `ModelPart` and `AnimationDefinition` |

Differences worth knowing, found in the sources of both versions and handled here:

- Blockbench moves keys to its 24 per second when it exports. These files keep the exact tick.
- GeckoLib 4 has no `bezier`, the GeckoLib plugin drops `step`, and GeckoLib on 1.20.1 bends `catmullrom` curves with the
  wrong neighbour. Blockbench carries such a curve over the seam of a loop, no GeckoLib does.
- Blockbench's own Java export does not compile on 1.21.1. `bezier`, `step` and easings have no vanilla counterpart.
- An animated bone called `root` is only possible in vanilla when it is the single top bone.

Files changed by hand since the last export are never replaced without `overwrite`. Starter files are written once.

## Blocks in the world

- **cullface** is set in the file, not in the project, on faces that lie on the border of the block, look outward and do not hang over its edge.
  One that is set stays. Items get none.
- **`facing: true`** writes the blockstate with four directions (y 0, 90, 180, 270). Without it `sides.ts` compares the four sides in patches of 4x4 px,
  so that grain does not count, and the answer says when the front is another picture than a side. A starter file that still is ours letter by letter is renewed.
- **The code** (`blockCode.ts`): noOcclusion, the facing property and a VoxelShape of one to three boxes, turned for each direction. Said once per session.

- **render_type**: a model for Forge or NeoForge with empty pixels gets `minecraft:cutout`, with half transparent ones `minecraft:translucent`. Elsewhere the
  answer has the line for `BlockRenderLayerMap`. Entities need nothing: vanilla models and GeckoLib 4 draw with `entityCutoutNoCull` unless told otherwise.
- **ambientocclusion: false** for a model made only of flat drawings without shade, as the plants of the game have it, and a word about `noCollission`.

`causes.ts` names why box UV went wrong, with the `bb_edit` call that repairs it: a size a hair under a whole number, a cube whose `to` lies before its `from`.
A size that differs from a whole number only by rounding noise (below 1e-7) is written whole: GeckoLib would round it down, Blockbench does not.

## Glow

A picture called `*_glowmask`, `*_eyes` or `*_emissive`, or one with Blockbench's emissive mode, is a glow mask as long as it
lies on no face. `bb_texture glow` makes them.

| Target | File | What shows it |
| --- | --- | --- |
| `geckolib4.*` | `<texture>_glowmask.png` beside the texture | `AutoGlowingGeoLayer`, which finds it by this name |
| `vanilla_entity.*` | `<texture>_eyes.png` | `EyesLayer`, in Yarn `EyesFeatureRenderer`; adds its colour, so black shows nothing |
| `java_block.*`, Forge and NeoForge | `<texture>_emissive.png` | the export: faces with shining pixels are written a second time with the mask and `forge_data` / `neoforge_data` light 15 |
| `java_block.*`, elsewhere | the same | nothing. The game has no such thing, and the answer says so |

## Effects

Parts of `bb_effect` are known by the note `ext.effects` in the project and by their names.

- **Block and item models**: elements of a glowing effect get light 15, no shade, and the model `render_type` cutout. For Fabric the answer says that it does not shine.
- **GeckoLib**: texture and mask are strips of the same size. Only the texture gets a `.mcmeta`; frames that are not square carry `width` and `height`.
- **Entities of the game**: `<texture>_fx_1..N.png`, `<Name>EffectLayer.java` that changes the picture with the age of the entity, and the line that adds it.
  The body's own texture is written without the pixels of the frames.
- Effect planes count neither for the VoxelShape of a block nor as a free colour that somebody forgot.

## Display values

`fit: handheld` starts from vanilla's `item/handheld` values: the fist closes at the same place, the blade points the same way,
and the edge lies where an axe has its own. `edge` names that side of the model; without it the side that stands out furthest
from the grip is taken. In first person the item then leans back and moves in, as little as needed, until nothing leaves the
picture at the sides or the top. `stage.ts` in the plugin half holds the game's own chain of moves for both the picture and
the measuring.

The inventory picture also holds the slot as the game draws it at GUI scale 4, 2 and 1, without smoothing.

## Not verified here

Checked with GeckoLib's own engine (its source for 1.20.1 and 1.21.1, with stand-ins for the game's classes): a creature with 136 cubes, a fox and an
otter. The code of `controller.ts` compiles, every corner and its place on the texture is where Blockbench has it, and every clip turns the bones as
Blockbench does, within 0.08 degrees. For 1.20.1 the small library that evaluates expressions was a stand-in too. An attack that starts while another
blend runs can show one bone wrong for one picture, seldom; that is GeckoLib's own.

Nothing below was run in a real game; the checks follow the published sources.

- The files loaded by Minecraft 1.20.1 and 1.21.1, with and without GeckoLib, and the look of the result.
- The Java classes compiled against Minecraft itself. They compile and run against stand-ins for the classes they use
  (`test/stubs.ts`), for both versions and both sets of names.
- The lines of code for blocks: they compile and run against stand-ins too. GeckoLib turns a block by the same facing property (its `GeoBlockRenderer`).
- The poses of `bb_display` in the hand of a real player. The picture follows the game's own steps without its shading.
- The glow layers and the bright faces. Names and keys follow the GeckoLib 4 wiki and the Forge and NeoForge documentation.
- Expressions (Molang) in animations: only the game can evaluate them. The export lists the channels.
- GeckoLib 5.

The easing curves and the way keys are read follow GeckoLib 4 (MIT, Copyright (c) 2026 GeckoLib); its code is not copied.
