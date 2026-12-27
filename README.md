# Blockbench MCP

Lets Claude Code, Codex and other MCP clients build Minecraft models, textures and animations in your running
Blockbench, next to you. The AI sees what you change by hand, every AI call is one undo step, and nothing overwrites your work.

**Status: foundation.** The connection, live context, undo and tests work on a real Blockbench 5.2.4. The modelling,
texture, animation, quality and export tools are being built on top. There is no installer yet.

Targets: GeckoLib 4 (Forge 1.20.1, NeoForge and Fabric 1.21.1), vanilla-style entities, Java block and item models.

- [How it is built and tested](docs/DEVELOPING.md)
- [The contract between server, plugin and features](docs/CONTRACT.md)

MIT licence. Blockbench itself is GPL-3.0 and is not part of this repository. No Minecraft assets are included.
