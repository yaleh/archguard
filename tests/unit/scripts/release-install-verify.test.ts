/**
 * Tests for scripts/verify-release-install.sh's agy face (gap-agy-release-carriers).
 *
 * The release-install verifier must:
 *   - print a three-package install plan in `--dry-run` (core / Claude plugin / agy plugin);
 *   - install the agy plugin from the `npm pack` ARTIFACT, never from a checkout directory;
 *   - read the skill and MCP-server counts from `agy plugin list`'s RAW output, as two separate
 *     numbers, while retaining the excerpt — never from the installer's own summary;
 *   - fail closed when the tarball is missing a required file or would carry node_modules;
 *   - exit 3 (cannot evaluate), not 0, when `agy` is missing from PATH.
 *
 * Every networked step is replaced by a deterministic shim: `npm install` writes the expected
 * manifests, `npm pack` delegates to the real (offline) npm, and `agy` emulates 1.5.25 while
 * deliberately printing a WRONG installer summary (`9 skills, 9 MCP servers`) so a verifier that
 * trusted it would be caught.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO_ROOT, 'scripts/verify-release-install.sh');
const REAL_PACKAGE = path.join(REPO_ROOT, 'plugin', 'agy');
const VERSION = '9.9.9';

const cleanups: string[] = [];

afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Context {
  scratch: string;
  pkg: string;
  installedDir(home: string): string;
  env(extra?: Record<string, string>, withAgy?: boolean): NodeJS.ProcessEnv;
  run(
    args: string[],
    extra?: Record<string, string>,
    withAgy?: boolean
  ): ReturnType<typeof spawnSync>;
  agyCalls(): string[][];
  npmCalls(): string[][];
}

const NPM_SHIM = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const argv = process.argv.slice(2);
if (process.env.NPM_SHIM_LOG) fs.appendFileSync(process.env.NPM_SHIM_LOG, JSON.stringify(argv) + '\\n');

if (argv[0] === 'install') {
  const prefixIndex = argv.indexOf('--prefix');
  const prefix = prefixIndex === -1 ? null : argv[prefixIndex + 1];
  if (!prefix) { process.stderr.write('shim: install without --prefix\\n'); process.exit(64); }
  for (const spec of argv.slice(1)) {
    if (!spec.startsWith('@yalehwang/')) continue;
    const at = spec.lastIndexOf('@');
    const name = spec.slice(0, at);
    const version = spec.slice(at + 1);
    const dir = path.join(prefix, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }, null, 2) + '\\n');
  }
  process.exit(0);
}

// "npm pack" is offline and deterministic; delegate it to the real npm.
const real = process.env.REAL_NPM;
if (!real) { process.stderr.write('shim: REAL_NPM is not set\\n'); process.exit(64); }
const result = cp.spawnSync(real, argv, { stdio: 'inherit', env: process.env });
process.exit(result.status === null ? 1 : result.status);
`;

const AGY_SHIM = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
if (process.env.AGY_SHIM_LOG) fs.appendFileSync(process.env.AGY_SHIM_LOG, JSON.stringify(argv) + '\\n');

const home = process.env.HOME || '';
const installed = path.join(home, '.gemini', 'config', 'plugins', 'archguard');

function skillDirs(dir) {
  const skills = path.join(dir, 'skills');
  if (!fs.existsSync(skills)) return [];
  return fs.readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(skills, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
    .sort();
}
function mcpNames(dir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'mcp_config.json'), 'utf8'));
    return Object.keys(cfg.mcpServers || {});
  } catch { return []; }
}
function versionOf(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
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
  fs.rmSync(installed, { recursive: true, force: true });
  fs.cpSync(src, installed, { recursive: true, dereference: true });
  // Deliberately WRONG summary: the verifier must not read this.
  process.stdout.write('  [ok]    archguard\\n');
  process.stdout.write('          \\u2714 skills      : 9 installed (installer summary, deliberately wrong)\\n');
  process.stdout.write('          \\u2714 mcpServers  : 9 installed (installer summary, deliberately wrong)\\n');
  process.exit(0);
}
if (cmd === 'plugin' && sub === 'list') {
  if (process.env.AGY_SHIM_LIST_OVERRIDE) {
    process.stdout.write(process.env.AGY_SHIM_LIST_OVERRIDE);
    process.exit(0);
  }
  const skills = skillDirs(installed);
  const mcps = mcpNames(installed);
  const parts = [];
  if (skills.length > 0) parts.push(plural(skills.length, 'skill'));
  if (mcps.length > 0) parts.push(plural(mcps.length, 'MCP server'));
  process.stdout.write('Installed plugins:\\n');
  process.stdout.write('- archguard (enabled, ' + versionOf(installed) + ')\\n');
  process.stdout.write('    Source:     antigravity\\n');
  process.stdout.write('    Components: ' + (parts.join(', ') || 'none') + '\\n');
  process.exit(0);
}
process.stderr.write('shim: unhandled invocation: ' + argv.join(' ') + '\\n');
process.exit(64);
`;

function writeExecutable(file: string, content: string): void {
  fs.writeFileSync(file, content, { mode: 0o755 });
}

/** A copy of the real agy package with a chosen version. */
function makePackage(dest: string, version = VERSION): void {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(REAL_PACKAGE, dest, { recursive: true });
  const pkgFile = path.join(dest, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as Record<string, unknown>;
  pkg.version = version;
  fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
}

function newContext(): Context {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'release-install-verify-'));
  cleanups.push(scratch);

  const binAll = path.join(scratch, 'bin');
  const binNoAgy = path.join(scratch, 'bin-no-agy');
  const nodeDir = path.dirname(process.execPath);
  fs.mkdirSync(binAll, { recursive: true });
  fs.mkdirSync(binNoAgy, { recursive: true });
  writeExecutable(path.join(binAll, 'npm'), NPM_SHIM);
  writeExecutable(path.join(binAll, 'agy'), AGY_SHIM);
  writeExecutable(path.join(binNoAgy, 'npm'), NPM_SHIM);

  const npmPath = spawnSync('bash', ['-c', 'command -v npm'], { encoding: 'utf8' }).stdout.trim();
  if (!npmPath) throw new Error('cannot resolve the real npm binary for the shim');

  const agyLog = path.join(scratch, 'agy-calls.log');
  const npmLog = path.join(scratch, 'npm-calls.log');
  const pkg = path.join(scratch, 'package-under-test');
  makePackage(pkg);

  const env = (extra: Record<string, string> = {}, withAgy = true): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: path.join(scratch, 'agy-home'),
    XDG_CONFIG_HOME: path.join(scratch, 'xdg-config'),
    XDG_DATA_HOME: path.join(scratch, 'xdg-data'),
    PATH: `${withAgy ? binAll : binNoAgy}${path.delimiter}${nodeDir}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    REAL_NPM: npmPath,
    AGY_SHIM_LOG: agyLog,
    NPM_SHIM_LOG: npmLog,
    ...extra,
  });

  const readCalls = (file: string): string[][] =>
    fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];

  return {
    scratch,
    pkg,
    installedDir: (home) => path.join(home, '.gemini', 'config', 'plugins', 'archguard'),
    env,
    run: (args, extra, withAgy = true) =>
      spawnSync('bash', [SCRIPT, ...args], {
        encoding: 'utf8',
        env: env(extra, withAgy),
        cwd: REPO_ROOT,
      }),
    agyCalls: () => readCalls(agyLog),
    npmCalls: () => readCalls(npmLog),
  };
}

describe('verify-release-install.sh — dry-run plan', () => {
  it('prints a three-package install plan and keeps the install-verify marker', () => {
    const ctx = newContext();

    const r = ctx.run([VERSION, '--dry-run', '--agy-package-root', ctx.pkg]);

    expect(r.status, String(r.stderr)).toBe(0);
    const stdout = String(r.stdout);
    for (const name of [
      '@yalehwang/archguard',
      '@yalehwang/archguard-claude-plugin',
      '@yalehwang/archguard-agy-plugin',
    ]) {
      expect(stdout, `${name} must be named in the plan`).toContain(name);
    }
    expect(stdout.trim().split('\n').pop()).toBe('install-verify=success');
    // A dry run must not touch agy at all.
    expect(ctx.agyCalls()).toEqual([]);
  });

  it('runs the payload self-check against the real plugin/agy in dry-run mode', () => {
    const ctx = newContext();

    const r = ctx.run([VERSION, '--dry-run']);

    // The real package's version is not 9.9.9, but the dry run does not install, so only the
    // payload contract is judged — and it passes.
    expect(r.status, String(r.stderr)).toBe(0);
    expect(String(r.stdout)).toContain('agy payload: 4 required paths, no node_modules/');
  });
});

describe('verify-release-install.sh — agy input is the npm pack artifact', () => {
  it('installs from the unpacked tarball, not from the checkout, and reads agy raw counts', () => {
    const ctx = newContext();

    const r = ctx.run([VERSION, '--agy-package-root', ctx.pkg]);

    expect(r.status, String(r.stderr)).toBe(0);
    const stdout = String(r.stdout);

    // Counts come from `agy plugin list`'s own lines, as two separate numbers, with the excerpt.
    expect(stdout).toContain('agy-skills=2');
    expect(stdout).toContain('agy-mcp-servers=1');
    expect(stdout).toContain('Components: 2 skills, 1 MCP server');
    expect(stdout).toContain('agy-tarball-sha256=');

    // The install input is the unpacked tarball (`.../package`), not the package root.
    const installs = ctx.agyCalls().filter((call) => call[0] === 'plugin' && call[1] === 'install');
    expect(installs).toHaveLength(1);
    const source = installs[0][2];
    expect(path.basename(source)).toBe('package');
    expect(source.startsWith(ctx.pkg)).toBe(false);
    expect(stdout).toContain(`agy-install-source=${source}`);

    // The shim's installer summary says 9 skills / 9 MCP servers; exit 0 proves it was not read.
    expect(stdout).not.toContain('9 installed');
    expect(String(r.stderr)).not.toContain('9 installed');
  });

  it('exits 1 when agy reports 1 skill even though the tarball ships 2', () => {
    const ctx = newContext();
    const oneSkill =
      'Installed plugins:\n' +
      '- archguard (enabled, 9.9.9)\n' +
      '    Source:     antigravity\n' +
      '    Components: 1 skill, 1 MCP server\n';

    const r = ctx.run([VERSION, '--agy-package-root', ctx.pkg], {
      AGY_SHIM_LIST_OVERRIDE: oneSkill,
    });

    expect(r.status).toBe(1);
    expect(String(r.stderr)).toMatch(/reports 1 skill/);
    // The raw excerpt is retained on stdout even on the failing path.
    expect(String(r.stdout)).toContain('Components: 1 skill, 1 MCP server');
    expect(String(r.stdout).trim().split('\n').pop()).toBe('install-verify=failure');
  });

  it('exits 3 when agy is not on PATH', () => {
    const ctx = newContext();

    const r = ctx.run([VERSION, '--agy-package-root', ctx.pkg], {}, false);

    expect(r.status).toBe(3);
    expect(String(r.stderr)).toContain('CAUSE=install-verify-not-evaluable');
    expect(String(r.stdout).trim().split('\n').pop()).toBe('install-verify=failure');
  });
});

describe('verify-release-install.sh — published-artifact fail-closed self-check', () => {
  it('exits 1 when the tarball would miss one required skill', () => {
    const ctx = newContext();
    fs.rmSync(path.join(ctx.pkg, 'skills', 'project-semantics-discovery'), {
      recursive: true,
      force: true,
    });

    const r = ctx.run([VERSION, '--dry-run', '--agy-package-root', ctx.pkg]);

    expect(r.status).toBe(1);
    expect(String(r.stderr)).toContain('CAUSE=install-verify-failed');
    expect(String(r.stderr)).toMatch(/missing required path/);
    expect(String(r.stdout).trim().split('\n').pop()).toBe('install-verify=failure');
  });

  it('exits 1 when the files whitelist would carry node_modules', () => {
    const ctx = newContext();
    fs.mkdirSync(path.join(ctx.pkg, 'node_modules', 'sentinel-pkg'), { recursive: true });
    fs.writeFileSync(
      path.join(ctx.pkg, 'node_modules', 'sentinel-pkg', 'package.json'),
      '{"name":"sentinel-pkg","version":"0.0.0"}\n'
    );
    const pkgFile = path.join(ctx.pkg, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { files: string[] };
    pkg.files.push('node_modules/');
    fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);

    const r = ctx.run([VERSION, '--dry-run', '--agy-package-root', ctx.pkg]);

    expect(r.status).toBe(1);
    expect(String(r.stderr)).toMatch(/node_modules/);
    expect(String(r.stdout).trim().split('\n').pop()).toBe('install-verify=failure');
  });
});
