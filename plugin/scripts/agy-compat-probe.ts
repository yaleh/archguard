#!/usr/bin/env node
/**
 * agy-compat-probe.ts — repeatable live compatibility probe for the agy host.
 *
 * Static half: read `plugin/hosts.json`'s `portableSkills` (the contract, never a
 * hardcoded pair of names), and for every declared skill check that its
 * `plugin/agy/skills/<name>/SKILL.md` exists and that its body stays within the
 * host's `skillBodyLimitBytes` (24000 on agy 1.5.25).
 *
 * Live half: stage a throw-away fixture workspace, copy the representative skill
 * into it, and run a real `agy` print-mode turn whose prompt starts with the
 * slash command. agy records the expansion in its `--log-file`:
 *
 *   printmode.go:965] Print mode: expanded slash command "arch-layer-review" (skill)
 *
 * A second, synthesized **positive control** skill is expanded the same way. Its
 * line is what distinguishes "this skill did not expand" from "the instrument is
 * broken": without the control a missing expansion line is not evidence of
 * compatibility, so the probe reports `incompatible`, never `compatible`.
 *
 * The live argv follows agy 1.5.25's measured shape:
 *   --output-format json --print-timeout <n>s --sandbox --log-file <path>
 *   --dangerously-skip-permissions -p=/<skill> <suffix>
 * `--dangerously-skip-permissions` is required because headless `-p` auto-denies
 * command permissions; there is deliberately no `--model` (agy chooses).
 *
 * Verdict is three-valued and never turns doubt into success:
 *   0 compatible      every declared skill is present/within the body cap, and
 *                     BOTH the representative and the positive control expanded
 *   1 incompatible    a readable reading says no (missing/oversized skill, or no
 *                     expansion line while the log itself was readable)
 *   2 usage error
 *   3 not-evaluated   agy is missing, not signed in, or a record cannot be read
 *
 * Usage:
 *   node --experimental-strip-types plugin/scripts/agy-compat-probe.ts [--json] [options]
 *
 * Options:
 *   --repo-root <dir>        Repository root (default: two levels above this file)
 *   --hosts <path>           hosts.json (default: <repo-root>/plugin/hosts.json)
 *   --package-root <dir>     agy package root (default: hosts.hosts.agy.packageRoot)
 *   --agy <path>             agy executable (default: $AGY_BIN or `agy`)
 *   --skill <name>           representative skill (default: first portableSkill)
 *   --control <name>         positive-control skill name (default: archguard-probe-control)
 *   --no-control             do not stage/run the positive control (negative arm)
 *   --print-timeout <secs>   agy --print-timeout (default: 120)
 *   --suffix <text>          prompt suffix after the slash command
 *   --keep-fixture           keep the fixture workspace for inspection
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { skillBodyBytes } from '../../scripts/check-host-parity.ts';

export const EXIT_COMPATIBLE = 0;
export const EXIT_INCOMPATIBLE = 1;
export const EXIT_USAGE = 2;
export const EXIT_NOT_EVALUATED = 3;

export const DEFAULT_BODY_LIMIT_BYTES = 24000;
export const DEFAULT_CONTROL_SKILL = 'archguard-probe-control';
export const DEFAULT_SUFFIX = 'Reply with the single token OK and nothing else.';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..', '..');

export type Verdict = 'compatible' | 'incompatible' | 'not-evaluated';

export interface CliOptions {
  repoRoot: string;
  hostsPath: string;
  packageRoot: string | null;
  agy: string;
  skill: string | null;
  control: string;
  controlEnabled: boolean;
  printTimeoutSeconds: number;
  suffix: string;
  json: boolean;
  keepFixture: boolean;
}

export interface SkillReading {
  name: string;
  present: boolean;
  path: string;
  bodyBytes: number | null;
  withinBodyLimit: boolean;
  verdict: Verdict;
}

export interface LiveRunReading {
  role: 'representative' | 'positive-control';
  skill: string;
  executed: boolean;
  argv: string[];
  cwd: string;
  logFile: string;
  logReadable: boolean;
  exitCode: number | null;
  spawnError: string | null;
  outputStatus: string | null;
  outputError: string | null;
  expansionLines: string[];
  expanded: boolean;
}

export interface CompatReport {
  probe: 'agy-compat';
  generatedAt: string;
  verdict: Verdict;
  exitCode: number;
  agy: { command: string; path: string | null; version: string | null; available: boolean };
  contract: {
    hostsPath: string;
    hostsReadable: boolean;
    portableSkills: string[];
    packageRoot: string | null;
    bodyLimitBytes: number;
    error?: string;
  };
  skills: SkillReading[];
  live: {
    workspace: string;
    workspaceIsTemporary: boolean;
    kept: boolean;
    representative: string | null;
    positiveControl: { name: string; enabled: boolean; staged: boolean };
    runs: LiveRunReading[];
  };
  notes: string[];
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    repoRoot: DEFAULT_REPO_ROOT,
    hostsPath: '',
    packageRoot: null,
    agy: process.env.AGY_BIN || 'agy',
    skill: null,
    control: DEFAULT_CONTROL_SKILL,
    controlEnabled: true,
    printTimeoutSeconds: 120,
    suffix: DEFAULT_SUFFIX,
    json: false,
    keepFixture: false,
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
      case '--json':
        options.json = true;
        break;
      case '--repo-root':
        options.repoRoot = path.resolve(value());
        break;
      case '--hosts':
        options.hostsPath = path.resolve(value());
        break;
      case '--package-root':
        options.packageRoot = path.resolve(value());
        break;
      case '--agy':
        options.agy = value();
        break;
      case '--skill':
        options.skill = value();
        break;
      case '--control':
        options.control = value();
        break;
      case '--no-control':
        options.controlEnabled = false;
        break;
      case '--print-timeout': {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error('--print-timeout must be a non-negative number');
        options.printTimeoutSeconds = parsed;
        break;
      }
      case '--suffix':
        options.suffix = value();
        break;
      case '--keep-fixture':
        options.keepFixture = true;
        break;
      case '-h':
      case '--help':
        throw new Error(
          'usage: node --experimental-strip-types plugin/scripts/agy-compat-probe.ts ' +
            '[--json] [--repo-root <dir>] [--hosts <path>] [--package-root <dir>] [--agy <path>] ' +
            '[--skill <name>] [--control <name>] [--no-control] [--print-timeout <secs>] ' +
            '[--suffix <text>] [--keep-fixture]'
        );
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.hostsPath) options.hostsPath = path.join(options.repoRoot, 'plugin', 'hosts.json');
  return options;
}

/** Locate an executable on PATH (null when absent). */
export function findOnPath(command: string): string | null {
  if (command.includes(path.sep) || command.includes('/')) {
    return fs.existsSync(command) ? path.resolve(command) : null;
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/** The exact live argv shape measured against agy 1.5.25. `--model` must never appear. */
export function buildLiveArgv(skill: string, suffix: string, logFile: string, printTimeoutSeconds: number): string[] {
  return [
    '--output-format',
    'json',
    '--print-timeout',
    `${printTimeoutSeconds}s`,
    '--sandbox',
    '--log-file',
    logFile,
    '--dangerously-skip-permissions',
    `-p=/${skill} ${suffix}`,
  ];
}

/** Expansion records agy writes to --log-file, one per expanded slash command. */
export function parseExpansionLines(logText: string, skill: string): string[] {
  const needle = `expanded slash command "${skill}" (skill)`;
  return logText
    .split(/\r?\n/)
    .filter((line) => line.includes(needle))
    .map((line) => line.trim());
}

function limitFromHosts(hosts: any): number {
  const declared = hosts?.hosts?.agy?.skillBodyLimitBytes;
  return typeof declared === 'number' && Number.isFinite(declared) ? declared : DEFAULT_BODY_LIMIT_BYTES;
}

function packageRootFromHosts(hosts: any, repoRoot: string): string | null {
  const declared = hosts?.hosts?.agy?.packageRoot;
  return typeof declared === 'string' && declared.length > 0 ? path.resolve(repoRoot, declared) : null;
}

function runLiveAgent(
  role: LiveRunReading['role'],
  skill: string,
  options: CliOptions,
  fixture: string
): LiveRunReading {
  const logFile = path.join(fixture, 'logs', `${skill}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.rmSync(logFile, { force: true });
  const argv = buildLiveArgv(skill, options.suffix, logFile, options.printTimeoutSeconds);
  const run = spawnSync(options.agy, argv, {
    cwd: fixture,
    encoding: 'utf8',
    timeout: Math.max(30_000, (options.printTimeoutSeconds + 30) * 1000),
    env: process.env,
  });
  const reading: LiveRunReading = {
    role,
    skill,
    executed: !(run.error && (run.error as NodeJS.ErrnoException).code === 'ENOENT'),
    argv,
    cwd: fixture,
    logFile,
    logReadable: false,
    exitCode: typeof run.status === 'number' ? run.status : null,
    spawnError: run.error ? String(run.error.message || run.error) : null,
    outputStatus: null,
    outputError: null,
    expansionLines: [],
    expanded: false,
  };
  if (run.error && (run.error as NodeJS.ErrnoException).code === 'ENOENT') return reading;
  try {
    const parsed = JSON.parse((run.stdout || '').trim().split(/\r?\n/).pop() || '{}');
    if (typeof parsed.status === 'string') reading.outputStatus = parsed.status;
    if (typeof parsed.error === 'string') reading.outputError = parsed.error;
    else if (typeof parsed.error?.message === 'string') reading.outputError = parsed.error.message;
  } catch {
    // print mode may emit no JSON at all on an early failure; the log is still checked below.
  }
  if (fs.existsSync(logFile)) {
    try {
      const text = fs.readFileSync(logFile, 'utf8');
      reading.logReadable = true;
      reading.expansionLines = parseExpansionLines(text, skill);
      reading.expanded = reading.expansionLines.length > 0;
    } catch (error) {
      reading.spawnError = reading.spawnError || String((error as Error).message || error);
    }
  }
  return reading;
}

function stageSkill(packageRoot: string, name: string, fixture: string): boolean {
  const source = path.join(packageRoot, 'skills', name);
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) return false;
  const target = path.join(fixture, '.agents', 'skills', name);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true, dereference: true });
  return true;
}

function stageControlSkill(name: string, fixture: string): boolean {
  const target = path.join(fixture, '.agents', 'skills', name);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(
    path.join(target, 'SKILL.md'),
    [
      '---',
      `name: ${name}`,
      'description: Trivial positive-control skill: if this does not expand, the live probe instrument itself is broken.',
      '---',
      'Reply with the single token CONTROL-OK and nothing else.',
      '',
    ].join('\n')
  );
  return true;
}

/** The two agy runs failed for an environmental reason (auth) rather than in the skill reading. */
function liveEnvironmentFailure(runs: LiveRunReading[]): string | null {
  for (const run of runs) {
    if (!run.executed) return `agy could not be executed for ${run.skill}`;
    if (
      run.outputStatus === 'ERROR' &&
      /auth|sign.?in|unauthorized|permission/i.test(run.outputError || '')
    ) {
      return `agy could not evaluate ${run.skill}: ${run.outputError}`;
    }
    // A run that produced no readable log cannot be judged from the expansion record.
    if (!run.logReadable) return `agy log unreadable for ${run.skill}`;
  }
  return null;
}

function runProbe(options: CliOptions): CompatReport {
  const report: CompatReport = {
    probe: 'agy-compat',
    generatedAt: new Date().toISOString(),
    verdict: 'not-evaluated',
    exitCode: EXIT_NOT_EVALUATED,
    agy: { command: options.agy, path: null, version: null, available: false },
    contract: {
      hostsPath: options.hostsPath,
      hostsReadable: false,
      portableSkills: [],
      packageRoot: null,
      bodyLimitBytes: DEFAULT_BODY_LIMIT_BYTES,
    },
    skills: [],
    live: {
      workspace: '',
      workspaceIsTemporary: true,
      kept: options.keepFixture,
      representative: null,
      positiveControl: { name: options.control, enabled: options.controlEnabled, staged: false },
      runs: [],
    },
    notes: [],
  };

  // 1. agy availability is the first gate: without it nothing is evaluated (exit 3).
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
  if (!report.agy.version) {
    report.notes.push('agy --version produced no version line');
    return report;
  }

  // 2. Read the contract. Unreadable hosts.json is an evaluation failure (exit 3).
  let hosts: any;
  try {
    hosts = JSON.parse(fs.readFileSync(options.hostsPath, 'utf8'));
  } catch (error) {
    report.contract.error = `hosts.json unreadable: ${(error as Error).message}`;
    report.notes.push(report.contract.error);
    return report;
  }
  const portableSkills = Array.isArray(hosts.portableSkills)
    ? hosts.portableSkills.filter((name: unknown): name is string => typeof name === 'string' && name.length > 0)
    : [];
  if (portableSkills.length === 0) {
    report.contract.error = 'hosts.json declares no portableSkills';
    report.notes.push(report.contract.error);
    return report;
  }
  const bodyLimit = limitFromHosts(hosts);
  const packageRoot = options.packageRoot || packageRootFromHosts(hosts, options.repoRoot);
  report.contract.hostsReadable = true;
  report.contract.portableSkills = portableSkills;
  report.contract.bodyLimitBytes = bodyLimit;
  report.contract.packageRoot = packageRoot;
  if (!packageRoot) {
    report.contract.error = 'hosts.json does not declare hosts.agy.packageRoot and --package-root was not given';
    report.notes.push(report.contract.error);
    return report;
  }

  // 3. Static readings for EVERY declared skill (never a hardcoded pair).
  for (const name of portableSkills) {
    const skillPath = path.join(packageRoot, 'skills', name, 'SKILL.md');
    const reading: SkillReading = {
      name,
      present: false,
      path: skillPath,
      bodyBytes: null,
      withinBodyLimit: false,
      verdict: 'incompatible',
    };
    try {
      const content = fs.readFileSync(skillPath, 'utf8');
      reading.present = true;
      reading.bodyBytes = skillBodyBytes(content);
      reading.withinBodyLimit = reading.bodyBytes <= bodyLimit;
      reading.verdict = reading.withinBodyLimit ? 'compatible' : 'incompatible';
    } catch {
      reading.verdict = 'incompatible';
    }
    report.skills.push(reading);
  }

  const representative = options.skill || portableSkills[0];
  if (!report.skills.some((skill) => skill.name === representative)) {
    report.notes.push(`representative skill ${representative} is not declared in hosts.json portableSkills`);
  }
  report.live.representative = representative;

  // 4. Live expansion in a temporary fixture workspace (never the user's workspace).
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-agy-compat-probe-'));
  report.live.workspace = fixture;
  report.live.workspaceIsTemporary = path.resolve(fixture).startsWith(path.resolve(os.tmpdir()) + path.sep);
  let cleanup = true;
  try {
    const representativeStaged = stageSkill(packageRoot, representative, fixture);
    if (!representativeStaged) {
      report.notes.push(`representative skill ${representative} is missing from ${packageRoot}/skills`);
    } else {
      report.live.runs.push(runLiveAgent('representative', representative, options, fixture));
    }

    if (options.controlEnabled) {
      report.live.positiveControl.staged = stageControlSkill(options.control, fixture);
      report.live.runs.push(runLiveAgent('positive-control', options.control, options, fixture));
    } else {
      report.notes.push('positive control disabled (--no-control): instrument health is unconfirmed');
    }
  } finally {
    if (options.keepFixture) cleanup = false;
    if (cleanup) fs.rmSync(fixture, { recursive: true, force: true });
  }

  // 5. Verdict.
  const staticViolation = report.skills.some((skill) => !skill.present || !skill.withinBodyLimit);
  const environmentFailure = liveEnvironmentFailure(report.live.runs);
  if (environmentFailure) {
    report.notes.push(environmentFailure);
    report.verdict = 'not-evaluated';
    report.exitCode = EXIT_NOT_EVALUATED;
    return report;
  }
  const representativeRun = report.live.runs.find((run) => run.role === 'representative');
  const controlRun = report.live.runs.find((run) => run.role === 'positive-control');
  const representativeExpanded = Boolean(representativeRun?.expanded);
  const controlExpanded = Boolean(controlRun?.expanded);
  if (staticViolation || !representativeExpanded || !options.controlEnabled || !controlExpanded) {
    report.verdict = 'incompatible';
    report.exitCode = EXIT_INCOMPATIBLE;
    return report;
  }
  report.verdict = 'compatible';
  report.exitCode = EXIT_COMPATIBLE;
  return report;
}

function formatReport(report: CompatReport): string {
  const lines: string[] = [];
  lines.push(`agy compat probe — verdict: ${report.verdict} (exit ${report.exitCode})`);
  lines.push(`agy: ${report.agy.version ?? 'unknown'} (${report.agy.path ?? report.agy.command})`);
  lines.push(`contract: ${report.contract.hostsPath} portableSkills=${report.contract.portableSkills.join(', ')}`);
  for (const skill of report.skills) {
    lines.push(
      `skill ${skill.name}: present=${skill.present} bodyBytes=${skill.bodyBytes ?? 'n/a'} ` +
        `withinBodyLimit=${skill.withinBodyLimit} verdict=${skill.verdict}`
    );
  }
  for (const run of report.live.runs) {
    lines.push(
      `live ${run.role} ${run.skill}: expanded=${run.expanded} logReadable=${run.logReadable} ` +
        `exit=${run.exitCode ?? 'n/a'}`
    );
    lines.push(`  argv: ${run.argv.join(' ')}`);
    for (const line of run.expansionLines) lines.push(`  ${line}`);
  }
  lines.push(`fixture: ${report.live.workspace} (kept=${report.live.kept})`);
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
  const report = runProbe(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }
  process.exit(report.exitCode);
}
