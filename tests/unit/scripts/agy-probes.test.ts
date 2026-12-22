/**
 * Tests for plugin/scripts/agy-compat-probe.ts and agy-mcp-path-probe.ts.
 *
 * Every case uses a fake `agy` shim on PATH and throw-away HOME/fixture trees —
 * the real agy binary and the user's `~/.gemini` are never touched. The real-machine
 * readings (agy 1.5.25) are recorded in docs/dev-guide/agy-host-support-spike.md §9.
 *
 * What is pinned here:
 *   - the compat probe reads the declared skill set from plugin/hosts.json (not a
 *     hardcoded pair), reports present/bodyBytes/verdict per skill, and records the
 *     live argv verbatim (`--sandbox` + `--dangerously-skip-permissions`, no `--model`);
 *   - a missing expansion line — for the representative OR for the positive control —
 *     can never read as `compatible`; a missing `agy` reads as `not-evaluated`;
 *   - the MCP path probe measures the project-scoped candidates, the user-level
 *     config path, the user-level spawn cwd (session workspace) and the archguard
 *     JSON-RPC handshake, and refuses to return 0 when any record is unreadable.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const COMPAT_PROBE = path.join(REPO_ROOT, 'plugin', 'scripts', 'agy-compat-probe.ts');
const MCP_PROBE = path.join(REPO_ROOT, 'plugin', 'scripts', 'agy-mcp-path-probe.ts');

const cleanups: string[] = [];

afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeScratch(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  cleanups.push(dir);
  return dir;
}

/**
 * Fake `agy` 1.5.25. Emulates only the surfaces the two probes read:
 *   --version, `mcp list`, and print-mode (log-file expansion record + spawning the
 *   servers from HOME's mcp config the way agy spawns user-level servers).
 *
 * AGY_SHIM_MODE: ok (default) | no-expansion | auth-fail
 * AGY_SHIM_PROJECT_SERVERS: comma-separated names appended to `mcp list`
 * AGY_SHIM_SPAWN_CWD: cwd for spawned servers (default: the agy process cwd)
 */
const AGY_SHIM_SOURCE = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const argv = process.argv.slice(2);
if (process.env.AGY_SHIM_LOG) fs.appendFileSync(process.env.AGY_SHIM_LOG, JSON.stringify(argv) + '\\n');

function userConfig() {
  const home = process.env.HOME || '';
  try {
    return JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
  } catch {
    return { mcpServers: {} };
  }
}

if (argv.length === 1 && argv[0] === '--version') {
  process.stdout.write('1.5.25\\n');
  process.exit(0);
}

if (argv[0] === 'mcp' && argv[1] === 'list') {
  const servers = Object.keys(userConfig().mcpServers || {});
  for (const extra of (process.env.AGY_SHIM_PROJECT_SERVERS || '').split(',').filter(Boolean)) servers.push(extra);
  process.stdout.write('NAME  TYPE   STATUS   COMMAND/URL\\n');
  for (const name of servers) process.stdout.write(name + '  stdio  enabled  fake command\\n');
  process.exit(0);
}

let logFile = null;
let prompt = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--log-file') logFile = argv[i + 1];
  if (argv[i].startsWith('-p=')) prompt = argv[i].slice(3);
}
const mode = process.env.AGY_SHIM_MODE || 'ok';

if (prompt && prompt.startsWith('/')) {
  if (mode === 'auth-fail') {
    process.stdout.write(JSON.stringify({ status: 'ERROR', error: 'authentication failed or timed out' }) + '\\n');
    process.exit(1);
  }
  const skill = prompt.replace(/^\\//, '').split(/\\s+/)[0];
  if (mode !== 'no-expansion' && logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, 'I1208 00:00:00.000000 1 printmode.go:965] Print mode: expanded slash command "' + skill + '" (skill)\\n');
  } else if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, 'I1208 00:00:00.000000 1 printmode.go:100] Print mode: no slash command expansion\\n');
  }
  process.stdout.write(JSON.stringify({ status: 'SUCCESS', response: 'OK\\n' }) + '\\n');
  process.exit(0);
}

// Print mode without a slash command: emulate agy spawning the user-level servers.
const config = userConfig();
const cwd = process.env.AGY_SHIM_SPAWN_CWD || process.cwd();
const children = [];
for (const server of Object.values(config.mcpServers || {})) {
  if (!server || typeof server.command !== 'string') continue;
  children.push(spawn(server.command, Array.isArray(server.args) ? server.args : [], {
    cwd,
    env: { ...process.env, ...(server.env || {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
}
process.stdout.write(JSON.stringify({ status: 'SUCCESS', response: 'OK\\n' }) + '\\n');
setTimeout(() => {
  for (const child of children) child.kill();
  process.exit(0);
}, 700);
`;

function makeFakeAgy(): { binDir: string; shimCalls: () => string[][] } {
  const binDir = makeScratch('agy-fake-bin');
  const shim = path.join(binDir, 'agy');
  fs.writeFileSync(shim, AGY_SHIM_SOURCE, { mode: 0o755 });
  const logFile = path.join(binDir, 'calls.ndjson');
  return {
    binDir,
    shimCalls: () =>
      fs.existsSync(logFile)
        ? fs
            .readFileSync(logFile, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [],
  };
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  report: any;
}

function runProbe(
  probe: string,
  args: string[],
  env: Record<string, string | undefined>
): RunResult {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', probe, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
  let report: any = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    report,
  };
}

interface FixturePackage {
  repoRoot: string;
  skillNames: string[];
}

/** A throw-away repo containing only hosts.json + the agy package skills. */
function makePackageFixture(skillNames: string[], overLimit: string[] = []): FixturePackage {
  const repoRoot = makeScratch('agy-probe-repo');
  const hosts = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'hosts.json'), 'utf8'));
  hosts.portableSkills = skillNames;
  fs.mkdirSync(path.join(repoRoot, 'plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(repoRoot, 'plugin', 'hosts.json'),
    `${JSON.stringify(hosts, null, 2)}\n`
  );
  for (const name of skillNames) {
    const dir = path.join(repoRoot, 'plugin', 'agy', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    const body = overLimit.includes(name) ? 'x'.repeat(24001) : `Body for ${name}.\n`;
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: fixture skill ${name}\n---\n${body}`
    );
  }
  return { repoRoot, skillNames };
}

describe('agy-compat-probe', () => {
  it('reports every declared skill, the live argv, and both expansion records', () => {
    const fake = makeFakeAgy();
    const run = runProbe(COMPAT_PROBE, ['--json'], { PATH: `${fake.binDir}:${process.env.PATH}` });

    expect(run.status).toBe(0);
    expect(run.report.verdict).toBe('compatible');
    expect(run.report.agy.version).toBe('1.5.25');

    const declared = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'hosts.json'), 'utf8')
    ).portableSkills;
    expect(run.report.skills.map((skill: any) => skill.name)).toEqual(declared);
    for (const skill of run.report.skills) {
      expect(skill.present).toBe(true);
      expect(typeof skill.bodyBytes).toBe('number');
      expect(skill.bodyBytes).toBeGreaterThan(0);
      expect(skill.withinBodyLimit).toBe(true);
      expect(skill.verdict).toBe('compatible');
    }

    const representative = run.report.live.runs.find(
      (entry: any) => entry.role === 'representative'
    );
    const control = run.report.live.runs.find((entry: any) => entry.role === 'positive-control');
    expect(representative.expanded).toBe(true);
    expect(control.expanded).toBe(true);
    expect(representative.expansionLines[0]).toContain(
      `expanded slash command "${representative.skill}" (skill)`
    );
    expect(control.expansionLines[0]).toContain(
      `expanded slash command "${control.skill}" (skill)`
    );

    for (const entry of [representative, control]) {
      expect(entry.argv).toContain('--sandbox');
      expect(entry.argv).toContain('--dangerously-skip-permissions');
      expect(entry.argv).not.toContain('--model');
      expect(entry.argv.join(' ')).toContain(`-p=/${entry.skill} `);
    }

    // The live eval runs in a temporary fixture workspace, not the user workspace.
    expect(run.report.live.workspace.startsWith(os.tmpdir())).toBe(true);
    expect(run.report.live.workspaceIsTemporary).toBe(true);
    expect(path.resolve(run.report.live.workspace)).not.toBe(REPO_ROOT);
  });

  it('never reads a missing expansion line as compatible (positive control disabled)', () => {
    const fake = makeFakeAgy();
    const run = runProbe(COMPAT_PROBE, ['--json', '--no-control'], {
      PATH: `${fake.binDir}:${process.env.PATH}`,
    });

    expect(run.status).toBe(1);
    expect(run.report.verdict).toBe('incompatible');
    expect(run.report.live.positiveControl.enabled).toBe(false);
    expect(run.report.live.runs.some((entry: any) => entry.role === 'positive-control')).toBe(
      false
    );
  });

  it('judges a readable log with no expansion line as incompatible', () => {
    const fake = makeFakeAgy();
    const run = runProbe(COMPAT_PROBE, ['--json'], {
      PATH: `${fake.binDir}:${process.env.PATH}`,
      AGY_SHIM_MODE: 'no-expansion',
    });

    expect(run.status).toBe(1);
    expect(run.report.verdict).toBe('incompatible');
    expect(run.report.live.runs.every((entry: any) => entry.logReadable)).toBe(true);
    expect(run.report.live.runs.every((entry: any) => entry.expanded === false)).toBe(true);
  });

  it('judges an unauthenticated agy run as not-evaluated, never compatible', () => {
    const fake = makeFakeAgy();
    const run = runProbe(COMPAT_PROBE, ['--json'], {
      PATH: `${fake.binDir}:${process.env.PATH}`,
      AGY_SHIM_MODE: 'auth-fail',
    });

    expect(run.status).toBe(3);
    expect(run.report.verdict).toBe('not-evaluated');
  });

  it('reads the skill set from hosts.json: a 3-skill fixture reports 3 and reds the oversized one', () => {
    const fixture = makePackageFixture(
      ['fixture-alpha', 'fixture-beta', 'fixture-gamma'],
      ['fixture-gamma']
    );
    const fake = makeFakeAgy();
    const run = runProbe(
      COMPAT_PROBE,
      ['--json', '--repo-root', fixture.repoRoot, '--skill', 'fixture-alpha'],
      { PATH: `${fake.binDir}:${process.env.PATH}` }
    );

    expect(run.report.contract.portableSkills).toEqual([
      'fixture-alpha',
      'fixture-beta',
      'fixture-gamma',
    ]);
    expect(run.report.skills).toHaveLength(3);
    const gamma = run.report.skills.find((skill: any) => skill.name === 'fixture-gamma');
    expect(gamma.present).toBe(true);
    expect(gamma.withinBodyLimit).toBe(false);
    expect(gamma.verdict).toBe('incompatible');
    expect(run.status).toBe(1);
    expect(run.report.verdict).toBe('incompatible');
  });

  it('exits 3 with verdict not-evaluated when agy is not on PATH', () => {
    const emptyBin = makeScratch('agy-empty-bin');
    const run = runProbe(COMPAT_PROBE, ['--json'], { PATH: emptyBin });

    expect(run.status).toBe(3);
    expect(run.report.verdict).toBe('not-evaluated');
    expect(run.report.agy.available).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// MCP path probe
// ---------------------------------------------------------------------------

const FAKE_ARCHGUARD_MCP_SERVER = `#!/usr/bin/env node
'use strict';
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const reply = (payload) => process.stdout.write(JSON.stringify(payload) + '\\n');
  if (message.method === 'server/discover') {
    reply({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  } else if (message.method === 'initialize') {
    reply({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'fake-archguard', version: '0.0.0' },
      },
    });
  } else if (message.method === 'tools/list') {
    reply({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'archguard_find_entity' }, { name: 'archguard_summary' }] } });
  }
});
`;

interface McpFixture {
  home: string;
  project: string;
  serverScript: string;
}

function makeMcpFixture(
  options: { configureArchguard?: boolean; userConfig?: string } = {}
): McpFixture {
  const root = makeScratch('agy-mcp-fixture');
  const home = path.join(root, 'home');
  const project = path.join(root, 'workspace');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(project, '.agents'), { recursive: true });

  const serverScript = path.join(root, 'fake-archguard-mcp.cjs');
  fs.writeFileSync(serverScript, FAKE_ARCHGUARD_MCP_SERVER, { mode: 0o755 });

  fs.writeFileSync(
    path.join(project, '.mcp.json'),
    `${JSON.stringify({ mcpServers: { 'probe-dot-mcp-json': { command: 'node', args: ['noop.js'] } } })}\n`
  );
  fs.writeFileSync(
    path.join(project, '.agents', 'mcp_config.json'),
    `${JSON.stringify({ mcpServers: { 'probe-dot-agents-mcp-config': { command: 'node', args: ['noop.js'] } } })}\n`
  );

  const configPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  if (options.userConfig !== undefined) {
    fs.writeFileSync(configPath, options.userConfig);
  } else if (options.configureArchguard !== false) {
    fs.writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          mcpServers: {
            archguard: { command: process.execPath, args: [serverScript], env: {} },
          },
        },
        null,
        2
      )}\n`
    );
  }
  return { home, project, serverScript };
}

function runMcpProbe(fakeBin: string, fixture: McpFixture, extraEnv: Record<string, string> = {}) {
  return runProbe(
    MCP_PROBE,
    ['--project', fixture.project, '--cwd', fixture.project, '--home', fixture.home, '--json'],
    { PATH: `${fakeBin}:${process.env.PATH}`, ...extraEnv }
  );
}

describe('agy-mcp-path-probe', () => {
  it('reads the user-level config, ignores project-scoped files, measures spawn cwd, and handshakes', () => {
    const fake = makeFakeAgy();
    const fixture = makeMcpFixture();
    const run = runMcpProbe(fake.binDir, fixture);

    expect(run.status).toBe(0);
    expect(run.report.verdict).toBe('compatible');
    expect(run.report.agy.version).toBe('1.5.25');
    expect(run.report.userLevelConfig.path).toBe(
      path.join(fixture.home, '.gemini', 'config', 'mcp_config.json')
    );
    expect(run.report.userLevelConfig.readable).toBe(true);
    expect(run.report.userLevelConfig.serverNames).toEqual(['archguard']);

    expect(run.report.projectScoped.files.map((file: any) => file.exists)).toEqual([true, true]);
    expect(run.report.projectScoped.agyList.listedServers).toContain('archguard');
    expect(run.report.projectScoped.consumed).toBe(false);

    expect(run.report.spawnCwd.measured).toBe(true);
    expect(run.report.spawnCwd.cwd).toBe(fs.realpathSync(fixture.project));
    expect(run.report.spawnCwd.matchesSessionWorkspace).toBe(true);
    expect(run.report.spawnCwd.argv).not.toContain('--model');

    expect(run.report.handshake.status).toBe('ok');
    expect(run.report.handshake.discover.errorCode).toBe(-32601);
    expect(run.report.handshake.discover.fallbackToInitialize).toBe(true);
    expect(run.report.handshake.initialize.protocolVersion).toBe('2025-06-18');
    expect(run.report.handshake.tools.count).toBe(2);
    expect(run.report.handshake.tools.hasArchguardTool).toBe(true);
  });

  it('judges project-scoped files that agy reads as incompatible', () => {
    const fake = makeFakeAgy();
    const fixture = makeMcpFixture();
    const run = runMcpProbe(fake.binDir, fixture, {
      AGY_SHIM_PROJECT_SERVERS: 'probe-dot-mcp-json',
    });

    expect(run.status).toBe(1);
    expect(run.report.verdict).toBe('incompatible');
    expect(run.report.projectScoped.consumed).toBe(true);
  });

  it('judges a user-level server spawned outside the session workspace as incompatible', () => {
    const fake = makeFakeAgy();
    const fixture = makeMcpFixture();
    const otherCwd = makeScratch('agy-other-cwd');
    const run = runMcpProbe(fake.binDir, fixture, { AGY_SHIM_SPAWN_CWD: otherCwd });

    expect(run.status).toBe(1);
    expect(run.report.verdict).toBe('incompatible');
    expect(run.report.spawnCwd.measured).toBe(true);
    expect(run.report.spawnCwd.matchesSessionWorkspace).toBe(false);
  });

  it('exits 3 when the archguard server is not configured', () => {
    const fake = makeFakeAgy();
    const fixture = makeMcpFixture({ userConfig: '{"mcpServers":{}}\n' });
    const run = runMcpProbe(fake.binDir, fixture);

    expect(run.status).toBe(3);
    expect(run.report.verdict).toBe('not-evaluated');
    expect(run.report.userLevelConfig.readable).toBe(true);
    expect(run.report.handshake.status).toBe('not-configured');
  });

  it('exits 3 when the user-level config is unreadable', () => {
    const fake = makeFakeAgy();
    const fixture = makeMcpFixture({ userConfig: '{ not json // comment\n' });
    const run = runMcpProbe(fake.binDir, fixture);

    expect(run.status).toBe(3);
    expect(run.report.verdict).toBe('not-evaluated');
    expect(run.report.userLevelConfig.readable).toBe(false);
  });

  it('exits 3 with verdict not-evaluated when agy is not on PATH', () => {
    const emptyBin = makeScratch('agy-empty-bin-mcp');
    const fixture = makeMcpFixture();
    const run = runProbe(
      MCP_PROBE,
      ['--project', fixture.project, '--cwd', fixture.project, '--home', fixture.home, '--json'],
      { PATH: emptyBin }
    );

    expect(run.status).toBe(3);
    expect(run.report.verdict).toBe('not-evaluated');
    expect(run.report.agy.available).toBe(false);
  });
});
