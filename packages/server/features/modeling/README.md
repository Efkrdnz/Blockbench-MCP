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
- **Entity angles snap to 2.5 degrees**, block angles to what 1.20.1 and 1.21.1 load. More than 11.25 degrees away, or a
  second axis, is refused instead of guessed.
- **Mirroring again reshapes the twin and keeps the rest of it**, so one deliberate difference survives.
- **Left is -x.** Names on the wrong side are called out.
- **The ruler holds numbers only**, no model data.

## Not verified

- Nothing was loaded in Minecraft. Whether a model works in game is for the export feature.
- No AI has used the tools on its own yet. The descriptions were tried by hand only.
- `usual` cube counts for creatures (8 to 25) are a starting value, not a measurement of modern mods.
- Meshes, texture meshes and armatures are moved and removed with their bone, but only locators were tested.

## Known limits

- `bb_measure spec` covers bones and cubes. Render order, `rescale`, light emission and other settings the contract does not
  know are kept by copy and mirror, but not by a spec.
- Two bones with the same name cannot be told apart in a spec: rename one first.
- Mirroring does not copy animations or locators.
