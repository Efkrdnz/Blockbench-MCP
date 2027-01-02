# Developing

## Set up, one command

```
npm ci && npm run live
```

The first run downloads the official Blockbench 5.2.4 and the GeckoLib plugin 4.2.5 into `~/.cache/blockbench-mcp`
(checksums pinned), builds, boots Blockbench on an invisible screen and runs all live tests. Linux x64 with `Xvfb` and
`curl`; without Xvfb it tries Electron's headless mode. Nothing is installed system-wide.

| | |
|---|---|
| `npm test` | logic without Blockbench, half a minute |
| `npm run live -- texture` | live tests whose path contains "texture" |
| `npm run check` | types |
| `npm run bb -- start creature` | a Blockbench that stays open, with a fixture loaded |
| `npm run bb -- tool bb_look '{"yaw":90}'` | call a tool as an AI would; pictures land in `.cache/pictures`, the talk in `.cache/calls.log`. All calls belong to one AI session; `BB_AS=name` makes another |
| `npm run bb -- tools` | everything an AI reads about the tools |
| `npm run bb -- eval 'Cube.all.length'` | JavaScript inside Blockbench |
| `npm run bb -- shot` | picture of the whole window, for panels |
| `npm run bb -- reload` | rebuild and reload the plugin |
| `npm run fixtures` | build the shared fixtures again (foundation only) |

Several `npm run live -- <name>` can run side by side: each has its own Blockbench, ports and build.

## Tests

- **Without Blockbench:** `packages/<x>/test/*.test.ts`. `fixture('creature' | 'block' | 'item')` gives a real model with pixels
  and motion; `cube()`, `bone()`, `model()` give minimal ones. `fakeRunner(feature, snapshot, methods)` from
  `@bbmcp/server/testing` runs server features against them.
- **With Blockbench:** `tests/live/<your feature>/*.live.ts`, see `tests/live/core` for examples.
  - `rig.tool(name, args)`: what the AI gets: `text`, `images`, and the raw `envelope`.
  - `rig.attempt`: same, but a refusal is an answer.
  - `rig.user(label, fn, ...args)`: an edit by the user. `rig.bb.mouse(...)`: real mouse input.
  - `rig.bb.eval(fn, ...args)`: look inside. `rig.plugin(method, params)`: call a plugin method directly.
  - `rig.open('creature')`, `rig.reset()`, `rig.another()` for a second AI session.
  - `rig.bb.errors` and `rig.bb.dialogs` should stay empty.
- Prove a test can fail: break the code once and watch it.

## The weapon kit

`packages/kit` is what `bb_weapon` runs: Python (`python/`, commands in `run.py`), the pages an AI gets (`pages/`), the renderer for the game
(`game/`), and the slow loops in JavaScript (`fast.js`). `npm run build` puts all of it with Pyodide and NumPy into `kit.pack` beside the
server; the first build fetches the NumPy wheel (checksum pinned). In Blockbench it runs in a worker inside a sandboxed frame.
`packages/kit/test/python.ts` runs the same thing in Node, without Blockbench.

- What changes a picture or a page is only proven by a fresh session that makes a weapon from one short sentence. Look at its films.
- While somebody works on a weapon, `live=True` paint stands still (`CFG['still']`); `film` and `game` build it whole.
- A step that takes longer than 42 seconds answers "Still at work"; the same command again gets its result.

## Things that cost time once

- `Texture` pictures load through an `<img>`. `createTexture` and `writePixels` are complete at once; after undo or redo the
  canvas is redrawn a moment later, so call `expectReload(texturesOf(step))` right after it and await `settleTextures()`.
- `img.complete` can be true before Blockbench has redrawn the canvas.
- `Canvas.withoutGizmos` swallows exceptions. Check that you got a result.
- `Formats[id].new()` opens a settings dialog. Use `newProject(Formats[id])`.
- `Painter.painting` does not exist in 5.2.4. An open `Undo.current_save` with the mouse button down is a drag or a stroke.
- A cube face with `texture: null` is switched off, `false` means "nothing assigned".
- `java_block` projects default to the newest Minecraft, which allows free angles. The target profile sets `1.9.0`.
- The browser has its own `Animation` type. In TypeScript use `BBAnimation`.
- `page.evaluate`-style functions must return JSON. `Cube.select()` returns the cube: write `void`.
- Undo does not cover `Project.name`, `java_block_version` and our notes.

## Not done here

No GPL or AGPL code from other Blockbench MCP projects: do not open it while writing. No Minecraft assets in commits.
