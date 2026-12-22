#!/usr/bin/env node
/**
 * host-doctor.ts — read-only, three-valued machine-state doctor for the three
 * supported hosts (claude / codex / agy).
 *
 * `check-host-parity.ts` judges the *repository delivery surface* from
 * `plugin/hosts.json`; this script judges **what this machine actually
 * installed** for a session:
 *
 *   - claude: `$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json` (default
 *     `~/.claude`) must contain a user-scope `archguard@archguard` entry whose
 *     MCP launcher actually resolves on disk.
 *   - codex: `$CODEX_HOME/config.toml` (default `~/.codex`) must contain a
 *     `[mcp_servers.archguard]` table whose `command` resolves and whose `args`
 *     name an existing core CLI entry (`dist/cli/index.js`). The mere presence
 *     of `default_tools_approval_mode` (or any other key) is not a pass signal.
 *   - agy: `~/.gemini/config/plugins/archguard` must carry every canonical
 *     portable skill plus a **user-level** `archguard` MCP registration in
 *     `~/.gemini/config/mcp_config.json`. A plugin-level `mcp_config.json` is
 *     bootstrap only: that server spawns with cwd = the plugin directory and
 *     cannot see the session workspace, so it is not a pass signal.
 *
 * Three values, never a boolean:
 *
 *   compatible      every install-surface reading passes
 *   incompatible    a CLI exists but the install surface is missing/wrong
 *   not-evaluated   cannot judge: CLI absent, file unreadable/unparseable, or
 *                   the host contract itself cannot be read
 *
 * Exit codes: 0 every host compatible · 1 at least one incompatible (and no
 * host not-evaluated) · 3 at least one host not-evaluated. 3 wins over 1
 * because "cannot judge" is the least confident reading.
 *
 * Read-only: this script installs nothing and writes no host configuration.
 * It reads `$HOME` (overridable by the standard host env vars) and
 * `plugin/hosts.json`; it never mutates either.
 *
 * Usage:
 *   node --experimental-strip-types scripts/host-doctor.ts [--json] [--home <dir>]
 *
 * The `--json` report is the consumable interface. `--home` exists for tests
 * and for auditing a fixture HOME without touching the real one.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Verdict = 'compatible' | 'incompatible' | 'not-evaluated';

export const EXIT_COMPATIBLE = 0;
export const EXIT_INCOMPATIBLE = 1;
export const EXIT_NOT_EVALUATED = 3;

export const HOST_IDS = ['claude', 'codex', 'agy'] as const;
export type HostId = (typeof HOST_IDS)[number];

/** Fallback pin, cross-checked against `plugin/hosts.json` by the unit test. */
export const CANONICAL_PORTABLE_SKILLS = [
  'arch-layer-review',
  'project-semantics-discovery',
] as const;

/** The core CLI entry every MCP registration must launch. */
export const CORE_CLI_SUBPATH = 'dist/cli/index.js';

export interface HostReading {
  host: HostId;
  verdict: Verdict;
  reason: string;
  /** Absolute paths this reading consulted (read or attempted). */
  evidence: string[];
  /** The CLI executable resolved from PATH, or null when it was not found. */
  cli: string | null;
}

export interface HostDoctorReport {
  home: string;
  contract: string;
  hosts: HostReading[];
  exitCode: 0 | 1 | 3;
}

interface Paths {
  home: string;
  pathEnv: string;
  claudeConfigDir: string;
  codexHome: string;
  agyConfigDir: string;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
export const CONTRACT_PATH = path.join(REPO_ROOT, 'plugin', 'hosts.json');

/** Resolve the machine paths this doctor reads from the process environment. */
export function resolvePaths(env: NodeJS.ProcessEnv = process.env, homeOverride?: string): Paths {
  const home = homeOverride?.trim() || env.HOME?.trim() || os.homedir();
  return {
    home,
    pathEnv: env.PATH ?? '',
    claudeConfigDir: env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'),
    codexHome: env.CODEX_HOME?.trim() || path.join(home, '.codex'),
    agyConfigDir: path.join(home, '.gemini', 'config'),
  };
}

/** Find `name` on PATH (or accept an explicit path). Returns the executable path or null. */
export function findExecutable(name: string, pathEnv: string): string | null {
  if (!name) return null;
  if (name.includes(path.sep)) {
    return isExecutable(name) ? path.resolve(name) : null;
  }
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Read a text file without throwing; distinguishes absent from unreadable. */
function readText(file: string): { ok: true; text: string } | { ok: false; absent: boolean; message: string } {
  try {
    return { ok: true, text: fs.readFileSync(file, 'utf8') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      absent: code === 'ENOENT' || code === 'ENOTDIR',
      message: `${file}: ${code ?? (error as Error).message}`,
    };
  }
}

function reading(
  host: HostId,
  verdict: Verdict,
  reason: string,
  evidence: string[],
  cli: string | null
): HostReading {
  return { host, verdict, reason, evidence: uniquePaths(evidence), cli };
}

function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths.filter((entry) => entry.length > 0))];
}

/** Expand a leading `~/` against the audited HOME and resolve to an absolute path. */
export function expandPath(value: string, home: string, base = process.cwd()): string {
  const trimmed = value.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return path.join(home, trimmed.slice(2));
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(base, trimmed);
}

/** First argument that names an existing core CLI entry, or null. */
export function resolveCoreEntry(args: string[], home: string): string | null {
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length === 0 || arg.startsWith('-')) continue;
    const resolved = expandPath(arg, home);
    if (!resolved.replace(/\\/g, '/').endsWith(CORE_CLI_SUBPATH)) continue;
    if (isFile(resolved)) return resolved;
  }
  return null;
}

function resolveCommand(command: string | null, paths: Paths): string | null {
  if (!command) return null;
  const expanded = expandPath(command, paths.home);
  if (path.isAbsolute(command) || command.startsWith('~')) {
    return isExecutable(expanded) ? expanded : null;
  }
  return findExecutable(command, paths.pathEnv);
}

// ---------------------------------------------------------------------------
// claude
// ---------------------------------------------------------------------------

interface InstalledPluginEntry {
  scope?: unknown;
  installPath?: unknown;
  version?: unknown;
}

/**
 * Resolve the MCP launcher named by an installed plugin's `.mcp.json`.
 * `${CLAUDE_PLUGIN_ROOT}` is expanded to the install path; the file must exist.
 */
export function resolveClaudeLauncher(
  installPath: string
): { ok: true; launcher: string; mcpJson: string | null } | { ok: false; reason: string; mcpJson: string | null } {
  const mcpJsonPath = path.join(installPath, '.mcp.json');
  const fallback = path.join(installPath, 'mcp-launcher.mjs');
  if (isFile(mcpJsonPath)) {
    const raw = readText(mcpJsonPath);
    if (!raw.ok) {
      return { ok: false, reason: `cannot read ${mcpJsonPath}`, mcpJson: mcpJsonPath };
    }
    let doc: any;
    try {
      doc = JSON.parse(raw.text);
    } catch {
      return {
        ok: false,
        reason: `${mcpJsonPath} is not valid JSON`,
        mcpJson: mcpJsonPath,
      };
    }
    const entry = doc?.mcpServers?.archguard;
    const args: unknown[] = Array.isArray(entry?.args) ? entry.args : [];
    for (const arg of args) {
      if (typeof arg !== 'string' || !arg.includes('mcp-launcher')) continue;
      const expanded = arg
        .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, installPath)
        .replace(/\$CLAUDE_PLUGIN_ROOT\b/g, installPath);
      const launcher = path.isAbsolute(expanded) ? expanded : path.resolve(installPath, expanded);
      if (isFile(launcher)) return { ok: true, launcher, mcpJson: mcpJsonPath };
    }
    if (isFile(fallback)) return { ok: true, launcher: fallback, mcpJson: mcpJsonPath };
    return {
      ok: false,
      reason: `.mcp.json names no existing mcp-launcher under ${installPath}`,
      mcpJson: mcpJsonPath,
    };
  }
  if (isFile(fallback)) return { ok: true, launcher: fallback, mcpJson: null };
  return { ok: false, reason: `no .mcp.json or mcp-launcher.mjs under ${installPath}`, mcpJson: null };
}

export function evaluateClaude(paths: Paths): HostReading {
  const evidence: string[] = [];
  const cli = findExecutable('claude', paths.pathEnv);
  if (!cli) {
    return reading(
      'claude',
      'not-evaluated',
      'claude CLI not found on PATH',
      [path.join(paths.claudeConfigDir, 'plugins', 'installed_plugins.json')],
      null
    );
  }

  const registry = path.join(paths.claudeConfigDir, 'plugins', 'installed_plugins.json');
  evidence.push(registry);
  if (!isFile(registry)) {
    return reading('claude', 'incompatible', 'installed_plugins.json is missing', evidence, cli);
  }
  const raw = readText(registry);
  if (!raw.ok) {
    return reading('claude', 'not-evaluated', `cannot read installed_plugins.json (${raw.message})`, evidence, cli);
  }
  let doc: any;
  try {
    doc = JSON.parse(raw.text);
  } catch {
    return reading('claude', 'not-evaluated', 'installed_plugins.json is not valid JSON', evidence, cli);
  }

  const entries: InstalledPluginEntry[] = Array.isArray(doc?.plugins?.['archguard@archguard'])
    ? doc.plugins['archguard@archguard']
    : [];
  const userEntries = entries.filter((entry) => entry && entry.scope === 'user');
  if (userEntries.length === 0) {
    return reading(
      'claude',
      'incompatible',
      entries.length === 0
        ? 'archguard@archguard is not installed'
        : 'archguard@archguard has no user-scope install',
      evidence,
      cli
    );
  }

  for (const entry of userEntries) {
    if (typeof entry.installPath !== 'string' || entry.installPath.trim().length === 0) continue;
    const installPath = expandPath(entry.installPath, paths.home);
    evidence.push(installPath);
    const launcher = resolveClaudeLauncher(installPath);
    if (launcher.mcpJson) evidence.push(launcher.mcpJson);
    if (launcher.ok) {
      evidence.push(launcher.launcher);
      return reading(
        'claude',
        'compatible',
        `archguard@archguard user install ${String(entry.version ?? '')} resolves its MCP launcher`,
        evidence,
        cli
      );
    }
  }
  return reading(
    'claude',
    'incompatible',
    'archguard@archguard user install exists but its MCP launcher does not resolve',
    evidence,
    cli
  );
}

// ---------------------------------------------------------------------------
// codex (minimal line-preserving TOML table reader)
// ---------------------------------------------------------------------------

export function normalizeTomlKey(raw: string): string {
  return String(raw)
    .trim()
    .split('.')
    .map((segment) => segment.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'))
    .join('.');
}

/** Return the body lines of `[mcp_servers.archguard]` (and descendants), or null. */
export function findTomlTable(text: string, tableKey: string): string[] | null {
  const lines = text.split(/\r?\n/);
  let inTable = false;
  let found = false;
  const body: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[[')) {
      if (inTable) break;
      continue;
    }
    const header = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (header) {
      const key = normalizeTomlKey(header[1]);
      if (key === tableKey) {
        inTable = true;
        found = true;
        continue;
      }
      if (inTable) {
        if (key.startsWith(`${tableKey}.`)) continue;
        break;
      }
      continue;
    }
    if (inTable && !/^\s*#/.test(line)) body.push(trimmed);
  }
  return found ? body : null;
}

function tomlStrings(value: string): string[] {
  const matches = value.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  const values: string[] = [];
  for (const match of matches) {
    try {
      values.push(JSON.parse(match));
    } catch {
      // A malformed string literal is not a resolvable argument.
    }
  }
  return values;
}

export function parseCodexArchguard(tableBody: string[] | null): {
  present: boolean;
  command: string | null;
  args: string[];
} {
  if (!tableBody) return { present: false, command: null, args: [] };
  const commandLine = tableBody.find((line) => /^command\s*=/.test(line));
  const argsLine = tableBody.find((line) => /^args\s*=/.test(line));
  const command = commandLine ? tomlStrings(commandLine)[0] ?? null : null;
  const args = argsLine ? tomlStrings(argsLine) : [];
  return { present: true, command, args };
}

export function evaluateCodex(paths: Paths): HostReading {
  const cli = findExecutable('codex', paths.pathEnv);
  const config = path.join(paths.codexHome, 'config.toml');
  if (!cli) {
    return reading('codex', 'not-evaluated', 'codex CLI not found on PATH', [config], null);
  }
  if (!isFile(config)) {
    return reading('codex', 'incompatible', 'config.toml is missing', [config], cli);
  }
  const raw = readText(config);
  if (!raw.ok) {
    return reading('codex', 'not-evaluated', `cannot read config.toml (${raw.message})`, [config], cli);
  }
  const entry = parseCodexArchguard(findTomlTable(raw.text, 'mcp_servers.archguard'));
  if (!entry.present) {
    return reading('codex', 'incompatible', '[mcp_servers.archguard] is not configured', [config], cli);
  }
  if (!resolveCommand(entry.command, paths)) {
    return reading(
      'codex',
      'incompatible',
      `[mcp_servers.archguard] command ${JSON.stringify(entry.command)} does not resolve`,
      [config],
      cli
    );
  }
  const core = resolveCoreEntry(entry.args, paths.home);
  if (!core) {
    return reading(
      'codex',
      'incompatible',
      `[mcp_servers.archguard] args name no existing ${CORE_CLI_SUBPATH}`,
      [config],
      cli
    );
  }
  return reading('codex', 'compatible', 'codex launches an existing core CLI entry', [config, core], cli);
}

// ---------------------------------------------------------------------------
// agy
// ---------------------------------------------------------------------------

export function readContractSkills(contractPath: string): {
  ok: boolean;
  skills: string[];
  reason?: string;
} {
  const raw = readText(contractPath);
  if (!raw.ok) return { ok: false, skills: [...CANONICAL_PORTABLE_SKILLS], reason: raw.message };
  try {
    const doc = JSON.parse(raw.text);
    const skills = Array.isArray(doc?.portableSkills)
      ? doc.portableSkills.filter((name: unknown): name is string => typeof name === 'string')
      : [];
    if (skills.length === 0) {
      return { ok: false, skills: [...CANONICAL_PORTABLE_SKILLS], reason: 'portableSkills is empty' };
    }
    return { ok: true, skills };
  } catch {
    return { ok: false, skills: [...CANONICAL_PORTABLE_SKILLS], reason: `${contractPath} is not valid JSON` };
  }
}

export function evaluateAgy(paths: Paths, skills: string[], contractReadable: boolean, contractReason?: string): HostReading {
  const cli = findExecutable('agy', paths.pathEnv);
  const pluginDir = path.join(paths.agyConfigDir, 'plugins', 'archguard');
  const mcpConfig = path.join(paths.agyConfigDir, 'mcp_config.json');
  if (!cli) {
    return reading('agy', 'not-evaluated', 'agy CLI not found on PATH', [pluginDir, mcpConfig], null);
  }
  if (!contractReadable) {
    return reading(
      'agy',
      'not-evaluated',
      `host contract unreadable: ${contractReason ?? CONTRACT_PATH}`,
      [pluginDir, mcpConfig],
      cli
    );
  }

  const evidence: string[] = [pluginDir, mcpConfig];
  if (!fs.existsSync(pluginDir)) {
    return reading('agy', 'incompatible', `plugin directory ${pluginDir} is missing`, evidence, cli);
  }
  const missingSkills = skills.filter((name) => !isFile(path.join(pluginDir, 'skills', name, 'SKILL.md')));
  if (missingSkills.length > 0) {
    return reading(
      'agy',
      'incompatible',
      `plugin is missing canonical skill(s): ${missingSkills.join(', ')}`,
      evidence,
      cli
    );
  }
  for (const name of skills) evidence.push(path.join(pluginDir, 'skills', name, 'SKILL.md'));

  if (!isFile(mcpConfig)) {
    return reading('agy', 'incompatible', 'user-level mcp_config.json is missing', evidence, cli);
  }
  const raw = readText(mcpConfig);
  if (!raw.ok) {
    return reading('agy', 'not-evaluated', `cannot read mcp_config.json (${raw.message})`, evidence, cli);
  }
  let doc: any;
  try {
    doc = JSON.parse(raw.text);
  } catch {
    return reading('agy', 'not-evaluated', 'mcp_config.json is not valid JSON', evidence, cli);
  }
  const entry = doc?.mcpServers?.archguard;
  if (!entry || typeof entry !== 'object') {
    return reading('agy', 'incompatible', 'no user-level archguard MCP registration', evidence, cli);
  }
  if (entry.disabled === true) {
    return reading('agy', 'incompatible', 'user-level archguard MCP registration is disabled', evidence, cli);
  }
  if (!resolveCommand(typeof entry.command === 'string' ? entry.command : null, paths)) {
    return reading(
      'agy',
      'incompatible',
      `user-level archguard MCP command ${JSON.stringify(entry.command)} does not resolve`,
      evidence,
      cli
    );
  }
  const args: string[] = Array.isArray(entry.args)
    ? entry.args.filter((value: unknown): value is string => typeof value === 'string')
    : [];
  const core = resolveCoreEntry(args, paths.home);
  if (!core) {
    return reading(
      'agy',
      'incompatible',
      `user-level archguard MCP args name no existing ${CORE_CLI_SUBPATH}`,
      evidence,
      cli
    );
  }
  evidence.push(core);
  return reading('agy', 'compatible', 'plugin skills and user-level MCP registration are present', evidence, cli);
}

// ---------------------------------------------------------------------------
// aggregation / CLI
// ---------------------------------------------------------------------------

/** 3 (cannot judge) wins over 1; 1 wins over 0. */
export function aggregateExit(readings: HostReading[]): 0 | 1 | 3 {
  if (readings.some((entry) => entry.verdict === 'not-evaluated')) return EXIT_NOT_EVALUATED;
  if (readings.some((entry) => entry.verdict === 'incompatible')) return EXIT_INCOMPATIBLE;
  return EXIT_COMPATIBLE;
}

/** Run every host arm against the resolved machine state, read-only. */
export function evaluateAll(
  paths: Paths,
  contractPath: string = CONTRACT_PATH
): HostDoctorReport {
  const contract = readContractSkills(contractPath);
  const hosts = [
    evaluateClaude(paths),
    evaluateCodex(paths),
    evaluateAgy(paths, contract.skills, contract.ok, contract.reason),
  ];
  return {
    home: paths.home,
    contract: contractPath,
    hosts,
    exitCode: aggregateExit(hosts),
  };
}

function parseArgs(argv: string[]): { json: boolean; home?: string; help: boolean } {
  const parsed: { json: boolean; home?: string; help: boolean } = { json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') parsed.json = true;
    else if (arg === '--home') parsed.home = argv[++i];
    else if (arg === '--help' || arg === '-h') parsed.help = true;
  }
  return parsed;
}

function renderHuman(report: HostDoctorReport): string {
  const lines = [`host doctor — HOME ${report.home}`, `contract: ${report.contract}`, ''];
  for (const entry of report.hosts) {
    lines.push(`${entry.host}: ${entry.verdict} — ${entry.reason}`);
    for (const file of entry.evidence) lines.push(`    evidence: ${file}`);
  }
  lines.push('', `exit: ${report.exitCode}`);
  return `${lines.join('\n')}\n`;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      'usage: node --experimental-strip-types scripts/host-doctor.ts [--json] [--home <dir>]\n'
    );
    process.exit(EXIT_COMPATIBLE);
  }
  const report = evaluateAll(resolvePaths(process.env, args.home));
  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(renderHuman(report));
  process.exitCode = report.exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
