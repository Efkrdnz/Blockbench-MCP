# Blockbench MCP

Your AI builds Minecraft models, textures and animations in your own Blockbench window, while you watch and change things yourself.

![A raven warrior, a giant moth and a river otter, all made with these tools](docs/images/models.gif)

- **Works next to you.** It sees what you select, move and paint, and keeps your changes. Every step of the AI is one Ctrl+Z.
- **Weapons that do not look generated.** A short wish becomes a detailed weapon with an idle motion, its own hold and a chain of attacks, for NeoForge 1.21.1 without any other mod.
- **Made for mods.** Blocks, items, creatures and GeckoLib animations for Forge 1.20.1, NeoForge 1.21.1 and Fabric 1.21.1, exported into the right folders of your project.
- **Avoids the AI look.** It settles the shape first, paints materials instead of noise, and checks its own work for the usual mistakes of AI models.
- **Starts from what you have.** A sentence, a picture, a sprite or a model you began.

## Install

You need [Blockbench](https://www.blockbench.net/downloads) 5.2 or newer, and [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://github.com/openai/codex). Nothing else. Save your work and close Blockbench first.

**Windows:** open PowerShell, paste this line and press Enter.

```powershell
irm https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download/install.ps1 | iex
```

Or [download Install-Blockbench-MCP.cmd](https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download/Install-Blockbench-MCP.cmd) and double-click it. The file is not signed, so your browser and Windows may ask first: *Keep*, then *More info* and *Run anyway*.

**macOS and Linux:** paste this into a terminal.

```sh
curl -fsSL https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download/install.sh | sh
```

**Or let your AI do it.** Paste this into Claude Code or Codex:

```text
Install Blockbench MCP on this computer. Use the command for my system from the Install section of https://github.com/Efkrdnz/Blockbench-MCP and tell me when to restart you.
```

Each way sets up everything: the Blockbench plugin, Claude Code, Codex, a modelling skill for both, and GeckoLib if it is missing. Then restart your AI program.

## First try

Start Claude Code or Codex in the folder of your mod and ask:

> Make a small forest creature for my mod in Blockbench. Show me the shape before you paint it.

![The model in Blockbench, with the panel that shows what the AI changed](docs/images/in-blockbench.png)

The *AI Assistant* panel in Blockbench shows what the AI did. There you can pause it, or lock a part it must not touch.

When the model is done, ask the AI to export it into your mod. It uses its own tool for that, `bb_export`, which compares the files with the model before it writes them. The export menus of Blockbench and GeckoLib skip that check.

## Weapons

> Make me a frost scythe with cool attacks.

![The scythe that came out of this sentence: a breaking wave on an oar, with a lantern in the ice](docs/images/weapon.png)

The AI draws three ideas, builds the best one in your Blockbench, paints and animates it, and looks at every step itself. You get the model, short films, and the files for NeoForge 1.21.1, NeoForge 1.21.4 or Forge 1.20.1: one Java class that draws and animates all your weapons, no GeckoLib. Change something with a word, or change the model by hand and say so.

- One weapon per session gives the best result and costs the least. A detailed one takes about 20 minutes.
- Included are an idle loop, a swing, a hold for one or two hands and a chain of left click cuts, in first and third person. Inspect animations, special attacks on other keys and finishers are **not** included.

## Update, check, uninstall

| | Windows | macOS and Linux |
| --- | --- | --- |
| **Update** | the same line again | the same line again |
| **Check** | open `%USERPROFILE%\.blockbench-mcp\app\Check.cmd` | the same line, ending in `sh -s doctor` |
| **Uninstall** | Settings > Apps > Blockbench MCP | the same line, ending in `sh -s uninstall` |

Your models stay in every case. It runs on your computer only, and [this is everything it changes](packages/installer/README.md).

## Claude Desktop

The chat of Claude Desktop needs one more step, and this part has **not been tried in the app yet**: install as above, download [Blockbench-MCP.mcpb](https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download/Blockbench-MCP.mcpb), double-click it and choose the folder of your mod. Claude Code inside Claude Desktop needs no extra step.

## Not supported

- The web version of Blockbench, and Blockbench before 5.2
- GeckoLib 5, Bedrock add-ons, and Minecraft versions other than 1.20.1 and 1.21.1
- Exports are read back and compared with the model, but nobody has run them in the game yet. If one looks wrong there, please [open an issue](https://github.com/Efkrdnz/Blockbench-MCP/issues).

## For developers

[How it is built and tested](docs/DEVELOPING.md) · [Contract between server, plugin and features](docs/CONTRACT.md) · [Installer and release](packages/installer/README.md)

MIT licence. The weapon kit brings its own Python: Pyodide (MPL-2.0), Python (PSF) and NumPy (BSD), see [their notes](packages/kit/THIRD-PARTY.txt). It runs closed off inside Blockbench, without network and files. Blockbench itself is GPL-3.0 and is not part of this repository. No Minecraft assets are included.
