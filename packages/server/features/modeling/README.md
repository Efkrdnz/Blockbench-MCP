# Modelling

`bb_build`, `bb_edit` and `bb_measure`. Everything that needs thinking happens in this folder, in plain TypeScript that
runs without Blockbench. The plugin half (`packages/plugin/features/modeling`) receives a finished list of facts and
carries it out in one transaction.

```
snapshot -> Draft -> tool logic changes the draft -> change() -> modeling.apply -> one undo step
```

| File | |
|---|---|
| `draft.ts` | the model as it should be, and the difference to the model as it is |
| `build.ts`, `edit.ts` | what the two writing tools do to a draft |
| `joints.ts` | where a part turns |
| `chain.ts` | horns, tails and branches: a bent, tapering row of cubes |
| `blade.ts` | fangs, claws and tusks: two rows, back and edge, with smooth outlines |
| `sword.ts` | long blades: a thick back and a thin edge, each along its own outline, and a closed point |
| `rows.ts` | `repeat` (rows, arches, rings) and `trim` (raised borders), written out as ordinary cubes |
| `uv.ts` | what a new size does to the texture area |
| `mirror.ts`, `names.ts` | the other side, and which name belongs to which side |
| `snap.ts` | whole pixels, half-pixel positions, angles and bounds of the target |
| `spec.ts` | a model as input for `bb_build` |
| `measure.ts`, `ruler.ts` | proportions next to vanilla, joints, contact, symmetry |

If the model changes between reading and writing, the plugin answers `stale` and the plan is made again.

## Decisions

- **Joints are derived.** A head or leg turns in the middle of the area where it meets the body, a hanging arm half its
  thickness below its upper end and up to one pixel inside. Checked against 461 pivots of the vanilla presets that ship with
  Blockbench: 68% within one pixel, 83% within two. Most of the rest are pivots vanilla put at the origin or far away.
- **A flat part on another one is a question.** Jaw, lid, ear or wing: the tool says that it cannot know the hinge edge.
- **The parent is not always the neighbour.** A front leg inside `body` may touch only `chest`. Then the joint is found at the
  chest, and the answer says that the leg hangs in the wrong bone. Up to one pixel away from its parent a part still belongs there.
- **Bends close by overlap.** Two boxes that turn against each other meet in one corner on the outside of the bend; a thinner one
  starts just inside the thicker one. Equal widths would flicker in the overlap, so one of them sits 0.05 further to the side.
  Inflate would do the same to its outline.
  The number asked for is the length of the cube, so that sizes stay whole; the overlap makes the curve a little shorter.
- **A blade is two rows.** A box cannot taper, so one row that gets thinner has a step on the inner side at every gentle bend. The
  back follows the outer line, the edge the inner one, and the edge bends one step later: while it lags the lines run together and
  the blade narrows. `blade.ts` tries pairs of lines, the most even ones first, fills them with whole-pixel boxes, adds one behind
  both rows where they leave a hole, and takes the first pair that needs no extra box. Overlapping boxes sit up to 0.2 px apart
  sideways. Only the free end of the point is thinner, so the flat sides stay flat. What cannot narrow in the length given is refused, or gets up to 3 px more or less.
- **A sword is an outline first.** Tried side by side: whole-pixel steps read as stacked blocks, short 22.5 degree pieces between straight ones
  as a snake, one bare joint as a bent plank. Steps of a quarter pixel are below what the eye finds at arm's length, but a whole curve of them
  takes 23 cubes a row. So the arc has one joint, where the curve has turned by half of the step, and leaves the line by quarter pixels to one
  side before it and to the other behind it: 10 to 14 cubes a row, never more than 0.3 px beside the curve (`arc()`, `arc: false` for the bare
  joint). The material `blade` of bb_paint closes the ledges, a plain fill leaves dark lines there. Where angles are free there is a joint every 5 px. `sword.ts` picks whole-pixel pieces that follow the wanted curve, sets two
  slopes and a cap turned by 45 degrees on top, and closes what is left behind them with columns along the blade. The edge is half as thick
  as the back and reaches into it, so its inner side never shows. It tries a few lengths and takes the first that closes.
- **Too long is answered with a number.** A blade or sword outside of what the target holds is planned again, shorter, until it fits. Sword cubes turn
  around their own middle, which needs the least room.
- **Whole sizes stay whole as the format reads them.** GeckoLib rounds `to - from` down, and 16.5175 - 15.5175 is a hair less than 1.
  Such a box UV cube moves by 0.0001. Too little to see, so it is not reported.
- **Replacing keeps twins.** The mirrored cubes of a rebuilt part are reshaped, not made anew, so they keep their UV.
- **Blocks bend as far as they like, in steps of 22.5 degrees.** Beyond 45 the box lies on its side and turns by the rest.
- **Rows are for detail that costs little.** `repeat` makes name_1, name_2, ... On another cube the whole row is centred. `longer` keeps teeth and spines uneven, `skip` leaves a gap.
  Tilted copies that overlap share planes, so every second and third one sits 0.05 further along the tilt axis. In `around` the copies turn about one point.
- **A border belongs to its plate.** `trim` copies angle and pivot of the cube, and its strips meet without overlapping. Outer sides run on flush.
- **How many cubes is not decided here.** The level of detail in the brief is, and the quality rules hold the numbers.
- **One voice per subject.** The number of cubes and empty names are judged by the quality rules only. A name that Java cannot
  use is changed and reported, never refused.
- **`from` in bb_edit places a cube like bb_build does.** Its pivot comes along. A turned cube that only grows keeps its pivot.
- **Entity angles snap to 0.5 degrees, and a turned cube there keeps a tenth of a pixel**: it lies between the pixels anyway, and two boxes along an edge have to meet. Before it was 2.5 degrees, block angles to what 1.20.1 and 1.21.1 load. More than 11.25 degrees away, or a
  second axis, is refused instead of guessed.
- **Rows that bend may have half pixels where angles are free**, for segments and for the thickness of `blade`: 3.5, 3, 2.5 is a claw, 4, 3, 2 a staircase. Box UV rounds
  such sizes down, so the row gets a UV for each side, and where the format cannot do that sizes stay whole.
- **Mirroring again reshapes the twin and keeps the rest of it**, so one deliberate difference survives.
- **Left is -x.** Names on the wrong side are called out.
- **The ruler holds numbers only**, no model data.

## Not verified

- Nothing was loaded in Minecraft. Whether a model works in game is for the export feature.
- Meshes, texture meshes and armatures are moved and removed with their bone, but only locators were tested.

## Known limits

- A chain bends in one plane. For a corkscrew horn use `bones` and turn them, or build two chains.
- A step in thickness shows as a ledge on the inside of a gentle bend of `segments`. Bends of 30 to 45 degrees hide 1 px, and
  `blade` has none. The answer says once where a chain steps in.
- A blade needs bends to narrow: 45 degrees in all, 67 or more when it is short and wide. It is stiff, bones stay with `segments`.
- `bb_measure spec` covers bones and cubes. Render order, `rescale`, light emission and other settings the contract does not
  know are kept by copy and mirror, but not by a spec.
- A sword on a block narrows only together with a curve: 22.5 degrees in a straight blade make a bottle. With a curve the tip is always `slant`.
- Seen through a magnifying glass a sword can have slits below 0.1 px near the point. Larger ones are reported.
- Two bones with the same name cannot be told apart in a spec: rename one first.
- Mirroring does not copy animations or locators.
