# installer

One line, or one file, puts everything on the user's computer: the server, a paired copy of the plugin, the entry in
Claude Code and Codex, and the skill. Owned by session 7.

    npm run installer

builds the server and the plugin from the current sources and writes the files of a release to `packages/installer/dist/`:

| File | For |
| --- | --- |
| `Install-Blockbench-MCP.cmd` | Windows: double-click, press Enter. Works without Node (fetches its own copy, checksum pinned). |
| `blockbench-mcp.mjs` | Anywhere with Node 20 or newer: `node blockbench-mcp.mjs [install\|update\|doctor\|uninstall]` |
| `install.ps1`, `install.sh` | What the one-line commands in the README start. They fetch one of the two above and run it. |
| `Blockbench-MCP.mcpb` | Extension for the chat of Claude Desktop. It only starts the installed server. |
| `SHA256SUMS.txt` | Checksums of the others. |

Options: `--yes` (do not ask, never wait), `--no-geckolib` (leave that plugin alone), `--no-start` (do not open Blockbench at the end).

Everything is plain text, so anyone can read what they start. Nothing is downloaded except the files above, Node when it
is missing, and the GeckoLib plugin from Blockbench's own store when it is missing.

## What it changes

1. Copies the server, the plugin and itself to `~/.blockbench-mcp/app`. On Windows `Check.cmd`, `Update.cmd` and
   `Uninstall.cmd` are there too, and Settings > Apps lists the program.
2. Pairs them: the server keeps a token in `~/.blockbench-mcp/token`; the marks `__BBMCP_TOKEN__` and `__BBMCP_PORT__`,
   which appear exactly once each in the built plugin, are replaced with the token and the port.
3. Adds the plugin to Blockbench. Blockbench has no command for that and keeps its list in its own storage, so it is
   started once with a debugging port on 127.0.0.1, told to load the file the way its menu does, and closed again.
   An open Blockbench is never closed: with a person at the window the installer waits until they have saved and closed
   it, and an AI that runs it is told to ask for that.
4. Adds `blockbench-mcp` to Claude Code (user scope) and Codex through their own commands. Where only the app or the
   editor extension is there, it writes the same entry into `~/.claude.json` or `~/.codex/config.toml` and keeps the old
   file beside it, ending in `.before-blockbench-mcp`. Settings the user added to the Claude Code entry stay.
5. Copies the skill `blockbench-modeling` to `~/.claude/skills` and `~/.codex/skills`. A copy the user rewrote is kept as
   `SKILL.mine.md`.
6. Opens Blockbench and asks the installed server, the way an AI program would, whether it is connected.

Running it again updates and repairs. With Blockbench open and connected only the files are exchanged,
and Blockbench uses the new plugin from its next start.

`doctor` checks Node, Blockbench, the files, the pairing, both AI programs, the skill and the connection, and names a fix
for each. `uninstall` takes back 1 to 5 and leaves models, the GeckoLib plugin and the `.before-blockbench-mcp` copies.

For tests and portable set-ups: `BBMCP_HOME`, `BBMCP_PORT`, `BBMCP_BLOCKBENCH` (path of the program),
`BBMCP_BLOCKBENCH_ARGS` (a JSON list), `BBMCP_NO_PAUSE`, `BBMCP_FROM` (address of the release files).

## A release

1. Set the version in the root `package.json`, write `docs/releases/v0.2.0.md`, commit.
2. On GitHub: *Releases*, *Draft a new release*, type the tag `v0.2.0` (`0.2.0` works too), *Publish release*. Or push the tag: that makes a draft first.
3. `.github/workflows/release.yml` builds the files, follows the README with them on clean Windows, macOS and Linux
   machines, and only then puts them and the text into the release. Then it follows the README again with the public addresses.

A push to `main`, or to a branch with `install` in its name, builds and tests the same way, without a release.

## Why not a plugin for Claude Code or Codex, or npx

Both programs can install plugins with a server and a skill from a repository. That takes two commands in each program,
and the Blockbench half would still be missing. `npx` needs Node, which many modders do not have. One line does all of it.

## Tested

- `test/stranger.mjs` in the release workflow: takes the commands out of the README and runs them on clean Windows, macOS
  (Apple chip) and Ubuntu machines with the real Blockbench 5.2.4, Claude Code and Codex. Both programs then say
  themselves that they see the tools. Also there: the double-clicked file, PowerShell 5 and 7, no Node, update, check,
  uninstall with nothing left behind.
- `tests/live/target/install.live.ts`: install, repeat, doctor, break and repair, uninstall, and an open Blockbench that
  must stay open.
- `test/windows.test.ts`: the same file in a user folder with Turkish letters and `&`.

## Not tested

- The warnings of a browser and of Windows for a downloaded file nobody signed. Signing needs a certificate.
- A computer someone works on: antivirus programs, Blockbench on another drive, an older Blockbench, an Intel Mac, an AppImage.
- An AI that follows the README by itself, because that needs an account.
- The extension inside Claude Desktop, for the same reason. Its manifest passes the official check, and started the way
  Claude Desktop starts it, it reaches Blockbench.
