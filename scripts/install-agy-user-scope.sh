#!/usr/bin/env bash
# install-agy-user-scope.sh — install the ArchGuard agy plugin and register its
# MCP server at user scope (repeatable and verifiable).
#
# Thin wrapper around scripts/install-agy-user-scope.mjs. The installer:
#   1. Stages plugin/agy/ with `cp -RL` semantics (symlinks dereferenced) and
#      with node_modules/ pruned, then writes the resolved ArchGuard core entry
#      (--archguard-root / $ARCHGUARD_INSTALL_ROOT / `npm root -g`) into the
#      staged mcp_config.json as an absolute path.
#   2. Runs `agy plugin install <staging>`.
#   3. Registers the archguard MCP server at user scope (agy mcp add), only when
#      `agy mcp list` does not already list it.
#   4. Re-reads the installed copy as strict JSON and takes the skill / MCP
#      counts from `agy plugin list` itself.
#
# Modes: --dry-run (print commands, zero writes), --verify (judge an existing
# install), --uninstall (remove the plugin; keeps the user-level MCP registration
# unless --unregister is given).
#
# Exit codes: 0 all readings pass · 1 a reading is inconsistent · 2 usage error
# · 3 cannot evaluate (agy missing, install dir unreadable, core entry
# unresolvable).
#
# usage: install-agy-user-scope.sh [--dry-run|--verify|--uninstall [--unregister]] \
#          [--archguard-root <dir>] [--package-root <dir>]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[archguard-agy-install] ERROR: node is required" >&2
  exit 3
fi

exec node "$ROOT_DIR/scripts/install-agy-user-scope.mjs" "$@"
