# flat: parts that are drawn, not built

`bb_draw` turns a drawing (`rows` of characters, `strokes` that get thinner, or both) into flat cubes that fit it, with their place on the
texture, painted, both sides right. The plugin half is `packages/plugin/features/flat`: one call, one undo step.

| File | What it does |
| --- | --- |
| `drawing.ts` | pixels of a drawing; strokes with hard edges; what is wrong with an outline (pinholes, specks, a full rectangle) |
| `place.ts` | which way a plane looks, which edge is held, how it leans; angles for the format |
| `plan.ts` | forms (single, cross, hash, fan, row, thick), joints, mirror, shells; everything about one call before anything is changed |
| `apart.ts` | drawings that lie in one plane are moved 0.1 px apart where painted pixels meet |
| `sheet.ts` | free places on the texture; the same drawing is stored once, also when mirrored |
| `thick.ts` | an outline cut into few boxes |
| `show.ts` | the two pictures in the answer |

## Why these styles

Counted in 144 mobs of the game (Mojang's bedrock-samples) and 148 blocks of two mods (Farmer's Delight, Quark), numbers only: 43 of the mobs and 63 of the blocks
have flat parts. Mobs: 159 planes, 81 painted on one side, 33 on both, of these 32 as exact mirror images; 64 of 69 second skins have holes. Blocks: 170 planes,
133 painted on both sides, turned by 0, 22.5 or 45 degrees. So: single planes, crosses, hashes, fans, rows, shells. `thick` is our own addition for blades.

## What differs per target

| | Blocks and items | GeckoLib 4 | Vanilla entity |
| --- | --- | --- | --- |
| Back of a face | not drawn, so both sides are painted | drawn; GeckoLib gives both sides of a flat cube the same normal, so both are painted | drawn; two painted sides flicker (MC-271229), so one side is painted |
| UV | per face, both sides on the same pixels | per face, the same | box UV |
| Angles | one axis, steps of 22.5 | free | free |
| Light | `shade: false` unless `light: shaded` | as the renderer has it | as the renderer has it |
| `thick` | yes | yes | no: box UV has no place for single faces |

`packages/quality/src/flat.ts` holds the checks: `flat.behind`, `flat.card`, `flat.hover`.

A `Picture` can carry further frames (`more`). `sheet.ts` then takes room for all of them at once and packs in half pixels when it is asked to; `features/effects` uses both.

## Known weak spots

- A plane is a line when seen from its edge. The tool names wings and free-standing planes for which this will show, it cannot change it.
- A cross seen from straight above is empty, as with the plants of the game.
- `uv.overlap` still notes a cross whose halves look along different axes, because it compares cubes and not drawings.
- `geo.budget` counts every plane and every box of a `thick` plate as a full cube.

## Not verified here

Nothing was run in a real game: light on thin planes, sorting of half transparent ones, the 0.1 px distance far away from the camera. The facts about
renderers come from the sources named above, not from a look at the screen.
