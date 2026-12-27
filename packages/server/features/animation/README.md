# Animation

`bb_animate` makes a clip, `bb_keys` changes parts of one, `bb_motion` measures how it moves.

## How a clip is made

`compose.ts` is pure: snapshot in, keys out. The layers write into one `Stage` (every bone, four samples per tick), so each one
reacts to those before it:

1. **Poses** become keys: arrival by role, overshoot, settle, holds that creep, arcs. `overlap` and `lag` move bones apart. With a `hit`
   the tip of the chain lands on that tick and the body arrives earlier.
2. **Waves**: breathing (in faster than out), sines, single flicks.
3. **Walk** (`walk.ts`): the feet are planned first, then the body falls onto them.
4. **Planted feet** (`feet.ts`): legs are solved so that soles stay on the floor. A tilted foot stands on its edge. Stiff legs slide into the
   hip, legs with a shin bend.
5. **Steady** and **drag** (`drag.ts`): the head keeps its direction, loose parts hang on damped springs in world space.

`keys.ts` then writes the fewest keys that stay within about a tenth of a pixel. Authored keys that nothing else touched are kept as they are, so that
a person can go on editing them. Vanilla has no easings, so it gets straight pieces.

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

- `test/`: 63 tests without Blockbench.
- `tests/live/animation/export.live.ts`: idle, walk and attack for a fox (GeckoLib) and a brute with knees (vanilla). Exported files are played by two small players that
  follow the games' rules (`players.ts`) and stay within 0.05° and 0.005 px of what Blockbench shows. Pictures of the clips land in `.cache/anim-*.png`.
- `tests/live/animation/tools.live.ts`: undo and redo of whole clips, user edits, locks, the user's view, tick grid, Molang and sounds.

## Not verified

- Nothing has run inside Minecraft. The vanilla player follows our knowledge of `KeyframeAnimations`, not its source. Only the Mojang-mapped Java was read back, not the Yarn one.
- Thresholds in `analyse.ts`, default overshoot, stride and drag are chosen by eye on two bodies and the fixture.
- Walks: `biped` and `trot` were looked at. `walk`, `pace`, `bound`, six legs and knees that point backwards only pass their tests.
- Knees bend around the x axis only. There are no ankles: a foot tilts with its shin.
- Drag has no gravity and does not notice collisions. A tail can pass through a leg.
- Null objects with inverse kinematics, animation controllers and blend weights are neither read nor written. Sound and particle keys are kept, not made.
