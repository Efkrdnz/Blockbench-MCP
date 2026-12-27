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

## Glow

A picture called `*_glowmask`, `*_eyes` or `*_emissive`, or one with Blockbench's emissive mode, is a glow mask as long as it
lies on no face. `bb_texture glow` makes them.

| Target | File | What shows it |
| --- | --- | --- |
| `geckolib4.*` | `<texture>_glowmask.png` beside the texture | `AutoGlowingGeoLayer`, which finds it by this name |
| `vanilla_entity.*` | `<texture>_eyes.png` | `EyesLayer`, in Yarn `EyesFeatureRenderer`; adds its colour, so black shows nothing |
| `java_block.*`, Forge and NeoForge | `<texture>_emissive.png` | the export: faces with shining pixels are written a second time with the mask and `forge_data` / `neoforge_data` light 15 |
| `java_block.*`, elsewhere | the same | nothing. The game has no such thing, and the answer says so |

## Display values

`fit: handheld` starts from vanilla's `item/handheld` values: the fist closes at the same place, the blade points the same way,
and the edge lies where an axe has its own. `edge` names that side of the model; without it the side that stands out furthest
from the grip is taken. In first person the item then leans back and moves in, as little as needed, until nothing leaves the
picture at the sides or the top. `stage.ts` in the plugin half holds the game's own chain of moves for both the picture and
the measuring.

## Not verified here

Nothing below was run in a real game; the checks follow the published sources.

- The files loaded by Minecraft 1.20.1 and 1.21.1, with and without GeckoLib, and the look of the result.
- The Java classes compiled against Minecraft itself. They compile and run against stand-ins for the classes they use
  (`test/stubs.ts`), for both versions and both sets of names.
- The poses of `bb_display` in the hand of a real player. The picture follows the game's own steps without its shading.
- The glow layers and the bright faces. Names and keys follow the GeckoLib 4 wiki and the Forge and NeoForge documentation.
- Expressions (Molang) in animations: only the game can evaluate them. The export lists the channels.
- GeckoLib 5.

The easing curves and the way keys are read follow GeckoLib 4 (MIT, Copyright (c) 2026 GeckoLib); its code is not copied.
