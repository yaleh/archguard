#!/usr/bin/env node
/**
 * plugin → core exact-version pin single-source synchronizer (GOAL-001 / AC-004).
 *
 * GOAL-001 / AC-004 asserts the Claude Code plugin package depends on the core runtime by an
 * EXACT version — `plugin/package.json` `.dependencies["@yalehwang/archguard"]` must equal,
 * verbatim, the repo-root `package.json` `.version`. A range (`^`/`~`) would let npm resolve the
 * plugin against a different runtime build than the released one, which the README's channel
 * contract promises never happens.
 *
 * The agy package (`plugin/agy/package.json`) carries the same kind of exact-core pin, and the
 * release-carriers task made it a second pin. Both are dependency-range strings in nested
 * objects, so the `.version` carriers' enumeration can never see them. This script is the one
 * implementation of "derive + compare" for BOTH pins, mirroring sync-version-carriers.mjs.
 *
 * The agy target is gated on `plugin/agy/package.json` being present. A tree without the agy
 * package (legacy fixtures, or a checkout predating it) is checked exactly as before; in this
 * repository the package is always present, so both pins are enforced.
 *
 * The pins are the seventh and ninth version carriers: the eight that
 * scripts/sync-version-carriers.mjs owns are all `.version` strings; each pin is a DEPENDENCY
 * RANGE string living in a nested object, so it was in no derivation or validation surface and
 * had to be edited by hand. That is how the 2026-10-10T05:11 window happened: `npm version`
 * lifted the npm side to 0.1.39 while the plugin side (including this pin) stayed at 0.1.38 for
 * ~60-90s, and the goal driver sampled the main checkout exactly there
 * (`CAUSE=plugin-core-dependency-not-exact`).
 *
 * This script is the one implementation of "derive + compare" for the pins, mirroring
 * sync-version-carriers.mjs. `scripts/check-version-carriers.sh` delegates the pins' checks here,
 * so the guard and the generator cannot disagree about what "exact" means.
 *
 * Modes (root defaults to '.', so both run bare in the repo root):
 *   --from-package [root]   read <root>/package.json `.version` and write it as the pin into every
 *                           present target (`plugin/package.json`, `plugin/agy/package.json`).
 *                           npm's `version` lifecycle runs this right after the carrier
 *                           generator, so the pins move inside the same `npm version` call and the
 *                           "core ahead, pin behind" window cannot hang.
 *   --check [root]          compare every present pin against <root>/package.json `.version`.
 *                           Exit 0 with `plugin core pin ok: <version>`; otherwise exit 1 with a
 *                           CAUSE code. This is the strict AC-004 criterion: it reports a MISSING
 *                           dependency too (`CAUSE=plugin-missing-core-dependency`).
 *   --check-if-declared [root]  the same comparison, but a package that declares no
 *                           `dependencies` object at all is out of scope and skipped.
 *                           scripts/check-version-carriers.sh uses this mode so the composite guard
 *                           enforces each pin's exactness without re-litigating the pre-existing
 *                           regression contract (a plugin/package.json with no `dependencies` is
 *                           pinned there as healthy). Presence is still enforced by strict
 *                           `--check` above, which is also what AC-004 reads.
 *   (no mode flag)          same as --from-package.
 *
 * Formatting: each file is rewritten with the indentation and trailing-newline style it already
 * uses, and only when the bytes actually change, so a no-op run leaves a clean tree and a second
 * run is byte-identical.
 *
 * Exit codes:
 *   0  success (check: every present pin exact; sync: pins written)
 *   1  CAUSE=plugin-missing-core-dependency    — a present package declares no
 *                                                @yalehwang/archguard dependency
 *      CAUSE=plugin-core-dependency-not-exact  — a pin exists but is not the core version
 *                                                verbatim (includes any ^/~ range)
 *      CAUSE=plugin-core-pin-unreadable        — package.json / a target manifest is missing
 *                                                (for a mandatory target) or unparseable, or
 *                                                carries no version string
 *   2  usage error (unknown flag)
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const CORE_DEP = '@yalehwang/archguard';
const CORE_PKG = 'package.json';

/**
 * The packages carrying an exact-core pin. `optional` targets are gated on their manifest
 * being present, so a tree without the agy package (legacy fixtures) is checked exactly as
 * before; in this repository the agy package is always present, so both pins are enforced.
 */
const PIN_TARGETS = [
  { file: path.join('plugin', 'package.json'), optional: false },
  { file: path.join('plugin', 'agy', 'package.json'), optional: true },
];

function dieUnreadable(detail) {
  process.stderr.write(`CAUSE=plugin-core-pin-unreadable: ${detail}\n`);
  process.exit(1);
}

/** Read + parse one JSON file. Any failure to read or parse is "unreadable", never a mismatch. */
function readJson(root, rel) {
  const full = path.join(root, rel);
  let raw;
  try {
    raw = fs.readFileSync(full, 'utf-8');
  } catch {
    dieUnreadable(`${rel} — file not found`);
  }
  try {
    return { raw, doc: JSON.parse(raw) };
  } catch (exc) {
    dieUnreadable(`${rel} — cannot parse (${exc.message})`);
  }
}

/** The indentation unit the file already uses (tabs vs N spaces), so rewriting is byte-stable. */
function detectIndent(raw) {
  const match = raw.match(/^([ \t]+)\S/m);
  return match ? match[1] : '  ';
}

function serializeLike(doc, raw) {
  return JSON.stringify(doc, null, detectIndent(raw)) + (raw.endsWith('\n') ? '\n' : '');
}

/** The reference version: the core package's own `.version`, exactly as AC-004 reads it. */
function coreVersion(root) {
  const { doc } = readJson(root, CORE_PKG);
  const version = doc.version;
  if (typeof version !== 'string' || version === '') dieUnreadable(`${CORE_PKG} — no version`);
  return version;
}

/** Targets in scope for `root`: the mandatory Claude pin plus any present optional pin. */
function activeTargets(root) {
  return PIN_TARGETS.filter((target) => !target.optional || fs.existsSync(path.join(root, target.file)));
}

function readPin(root, rel) {
  const { raw, doc } = readJson(root, rel);
  const deps = doc.dependencies;
  const declared = deps !== undefined && deps !== null && typeof deps === 'object' && !Array.isArray(deps);
  const dep = declared ? deps[CORE_DEP] : undefined;
  return { raw, doc, declared, dep };
}

function runCheck(root, { ifDeclared = false } = {}) {
  const core = coreVersion(root);
  const errors = [];
  const okFiles = [];

  for (const target of activeTargets(root)) {
    const { declared, dep } = readPin(root, target.file);

    // Guard mode: a package with no `dependencies` object at all is outside the composite
    // version-carrier guard's scope (the pre-existing regression contract pins that shape
    // healthy). Its absence of a core dependency is still reported by strict --check.
    if (ifDeclared && !declared) continue;

    if (dep === undefined || dep === null) {
      errors.push(`CAUSE=plugin-missing-core-dependency — ${target.file} 没有声明 ${CORE_DEP} 依赖`);
    } else if (dep !== core) {
      errors.push(
        `CAUSE=plugin-core-dependency-not-exact — ${target.file} 的 dependencies['${CORE_DEP}'] 是 '${dep}'，core 版本是 '${core}'；带范围会让 plugin 静默解析到另一个运行时版本`,
      );
    } else {
      okFiles.push(target.file);
    }
  }

  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`${error}\n`);
    process.exit(1);
  }

  for (const file of okFiles) process.stdout.write(`plugin core pin ok: ${core} (${file})\n`);
  process.exit(0);
}

function runSync(root) {
  const core = coreVersion(root);
  const targets = activeTargets(root);

  for (const target of targets) {
    const { raw, doc } = readPin(root, target.file);

    if (doc.dependencies === undefined) {
      doc.dependencies = {};
    } else if (typeof doc.dependencies !== 'object' || doc.dependencies === null || Array.isArray(doc.dependencies)) {
      dieUnreadable(`${target.file} — dependencies is not an object`);
    }
    doc.dependencies[CORE_DEP] = core;

    const next = serializeLike(doc, raw);
    if (next !== raw) fs.writeFileSync(path.join(root, target.file), next, 'utf-8');
  }

  for (const target of targets) process.stdout.write(`synced plugin core pin == ${core} (${target.file})\n`);
  process.exit(0);
}

function usage() {
  process.stdout.write(
    'usage: node scripts/sync-plugin-core-pin.mjs [--from-package|--check|--check-if-declared] [repo-root]\n' +
      '  --from-package      write the exact-core pins from package.json version (default)\n' +
      '  --check             compare every present pin; exit 1 on mismatch or absence\n' +
      '  --check-if-declared as --check, but skip a package that declares no dependencies at all\n',
  );
}

function main(argv) {
  let mode = 'sync';
  let root = '.';
  for (const arg of argv) {
    if (arg === '--check') mode = 'check';
    else if (arg === '--check-if-declared') mode = 'check-if-declared';
    else if (arg === '--from-package') mode = 'sync';
    else if (arg === '-h' || arg === '--help') {
      usage();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      process.stderr.write(`unknown flag: ${arg}\n`);
      usage();
      process.exit(2);
    } else {
      root = arg;
    }
  }
  if (mode === 'check') runCheck(root);
  else if (mode === 'check-if-declared') runCheck(root, { ifDeclared: true });
  else runSync(root);
}

main(process.argv.slice(2));
