# Vision

`bb_look`, `bb_compare`, `bb_filmstrip`: how the AI sees its own work.

## How it works
The pictures are drawn here in the server by a small renderer of our own, from the contract's snapshot. Blockbench's window, camera,
selection and graphics card are not involved. That is why the user's screen cannot be disturbed, why the same model always gives the same bytes, and why
an old revision or any pose can be drawn from any side.

| File | |
|---|---|
| `scene.ts` | snapshot, pose and meshes to faces in world space; scale figures; parts nobody painted |
| `camera.ts` | named views, one scale for a whole sheet |
| `raster.ts` | faces to pixels: nearest texel, cutout, half transparent, emissive, two faces in one place |
| `view.ts` | one view with floor lines, edges, highlights |
| `look.ts` `atlas.ts` `rig.ts` | `bb_look` and its uv and rig modes |
| `compare.ts` | two revisions, difference in colour |
| `filmstrip.ts` `motion.ts` | poses, arcs, speed chart, laid out as large as 1568 x 1176 allows |
| `gif.ts` | the clip as a moving picture for people: 50 pictures per second between the ticks as well, 255 colours, only what changed |
| `packages/plugin/features/vision` | keeps old revisions, reads the user's camera and selection, hands over mesh triangles |

## For other features
- `ctx.session.looks`: `kind` is `sheet` or `silhouette` for `bb_look`, `compare`, `filmstrip`. `views` holds the view names (`front`, `left`,
  `front_left`, ..., or `yaw/pitch`). A close-up, a part of the model or a pose is marked `front (partial)`: it does not count as having seen the model.
  `game` stands for the 16-block view. A filmstrip lists the animation handle first.
- `toldOf(ctx)`: what this session has heard already. Faces without paint are named once, and again only after they had paint.
- The silhouette of a texture without a single painted pixel is the solid shape.
- A view with an eye (`player`) has a `zoom` in the filmstrip, so that the model is as large as in a straight view.
- Default silhouette: front, left, front_left, top.
- `rasterise` with `samples: 1` gives the number of the visible face per pixel, in Node, without Blockbench. Useful for silhouette and hidden-cube rules.

## Limits
- Kept revisions: the newest 300 or 96 MB of changed pixels per project, since the plugin was loaded. They are gone after a restart of Blockbench.
- Billboards are drawn as they stood when they were read, not turned towards each camera. Locators and other parts without a surface are not drawn.
- Light is the fixed block light of the game (top 1, north and south 0.8, east and west 0.6, bottom 0.5), also for entities, whose light in the game is a
  little different. `unlit` shows the true colours.
- Only the GIF is written to the disk, inside the project folder and never over a file without being told. The tool still counts as reading: it does not touch the model.
- A single `bb_look` goes up to 1920 px, sheets to 1568, and no picture above 1 MB. Clients refuse pictures beyond 2000 px in long sessions.
- Animated textures show their first frame. Particles, sounds and glow effects of mods are not shown.
- The first look at a big model takes about half a second (200 cubes, four views).

## Not verified
- A really minimised window: the test screen has no window manager. Proven instead: with animation frames switched off the tools still answer, and
  they cause no draw call in Blockbench.
- Emissive and additive textures against Blockbench's own picture.
- Whether the 16-block view matches a screenshot of the game. Field of view (70), screen height (1080), player and door sizes are the usual game values, not measured here.
- An AI working with these pictures from start to finish. They were judged by eye on the three fixtures and on planted flaws.
