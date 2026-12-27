# Live context

Tools: `bb_context` (the model now) and `bb_changes` (what changed, and who did it). Panel: "AI assistant" in Blockbench.

| | |
|---|---|
| `attribution.ts` | names the author of changes that leave no undo step. The rules are in its header. |
| `view.ts` | what the user has selected, which mode they are in, which parts they edited |
| `panel.ts`, `text.ts` | the panel, in English and Turkish. Also "Lock for the AI" in the context menus. |
| `packages/server/features/context` | the text the AI reads. Pure functions over a snapshot, tested without Blockbench. |

## Who made a change

| Change | Author in the journal |
|---|---|
| Anything with an undo step | the user, or the AI session whose call it was |
| A drag, stroke or slider that is still going on when the AI reads | the user |
| Pixels of an imported, exchanged or reset texture that finish loading later | the user |
| Project settings dialog | the user |
| A texture file that changed on disk, or "Refresh texture" | unknown: the file changed, nobody knows by whose hand |
| Anything else within 250 ms after real mouse or keyboard input | the user, pixels excepted |
| Anything else | unknown |

`Texture.prototype.refresh` and `fromPath` are wrapped, because Blockbench has no event for them. Unloading restores both.

## Limits

- An AI feature that loads a picture with `fromPath` must wait for it (`expectReload`, `settleTextures`) inside its own call.
  What arrives later has no known author.
- Another plugin that changes the model without an undo step just after the user clicked is taken for the user.
- A texture reloaded in a background tab is reported when that tab is opened the next time.
- The panel shows "AI" instead of the client's name until the hub learns the name (see the change request to the foundation).

## Not verified

- Windows and macOS. The file watcher was tried on Linux only.
- Shared editing sessions of Blockbench ("Edit Session"): changes of other people arrive without an event.
- "Edit externally" with a real image editor. Tested is what it comes to: the file is written again.
- The Turkish texts were read, not seen in a Turkish Blockbench.
- MCP events (Claude Code beta) are not used. The AI learns of an edit with its next call, not while it is idle.
