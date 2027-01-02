# Contract 1.1

Frozen on 27 December 2026. The code is the contract: `packages/contract/src`, `packages/server/core/api.ts` and
`packages/plugin/core/api.ts`. This page says what the types cannot.

Files under `packages/contract`, `packages/*/core`, `packages/*/features/core`, `scripts`, `tests/live/harness`, the root
configuration and the lockfile belong to the foundation. Need something changed there? Ask, do not patch.

## Shape

```
Claude Code / Codex  <-stdio->  server  <-WebSocket 127.0.0.1->  hub  <-WebSocket->  plugin in Blockbench
```

- The first server process also hosts the hub. Others join it, and one of them takes over when it ends.
- The plugin dials out. It never listens and never asks Blockbench for `fs`, `net` or `os`: those open a blocking dialog.
- The hub accepts only the origin `file://` or none, only 127.0.0.1 as host, and only the token from `~/.blockbench-mcp/token`.
- Disk access happens in the server (`ctx.files`), inside the folder it was started in or `BBMCP_ROOTS`.

## Words

| | |
|---|---|
| Handle | `name~uuid6`. Identity is the suffix. Tools accept a bare name when it is unique. |
| Units | pixels, degrees, ticks. Blockbench stores seconds; `toTicks` / `toSeconds` convert. |
| Sides | y up, front = north = -z. **A creature's own left is -x.** Blockbench and the GeckoLib templates agree on that. |
| Revision | counts up per project with every recorded change. Valid only together with the `epoch`; a new epoch means "read again". |
| Actor | `user`, `ai` (with client id) or `external` (changed outside the undo history, author unknown). |

## What the core does for every feature

You do not write code for any of this, and you cannot switch it off.

1. **One call, one undo step** named `AI: <label>`, containing exactly what changed.
2. **All or nothing.** An exception restores bones, cubes, order, UVs, pixels, layers, keyframes, project settings and notes.
   If anything is left over, the caller is told.
3. **Diff.** What the call did, with old and new values, goes into the answer.
4. **News.** What the user, another AI or an unknown author changed since this AI's last answer goes into the answer, once.
5. **Conflicts.** Changing a part that someone else changed since then is refused. This is measured from the start of the
   tool call, so reading inside your tool does not hide an edit from the AI.
6. **Locks.** Locked parts, and everything inside a locked bone, cannot change, arrive or leave.
7. **Patience.** Writes wait up to 4 seconds while the user drags or paints, then fail with `USER_BUSY`.
8. **3D view.** Refreshed from the diff.
9. **Tabs.** Work in a background project switches to it and back; the user keeps their tab.

## Writing a feature

A feature is a folder. Both halves are found by name at build time; no list needs editing.

```ts
// packages/plugin/features/modeling/index.ts      runs inside Blockbench
export default defineFeature({
  id: 'modeling',                                   // method names start with this
  methods: {
    'modeling.nudge': defineMethod<{ ref: string; by: Vec3 }, unknown>({
      mode: 'write',                                // read | write
      project: true,
      run({ ref, by }, ctx) {
        const cube = ctx.cube(ref);                 // look things up before the transaction
        ctx.transact({ label: `Nudge ${cube.name}` }, () => {
          cube.from = cube.from.map((v, i) => v + by[i]);
          cube.to = cube.to.map((v, i) => v + by[i]);
        });
      },
    }),
  },
});
```

```ts
// packages/server/features/modeling/index.ts       runs in Node, faces the AI
const nudge = defineTool({
  name: 'bb_nudge', title: '…', description: '…', scope: 'project', effect: 'write',
  input: { ref: z.string().describe('Cube handle'), by: vec3 },
  async run(input, ctx) {
    await ctx.call('modeling.nudge', input);        // one writing call per tool call
    return { text: 'Moved.' };                      // the diff is added for you
  },
});
export default defineFeature({ id: 'modeling', tools: [nudge] });
```

### Rules

- `transact` takes a **synchronous** function. Decode images and compute layouts first.
- Name the `textures` and `animations` you change in the options. Bones, cubes, UVs and project settings need no naming.
  Forgetting one is an error, not a silent loss. Deleting an animated bone changes its animations, so name them.
- At most one changing `ctx.call` per tool call. Otherwise one tool call becomes several undo steps; the server logs it.
- `ctx.snapshot()` in the plugin is the journal's own copy: read it, never write to it.
- Project notes (`brief`, `stage`, `waivers`, `palette`, `target`, `ext.<your id>`) go through `ctx.setMeta` or the method
  `core.meta`. They are saved in the .bbmodel and are not undo steps. `locks` can be set only by the panel, `core.setLocks`.
- Every adjustment of what was asked goes into `snapped`. Never adjust silently.
- Throw `ToolError(code, what, whatToDoNext)`. Bad input is refused as a whole before anything changes.
- Record in `ctx.session.looks` what the AI has been shown (`kind`, `views`, `rev`). The stage gates read it.
- `before` hooks may throw `GATE`. `after` hooks return findings. Both run in every project tool call, so keep them fast.
- Timers in the plugin come from `core.timers`. Those of the window slow down to one per second when it is hidden.

### Core methods any server feature may call

`core.snapshot`, `core.pixels`, `core.motion` (use `ctx.snapshot({ pixels, motion })` instead), `core.meta`, `core.undo`,
`core.compile`, `core.saved`, `core.new`, `core.load`, `core.select`, `core.ping`.

## Stages and gates

`brief → blockout → form → uv → colour_block → texture → anim_block → anim_polish → final`. Going back is always allowed.
Hard gates: no texture stage until this AI has looked at the current blockout, silhouette included; no export while an
error finding stands. Everything else is advice.

## Tools and owners

| Tools | Owner |
|---|---|
| bb_status, bb_project, bb_undo, bb_script | 0 Foundation |
| bb_context, bb_changes | 1 Live context |
| bb_look, bb_compare, bb_filmstrip | 2 Vision |
| bb_build, bb_edit, bb_measure | 3 Modelling |
| bb_uv, bb_palette, bb_paint, bb_texture | 4 UV and texture |
| bb_animate, bb_keys, bb_motion | 5 Animation |
| bb_brief, bb_review, bb_waive | 6 Quality |
| bb_target, bb_export, bb_display | 7 Minecraft output |
| bb_draw (`flat.apply` in the plugin) | flat styles, round 2 |
| bb_guide | craft notes, everybody |
| bb_effect (`effects.apply`) | effects, round 3. `ext.effects[name] = {kind, frames, frametime, glow, texture?}`, cubes are called `<name>_<number>` |
| bb_reference, bb_trace, bb_skin, bb_match | pictures, round 3. `ext.reference` |
| bb_weapon (`weapon.begin`, `weapon.fetch`, `weapon.place`) | weapons and tools from a file, `packages/kit`. `ext.weapon` holds the files and what the model looked like when it was built |
| bb_mesh, bb_cast | 3D files (GLB, FBX, OBJ, STL, PLY), round 3. `ext.mesh` |

`features/context`, `features/vision` and `features/modeling` hold thin first versions for the end-to-end test. Their owners
replace them completely, keeping the tool names.

## Changes since 1.0

1.1, with bb_weapon: a tool may say `review: false` (its work is checked by rules of its own) and an answer `quiet` (its text says what changed, so the
list of changes stays out).

1.1 only adds: older plugins and servers still understand each other.

- `project.display`: item display values. Edits in Blockbench's display mode are reported, and `transact` takes `displaySlots`.
- `Brief.detail`: how much form the user wants (plain, standard, detailed, showpiece). Absent means standard.
- `Brief.pixels`: texture pixels per model pixel, 1 or 2. Absent means 1.
- `Texture.frameOrder`, `Texture.frameInterpolate` and `TextureLayer.hash`: play order, blending, and paint on hidden or covered layers count as changes.
- In formats with one texture, `faces.*.texture` is no field of a cube any more: a new texture used to mark every cube, and one locked cube blocked it.
- `boxUvFaces(size, offset, mirror, floats)`: vanilla Java entities read fractional sizes as they are, GeckoLib rounds them down.
- GeckoLib targets: `interpolations` lists what the export keeps as clean keys (linear, catmullrom, step). Bezier is written as one key per tick. The easing `step` is not a hold and left the list.
- `ActiveCall.project`: the project a call worked on, for user interfaces.
- The answer is completed after the checks have run, so an edit the user makes meanwhile is in the same answer.
