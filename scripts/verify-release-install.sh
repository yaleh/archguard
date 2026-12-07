#!/usr/bin/env bash
# Real install verification (GOAL-001 / AC-005 + gap-agy-release-carriers).
#
# "The release object exists" and "npm publish exited 0" are NOT "the release installs". This script
# is the only step that answers the second question: it installs the published packages at the
# given version into a throwaway prefix, asserts that what landed on disk really carries that
# version, and (for the agy package) installs from the `npm pack` artifact rather than from a
# checkout. Its stdout ends with `install-verify=success` / `install-verify=failure`, which is
# exactly the value scripts/record-release-run.mjs wants for `--install-verify`.
#
# The three release packages:
#   @yalehwang/archguard                 — core CLI
#   @yalehwang/archguard-claude-plugin   — Claude Code plugin
#   @yalehwang/archguard-agy-plugin      — agy plugin (npm-form package under plugin/agy)
#
# Why the agy package is installed from the tarball: `agy plugin install <dir>` copies the whole
# directory verbatim (it does not apply package.json.files), so installing the checkout would copy
# a `node_modules/` dependency tree into the user's plugin directory. The tarball is the published
# artifact and carries exactly the `files` whitelist. Installing the checkout would also make
# "repo tree green, tarball missing a file, install red" invisible. The published-artifact failure
# is checked fail-closed here BEFORE install: `npm pack --dry-run --json` must carry plugin.json,
# mcp_config.json and both SKILL.md files, and must carry no `node_modules/` path.
#
# The agy verdict reads the counts from `agy plugin list`'s RAW output — skills and MCP servers as
# two separate numbers, with the excerpt retained. It never trusts the installer's own summary.
#
# Usage:
#   bash scripts/verify-release-install.sh <version>             # real install (network)
#   bash scripts/verify-release-install.sh <version> --dry-run   # plan + payload self-check only
#
#   ARCHGUARD_AGY_PACKAGE_ROOT=<dir>   agy package root (default: <repo>/plugin/agy)
#                                      `--agy-package-root <dir>` overrides it too.
#
# Exit codes:
#   0  every installed package carries <version>; agy reports 2 skills / 1 MCP server
#   1  a reading failed (install, version, payload, agy counts) — `CAUSE=install-verify-failed`
#   3  cannot evaluate (agy is not on PATH) — `CAUSE=install-verify-not-evaluable`
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

RUNTIME_PACKAGE="@yalehwang/archguard"
CLAUDE_PACKAGE="@yalehwang/archguard-claude-plugin"
AGY_PACKAGE="@yalehwang/archguard-agy-plugin"

# The agy package's structural contract (docs/dev-guide/agy-npm-package-form-spike.md ## 结论).
AGY_REQUIRED_FILES_ENTRIES=("plugin.json" "mcp_config.json" "skills/")
AGY_REQUIRED_PACK_PATHS=(
  "plugin.json"
  "mcp_config.json"
  "skills/arch-layer-review/SKILL.md"
  "skills/project-semantics-discovery/SKILL.md"
)
AGY_EXPECTED_SKILLS=2
AGY_EXPECTED_MCP_SERVERS=1

# Numeric core required; an optional prerelease/build suffix is allowed (1.2.3-rc.1, 1.2.3+build.7).
VERSION_PATTERN='^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$'

usage() {
  echo "usage: bash scripts/verify-release-install.sh <version> [--dry-run] [--agy-package-root <dir>]"
}

# The stdout marker is printed on BOTH paths: it is the machine-readable conclusion, and a caller
# that pipes it into record-release-run.mjs must never get an empty value because the run failed.
succeed() {
  echo "install-verify=success"
  exit 0
}

fail() {
  echo "install-verify=failure"
  echo "CAUSE=install-verify-failed: $1" >&2
  exit 1
}

# agy missing is "cannot evaluate", not "the release is bad" — a distinct exit code (3) keeps a
# missing host tool from being recorded as a failed install in the ledger.
not_evaluable() {
  echo "install-verify=failure"
  echo "CAUSE=install-verify-not-evaluable: $1" >&2
  exit 3
}

version=""
dry_run=0
agy_package_root="${ARCHGUARD_AGY_PACKAGE_ROOT:-$REPO_ROOT/plugin/agy}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --dry-run) dry_run=1; shift ;;
    --agy-package-root)
      [ "$#" -ge 2 ] || fail "--agy-package-root requires a value"
      agy_package_root="$2"; shift 2 ;;
    -*) echo "unknown flag: $1" >&2; usage >&2; fail "unknown flag: $1" ;;
    *)
      if [ -n "$version" ]; then
        fail "unexpected extra argument: $1"
      fi
      version="$1"
      shift
      ;;
  esac
done

[ -n "$version" ] || fail "version argument is required"

# `not-a-version` and friends die here — before npm is ever consulted — so a malformed version can
# never be mistaken for a registry/network problem.
case "$version" in
  v*) fail "version must be X.Y.Z (no leading 'v'), got: $version" ;;
esac
if ! printf '%s' "$version" | grep -Eq "$VERSION_PATTERN"; then
  fail "version must look like X.Y.Z, got: $version"
fi

command -v npm >/dev/null 2>&1 || fail "npm is not available on PATH"

# -------------------------------------------------------------------------------------------------
# Published-artifact fail-closed self-check for the agy package.
#
# Two faces: the `files` whitelist it will ship (npm honours it; a `node_modules` entry here is the
# shape that would install a dependency tree) and the actual `npm pack --dry-run --json` listing
# (must carry the four required paths and no `node_modules/` path).
# -------------------------------------------------------------------------------------------------
check_agy_payload() {
  local pkg_root="$1"

  [ -d "$pkg_root" ] || fail "agy package root is not a directory: $pkg_root"
  [ -f "$pkg_root/package.json" ] || fail "agy package root has no package.json: $pkg_root"

  if ! node -e '
const fs = require("node:fs");
const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const files = Array.isArray(pkg.files) ? pkg.files : [];
const required = process.argv.slice(2);
let bad = false;
for (const entry of required) {
  if (!files.includes(entry)) {
    console.error(`agy package.json files whitelist is missing "${entry}"`);
    bad = true;
  }
}
for (const entry of files) {
  if (String(entry).includes("node_modules")) {
    console.error(`agy package.json files whitelist includes a node_modules path: "${entry}"`);
    bad = true;
  }
}
if (bad) process.exit(1);
' "$pkg_root/package.json" "${AGY_REQUIRED_FILES_ENTRIES[@]}"; then
    fail "agy package payload is not releasable (see the files-whitelist errors above)"
  fi

  local pack_json
  if ! pack_json="$(cd "$pkg_root" && npm pack --dry-run --json 2>/dev/null)"; then
    fail "npm pack --dry-run failed in $pkg_root"
  fi

  if ! printf '%s' "$pack_json" | node -e '
const fs = require("node:fs");
const raw = fs.readFileSync(0, "utf8");
let parsed;
try {
  parsed = JSON.parse(raw);
} catch (error) {
  console.error(`npm pack --dry-run --json is not parseable: ${error.message}`);
  process.exit(1);
}
const result = Array.isArray(parsed) ? parsed[0] : parsed;
if (!result || !Array.isArray(result.files)) {
  console.error("npm pack --dry-run --json carried no files array");
  process.exit(1);
}
const paths = result.files.map((entry) => entry.path);
const required = process.argv.slice(1);
let bad = false;
for (const path of required) {
  if (!paths.includes(path)) {
    console.error(`agy tarball is missing required path: ${path}`);
    bad = true;
  }
}
for (const path of paths) {
  if (String(path).includes("node_modules/")) {
    console.error(`agy tarball carries a node_modules path: ${path}`);
    bad = true;
  }
}
if (bad) process.exit(1);
' "${AGY_REQUIRED_PACK_PATHS[@]}"; then
    fail "agy tarball payload is incomplete (see the pack errors above)"
  fi
}

# --- 1. payload self-check (both modes) ----------------------------------------------------------
check_agy_payload "$agy_package_root"

if [ "$dry_run" -eq 1 ]; then
  # The plan is the contract the release runbook reads; every package is named so a missing channel
  # is visible without running the networked install.
  echo "install plan for ${version}:"
  echo "  core:   npm install --prefix <temp-prefix> ${RUNTIME_PACKAGE}@${version}"
  echo "  claude: npm install --prefix <temp-prefix> ${CLAUDE_PACKAGE}@${version}"
  echo "  agy:    npm pack ${AGY_PACKAGE} from ${agy_package_root} -> unpack -> HOME=<temp-home> agy plugin install <unpacked>"
  echo "  agy payload: ${#AGY_REQUIRED_PACK_PATHS[@]} required paths, no node_modules/"
  succeed
fi

# --- 2. install the npm packages into a throwaway prefix ----------------------------------------
prefix="$(mktemp -d)" || fail "cannot create a temporary install prefix"
pack_dir="$(mktemp -d)" || fail "cannot create a temporary pack directory"
agy_home="$(mktemp -d)" || fail "cannot create a temporary HOME for agy"
cleanup() { rm -rf "$prefix" "$pack_dir" "$agy_home"; }
trap cleanup EXIT INT TERM

if ! npm install --prefix "$prefix" --no-save --no-audit --no-fund \
  "${RUNTIME_PACKAGE}@${version}" "${CLAUDE_PACKAGE}@${version}" >&2; then
  fail "npm install ${RUNTIME_PACKAGE}@${version} ${CLAUDE_PACKAGE}@${version} failed"
fi

for package in "$RUNTIME_PACKAGE" "$CLAUDE_PACKAGE"; do
  manifest="${prefix}/node_modules/${package}/package.json"
  if [ ! -f "$manifest" ]; then
    fail "${package}@${version} did not install (missing ${manifest})"
  fi
  installed="$(node -e 'process.stdout.write(String(require(process.argv[1]).version))' "$manifest" 2>/dev/null)" ||
    fail "cannot read the installed version from ${manifest}"
  if [ "$installed" != "$version" ]; then
    fail "${package} installed as ${installed}, expected ${version}"
  fi
done

# --- 3. agy package: tarball is the install input, not the checkout -----------------------------
command -v agy >/dev/null 2>&1 ||
  not_evaluable "agy is not available on PATH, so the agy plugin install cannot be verified"

# Build the published artifact. `npm pack` applies package.json.files, so the tarball is exactly
# what a consumer receives; the checkout (which may have a node_modules/) is never the input.
pack_meta=""
if ! pack_meta="$(cd "$agy_package_root" && npm pack --pack-destination "$pack_dir" --json 2>/dev/null)"; then
  fail "npm pack failed for the agy package at $agy_package_root"
fi
tarball="$(printf '%s' "$pack_meta" | node -e '
const path = require("node:path");
let raw = "";
process.stdin.on("data", (chunk) => (raw += chunk)).on("end", () => {
  try {
    const parsed = JSON.parse(raw);
    const result = Array.isArray(parsed) ? parsed[0] : parsed;
    process.stdout.write(path.join(process.argv[1], result.filename));
  } catch (error) {
    process.stderr.write(`cannot read npm pack metadata: ${error.message}\n`);
    process.exit(1);
  }
});
' "$pack_dir")" || fail "cannot resolve the agy tarball path from npm pack output"

[ -f "$tarball" ] || fail "agy tarball was not created: $tarball"
echo "agy-tarball=${tarball}"
echo "agy-tarball-sha256=$(sha256sum "$tarball" | awk '{print $1}')"

unpack_dir="$(mktemp -d)" || fail "cannot create a temporary unpack directory"
cleanup() { rm -rf "$prefix" "$pack_dir" "$agy_home" "$unpack_dir"; }
tar -xzf "$tarball" -C "$unpack_dir" || fail "cannot unpack the agy tarball"
agy_unpacked="$unpack_dir/package"
[ -d "$agy_unpacked" ] || fail "the agy tarball did not unpack to package/: $agy_unpacked"

for required_path in "${AGY_REQUIRED_PACK_PATHS[@]}"; do
  [ -f "$agy_unpacked/$required_path" ] ||
    fail "the agy tarball is missing $required_path after unpacking"
done
if [ -n "$(find "$agy_unpacked" -path '*/node_modules/*' -print -quit)" ]; then
  fail "the agy tarball carries a node_modules/ path after unpacking"
fi

# The tarball is the published artifact; its manifest must carry the released version.
agy_version="$(node -e 'process.stdout.write(String(require(process.argv[1]).version))' "$agy_unpacked/package.json" 2>/dev/null)" ||
  fail "cannot read the agy package version from the tarball"
if [ "$agy_version" != "$version" ]; then
  fail "${AGY_PACKAGE} tarball carries version ${agy_version}, expected ${version}"
fi

# Install from the unpacked artifact, in an isolated HOME (agy 1.5.25 ignores XDG and reads
# $HOME/.gemini). The install output is captured for diagnostics only — never parsed.
install_log="$pack_dir/agy-plugin-install.log"
if ! HOME="$agy_home" XDG_CONFIG_HOME="$pack_dir/xdg-config" XDG_DATA_HOME="$pack_dir/xdg-data" \
  agy plugin install "$agy_unpacked" >"$install_log" 2>&1; then
  cat "$install_log" >&2
  fail "agy plugin install failed (input: the npm pack artifact)"
fi

# --- 4. verdict from agy's OWN raw `plugin list` output ------------------------------------------
list_log="$pack_dir/agy-plugin-list.log"
if ! HOME="$agy_home" XDG_CONFIG_HOME="$pack_dir/xdg-config" XDG_DATA_HOME="$pack_dir/xdg-data" \
  agy plugin list >"$list_log" 2>&1; then
  cat "$list_log" >&2
  fail "agy plugin list failed"
fi

# Skills and MCP servers are two separate quantities, read with two separate expressions from the
# raw archguard block; the excerpt is echoed so the reading stays auditable. This deliberately does
# NOT look at the installer's summary.
readings="$(node -e '
const fs = require("node:fs");
const raw = fs.readFileSync(process.argv[1], "utf8");
const lines = raw.split(/\r?\n/);
const start = lines.findIndex((line) => /^-\s+archguard(\s|\()/.test(line.trim()));
if (start === -1) {
  process.stderr.write("agy plugin list has no archguard entry\n");
  process.exit(1);
}
const block = [lines[start]];
for (let i = start + 1; i < lines.length; i += 1) {
  if (lines[i].trim().startsWith("- ")) break;
  block.push(lines[i]);
}
const joined = block.join("\n");
const skills = /(\d+)\s+skills?\b/i.exec(joined);
const mcp = /(\d+)\s+MCP\s+servers?\b/i.exec(joined);
process.stdout.write(`agy plugin list (raw excerpt):\n${joined.trimEnd()}\n`);
process.stdout.write(`agy-skills=${skills ? Number(skills[1]) : 0}\n`);
process.stdout.write(`agy-mcp-servers=${mcp ? Number(mcp[1]) : 0}\n`);
' "$list_log")" || { cat "$list_log" >&2; fail "cannot parse agy plugin list output"; }

printf '%s\n' "$readings"
echo "agy-install-source=${agy_unpacked}"

agy_skills="$(printf '%s\n' "$readings" | sed -n 's/^agy-skills=//p')"
agy_mcp="$(printf '%s\n' "$readings" | sed -n 's/^agy-mcp-servers=//p')"

if [ "$agy_skills" != "$AGY_EXPECTED_SKILLS" ]; then
  fail "agy plugin list reports ${agy_skills} skill(s); expected ${AGY_EXPECTED_SKILLS}"
fi
if [ "$agy_mcp" != "$AGY_EXPECTED_MCP_SERVERS" ]; then
  fail "agy plugin list reports ${agy_mcp} MCP server(s); expected ${AGY_EXPECTED_MCP_SERVERS}"
fi

installed_dir="$agy_home/.gemini/config/plugins/archguard"
if [ ! -d "$installed_dir" ]; then
  fail "agy installed no plugin at ${installed_dir}"
fi
if [ -e "$installed_dir/node_modules" ]; then
  fail "the installed agy copy contains node_modules/ — the install input was not the tarball"
fi

succeed
