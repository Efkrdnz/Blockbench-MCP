# installer

One file puts everything on the user's computer: the server, a paired copy of the plugin, and the entry in Claude Code
and Codex. Owned by session 7.

    npm run installer

builds the server and the plugin from the current sources and writes both files to `packages/installer/dist/`:

| File | For |
| --- | --- |
| `Install-Blockbench-MCP.cmd` | Windows: double-click, press Enter. Works without Node (fetches its own copy, checksum pinned). |
| `blockbench-mcp.mjs` | Anywhere with Node 20 or newer: `node blockbench-mcp.mjs [install\|doctor\|uninstall]` |

Options of both: `--yes` (do not ask), `--no-geckolib` (leave that plugin alone), `--no-start` (do not open Blockbench at the end).

Both hold the program as plain text, so anyone can read what they start. Nothing is downloaded except Node when it is
missing, and the GeckoLib plugin from Blockbench's own store when it is missing.

## What it does

1. Copies the server, the plugin and itself to `~/.blockbench-mcp/app`. `Check.cmd` and `Uninstall.cmd` are there too.
2. Pairs them: the server keeps a token in `~/.blockbench-mcp/token`; the marks `__BBMCP_TOKEN__` and `__BBMCP_PORT__`,
   which appear exactly once each in the built plugin, are replaced with the token and the port.
3. Adds the plugin to Blockbench. Blockbench has no command for that and keeps its list in its own storage, so it is
   started once with a debugging port on 127.0.0.1, told to load the file the way its menu does, and closed again.
   An open Blockbench is never closed: the installer waits until the user has saved and closed it.
4. Adds `blockbench-mcp` to Claude Code (user scope) and Codex, through their own commands. Without the `claude` command
   it changes `~/.claude.json` and keeps the old file beside it. Settings the user added to the entry stay.
5. Opens Blockbench and asks the installed server, the way an AI program would, whether it is connected.

Running it again updates and repairs. With Blockbench open and connected only the files are exchanged,
and Blockbench uses the new plugin from its next start.

`doctor` checks Node, Blockbench, the files, the pairing, both AI programs and the connection, and names a fix for each.

For tests and portable set-ups: `BBMCP_HOME`, `BBMCP_PORT`, `BBMCP_BLOCKBENCH` (path of the program),
`BBMCP_BLOCKBENCH_ARGS` (a JSON list), `BBMCP_NO_PAUSE`.

## Tested

- Linux, `tests/live/target/install.live.ts`: install, repeat, doctor, break and repair, uninstall, and an open
  Blockbench that must stay open, all with the real Blockbench 5.2.4.
- Windows, `test/windows.test.ts`: the `.cmd` file with the real Blockbench for Windows, with and without Node, in a
  user folder with Turkish letters and `&`. Runs only on GitHub's throw-away machines, because it installs Blockbench.

## Not tested

- The warning Windows shows for a downloaded file nobody signed ("Open File - Security Warning" or SmartScreen: *More
  info > Run anyway*). Signing needs a paid certificate.
- A Windows computer someone works on: other antivirus programs, Blockbench on another drive, an older Blockbench.
- The real Codex command (a stand-in writes what it writes) and macOS.
- Claude Desktop is not set up: it starts servers in its own folder, so `BBMCP_ROOTS` must name the mod's folder there.
