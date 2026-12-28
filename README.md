# Blockbench MCP

Lets Claude Code, Codex and other MCP clients build Minecraft models, textures and animations in your running
Blockbench, next to you. The AI sees what you change by hand, every AI call is one undo step, and nothing overwrites your work.

**Status: all parts are in place and tested on a real Blockbench 5.2.4.** Not yet tried: a model made with it inside a
running game.

## Install

Windows: run `npm ci && npm run installer` and double-click `packages/installer/dist/Install-Blockbench-MCP.cmd`. It sets up the server, the
Blockbench plugin, Claude Code and Codex. Anywhere else: `node packages/installer/dist/blockbench-mcp.mjs`. [What it does exactly](packages/installer/README.md).

Targets: GeckoLib 4 (Forge 1.20.1, NeoForge and Fabric 1.21.1), vanilla-style entities, Java block and item models.

- [A skill for Claude Code and Codex](skills/blockbench-modeling/SKILL.md): copy the folder to `~/.claude/skills` or `~/.codex/skills`
- [How it is built and tested](docs/DEVELOPING.md)
- [The contract between server, plugin and features](docs/CONTRACT.md)

MIT licence. Blockbench itself is GPL-3.0 and is not part of this repository. No Minecraft assets are included.
