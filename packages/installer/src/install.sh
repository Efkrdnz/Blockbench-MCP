#!/bin/sh
# Blockbench MCP for macOS and Linux. Fetches the installer of the newest release and starts it.
# https://github.com/Efkrdnz/Blockbench-MCP
#   sh install.sh [install|update|doctor|uninstall]
set -eu
main() {
	from="${BBMCP_FROM:-https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download}"
	home="${BBMCP_HOME:-$HOME/.blockbench-mcp}"
	work="$(mktemp -d)"
	trap 'rm -rf "$work"' EXIT

	node="$home/node/bin/node"
	if command -v node >/dev/null 2>&1 && node -e "process.exit(+process.versions.node.split('.')[0]>=20?0:1)" 2>/dev/null; then
		node="$(command -v node)"
	elif [ ! -x "$node" ]; then
		case "$(uname -s) $(uname -m)" in
			"Darwin arm64") kind=darwin-arm64 sum=__NODE_DARWIN_ARM64__ ;;
			"Darwin x86_64") kind=darwin-x64 sum=__NODE_DARWIN_X64__ ;;
			"Linux aarch64") kind=linux-arm64 sum=__NODE_LINUX_ARM64__ ;;
			"Linux x86_64") kind=linux-x64 sum=__NODE_LINUX_X64__ ;;
			*) echo "Install Node.js 20 or newer from https://nodejs.org and run this again." >&2; exit 1 ;;
		esac
		base=__NODE_BASE__
		echo "Node.js 20 or newer was not found. Fetching a copy for this program only from nodejs.org (about 50 MB)..."
		curl -fsSL -o "$work/node.tar.gz" "$base/node-${base##*/}-$kind.tar.gz"
		if command -v sha256sum >/dev/null 2>&1; then is="$(sha256sum "$work/node.tar.gz")"; else is="$(shasum -a 256 "$work/node.tar.gz")"; fi
		if [ "${is%% *}" != "$sum" ]; then echo "The download is damaged." >&2; exit 1; fi
		mkdir -p "$home/node/bin"
		tar -xzf "$work/node.tar.gz" -C "$work"
		mv "$work/node-${base##*/}-$kind/bin/node" "$node"
	fi

	curl -fsSL -o "$work/blockbench-mcp.mjs" "$from/blockbench-mcp.mjs"
	"$node" "$work/blockbench-mcp.mjs" "$@"
}
# Everything is inside a function, so that a download cut off in the middle runs nothing.
main "$@"
