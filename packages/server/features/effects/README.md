# effects: energy, fire and light that move

`bb_effect` draws lightning, auras, flames, sparks, smoke and slashes frame by frame and puts them on a few flat planes that fit the
model. The plugin half is `packages/plugin/features/effects`: one call, one undo step.

| File | What it does |
| --- | --- |
| `schema.ts` | what can be asked for |
| `body.ts` | measures the named parts in the frame of their bone: what lies inside, the shadow on a plane, corners |
| `sheets.ts` | where planes go, by the form of the body (thin, rod, bulky), and how far the format lets them reach |
| `brush.ts` | dice with a seed, a layer with three levels, jagged lines |
| `gas.ts` | fire and aura: gas that is followed back to the edge where it left |
| `kinds.ts` | the drawings: what each kind does from frame to frame |
| `plan.ts` | everything about one call before anything is changed; the note about each effect |
| `show.ts` | the model at one moment of the game, the picture in the answer, the GIF |
| `play.ts` | what the game makes of it, in one or two sentences |

## How it sits

- **rim**: a plane through the middle. Only what lies outside the outline is drawn, so nothing cuts through the body.
- **skin**: 0.3 px over a flat side, where that side is open. Bolts run here.
- **spine**: across a thin body and leaning with it, for the view from its edge.
- **lean**: fire and aura on a thin body. Two sheets per edge, held there and tilted about 20 degrees (22.5 in block and item models) to opposite sides. A bent edge is cut into straight pieces.
  An edge bent too much for that gets the rim alone.
- **free**: `at` and `size`, one plane or a cross.

Planes that would share a place with another drawing step aside by 0.1 px. Nothing is drawn below the floor of a body that stands on it.

## How it moves

Three flat levels: edge, middle, core. A bolt lives four steps (thick, thin, broken, gone) and the next one takes another way. Everything else moves by whole
turns within the loop, so the last frame leads into the first. The seed makes the same call give the same drawing.

### Fire

`gas.ts` draws no tongues. For each pixel it goes back through the draught, step by step, to the pixel on the edge where the gas left, and how long ago that was. The heat there and then, minus
what was lost on the way, is one of five levels. So roots are broad, tips pointed, the light sits at the root, and pieces tear off by themselves. The draught runs out from the edge, bends into `flow`,
has a few weak eddies and never points back. An earlier version drew cords along a middle line; people took them for tentacles. `test/effects.test.ts` holds what makes the difference: more area and more
heat near the edge, no jump where the loop closes, no straight cut at the border of the format.

## Where the frames lie

| | Block and item models | GeckoLib 4 | Entities of the game |
| --- | --- | --- | --- |
| Texture | one of its own per effect, frames below each other, 1 or 2 pixels per model pixel | the model's own, every frame a full copy; glow mask of the same size | `<texture>_fx_1`..`_fx_N`, one per frame |
| Moves by | `.mcmeta` | `.mcmeta` (`AnimatableTexture`), rhythm of the mask from the texture | a layer class that the export writes |
| Full light | `forge_data` / `neoforge_data` on the faces of the effect. Fabric: none | `AutoGlowingGeoLayer` | `RenderType.eyes`: adds light |

`meta.ext.effects[name]` holds kind, frames, frametime, glow and the texture. The export (`features/target`) goes by that note and by the part names `<name>_<number>`.

## Known weak spots

- All planes hang on one bone. Limbs that move away leave an effect around the whole body behind; give each limb its own.
- All copies of a model flicker in step. That is how animated textures work.
- Fire less than 8 pixels high is a row of blocks. The answer says so.
- Around a thick body the planes that look at the viewer edge-on show as thin needles.
- Smoke is the weakest kind; a particle does it better.
- From the edge a blade shows less than from its face: one plane, so one arc at a time.
- On a head, bolts can cross the eyes. Name other parts.
- A block or item model ends at 32: effects around a tip near it are cut off, and the answer says so.
- `tex.noise` takes the drawings for noise (request to S0).
- Vanilla light layers vanish in front of something white, and dark edge colours are faint.

## Not verified here

Nothing was run in a real game: the pace, the full light, sorting in water or behind glass, shader packs. Facts about GeckoLib come from its source (branches for 1.20.1 and
1.21.1), those about Forge and NeoForge from their documentation. The layer class compiles and runs against stand-ins for the classes of the game (`target/test/stubs.ts`).
