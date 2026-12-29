# Animation

`bb_animate` makes a clip, `bb_keys` changes parts of one, `bb_motion` measures how it moves.

## How a clip is made

`compose.ts` is pure: snapshot in, keys out. The layers write into one `Stage` (every bone, four samples per tick), so each one
reacts to those before it:

1. **Poses** become one movement (`compose.ts`, `flow.ts`): arrival by role, holds that creep, arcs. A pose on the way to the next one is passed, not visited: the
   speed carries through it. `overlap` and `lag` move bones apart. With a `hit` the bone that carries the blow lands on that tick and the body arrives earlier, for
   every blow of a combo by itself. `strikingChain` in `packages/quality/src/motion.ts` picks that bone, a weapon in the hand comes first, and `hit: "hammer"` names it.
   `soften` spreads every change of pace over 1.5 ticks (`smooth`), except on the tick of a blow. `shock` sends the recoil of a blow through the bones that carry it.
   A held pose right after a strike also stops the bones and feet that only the strike moved. Strike poses in a row become one movement that only gets faster.
   `overlap: 0` is a machine: nothing is softened and the keys are the poses.
2. **Neighbours** (`blend.ts`): `start` and `end` name another clip. It goes on moving while it is blended, so the pose and its pace fit on both sides. Feet step over, one side after
   the other, and whichever order leaves a foot on the floor most of the time.
3. **Waves**: breathing, sines, single flicks, and one wave running down a chain (`bones`, `step`, `grow`).
4. **Idle** (`body.ts`): breath through the trunk, weight from one leg to the other, a drifting head, all feet planted. No two periods are the same, and all fit the loop.
5. **Walk** (`walk.ts`): the feet are planned first, then the body falls onto them, and the trunk answers with a wave (`walk.spine`). `walk.speed` in blocks per tick
   decides the stride and, without a length, the ticks of a cycle. The stride a leg takes by itself keeps it under 40 degrees and a flat sole without a foot bone
   under 25: long soles on short legs take small steps.
6. **Planted feet** (`feet.ts`): legs are solved so that soles stay on the floor. A tilted foot stands on its edge. Stiff legs slide into the
   hip, legs with a shin bend: on four legs the front knees forward and the hocks back, `walk.knee` for all, `knees` for single legs.
   A foot bone (known by its name or by a joint in the lowest third of the leg) stays level. In a walk its heel leaves last and its toes come up before it lands.
   The body's keys are written first and the legs are solved again under what those keys play, so rounding above never moves a foot.
7. **Steady** and **drag** (`drag.ts`, `collide.ts`): the head keeps its direction, loose parts hang on damped springs in world space. They give way to boxes they do
   not touch at rest and to the floor, but only as far as they stay calm: what is pushed from two sides goes through a corner instead of flapping. A wide sheet swings to and fro but hardly turns in its own plane.

`keys.ts` then looks for few keys whose path and speed fit. Speed matters most: a path that is right to a tenth of a pixel still ticks when every key changes the pace.
The keys are Catmull-Rom at even distances where something moves, and straight ones around a blow. Authored keys that were calm already stay as they are.
`bb_keys` op `smooth` does the same to keys made by hand.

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
- Catmull-Rom: no game looks across the loop point. GeckoLib on 1.20.1 also takes the wrong neighbour on the left and brakes at every key, on 1.21.1 it is right, and
  versions before March 2025 play it as nonsense. `bb_export` therefore writes each clip for its game (`target/spline.ts`): formulas on 1.20.1, a spare key across the
  seam on 1.21.1 and in vanilla. **The file that Blockbench's own GeckoLib export writes does not have this**: it is right in Blockbench and jerks in the game.
- GeckoLib blends between clips in a straight line, bones without keys fall back in 5 ticks of their own, and a second controller replaces bones instead of adding.
  `seams.ts` measures what that does to the clips, and `bb_export` prints a controller that blends softly.
- The easing called `step` is a staircase of five, not a hold. Use `ease: "hold"`.
- Blockbench's undo keeps the keys of bones that had none before and never shortens a clip. `packages/plugin/features/animation/undo.ts` repairs that. The
  rollback of the core needs the repair too: without it, a refused rework leaves the longer clip behind.

## Proof

- `test/`: tests without Blockbench. `flow.test.ts` holds what makes clips smooth: pace through poses, combos, transitions, breathing on a stance, cloth, knees.
- `tests/live/animation/export.live.ts`: idle, walk and attack for a fox (GeckoLib) and a brute with knees (vanilla). Exported files are played by two small players that
  follow the games' rules (`players.ts`) and stay within 0.05° and 0.005 px of what Blockbench shows. Pictures of the clips land in `.cache/anim-*.png`.
- `tests/live/animation/tools.live.ts`: undo and redo of whole clips, recipes, user edits, locks, the user's view, tick grid, Molang and sounds.

## Not verified

- Nothing has run inside Minecraft. The vanilla player follows our knowledge of `KeyframeAnimations`, not its source. Only the Mojang-mapped Java was read back, not the Yarn one.
- Thresholds in `analyse.ts`, default overshoot, stride and drag are chosen by eye on a few bodies: a fox, an otter, a tall bird with a hammer, a sword and the fixtures.
- Walks: `biped` and `trot` were looked at, with foot bones on an otter with long paws and on a tall bird with talons. `walk`, `pace`, `bound`, six legs only pass their tests.
- That a mob walks at 2.2 times the square of its movement speed attribute is worked out from the game's friction, not measured.
- Knees bend around the x axis only. Toes are not bent on their own: a foot rolls over its front edge as one piece.
- Drag has no gravity. Collisions are pushes on the bone's corners: two loose parts do not notice each other, and cloth pressed from both sides still gets through.
- The controller code from `bb_export` compiles and runs in GeckoLib's own engine (see `target/README.md`), but it has not run inside the game.
- Null objects with inverse kinematics, Blockbench's animation controllers and blend weights are neither read nor written. Sound and particle keys are kept, not made.
