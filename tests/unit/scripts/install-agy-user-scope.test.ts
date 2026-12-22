/**
 * Tests for scripts/install-agy-user-scope.{sh,mjs}.
 *
 * Every case runs in an isolated temporary HOME with a fake `agy` shim on PATH;
 * the real `~/.gemini` is never read or written. The shim records every
 * invocation and simulates agy 1.5.25's install/list/uninstall and
 * mcp add/remove/list behaviour (including component counts derived from the
 * installed plugin copy, so `--verify` reads agy's own output).
 *
 * The assertions pin the readings from docs/dev-guide/agy-host-support-spike.md
 * (§3 user-level only, §3.3 comments silently tolerated) and
 * docs/dev-guide/agy-npm-package-form-spike.md (§T2 node_modules copied
 * verbatim, §T5 counts from `agy plugin list`).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INSTALLER = path.join(REPO_ROOT, 'scripts', 'install-agy-user-scope.mjs');
const CANONICAL_SKILLS = ['arch-layer-review', 'project-semantics-discovery'] as const;

const cleanups: string[] = [];

afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Context {
  scratch: string;
  home: string;
  binDir: string;
  logFile: string;
  pkg: string;
  coreRoot: string;
  coreEntry: string;
  installedDir: string;
  userConfig: string;
  env: (extra?: Record<string, string>) => NodeJS.ProcessEnv;
  run: (args: string[], extra?: Record<string, string>) => ReturnType<typeof spawnSync>;
  shimCalls: () => string[][];
}

/** The fake `agy` binary. Records argv, then emulates agy 1.5.25. */
const SHIM_SOURCE = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
if (process.env.AGY_SHIM_LOG) {
  fs.appendFileSync(process.env.AGY_SHIM_LOG, JSON.stringify(argv) + '\\n');
}
const home = process.env.HOME || '';
const configDir = path.join(home, '.gemini', 'config');
const pluginsDir = path.join(configDir, 'plugins');
const configPath = path.join(configDir, 'mcp_config.json');

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configPath, 'utf8')); }
  catch { return { mcpServers: {} }; }
}
function writeConfig(cfg) {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\\n');
}
function pluginDirs() {
  if (!fs.existsSync(pluginsDir)) return [];
  return fs.readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}
function skillsOf(name) {
  const dir = path.join(pluginsDir, name, 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
    .sort();
}
function mcpOf(name) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(pluginsDir, name, 'mcp_config.json'), 'utf8'));
    return Object.keys(cfg.mcpServers || {});
  } catch { return []; }
}
function versionOf(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pluginsDir, name, 'plugin.json'), 'utf8')).version || '0.0.0';
  } catch { return '0.0.0'; }
}
function plural(count, word) { return count + ' ' + word + (count === 1 ? '' : 's'); }

const [cmd, sub, ...rest] = argv;
if (cmd === '--version') { process.stdout.write('1.5.25\\n'); process.exit(0); }
if (cmd === 'plugin' && sub === 'install') {
  const src = rest[0];
  if (!src || !fs.existsSync(src)) {
    process.stderr.write('Error: install target must be a directory: ' + src + '\\n');
    process.exit(1);
  }
  const name = JSON.parse(fs.readFileSync(path.join(src, 'plugin.json'), 'utf8')).name;
  const dest = path.join(pluginsDir, name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  const skills = skillsOf(name);
  const mcps = mcpOf(name);
  process.stdout.write('  [ok]    ' + name + '\\n');
  process.stdout.write('          \\u2714 skills      : ' + skills.length + ' installed (' + skills.join(', ') + ')\\n');
  process.stdout.write('          \\u2714 mcpServers  : ' + mcps.length + ' installed (' + mcps.join(', ') + ')\\n');
  process.stdout.write('          Installed to ' + dest + '\\n');
  process.exit(0);
}
if (cmd === 'plugin' && sub === 'list') {
  const names = pluginDirs();
  if (!rest.includes('--json') && process.env.AGY_SHIM_LIST_OVERRIDE) {
    process.stdout.write(process.env.AGY_SHIM_LIST_OVERRIDE);
    process.exit(0);
  }
  if (rest.includes('--json')) {
    const payload = names.map((name) => ({
      name,
      enabled: true,
      version: versionOf(name),
      source: 'antigravity',
      path: path.join(pluginsDir, name),
      skills: skillsOf(name),
      mcpServers: mcpOf(name),
    }));
    process.stdout.write(JSON.stringify(payload, null, 2) + '\\n');
    process.exit(0);
  }
  if (names.length === 0) { process.stdout.write('No plugins installed.\\n'); process.exit(0); }
  process.stdout.write('Installed plugins:\\n');
  for (const name of names) {
    const parts = [];
    const skills = skillsOf(name);
    const mcps = mcpOf(name);
    if (skills.length > 0) parts.push(plural(skills.length, 'skill'));
    if (mcps.length > 0) parts.push(plural(mcps.length, 'MCP server'));
    process.stdout.write('- ' + name + ' (enabled, ' + versionOf(name) + ')\\n');
    process.stdout.write('    Source:     antigravity\\n');
    process.stdout.write('    Components: ' + (parts.join(', ') || 'none') + '\\n');
  }
  process.exit(0);
}
if (cmd === 'plugin' && sub === 'uninstall') {
  const name = rest[0];
  fs.rmSync(path.join(pluginsDir, name), { recursive: true, force: true });
  process.stdout.write('Uninstalled plugin "' + name + '"\\n');
  process.exit(0);
}
if (cmd === 'mcp' && sub === 'add') {
  const [name, command, ...args] = rest;
  const cfg = readConfig();
  cfg.mcpServers = cfg.mcpServers || {};
  cfg.mcpServers[name] = { args: [...args], command, disabled: false };
  writeConfig(cfg);
  process.stdout.write('Added MCP server "' + name + '" (stdio)\\n');
  process.exit(0);
}
if (cmd === 'mcp' && sub === 'remove') {
  const name = rest[0];
  const cfg = readConfig();
  if (!cfg.mcpServers || !cfg.mcpServers[name]) {
    process.stderr.write('Error: MCP server "' + name + '" not found\\n');
    process.exit(1);
  }
  delete cfg.mcpServers[name];
  writeConfig(cfg);
  process.stdout.write('Removed MCP server "' + name + '"\\n');
  process.exit(0);
}
if (cmd === 'mcp' && sub === 'list') {
  const cfg = readConfig();
  const names = Object.keys(cfg.mcpServers || {});
  if (names.length === 0) { process.stdout.write('No MCP servers configured.\\n'); process.exit(0); }
  process.stdout.write('NAME  TYPE   STATUS   COMMAND/URL\\n');
  for (const name of names) {
    const server = cfg.mcpServers[name];
    process.stdout.write(name + '  stdio  enabled  ' + server.command + ' ' + (server.args || []).join(' ') + '\\n');
  }
  process.exit(0);
}
process.stderr.write('shim: unhandled invocation: ' + argv.join(' ') + '\\n');
process.exit(64);
`;

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function writeSkill(root: string, name: string): void {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} fixture\n---\n\nfixture body\n`
  );
  fs.writeFileSync(path.join(dir, 'references', 'example.json'), '{"ok":true}\n');
}

interface PackageOptions {
  comments?: boolean;
  withNodeModules?: boolean;
  escapeSymlink?: boolean;
}

function makePackage(root: string, options: PackageOptions = {}): void {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'plugin.json'),
    `${JSON.stringify({ name: 'archguard', version: '0.1.45', description: 'fixture' }, null, 2)}\n`
  );
  const config = {
    mcpServers: {
      archguard: {
        command: 'node',
        args: ['/opt/archguard/dist/cli/index.js', 'mcp'],
        env: {},
      },
    },
  };
  const json = JSON.stringify(config, null, 2);
  fs.writeFileSync(
    path.join(root, 'mcp_config.json'),
    options.comments ? `${json}\n// agy tolerates this comment; JSON.parse does not\n` : `${json}\n`
  );
  for (const name of CANONICAL_SKILLS) writeSkill(root, name);
  if (options.withNodeModules) {
    const dep = path.join(root, 'node_modules', 'ms');
    fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(path.join(dep, 'index.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(dep, 'package.json'), '{"name":"ms","version":"2.1.3"}\n');
  }
  if (options.escapeSymlink) {
    const outside = path.join(path.dirname(root), 'outside-real.txt');
    fs.writeFileSync(outside, 'outside content\n');
    fs.symlinkSync(outside, path.join(root, 'link.txt'));
  }
}

function makeCoreEntry(coreRoot: string): string {
  const entry = path.join(coreRoot, 'dist', 'cli', 'index.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '#!/usr/bin/env node\nprocess.stdout.write("archguard mcp\\n");\n');
  return entry;
}

/** Deterministic snapshot of a tree: file hashes, directories, symlink targets. */
function snapshotTree(root: string): string {
  const rows: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isSymbolicLink()) rows.push(`L ${rel} -> ${fs.readlinkSync(full)}`);
      else if (entry.isDirectory()) {
        rows.push(`D ${rel}`);
        walk(full);
      } else rows.push(`F ${rel} ${sha256File(full)}`);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return rows.sort().join('\n');
}

function collectSymlinks(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) found.push(path.relative(dir, full));
      else if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return found;
}

function dirBytes(dir: string): number {
  let total = 0;
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else total += fs.statSync(full).size;
    }
  };
  walk(dir);
  return total;
}

function newContext(): Context {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-agy-install-'));
  cleanups.push(scratch);
  const home = path.join(scratch, 'home');
  const binDir = path.join(scratch, 'bin');
  const logFile = path.join(scratch, 'agy-calls.log');
  const pkg = path.join(scratch, 'pkg');
  const coreRoot = path.join(scratch, 'archguard-install');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'agy'), SHIM_SOURCE, { mode: 0o755 });
  const coreEntry = makeCoreEntry(coreRoot);
  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(scratch, 'xdg-config'),
    XDG_DATA_HOME: path.join(scratch, 'xdg-data'),
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
    AGY_SHIM_LOG: logFile,
    ...extra,
  });
  return {
    scratch,
    home,
    binDir,
    logFile,
    pkg,
    coreRoot,
    coreEntry,
    installedDir: path.join(home, '.gemini', 'config', 'plugins', 'archguard'),
    userConfig: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    env,
    run: (args, extra) =>
      spawnSync(process.execPath, [INSTALLER, ...args], {
        encoding: 'utf8',
        env: env(extra),
        cwd: REPO_ROOT,
      }),
    shimCalls: () =>
      fs.existsSync(logFile)
        ? fs
            .readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}

function readJson(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
}

describe('install-agy-user-scope — dry run', () => {
  it('prints the commands and writes nothing (no plugin install / mcp add)', () => {
    const ctx = newContext();
    makePackage(ctx.pkg, { withNodeModules: true, escapeSymlink: true });

    const before = snapshotTree(ctx.home);
    const result = ctx.run([
      '--dry-run',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);

    expect(result.status, String(result.stderr)).toBe(0);
    const stdout = String(result.stdout);
    expect(stdout).toContain('agy plugin install');
    expect(stdout).toContain('agy mcp add archguard');
    expect(stdout).toContain(ctx.coreEntry);
    expect(snapshotTree(ctx.home)).toBe(before);
    const calls = ctx.shimCalls();
    expect(calls.some((call) => call[0] === 'plugin' && call[1] === 'install')).toBe(false);
    expect(calls.some((call) => call[0] === 'mcp' && call[1] === 'add')).toBe(false);
  });
});

describe('install-agy-user-scope — install and verify', () => {
  it('installs 2 canonical skills, prunes node_modules, registers one user MCP, verify exits 0', () => {
    const ctx = newContext();
    makePackage(ctx.pkg, { withNodeModules: true });

    const install = ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]);
    expect(install.status, String(install.stderr)).toBe(0);

    const skillDirs = fs
      .readdirSync(path.join(ctx.installedDir, 'skills'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(skillDirs).toEqual([...CANONICAL_SKILLS].sort());
    expect(fs.existsSync(path.join(ctx.installedDir, 'node_modules'))).toBe(false);

    const installedConfig = readJson(path.join(ctx.installedDir, 'mcp_config.json'));
    expect(installedConfig.mcpServers.archguard.args[0]).toBe(ctx.coreEntry);
    expect(fs.existsSync(ctx.coreEntry)).toBe(true);

    const userConfig = readJson(ctx.userConfig);
    expect(Object.keys(userConfig.mcpServers)).toEqual(['archguard']);

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status, String(verify.stderr)).toBe(0);
    expect(String(verify.stdout)).toContain('skills=2');
    expect(String(verify.stdout)).toContain('mcpServers=1');
  });

  it('judges an already-installed package (2 canonical skills + MCP declaration) as exit 0', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    // Simulate a prior install without invoking the installer.
    fs.mkdirSync(path.dirname(ctx.installedDir), { recursive: true });
    fs.cpSync(ctx.pkg, ctx.installedDir, { recursive: true, dereference: true });
    const config = readJson(path.join(ctx.installedDir, 'mcp_config.json'));
    config.mcpServers.archguard.args[0] = ctx.coreEntry;
    fs.writeFileSync(
      path.join(ctx.installedDir, 'mcp_config.json'),
      `${JSON.stringify(config, null, 2)}\n`
    );

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status, String(verify.stderr)).toBe(0);
  });

  it('exits 1 when one canonical skill is missing', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    fs.rmSync(path.join(ctx.installedDir, 'skills', 'project-semantics-discovery'), {
      recursive: true,
      force: true,
    });

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status).toBe(1);
    expect(String(verify.stderr)).toMatch(/reports 1 skill/);

    // The shim's own raw line says 1 skill, 1 MCP server — the reading is agy's.
    const raw = spawnSync('agy', ['plugin', 'list'], {
      encoding: 'utf8',
      env: ctx.env(),
      cwd: REPO_ROOT,
    });
    expect(String(raw.stdout)).toContain('1 skill, 1 MCP server');
  });

  it('exits 3 when agy is not on PATH', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    const withoutAgy = { PATH: path.dirname(process.execPath) };
    const verify = ctx.run(
      ['--verify', '--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot],
      withoutAgy
    );
    expect(verify.status).toBe(3);
  });

  it('exits 3 when the core entry cannot be resolved', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    const emptyRoot = path.join(ctx.scratch, 'not-an-install');
    fs.mkdirSync(emptyRoot, { recursive: true });

    const verify = ctx.run(['--verify', '--package-root', ctx.pkg, '--archguard-root', emptyRoot]);
    expect(verify.status).toBe(3);
    expect(String(verify.stderr)).toMatch(/core entry/);
  });

  it('exits 1 when the installed core entry path does not exist', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    const configPath = path.join(ctx.installedDir, 'mcp_config.json');
    const config = readJson(configPath);
    config.mcpServers.archguard.args[0] = path.join(
      ctx.scratch,
      'missing',
      'dist',
      'cli',
      'index.js'
    );
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status).toBe(1);
    expect(String(verify.stderr)).toMatch(/does not match the resolved entry/);
  });
});

describe('install-agy-user-scope — strict JSON read-back', () => {
  it('install exits 1 when the source mcp_config.json carries a comment', () => {
    const ctx = newContext();
    makePackage(ctx.pkg, { comments: true });

    const install = ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]);
    expect(install.status).toBe(1);
    expect(String(install.stderr)).toMatch(/strict JSON/);
  });

  it('verify reads the installed copy, not the source package (comment injected after install)', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    // Source stays strict; the installed copy is what verify must read.
    expect(fs.readFileSync(path.join(ctx.pkg, 'mcp_config.json'), 'utf8')).not.toContain('//');
    const installedConfig = path.join(ctx.installedDir, 'mcp_config.json');
    fs.writeFileSync(installedConfig, `${fs.readFileSync(installedConfig, 'utf8')}// injected\n`);

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status).toBe(1);
    expect(String(verify.stderr)).toMatch(/strict JSON/);
  });

  it('verify exits 0 when the installed declaration is strict JSON naming archguard', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    const raw = fs.readFileSync(path.join(ctx.installedDir, 'mcp_config.json'), 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(JSON.parse(raw).mcpServers.archguard).toBeDefined();

    const verify = ctx.run([
      '--verify',
      '--package-root',
      ctx.pkg,
      '--archguard-root',
      ctx.coreRoot,
    ]);
    expect(verify.status, String(verify.stderr)).toBe(0);
  });
});

describe('install-agy-user-scope — counts come from agy', () => {
  it('reads skills and MCP servers as two separate numbers from the raw agy line', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);

    const oneSkill =
      'Installed plugins:\n' +
      '- archguard (enabled, 0.1.45)\n' +
      '    Source:     antigravity\n' +
      '    Components: 1 skill, 1 MCP server\n';
    const skillMismatch = ctx.run(
      ['--verify', '--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot],
      { AGY_SHIM_LIST_OVERRIDE: oneSkill }
    );
    expect(skillMismatch.status).toBe(1);
    expect(String(skillMismatch.stderr)).toMatch(/reports 1 skill/);
    // The raw excerpt is retained in the output.
    expect(String(skillMismatch.stdout)).toContain('Components: 1 skill, 1 MCP server');

    // Changing only the MCP count must also be caught: the two readings are separate.
    const twoMcp =
      'Installed plugins:\n' +
      '- archguard (enabled, 0.1.45)\n' +
      '    Source:     antigravity\n' +
      '    Components: 2 skills, 2 MCP servers\n';
    const mcpMismatch = ctx.run(
      ['--verify', '--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot],
      { AGY_SHIM_LIST_OVERRIDE: twoMcp }
    );
    expect(mcpMismatch.status).toBe(1);
    expect(String(mcpMismatch.stderr)).toMatch(/reports 2 MCP server/);
  });
});

describe('install-agy-user-scope — staging hygiene', () => {
  it('prunes node_modules and reports the same installed size as the control package', () => {
    const withDeps = newContext();
    makePackage(withDeps.pkg, { withNodeModules: true });
    const first = withDeps.run([
      '--package-root',
      withDeps.pkg,
      '--archguard-root',
      withDeps.coreRoot,
    ]);
    expect(first.status, String(first.stderr)).toBe(0);
    expect(fs.existsSync(path.join(withDeps.installedDir, 'node_modules'))).toBe(false);
    const withDepsBytes = dirBytes(withDeps.installedDir);
    const withDepsDu = execFileSync('du', ['-sh', withDeps.installedDir], {
      encoding: 'utf8',
    }).trim();

    const control = newContext();
    makePackage(control.pkg, { withNodeModules: false });
    const second = control.run([
      '--package-root',
      control.pkg,
      '--archguard-root',
      control.coreRoot,
    ]);
    expect(second.status, String(second.stderr)).toBe(0);
    const controlBytes = dirBytes(control.installedDir);
    const controlDu = execFileSync('du', ['-sh', control.installedDir], {
      encoding: 'utf8',
    }).trim();

    console.log(`[du -sh] source with node_modules: ${withDepsDu} · control: ${controlDu}`);
    expect(withDepsBytes).toBe(controlBytes);
  });

  it('dereferences escaping symlinks into real files in the installed copy', () => {
    const ctx = newContext();
    makePackage(ctx.pkg, { escapeSymlink: true });

    const install = ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]);
    expect(install.status, String(install.stderr)).toBe(0);

    const installedLink = path.join(ctx.installedDir, 'link.txt');
    expect(fs.lstatSync(installedLink).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(installedLink, 'utf8')).toBe('outside content\n');
    expect(collectSymlinks(ctx.installedDir)).toEqual([]);
  });
});

describe('install-agy-user-scope — uninstall', () => {
  it('keeps a pre-existing user-level MCP registration unless --unregister is given', () => {
    const ctx = newContext();
    makePackage(ctx.pkg);
    // Pre-existing user-level registration (agy mcp list already lists archguard).
    fs.mkdirSync(path.dirname(ctx.userConfig), { recursive: true });
    fs.writeFileSync(
      ctx.userConfig,
      `${JSON.stringify(
        {
          mcpServers: {
            archguard: {
              args: [ctx.coreEntry, 'mcp'],
              command: 'node',
              disabled: false,
            },
          },
        },
        null,
        2
      )}\n`
    );

    const install = ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]);
    expect(install.status, String(install.stderr)).toBe(0);
    expect(ctx.shimCalls().some((call) => call[0] === 'mcp' && call[1] === 'add')).toBe(false);
    expect(Object.keys(readJson(ctx.userConfig).mcpServers)).toEqual(['archguard']);

    const uninstall = ctx.run(['--uninstall']);
    expect(uninstall.status, String(uninstall.stderr)).toBe(0);
    expect(fs.existsSync(ctx.installedDir)).toBe(false);
    expect(fs.existsSync(ctx.userConfig)).toBe(true);
    expect(Object.keys(readJson(ctx.userConfig).mcpServers)).toEqual(['archguard']);

    // Only --uninstall --unregister removes the registration.
    expect(ctx.run(['--package-root', ctx.pkg, '--archguard-root', ctx.coreRoot]).status).toBe(0);
    const unregister = ctx.run(['--uninstall', '--unregister']);
    expect(unregister.status, String(unregister.stderr)).toBe(0);
    expect(Object.keys(readJson(ctx.userConfig).mcpServers)).toEqual([]);
  });
});

describe('install-agy-user-scope — usage', () => {
  it('exits 2 on an unknown flag', () => {
    const ctx = newContext();
    expect(ctx.run(['--bogus']).status).toBe(2);
  });

  it('exits 2 when --unregister is used without --uninstall', () => {
    const ctx = newContext();
    expect(ctx.run(['--unregister']).status).toBe(2);
  });
});
