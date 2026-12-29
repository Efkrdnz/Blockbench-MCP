# quality

The judge. Pure rules over a snapshot: same model, same answer, no Blockbench import and no tool that creates content.
`review(snapshot, options)` runs what fits the stage and sorts errors, tells and notes.

- **error**: broken in the game. Stops an export. Only the user can let one pass.
- **tell**: looks generated. Fix it, or waive it with a reason that the user can read.
- **note**: worth knowing, never pushed at the AI after a change, listed by `bb_review`.

`RULES` in `src/index.ts` holds all 53 with an `about` line each. A rule never rewards quantity: no minimum of cubes, colours or keys.

| File | Holds |
|---|---|
| `src/facts.ts` | What all rules share: cubes in world space, faces with their pixels as seen from outside, what is visible, colours in use |
| `src/space.ts`, `pixels.ts`, `motion.ts` | Overlap and outlines, order and light in pixels, timing of clips |
| `src/joined.ts` | Cubes that form one bent surface, and what the paint does at their borders |
| `src/geometry.ts`, `texture.ts`, `animation.ts` | The rules |
| `src/detail.ts` | The four levels of detail: usual and most cubes per kind, what the form is for, texture advice |
| `test/defects.ts` | 67 planted defects. Each must be found, on the right parts, and its clean pair must stay silent |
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

## One surface over several cubes

`tex.broken_surface` looks at bent chains: at least 4 cubes laid end to end, half of the joints or more turned, each touching at most three others, longer than
broad. It compares the lightness step between neighbouring pixels over a border with the step inside the cubes. Measured in December 2026:

| Chain | Over the border | Inside |
|---|---|---|
| Horns of painted MCDoom creatures (cacodemon, baron, cyberdemon, pain elemental) | 0.01 to 0.03 | 0.03 |
| The same mod, wings and jaws of overlapping plates | 0.15 to 0.19 | 0.04 to 0.06 |
| A generated ring of twelve pieces, each drawn by itself | 0.13 | 0.02 |
| The same ring painted with `surface` | 0.08 | 0.03 |

It speaks from three broken borders on, when they are at least half of all and the usual step is 0.08 or more. That hits none of the 66 painted MCDoom models (28 of them have such a
chain) and none of 160 vanilla skins. Straight stacks are left out: at 0 to 70% of their borders people leave a step too, so it says nothing about who
made the model. Cubes painted with `surface: "apart"` are never named.

## Thickness

`geo.thick` compares weapons and thin body parts with hand-made ones (`src/slim.ts`). Measured in December 2026, numbers only, as a share of the
length: 22 weapons with a blade or point from Soulslike Weaponry (CC0), cut into 48 slices.

| Seen from the edge | Middle | Most |
|---|---|---|
| Blade, usual thickness of the slices | 3 to 4% | 6% on small ones of 17 px, where it is 1 px |
| Thickest place, usually the guard | 5 to 8% | 12% on small ones |

Two of the 22 are above the limits, a saw blade and a mace. The first purple swords of our own trials had guards of 11 to 14%. `slim()` gives a usual and
a highest thickness for blade, guard, grip and claw, the usual one with half of what goes beyond 48 px; `bb_trace` builds the usual one. The round guard of a katana is as deep as wide, so only a lump of five
slices counts. Hammers, staffs, guns and shields are left out, and so is what bosses hold: 5 of 9 of those are slabs by hand too.
In vanilla ears are 1 px, fins 0 to 1, wing skin 0, capes 0 to 1; none of 168 creature and entity models made by hand is above the limit for thin parts. Rods inside a wing may be thicker. Whether names can be read decides what is judged: a sword
whose project, bones and brief never say so is not looked at.

## Bodies

A picture shows no depth, and a rule that asks for thin weapons turns a club into a board (it happened, December 2026). So the brief says what each main part is
seen along its length (`forms`: flat, square, round, around), and the checks follow it:

- `geo.flat_body`: a part that was called round or square needs a depth of 62% of its width or more, half way along its slices. What grows `around` a body has to stand
  out in at least four directions. Without `forms` the names decide, and only the plain case is reported: a club, mace, hammer or torch whose widest fifth has a depth
  below 33% of its width. None of 60 hand-made weapons and tools of the calibration set is hit. A model made from a picture without `forms` gets one tell that asks for them.
- `geo.thick` leaves declared bodies alone, and on a weapon with a large body it judges only what is flat by its word or is called a blade.
- `flat.edge_on`: fire and smoke whose planes all look one way.

## Detail levels

The brief says how much form the user wants: `plain`, `standard` (nothing said), `detailed`, `showpiece`. `src/detail.ts` is the one place with the numbers. A smooth traced picture has its own budget (`SMOOTH_MOST`, up to 145), because long slanted boxes are what makes its edges clean, and its boxes are not reported as crooked or thin.
Measured in December 2026 on shapes only: 100 vanilla models, 137 creatures and 46 weapons of mods made by hand (MCDoom, HWG, Gigeresque, Bosses of Mass
Destruction, Enderman Overhaul, Aquamirae), and the block models of Farmer's Delight and Quark.

| Cubes | 25% | half | 75% | 90% | 97% |
|---|---|---|---|---|---|
| Vanilla | 8 | 10 | 11 | 15 | 23 |
| Mod creatures, all | 16 | 34 | 63 | 85 | 106 |
| Mod creatures with 40 or more | 53 | 65 | 85 | 103 | 220 |
| Mod weapons | 14 | 19 | 38 | 97 | 156 |

- `geo.budget` follows the level. `limits.cubes` in the brief still wins.
- `geo.bare_sides` (detailed and showpiece only): share of the visible surface in the four largest sides that nothing covers or stands on. Vanilla has 26% in the
  middle, mod creatures of 60 to 99 cubes 7%, nine in ten of them below 14%. It asks for form, never for a number of cubes. Blocks are left out, their large sides are the style.
- `geo.silhouette_useless` gets louder with the level: above 30% of cubes that add nothing it is one tell. On good detailed models the middle is 8%.
- `geo.slab_limb` at every level: a large plain thigh or shoulder less than 2 px in front of the body. 0 of 92 vanilla models, 1 of 57 detailed ones.
- `geo.thin_limb` looks at the largest box of a bone, so the rim of a plate is no thin arm.
- Complaints at the matching level: `geo.bare_sides` 4 of 57 creatures, clutter 3 of 57. Above the budget are 7 of 57, all of them larger than what the level is for.

Limits for blocks above `standard` are a judgement: the block mods measured have no model between 17 and 56 cubes. Armour sets were left out,
those measured are half crumbs. The weapon numbers come from guns more than from blades.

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
node packages/quality/test/calibration/detail.ts detailed <folder with .geo.json files> ...
```

With rule names it also lists who was hit. Do this after changing a threshold.
