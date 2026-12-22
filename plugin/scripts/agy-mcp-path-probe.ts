#!/usr/bin/env node
/**
 * agy-mcp-path-probe.ts — measure where agy 1.5.25 reads MCP configuration from,
 * what cwd a user-level server is spawned in, and whether the configured
 * archguard server completes a JSON-RPC handshake.
 *
 * The probe answers four questions with machine readings, never assumptions:
 *
 *   1. Are project-scoped candidates (`.mcp.json`, `.agents/mcp_config.json`)
 *      read? It runs `agy mcp list` from the session workspace and compares the
 *      listed names against the server names those files declare.
 *   2. Where is the user-level configuration? It reads
 *      `$HOME/.gemini/config/mcp_config.json` (strict `JSON.parse`).
 *   3. What cwd does agy spawn a **user-level** server in? It stages an isolated
 *      HOME containing a recorder server, runs a real `agy` print-mode turn from
 *      the session workspace, and reads the cwd the server recorded. The
 *      contract is that this equals the session workspace, not the plugin dir.
 *   4. Does the configured archguard server speak the expected protocol? It
 *      spawns the configured command with the session workspace as cwd and runs
 *      `server/discover` → (-32601 fallback) `initialize` →
 *      `notifications/initialized` → `tools/list`.
 *
 * Three-valued, like the compat probe — doubt is never success:
 *   0 compatible      project-scoped files ignored, user-level spawn cwd ==
 *                     session workspace, handshake listed tools
 *   1 incompatible    a readable reading says no
 *   2 usage error
 *   3 not-evaluated   agy missing, configuration/record unreadable, handshake or
 *                     spawn-cwd record not obtained
 *
 * Usage:
 *   node --experimental-strip-types plugin/scripts/agy-mcp-path-probe.ts \
 *     --project <fixture> --cwd <fixture> --json [--home <dir>]
 *
 * Options:
 *   --project <dir>         Fixture project containing the project-scoped candidates
 *   --cwd <dir>             Session workspace agy runs in (default: --project)
 *   --home <dir>            HOME whose user-level config is measured (default: $HOME)
 *   --agy <path>            agy executable (default: $AGY_BIN or `agy`)
 *   --server <name>         Configured MCP server to handshake (default: archguard)
 *   --rpc-timeout <ms>      Per JSON-RPC response timeout (default: 15000)
 *   --print-timeout <secs>  agy --print-timeout for the cwd measurement (default: 60)
 *   --no-spawn-cwd          Skip the live spawn-cwd measurement
 *   --json                  Emit the machine-readable report
 *   --keep                  Keep the temporary measurement HOME
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXIT_COMPATIBLE, EXIT_INCOMPATIBLE, EXIT_NOT_EVALUATED, EXIT_USAGE, findOnPath } from './agy-compat-probe.ts';

export type Verdict = 'compatible' | 'incompatible' | 'not-evaluated';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const USER_CONFIG_REL = path.join('.gemini', 'config', 'mcp_config.json');
const PROJECT_CANDIDATES = ['.mcp.json', path.join('.agents', 'mcp_config.json')];

export interface CliOptions {
  project: string;
  cwd: string;
  home: string;
  agy: string;
  server: string;
  rpcTimeoutMs: number;
  printTimeoutSeconds: number;
  measureSpawnCwd: boolean;
  json: boolean;
  keep: boolean;
}

interface ProjectFileReading {
  path: string;
  exists: boolean;
  readable: boolean;
  serverNames: string[];
  error?: string;
}

export interface McpPathReport {
  probe: 'agy-mcp-path';
  generatedAt: string;
  verdict: Verdict;
  exitCode: number;
  agy: { command: string; path: string | null; version: string | null; available: boolean };
  project: string;
  cwd: string;
  userLevelConfig: {
    home: string;
    path: string;
    exists: boolean;
    readable: boolean;
    serverNames: string[];
    error?: string;
    configuredServer: { name: string; command: string; args: string[]; entryPath: string | null; entryExists: boolean | null } | null;
  };
  projectScoped: {
    files: ProjectFileReading[];
    agyList: { executed: boolean; exitCode: number | null; listedServers: string[]; error?: string };
    consumed: boolean;
  };
  spawnCwd: {
    measured: boolean;
    serverName: string;
    measurementHome: string | null;
    cwd: string | null;
    expectedCwd: string;
    matchesSessionWorkspace: boolean | null;
    argv: string[];
    error?: string;
  };
  handshake: {
    status: 'ok' | 'not-configured' | 'entry-missing' | 'unreadable' | 'error' | 'skipped';
    transport: 'stdio' | null;
    spawn: { command: string; args: string[]; cwd: string; argv: string[] } | null;
    discover: { requested: boolean; method: string; errorCode: number | null; fallbackToInitialize: boolean } | null;
    initialize: { protocolVersion: string | null; serverInfo: Record<string, unknown> | null } | null;
    tools: { count: number; names: string[]; hasArchguardTool: boolean } | null;
    error?: string;
  };
  notes: string[];
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    project: '',
    cwd: '',
    home: process.env.HOME || os.homedir(),
    agy: process.env.AGY_BIN || 'agy',
    server: 'archguard',
    rpcTimeoutMs: 15000,
    printTimeoutSeconds: 60,
    measureSpawnCwd: true,
    json: false,
    keep: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`${arg} requires a value`);
      i++;
      return next;
    };
    switch (arg) {
      case '--project':
        options.project = path.resolve(value());
        break;
      case '--cwd':
        options.cwd = path.resolve(value());
        break;
      case '--home':
        options.home = path.resolve(value());
        break;
      case '--agy':
        options.agy = value();
        break;
      case '--server':
        options.server = value();
        break;
      case '--rpc-timeout': {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--rpc-timeout must be a positive number of ms');
        options.rpcTimeoutMs = parsed;
        break;
      }
      case '--print-timeout': {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error('--print-timeout must be a non-negative number');
        options.printTimeoutSeconds = parsed;
        break;
      }
      case '--no-spawn-cwd':
        options.measureSpawnCwd = false;
        break;
      case '--json':
        options.json = true;
        break;
      case '--keep':
        options.keep = true;
        break;
      case '-h':
      case '--help':
        throw new Error(
          'usage: node --experimental-strip-types plugin/scripts/agy-mcp-path-probe.ts ' +
            '--project <fixture> [--cwd <fixture>] [--home <dir>] [--agy <path>] [--server <name>] ' +
            '[--rpc-timeout <ms>] [--print-timeout <secs>] [--no-spawn-cwd] [--json] [--keep]'
        );
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.project) throw new Error('--project is required');
  if (!options.cwd) options.cwd = options.project;
  return options;
}

function realpathOrNull(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function collectionNames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
}

function readJsonFile(file: string): { ok: true; value: any } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/** Parse `agy mcp list` output: first whitespace-delimited column of each non-header line. */
export function parseMcpList(stdout: string): string[] {
  const names: string[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^NAME\s+TYPE\s/i.test(line)) continue;
    if (/^No MCP servers configured/i.test(line)) continue;
    const name = line.split(/\s+/)[0];
    if (name) names.push(name);
  }
  return names;
}

interface JsonRpcClient {
  request: (method: string, params: unknown) => Promise<any>;
  notify: (method: string, params: unknown) => void;
  child: ReturnType<typeof spawn>;
  stderr: () => string;
}

function startJsonRpc(command: string, args: string[], cwd: string, timeoutMs: number): JsonRpcClient {
  const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  let buffer = '';
  let stderr = '';
  let nextId = 0;
  const pending = new Map<number, { resolve: (value: any) => void; timer: NodeJS.Timeout }>();

  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && message.id != null && pending.has(message.id)) {
        const entry = pending.get(message.id)!;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      }
    }
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.on('error', (error) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve({ error: { code: 'spawn', message: String(error.message) } });
    }
  });

  return {
    child,
    stderr: () => stderr,
    notify(method, params) {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    request(method, params) {
      return new Promise((resolve) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ timeout: true, id });
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
  };
}

async function handshake(
  options: CliOptions,
  config: { name: string; command: string; args: string[]; entryPath: string | null; entryExists: boolean | null } | null
): Promise<McpPathReport['handshake']> {
  const skipped: McpPathReport['handshake'] = {
    status: 'skipped',
    transport: null,
    spawn: null,
    discover: null,
    initialize: null,
    tools: null,
  };
  if (!config) return { ...skipped, status: 'not-configured', error: `server "${options.server}" is not configured` };
  if (config.entryExists === false) {
    return {
      ...skipped,
      status: 'entry-missing',
      error: `configured entry does not exist: ${config.entryPath}`,
    };
  }
  const argv = [config.command, ...config.args];
  const client = startJsonRpc(config.command, config.args, options.cwd, options.rpcTimeoutMs);
  try {
    const discover = await client.request('server/discover', {});
    const discoverErrorCode = discover?.error?.code ?? null;
    const fallback = discoverErrorCode === -32601;

    const initialize = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'archguard-agy-mcp-path-probe', version: '0.0.0' },
    });
    const initResult = initialize?.result ?? null;
    if (!initResult) {
      return {
        status: 'unreadable',
        transport: 'stdio',
        spawn: { command: config.command, args: config.args, cwd: options.cwd, argv },
        discover: { requested: true, method: 'server/discover', errorCode: discoverErrorCode, fallbackToInitialize: fallback },
        initialize: null,
        tools: null,
        error: discover?.timeout || initialize?.timeout
          ? 'initialize did not answer before the timeout'
          : `initialize failed: ${JSON.stringify(initialize?.error ?? initialize)}`,
      };
    }
    client.notify('notifications/initialized', {});

    const tools = await client.request('tools/list', {});
    const toolList = tools?.result?.tools;
    if (!Array.isArray(toolList)) {
      return {
        status: 'unreadable',
        transport: 'stdio',
        spawn: { command: config.command, args: config.args, cwd: options.cwd, argv },
        discover: { requested: true, method: 'server/discover', errorCode: discoverErrorCode, fallbackToInitialize: fallback },
        initialize: {
          protocolVersion: typeof initResult.protocolVersion === 'string' ? initResult.protocolVersion : null,
          serverInfo: initResult.serverInfo ?? null,
        },
        tools: null,
        error: tools?.timeout ? 'tools/list did not answer before the timeout' : `tools/list failed: ${JSON.stringify(tools?.error ?? tools)}`,
      };
    }
    const names = collectionNames(toolList.map((tool: any) => tool?.name));
    return {
      status: 'ok',
      transport: 'stdio',
      spawn: { command: config.command, args: config.args, cwd: options.cwd, argv },
      discover: { requested: true, method: 'server/discover', errorCode: discoverErrorCode, fallbackToInitialize: fallback },
      initialize: {
        protocolVersion: typeof initResult.protocolVersion === 'string' ? initResult.protocolVersion : null,
        serverInfo: initResult.serverInfo ?? null,
      },
      tools: {
        count: names.length,
        names,
        hasArchguardTool: names.some((name: string) => name.startsWith('archguard')),
      },
    };
  } finally {
    try {
      client.child.stdin?.end();
    } catch {
      // best effort
    }
    client.child.kill('SIGTERM');
  }
}

type SpawnCwdReading = McpPathReport['spawnCwd'];

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function measureSpawnCwd(options: CliOptions): SpawnCwdReading {
  const expectedCwd = realpathOrNull(options.cwd) || options.cwd;
  const reading: SpawnCwdReading = {
    measured: false,
    serverName: `${options.server}-cwd-probe`,
    measurementHome: null,
    cwd: null,
    expectedCwd,
    matchesSessionWorkspace: null,
    argv: [],
  };
  if (!options.measureSpawnCwd) return reading;

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-agy-mcp-cwd-'));
  reading.measurementHome = scratch;
  const home = path.join(scratch, 'home');
  const gemini = path.join(home, '.gemini', 'config');
  fs.mkdirSync(gemini, { recursive: true });
  const outFile = path.join(scratch, 'spawn-cwd.json');
  const recorder = path.join(scratch, 'record-cwd.mjs');
  fs.writeFileSync(
    recorder,
    [
      "import fs from 'node:fs';",
      "fs.writeFileSync(process.env.AGY_SPAWN_CWD_OUT, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }) + '\\n');",
      'process.stdin.resume();',
      'setTimeout(() => process.exit(0), 120000);',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(gemini, 'mcp_config.json'),
    `${JSON.stringify(
      {
        mcpServers: {
          [reading.serverName]: {
            command: process.execPath,
            args: [recorder],
            env: { AGY_SPAWN_CWD_OUT: outFile },
          },
        },
      },
      null,
      2
    )}\n`
  );

  const argv = [
    '--output-format',
    'json',
    '--print-timeout',
    `${options.printTimeoutSeconds}s`,
    '--log-file',
    path.join(scratch, 'agy.log'),
    '--dangerously-skip-permissions',
    '-p=Reply with the single token OK and nothing else.',
  ];
  reading.argv = argv;
  const run = spawnSync(options.agy, argv, {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: Math.max(30_000, (options.printTimeoutSeconds + 30) * 1000),
    env: { ...process.env, HOME: home },
  });
  const deadline = Date.now() + 20_000;
  while (!fs.existsSync(outFile) && Date.now() < deadline) sleep(100);

  const cleanup = (): void => {
    if (options.keep) return;
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
      reading.measurementHome = null;
    } catch {
      // leave it for inspection
    }
  };

  if (run.error && (run.error as NodeJS.ErrnoException).code === 'ENOENT') {
    reading.error = `agy could not be executed: ${String(run.error.message)}`;
    cleanup();
    return reading;
  }
  if (!fs.existsSync(outFile)) {
    reading.error = 'the user-level recorder server produced no spawn-cwd record';
    cleanup();
    return reading;
  }
  try {
    const record = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    reading.cwd = typeof record.cwd === 'string' ? record.cwd : null;
    reading.measured = reading.cwd != null;
    reading.matchesSessionWorkspace = reading.cwd != null && (realpathOrNull(reading.cwd) || reading.cwd) === expectedCwd;
  } catch (error) {
    reading.error = `spawn-cwd record unreadable: ${(error as Error).message}`;
  }
  cleanup();
  return reading;
}

async function runProbe(options: CliOptions): Promise<McpPathReport> {
  const report: McpPathReport = {
    probe: 'agy-mcp-path',
    generatedAt: new Date().toISOString(),
    verdict: 'not-evaluated',
    exitCode: EXIT_NOT_EVALUATED,
    agy: { command: options.agy, path: null, version: null, available: false },
    project: options.project,
    cwd: options.cwd,
    userLevelConfig: {
      home: options.home,
      path: path.join(options.home, USER_CONFIG_REL),
      exists: false,
      readable: false,
      serverNames: [],
      configuredServer: null,
    },
    projectScoped: {
      files: [],
      agyList: { executed: false, exitCode: null, listedServers: [] },
      consumed: false,
    },
    spawnCwd: {
      measured: false,
      serverName: '',
      measurementHome: null,
      cwd: null,
      expectedCwd: options.cwd,
      matchesSessionWorkspace: null,
      argv: [],
    },
    handshake: {
      status: 'skipped',
      transport: null,
      spawn: null,
      discover: null,
      initialize: null,
      tools: null,
    },
    notes: [],
  };

  // agy availability gates every reading (exit 3 when absent).
  const agyPath = findOnPath(options.agy);
  report.agy.path = agyPath;
  if (!agyPath) {
    report.notes.push(`agy executable not found on PATH: ${options.agy}`);
    return report;
  }
  const versionRun = spawnSync(options.agy, ['--version'], { encoding: 'utf8', timeout: 30_000, env: process.env });
  if (versionRun.error || versionRun.status !== 0) {
    report.notes.push(
      `agy --version failed: ${versionRun.error ? String(versionRun.error.message) : `exit ${String(versionRun.status)}`}`
    );
    return report;
  }
  report.agy.available = true;
  report.agy.version = (versionRun.stdout || '').trim().split(/\r?\n/)[0] || null;

  // 1. user-level configuration (strict JSON).
  const configPath = report.userLevelConfig.path;
  report.userLevelConfig.exists = fs.existsSync(configPath);
  const configRead = report.userLevelConfig.exists
    ? readJsonFile(configPath)
    : { ok: false as const, error: `missing: ${configPath}` };
  if (!configRead.ok) {
    report.userLevelConfig.error = configRead.error;
    report.notes.push(`user-level MCP config unreadable: ${configRead.error}`);
    return report;
  }
  report.userLevelConfig.readable = true;
  const servers = configRead.value?.mcpServers;
  const serverNames = servers && typeof servers === 'object' ? Object.keys(servers) : [];
  report.userLevelConfig.serverNames = serverNames;
  const configured = servers?.[options.server];
  if (configured && typeof configured === 'object') {
    const command = typeof configured.command === 'string' ? configured.command : '';
    const args = collectionNames(configured.args);
    const entryPath = args[0] && (path.isAbsolute(args[0]) || args[0].includes('/')) ? args[0] : null;
    report.userLevelConfig.configuredServer = {
      name: options.server,
      command,
      args,
      entryPath,
      entryExists: entryPath ? fs.existsSync(entryPath) : null,
    };
  }

  // 2. project-scoped candidates, and whether `agy mcp list` reflects them.
  for (const relative of PROJECT_CANDIDATES) {
    const candidate = path.resolve(options.project, relative);
    const reading: ProjectFileReading = {
      path: candidate,
      exists: fs.existsSync(candidate),
      readable: false,
      serverNames: [],
    };
    if (reading.exists) {
      const parsed = readJsonFile(candidate);
      if (parsed.ok) {
        reading.readable = true;
        const declared = parsed.value?.mcpServers;
        reading.serverNames = declared && typeof declared === 'object' ? Object.keys(declared) : [];
      } else {
        reading.error = parsed.error;
      }
    }
    report.projectScoped.files.push(reading);
  }

  const listRun = spawnSync(options.agy, ['mcp', 'list'], {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, HOME: options.home },
  });
  report.projectScoped.agyList.executed = !listRun.error;
  report.projectScoped.agyList.exitCode = typeof listRun.status === 'number' ? listRun.status : null;
  if (listRun.error) {
    report.projectScoped.agyList.error = String(listRun.error.message || listRun.error);
  } else if (listRun.status !== 0) {
    report.projectScoped.agyList.error = `agy mcp list exited ${String(listRun.status)}: ${(listRun.stderr || '').trim()}`;
  } else {
    report.projectScoped.agyList.listedServers = parseMcpList(listRun.stdout || '');
  }
  const declaredProjectServers = report.projectScoped.files.flatMap((file) => file.serverNames);
  report.projectScoped.consumed = declaredProjectServers.some((name) =>
    report.projectScoped.agyList.listedServers.includes(name)
  );

  // 3. user-level spawn cwd (real agy, isolated HOME with a recorder server).
  report.spawnCwd = measureSpawnCwd(options);

  // 4. JSON-RPC handshake with the configured archguard server.
  report.handshake = await handshake(options, report.userLevelConfig.configuredServer);

  // Verdict: unreadable first, then readable contradictions.
  const unreadable: string[] = [];
  if (!report.projectScoped.agyList.executed || report.projectScoped.agyList.error) {
    unreadable.push(report.projectScoped.agyList.error || 'agy mcp list did not run');
  }
  if (report.spawnCwd.measured !== true) {
    unreadable.push(report.spawnCwd.error || 'spawn cwd was not measured');
  }
  if (report.handshake.status !== 'ok') {
    unreadable.push(report.handshake.error || `handshake status: ${report.handshake.status}`);
  }
  if (unreadable.length > 0) {
    report.notes.push(...unreadable);
    report.verdict = 'not-evaluated';
    report.exitCode = EXIT_NOT_EVALUATED;
    return report;
  }
  if (report.projectScoped.consumed) {
    report.notes.push(`agy read project-scoped MCP servers: ${declaredProjectServers.join(', ')}`);
    report.verdict = 'incompatible';
    report.exitCode = EXIT_INCOMPATIBLE;
    return report;
  }
  if (report.spawnCwd.matchesSessionWorkspace !== true) {
    report.notes.push(`user-level server spawned in ${report.spawnCwd.cwd}, expected ${report.spawnCwd.expectedCwd}`);
    report.verdict = 'incompatible';
    report.exitCode = EXIT_INCOMPATIBLE;
    return report;
  }
  report.verdict = 'compatible';
  report.exitCode = EXIT_COMPATIBLE;
  return report;
}

function formatReport(report: McpPathReport): string {
  const lines: string[] = [];
  lines.push(`agy MCP path probe — verdict: ${report.verdict} (exit ${report.exitCode})`);
  lines.push(`agy: ${report.agy.version ?? 'unknown'} (${report.agy.path ?? report.agy.command})`);
  lines.push(`user-level config: ${report.userLevelConfig.path} readable=${report.userLevelConfig.readable}`);
  lines.push(`  servers: ${report.userLevelConfig.serverNames.join(', ') || '(none)'}`);
  if (report.userLevelConfig.configuredServer) {
    const server = report.userLevelConfig.configuredServer;
    lines.push(`  ${server.name}: ${[server.command, ...server.args].join(' ')} entryExists=${server.entryExists}`);
  }
  for (const file of report.projectScoped.files) {
    lines.push(
      `project-scoped ${file.path}: exists=${file.exists} readable=${file.readable} ` +
        `servers=${file.serverNames.join(', ') || '(none)'}`
    );
  }
  lines.push(`agy mcp list: ${report.projectScoped.agyList.listedServers.join(', ') || '(none)'}`);
  lines.push(`project-scoped consumed: ${report.projectScoped.consumed}`);
  lines.push(
    `spawn cwd: measured=${report.spawnCwd.measured} cwd=${report.spawnCwd.cwd ?? 'n/a'} ` +
      `expected=${report.spawnCwd.expectedCwd} matches=${report.spawnCwd.matchesSessionWorkspace}`
  );
  lines.push(`  agy argv: ${report.spawnCwd.argv.join(' ')}`);
  lines.push(`handshake: ${report.handshake.status}`);
  if (report.handshake.spawn) lines.push(`  server argv: ${report.handshake.spawn.argv.join(' ')}`);
  if (report.handshake.discover) {
    lines.push(
      `  server/discover: errorCode=${report.handshake.discover.errorCode} ` +
        `fallbackToInitialize=${report.handshake.discover.fallbackToInitialize}`
    );
  }
  if (report.handshake.initialize) {
    lines.push(`  initialize: protocolVersion=${report.handshake.initialize.protocolVersion ?? 'n/a'}`);
  }
  if (report.handshake.tools) {
    lines.push(`  tools/list: count=${report.handshake.tools.count} archguard=${report.handshake.tools.hasArchguardTool}`);
  }
  for (const note of report.notes) lines.push(`note: ${note}`);
  return lines.join('\n');
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH);
if (isEntrypoint) {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(EXIT_USAGE);
  }
  const report = await runProbe(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }
  process.exit(report.exitCode);
}
