# Quality tools

`bb_brief` holds the idea and the work stage, `bb_review` judges, `bb_waive` keeps a finding on purpose. The rules live in `packages/quality`.
Brief, stage and waivers are project notes: saved in the .bbmodel, no undo steps.

- **After every change** the rules for the touched areas run. Only new errors and tells are reported, four at most, plus the rules that are solved now. What was wrong
  before the first change of this session is not news; `bb_review` shows it.
- **Level of detail:** `detail` in `bb_brief` comes from the user's words and moves everything with it: what the form stage is for, the number of cubes from which checks
  speak up, which checks run, and the advice on texture size. The levels live in `packages/quality/src/detail.ts`. Left out it is `standard`.
- **Outline gate:** moving to `colour_block` or later, and `bb_paint` while a declared stage is still before it, needs a `bb_look` at the silhouette of the current shape from
  two sides. Changing the shape afterwards closes it again. Models without a declared stage can be painted freely.
- **Export gate:** `bb_export` is refused while an error stands. `check_only` passes. Whether the target can load the model (`geo.bounds`, `geo.odd_angle`, `rig.names`) is left
  to the export, which knows the target that was asked for.
- **Waivers** cover the parts that were affected when they were given. An error needs `user_approved`.

`tests/live/quality/pipeline.live.ts` walks from the brief to exported files with the real tools of the other features. It skips itself while one is missing.

## Not verified

- Two AIs without any hint got the same golem as a task, once plain and once as a boss "as detailed as possible". They chose `standard` and `showpiece` and built 19 and 172
  cubes. That is one pair of runs, with one model.
- `user_approved` is the AI's word. The server cannot see what the user said.
- Nothing was looked at in the game.
- With 200 cubes one more change takes about 270 ms here, 60 to 130 ms of that are the rules. Larger models were not timed.
