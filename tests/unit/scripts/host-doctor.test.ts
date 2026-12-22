/**
 * Unit tests for scripts/host-doctor.ts.
 *
 * The doctor is judged end-to-end: every arm is a real spawn of
 * `node --experimental-strip-types scripts/host-doctor.ts --json` against a
 * throw-away HOME and a controlled PATH. A fixture that satisfies the host's
 * install surface must read `compatible`; deleting exactly one piece must flip
 * it to `incompatible`; removing the host CLI from PATH must read
 * `not-evaluated` — never `compatible`.
 *
 * The suite also pins the two doctors' evidence sources apart:
 *   - host-doctor reads HOME (per-host install state);
 *   - check-host-parity reads a repository root (the delivery surface).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  aggregateExit,
  CANONICAL_PORTABLE_SKILLS,
  EXIT_COMPATIBLE,
  EXIT_INCOMPATIBLE,
  EXIT_NOT_EVALUATED,
  resolveCoreEntry,
  findTomlTable,
  parseCodexArchguard,
} from '../../../scripts/host-doctor.js';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const DOCTOR = path.join(REPO_ROOT, 'scripts', 'host-doctor.ts');
const PARITY = path.join(REPO_ROOT, 'scripts', 'check-host-parity.ts');
const HOSTS_JSON = path.join(REPO_ROOT, 'plugin', 'hosts.json');

const PORTABLE_SKILLS = ['arch-layer-review', 'project-semantics-discovery'];

const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeFixture(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fixtures.push(dir);
  return dir;
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** A dummy executable so PATH lookup can see the host CLI. */
function makeCli(dir: string, name: string): string {
  const file = path.join(dir, name);
  writeFile(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
  return file;
}

interface DoctorRun {
  status: number | null;
  report: any;
  stdout: string;
  stderr: string;
}

function runDoctor(home: string, pathEnv: string): DoctorRun {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', DOCTOR, '--json'], {
    encoding: 'utf8',
    env: { HOME: home, PATH: pathEnv },
  });
  let report: any = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  return { status: result.status, report, stdout: result.stdout, stderr: result.stderr };
}

function hostRun(run: DoctorRun, host: string): any {
  return run.report?.hosts?.find((entry: any) => entry.host === host);
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Sorted `rel:sha256` snapshot of every regular file under root. */
function treeSnapshot(root: string): string[] {
  const entries: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) entries.push(`${path.relative(root, full)}:${sha256(full)}`);
    }
  };
  walk(root);
  return entries.sort();
}

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

interface HostFixture {
  home: string;
  bin: string;
  claudeInstall: string;
  codexConfig: string;
  agyPlugin: string;
}

function coreEntry(home: string): string {
  const core = path.join(home, 'pkg', 'dist', 'cli', 'index.js');
  writeFile(core, '// fixture core entry\n');
  return core;
}

function writeClaudeSurface(home: string, plugin: boolean): string {
  const installPath = path.join(
    home,
    '.claude',
    'plugins',
    'cache',
    'archguard',
    'archguard',
    '9.9.9'
  );
  const plugins: Record<string, unknown[]> = plugin
    ? { 'archguard@archguard': [{ scope: 'user', installPath, version: '9.9.9' }] }
    : {};
  if (plugin) {
    writeFile(path.join(installPath, 'mcp-launcher.mjs'), '// fixture launcher\n');
    writeFile(
      path.join(installPath, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            archguard: {
              command: 'node',
              args: ['${CLAUDE_PLUGIN_ROOT}/mcp-launcher.mjs'],
            },
          },
        },
        null,
        2
      )
    );
  }
  writeFile(
    path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins }, null, 2)
  );
  return installPath;
}

function writeCodexSurface(home: string, core: string): string {
  const config = path.join(home, '.codex', 'config.toml');
  writeFile(
    config,
    [
      '[mcp_servers.archguard]',
      `command = ${JSON.stringify(process.execPath)}`,
      `args = ${JSON.stringify([core, 'mcp'])}`,
      '',
    ].join('\n')
  );
  return config;
}

function writeAgySurface(home: string, skills: string[] = PORTABLE_SKILLS): string {
  const pluginDir = path.join(home, '.gemini', 'config', 'plugins', 'archguard');
  for (const name of skills) {
    writeFile(
      path.join(pluginDir, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\n---\n\nfixture skill body\n`
    );
  }
  writeFile(
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify(
      {
        mcpServers: {
          archguard: {
            command: process.execPath,
            args: [coreEntry(home), 'mcp'],
            disabled: false,
          },
        },
      },
      null,
      2
    )
  );
  return pluginDir;
}

/**
 * One HOME where all three hosts are compatible. Per-arm tests then break
 * exactly one host, so the aggregate exit code reflects only that mutation
 * (a single-host fixture would leave the other two not-evaluated and mask it).
 */
function buildAllHostsFixture(): HostFixture {
  const home = makeFixture('host-doctor-all-');
  const bin = path.join(home, 'bin');
  for (const cli of ['claude', 'codex', 'agy']) makeCli(bin, cli);
  const claudeInstall = writeClaudeSurface(home, true);
  const codexConfig = writeCodexSurface(home, coreEntry(home));
  const agyPlugin = writeAgySurface(home);
  return { home, bin, claudeInstall, codexConfig, agyPlugin };
}

// ---------------------------------------------------------------------------
// Nine branches (three hosts × compatible / incompatible / not-evaluated)
// ---------------------------------------------------------------------------

describe('claude arm', () => {
  it('reads compatible when archguard@archguard is installed at user scope with a resolvable launcher', () => {
    const fixture = buildAllHostsFixture();
    const run = runDoctor(fixture.home, fixture.bin);
    const entry = hostRun(run, 'claude');
    expect(run.status, run.stderr).toBe(EXIT_COMPATIBLE);
    expect(entry.verdict).toBe('compatible');
    expect(entry.cli).toBe(path.join(fixture.bin, 'claude'));
    expect(entry.evidence.some((file: string) => file.includes('mcp-launcher.mjs'))).toBe(true);
  });

  it('reads incompatible when the plugin is missing but the claude CLI exists', () => {
    const fixture = buildAllHostsFixture();
    writeClaudeSurface(fixture.home, false);
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_INCOMPATIBLE);
    expect(hostRun(run, 'claude').verdict).toBe('incompatible');
  });

  it('reads not-evaluated when the claude CLI is not on PATH', () => {
    const fixture = buildAllHostsFixture();
    fs.rmSync(path.join(fixture.bin, 'claude'));
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_NOT_EVALUATED);
    expect(hostRun(run, 'claude').verdict).toBe('not-evaluated');
  });
});

describe('codex arm', () => {
  it('reads compatible when [mcp_servers.archguard] args name an existing core entry', () => {
    const fixture = buildAllHostsFixture();
    const run = runDoctor(fixture.home, fixture.bin);
    const entry = hostRun(run, 'codex');
    expect(run.status, run.stderr).toBe(EXIT_COMPATIBLE);
    expect(entry.verdict).toBe('compatible');
    expect(entry.evidence.some((file: string) => file.endsWith('dist/cli/index.js'))).toBe(true);
  });

  it('reads incompatible when args point at a path that does not exist', () => {
    const fixture = buildAllHostsFixture();
    writeCodexSurface(
      fixture.home,
      path.join(os.tmpdir(), 'definitely-not-here', 'dist', 'cli', 'index.js')
    );
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_INCOMPATIBLE);
    expect(hostRun(run, 'codex').verdict).toBe('incompatible');
  });

  it('reads not-evaluated when the codex CLI is not on PATH', () => {
    const fixture = buildAllHostsFixture();
    fs.rmSync(path.join(fixture.bin, 'codex'));
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_NOT_EVALUATED);
    expect(hostRun(run, 'codex').verdict).toBe('not-evaluated');
  });
});

describe('agy arm', () => {
  it('reads compatible with both canonical skills and a user-level archguard registration', () => {
    const fixture = buildAllHostsFixture();
    const run = runDoctor(fixture.home, fixture.bin);
    const entry = hostRun(run, 'agy');
    expect(run.status, run.stderr).toBe(EXIT_COMPATIBLE);
    expect(entry.verdict).toBe('compatible');
    expect(entry.evidence.filter((file: string) => file.endsWith('SKILL.md')).length).toBe(
      PORTABLE_SKILLS.length
    );
  });

  it('reads incompatible when one canonical skill is deleted', () => {
    const fixture = buildAllHostsFixture();
    fs.rmSync(path.join(fixture.agyPlugin, 'skills', 'arch-layer-review'), {
      recursive: true,
      force: true,
    });
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_INCOMPATIBLE);
    expect(hostRun(run, 'agy').verdict).toBe('incompatible');
  });

  it('reads not-evaluated when the agy CLI is not on PATH', () => {
    const fixture = buildAllHostsFixture();
    fs.rmSync(path.join(fixture.bin, 'agy'));
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_NOT_EVALUATED);
    expect(hostRun(run, 'agy').verdict).toBe('not-evaluated');
  });
});

// ---------------------------------------------------------------------------
// Evidence-source separation + read-only guarantee + three-value aggregation
// ---------------------------------------------------------------------------

describe('evidence sources and read-only behaviour', () => {
  it('host-doctor evidence lives under HOME while check-host-parity evidence lives in the repo', () => {
    const fixture = buildAllHostsFixture();
    const doctor = runDoctor(fixture.home, fixture.bin);
    expect(doctor.report.home).toBe(fixture.home);
    expect(Object.prototype.hasOwnProperty.call(doctor.report, 'root')).toBe(false);

    const evidence = doctor.report.hosts.flatMap((entry: any) => entry.evidence);
    expect(evidence.length).toBeGreaterThan(0);
    for (const file of evidence) {
      expect(file.startsWith(fixture.home)).toBe(true);
      expect(file.startsWith(REPO_ROOT)).toBe(false);
    }

    const parity = spawnSync(
      process.execPath,
      ['--experimental-strip-types', PARITY, '--json', '--root', REPO_ROOT],
      { encoding: 'utf8', env: { HOME: fixture.home, PATH: fixture.bin } }
    );
    expect(parity.status, parity.stderr).toBe(0);
    const parityReport = JSON.parse(parity.stdout);
    expect(parityReport.root).toBe(REPO_ROOT);
    expect(parityReport.root.startsWith(fixture.home)).toBe(false);
  });

  it('does not write anything into the audited HOME', () => {
    const fixture = buildAllHostsFixture();
    const before = treeSnapshot(fixture.home);
    const run = runDoctor(fixture.home, fixture.bin);
    expect(run.status).toBe(EXIT_COMPATIBLE);
    expect(treeSnapshot(fixture.home)).toEqual(before);
  });

  it('aggregates 3 over 1 over 0', () => {
    const make = (verdict: 'compatible' | 'incompatible' | 'not-evaluated') =>
      ({ host: 'claude', verdict, reason: '', evidence: [], cli: null }) as any;
    expect(aggregateExit([make('compatible')])).toBe(EXIT_COMPATIBLE);
    expect(aggregateExit([make('compatible'), make('incompatible')])).toBe(EXIT_INCOMPATIBLE);
    expect(aggregateExit([make('incompatible'), make('not-evaluated')])).toBe(EXIT_NOT_EVALUATED);
  });
});

// ---------------------------------------------------------------------------
// Pure helpers + contract pin
// ---------------------------------------------------------------------------

describe('parsing helpers', () => {
  it('finds the archguard table and parses command/args without treating other keys as a pass', () => {
    const text = [
      '[mcp_servers.playwright]',
      'command = "npx"',
      '',
      '[mcp_servers.archguard]',
      'command = "node"',
      'args = ["/opt/archguard/dist/cli/index.js", "mcp"]',
      'default_tools_approval_mode = "auto"',
      '',
      '[mcp_servers.other]',
      'command = "x"',
    ].join('\n');
    const entry = parseCodexArchguard(findTomlTable(text, 'mcp_servers.archguard'));
    expect(entry.present).toBe(true);
    expect(entry.command).toBe('node');
    expect(entry.args).toEqual(['/opt/archguard/dist/cli/index.js', 'mcp']);
    // `default_tools_approval_mode` is body text, not a field this reader trusts.
    expect(Object.keys(entry).sort()).toEqual(['args', 'command', 'present']);
  });

  it('resolves only existing dist/cli/index.js entries', () => {
    const home = makeFixture('host-doctor-core-');
    const core = coreEntry(home);
    expect(resolveCoreEntry([core, 'mcp'], home)).toBe(core);
    expect(resolveCoreEntry([path.join(home, 'nope', 'dist', 'cli', 'index.js')], home)).toBeNull();
  });

  it('pins the doctor skill list to plugin/hosts.json portableSkills', () => {
    const contract = JSON.parse(fs.readFileSync(HOSTS_JSON, 'utf8'));
    expect([...CANONICAL_PORTABLE_SKILLS].sort()).toEqual([...contract.portableSkills].sort());
  });
});
