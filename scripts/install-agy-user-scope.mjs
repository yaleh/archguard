#!/usr/bin/env node
/**
 * install-agy-user-scope.mjs — repeatable, verifiable agy user-scope install for
 * ArchGuard.
 *
 * agy consumes neither Claude plugin manifests nor Codex TOML config. ArchGuard
 * ships an independent agy package at `plugin/agy/`, and this installer:
 *
 *   1. Stages a copy of that package with `cp -RL` semantics (symlinks
 *      dereferenced — agy refuses links that escape the package root) and with
 *      `node_modules/` pruned (agy copies a source directory verbatim, so a
 *      checkout that ran `npm install` would otherwise ship its whole dependency
 *      tree into `~/.gemini`).
 *   2. Resolves the ArchGuard core entry the same way the Codex installer does
 *      (`--archguard-root` / `$ARCHGUARD_INSTALL_ROOT` / `npm root -g`) and
 *      writes its absolute path into the staged `mcp_config.json`.
 *   3. Runs `agy plugin install <staging>`.
 *   4. Registers the MCP server at **user scope** (`agy mcp add`, only when
 *      `agy mcp list` does not already list it). A plugin-level server spawns
 *      with the plugin install directory as cwd; archguard analyses the session
 *      workspace, so the user-level registration is the one that works.
 *   5. Judges the result with the same readings as `--verify`.
 *
 * Why the read-back matters: agy's validator accepts `//` comments while a
 * strict `JSON.parse` fails, so a commented declaration is silently dropped but
 * the install still exits 0 (the quay I1 incident). The installed copy is
 * therefore re-read with `JSON.parse` and the component counts are parsed from
 * `agy plugin list` itself — never from the installer's own summary.
 *
 * Modes (mutually exclusive):
 *   (default)      install + register + verify
 *   --dry-run      print the commands that would run; write nothing
 *   --verify       judge an existing install
 *   --uninstall    remove the plugin; by default keeps the user-level MCP
 *                  registration. Add --unregister to remove it too.
 *
 * Exit codes: 0 all readings pass · 1 a reading is inconsistent · 2 usage error
 * · 3 cannot evaluate (agy missing, install dir unreadable, core entry
 * unresolvable).
 *
 * Usage:
 *   scripts/install-agy-user-scope.sh [options]
 *
 * Options:
 *   --archguard-root <dir>  Package root (contains dist/cli/index.js) or a
 *                           node_modules-style root (contains
 *                           @yalehwang/archguard/dist/cli/index.js) to launch.
 *                           Default: $ARCHGUARD_INSTALL_ROOT or `npm root -g`.
 *   --package-root <dir>    agy package to install (default: <repo>/plugin/agy).
 *   --dry-run               Print commands only; zero writes.
 *   --verify                Verify an existing install.
 *   --uninstall             Uninstall the plugin.
 *   --unregister            With --uninstall, also remove the user-level MCP
 *                           registration.
 *
 * Environment:
 *   HOME                   Required for install/verify/uninstall (agy state).
 *   XDG_CONFIG_HOME        Passed through; agy 1.5.25 ignores it (isolation
 *   XDG_DATA_HOME          requires overriding HOME).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveCliEntry } from './install-codex-user-scope.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
export const DEFAULT_PACKAGE_ROOT = path.join(REPO_ROOT, 'plugin', 'agy');
export const PLUGIN_NAME = 'archguard';
export const SERVER_NAME = 'archguard';

export const EXIT_OK = 0;
export const EXIT_INCONSISTENT = 1;
export const EXIT_USAGE = 2;
export const EXIT_NOT_EVALUABLE = 3;

const LOG_PREFIX = '[archguard-agy-install]';

/** `$HOME/.gemini/config/plugins` — agy 1.5.25's user-level plugin root. */
export function pluginsDir(home) {
  return path.join(home, '.gemini', 'config', 'plugins');
}

/** `$HOME/.gemini/config/mcp_config.json` — agy 1.5.25's user-level MCP config. */
export function userMcpConfigPath(home) {
  return path.join(home, '.gemini', 'config', 'mcp_config.json');
}

/**
 * Skill directory names under `<root>/skills` that carry a `SKILL.md`. agy
 * discovers skills from directory names inside `skills/`; requiring the file
 * keeps source-tree noise from counting as a skill.
 */
export function listSkillDirs(root) {
  const skillsRoot = path.join(root, 'skills');
  if (!fs.existsSync(skillsRoot)) return [];
  return fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && fs.existsSync(path.join(skillsRoot, entry.name, 'SKILL.md'))
    )
    .map((entry) => entry.name)
    .sort();
}

/** Parse a file as strict JSON, returning the failure instead of throwing. */
export function readStrictJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { ok: false, error: `cannot read ${file}: ${error.message}`, raw: null };
  }
  try {
    return { ok: true, value: JSON.parse(raw), raw };
  } catch (error) {
    return {
      ok: false,
      error: `${file} is not parseable as strict JSON (${error.message})`,
      raw,
    };
  }
}

/**
 * Extract the archguard block and the two component counts from `agy plugin
 * list`'s human-readable output, e.g.:
 *
 *   Installed plugins:
 *   - archguard (enabled, 0.1.45)
 *       Source:     antigravity
 *       Components: 2 skills, 1 MCP server
 *
 * Skills and MCP servers are read with separate expressions — they are two
 * quantities, and a zero-component plugin omits one of them entirely.
 */
export function parsePluginListRaw(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^-\s+archguard(\s|\()/.test(line.trim()));
  if (start === -1) {
    return { found: false, skills: null, mcpServers: null, excerpt: '' };
  }
  const block = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim().startsWith('- ')) break;
    block.push(lines[i]);
  }
  const joined = block.join('\n');
  const skillsMatch = /(\d+)\s+skills?\b/i.exec(joined);
  const mcpMatch = /(\d+)\s+MCP\s+servers?\b/i.exec(joined);
  return {
    found: true,
    skills: skillsMatch ? Number(skillsMatch[1]) : 0,
    mcpServers: mcpMatch ? Number(mcpMatch[1]) : 0,
    excerpt: joined.trimEnd(),
  };
}

/** Parse `agy plugin list --json`, isolating the outermost JSON array. */
export function parsePluginListJson(text) {
  const raw = String(text ?? '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start === -1 || end < start) {
    throw new Error('`agy plugin list --json` printed no JSON array');
  }
  const parsed = JSON.parse(raw.slice(start, end + 1));
  if (!Array.isArray(parsed)) {
    throw new Error('`agy plugin list --json` did not print an array');
  }
  return parsed;
}

/** Relative paths of every symlink under `dir` (never follows links). */
export function collectSymlinks(dir) {
  const found = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) found.push(path.relative(dir, full));
      else if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return found;
}

function runAgy(args, env) {
  return spawnSync('agy', args, {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveCore(options, env) {
  try {
    return { entry: resolveCliEntry({ archguardRoot: options.archguardRoot, env }) };
  } catch (error) {
    return { error: error.message };
  }
}

function expectedMcpCount(packageRoot) {
  const read = readStrictJson(path.join(packageRoot, 'mcp_config.json'));
  if (!read.ok) return null;
  const servers = read.value && read.value.mcpServers;
  return servers && typeof servers === 'object' ? Object.keys(servers).length : 0;
}

/**
 * Copy the package to a fresh staging directory with `cp -RL` semantics, then
 * write the resolved core entry into the staged `mcp_config.json`.
 *
 * Throws when the source declaration is not strict JSON (never silently strips
 * comments — the installed copy must be readable by `JSON.parse`).
 */
export function stagePackage(packageRoot, coreEntry) {
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-agy-stage-'));
  const packageDir = path.join(stagingRoot, 'package');
  try {
    fs.cpSync(packageRoot, packageDir, {
      recursive: true,
      dereference: true, // cp -RL: a symlink to a real file becomes that file.
      filter: (src) => path.basename(src) !== 'node_modules',
    });
    const configPath = path.join(packageDir, 'mcp_config.json');
    const read = readStrictJson(configPath);
    if (!read.ok) throw new Error(read.error);
    const server = read.value && read.value.mcpServers && read.value.mcpServers[SERVER_NAME];
    if (!server || !Array.isArray(server.args) || server.args.length === 0) {
      throw new Error(
        `${configPath} must declare mcpServers.${SERVER_NAME}.args as a non-empty array`
      );
    }
    server.args[0] = coreEntry;
    fs.writeFileSync(configPath, `${JSON.stringify(read.value, null, 2)}\n`);
    return { stagingRoot, packageDir };
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

/** Judge an existing install. Returns an exit code. */
function verifyInstall({ options, env, log, error, notEvaluable }) {
  const version = runAgy(['--version'], env);
  if (version.error || version.status !== 0) {
    return notEvaluable(
      `\`agy\` is not runnable on PATH (${version.error ? version.error.message : `exit ${version.status}`})`
    );
  }

  const rawList = runAgy(['plugin', 'list'], env);
  if (rawList.error || rawList.status !== 0) {
    return notEvaluable(
      `\`agy plugin list\` failed (${rawList.error ? rawList.error.message : `exit ${rawList.status}`}): ${String(rawList.stderr ?? '').trim()}`
    );
  }
  const counts = parsePluginListRaw(rawList.stdout);
  if (!counts.found) {
    return error(
      `archguard plugin is not installed: \`agy plugin list\` has no archguard entry\n${String(rawList.stdout ?? '').trimEnd()}`
    );
  }
  log(`agy plugin list (raw):\n${counts.excerpt}`);

  const jsonList = runAgy(['plugin', 'list', '--json'], env);
  if (jsonList.error || jsonList.status !== 0) {
    return notEvaluable(
      `\`agy plugin list --json\` failed (${jsonList.error ? jsonList.error.message : `exit ${jsonList.status}`})`
    );
  }
  let entries;
  try {
    entries = parsePluginListJson(jsonList.stdout);
  } catch (parseError) {
    return notEvaluable(`\`agy plugin list --json\` is unreadable: ${parseError.message}`);
  }
  const installed = entries.find((entry) => entry && entry.name === PLUGIN_NAME);
  if (!installed) {
    return error(`\`agy plugin list --json\` does not report the ${PLUGIN_NAME} plugin`);
  }

  const core = resolveCore(options, env);
  if (core.error) return notEvaluable(`cannot resolve the ArchGuard core entry: ${core.error}`);

  const installedDir = installed.path
    ? path.resolve(installed.path)
    : path.join(pluginsDir(env.HOME), PLUGIN_NAME);
  let stat;
  try {
    stat = fs.statSync(installedDir);
  } catch (statError) {
    return notEvaluable(`installed plugin directory ${installedDir} is not readable: ${statError.message}`);
  }
  if (!stat.isDirectory()) return notEvaluable(`${installedDir} is not a directory`);

  // The installed declaration is read back with strict JSON before anything
  // else: agy's validator tolerates comments while JSON.parse does not, so a
  // commented declaration is the failure this read-back exists to catch.
  const configPath = path.join(installedDir, 'mcp_config.json');
  const config = readStrictJson(configPath);
  if (!config.ok) {
    return error(`installed mcp_config.json is not readable as strict JSON: ${config.error}`);
  }
  const server = config.value && config.value.mcpServers && config.value.mcpServers[SERVER_NAME];
  if (!server) {
    return error(`installed mcp_config.json does not declare mcpServers.${SERVER_NAME}`);
  }
  const recorded = Array.isArray(server.args) ? server.args[0] : undefined;
  if (!recorded) {
    return error(`installed mcp_config.json declares no command entry for ${SERVER_NAME}`);
  }

  // Counts come from agy's own raw lines, compared against what the package
  // ships. JSON is used for the skill *names* only.
  const expectedSkills = listSkillDirs(options.packageRoot);
  const expectedMcp = expectedMcpCount(options.packageRoot);
  if (counts.skills !== expectedSkills.length) {
    return error(
      `agy plugin list reports ${counts.skills} skill(s); the package ships ${expectedSkills.length} (${expectedSkills.join(', ')})`
    );
  }
  if (expectedMcp !== null && counts.mcpServers !== expectedMcp) {
    return error(
      `agy plugin list reports ${counts.mcpServers} MCP server(s); the package declares ${expectedMcp}`
    );
  }
  const reportedSkills = [...(installed.skills ?? [])].sort();
  if (JSON.stringify(reportedSkills) !== JSON.stringify(expectedSkills)) {
    return error(
      `agy plugin list --json reports skills [${reportedSkills.join(', ')}]; expected [${expectedSkills.join(', ')}]`
    );
  }

  const nodeModules = path.join(installedDir, 'node_modules');
  if (fs.existsSync(nodeModules)) {
    return error(`installed copy contains node_modules/ (${nodeModules}) — staging must prune it`);
  }
  const links = collectSymlinks(installedDir);
  if (links.length > 0) {
    return error(`installed copy contains symlink(s) escaping staging: ${links.join(', ')}`);
  }

  if (path.resolve(recorded) !== path.resolve(core.entry)) {
    return error(
      `installed core entry ${recorded} does not match the resolved entry ${core.entry}`
    );
  }
  if (!fs.existsSync(recorded)) {
    return error(`installed core entry ${recorded} does not exist`);
  }

  log(`installed: ${installedDir}`);
  log(
    `readings: skills=${counts.skills} (agy raw), mcpServers=${counts.mcpServers} (agy raw), coreEntry=${recorded}`
  );
  return EXIT_OK;
}

function ensureUserLevelMcp(coreEntry, env, log, error) {
  const list = runAgy(['mcp', 'list'], env);
  if (list.error || list.status !== 0) {
    return error(
      `\`agy mcp list\` failed (${list.error ? list.error.message : `exit ${list.status}`})`
    );
  }
  if (new RegExp(`^${SERVER_NAME}\\s`, 'm').test(String(list.stdout ?? ''))) {
    log(`user-level MCP server ${SERVER_NAME} is already registered; left unchanged`);
    return EXIT_OK;
  }
  const add = runAgy(['mcp', 'add', SERVER_NAME, 'node', coreEntry, 'mcp'], env);
  if (add.error || add.status !== 0) {
    return error(
      `\`agy mcp add ${SERVER_NAME}\` failed (${add.error ? add.error.message : `exit ${add.status}`}): ${String(add.stderr ?? '').trim()}`
    );
  }
  log(`registered user-level MCP server ${SERVER_NAME} -> node ${coreEntry} mcp`);
  return EXIT_OK;
}

function install({ options, env, log, error, notEvaluable }) {
  const version = runAgy(['--version'], env);
  if (version.error || version.status !== 0) {
    return notEvaluable(
      `\`agy\` is not runnable on PATH (${version.error ? version.error.message : `exit ${version.status}`})`
    );
  }
  const core = resolveCore(options, env);
  if (core.error) return notEvaluable(`cannot resolve the ArchGuard core entry: ${core.error}`);

  let staged;
  try {
    staged = stagePackage(options.packageRoot, core.entry);
  } catch (stageError) {
    return error(`staging ${options.packageRoot} failed: ${stageError.message}`);
  }

  try {
    const result = runAgy(['plugin', 'install', staged.packageDir], env);
    if (result.error || result.status !== 0) {
      return error(
        `\`agy plugin install\` failed (${result.error ? result.error.message : `exit ${result.status}`}): ${String(result.stderr ?? '').trim()}`
      );
    }
    log(String(result.stdout ?? '').trimEnd() || 'agy plugin install completed');
    const mcp = ensureUserLevelMcp(core.entry, env, log, error);
    if (mcp !== EXIT_OK) return mcp;
    return verifyInstall({ options, env, log, error, notEvaluable });
  } finally {
    fs.rmSync(staged.stagingRoot, { recursive: true, force: true });
  }
}

function uninstall({ options, env, log, error, notEvaluable }) {
  const version = runAgy(['--version'], env);
  if (version.error || version.status !== 0) {
    return notEvaluable(
      `\`agy\` is not runnable on PATH (${version.error ? version.error.message : `exit ${version.status}`})`
    );
  }
  const result = runAgy(['plugin', 'uninstall', PLUGIN_NAME], env);
  if (result.error || result.status !== 0) {
    return error(
      `\`agy plugin uninstall ${PLUGIN_NAME}\` failed (${result.error ? result.error.message : `exit ${result.status}`}): ${String(result.stderr ?? '').trim()}`
    );
  }
  log(String(result.stdout ?? '').trimEnd() || `uninstalled plugin ${PLUGIN_NAME}`);

  if (!options.unregister) {
    log(
      `left the user-level MCP registration for ${SERVER_NAME} in place (pass --unregister to remove it)`
    );
    return EXIT_OK;
  }
  const remove = runAgy(['mcp', 'remove', SERVER_NAME], env);
  if (remove.error) {
    return error(`\`agy mcp remove ${SERVER_NAME}\` failed: ${remove.error.message}`);
  }
  if (remove.status === 0) {
    log(`unregistered user-level MCP server ${SERVER_NAME}`);
    return EXIT_OK;
  }
  if (/not found/i.test(`${remove.stderr ?? ''}${remove.stdout ?? ''}`)) {
    log(`user-level MCP server ${SERVER_NAME} was not registered; nothing to unregister`);
    return EXIT_OK;
  }
  return error(
    `\`agy mcp remove ${SERVER_NAME}\` failed (exit ${remove.status}): ${String(remove.stderr ?? '').trim()}`
  );
}

function dryRun({ options, env, log, notEvaluable }) {
  const core = resolveCore(options, env);
  if (core.error) return notEvaluable(`cannot resolve the ArchGuard core entry: ${core.error}`);
  log('dry-run: no writes will be performed');
  log(
    `  would run: agy plugin install <staging>  # cp -RL ${options.packageRoot} (node_modules/ pruned)`
  );
  log(
    `  would run: agy mcp add ${SERVER_NAME} node ${core.entry} mcp  # only if \`agy mcp list\` does not list ${SERVER_NAME}`
  );
  log(`  core entry: ${core.entry}`);
  return EXIT_OK;
}

function printHelp(log) {
  log('usage: install-agy-user-scope.sh [--dry-run|--verify|--uninstall [--unregister]]');
  log('                                  [--archguard-root <dir>] [--package-root <dir>]');
  log('  installs plugin/agy into agy, registers the archguard MCP server at user scope, and verifies.');
}

export function main(
  argv = process.argv.slice(2),
  env = process.env,
  io = { stdout: process.stdout, stderr: process.stderr }
) {
  const log = (message) => io.stdout.write(`${LOG_PREFIX} ${message}\n`);
  const error = (message) => {
    io.stderr.write(`${LOG_PREFIX} ERROR: ${message}\n`);
    return EXIT_INCONSISTENT;
  };
  const notEvaluable = (message) => {
    io.stderr.write(`${LOG_PREFIX} ERROR: ${message}\n`);
    return EXIT_NOT_EVALUABLE;
  };
  const usage = (message) => {
    io.stderr.write(`${LOG_PREFIX} USAGE: ${message}\n`);
    return EXIT_USAGE;
  };

  const options = {
    dryRun: false,
    verify: false,
    uninstall: false,
    unregister: false,
    archguardRoot: undefined,
    packageRoot: DEFAULT_PACKAGE_ROOT,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = (name) => {
      if (i + 1 >= argv.length) throw new Error(`${name} requires a value`);
      i += 1;
      return argv[i];
    };
    try {
      if (arg === '--dry-run') options.dryRun = true;
      else if (arg === '--verify') options.verify = true;
      else if (arg === '--uninstall') options.uninstall = true;
      else if (arg === '--unregister') options.unregister = true;
      else if (arg === '--archguard-root') options.archguardRoot = value(arg);
      else if (arg === '--package-root') options.packageRoot = value(arg);
      else if (arg === '--help' || arg === '-h') {
        printHelp(log);
        return EXIT_OK;
      } else {
        return usage(`unknown argument: ${arg}`);
      }
    } catch (error_) {
      return usage(error_.message);
    }
  }

  const modes = [options.dryRun, options.verify, options.uninstall].filter(Boolean).length;
  if (modes > 1) return usage('--dry-run, --verify and --uninstall are mutually exclusive');
  if (options.unregister && !options.uninstall) {
    return usage('--unregister is only valid with --uninstall');
  }
  if (!options.dryRun && !env.HOME) {
    return notEvaluable('HOME is required to locate agy user state');
  }
  if (!options.uninstall && !fs.existsSync(options.packageRoot)) {
    return error(`package root does not exist: ${options.packageRoot}`);
  }

  const context = { options, env, log, error, notEvaluable };
  if (options.dryRun) return dryRun(context);
  if (options.verify) return verifyInstall(context);
  if (options.uninstall) return uninstall(context);
  return install(context);
}

const isDirectRun = (() => {
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invoked === fileURLToPath(import.meta.url);
})();

if (isDirectRun) {
  process.exitCode = main(process.argv.slice(2));
}
