# installer

Puts the server and a paired copy of the plugin on the user's machine, and checks an installation. Owned by session 7.

How pairing works: the server keeps a token in `~/.blockbench-mcp/token`. The built plugin contains the marks
`__BBMCP_TOKEN__` and `__BBMCP_PORT__` exactly once each; replacing them gives a plugin that connects without any
settings. `bakePlugin` in `tests/live/harness/install.mjs` does this for the tests.
