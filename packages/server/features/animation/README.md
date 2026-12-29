# Animation

`bb_animate` makes a clip, `bb_keys` changes parts of one, `bb_motion` measures how it moves.

## How a clip is made

`compose.ts` is pure: snapshot in, keys out. The layers write into one `Stage` (every bone, four samples per tick), so each one
reacts to those before it:

1. **Poses** become keys: arrival by role, overshoot, settle, holds that creep, arcs. `overlap` and `lag` move bones apart. With a `hit`
   the bone that carries the blow lands on that tick and the body arrives earlier. `strikingChain` in `packages/quality/src/motion.ts` picks that bone:
   the outermost one that still adds a good part of the swing, never an ear, a tail or a leg unless the clip is named after it. `hit: "hammer"` names it instead.
   A held pose right after a strike also stops the bones and feet that only the strike moved. Bones it left alone go on.
   Strike poses in a row become one movement along the poses that only gets faster. A pose that would need the speed earlier is passed later, and the answer says when.
   Nothing overshoots into a pose that goes on.
2. **Waves**: breathing (in faster than out), sines, single flicks.
3. **Walk** (`walk.ts`): the feet are planned first, then the body falls onto them. `walk.speed` in blocks per tick decides the stride and, without a
   length, the ticks of a cycle: faster entities step quicker first, then further. The stride a leg takes by itself keeps it under 40 degrees and a flat sole
   without a foot bone under 25: long soles on short legs take small steps.
4. **Planted feet** (`feet.ts`): legs are solved so that soles stay on the floor. A tilted foot stands on its edge. Stiff legs slide into the
   hip, legs with a shin bend: on four legs the front knees forward and the hocks back, `walk.knee` for all, `knees` for single legs.
   A foot bone (known by its name or by a joint in the lowest third of the leg) stays level. In a walk its heel leaves last, by 6 to 22 degrees depending on
   the length of foot and leg, and its toes come up before it lands. Angles from poses tilt it over its toes or its heel.
5. **Steady** and **drag** (`drag.ts`): the head keeps its direction, loose parts hang on damped springs in world space.

`keys.ts` then writes the fewest keys that stay within about a tenth of a pixel. Authored keys that nothing else touched are kept as they are, so that
a person can go on editing them. Vanilla has no easings, so it gets straight pieces.

## The recipe

What `bb_animate` was given is kept in the project notes (`ext.animation.recipes`, by the clip's uuid, bones as handles), so `update: true` needs only what is different.
`packages/plugin/features/animation/recipes.ts` stores it together with a fingerprint of every track as Blockbench holds it.

- A track with another fingerprint was changed by hand, by `bb_keys` or by the user. It stays when the new recipe says the same about it as the old one. Otherwise the
  call is refused with the list, and `edits` says keep or drop. `replace` follows the same rule.
- Undo does not touch our notes. The last three recipes are kept, and the one that fits the clip best is used.
- Feet and loose parts are worked out from the recipe, not from tracks that were kept. A big change by hand can leave them behind.

## What the game does differently from Blockbench

Read in the source of the GeckoLib plugin 4.2.5 and of GeckoLib 4 (branches 1.20.1 and 1.21.1), and handled here:

- New clips snap to 24 per second, and exports round every key to that grid. Our clips use 20, edited ones get a grid that holds both.
- The GeckoLib plugin exports `step` keys as ordinary ones. We write jumps as keys with two values.
- Games take the curve from the key that is approached and do not look across the loop point. Blockbench does both differently for Catmull-Rom. We never
  write Catmull-Rom, `bake` replaces it.
- The easing called `step` is a staircase of five, not a hold. Use `ease: "hold"`.
- Blockbench's undo keeps the keys of bones that had none before and never shortens a clip. `packages/plugin/features/animation/undo.ts` repairs that. The
  rollback of the core needs the repair too: without it, a refused rework leaves the longer clip behind.

## Proof

- `test/`: 97 tests without Blockbench.
- `tests/live/animation/export.live.ts`: idle, walk and attack for a fox (GeckoLib) and a brute with knees (vanilla). Exported files are played by two small players that
  follow the games' rules (`players.ts`) and stay within 0.05° and 0.005 px of what Blockbench shows. Pictures of the clips land in `.cache/anim-*.png`.
- `tests/live/animation/tools.live.ts`: undo and redo of whole clips, recipes, user edits, locks, the user's view, tick grid, Molang and sounds.

## Not verified

- Nothing has run inside Minecraft. The vanilla player follows our knowledge of `KeyframeAnimations`, not its source. Only the Mojang-mapped Java was read back, not the Yarn one.
- Thresholds in `analyse.ts`, default overshoot, stride and drag are chosen by eye on two bodies and the fixture.
- Walks: `biped` and `trot` were looked at, with foot bones on an otter with long paws and on a tall bird with talons. `walk`, `pace`, `bound`, six legs only pass their tests.
- That a mob walks at 2.2 times the square of its movement speed attribute is worked out from the game's friction, not measured.
- Knees bend around the x axis only. Toes are not bent on their own: a foot rolls over its front edge as one piece.
- Drag has no gravity and does not notice collisions. A tail can pass through a leg.
- Null objects with inverse kinematics, animation controllers and blend weights are neither read nor written. Sound and particle keys are kept, not made.
