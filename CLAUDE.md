# Blockbench MCP

Read `docs/CONTRACT.md` and `docs/DEVELOPING.md` first.

- Work only in the folders your feature owns. The contract, the `core` folders, `features/core`, `scripts`, `tests/live/harness`
  and the root files belong to the foundation: ask for changes instead of patching.
- No new dependencies without asking.
- Every change to a model goes through `ctx.transact`.
- Before you say something works: `npm run check`, `npm test`, `npm run live -- <feature>`, and look at the pictures yourself.
- Commit under the repository's configured identity, without co-author or tool lines.
- Never copy code from GPL or AGPL projects. Never commit Minecraft assets.
