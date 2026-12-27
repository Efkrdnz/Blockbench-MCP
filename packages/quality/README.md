# quality

The judge. Pure rules over a snapshot: same model, same answer, no Blockbench import and no tool that creates content.
`review(snapshot, options)` runs what fits the stage and sorts errors, tells and notes.

- **error**: broken in the game. Stops an export. Only the user can let one pass.
- **tell**: looks generated. Fix it, or waive it with a reason that the user can read.
- **note**: worth knowing, never pushed at the AI after a change, listed by `bb_review`.

`RULES` in `src/index.ts` holds all 44 with an `about` line each. A rule never rewards quantity: no minimum of cubes, colours or keys.

| File | Holds |
|---|---|
| `src/facts.ts` | What all rules share: cubes in world space, faces with their pixels as seen from outside, what is visible, colours in use |
| `src/space.ts`, `pixels.ts`, `motion.ts` | Overlap and outlines, order and light in pixels, timing of clips |
| `src/geometry.ts`, `texture.ts`, `animation.ts` | The rules |
| `test/defects.ts` | 63 planted defects. Each must be found, on the right parts, and its clean pair must stay silent |
| `test/slop.ts` | Models built with the habits of generated work: dice noise, airbrush, stick limbs, everything keyed at once |
| `test/calibration/` | How often each rule complains about models that people made |

## False alarms

Share of hand-made samples with each result, December 2026. Only numbers are kept here, no assets.

| Set | Samples | Nothing to complain about | Middle number of errors and tells | With an error |
|---|---|---|---|---|
| Vanilla mobs, shape | 80 | 83% | 0 | 1% |
| Vanilla mobs, texture | 112 | 57% | 0 | 0% |
| Blocks of Farmer's Delight and Quark | 148 | 73% | 0 | 2% |
| Vanilla clips | 72 | 81% | 0 | 0% |
| Clips of one GeckoLib mod (MCDoom) | 221 | 70% | 0 | 0% |
| Generated habits (`slop.ts`) | 18 | 0% | 8 | 33% |

A rule that hits more than one clean sample in ten becomes a note. Three stay a tell above that line, each in one set only: `tex.soft_alpha` 11% of
vanilla skins (Bedrock stores data in alpha; 0 of 148 Java blocks), and on the MCDoom clips `anim.lost_bone` 12% and `anim.twinning` 11%
(4% and 6% on vanilla clips). Vanilla shapes painted again by formula are caught by a texture rule: noise 100%, speckle 95%, gradient 98%,
glow 96%, bevel 91%, flat 99%.

What calibration changed: "too little calm area" is gone, because vanilla would fail it too. Orphan pixels, tile seams, odd angles on mobs, many angles,
plain symmetry, missing wind-up, sliding feet, parts passing through each other, soft curves and off-tick keys are notes.

Later changes to the shape rules, measured again on 67 vanilla mobs and the same 148 blocks (81% and 77% without a complaint, before 81% and 73%):

- `geo.budget` has one number per kind: 30 cubes for a block or item, 40 for a creature. Of the 148 blocks one has more. A detailed GeckoLib mod
  (MCDoom) has 75 in the middle, so 40 is a question to answer in the brief, not a verdict. It points at no part and names only cubes that show
  neither in the outline nor in relief.
- `geo.silhouette_useless` spares whatever stands 1 px or more in front of what is behind it over at least 3 px²: slats, belts, eyes.
- `geo.zfight` lists all pairs in one finding. While nothing is painted every patch from 0.1 px² counts; on a painted model those below 4 px² are notes. A folder in a block model is no bone.
- `geo.subpixel` lets turned cubes and those that touch one sit between the pixels. It also finds box UV cubes a hair under a whole size, which GeckoLib rounds down.
- Cubes that continue each other in a curve (turned, touching, one axis in common) may have crooked and many angles.
- `geo.zfight` counts no face that lies inside another cube, even if that cube has its hidden side switched off.

**What these numbers do not show**

- The thresholds were tuned on the same samples. There is no held-out set, so expect more false alarms on other styles.
- The generated samples were written for this test. No collection of real AI output was measured.
- Vanilla has only 2 attack clips among the 72, so the attack rules rest on little. Cube names could not be measured, the files have none.
- A model without findings is not a good model. Theme and taste stay with the look and the user.

### Measure again

Clones of public repositories, read locally. Results go to `.cache/calibration`, which git ignores.

```
BBMCP_BEDROCK_PACK=<Mojang/bedrock-samples>/resource_pack npm run live -- collect
BBMCP_GECKO_MODS=<a mod>/src/main/resources/assets/<id> npm run live -- collect
BBMCP_BLOCK_MODS=farmersdelight=<clone>,quark=<clone> node packages/quality/test/calibration/measure.ts [rule ...]
```

With rule names it also lists who was hit. Do this after changing a threshold.
